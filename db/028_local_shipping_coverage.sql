BEGIN;
ALTER TABLE commerce.local_shipping_methods ADD COLUMN coverage text[],
 ADD CONSTRAINT local_delivery_coverage CHECK(coverage IS NULL OR (
  method='seller_delivery' AND array_ndims(coverage)=1 AND cardinality(coverage) BETWEEN 1 AND 7
  AND array_position(coverage,NULL) IS NULL
  AND coverage <@ ARRAY['tehran','karaj','isfahan','shiraz','mashhad','tabriz','qom']::text[]
 ));
GRANT INSERT(coverage),UPDATE(coverage) ON commerce.local_shipping_methods TO commerce_runtime;
GRANT CREATE ON SCHEMA commerce TO commerce_checkout_processor;
CREATE FUNCTION commerce.public_local_shipping_coverage(shop text)
RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT m.coverage FROM commerce.stores s
 JOIN commerce.local_shipping_methods m ON m.tenant_id=s.tenant_id AND m.store_id=s.id
 WHERE s.published AND s.slug=shop AND m.enabled AND m.method='seller_delivery';
$$;
ALTER FUNCTION commerce.public_local_shipping_coverage(text) OWNER TO commerce_checkout_processor;
REVOKE CREATE ON SCHEMA commerce FROM commerce_checkout_processor;
REVOKE EXECUTE ON FUNCTION commerce.public_local_shipping_coverage(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.public_local_shipping_coverage(text) TO commerce_runtime;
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
  SELECT jsonb_build_object('method',m.method,'cashIrr',m.cash_irr::text) ||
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
