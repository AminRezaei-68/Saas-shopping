BEGIN;
GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;
CREATE FUNCTION commerce.public_catalog_bounded_price(key text,needle text,ordering text,minimum bigint,maximum bigint,page integer,category text)
RETURNS TABLE(slug text,title text,description text,cash_irr bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH RECURSIVE selected(id) AS (
  SELECT c.id FROM commerce.categories c WHERE c.slug=category
  UNION
  SELECT c.id FROM commerce.categories c JOIN selected p ON c.parent_id=p.id
 ), target_store AS MATERIALIZED (
  SELECT s.id,s.tenant_id FROM commerce.stores s WHERE s.slug=key
 ), candidates AS MATERIALIZED (
  SELECT o.id,o.tenant_id,o.store_id,o.slug,o.title,o.description,o.created_at
  FROM target_store s JOIN commerce.offers o ON o.tenant_id=s.tenant_id AND o.store_id=s.id
  WHERE category IS NULL AND o.state='published' AND length(needle)<=160 AND strpos(o.search_title,needle)>0
  UNION ALL
  SELECT o.id,o.tenant_id,o.store_id,o.slug,o.title,o.description,o.created_at
  FROM selected c CROSS JOIN target_store s
  JOIN commerce.offers o ON o.tenant_id=s.tenant_id AND o.store_id=s.id AND o.category_id=c.id
  WHERE category IS NOT NULL AND o.state='published' AND length(needle)<=160 AND strpos(o.search_title,needle)>0

 ), eligible AS (
  SELECT k.tenant_id,k.store_id,k.offer_id,min(k.cash_irr) AS price
  FROM target_store s JOIN commerce.skus k ON k.tenant_id=s.tenant_id AND k.store_id=s.id
  WHERE k.active AND k.cash_irr BETWEEN minimum AND maximum
  GROUP BY k.tenant_id,k.store_id,k.offer_id
 ), matches AS (
  SELECT o.id,o.slug,o.title,o.description,o.created_at,k.price
  FROM candidates o
  JOIN eligible k ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
  WHERE NOT EXISTS (
   SELECT 1 FROM commerce.skus cheaper
   WHERE cheaper.tenant_id=o.tenant_id AND cheaper.store_id=o.store_id AND cheaper.offer_id=o.id
    AND cheaper.active AND cheaper.cash_irr<minimum
  )
 )
 SELECT m.slug,m.title,m.description,m.price FROM matches m
 ORDER BY CASE WHEN ordering='low' THEN m.price END,
          CASE WHEN ordering='high' THEN m.price END DESC,m.created_at DESC,m.id
 LIMIT 25 OFFSET greatest(0,least(coalesce(page,1),250)-1)*24
$$;
ALTER FUNCTION commerce.public_catalog_bounded_price(text,text,text,bigint,bigint,integer,text) OWNER TO commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.public_catalog_bounded_price(text,text,text,bigint,bigint,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.public_catalog_bounded_price(text,text,text,bigint,bigint,integer,text) TO commerce_runtime;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
COMMIT;
