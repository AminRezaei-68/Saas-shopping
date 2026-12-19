BEGIN;
ALTER POLICY tenant_member ON commerce.tenants TO commerce_runtime;
ALTER POLICY store_read ON commerce.stores TO commerce_runtime;
ALTER POLICY store_edit ON commerce.stores TO commerce_runtime;
CREATE TABLE commerce.categories (
 id uuid PRIMARY KEY, parent_id uuid REFERENCES commerce.categories(id), slug text UNIQUE NOT NULL, label text NOT NULL
);
CREATE TABLE commerce.master_products (
 id uuid PRIMARY KEY, category_id uuid REFERENCES commerce.categories(id), brand text, model text NOT NULL,
 specification jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(specification)='object')
);
CREATE TABLE commerce.offers (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, store_id uuid NOT NULL,
 master_id uuid REFERENCES commerce.master_products(id), category_id uuid REFERENCES commerce.categories(id),
 slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$'),
 title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
 search_title text NOT NULL, description text NOT NULL DEFAULT '' CHECK (char_length(description)<=3000),
 state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','published','archived')),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,store_id,id), UNIQUE(tenant_id,store_id,slug),
 FOREIGN KEY(tenant_id,store_id) REFERENCES commerce.stores(tenant_id,id)
);
CREATE TABLE commerce.skus (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, store_id uuid NOT NULL, offer_id uuid NOT NULL,
 code text NOT NULL CHECK (char_length(code) BETWEEN 1 AND 40),
 label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 100),
 cash_irr bigint NOT NULL CHECK(cash_irr BETWEEN 0 AND 9000000000000000000),
 active boolean NOT NULL DEFAULT true, UNIQUE(tenant_id,store_id,code), UNIQUE(tenant_id,store_id,id),
 FOREIGN KEY(tenant_id,store_id,offer_id) REFERENCES commerce.offers(tenant_id,store_id,id)
);
CREATE INDEX sku_offer_scope ON commerce.skus(tenant_id,store_id,offer_id);
CREATE TABLE commerce.stock_balances (
 tenant_id uuid NOT NULL, store_id uuid NOT NULL, sku_id uuid NOT NULL,
 on_hand integer NOT NULL DEFAULT 0, reserved integer NOT NULL DEFAULT 0,
 CHECK(on_hand>=0 AND reserved>=0 AND reserved<=on_hand),
 PRIMARY KEY(tenant_id,store_id,sku_id),
 FOREIGN KEY(tenant_id,store_id,sku_id) REFERENCES commerce.skus(tenant_id,store_id,id)
);
ALTER TABLE commerce.offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.offers FORCE ROW LEVEL SECURITY;
ALTER TABLE commerce.skus ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.skus FORCE ROW LEVEL SECURITY;
ALTER TABLE commerce.stock_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.stock_balances FORCE ROW LEVEL SECURITY;
CREATE POLICY offer_staff_read ON commerce.offers FOR SELECT TO commerce_runtime USING(commerce.can_access(tenant_id,store_id));
CREATE POLICY offer_staff_insert ON commerce.offers FOR INSERT TO commerce_runtime
 WITH CHECK(state='draft' AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','content']));
CREATE POLICY offer_staff_edit ON commerce.offers FOR UPDATE TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','content']))
 WITH CHECK(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','content']));
CREATE POLICY sku_staff_read ON commerce.skus FOR SELECT TO commerce_runtime USING(commerce.can_access(tenant_id,store_id));
CREATE POLICY sku_staff_insert ON commerce.skus FOR INSERT TO commerce_runtime
 WITH CHECK(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','content']));
CREATE POLICY stock_staff_read ON commerce.stock_balances FOR SELECT TO commerce_runtime USING(commerce.can_access(tenant_id,store_id));
CREATE POLICY stock_staff_insert ON commerce.stock_balances FOR INSERT TO commerce_runtime
 WITH CHECK(on_hand=0 AND reserved=0 AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','content']));
GRANT SELECT ON commerce.categories,commerce.master_products,commerce.offers,commerce.skus,commerce.stock_balances TO commerce_runtime;
GRANT INSERT ON commerce.offers,commerce.skus,commerce.stock_balances TO commerce_runtime;
-- Publish remains unavailable to the generic runtime; moderation has a separate role.
GRANT UPDATE(title,search_title,description) ON commerce.offers TO commerce_runtime;
GRANT USAGE ON SCHEMA commerce TO commerce_catalog_moderator;
GRANT SELECT ON commerce.offers TO commerce_catalog_moderator;
GRANT UPDATE(state) ON commerce.offers TO commerce_catalog_moderator;
GRANT SELECT ON commerce.stores TO commerce_catalog_moderator;
GRANT UPDATE(published) ON commerce.stores TO commerce_catalog_moderator;
CREATE POLICY offer_moderator_read ON commerce.offers FOR SELECT TO commerce_catalog_moderator USING(true);
CREATE POLICY offer_moderator_publish ON commerce.offers FOR UPDATE TO commerce_catalog_moderator USING(true) WITH CHECK(true);
CREATE POLICY store_moderator_read ON commerce.stores FOR SELECT TO commerce_catalog_moderator USING(true);
CREATE POLICY store_moderator_publish ON commerce.stores FOR UPDATE TO commerce_catalog_moderator USING(true) WITH CHECK(true);

CREATE POLICY tenant_public_active ON commerce.tenants FOR SELECT TO commerce_public_reader USING(state='active');
CREATE POLICY store_public_published ON commerce.stores FOR SELECT TO commerce_public_reader
 USING(published AND EXISTS(SELECT 1 FROM commerce.tenants t WHERE t.id=tenant_id));
CREATE POLICY offer_public_published ON commerce.offers FOR SELECT TO commerce_public_reader
 USING(state='published' AND EXISTS(SELECT 1 FROM commerce.stores s WHERE s.id=store_id AND s.tenant_id=offers.tenant_id));
CREATE POLICY sku_public_active ON commerce.skus FOR SELECT TO commerce_public_reader
 USING(active AND EXISTS(SELECT 1 FROM commerce.offers o WHERE o.id=offer_id AND o.tenant_id=skus.tenant_id AND o.store_id=skus.store_id));
GRANT USAGE,CREATE ON SCHEMA commerce TO commerce_public_reader;
GRANT SELECT(id,state) ON commerce.tenants TO commerce_public_reader;
GRANT SELECT(id,tenant_id,slug,label,published) ON commerce.stores TO commerce_public_reader;
GRANT SELECT(id,tenant_id,store_id,slug,title,search_title,description,state,created_at) ON commerce.offers TO commerce_public_reader;
GRANT SELECT(id,tenant_id,store_id,offer_id,cash_irr,active) ON commerce.skus TO commerce_public_reader;
CREATE FUNCTION commerce.public_store(key text)
RETURNS TABLE(slug text,label text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT s.slug,s.label FROM commerce.stores s WHERE s.slug=key
$$;
CREATE FUNCTION commerce.public_list(key text,needle text DEFAULT '')
RETURNS TABLE(slug text,title text,description text,cash_irr bigint) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT o.slug,o.title,o.description,min(k.cash_irr) FROM commerce.stores s JOIN commerce.offers o
 ON o.tenant_id=s.tenant_id AND o.store_id=s.id JOIN commerce.skus k
 ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
 WHERE s.slug=key AND strpos(o.search_title,needle)>0
 GROUP BY o.id,o.slug,o.title,o.description,o.created_at ORDER BY o.created_at DESC,o.id LIMIT 100
$$;
CREATE FUNCTION commerce.public_offer(key text,product text)
RETURNS TABLE(slug text,title text,description text,cash_irr bigint) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT o.slug,o.title,o.description,min(k.cash_irr) FROM commerce.stores s JOIN commerce.offers o
 ON o.tenant_id=s.tenant_id AND o.store_id=s.id JOIN commerce.skus k
 ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
 WHERE s.slug=key AND o.slug=product GROUP BY o.id,o.slug,o.title,o.description
$$;
ALTER FUNCTION commerce.public_offer(text,text) OWNER TO commerce_public_reader;
ALTER FUNCTION commerce.public_store(text) OWNER TO commerce_public_reader;
ALTER FUNCTION commerce.public_list(text,text) OWNER TO commerce_public_reader;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.public_store(text),commerce.public_list(text,text),commerce.public_offer(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.public_store(text),commerce.public_list(text,text),commerce.public_offer(text,text) TO commerce_runtime;
COMMIT;
