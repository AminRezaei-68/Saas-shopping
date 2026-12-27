BEGIN;
-- Keep the original SELECT roles and can_access checks. The uncorrelated subqueries
-- let PostgreSQL compute the visible stores once per statement rather than running
-- the membership lookup for each order, offer and SKU. Never cache across requests.
-- Stores enforce their own RLS. A null store scope still requires a matching membership.
ALTER POLICY offer_staff_read ON commerce.offers USING (
 tenant_id=(SELECT commerce.tenant_scope()) AND store_id IN (
  SELECT s.id FROM commerce.stores s
  WHERE s.tenant_id=(SELECT commerce.tenant_scope())
   AND ((SELECT commerce.store_scope()) IS NULL OR s.id=(SELECT commerce.store_scope()))
   AND commerce.can_access(s.tenant_id,s.id)
 )
);
ALTER POLICY sku_staff_read ON commerce.skus USING (
 tenant_id=(SELECT commerce.tenant_scope()) AND store_id IN (
  SELECT s.id FROM commerce.stores s
  WHERE s.tenant_id=(SELECT commerce.tenant_scope())
   AND ((SELECT commerce.store_scope()) IS NULL OR s.id=(SELECT commerce.store_scope()))
   AND commerce.can_access(s.tenant_id,s.id)
 )
);
ALTER POLICY local_order_staff ON commerce.local_orders USING (
 tenant_id=(SELECT commerce.tenant_scope()) AND store_id IN (
  SELECT s.id FROM commerce.stores s
  WHERE s.tenant_id=(SELECT commerce.tenant_scope())
   AND ((SELECT commerce.store_scope()) IS NULL OR s.id=(SELECT commerce.store_scope()))
   AND commerce.can_access(s.tenant_id,s.id,ARRAY['owner','manager','sales','finance'])
 )
);
COMMIT;
