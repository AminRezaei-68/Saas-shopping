BEGIN;
GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;
CREATE FUNCTION commerce.benchmark_sparse_tie_combined(key text,needle text,ordering text,minimum bigint,maximum bigint,page integer,category text)
RETURNS TABLE(slug text,title text,description text,cash_irr bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH RECURSIVE selected(id) AS (
  SELECT c.id FROM commerce.categories c WHERE c.slug=category
  UNION
  SELECT c.id FROM commerce.categories c JOIN selected p ON c.parent_id=p.id
 ), candidate AS MATERIALIZED (
  SELECT o.*
  FROM commerce.stores s
  CROSS JOIN LATERAL (
   SELECT a.id,a.tenant_id,a.store_id,a.slug,a.title,a.description,a.created_at
   FROM commerce.offers a WHERE a.tenant_id=s.tenant_id AND a.store_id=s.id AND a.state='published'
    AND length(needle) BETWEEN 1 AND 160 AND strpos(a.search_title,needle)>0
    AND (category IS NULL OR a.category_id IN (SELECT id FROM selected))
   ORDER BY a.created_at DESC,a.id LIMIT 65
  ) o WHERE s.slug=key
 ), sparse AS MATERIALIZED (
  SELECT length(needle) BETWEEN 1 AND 160 AND count(*)<=64 AS complete FROM candidate
 ), reading_bounds AS MATERIALIZED (
  SELECT minimum AS lo,maximum AS hi FROM sparse WHERE complete
  UNION ALL
  SELECT floor_price.price AS lo,floor_price.price AS hi
  FROM (SELECT * FROM sparse WHERE NOT complete AND ordering='low'
   AND coalesce(page,1) BETWEEN 1 AND 2 AND length(needle) BETWEEN 1 AND 160 OFFSET 0) dense
  JOIN commerce.stores s ON s.slug=key
  CROSS JOIN LATERAL (
   SELECT k.cash_irr AS price FROM commerce.skus k
   WHERE k.tenant_id=s.tenant_id AND k.store_id=s.id AND k.active AND k.cash_irr BETWEEN minimum AND maximum
   ORDER BY k.cash_irr LIMIT 1
  ) floor_price
 ), local_page AS MATERIALIZED (
  SELECT o.slug,o.title,o.description,k.price AS cash_irr,
   row_number() OVER (ORDER BY CASE WHEN ordering='low' THEN k.price END,
    CASE WHEN ordering='high' THEN k.price END DESC,o.created_at DESC,o.id) AS ordinality
  FROM reading_bounds b CROSS JOIN candidate o CROSS JOIN LATERAL (
   SELECT min(k.cash_irr) AS price FROM commerce.skus k
   WHERE k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id AND k.active
  ) k
  WHERE k.price BETWEEN b.lo AND b.hi
  ORDER BY ordinality
  LIMIT 25 OFFSET greatest(0,least(coalesce(page,1),250)-1)*24
 ), accepted AS MATERIALIZED (
  -- A complete shortlist needs no lookahead proof. A truncated head may be
  -- used only if 25 lowest-price products are found in the requested slice.
  SELECT (SELECT complete FROM sparse) OR count(*)=25 AS complete FROM local_page
 ), fallback AS (
  SELECT x.* FROM (SELECT * FROM accepted WHERE NOT complete OFFSET 0) gate
  CROSS JOIN LATERAL commerce.public_catalog_bounded_price(key,needle,ordering,minimum,maximum,page,category)
   WITH ORDINALITY AS x
 )
 SELECT choice.slug,choice.title,choice.description,choice.cash_irr
 FROM (SELECT * FROM local_page WHERE (SELECT complete FROM accepted) UNION ALL SELECT * FROM fallback) choice
 ORDER BY choice.ordinality
$$;
ALTER FUNCTION commerce.benchmark_sparse_tie_combined(text,text,text,bigint,bigint,integer,text) OWNER TO commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.benchmark_sparse_tie_combined(text,text,text,bigint,bigint,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.benchmark_sparse_tie_combined(text,text,text,bigint,bigint,integer,text) TO commerce_runtime;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
COMMIT;
