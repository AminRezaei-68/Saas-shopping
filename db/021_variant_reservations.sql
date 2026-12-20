BEGIN;
ALTER TABLE commerce.checkout_drafts ADD COLUMN requested_sku_id uuid CHECK(requested_sku_id IS NULL OR requested_sku_id=sku_id);

-- Activation uses the existing store-scoped catalog roles, and only before publication.
CREATE POLICY sku_staff_activate ON commerce.skus FOR UPDATE TO commerce_runtime
 USING(NOT active AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','content'])
  AND EXISTS(SELECT 1 FROM commerce.offers o WHERE o.id=skus.offer_id AND o.tenant_id=skus.tenant_id AND o.store_id=skus.store_id AND o.state='draft'))
 WITH CHECK(active AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','content'])
  AND EXISTS(SELECT 1 FROM commerce.offers o WHERE o.id=skus.offer_id AND o.tenant_id=skus.tenant_id AND o.store_id=skus.store_id AND o.state='draft'));
GRANT UPDATE(active) ON commerce.skus TO commerce_runtime;

-- Return only published, active choices for one product. Never expose stock counts.
GRANT CREATE ON SCHEMA commerce TO commerce_checkout_processor;
GRANT SELECT(label) ON commerce.skus TO commerce_checkout_processor;
CREATE FUNCTION commerce.public_variants(shop text,product text)
RETURNS TABLE(id uuid,label text,cash_irr bigint,available boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT k.id,k.label,k.cash_irr,coalesce(b.on_hand>b.reserved,false)
 FROM commerce.stores s JOIN commerce.offers o ON o.tenant_id=s.tenant_id AND o.store_id=s.id
 JOIN commerce.skus k ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
 LEFT JOIN commerce.stock_balances b ON b.tenant_id=k.tenant_id AND b.store_id=k.store_id AND b.sku_id=k.id
 WHERE s.slug=shop AND o.slug=product
 ORDER BY k.cash_irr,k.id LIMIT 20
$$;
ALTER FUNCTION commerce.public_variants(text,text) OWNER TO commerce_checkout_processor;
REVOKE EXECUTE ON FUNCTION commerce.public_variants(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.public_variants(text,text) TO commerce_runtime;

CREATE FUNCTION commerce.reserve_local_checkout(shop text,product text,guest text,idempotency uuid,qty integer,expected bigint,wanted_sku uuid)
RETURNS TABLE(code text,draft_id uuid,state text,cash_irr bigint,quantity integer,expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE shoprow record; item record; prior commerce.checkout_drafts%ROWTYPE; saved commerce.checkout_drafts%ROWTYPE;
BEGIN
 IF guest IS NULL OR guest !~ '^[0-9a-f]{64}$' OR qty IS NULL OR qty NOT BETWEEN 1 AND 10 OR expected IS NULL OR expected < 0 OR idempotency IS NULL THEN
  RETURN QUERY SELECT 'invalid',null::uuid,null::text,null::bigint,null::integer,null::timestamptz; RETURN;
 END IF;
 SELECT s.id,s.tenant_id INTO shoprow FROM commerce.stores s WHERE s.slug=shop;
 IF NOT FOUND THEN RETURN QUERY SELECT 'missing',null::uuid,null::text,null::bigint,null::integer,null::timestamptz; RETURN; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(shoprow.id::text || guest || idempotency::text,0));
 SELECT d.* INTO prior FROM commerce.checkout_drafts d WHERE d.store_id=shoprow.id AND d.guest_hash=guest AND d.request_id=idempotency;
 IF FOUND THEN
  IF prior.product_slug<>product OR prior.quantity<>qty OR prior.offer_cash_irr<>expected OR prior.requested_sku_id IS DISTINCT FROM wanted_sku THEN
   RETURN QUERY SELECT 'conflict',null::uuid,null::text,null::bigint,null::integer,null::timestamptz; RETURN;
  END IF;
  RETURN QUERY SELECT 'replayed',prior.id,(CASE WHEN prior.expires_at<=clock_timestamp() THEN 'expired' ELSE prior.state END),prior.offer_cash_irr,prior.quantity,prior.expires_at;RETURN;
 END IF;
 SELECT k.id,k.cash_irr,CASE WHEN wanted_sku IS NULL THEN o.title ELSE o.title || ' • ' || k.label END AS title INTO item FROM commerce.offers o JOIN commerce.skus k
 ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
 WHERE o.tenant_id=shoprow.tenant_id AND o.store_id=shoprow.id AND o.slug=product AND (wanted_sku IS NULL OR k.id=wanted_sku) ORDER BY k.cash_irr,k.id LIMIT 1;
 IF NOT FOUND THEN RETURN QUERY SELECT 'missing',null::uuid,null::text,null::bigint,null::integer,null::timestamptz; RETURN; END IF;
 IF item.cash_irr<>expected THEN RETURN QUERY SELECT 'price_changed',null::uuid,null::text,null::bigint,null::integer,null::timestamptz; RETURN; END IF;
 UPDATE commerce.stock_balances b SET reserved=b.reserved+qty
 WHERE b.tenant_id=shoprow.tenant_id AND b.store_id=shoprow.id AND b.sku_id=item.id AND b.on_hand-b.reserved>=qty;
 IF NOT FOUND THEN RETURN QUERY SELECT 'unavailable',null::uuid,null::text,null::bigint,null::integer,null::timestamptz; RETURN; END IF;
 INSERT INTO commerce.checkout_drafts(tenant_id,store_id,sku_id,guest_hash,request_id,product_slug,title_snapshot,offer_cash_irr,quantity,expires_at,requested_sku_id)
 VALUES(shoprow.tenant_id,shoprow.id,item.id,guest,idempotency,product,item.title,item.cash_irr,qty,clock_timestamp()+interval '10 minutes',wanted_sku)
 RETURNING * INTO saved;
 RETURN QUERY SELECT 'created',saved.id,saved.state,saved.offer_cash_irr,saved.quantity,saved.expires_at;
END $$;
ALTER FUNCTION commerce.reserve_local_checkout(text,text,text,uuid,integer,bigint,uuid) OWNER TO commerce_checkout_processor;
REVOKE EXECUTE ON FUNCTION commerce.reserve_local_checkout(text,text,text,uuid,integer,bigint,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.reserve_local_checkout(text,text,text,uuid,integer,bigint,uuid) TO commerce_runtime;
CREATE OR REPLACE FUNCTION commerce.reserve_local_checkout(shop text,product text,guest text,idempotency uuid,qty integer,expected bigint)
RETURNS TABLE(code text,draft_id uuid,state text,cash_irr bigint,quantity integer,expires_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT * FROM commerce.reserve_local_checkout(shop,product,guest,idempotency,qty,expected,NULL::uuid)
$$;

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
  RETURN jsonb_build_object('code',failure);
 END;
END $$;
REVOKE CREATE ON SCHEMA commerce FROM commerce_checkout_processor;
COMMIT;
