BEGIN;
ALTER TABLE commerce.local_installment_drafts ADD COLUMN step_months smallint NOT NULL DEFAULT 1
 CHECK(step_months IN (1,2,3,6) AND step_months*installment_count<=72);
GRANT INSERT(step_months) ON commerce.local_installment_drafts TO commerce_runtime;
COMMIT;
