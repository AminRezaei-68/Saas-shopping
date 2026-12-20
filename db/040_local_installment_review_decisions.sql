BEGIN;
ALTER TABLE commerce.local_installment_review_submissions ADD UNIQUE(tenant_id,store_id,draft_id);
CREATE TABLE commerce.local_installment_review_decisions (
 draft_id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL,
 store_id uuid NOT NULL,
 decided_by uuid NOT NULL REFERENCES commerce.identities(id),
 decision text NOT NULL CHECK(decision IN ('checked','changes_requested')),
 decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(tenant_id,store_id,draft_id) REFERENCES commerce.local_installment_review_submissions(tenant_id,store_id,draft_id)
);
ALTER TABLE commerce.local_installment_review_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.local_installment_review_decisions FORCE ROW LEVEL SECURITY;
CREATE POLICY installment_review_decision_read ON commerce.local_installment_review_decisions FOR SELECT TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY installment_review_owner_decision ON commerce.local_installment_review_decisions FOR INSERT TO commerce_runtime
 WITH CHECK(decided_by=commerce.actor_scope() AND commerce.can_access(tenant_id,store_id,ARRAY['owner']));
GRANT SELECT(draft_id,tenant_id,store_id,decision,decided_at), INSERT(draft_id,tenant_id,store_id,decision,decided_by)
 ON commerce.local_installment_review_decisions TO commerce_runtime;

CREATE FUNCTION commerce.validate_installment_review_decision()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('local-installment-draft'),hashtext(NEW.store_id::text));
 IF NOT EXISTS(
  SELECT 1 FROM commerce.local_installment_drafts d
  JOIN commerce.skus k ON k.id=d.sku_id AND k.tenant_id=d.tenant_id AND k.store_id=d.store_id
  JOIN commerce.offers o ON o.id=k.offer_id AND o.tenant_id=k.tenant_id AND o.store_id=k.store_id
  WHERE d.tenant_id=NEW.tenant_id AND d.store_id=NEW.store_id AND d.id=NEW.draft_id
   AND k.active AND k.cash_irr=d.cash_irr AND o.state<>'archived'
   AND NOT EXISTS(SELECT 1 FROM commerce.local_installment_drafts n
    WHERE n.tenant_id=d.tenant_id AND n.store_id=d.store_id AND n.sku_id=d.sku_id AND n.version>d.version)
 ) THEN RAISE SQLSTATE 'PC040'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER validate_installment_review_decision BEFORE INSERT ON commerce.local_installment_review_decisions
 FOR EACH ROW EXECUTE FUNCTION commerce.validate_installment_review_decision();
COMMIT;
