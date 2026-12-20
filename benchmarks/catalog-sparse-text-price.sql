BEGIN;
GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;
CREATE FUNCTION commerce.benchmark_sparse_text_price(key text,needle text,ordering text,minimum bigint,maximum bigint,page integer,category text)
RETURNS TABLE(slug text,title text,description text,cash_irr bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH RECURSIVE selected(id) AS (
  SELECT c.id FROM commerce.categories c WHERE c.slug=category
  UNION
  SELECT c.id FROM commerce.categories c JOIN selected p ON c.parent_id=p.id
 ), candidate AS MATERIALIZED (
  SELECT o.id,o.tenant_id,o.store_id,o.slug,o.title,o.description,o.created_at
  FROM commerce.stores s JOIN commerce.offers o ON o.tenant_id=s.tenant_id AND o.store_id=s.id
  WHERE s.slug=key AND o.state='published' AND length(needle) BETWEEN 8 AND 160
   AND strpos(o.search_title,needle)>0
   AND (category IS NULL OR o.category_id IN (SELECT id FROM selected))
  LIMIT 65
 ), sparse AS MATERIALIZED (
  SELECT length(needle) BETWEEN 8 AND 160 AND count(*)<=64 AS complete FROM candidate
 ), local_page AS (
  SELECT o.slug,o.title,o.description,k.price AS cash_irr,
   row_number() OVER (ORDER BY CASE WHEN ordering='low' THEN k.price END,
    CASE WHEN ordering='high' THEN k.price END DESC,o.created_at DESC,o.id) AS ordinality
  FROM (SELECT * FROM candidate WHERE (SELECT complete FROM sparse) OFFSET 0) o
  CROSS JOIN LATERAL (
   -- Prices below the user's floor still count toward the actual minimum.
   SELECT min(k.cash_irr) AS price FROM commerce.skus k
   WHERE k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id AND k.active
  ) k
  WHERE k.price BETWEEN minimum AND maximum
  ORDER BY ordinality
  LIMIT 25 OFFSET greatest(0,least(coalesce(page,1),250)-1)*24
 ), fallback AS (
  SELECT x.* FROM (SELECT * FROM sparse WHERE NOT complete OFFSET 0) gate
  CROSS JOIN LATERAL commerce.public_catalog_bounded_price(key,needle,ordering,minimum,maximum,page,category)
   WITH ORDINALITY AS x
 )
 SELECT choice.slug,choice.title,choice.description,choice.cash_irr
 FROM (SELECT * FROM local_page UNION ALL SELECT * FROM fallback) choice
 ORDER BY choice.ordinality
$$;
ALTER FUNCTION commerce.benchmark_sparse_text_price(text,text,text,bigint,bigint,integer,text) OWNER TO commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.benchmark_sparse_text_price(text,text,text,bigint,bigint,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.benchmark_sparse_text_price(text,text,text,bigint,bigint,integer,text) TO commerce_runtime;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
COMMIT;
