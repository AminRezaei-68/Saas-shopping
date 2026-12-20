BEGIN;
ALTER TABLE commerce.local_orders ADD UNIQUE(tenant_id,store_id,id);
CREATE TABLE commerce.local_fulfillment_events (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL,
 store_id uuid NOT NULL,
 order_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES commerce.identities(id),
 step smallint NOT NULL CHECK(step BETWEEN 1 AND 3),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(tenant_id,store_id,order_id) REFERENCES commerce.local_orders(tenant_id,store_id,id),
 UNIQUE(tenant_id,store_id,order_id,step)
);
ALTER TABLE commerce.local_fulfillment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.local_fulfillment_events FORCE ROW LEVEL SECURITY;
CREATE POLICY fulfillment_staff_read ON commerce.local_fulfillment_events FOR SELECT TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','sales','finance']));
CREATE POLICY fulfillment_staff_append ON commerce.local_fulfillment_events FOR INSERT TO commerce_runtime
 WITH CHECK(actor_id=commerce.actor_scope() AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','sales']));
GRANT SELECT, INSERT(id,tenant_id,store_id,order_id,actor_id,step) ON commerce.local_fulfillment_events TO commerce_runtime;
CREATE FUNCTION commerce.check_local_fulfillment_step() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE closed timestamptz; deadline timestamptz; old_step smallint;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('local-fulfillment'),hashtext(NEW.order_id::text));
 SELECT o.cancelled_at,o.hold_expires_at INTO closed,deadline FROM commerce.local_orders o
 WHERE o.id=NEW.order_id AND o.tenant_id=NEW.tenant_id AND o.store_id=NEW.store_id;
 SELECT coalesce(max(e.step),0) INTO old_step FROM commerce.local_fulfillment_events e
 WHERE e.tenant_id=NEW.tenant_id AND e.store_id=NEW.store_id AND e.order_id=NEW.order_id;
 IF deadline IS NULL OR closed IS NOT NULL OR deadline<=clock_timestamp() OR NEW.step<>old_step+1
 THEN RAISE SQLSTATE 'PC014'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER local_fulfillment_sequence BEFORE INSERT ON commerce.local_fulfillment_events
 FOR EACH ROW EXECUTE FUNCTION commerce.check_local_fulfillment_step();
CREATE OR REPLACE FUNCTION commerce.cancel_local_order(shop text,guest text,order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE saved commerce.local_orders%ROWTYPE; source commerce.local_cart_receipts%ROWTYPE; d record; at_time timestamptz;
BEGIN
 IF guest IS NULL OR guest !~ '^[0-9a-f]{64}$' OR order_id IS NULL THEN RETURN jsonb_build_object('code','invalid'); END IF;
 SELECT o.* INTO saved FROM commerce.local_orders o JOIN commerce.local_cart_receipts r ON r.id=o.cart_id
 JOIN commerce.stores s ON s.id=o.store_id AND s.tenant_id=o.tenant_id
 WHERE o.id=order_id AND s.slug=shop AND r.guest_hash=guest;
 IF NOT FOUND THEN RETURN jsonb_build_object('code','missing'); END IF;
 PERFORM pg_advisory_xact_lock(hashtext('local-fulfillment'),hashtext(order_id::text));
 PERFORM pg_advisory_xact_lock(hashtext('local-order'),hashtext(saved.cart_id::text));
 SELECT o.* INTO STRICT saved FROM commerce.local_orders o WHERE o.id=order_id;
 IF saved.cancelled_at IS NOT NULL THEN
  RETURN jsonb_build_object('code','replayed','id',saved.id,'cancelledAt',saved.cancelled_at);
 END IF;
 at_time:=clock_timestamp();
 IF saved.hold_expires_at<=at_time THEN RETURN jsonb_build_object('code','expired'); END IF;
 SELECT r.* INTO STRICT source FROM commerce.local_cart_receipts r WHERE r.id=saved.cart_id;
 -- Same lock order as the expiration worker; recheck the held state under each row lock.
 FOR d IN SELECT x.id,x.sku_id,x.quantity FROM commerce.checkout_drafts x
  JOIN jsonb_array_elements(source.receipt->'lines') i(v) ON x.id=(v->>'draftId')::uuid
  WHERE x.tenant_id=saved.tenant_id AND x.store_id=saved.store_id AND x.guest_hash=guest AND x.state='held'
  ORDER BY x.tenant_id,x.store_id,x.sku_id,x.expires_at,x.id FOR UPDATE OF x
 LOOP
  UPDATE commerce.stock_balances b SET reserved=b.reserved-d.quantity
   WHERE b.tenant_id=saved.tenant_id AND b.store_id=saved.store_id AND b.sku_id=d.sku_id AND b.reserved>=d.quantity;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reservation ledger invariant failed'; END IF;
  UPDATE commerce.checkout_drafts SET state='expired' WHERE id=d.id;
 END LOOP;
 UPDATE commerce.local_orders SET cancelled_at=at_time WHERE id=order_id;
 UPDATE commerce.local_cart_receipts SET cancelled_at=at_time WHERE id=saved.cart_id;
 RETURN jsonb_build_object('code','cancelled','id',saved.id,'cancelledAt',at_time);
END $$;
COMMIT;
