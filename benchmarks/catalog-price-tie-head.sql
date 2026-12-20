CREATE FUNCTION commerce.benchmark_top_tied_offers(key text,needle text,price bigint,page integer,category text)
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
ALTER FUNCTION commerce.benchmark_top_tied_offers(text,text,bigint,integer,text) OWNER TO commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.benchmark_top_tied_offers(text,text,bigint,integer,text) FROM PUBLIC;
