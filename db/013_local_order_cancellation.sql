BEGIN;
ALTER TABLE commerce.local_orders ADD COLUMN cancelled_at timestamptz;
ALTER TABLE commerce.local_cart_receipts ADD COLUMN cancelled_at timestamptz;
GRANT UPDATE(cancelled_at) ON commerce.local_orders,commerce.local_cart_receipts TO commerce_checkout_processor;
GRANT SELECT(cancelled_at) ON commerce.local_orders TO commerce_runtime;
GRANT CREATE ON SCHEMA commerce TO commerce_checkout_processor;
CREATE FUNCTION commerce.cancel_local_order(shop text,guest text,order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE saved commerce.local_orders%ROWTYPE; source commerce.local_cart_receipts%ROWTYPE; d record; at_time timestamptz;
BEGIN
 IF guest IS NULL OR guest !~ '^[0-9a-f]{64}$' OR order_id IS NULL THEN RETURN jsonb_build_object('code','invalid'); END IF;
 SELECT o.* INTO saved FROM commerce.local_orders o JOIN commerce.local_cart_receipts r ON r.id=o.cart_id
 JOIN commerce.stores s ON s.id=o.store_id AND s.tenant_id=o.tenant_id
 WHERE o.id=order_id AND s.slug=shop AND r.guest_hash=guest;
 IF NOT FOUND THEN RETURN jsonb_build_object('code','missing'); END IF;
 PERFORM pg_advisory_xact_lock(hashtext('local-order'),hashtext(saved.cart_id::text));
 SELECT o.* INTO STRICT saved FROM commerce.local_orders o WHERE o.id=order_id;
 IF saved.cancelled_at IS NOT NULL THEN
  RETURN jsonb_build_object('code','replayed','id',saved.id,'cancelledAt',saved.cancelled_at);
 END IF;
 at_time:=clock_timestamp();
 IF saved.hold_expires_at<=at_time THEN RETURN jsonb_build_object('code','expired'); END IF;
 SELECT r.* INTO STRICT source FROM commerce.local_cart_receipts r WHERE r.id=saved.cart_id;
 -- Same lock order as the expiration worker; recheck the held state under each row lock.
 FOR d IN SELECT x.id,x.sku_id,x.quantity FROM commerce.checkout_drafts x
  JOIN jsonb_array_elements(source.receipt->'lines') i(v) ON x.id=(v->>'draftId')::uuid
  WHERE x.tenant_id=saved.tenant_id AND x.store_id=saved.store_id AND x.guest_hash=guest AND x.state='held'
  ORDER BY x.tenant_id,x.store_id,x.sku_id,x.expires_at,x.id FOR UPDATE OF x
 LOOP
  UPDATE commerce.stock_balances b SET reserved=b.reserved-d.quantity
   WHERE b.tenant_id=saved.tenant_id AND b.store_id=saved.store_id AND b.sku_id=d.sku_id AND b.reserved>=d.quantity;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reservation ledger invariant failed'; END IF;
  UPDATE commerce.checkout_drafts SET state='expired' WHERE id=d.id;
 END LOOP;
 UPDATE commerce.local_orders SET cancelled_at=at_time WHERE id=order_id;
 UPDATE commerce.local_cart_receipts SET cancelled_at=at_time WHERE id=saved.cart_id;
 RETURN jsonb_build_object('code','cancelled','id',saved.id,'cancelledAt',at_time);
END $$;
ALTER FUNCTION commerce.cancel_local_order(text,text,uuid) OWNER TO commerce_checkout_processor;
REVOKE CREATE ON SCHEMA commerce FROM commerce_checkout_processor;
REVOKE EXECUTE ON FUNCTION commerce.cancel_local_order(text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.cancel_local_order(text,text,uuid) TO commerce_runtime;
CREATE OR REPLACE FUNCTION commerce.reserve_local_cart(shop text,guest text,idempotency uuid,items jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE shoprow record; prior commerce.local_cart_receipts%ROWTYPE; line record; held record;
 normalized jsonb; lines jsonb:='[]'; expiry timestamptz; total numeric:=0; cart uuid:=gen_random_uuid(); failure text;
BEGIN
 IF guest IS NULL OR guest !~ '^[0-9a-f]{64}$' OR idempotency IS NULL OR jsonb_typeof(items) IS DISTINCT FROM 'array'
 THEN RETURN jsonb_build_object('code','invalid'); END IF;
 IF jsonb_array_length(items) NOT BETWEEN 1 AND 8 THEN RETURN jsonb_build_object('code','invalid'); END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(items) i(v) WHERE jsonb_typeof(v) IS DISTINCT FROM 'object'
   OR jsonb_typeof(v->'product') IS DISTINCT FROM 'string' OR coalesce(v->>'product','') !~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$'
   OR jsonb_typeof(v->'quantity') IS DISTINCT FROM 'number' OR coalesce(v->>'quantity','') !~ '^([1-9]|10)$'
   OR jsonb_typeof(v->'expectedCashIrr') IS DISTINCT FROM 'string' OR coalesce(v->>'expectedCashIrr','') !~ '^(0|[1-9][0-9]{0,18})$')
 THEN RETURN jsonb_build_object('code','invalid'); END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(items) i(v) WHERE (v->>'expectedCashIrr')::numeric>9000000000000000000)
 OR (SELECT count(DISTINCT v->>'product') FROM jsonb_array_elements(items) i(v))<>jsonb_array_length(items)
 THEN RETURN jsonb_build_object('code','invalid'); END IF;
 SELECT jsonb_agg(jsonb_build_object('product',v->>'product','quantity',(v->>'quantity')::integer,
      'expectedCashIrr',v->>'expectedCashIrr') ORDER BY v->>'product') INTO normalized FROM jsonb_array_elements(items) i(v);
 SELECT s.id,s.tenant_id INTO shoprow FROM commerce.stores s WHERE s.slug=shop;
 IF NOT FOUND THEN RETURN jsonb_build_object('code','missing'); END IF;
 -- Lock namespace is separate from the bigint locks used by single reservations.
 PERFORM pg_advisory_xact_lock(hashtext(shoprow.id::text || guest),hashtext(idempotency::text));
 SELECT p.* INTO prior FROM commerce.local_cart_receipts p WHERE p.store_id=shoprow.id AND p.guest_hash=guest AND p.request_id=idempotency;
 IF FOUND THEN
  IF prior.payload<>normalized THEN RETURN jsonb_build_object('code','conflict'); END IF;
  RETURN prior.receipt || jsonb_build_object('code','replayed','status',CASE WHEN prior.cancelled_at IS NOT NULL THEN 'cancelled' WHEN prior.expires_at<=clock_timestamp() THEN 'expired' ELSE 'held' END);
 END IF;
 BEGIN
  -- Inventory is always acquired in SKU order, as in the expiry worker.
  FOR line IN
   SELECT i.v,chosen.id AS sku_id FROM jsonb_array_elements(normalized) i(v)
   LEFT JOIN LATERAL (
     SELECT k.id FROM commerce.offers o JOIN commerce.skus k
      ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
     WHERE o.tenant_id=shoprow.tenant_id AND o.store_id=shoprow.id AND o.slug=i.v->>'product'
     ORDER BY k.cash_irr,k.id LIMIT 1
   ) chosen ON true ORDER BY chosen.id NULLS FIRST
  LOOP
   IF line.sku_id IS NULL THEN RAISE SQLSTATE 'PC001' USING MESSAGE='missing'; END IF;
   SELECT * INTO held FROM commerce.reserve_local_checkout(shop,line.v->>'product',guest,gen_random_uuid(),
      (line.v->>'quantity')::integer,(line.v->>'expectedCashIrr')::bigint);
   IF held.code<>'created' THEN RAISE SQLSTATE 'PC001' USING MESSAGE=held.code; END IF;
   expiry:=least(expiry,held.expires_at);
   total:=total+held.cash_irr::numeric*held.quantity;
   lines:=lines || jsonb_build_array(jsonb_build_object('product',line.v->>'product','quantity',held.quantity,
      'cashIrr',held.cash_irr::text,'draftId',held.draft_id));
  END LOOP;
  INSERT INTO commerce.local_cart_receipts(id,tenant_id,store_id,guest_hash,request_id,payload,receipt,expires_at)
  VALUES(cart,shoprow.tenant_id,shoprow.id,guest,idempotency,normalized,jsonb_build_object('id',cart,
    'lines',lines,'totalIrr',total::text,'expiresAt',expiry,'status','held','paymentEnabled',false),expiry)
  RETURNING receipt INTO prior.receipt;
  RETURN prior.receipt || jsonb_build_object('code','created');
 EXCEPTION WHEN SQLSTATE 'PC001' THEN
  GET STACKED DIAGNOSTICS failure=MESSAGE_TEXT;
  RETURN jsonb_build_object('code',failure);
 END;
END $$;
CREATE OR REPLACE FUNCTION commerce.register_local_order(shop text,guest text,cart uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE source commerce.local_cart_receipts%ROWTYPE; saved commerce.local_orders%ROWTYPE;
 items jsonb; valid_holds boolean; was_created boolean:=false;
BEGIN
 IF guest IS NULL OR guest !~ '^[0-9a-f]{64}$' OR cart IS NULL THEN RETURN jsonb_build_object('code','invalid'); END IF;
 SELECT r.* INTO source FROM commerce.local_cart_receipts r JOIN commerce.stores s
  ON s.id=r.store_id AND s.tenant_id=r.tenant_id
  WHERE r.id=cart AND r.guest_hash=guest AND s.slug=shop;
 IF NOT FOUND THEN RETURN jsonb_build_object('code','missing'); END IF;
 PERFORM pg_advisory_xact_lock(hashtext('local-order'),hashtext(cart::text));
 SELECT o.* INTO saved FROM commerce.local_orders o WHERE o.cart_id=cart;
 IF NOT FOUND THEN
  IF source.expires_at<=clock_timestamp() THEN RETURN jsonb_build_object('code','expired'); END IF;
  SELECT jsonb_agg(jsonb_build_object('product',d.product_slug,'title',d.title_snapshot,
     'quantity',d.quantity,'cashIrr',d.offer_cash_irr::text) ORDER BY d.product_slug),
     bool_and(d.state='held' AND d.expires_at>clock_timestamp())
    INTO items,valid_holds FROM commerce.checkout_drafts d
   JOIN jsonb_array_elements(source.receipt->'lines') i(v) ON d.id=(v->>'draftId')::uuid
   WHERE d.tenant_id=source.tenant_id AND d.store_id=source.store_id AND d.guest_hash=guest;
  IF valid_holds IS DISTINCT FROM true OR jsonb_array_length(items)<>jsonb_array_length(source.receipt->'lines')
   THEN RETURN jsonb_build_object('code','expired'); END IF;
  INSERT INTO commerce.local_orders(id,tenant_id,store_id,cart_id,item_snapshot,goods_subtotal_irr,hold_expires_at)
   SELECT gen_random_uuid(),source.tenant_id,source.store_id,cart,items,(source.receipt->>'totalIrr')::numeric,source.expires_at
   WHERE source.expires_at>clock_timestamp() RETURNING * INTO saved;
  IF NOT FOUND THEN RETURN jsonb_build_object('code','expired'); END IF;
  was_created:=true;
 END IF;
 RETURN jsonb_build_object('code',CASE WHEN was_created THEN 'created' ELSE 'replayed' END,'id',saved.id,
    'reservationStatus',CASE WHEN saved.cancelled_at IS NOT NULL THEN 'cancelled' WHEN saved.hold_expires_at>clock_timestamp() THEN 'held' ELSE 'expired' END,
    'goodsSubtotalIrr',saved.goods_subtotal_irr::text,'paymentEnabled',false,'fulfillmentEnabled',false,
    'holdExpiresAt',saved.hold_expires_at,'createdAt',saved.created_at,'items',saved.item_snapshot);
END $$;
COMMIT;
