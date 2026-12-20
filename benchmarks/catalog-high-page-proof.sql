BEGIN;
GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;
CREATE FUNCTION commerce.benchmark_high_page_proof(key text,needle text,ordering text,minimum bigint,maximum bigint,page integer,category text)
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
    AND length(needle)<=160 AND strpos(a.search_title,needle)>0
    AND (category IS NULL OR a.category_id IN (SELECT id FROM selected))
   ORDER BY a.created_at DESC,a.id LIMIT (CASE WHEN page=2 AND ordering='high' THEN 129 ELSE 65 END)
  ) o WHERE s.slug=key
 ), sparse AS MATERIALIZED (
  SELECT length(needle)<=160 AND count(*)< (CASE WHEN page=2 AND ordering='high' THEN 129 ELSE 65 END) AS complete FROM candidate
 ), try_local AS MATERIALIZED (
  SELECT complete OR (ordering='high' AND coalesce(page,1) BETWEEN 1 AND 2
   AND length(needle)<=160) AS enabled FROM sparse
 ), local_page AS MATERIALIZED (
  SELECT o.slug,o.title,o.description,k.price AS cash_irr,
   row_number() OVER (ORDER BY CASE WHEN ordering='low' THEN k.price END,
    CASE WHEN ordering='high' THEN k.price END DESC,o.created_at DESC,o.id) AS ordinality
  FROM (SELECT * FROM candidate WHERE (SELECT enabled FROM try_local) OFFSET 0) o
  CROSS JOIN LATERAL (
   SELECT min(k.cash_irr) AS price FROM commerce.skus k
   WHERE k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id AND k.active
  ) k
  WHERE k.price BETWEEN minimum AND maximum
  ORDER BY ordinality
  LIMIT 25 OFFSET greatest(0,least(coalesce(page,1),250)-1)*24
 ), page_border AS MATERIALIZED (
  SELECT count(*)=25 AS has_lookahead,min(cash_irr) AS price FROM local_page
 ), higher_witness AS MATERIALIZED (
  -- A higher raw variant does not outrank a cheaper variant of the same offer.
  -- Require the actual public minimum to outrank the provisional page border.
  SELECT 1
  FROM (SELECT price FROM page_border
   WHERE has_lookahead AND NOT (SELECT complete FROM sparse) OFFSET 0) edge
  JOIN commerce.stores s ON s.slug=key
  JOIN commerce.skus k ON k.tenant_id=s.tenant_id AND k.store_id=s.id AND k.active
   AND k.cash_irr>edge.price AND k.cash_irr<=maximum
  JOIN commerce.offers o ON o.id=k.offer_id AND o.tenant_id=s.tenant_id AND o.store_id=s.id
   AND o.state='published' AND strpos(o.search_title,needle)>0
   AND (category IS NULL OR o.category_id IN (SELECT id FROM selected))
  WHERE NOT EXISTS (SELECT 1 FROM candidate head WHERE head.id=o.id)
   AND NOT EXISTS (
    SELECT 1 FROM commerce.skus lower_price
    WHERE lower_price.tenant_id=o.tenant_id AND lower_price.store_id=o.store_id AND lower_price.offer_id=o.id
     AND lower_price.active AND lower_price.cash_irr<=edge.price
   )
  LIMIT 1
 ), accepted AS MATERIALIZED (
  SELECT (SELECT complete FROM sparse) OR (
   (SELECT has_lookahead FROM page_border) AND NOT EXISTS (SELECT 1 FROM higher_witness)
  ) AS complete
 ), fallback AS (
  SELECT x.* FROM (SELECT * FROM accepted WHERE NOT complete OFFSET 0) gate
  CROSS JOIN LATERAL commerce.public_catalog_bounded_price(key,needle,ordering,coalesce(
   (SELECT price FROM page_border WHERE has_lookahead AND ordering='high'),minimum),maximum,page,category)
   WITH ORDINALITY AS x
 )
 SELECT choice.slug,choice.title,choice.description,choice.cash_irr
 FROM (SELECT * FROM local_page WHERE (SELECT complete FROM accepted) UNION ALL SELECT * FROM fallback) choice
 ORDER BY choice.ordinality
$$;
ALTER FUNCTION commerce.benchmark_high_page_proof(text,text,text,bigint,bigint,integer,text) OWNER TO commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.benchmark_high_page_proof(text,text,text,bigint,bigint,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.benchmark_high_page_proof(text,text,text,bigint,bigint,integer,text) TO commerce_runtime;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
COMMIT;
