BEGIN;
ALTER POLICY sku_staff_insert ON commerce.skus
 WITH CHECK(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','content'])
  AND EXISTS(
   SELECT 1 FROM commerce.offers o
   WHERE o.id=skus.offer_id AND o.tenant_id=skus.tenant_id AND o.store_id=skus.store_id AND o.state='draft'
  ));
COMMIT;
