BEGIN;
CREATE TABLE commerce.catalog_imports (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, store_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES commerce.identities(id),
 draft_rows jsonb NOT NULL CHECK(jsonb_typeof(draft_rows)='array' AND jsonb_array_length(draft_rows) BETWEEN 1 AND 100),
 state text NOT NULL DEFAULT 'staged' CHECK(state IN ('staged','applied')),
 result jsonb CHECK(result IS NULL OR jsonb_typeof(result)='array'),
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL DEFAULT (now()+interval '1 day'),
 FOREIGN KEY(tenant_id,store_id) REFERENCES commerce.stores(tenant_id,id),
 CHECK((state='applied')=(result IS NOT NULL))
);
ALTER TABLE commerce.catalog_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.catalog_imports FORCE ROW LEVEL SECURITY;
CREATE POLICY import_staff ON commerce.catalog_imports TO commerce_runtime
 USING(actor_id=commerce.actor_scope() AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','content']))
 WITH CHECK(actor_id=commerce.actor_scope() AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','content']));
GRANT SELECT,INSERT ON commerce.catalog_imports TO commerce_runtime;
GRANT UPDATE(state,result) ON commerce.catalog_imports TO commerce_runtime;
COMMIT;
