BEGIN;
CREATE OR REPLACE FUNCTION commerce.public_shop_categories(key text)
RETURNS TABLE(slug text,label text,parent_slug text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH RECURSIVE target_store AS MATERIALIZED (
  SELECT s.id,s.tenant_id FROM commerce.stores s WHERE s.slug=key
 ), visible(id) AS (
  SELECT DISTINCT o.category_id
  FROM target_store s JOIN commerce.offers o ON o.tenant_id=s.tenant_id AND o.store_id=s.id
  WHERE o.state='published' AND o.category_id IS NOT NULL AND EXISTS (
   SELECT 1 FROM commerce.skus k
   WHERE k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id AND k.active
  )
  UNION
  SELECT c.parent_id FROM commerce.categories c JOIN visible v ON c.id=v.id WHERE c.parent_id IS NOT NULL
 )
 SELECT c.slug,c.label,p.slug FROM visible v JOIN commerce.categories c ON c.id=v.id
 LEFT JOIN commerce.categories p ON p.id=c.parent_id ORDER BY c.label,c.slug LIMIT 100
$$;
COMMIT;
