BEGIN;
CREATE TABLE commerce.local_shipping_methods (
 tenant_id uuid NOT NULL,
 store_id uuid NOT NULL,
 method text NOT NULL CHECK(method IN ('pickup','seller_delivery')),
 cash_irr numeric(18,0) NOT NULL CHECK(cash_irr>=0 AND (method<>'pickup' OR cash_irr=0)),
 enabled boolean NOT NULL DEFAULT true,
 PRIMARY KEY(tenant_id,store_id,method),
 FOREIGN KEY(tenant_id,store_id) REFERENCES commerce.stores(tenant_id,id)
);
ALTER TABLE commerce.local_shipping_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.local_shipping_methods FORCE ROW LEVEL SECURITY;
CREATE POLICY checkout_shipping_read ON commerce.local_shipping_methods FOR SELECT TO commerce_checkout_processor USING(enabled);
GRANT SELECT ON commerce.local_shipping_methods TO commerce_checkout_processor;
ALTER TABLE commerce.local_cart_receipts ADD COLUMN local_shipping jsonb;
GRANT UPDATE(local_shipping) ON commerce.local_cart_receipts TO commerce_checkout_processor;

GRANT CREATE ON SCHEMA commerce TO commerce_checkout_processor;
CREATE FUNCTION commerce.public_local_shipping(shop text)
RETURNS TABLE(method text,cash_irr text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT m.method,m.cash_irr::text FROM commerce.stores s
 JOIN commerce.local_shipping_methods m ON m.tenant_id=s.tenant_id AND m.store_id=s.id
 WHERE s.published AND s.slug=shop AND m.enabled
 ORDER BY m.method;
$$;
CREATE FUNCTION commerce.reserve_cart_with_local_shipping(shop text,guest text,idempotency uuid,items jsonb,shipping jsonb)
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
  SELECT jsonb_build_object('method',m.method,'cashIrr',m.cash_irr::text) INTO chosen
  FROM commerce.local_shipping_methods m WHERE m.tenant_id=shoprow.tenant_id AND m.store_id=shoprow.id AND m.enabled AND m.method=shipping->>'method';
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
CREATE FUNCTION commerce.register_order_with_local_shipping(shop text,guest text,cart uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE out jsonb; chosen jsonb;
BEGIN
 out:=commerce.register_local_order(shop,guest,cart);
 IF out->>'code' IN ('created','replayed') THEN
  SELECT r.local_shipping INTO chosen FROM commerce.local_cart_receipts r WHERE r.id=cart;
  IF chosen IS NOT NULL THEN out:=out || jsonb_build_object('shipping',chosen); END IF;
 END IF;
 RETURN out;
END $$;
CREATE FUNCTION commerce.guest_orders_with_local_shipping(shop text,guest text)
RETURNS SETOF jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT to_jsonb(x) || CASE WHEN c.local_shipping IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('shipping',c.local_shipping) END
 FROM commerce.guest_local_orders(shop,guest) x
 JOIN commerce.local_orders o ON o.id=x.id
 JOIN commerce.local_cart_receipts c ON c.id=o.cart_id AND c.tenant_id=o.tenant_id AND c.store_id=o.store_id
 ORDER BY x.created_at DESC,x.id DESC;
$$;
ALTER FUNCTION commerce.public_local_shipping(text) OWNER TO commerce_checkout_processor;
ALTER FUNCTION commerce.reserve_cart_with_local_shipping(text,text,uuid,jsonb,jsonb) OWNER TO commerce_checkout_processor;
ALTER FUNCTION commerce.register_order_with_local_shipping(text,text,uuid) OWNER TO commerce_checkout_processor;
ALTER FUNCTION commerce.guest_orders_with_local_shipping(text,text) OWNER TO commerce_checkout_processor;
REVOKE CREATE ON SCHEMA commerce FROM commerce_checkout_processor;
REVOKE EXECUTE ON FUNCTION commerce.public_local_shipping(text),commerce.reserve_cart_with_local_shipping(text,text,uuid,jsonb,jsonb),commerce.register_order_with_local_shipping(text,text,uuid),commerce.guest_orders_with_local_shipping(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.public_local_shipping(text),commerce.reserve_cart_with_local_shipping(text,text,uuid,jsonb,jsonb),commerce.register_order_with_local_shipping(text,text,uuid),commerce.guest_orders_with_local_shipping(text,text) TO commerce_runtime;
REVOKE EXECUTE ON FUNCTION commerce.reserve_local_cart(text,text,uuid,jsonb) FROM commerce_runtime;
COMMIT;
