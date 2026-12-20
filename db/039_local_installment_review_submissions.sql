BEGIN;
ALTER TABLE commerce.local_installment_drafts ADD UNIQUE(tenant_id,store_id,id);

CREATE TABLE commerce.local_installment_review_submissions (
 draft_id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL,
 store_id uuid NOT NULL,
 submitted_by uuid NOT NULL REFERENCES commerce.identities(id),
 submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(tenant_id,store_id,draft_id) REFERENCES commerce.local_installment_drafts(tenant_id,store_id,id)
);
ALTER TABLE commerce.local_installment_review_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.local_installment_review_submissions FORCE ROW LEVEL SECURITY;
CREATE POLICY installment_review_manager_read ON commerce.local_installment_review_submissions FOR SELECT TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY installment_review_manager_submit ON commerce.local_installment_review_submissions FOR INSERT TO commerce_runtime
 WITH CHECK(submitted_by=commerce.actor_scope() AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
GRANT SELECT(draft_id,tenant_id,store_id,submitted_at), INSERT(draft_id,tenant_id,store_id,submitted_by)
 ON commerce.local_installment_review_submissions TO commerce_runtime;

CREATE FUNCTION commerce.validate_installment_review_submission()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('local-installment-draft'),hashtext(NEW.store_id::text));
 IF NOT EXISTS(
  SELECT 1 FROM commerce.local_installment_drafts d
  JOIN commerce.skus k ON k.id=d.sku_id AND k.tenant_id=d.tenant_id AND k.store_id=d.store_id
  JOIN commerce.offers o ON o.id=k.offer_id AND o.tenant_id=k.tenant_id AND o.store_id=k.store_id
  WHERE d.tenant_id=NEW.tenant_id AND d.store_id=NEW.store_id AND d.id=NEW.draft_id
   AND k.active AND k.cash_irr=d.cash_irr AND o.state<>'archived'
   AND NOT EXISTS(SELECT 1 FROM commerce.local_installment_drafts newer
    WHERE newer.tenant_id=d.tenant_id AND newer.store_id=d.store_id AND newer.sku_id=d.sku_id AND newer.version>d.version)
 ) THEN RAISE SQLSTATE 'PC039'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER validate_installment_review_submission BEFORE INSERT ON commerce.local_installment_review_submissions
 FOR EACH ROW EXECUTE FUNCTION commerce.validate_installment_review_submission();
COMMIT;
