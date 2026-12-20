BEGIN;
CREATE POLICY price_history_staff_read ON commerce.sku_price_history FOR SELECT TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
GRANT SELECT(tenant_id,store_id,sku_id,previous_cash_irr,cash_irr,created_at,revision)
 ON commerce.sku_price_history TO commerce_runtime;
COMMIT;
