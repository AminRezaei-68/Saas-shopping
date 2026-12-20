BEGIN;
CREATE TABLE commerce.local_returns (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL,
 store_id uuid NOT NULL,
 order_id uuid NOT NULL UNIQUE,
 delivery_step smallint NOT NULL DEFAULT 3 CHECK(delivery_step=3),
 requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 decision text CHECK(decision IN ('approved','declined')),
 decided_at timestamptz,
 decided_by uuid REFERENCES commerce.identities(id),
 CHECK((decision IS NULL)=(decided_at IS NULL) AND (decision IS NULL)=(decided_by IS NULL)),
 FOREIGN KEY(tenant_id,store_id,order_id,delivery_step)
  REFERENCES commerce.local_fulfillment_events(tenant_id,store_id,order_id,step)
);
CREATE INDEX local_returns_queue ON commerce.local_returns(tenant_id,store_id,decided_at NULLS FIRST,requested_at DESC,id);
ALTER TABLE commerce.local_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.local_returns FORCE ROW LEVEL SECURITY;
CREATE POLICY return_processor_read ON commerce.local_returns FOR SELECT TO commerce_checkout_processor USING(true);
CREATE POLICY return_processor_create ON commerce.local_returns FOR INSERT TO commerce_checkout_processor WITH CHECK(decision IS NULL);
CREATE POLICY return_manager_read ON commerce.local_returns FOR SELECT TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY return_manager_decide ON commerce.local_returns FOR UPDATE TO commerce_runtime
 USING(decision IS NULL AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']))
 WITH CHECK(decision IS NOT NULL AND decided_by=commerce.actor_scope() AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
GRANT SELECT(id,tenant_id,store_id,order_id,requested_at,decision,decided_at),
 UPDATE(decision,decided_at,decided_by) ON commerce.local_returns TO commerce_runtime;
GRANT SELECT(id,order_id,requested_at,decision,decided_at),
 INSERT(id,tenant_id,store_id,order_id) ON commerce.local_returns TO commerce_checkout_processor;
GRANT SELECT(tenant_id,store_id,order_id,step) ON commerce.local_fulfillment_events TO commerce_checkout_processor;
CREATE POLICY checkout_delivered_read ON commerce.local_fulfillment_events FOR SELECT TO commerce_checkout_processor USING(step=3);

GRANT CREATE ON SCHEMA commerce TO commerce_checkout_processor;
CREATE FUNCTION commerce.guest_local_return(shop text,guest text,target uuid,write_request boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE owned record; req record; fresh boolean:=false;
BEGIN
 IF guest IS NULL OR guest !~ '^[0-9a-f]{64}$' OR target IS NULL OR write_request IS NULL THEN
  RETURN jsonb_build_object('code','invalid');
 END IF;
 SELECT o.id,o.tenant_id,o.store_id,o.cancelled_at INTO owned
 FROM commerce.local_orders o
 JOIN commerce.stores s ON s.id=o.store_id AND s.tenant_id=o.tenant_id
 JOIN commerce.local_cart_receipts c ON c.id=o.cart_id AND c.tenant_id=o.tenant_id AND c.store_id=o.store_id
 WHERE o.id=target AND s.slug=shop AND c.guest_hash=guest;
 IF NOT FOUND THEN RETURN jsonb_build_object('code','missing'); END IF;
 IF owned.cancelled_at IS NOT NULL OR NOT EXISTS(
  SELECT 1 FROM commerce.local_fulfillment_events e
   WHERE e.tenant_id=owned.tenant_id AND e.store_id=owned.store_id AND e.order_id=target AND e.step=3
 ) THEN RETURN jsonb_build_object('code','ineligible'); END IF;
 IF write_request THEN
  INSERT INTO commerce.local_returns(id,tenant_id,store_id,order_id)
   VALUES(gen_random_uuid(),owned.tenant_id,owned.store_id,target) ON CONFLICT(order_id) DO NOTHING
   RETURNING id,requested_at,decision,decided_at INTO req;
  fresh:=FOUND;
 END IF;
 IF NOT fresh THEN
  SELECT q.id,q.requested_at,q.decision,q.decided_at INTO req FROM commerce.local_returns q WHERE q.order_id=target;
  IF NOT FOUND THEN RETURN jsonb_build_object('code','eligible'); END IF;
 END IF;
 RETURN jsonb_build_object('code',CASE WHEN fresh THEN 'created' ELSE 'read' END,
   'status',coalesce(req.decision,'pending'),'requestedAt',req.requested_at,'decidedAt',req.decided_at);
END $$;
ALTER FUNCTION commerce.guest_local_return(text,text,uuid,boolean) OWNER TO commerce_checkout_processor;
REVOKE CREATE ON SCHEMA commerce FROM commerce_checkout_processor;
REVOKE EXECUTE ON FUNCTION commerce.guest_local_return(text,text,uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.guest_local_return(text,text,uuid,boolean) TO commerce_runtime;

-- The existing cancellation/fulfillment lock serializes cancellation with the final delivery event.
CREATE FUNCTION commerce.prevent_delivered_local_cancellation() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM commerce.local_fulfillment_events e
  WHERE e.tenant_id=OLD.tenant_id AND e.store_id=OLD.store_id AND e.order_id=OLD.id AND e.step=3)
 THEN RAISE SQLSTATE 'PC024'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER local_order_no_cancellation_after_delivery BEFORE UPDATE OF cancelled_at ON commerce.local_orders
 FOR EACH ROW WHEN (OLD.cancelled_at IS NULL AND NEW.cancelled_at IS NOT NULL)
 EXECUTE FUNCTION commerce.prevent_delivered_local_cancellation();
COMMIT;
