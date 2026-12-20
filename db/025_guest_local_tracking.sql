BEGIN;
CREATE POLICY checkout_own_tracking_steps ON commerce.local_fulfillment_events FOR SELECT TO commerce_checkout_processor
 USING(step IN (1,2) AND order_id::text=current_setting('commerce.tracking_order',true));
GRANT CREATE ON SCHEMA commerce TO commerce_checkout_processor;
CREATE FUNCTION commerce.guest_local_tracking(shop text,guest text,target uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET commerce.tracking_order='' AS $$
DECLARE owned record; progress smallint;
BEGIN
 IF guest IS NULL OR guest !~ '^[0-9a-f]{64}$' OR target IS NULL THEN RETURN NULL; END IF;
 SELECT o.id,o.tenant_id,o.store_id,o.cancelled_at INTO owned
 FROM commerce.local_orders o
 JOIN commerce.stores s ON s.id=o.store_id AND s.tenant_id=o.tenant_id
 JOIN commerce.local_cart_receipts c ON c.id=o.cart_id AND c.tenant_id=o.tenant_id AND c.store_id=o.store_id
 WHERE o.id=target AND s.slug=shop AND c.guest_hash=guest;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF owned.cancelled_at IS NOT NULL THEN RETURN jsonb_build_object('status','cancelled','simulation',true); END IF;
 PERFORM set_config('commerce.tracking_order',owned.id::text,true);
 SELECT coalesce(max(e.step),0) INTO progress FROM commerce.local_fulfillment_events e
 WHERE e.tenant_id=owned.tenant_id AND e.store_id=owned.store_id AND e.order_id=owned.id;
 RETURN jsonb_build_object('status',(ARRAY['registered','preparing','shipped','delivered'])[progress+1],'simulation',true);
END $$;
ALTER FUNCTION commerce.guest_local_tracking(text,text,uuid) OWNER TO commerce_checkout_processor;
REVOKE CREATE ON SCHEMA commerce FROM commerce_checkout_processor;
REVOKE EXECUTE ON FUNCTION commerce.guest_local_tracking(text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.guest_local_tracking(text,text,uuid) TO commerce_runtime;
COMMIT;
