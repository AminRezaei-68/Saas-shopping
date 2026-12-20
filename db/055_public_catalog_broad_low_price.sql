BEGIN;
GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;
CREATE FUNCTION commerce.catalog_top_tied_offers(key text,needle text,price bigint,page integer,category text)
RETURNS TABLE(slug text,title text,description text,cash_irr bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 WITH RECURSIVE selected(id) AS (
  SELECT c.id FROM commerce.categories c WHERE c.slug=category
  UNION
  SELECT c.id FROM commerce.categories c JOIN selected p ON c.parent_id=p.id
 ), recent AS MATERIALIZED (
  SELECT o.*
  FROM commerce.stores s
  CROSS JOIN LATERAL (
   SELECT a.id,a.tenant_id,a.store_id,a.slug,a.title,a.description,a.created_at
   FROM commerce.offers a
   WHERE a.tenant_id=s.tenant_id AND a.store_id=s.id AND a.state='published'
    AND length(needle)<=160 AND strpos(a.search_title,needle)>0
    AND (category IS NULL OR a.category_id IN (SELECT id FROM selected))
   ORDER BY a.created_at DESC,a.id
   LIMIT (128*greatest(1,least(coalesce(page,1),2)))
  ) o WHERE s.slug=key
 )
 SELECT o.slug,o.title,o.description,price
 FROM recent o
 WHERE EXISTS (
  SELECT 1 FROM commerce.skus k
  WHERE k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
   AND k.active AND k.cash_irr=price
 ) AND NOT EXISTS (
  SELECT 1 FROM commerce.skus k
  WHERE k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
   AND k.active AND k.cash_irr<price
 )
 ORDER BY o.created_at DESC,o.id
 LIMIT 25 OFFSET greatest(0,least(coalesce(page,1),250)-1)*24
$$;
ALTER FUNCTION commerce.catalog_top_tied_offers(text,text,bigint,integer,text) OWNER TO commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.catalog_top_tied_offers(text,text,bigint,integer,text) FROM PUBLIC;

CREATE FUNCTION commerce.public_catalog_broad_low_price(key text,needle text,ordering text,minimum bigint,maximum bigint,page integer,category text)
RETURNS TABLE(slug text,title text,description text,cash_irr bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH cap AS MATERIALIZED (
  SELECT max(prefix.cash_irr) AS price, min(prefix.cash_irr) AS first_price, count(*) AS sampled
  FROM commerce.stores s
  CROSS JOIN LATERAL (
   SELECT k.cash_irr FROM commerce.skus k
   WHERE k.tenant_id=s.tenant_id AND k.store_id=s.id AND k.active
    AND k.cash_irr BETWEEN minimum AND maximum
   ORDER BY k.cash_irr
   LIMIT (256*greatest(1,least(coalesce(page,1),2)))
  ) prefix
  WHERE s.slug=key AND ordering='low' AND coalesce(page,1) BETWEEN 1 AND 2
 ), ties AS MATERIALIZED (
  SELECT x.* FROM (
   SELECT price FROM cap WHERE price=first_price AND sampled>=128 OFFSET 0
  ) t
  CROSS JOIN LATERAL commerce.catalog_top_tied_offers(key,needle,t.price,page,category)
   WITH ORDINALITY AS x
 ), focused AS MATERIALIZED (
  SELECT t.* FROM ties t WHERE (SELECT count(*) FROM ties)=25
  UNION ALL
  SELECT x.* FROM (
   SELECT price FROM cap WHERE price<maximum AND (SELECT count(*) FROM ties)<25 OFFSET 0
  ) p
  CROSS JOIN LATERAL commerce.public_catalog_bounded_price(key,needle,ordering,minimum,p.price,page,category)
   WITH ORDINALITY AS x
 ), enough AS MATERIALIZED (
  -- A full page plus its lookahead proves that later, strictly more expensive
  -- prices cannot change the requested page. The inclusive cap retains ties.
  SELECT count(*)=25 AS complete FROM focused
 ), fallback AS (
  SELECT x.* FROM (SELECT * FROM enough WHERE NOT complete OFFSET 0) gate
  CROSS JOIN LATERAL commerce.public_catalog_bounded_price(key,needle,ordering,minimum,maximum,page,category)
   WITH ORDINALITY AS x
 )
 SELECT choice.slug,choice.title,choice.description,choice.cash_irr
 FROM (
  SELECT f.* FROM focused f WHERE (SELECT complete FROM enough)
  UNION ALL
  SELECT * FROM fallback
 ) choice ORDER BY choice.ordinality
$$;
ALTER FUNCTION commerce.public_catalog_broad_low_price(text,text,text,bigint,bigint,integer,text) OWNER TO commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.public_catalog_broad_low_price(text,text,text,bigint,bigint,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.public_catalog_broad_low_price(text,text,text,bigint,bigint,integer,text) TO commerce_runtime;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
COMMIT;
