BEGIN;
ALTER TABLE commerce.local_installment_review_decisions
 ADD COLUMN reason text CHECK(reason IN ('amounts','schedule','presentation'));
-- Historical decisions had no reason; preserve them, but enforce a reason on new corrections.
ALTER TABLE commerce.local_installment_review_decisions ADD CONSTRAINT installment_review_reason_required
 CHECK ((decision='changes_requested')=(reason IS NOT NULL)) NOT VALID;
GRANT SELECT(reason),INSERT(reason) ON commerce.local_installment_review_decisions TO commerce_runtime;
COMMIT;
