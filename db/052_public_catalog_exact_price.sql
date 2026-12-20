BEGIN;
CREATE INDEX skus_visible_exact_price ON commerce.skus(tenant_id,store_id,cash_irr,offer_id) WHERE active;
GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;
CREATE FUNCTION commerce.public_catalog_exact_price(key text,needle text,price bigint,page integer,category text)
RETURNS TABLE(slug text,title text,description text,cash_irr bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH RECURSIVE selected(id) AS (
  SELECT c.id FROM commerce.categories c WHERE c.slug=category
  UNION
  SELECT c.id FROM commerce.categories c JOIN selected p ON c.parent_id=p.id
 ), target_store AS MATERIALIZED (
  SELECT s.id,s.tenant_id FROM commerce.stores s WHERE s.slug=key
 ), candidates AS (
  SELECT o.id,o.tenant_id,o.store_id,o.slug,o.title,o.description,o.created_at
  FROM target_store s JOIN commerce.offers o ON o.tenant_id=s.tenant_id AND o.store_id=s.id
  WHERE category IS NULL AND o.state='published' AND length(needle)<=160 AND strpos(o.search_title,needle)>0
  UNION ALL
  SELECT o.id,o.tenant_id,o.store_id,o.slug,o.title,o.description,o.created_at
  FROM selected c CROSS JOIN target_store s
  JOIN commerce.offers o ON o.tenant_id=s.tenant_id AND o.store_id=s.id AND o.category_id=c.id
  WHERE category IS NOT NULL AND o.state='published' AND length(needle)<=160 AND strpos(o.search_title,needle)>0

 ), eligible AS (
  SELECT DISTINCT k.tenant_id,k.store_id,k.offer_id
  FROM target_store s JOIN commerce.skus k ON k.tenant_id=s.tenant_id AND k.store_id=s.id
  WHERE k.active AND k.cash_irr=price
 )
 SELECT o.slug,o.title,o.description,price
 FROM candidates o
 JOIN eligible k ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
 WHERE NOT EXISTS (
  SELECT 1 FROM commerce.skus cheaper
  WHERE cheaper.tenant_id=o.tenant_id AND cheaper.store_id=o.store_id AND cheaper.offer_id=o.id
   AND cheaper.active AND cheaper.cash_irr<price
 )
 ORDER BY o.created_at DESC,o.id
 LIMIT 25 OFFSET greatest(0,least(coalesce(page,1),250)-1)*24
$$;
ALTER FUNCTION commerce.public_catalog_exact_price(text,text,bigint,integer,text) OWNER TO commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.public_catalog_exact_price(text,text,bigint,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.public_catalog_exact_price(text,text,bigint,integer,text) TO commerce_runtime;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
COMMIT;
