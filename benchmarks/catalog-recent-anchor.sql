BEGIN;
GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;
CREATE FUNCTION commerce.benchmark_catalog_recent_after(key text,page integer,after_slug text)
RETURNS TABLE(slug text,title text,description text,cash_irr bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH anchor AS MATERIALIZED (
  SELECT o.id,o.tenant_id,o.store_id,o.created_at
  FROM commerce.stores s JOIN commerce.offers o ON o.tenant_id=s.tenant_id AND o.store_id=s.id
  WHERE page BETWEEN 2 AND 250 AND s.slug=key AND o.state='published' AND o.slug=after_slug
   AND EXISTS (SELECT 1 FROM commerce.skus k
    WHERE k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id AND k.active)
 ), selected AS MATERIALIZED (
  SELECT o.* FROM anchor a
  CROSS JOIN LATERAL (
   (
    SELECT n.id,n.tenant_id,n.store_id,n.slug,n.title,n.description,n.created_at
    FROM commerce.offers n
    WHERE n.tenant_id=a.tenant_id AND n.store_id=a.store_id AND n.state='published'
     AND n.created_at=a.created_at AND n.id>a.id
     AND EXISTS (SELECT 1 FROM commerce.skus k
      WHERE k.tenant_id=n.tenant_id AND k.store_id=n.store_id AND k.offer_id=n.id AND k.active)
    ORDER BY n.id LIMIT 25
   )
   UNION ALL
   (
    SELECT n.id,n.tenant_id,n.store_id,n.slug,n.title,n.description,n.created_at
    FROM commerce.offers n
    WHERE n.tenant_id=a.tenant_id AND n.store_id=a.store_id AND n.state='published'
     AND n.created_at<a.created_at
     AND EXISTS (SELECT 1 FROM commerce.skus k
      WHERE k.tenant_id=n.tenant_id AND k.store_id=n.store_id AND k.offer_id=n.id AND k.active)
    ORDER BY n.created_at DESC,n.id LIMIT 25
   )
  ) o ORDER BY o.created_at DESC,o.id LIMIT 25
 ), advanced AS (
  SELECT o.slug,o.title,o.description,p.price,
   row_number() OVER (ORDER BY o.created_at DESC,o.id) AS ordinality
  FROM selected o CROSS JOIN LATERAL (
   SELECT min(k.cash_irr) AS price FROM commerce.skus k
   WHERE k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id AND k.active
  ) p
 ), numbered AS (
  -- A removed, invisible or invalid anchor must not produce an empty listing.
  SELECT x.* FROM (SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM anchor) OFFSET 0) gate
  CROSS JOIN LATERAL commerce.public_catalog_recent_page(key,page) WITH ORDINALITY AS x
 )
 SELECT r.slug,r.title,r.description,r.price
 FROM (SELECT * FROM advanced UNION ALL SELECT * FROM numbered) r
 ORDER BY r.ordinality
$$;
ALTER FUNCTION commerce.benchmark_catalog_recent_after(text,integer,text) OWNER TO commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.benchmark_catalog_recent_after(text,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.benchmark_catalog_recent_after(text,integer,text) TO commerce_runtime;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
COMMIT;
