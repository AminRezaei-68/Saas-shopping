BEGIN;
ALTER TABLE commerce.local_shipping_methods ADD COLUMN free_above_irr numeric(18,0)
 CHECK(free_above_irr IS NULL OR (method='seller_delivery' AND free_above_irr>0));
GRANT INSERT(free_above_irr),UPDATE(free_above_irr) ON commerce.local_shipping_methods TO commerce_runtime;
DROP FUNCTION commerce.public_local_shipping_quote(text);
GRANT CREATE ON SCHEMA commerce TO commerce_checkout_processor;
CREATE FUNCTION commerce.public_local_shipping_quote(shop text)
RETURNS TABLE(method text,cash_irr text,coverage text[],city_rates jsonb,free_above_irr text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT m.method,m.cash_irr::text,m.coverage,m.city_rates,m.free_above_irr::text FROM commerce.stores s
 JOIN commerce.local_shipping_methods m ON m.tenant_id=s.tenant_id AND m.store_id=s.id
 WHERE s.published AND s.slug=shop AND m.enabled
 ORDER BY m.method;
$$;
ALTER FUNCTION commerce.public_local_shipping_quote(text) OWNER TO commerce_checkout_processor;
REVOKE CREATE ON SCHEMA commerce FROM commerce_checkout_processor;
REVOKE EXECUTE ON FUNCTION commerce.public_local_shipping_quote(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.public_local_shipping_quote(text) TO commerce_runtime;
CREATE OR REPLACE FUNCTION commerce.reserve_cart_with_local_shipping(shop text,guest text,idempotency uuid,items jsonb,shipping jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE shoprow record; prior record; chosen jsonb; out jsonb; goods numeric; rate_row record;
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
  SELECT m.method,m.coverage,m.free_above_irr,coalesce(m.city_rates->>(shipping->>'city'),m.cash_irr::text) AS tariff
  INTO rate_row FROM commerce.local_shipping_methods m
  WHERE m.tenant_id=shoprow.tenant_id AND m.store_id=shoprow.id AND m.enabled
   AND m.method=shipping->>'method' AND (m.coverage IS NULL OR shipping->>'city'=ANY(m.coverage));
  IF NOT FOUND THEN RETURN jsonb_build_object('code','shipping_changed'); END IF;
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
   CASE WHEN goods>=rate_row.free_above_irr THEN '0' ELSE rate_row.tariff END) ||
   CASE WHEN rate_row.coverage IS NOT NULL THEN jsonb_build_object('city',shipping->>'city') ELSE '{}'::jsonb END;
  IF chosen IS DISTINCT FROM shipping THEN RETURN jsonb_build_object('code','shipping_changed'); END IF;
 END IF;
 out:=commerce.reserve_local_cart(shop,guest,idempotency,items);
 IF out->>'code'='created' AND goods IS NOT NULL AND (out->>'totalIrr')::numeric IS DISTINCT FROM goods
 THEN RAISE EXCEPTION 'Verified cart subtotal differs'; END IF;
 IF out->>'code'='created' AND chosen IS NOT NULL THEN
  UPDATE commerce.local_cart_receipts SET local_shipping=chosen WHERE id=(out->>'id')::uuid;
 END IF;
 IF out->>'code' IN ('created','replayed') AND chosen IS NOT NULL THEN
  out:=out || jsonb_build_object('shipping',chosen);
 END IF;
 RETURN out;
END $$;
COMMIT;
