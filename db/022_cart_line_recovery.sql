BEGIN;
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
   OR (v ? 'skuId' AND (jsonb_typeof(v->'skuId') IS DISTINCT FROM 'string' OR coalesce(v->>'skuId','') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'))
   OR jsonb_typeof(v->'quantity') IS DISTINCT FROM 'number' OR coalesce(v->>'quantity','') !~ '^([1-9]|10)$'
   OR jsonb_typeof(v->'expectedCashIrr') IS DISTINCT FROM 'string' OR coalesce(v->>'expectedCashIrr','') !~ '^(0|[1-9][0-9]{0,18})$')
 THEN RETURN jsonb_build_object('code','invalid'); END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(items) i(v) WHERE (v->>'expectedCashIrr')::numeric>9000000000000000000)
 OR (SELECT count(DISTINCT (v->>'product',v->>'skuId')) FROM jsonb_array_elements(items) i(v))<>jsonb_array_length(items)
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(items) i(v) GROUP BY v->>'product'
   HAVING count(*)>1 AND count(v->>'skuId')<count(*))
 THEN RETURN jsonb_build_object('code','invalid'); END IF;
 SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('product',v->>'product','quantity',(v->>'quantity')::integer,
      'expectedCashIrr',v->>'expectedCashIrr','skuId',v->>'skuId')) ORDER BY v->>'product',v->>'skuId') INTO normalized FROM jsonb_array_elements(items) i(v);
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
     WHERE o.tenant_id=shoprow.tenant_id AND o.store_id=shoprow.id AND o.slug=i.v->>'product' AND (NOT (i.v ? 'skuId') OR k.id=(i.v->>'skuId')::uuid)
     ORDER BY k.cash_irr,k.id LIMIT 1
   ) chosen ON true ORDER BY chosen.id NULLS FIRST
  LOOP
   IF line.sku_id IS NULL THEN RAISE SQLSTATE 'PC001' USING MESSAGE='missing'; END IF;
   SELECT * INTO held FROM commerce.reserve_local_checkout(shop,line.v->>'product',guest,gen_random_uuid(),
      (line.v->>'quantity')::integer,(line.v->>'expectedCashIrr')::bigint,(line.v->>'skuId')::uuid);
   IF held.code<>'created' THEN RAISE SQLSTATE 'PC001' USING MESSAGE=held.code; END IF;
   expiry:=least(expiry,held.expires_at);
   total:=total+held.cash_irr::numeric*held.quantity;
   lines:=lines || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('product',line.v->>'product','quantity',held.quantity,
      'cashIrr',held.cash_irr::text,'draftId',held.draft_id,'skuId',line.v->>'skuId')));
  END LOOP;
  INSERT INTO commerce.local_cart_receipts(id,tenant_id,store_id,guest_hash,request_id,payload,receipt,expires_at)
  VALUES(cart,shoprow.tenant_id,shoprow.id,guest,idempotency,normalized,jsonb_build_object('id',cart,
    'lines',lines,'totalIrr',total::text,'expiresAt',expiry,'status','held','paymentEnabled',false),expiry)
  RETURNING receipt INTO prior.receipt;
  RETURN prior.receipt || jsonb_build_object('code','created');
 EXCEPTION WHEN SQLSTATE 'PC001' THEN
  GET STACKED DIAGNOSTICS failure=MESSAGE_TEXT;
  -- The subtransaction has rolled back every tentative hold. Report a fresh
  -- per-line diagnosis, exposing neither stock counts nor unlisted variants.
  RETURN jsonb_build_object('code',failure,'recovery',(
   SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
     'product',i.v->>'product','skuId',i.v->>'skuId','status',
     CASE WHEN k.id IS NULL THEN 'missing'
      WHEN k.cash_irr<>(i.v->>'expectedCashIrr')::bigint THEN 'price_changed'
      WHEN coalesce(b.on_hand-b.reserved,0)<(i.v->>'quantity')::integer THEN 'unavailable'
      ELSE 'available' END)) ORDER BY i.v->>'product',i.v->>'skuId')
   FROM jsonb_array_elements(normalized) i(v)
   LEFT JOIN LATERAL (
    SELECT sk.id,sk.cash_irr FROM commerce.offers o JOIN commerce.skus sk
     ON sk.tenant_id=o.tenant_id AND sk.store_id=o.store_id AND sk.offer_id=o.id
    WHERE o.tenant_id=shoprow.tenant_id AND o.store_id=shoprow.id
     AND o.slug=i.v->>'product' AND (NOT (i.v ? 'skuId') OR sk.id=(i.v->>'skuId')::uuid)
    ORDER BY sk.cash_irr,sk.id LIMIT 1
   ) k ON true
   LEFT JOIN commerce.stock_balances b ON b.tenant_id=shoprow.tenant_id AND b.store_id=shoprow.id AND b.sku_id=k.id
  ));
 END;
END $$;
COMMIT;
