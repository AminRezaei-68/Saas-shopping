BEGIN;
ALTER TABLE commerce.local_shipping_methods ADD COLUMN weight_per_kg_irr numeric(18,0)
 CHECK(weight_per_kg_irr IS NULL OR (method='seller_delivery' AND weight_per_kg_irr>0));
GRANT INSERT(weight_per_kg_irr),UPDATE(weight_per_kg_irr) ON commerce.local_shipping_methods TO commerce_runtime;
CREATE FUNCTION commerce.local_weighted_shipping_fee(base numeric, per_kg numeric, free_above numeric, subtotal numeric, grams bigint)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN subtotal>=free_above THEN '0' WHEN total<=999999999999999999 THEN total::text END
 FROM (SELECT base+per_kg*((grams+999)/1000) AS total) v
$$;
REVOKE EXECUTE ON FUNCTION commerce.local_weighted_shipping_fee(numeric,numeric,numeric,numeric,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.local_weighted_shipping_fee(numeric,numeric,numeric,numeric,bigint) TO commerce_checkout_processor;
DROP FUNCTION commerce.public_local_shipping_quote(text);
GRANT CREATE ON SCHEMA commerce TO commerce_checkout_processor;
CREATE FUNCTION commerce.public_local_shipping_quote(shop text)
RETURNS TABLE(method text,cash_irr text,coverage text[],city_rates jsonb,free_above_irr text,weight_per_kg_irr text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT m.method,m.cash_irr::text,m.coverage,m.city_rates,m.free_above_irr::text,m.weight_per_kg_irr::text FROM commerce.stores s
 JOIN commerce.local_shipping_methods m ON m.tenant_id=s.tenant_id AND m.store_id=s.id
 WHERE s.published AND s.slug=shop AND m.enabled
 ORDER BY m.method;
$$;
ALTER FUNCTION commerce.public_local_shipping_quote(text) OWNER TO commerce_checkout_processor;
REVOKE CREATE ON SCHEMA commerce FROM commerce_checkout_processor;
REVOKE EXECUTE ON FUNCTION commerce.public_local_shipping_quote(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.public_local_shipping_quote(text) TO commerce_runtime;
GRANT CREATE ON SCHEMA commerce TO commerce_checkout_processor;
CREATE FUNCTION commerce.public_weighted_shipping(shop text, city text, items jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE rate record; lines integer; goods numeric; grams bigint; fee text;
BEGIN
 IF jsonb_typeof(items) IS DISTINCT FROM 'array' THEN RETURN jsonb_build_object('code','invalid'); END IF;
 IF jsonb_array_length(items) NOT BETWEEN 1 AND 8 OR EXISTS (
  SELECT 1 FROM jsonb_array_elements(items) i(v)
  WHERE ((v->>'product') ~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$'
   AND (NOT v ? 'skuId' OR (v->>'skuId') ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
   AND (v->>'quantity') ~ '^([1-9]|10)$' AND (v->>'expectedCashIrr') ~ '^(0|[1-9][0-9]{0,18})$') IS NOT TRUE
 ) THEN RETURN jsonb_build_object('code','invalid'); END IF;
 SELECT s.tenant_id,s.id,m.cost,m.coverage,m.weight_per_kg_irr,m.free_above_irr
 INTO rate FROM commerce.stores s
 JOIN LATERAL (
  SELECT coalesce(sm.city_rates->>city,sm.cash_irr::text)::numeric AS cost,
    sm.coverage,sm.weight_per_kg_irr,sm.free_above_irr FROM commerce.local_shipping_methods sm
  WHERE sm.tenant_id=s.tenant_id AND sm.store_id=s.id AND sm.method='seller_delivery'
    AND sm.enabled AND sm.weight_per_kg_irr IS NOT NULL
    AND ((sm.coverage IS NULL AND city IS NULL) OR city=ANY(sm.coverage))
 ) m ON true WHERE s.published AND s.slug=shop;
 IF NOT FOUND THEN RETURN jsonb_build_object('code','shipping_changed'); END IF;
 SELECT count(k.id),sum(k.cash_irr::numeric*(i.v->>'quantity')::int),
   CASE WHEN count(w.weight_g)=jsonb_array_length(items) THEN sum(w.weight_g::bigint*(i.v->>'quantity')::int) END
 INTO lines,goods,grams FROM jsonb_array_elements(items) i(v)
 JOIN LATERAL (
  SELECT sk.id,sk.cash_irr FROM commerce.offers o JOIN commerce.skus sk
   ON sk.tenant_id=o.tenant_id AND sk.store_id=o.store_id AND sk.offer_id=o.id
  WHERE o.tenant_id=rate.tenant_id AND o.store_id=rate.id AND o.state='published' AND sk.active
    AND o.slug=i.v->>'product' AND (i.v->>'skuId' IS NULL OR sk.id=(i.v->>'skuId')::uuid)
  ORDER BY sk.cash_irr,sk.id LIMIT 1
 ) k ON k.cash_irr::text=i.v->>'expectedCashIrr'
 LEFT JOIN commerce.local_sku_package_weights w ON w.tenant_id=rate.tenant_id AND w.store_id=rate.id AND w.sku_id=k.id;
 IF lines<>jsonb_array_length(items) THEN RETURN jsonb_build_object('code','shipping_changed'); END IF;
 fee:=commerce.local_weighted_shipping_fee(rate.cost,rate.weight_per_kg_irr,rate.free_above_irr,goods,grams);
 IF fee IS NULL THEN RETURN jsonb_build_object('code','shipping_weight_unavailable'); END IF;
 RETURN jsonb_strip_nulls(jsonb_build_object('method','seller_delivery','cashIrr',fee,'city',city));
END $$;
ALTER FUNCTION commerce.public_weighted_shipping(text,text,jsonb) OWNER TO commerce_checkout_processor;
REVOKE CREATE ON SCHEMA commerce FROM commerce_checkout_processor;
REVOKE EXECUTE ON FUNCTION commerce.public_weighted_shipping(text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.public_weighted_shipping(text,text,jsonb) TO commerce_runtime;
CREATE OR REPLACE FUNCTION commerce.reserve_cart_with_local_shipping(shop text,guest text,idempotency uuid,items jsonb,shipping jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE shoprow record; prior record; chosen jsonb; out jsonb; goods numeric; rate_row record; fee text; weighted boolean:=false;
BEGIN
 IF guest IS NULL OR guest !~ '^[0-9a-f]{64}$' OR idempotency IS NULL THEN RETURN jsonb_build_object('code','invalid'); END IF;
 SELECT s.id,s.tenant_id INTO shoprow FROM commerce.stores s WHERE s.slug=shop AND s.published;
 IF NOT FOUND THEN RETURN jsonb_build_object('code','missing'); END IF;
 PERFORM pg_advisory_xact_lock(hashtext(shoprow.id::text || guest),hashtext(idempotency::text));
 SELECT r.local_shipping INTO prior FROM commerce.local_cart_receipts r
 WHERE r.tenant_id=shoprow.tenant_id AND r.store_id=shoprow.id AND r.guest_hash=guest AND r.request_id=idempotency;
 IF FOUND THEN
  chosen:=prior.local_shipping;
  IF chosen IS DISTINCT FROM shipping THEN RETURN jsonb_build_object('code','conflict'); END IF;
 ELSIF shipping IS NULL THEN
  IF EXISTS(SELECT 1 FROM commerce.local_shipping_methods m WHERE m.tenant_id=shoprow.tenant_id AND m.store_id=shoprow.id AND m.enabled)
  THEN RETURN jsonb_build_object('code','shipping_required'); END IF;
 ELSE
  SELECT m.method,m.coverage,m.free_above_irr,m.weight_per_kg_irr,coalesce(m.city_rates->>(shipping->>'city'),m.cash_irr::text) AS tariff
  INTO rate_row FROM commerce.local_shipping_methods m
  WHERE m.tenant_id=shoprow.tenant_id AND m.store_id=shoprow.id AND m.enabled
   AND m.method=shipping->>'method' AND (m.coverage IS NULL OR shipping->>'city'=ANY(m.coverage));
  IF NOT FOUND THEN RETURN jsonb_build_object('code','shipping_changed'); END IF;
  weighted:=rate_row.weight_per_kg_irr IS NOT NULL;
  IF rate_row.free_above_irr IS NOT NULL THEN
   IF jsonb_typeof(items) IS DISTINCT FROM 'array' THEN RETURN jsonb_build_object('code','invalid'); END IF;
   IF jsonb_array_length(items) NOT BETWEEN 1 AND 8 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(items) i(v)
    WHERE ((v->>'expectedCashIrr') ~ '^(0|[1-9][0-9]{0,18})$' AND (v->>'quantity') ~ '^([1-9]|10)$') IS NOT TRUE
   ) THEN RETURN jsonb_build_object('code','invalid'); END IF;
   SELECT sum((v->>'expectedCashIrr')::numeric * (v->>'quantity')::int) INTO goods
    FROM jsonb_array_elements(items) i(v);
  END IF;
  chosen:=jsonb_build_object('method',rate_row.method,'cashIrr',
   CASE WHEN goods>=rate_row.free_above_irr THEN '0'
    WHEN rate_row.weight_per_kg_irr IS NULL THEN rate_row.tariff ELSE shipping->>'cashIrr' END) ||
   CASE WHEN rate_row.coverage IS NOT NULL THEN jsonb_build_object('city',shipping->>'city') ELSE '{}'::jsonb END;
  IF chosen IS DISTINCT FROM shipping THEN RETURN jsonb_build_object('code','shipping_changed'); END IF;
 END IF;
 -- A failure after inspecting the authoritative reservation snapshot rolls back
 -- drafts, cart receipt and inventory together. Replays always use the old quote.
 BEGIN
 out:=commerce.reserve_local_cart(shop,guest,idempotency,items);
 IF out->>'code'='created' AND goods IS NOT NULL AND (out->>'totalIrr')::numeric IS DISTINCT FROM goods
 THEN RAISE EXCEPTION 'Verified cart subtotal differs'; END IF;
 IF out->>'code'='created' AND weighted THEN
  fee:=commerce.local_weighted_shipping_fee(rate_row.tariff::numeric,rate_row.weight_per_kg_irr,
     rate_row.free_above_irr,(out->>'totalIrr')::numeric,(out->>'packageWeightGrams')::bigint);
  IF fee IS NULL THEN RAISE SQLSTATE 'PC002' USING MESSAGE='shipping_weight_unavailable'; END IF;
  IF fee IS DISTINCT FROM shipping->>'cashIrr' THEN RAISE SQLSTATE 'PC002' USING MESSAGE='shipping_changed'; END IF;
 END IF;
 IF out->>'code'='created' AND chosen IS NOT NULL THEN
  UPDATE commerce.local_cart_receipts SET local_shipping=chosen WHERE id=(out->>'id')::uuid;
 END IF;
 IF out->>'code' IN ('created','replayed') AND chosen IS NOT NULL THEN
  out:=out || jsonb_build_object('shipping',chosen);
 END IF;
 RETURN out;
 EXCEPTION WHEN SQLSTATE 'PC002' THEN
  GET STACKED DIAGNOSTICS fee=MESSAGE_TEXT;
  RETURN jsonb_build_object('code',fee);
 END;
END $$;
COMMIT;
