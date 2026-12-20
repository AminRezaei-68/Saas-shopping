BEGIN;
ALTER TABLE commerce.local_orders ADD COLUMN fulfillment_method text
 CHECK(fulfillment_method IS NULL OR fulfillment_method IN ('pickup','seller_delivery'));
GRANT SELECT(fulfillment_method) ON commerce.local_orders TO commerce_runtime;
UPDATE commerce.local_orders o SET fulfillment_method=r.local_shipping->>'method'
 FROM commerce.local_cart_receipts r WHERE r.tenant_id=o.tenant_id AND r.store_id=o.store_id AND r.id=o.cart_id
 AND r.local_shipping->>'method' IN ('pickup','seller_delivery');
CREATE FUNCTION commerce.capture_local_fulfillment_method()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 SELECT r.local_shipping->>'method' INTO NEW.fulfillment_method FROM commerce.local_cart_receipts r
 WHERE r.tenant_id=NEW.tenant_id AND r.store_id=NEW.store_id AND r.id=NEW.cart_id;
 RETURN NEW;
END $$;
CREATE TRIGGER local_order_fulfillment_method BEFORE INSERT ON commerce.local_orders
 FOR EACH ROW EXECUTE FUNCTION commerce.capture_local_fulfillment_method();

-- Keep existing carrier-simulation references; in-person pickup never uses one.
ALTER TABLE commerce.local_fulfillment_events ALTER COLUMN simulation_tracking_code DROP EXPRESSION;
UPDATE commerce.local_fulfillment_events e SET simulation_tracking_code=NULL
 FROM commerce.local_orders o WHERE o.tenant_id=e.tenant_id AND o.store_id=e.store_id AND o.id=e.order_id
 AND o.fulfillment_method='pickup' AND e.simulation_tracking_code IS NOT NULL;
ALTER TABLE commerce.local_fulfillment_events ADD CONSTRAINT local_tracking_shape CHECK(
 simulation_tracking_code IS NULL OR (step=2 AND simulation_tracking_code='DEMO-' || upper(id::text)));
CREATE OR REPLACE FUNCTION commerce.check_local_fulfillment_step() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE closed timestamptz; deadline timestamptz; old_step smallint; method text;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('local-fulfillment'),hashtext(NEW.order_id::text));
 SELECT o.cancelled_at,o.hold_expires_at,o.fulfillment_method INTO closed,deadline,method FROM commerce.local_orders o
 WHERE o.id=NEW.order_id AND o.tenant_id=NEW.tenant_id AND o.store_id=NEW.store_id;
 SELECT coalesce(max(e.step),0) INTO old_step FROM commerce.local_fulfillment_events e
 WHERE e.tenant_id=NEW.tenant_id AND e.store_id=NEW.store_id AND e.order_id=NEW.order_id;
 IF deadline IS NULL OR closed IS NOT NULL OR deadline<=clock_timestamp() OR NEW.step<>old_step+1
 THEN RAISE SQLSTATE 'PC014'; END IF;
 NEW.simulation_tracking_code:=CASE WHEN NEW.step=2 AND method IS DISTINCT FROM 'pickup' THEN 'DEMO-' || upper(NEW.id::text) END;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION commerce.guest_local_tracking(shop text,guest text,target uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET commerce.tracking_order='' AS $$
DECLARE owned record; progress smallint; tracking text;
BEGIN
 IF guest IS NULL OR guest !~ '^[0-9a-f]{64}$' OR target IS NULL THEN RETURN NULL; END IF;
 SELECT o.id,o.tenant_id,o.store_id,o.cancelled_at,o.fulfillment_method INTO owned
 FROM commerce.local_orders o
 JOIN commerce.stores s ON s.id=o.store_id AND s.tenant_id=o.tenant_id
 JOIN commerce.local_cart_receipts c ON c.id=o.cart_id AND c.tenant_id=o.tenant_id AND c.store_id=o.store_id
 WHERE o.id=target AND s.slug=shop AND c.guest_hash=guest;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF owned.cancelled_at IS NOT NULL THEN
  RETURN jsonb_strip_nulls(jsonb_build_object('status','cancelled','simulation',true,
   'fulfillmentMethod',CASE WHEN owned.fulfillment_method='pickup' THEN 'pickup' END));
 END IF;
 PERFORM set_config('commerce.tracking_order',owned.id::text,true);
 SELECT coalesce(max(e.step),0),max(e.simulation_tracking_code) INTO progress,tracking FROM commerce.local_fulfillment_events e
 WHERE e.tenant_id=owned.tenant_id AND e.store_id=owned.store_id AND e.order_id=owned.id;
 IF owned.fulfillment_method='pickup' THEN
  RETURN jsonb_build_object('status',(ARRAY['registered','preparing','ready_pickup','picked_up'])[progress+1],
   'simulation',true,'fulfillmentMethod','pickup');
 END IF;
 RETURN jsonb_strip_nulls(jsonb_build_object(
  'status',(ARRAY['registered','preparing','shipped','delivered'])[progress+1],
  'simulation',true,'trackingCode',tracking));
END $$;
COMMIT;
