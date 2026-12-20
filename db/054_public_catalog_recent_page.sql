BEGIN;
-- Keep the existing first-page function for compatibility with the earlier app.
GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;
CREATE FUNCTION commerce.public_catalog_recent_page(key text,page integer)
RETURNS TABLE(slug text,title text,description text,cash_irr bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH first_offers AS MATERIALIZED (
  SELECT selected.*
  FROM commerce.stores s
  CROSS JOIN LATERAL (
   SELECT o.id,o.tenant_id,o.store_id,o.slug,o.title,o.description,o.created_at
   FROM commerce.offers o
   WHERE o.tenant_id=s.tenant_id AND o.store_id=s.id AND o.state='published'
    AND EXISTS (
     SELECT 1 FROM commerce.skus k
     WHERE k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id AND k.active
    )
   ORDER BY o.created_at DESC,o.id
   LIMIT 25 OFFSET greatest(0,least(coalesce(page,1),250)-1)*24
  ) selected
  WHERE s.slug=key
 )
 SELECT o.slug,o.title,o.description,p.price
 FROM first_offers o
 CROSS JOIN LATERAL (
  SELECT min(k.cash_irr) AS price FROM commerce.skus k
  WHERE k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id AND k.active
 ) p
 ORDER BY o.created_at DESC,o.id
$$;
ALTER FUNCTION commerce.public_catalog_recent_page(text,integer) OWNER TO commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.public_catalog_recent_page(text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.public_catalog_recent_page(text,integer) TO commerce_runtime;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
COMMIT;
