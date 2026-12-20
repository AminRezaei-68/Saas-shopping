BEGIN;
CREATE TABLE commerce.local_payment_exercise_attempts(
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL,
 store_id uuid NOT NULL,
 order_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES commerce.identities(id),
 request_id uuid NOT NULL,
 fixture_merchant text NOT NULL CHECK(fixture_merchant ~ '^fixture-[a-z0-9][a-z0-9-]{0,31}$'),
 amount_irr numeric(19,0) NOT NULL CHECK(amount_irr>0 AND amount_irr<=9000000000000000000),
 provider_unit text NOT NULL CHECK(provider_unit IN ('IRR','IRT') AND (provider_unit<>'IRT' OR mod(amount_irr,10)=0)),
 state text NOT NULL DEFAULT 'awaiting_verification'
  CHECK(state IN ('awaiting_verification','needs_reconciliation','simulated_verified','simulated_declined')),
 reason text CHECK(reason IN ('provider_unavailable','provider_status_unknown','evidence_mismatch','hold_expired')),
 hold_until timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK((state='needs_reconciliation')=(reason IS NOT NULL)),
 CHECK(hold_until>created_at AND hold_until<=created_at+interval '15 minutes'),
 UNIQUE(tenant_id,store_id,id), UNIQUE(tenant_id,store_id,order_id), UNIQUE(tenant_id,store_id,request_id),
 FOREIGN KEY(tenant_id,store_id,order_id) REFERENCES commerce.local_orders(tenant_id,store_id,id)
);
ALTER TABLE commerce.local_payment_exercise_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.local_payment_exercise_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY payment_exercise_read ON commerce.local_payment_exercise_attempts FOR SELECT TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY payment_exercise_insert ON commerce.local_payment_exercise_attempts FOR INSERT TO commerce_runtime
 WITH CHECK(actor_id=commerce.actor_scope() AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY payment_exercise_update ON commerce.local_payment_exercise_attempts FOR UPDATE TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']))
 WITH CHECK(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
GRANT SELECT, INSERT(id,tenant_id,store_id,order_id,actor_id,request_id,fixture_merchant,amount_irr,provider_unit,hold_until,created_at)
 ON commerce.local_payment_exercise_attempts TO commerce_runtime;
GRANT UPDATE(state,reason,updated_at) ON commerce.local_payment_exercise_attempts TO commerce_runtime;

CREATE FUNCTION commerce.payment_exercise_keep_terminal() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF OLD.state IN ('simulated_verified','simulated_declined') OR NEW.state='awaiting_verification'
 THEN RAISE SQLSTATE 'PC036'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payment_exercise_keep_terminal BEFORE UPDATE ON commerce.local_payment_exercise_attempts
 FOR EACH ROW EXECUTE FUNCTION commerce.payment_exercise_keep_terminal();

-- Copy only the final aggregate into the order. Staff never need access to the
-- cart receipt or its guest token to exercise an already confirmed amount.
ALTER TABLE commerce.local_orders ADD COLUMN exercise_total_irr numeric(25,0) CHECK(exercise_total_irr>=0);
GRANT SELECT(exercise_total_irr) ON commerce.local_orders TO commerce_runtime;
UPDATE commerce.local_orders o SET exercise_total_irr=o.goods_subtotal_irr+(r.local_shipping->>'cashIrr')::numeric
 FROM commerce.local_cart_receipts r WHERE r.tenant_id=o.tenant_id AND r.store_id=o.store_id AND r.id=o.cart_id
 AND r.local_shipping->>'method' IN ('pickup','seller_delivery')
 AND (r.local_shipping->>'cashIrr') ~ '^(0|[1-9][0-9]{0,17})$';
CREATE FUNCTION commerce.capture_payment_exercise_total()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 SELECT NEW.goods_subtotal_irr+(r.local_shipping->>'cashIrr')::numeric INTO NEW.exercise_total_irr
 FROM commerce.local_cart_receipts r
 WHERE r.tenant_id=NEW.tenant_id AND r.store_id=NEW.store_id AND r.id=NEW.cart_id
  AND r.local_shipping->>'method' IN ('pickup','seller_delivery')
  AND (r.local_shipping->>'cashIrr') ~ '^(0|[1-9][0-9]{0,17})$';
 RETURN NEW;
END $$;
CREATE TRIGGER local_order_exercise_total BEFORE INSERT ON commerce.local_orders
 FOR EACH ROW EXECUTE FUNCTION commerce.capture_payment_exercise_total();
COMMIT;
