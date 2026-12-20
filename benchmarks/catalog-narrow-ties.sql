BEGIN;
GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;
CREATE FUNCTION commerce.benchmark_narrow_price_ties(key text,needle text,ordering text,minimum bigint,maximum bigint,page integer,category text)
RETURNS TABLE(slug text,title text,description text,cash_irr bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH cap AS MATERIALIZED (
  SELECT min(prefix.cash_irr) AS price, max(prefix.cash_irr) AS last_price, count(*) AS sampled
  FROM commerce.stores s
  CROSS JOIN LATERAL (
   SELECT k.cash_irr FROM commerce.skus k
   WHERE k.tenant_id=s.tenant_id AND k.store_id=s.id AND k.active
    AND k.cash_irr BETWEEN minimum AND maximum
   ORDER BY k.cash_irr
   LIMIT (32*greatest(1,least(coalesce(page,1),2)))
  ) prefix
  WHERE s.slug=key AND ordering='low' AND coalesce(page,1) BETWEEN 1 AND 2
   AND maximum>minimum AND 4*(maximum::numeric-minimum::numeric)<minimum
 ), ties AS MATERIALIZED (
  SELECT x.* FROM (
   SELECT price FROM cap WHERE price=last_price AND sampled>=32*greatest(1,least(coalesce(page,1),2)) OFFSET 0
  ) t
  CROSS JOIN LATERAL commerce.catalog_top_tied_offers(key,needle,t.price,page,category)
   WITH ORDINALITY AS x
 ), enough AS MATERIALIZED (
  SELECT count(*)=25 AS complete FROM ties
 ), fallback AS (
  SELECT x.* FROM (SELECT * FROM enough WHERE NOT complete OFFSET 0) gate
  CROSS JOIN LATERAL commerce.public_catalog_bounded_price(key,needle,ordering,minimum,maximum,page,category)
   WITH ORDINALITY AS x
 )
 SELECT choice.slug,choice.title,choice.description,choice.cash_irr
 FROM (
  SELECT t.* FROM ties t WHERE (SELECT complete FROM enough)
  UNION ALL
  SELECT * FROM fallback
 ) choice ORDER BY choice.ordinality
$$;
ALTER FUNCTION commerce.benchmark_narrow_price_ties(text,text,text,bigint,bigint,integer,text) OWNER TO commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.benchmark_narrow_price_ties(text,text,text,bigint,bigint,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.benchmark_narrow_price_ties(text,text,text,bigint,bigint,integer,text) TO commerce_runtime;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
COMMIT;
