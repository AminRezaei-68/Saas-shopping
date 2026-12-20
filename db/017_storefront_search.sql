BEGIN;
GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;
CREATE FUNCTION commerce.public_catalog_page(key text,needle text,ordering text,minimum bigint,maximum bigint,page integer)
RETURNS TABLE(slug text,title text,description text,cash_irr bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH matches AS (
  SELECT o.id,o.slug,o.title,o.description,o.created_at,min(k.cash_irr) AS price
  FROM commerce.stores s JOIN commerce.offers o ON o.tenant_id=s.tenant_id AND o.store_id=s.id
   JOIN commerce.skus k ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
  WHERE s.slug=key AND length(needle)<=160 AND strpos(o.search_title,needle)>0
  GROUP BY o.id,o.slug,o.title,o.description,o.created_at
 )
 SELECT m.slug,m.title,m.description,m.price FROM matches m
 WHERE (minimum IS NULL OR m.price>=minimum) AND (maximum IS NULL OR m.price<=maximum)
 ORDER BY CASE WHEN ordering='low' THEN m.price END,
          CASE WHEN ordering='high' THEN m.price END DESC,
          m.created_at DESC,m.id
 LIMIT 25 OFFSET greatest(0,least(coalesce(page,1),250)-1)*24
$$;
ALTER FUNCTION commerce.public_catalog_page(text,text,text,bigint,bigint,integer) OWNER TO commerce_public_reader;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.public_catalog_page(text,text,text,bigint,bigint,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.public_catalog_page(text,text,text,bigint,bigint,integer) TO commerce_runtime;
COMMIT;
