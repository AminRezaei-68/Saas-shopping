-- Disposable performance prototype. Existing bounded price logic remains the source of truth.
BEGIN;
GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;
CREATE FUNCTION commerce.benchmark_high_band(key text,needle text,ordering text,minimum bigint,maximum bigint,page integer,category text)
RETURNS TABLE(slug text,title text,description text,cash_irr bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH band AS MATERIALIZED (
  SELECT x.* FROM commerce.public_catalog_bounded_price(key,needle,ordering,
   maximum-(maximum-minimum)/4,maximum,page,category) WITH ORDINALITY AS x
  WHERE ordering='high' AND coalesce(page,1) BETWEEN 1 AND 2
   AND minimum>=0 AND maximum>=minimum AND maximum-minimum>=100000
 ), page_result AS (
  SELECT * FROM band WHERE (SELECT count(*) FROM band)=25
  UNION ALL
  SELECT x.* FROM commerce.public_catalog_bounded_price(key,needle,ordering,minimum,maximum,page,category)
   WITH ORDINALITY AS x WHERE (SELECT count(*) FROM band)<25
 )
 SELECT r.slug,r.title,r.description,r.cash_irr FROM page_result r ORDER BY r.ordinality
$$;
ALTER FUNCTION commerce.benchmark_high_band(text,text,text,bigint,bigint,integer,text) OWNER TO commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.benchmark_high_band(text,text,text,bigint,bigint,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.benchmark_high_band(text,text,text,bigint,bigint,integer,text) TO commerce_runtime;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
COMMIT;
