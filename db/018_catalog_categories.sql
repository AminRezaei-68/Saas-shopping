BEGIN;
INSERT INTO commerce.categories(id,slug,label)
VALUES(gen_random_uuid(),'home','خانه و آشپزخانه'),(gen_random_uuid(),'electronics','کالای دیجیتال')
ON CONFLICT(slug) DO NOTHING;
INSERT INTO commerce.categories(id,parent_id,slug,label)
 SELECT gen_random_uuid(),id,'kitchen-appliances','لوازم برقی آشپزخانه' FROM commerce.categories WHERE slug='home'
ON CONFLICT(slug) DO NOTHING;
INSERT INTO commerce.categories(id,parent_id,slug,label)
 SELECT gen_random_uuid(),id,'digital-accessories','لوازم جانبی دیجیتال' FROM commerce.categories WHERE slug='electronics'
ON CONFLICT(slug) DO NOTHING;

GRANT SELECT(id,parent_id,slug,label) ON commerce.categories TO commerce_public_reader;
GRANT SELECT(category_id) ON commerce.offers TO commerce_public_reader;
GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;
CREATE FUNCTION commerce.public_shop_categories(key text)
RETURNS TABLE(slug text,label text,parent_slug text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH RECURSIVE visible(id) AS (
  SELECT DISTINCT o.category_id FROM commerce.stores s JOIN commerce.offers o ON o.tenant_id=s.tenant_id AND o.store_id=s.id
   JOIN commerce.skus k ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
  WHERE s.slug=key AND o.category_id IS NOT NULL
  UNION
  SELECT c.parent_id FROM commerce.categories c JOIN visible v ON c.id=v.id WHERE c.parent_id IS NOT NULL
 )
 SELECT c.slug,c.label,p.slug FROM visible v JOIN commerce.categories c ON c.id=v.id
 LEFT JOIN commerce.categories p ON p.id=c.parent_id ORDER BY c.label,c.slug LIMIT 100
$$;
CREATE FUNCTION commerce.public_catalog_page(key text,needle text,ordering text,minimum bigint,maximum bigint,page integer,category text)
RETURNS TABLE(slug text,title text,description text,cash_irr bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH RECURSIVE selected(id) AS (
  SELECT c.id FROM commerce.categories c WHERE c.slug=category
  UNION
  SELECT c.id FROM commerce.categories c JOIN selected p ON c.parent_id=p.id
 ), matches AS (
  SELECT o.id,o.slug,o.title,o.description,o.created_at,min(k.cash_irr) AS price
  FROM commerce.stores s JOIN commerce.offers o ON o.tenant_id=s.tenant_id AND o.store_id=s.id
   JOIN commerce.skus k ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
  WHERE s.slug=key AND length(needle)<=160 AND strpos(o.search_title,needle)>0
    AND (category IS NULL OR o.category_id IN (SELECT id FROM selected))
  GROUP BY o.id,o.slug,o.title,o.description,o.created_at
 )
 SELECT m.slug,m.title,m.description,m.price FROM matches m
 WHERE (minimum IS NULL OR m.price>=minimum) AND (maximum IS NULL OR m.price<=maximum)
 ORDER BY CASE WHEN ordering='low' THEN m.price END,
          CASE WHEN ordering='high' THEN m.price END DESC,m.created_at DESC,m.id
 LIMIT 25 OFFSET greatest(0,least(coalesce(page,1),250)-1)*24
$$;
ALTER FUNCTION commerce.public_shop_categories(text) OWNER TO commerce_public_reader;
ALTER FUNCTION commerce.public_catalog_page(text,text,text,bigint,bigint,integer,text) OWNER TO commerce_public_reader;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.public_shop_categories(text),commerce.public_catalog_page(text,text,text,bigint,bigint,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.public_shop_categories(text),commerce.public_catalog_page(text,text,text,bigint,bigint,integer,text) TO commerce_runtime;
COMMIT;
