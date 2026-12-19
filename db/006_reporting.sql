BEGIN;
CREATE POLICY draft_staff_report ON commerce.checkout_drafts FOR SELECT TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','sales','finance']));
GRANT SELECT(tenant_id,store_id,state,quantity,offer_cash_irr,created_at,expires_at) ON commerce.checkout_drafts TO commerce_runtime;
COMMIT;
