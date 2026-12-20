BEGIN;
CREATE TABLE commerce.store_theme_revisions (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL,
 store_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES commerce.identities(id),
 preset text NOT NULL CHECK(preset IN ('general','electronics','minimal')),
 headline text NOT NULL DEFAULT '' CHECK(char_length(headline)<=100),
 created_at timestamptz NOT NULL DEFAULT now(),
 restored_from uuid,
 UNIQUE(tenant_id,store_id,id),
 FOREIGN KEY(tenant_id,store_id) REFERENCES commerce.stores(tenant_id,id),
 FOREIGN KEY(tenant_id,store_id,restored_from) REFERENCES commerce.store_theme_revisions(tenant_id,store_id,id)
);
CREATE INDEX store_theme_history ON commerce.store_theme_revisions(tenant_id,store_id,created_at DESC,id);
ALTER TABLE commerce.stores ADD COLUMN active_theme_id uuid,
 ADD FOREIGN KEY(tenant_id,id,active_theme_id) REFERENCES commerce.store_theme_revisions(tenant_id,store_id,id);
ALTER TABLE commerce.store_theme_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.store_theme_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY theme_manager_read ON commerce.store_theme_revisions FOR SELECT TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY theme_manager_append ON commerce.store_theme_revisions FOR INSERT TO commerce_runtime
 WITH CHECK(actor_id=commerce.actor_scope() AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY theme_public_active ON commerce.store_theme_revisions FOR SELECT TO commerce_public_reader
 USING(EXISTS(SELECT 1 FROM commerce.stores s WHERE s.id=store_id AND s.tenant_id=store_theme_revisions.tenant_id AND s.active_theme_id=store_theme_revisions.id));
GRANT SELECT, INSERT(id,tenant_id,store_id,actor_id,preset,headline,restored_from) ON commerce.store_theme_revisions TO commerce_runtime;
GRANT UPDATE(active_theme_id) ON commerce.stores TO commerce_runtime;
GRANT SELECT(active_theme_id) ON commerce.stores TO commerce_public_reader;
GRANT SELECT(id,tenant_id,store_id,preset,headline) ON commerce.store_theme_revisions TO commerce_public_reader;
GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;
CREATE FUNCTION commerce.public_store_theme(key text)
RETURNS TABLE(preset text,headline text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT r.preset,r.headline FROM commerce.stores s
 JOIN commerce.store_theme_revisions r ON r.tenant_id=s.tenant_id AND r.store_id=s.id AND r.id=s.active_theme_id
 WHERE s.slug=key
$$;
ALTER FUNCTION commerce.public_store_theme(text) OWNER TO commerce_public_reader;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.public_store_theme(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.public_store_theme(text) TO commerce_runtime;
COMMIT;
