BEGIN;
CREATE FUNCTION commerce.valid_local_city_rates(effective_coverage text[], rates jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN jsonb_typeof(rates)<>'object' THEN false
  ELSE NOT EXISTS(SELECT 1 FROM jsonb_each(rates) e(city,price)
   WHERE effective_coverage IS NULL OR NOT(city=ANY(effective_coverage)) OR jsonb_typeof(price)<>'string'
    OR (price #>> '{}') !~ '^(0|[1-9][0-9]{0,17})$')
 END;
$$;
ALTER TABLE commerce.local_shipping_methods ADD COLUMN city_rates jsonb NOT NULL DEFAULT '{}'::jsonb,
 ADD CONSTRAINT local_delivery_city_rates CHECK(commerce.valid_local_city_rates(coverage,city_rates));
GRANT INSERT(city_rates),UPDATE(city_rates) ON commerce.local_shipping_methods TO commerce_runtime;
GRANT CREATE ON SCHEMA commerce TO commerce_checkout_processor;
CREATE FUNCTION commerce.public_local_shipping_quote(shop text)
RETURNS TABLE(method text,cash_irr text,coverage text[],city_rates jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT m.method,m.cash_irr::text,m.coverage,m.city_rates FROM commerce.stores s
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
DECLARE shoprow record; prior record; chosen jsonb; out jsonb;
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
  SELECT jsonb_build_object('method',m.method,'cashIrr',coalesce(m.city_rates->>(shipping->>'city'),m.cash_irr::text)) ||
   CASE WHEN m.method='seller_delivery' AND m.coverage IS NOT NULL THEN jsonb_build_object('city',shipping->>'city') ELSE '{}'::jsonb END INTO chosen
  FROM commerce.local_shipping_methods m WHERE m.tenant_id=shoprow.tenant_id AND m.store_id=shoprow.id AND m.enabled
   AND m.method=shipping->>'method' AND (m.coverage IS NULL OR shipping->>'city'=ANY(m.coverage));
  IF chosen IS NULL OR chosen IS DISTINCT FROM shipping THEN RETURN jsonb_build_object('code','shipping_changed'); END IF;
 END IF;
 out:=commerce.reserve_local_cart(shop,guest,idempotency,items);
 IF out->>'code'='created' AND chosen IS NOT NULL THEN
  UPDATE commerce.local_cart_receipts SET local_shipping=chosen WHERE id=(out->>'id')::uuid;
 END IF;
 IF out->>'code' IN ('created','replayed') AND chosen IS NOT NULL THEN
  out:=out || jsonb_build_object('shipping',chosen);
 END IF;
 RETURN out;
END $$;
COMMIT;
