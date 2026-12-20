BEGIN;
ALTER TABLE commerce.local_shipping_methods ADD COLUMN revision uuid NOT NULL DEFAULT gen_random_uuid();
CREATE POLICY shipping_manager_read ON commerce.local_shipping_methods FOR SELECT TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY shipping_manager_create ON commerce.local_shipping_methods FOR INSERT TO commerce_runtime
 WITH CHECK(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY shipping_manager_edit ON commerce.local_shipping_methods FOR UPDATE TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']))
 WITH CHECK(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
GRANT SELECT ON commerce.local_shipping_methods TO commerce_runtime;
GRANT INSERT(tenant_id,store_id,method,cash_irr,enabled,revision),
 UPDATE(cash_irr,enabled,revision) ON commerce.local_shipping_methods TO commerce_runtime;
COMMIT;
