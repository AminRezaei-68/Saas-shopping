BEGIN;
GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;
CREATE FUNCTION commerce.benchmark_catalog_priced_after(
 key text,needle text,ordering text,minimum bigint,maximum bigint,page integer,category text,after_slug text,after_price bigint)
RETURNS TABLE(slug text,title text,description text,cash_irr bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH RECURSIVE selected(id) AS (
  SELECT c.id FROM commerce.categories c WHERE c.slug=category
  UNION
  SELECT c.id FROM commerce.categories c JOIN selected p ON c.parent_id=p.id
 ), anchor AS MATERIALIZED (
  SELECT o.id,o.tenant_id,o.store_id,o.created_at,p.price
  FROM commerce.stores s JOIN commerce.offers o ON o.tenant_id=s.tenant_id AND o.store_id=s.id
  CROSS JOIN LATERAL (
   SELECT min(k.cash_irr) AS price FROM commerce.skus k
   WHERE k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id AND k.active
  ) p
  WHERE page BETWEEN 2 AND 250 AND ordering IN ('low','high') AND s.slug=key
   AND o.state='published' AND o.slug=after_slug AND p.price=after_price AND p.price BETWEEN minimum AND maximum
   AND length(needle)<=160 AND strpos(o.search_title,needle)>0
   AND (category IS NULL OR o.category_id IN (SELECT id FROM selected))
 ), same_price AS MATERIALIZED (
  SELECT o.* FROM anchor a CROSS JOIN LATERAL (
   (
    SELECT n.id,n.slug,n.title,n.description,n.created_at,a.price
    FROM commerce.offers n
    WHERE n.tenant_id=a.tenant_id AND n.store_id=a.store_id AND n.state='published'
     AND n.created_at=a.created_at AND n.id>a.id
     AND strpos(n.search_title,needle)>0 AND (category IS NULL OR n.category_id IN (SELECT id FROM selected))
     AND EXISTS (SELECT 1 FROM commerce.skus k WHERE k.tenant_id=n.tenant_id AND k.store_id=n.store_id
      AND k.offer_id=n.id AND k.active AND k.cash_irr=a.price)
     AND NOT EXISTS (SELECT 1 FROM commerce.skus k WHERE k.tenant_id=n.tenant_id AND k.store_id=n.store_id
      AND k.offer_id=n.id AND k.active AND k.cash_irr<a.price)
    ORDER BY n.id LIMIT 25
   )
   UNION ALL
   (
    SELECT n.id,n.slug,n.title,n.description,n.created_at,a.price
    FROM commerce.offers n
    WHERE n.tenant_id=a.tenant_id AND n.store_id=a.store_id AND n.state='published'
     AND n.created_at<a.created_at
     AND strpos(n.search_title,needle)>0 AND (category IS NULL OR n.category_id IN (SELECT id FROM selected))
     AND EXISTS (SELECT 1 FROM commerce.skus k WHERE k.tenant_id=n.tenant_id AND k.store_id=n.store_id
      AND k.offer_id=n.id AND k.active AND k.cash_irr=a.price)
     AND NOT EXISTS (SELECT 1 FROM commerce.skus k WHERE k.tenant_id=n.tenant_id AND k.store_id=n.store_id
      AND k.offer_id=n.id AND k.active AND k.cash_irr<a.price)
    ORDER BY n.created_at DESC,n.id LIMIT 25
   )
  ) o ORDER BY o.created_at DESC,o.id LIMIT 25
 ), accepted AS MATERIALIZED (
  -- A full same-price page precedes all following price tiers in either direction.
  SELECT count(*)=25 AS complete FROM same_price
 ), advanced AS (
  SELECT r.slug,r.title,r.description,r.price,row_number() OVER (ORDER BY r.created_at DESC,r.id) AS ordinality
  FROM same_price r WHERE (SELECT complete FROM accepted)
 ), numbered AS (
  SELECT x.* FROM (SELECT * FROM accepted WHERE NOT complete OFFSET 0) gate
  CROSS JOIN LATERAL commerce.public_catalog_bounded_price(key,needle,ordering,minimum,maximum,page,category)
   WITH ORDINALITY AS x
 )
 SELECT r.slug,r.title,r.description,r.price
 FROM (SELECT * FROM advanced UNION ALL SELECT * FROM numbered) r ORDER BY r.ordinality
$$;
ALTER FUNCTION commerce.benchmark_catalog_priced_after(text,text,text,bigint,bigint,integer,text,text,bigint) OWNER TO commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.benchmark_catalog_priced_after(text,text,text,bigint,bigint,integer,text,text,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.benchmark_catalog_priced_after(text,text,text,bigint,bigint,integer,text,text,bigint) TO commerce_runtime;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
COMMIT;
