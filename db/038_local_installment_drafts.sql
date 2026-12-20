BEGIN;
CREATE TABLE commerce.local_installment_drafts (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL,
 store_id uuid NOT NULL,
 sku_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES commerce.identities(id),
 request_id uuid NOT NULL,
 version integer NOT NULL CHECK(version BETWEEN 1 AND 1000000),
 cash_irr bigint NOT NULL CHECK(cash_irr>0),
 total_irr bigint NOT NULL CHECK(total_irr>=cash_irr AND total_irr<=9000000000000000000),
 down_irr bigint NOT NULL CHECK(down_irr>=0 AND down_irr<total_irr),
 installment_count smallint NOT NULL CHECK(installment_count BETWEEN 1 AND 36 AND total_irr-down_irr>=installment_count),
 schedule jsonb NOT NULL CHECK(jsonb_typeof(schedule)='array' AND jsonb_array_length(schedule)=installment_count),
 reference_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(tenant_id,store_id,sku_id) REFERENCES commerce.skus(tenant_id,store_id,id),
 UNIQUE(tenant_id,store_id,sku_id,version),UNIQUE(tenant_id,store_id,request_id)
);
ALTER TABLE commerce.local_installment_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.local_installment_drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY installment_draft_manager_read ON commerce.local_installment_drafts FOR SELECT TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY installment_draft_manager_insert ON commerce.local_installment_drafts FOR INSERT TO commerce_runtime
 WITH CHECK(actor_id=commerce.actor_scope() AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
GRANT SELECT, INSERT(id,tenant_id,store_id,sku_id,actor_id,request_id,version,cash_irr,total_irr,down_irr,installment_count,schedule,reference_at)
 ON commerce.local_installment_drafts TO commerce_runtime;
COMMIT;
