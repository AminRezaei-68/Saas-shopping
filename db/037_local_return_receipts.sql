BEGIN;
ALTER TABLE commerce.local_returns ADD UNIQUE(tenant_id,store_id,id);
CREATE TABLE commerce.local_return_receipts (
 return_id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL,
 store_id uuid NOT NULL,
 received_by uuid NOT NULL REFERENCES commerce.identities(id),
 received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(tenant_id,store_id,return_id) REFERENCES commerce.local_returns(tenant_id,store_id,id)
);
ALTER TABLE commerce.local_return_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.local_return_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY return_receipt_manager_read ON commerce.local_return_receipts FOR SELECT TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY return_receipt_manager_record ON commerce.local_return_receipts FOR INSERT TO commerce_runtime
 WITH CHECK(received_by=commerce.actor_scope() AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY return_receipt_guest_read ON commerce.local_return_receipts FOR SELECT TO commerce_checkout_processor
 USING(return_id::text=current_setting('commerce.local_return_receipt',true));
GRANT SELECT(return_id,tenant_id,store_id,received_at) ON commerce.local_return_receipts TO commerce_runtime,commerce_checkout_processor;
GRANT INSERT(return_id,tenant_id,store_id,received_by) ON commerce.local_return_receipts TO commerce_runtime;
CREATE FUNCTION commerce.validate_local_return_receipt() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM commerce.local_returns r
  WHERE r.tenant_id=NEW.tenant_id AND r.store_id=NEW.store_id AND r.id=NEW.return_id AND r.decision='approved')
 THEN RAISE SQLSTATE 'PC037'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER validate_local_return_receipt BEFORE INSERT ON commerce.local_return_receipts
 FOR EACH ROW EXECUTE FUNCTION commerce.validate_local_return_receipt();
CREATE OR REPLACE FUNCTION commerce.guest_local_return(shop text,guest text,target uuid,write_request boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET commerce.local_return_receipt='' AS $$
DECLARE owned record; req record; fresh boolean:=false; received timestamptz;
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
 PERFORM set_config('commerce.local_return_receipt',req.id::text,true);
 SELECT e.received_at INTO received FROM commerce.local_return_receipts e
 WHERE e.tenant_id=owned.tenant_id AND e.store_id=owned.store_id AND e.return_id=req.id;
 RETURN jsonb_build_object('code',CASE WHEN fresh THEN 'created' ELSE 'read' END,
   'status',coalesce(req.decision,'pending'),'requestedAt',req.requested_at,'decidedAt',req.decided_at) ||
  CASE WHEN received IS NOT NULL THEN jsonb_build_object('receivedAt',received) ELSE '{}'::jsonb END;
END $$;
COMMIT;
