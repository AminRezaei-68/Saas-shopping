BEGIN;
GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;
CREATE FUNCTION commerce.benchmark_high_floor(key text,needle text,ordering text,minimum bigint,maximum bigint,page integer,category text)
RETURNS TABLE(slug text,title text,description text,cash_irr bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH RECURSIVE selected(id) AS (
  SELECT c.id FROM commerce.categories c WHERE c.slug=category
  UNION
  SELECT c.id FROM commerce.categories c JOIN selected p ON c.parent_id=p.id
 ), recent AS MATERIALIZED (
  SELECT o.*
  FROM commerce.stores s
  CROSS JOIN LATERAL (
   SELECT a.id,a.tenant_id,a.store_id
   FROM commerce.offers a
   WHERE a.tenant_id=s.tenant_id AND a.store_id=s.id AND a.state='published'
    AND length(needle)<=160 AND strpos(a.search_title,needle)>0
    AND (category IS NULL OR a.category_id IN (SELECT id FROM selected))
   ORDER BY a.created_at DESC,a.id
   LIMIT (96*greatest(1,least(coalesce(page,1),2)))
  ) o
  WHERE s.slug=key AND ordering='high' AND coalesce(page,1) BETWEEN 1 AND 2
 ), safe_floor AS MATERIALIZED (
  -- A subset's kth highest true minimum cannot exceed the full set's kth highest.
  -- Keeping the floor inclusive preserves all products at the boundary price.
  SELECT p.price FROM recent o
  CROSS JOIN LATERAL (
   SELECT min(k.cash_irr) AS price FROM commerce.skus k
   WHERE k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id AND k.active
  ) p
  WHERE p.price BETWEEN minimum AND maximum
  ORDER BY p.price DESC
  LIMIT 1 OFFSET (24*greatest(1,least(coalesce(page,1),2)))
 ), routed AS (
  SELECT coalesce((SELECT price FROM safe_floor),minimum) AS floor
 ), result AS (
  SELECT x.* FROM routed f
  CROSS JOIN LATERAL commerce.public_catalog_bounded_price(key,needle,ordering,f.floor,maximum,page,category)
   WITH ORDINALITY AS x
 )
 SELECT r.slug,r.title,r.description,r.cash_irr FROM result r ORDER BY r.ordinality
$$;
ALTER FUNCTION commerce.benchmark_high_floor(text,text,text,bigint,bigint,integer,text) OWNER TO commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.benchmark_high_floor(text,text,text,bigint,bigint,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.benchmark_high_floor(text,text,text,bigint,bigint,integer,text) TO commerce_runtime;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
COMMIT;
