-- Disposable prototype for unfiltered highest/lowest only.
BEGIN;
GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;
CREATE FUNCTION commerce.benchmark_unfiltered_price_page(key text,ordering text,page integer)
RETURNS TABLE(slug text,title text,description text,cash_irr bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH target AS MATERIALIZED (
  SELECT s.tenant_id,s.id FROM commerce.stores s WHERE s.slug=key
 ), priced AS (
  SELECT k.tenant_id,k.store_id,k.offer_id,min(k.cash_irr) AS price
  FROM target s JOIN commerce.skus k ON k.tenant_id=s.tenant_id AND k.store_id=s.id AND k.active
  GROUP BY k.tenant_id,k.store_id,k.offer_id
 ), top_page AS MATERIALIZED (
  SELECT o.tenant_id,o.store_id,o.id,o.created_at,p.price
  FROM target s JOIN commerce.offers o ON o.tenant_id=s.tenant_id AND o.store_id=s.id
  JOIN priced p ON p.tenant_id=o.tenant_id AND p.store_id=o.store_id AND p.offer_id=o.id
  WHERE o.state='published' AND ordering IN ('high','low')
  ORDER BY CASE WHEN ordering='low' THEN p.price END,
           CASE WHEN ordering='high' THEN p.price END DESC,o.created_at DESC,o.id
  LIMIT 25 OFFSET greatest(0,least(coalesce(page,1),250)-1)*24
 )
 SELECT o.slug,o.title,o.description,p.price
 FROM top_page p JOIN commerce.offers o ON o.tenant_id=p.tenant_id AND o.store_id=p.store_id AND o.id=p.id
 ORDER BY CASE WHEN ordering='low' THEN p.price END,
          CASE WHEN ordering='high' THEN p.price END DESC,p.created_at DESC,p.id
$$;
ALTER FUNCTION commerce.benchmark_unfiltered_price_page(text,text,integer) OWNER TO commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.benchmark_unfiltered_price_page(text,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.benchmark_unfiltered_price_page(text,text,integer) TO commerce_runtime;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
COMMIT;
