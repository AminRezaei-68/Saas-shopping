BEGIN;
CREATE SCHEMA commerce;
REVOKE ALL ON SCHEMA commerce FROM PUBLIC;

CREATE TABLE commerce.tenants (
 id uuid PRIMARY KEY, label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 120),
 state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','active','suspended')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE commerce.stores (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES commerce.tenants(id),
 slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$'),
 label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 120),
 published boolean NOT NULL DEFAULT false, UNIQUE(tenant_id,id)
);
CREATE TABLE commerce.identities (
 id uuid PRIMARY KEY, email text NOT NULL UNIQUE CHECK (email = lower(email)),
 password_hash text NOT NULL, active boolean NOT NULL DEFAULT true
);
CREATE TABLE commerce.sessions (
 token_hash text PRIMARY KEY, actor_id uuid NOT NULL REFERENCES commerce.identities(id),
 expires_at timestamptz NOT NULL, revoked_at timestamptz
);
CREATE INDEX sessions_actor ON commerce.sessions(actor_id);
CREATE TABLE commerce.memberships (
 id uuid PRIMARY KEY, actor_id uuid NOT NULL REFERENCES commerce.identities(id),
 tenant_id uuid NOT NULL REFERENCES commerce.tenants(id), store_id uuid,
 role text NOT NULL CHECK (role IN ('owner','manager','sales','inventory','finance','support','content')),
 active boolean NOT NULL DEFAULT true,
 UNIQUE NULLS NOT DISTINCT(actor_id,tenant_id,store_id,role),
 FOREIGN KEY (tenant_id,store_id) REFERENCES commerce.stores(tenant_id,id),
 CHECK (store_id IS NOT NULL OR role IN ('owner','manager'))
);
CREATE TABLE commerce.audit_events (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES commerce.tenants(id), store_id uuid,
 actor_id uuid NOT NULL REFERENCES commerce.identities(id), kind text NOT NULL,
 target_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY (tenant_id,store_id) REFERENCES commerce.stores(tenant_id,id)
);
CREATE INDEX audit_scope ON commerce.audit_events(tenant_id,store_id,created_at,id);
CREATE TABLE commerce.outbox (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES commerce.tenants(id), store_id uuid NOT NULL,
 event_type text NOT NULL, aggregate_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,store_id,event_type,aggregate_id),
 FOREIGN KEY (tenant_id,store_id) REFERENCES commerce.stores(tenant_id,id)
);
CREATE FUNCTION commerce.actor_scope() RETURNS uuid LANGUAGE sql STABLE SET search_path = pg_catalog AS
 $$ SELECT NULLIF(current_setting('commerce.actor',true),'')::uuid $$;
CREATE FUNCTION commerce.tenant_scope() RETURNS uuid LANGUAGE sql STABLE SET search_path = pg_catalog AS
 $$ SELECT NULLIF(current_setting('commerce.tenant',true),'')::uuid $$;
CREATE FUNCTION commerce.store_scope() RETURNS uuid LANGUAGE sql STABLE SET search_path = pg_catalog AS
 $$ SELECT NULLIF(current_setting('commerce.store',true),'')::uuid $$;
CREATE FUNCTION commerce.can_access(t uuid,s uuid,allowed text[] DEFAULT NULL) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
 SELECT t = commerce.tenant_scope() AND (commerce.store_scope() IS NULL OR s = commerce.store_scope())
 AND EXISTS (SELECT 1 FROM commerce.memberships m
 WHERE m.actor_id=commerce.actor_scope() AND m.tenant_id=t AND m.active
   AND (m.store_id IS NULL OR m.store_id=s)
   AND (allowed IS NULL OR m.role=ANY(allowed)))
$$;
ALTER TABLE commerce.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY memberships_self ON commerce.memberships FOR SELECT USING(actor_id=commerce.actor_scope() AND active);
ALTER TABLE commerce.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_member ON commerce.tenants FOR SELECT USING (id=commerce.tenant_scope() AND EXISTS(
 SELECT 1 FROM commerce.memberships m WHERE m.tenant_id=tenants.id
));
ALTER TABLE commerce.stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.stores FORCE ROW LEVEL SECURITY;
CREATE POLICY store_read ON commerce.stores FOR SELECT USING (commerce.can_access(tenant_id,id));
CREATE POLICY store_edit ON commerce.stores FOR UPDATE
 USING (commerce.can_access(tenant_id,id,ARRAY['owner','manager']))
 WITH CHECK (commerce.can_access(tenant_id,id,ARRAY['owner','manager']));
ALTER TABLE commerce.audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_read ON commerce.audit_events FOR SELECT
 USING (commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY audit_write ON commerce.audit_events FOR INSERT
 WITH CHECK (actor_id=commerce.actor_scope() AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
ALTER TABLE commerce.outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY outbox_write ON commerce.outbox FOR INSERT
 WITH CHECK (commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));

-- The runtime never reads password hashes except via a single email lookup, and cannot enumerate sessions.
CREATE FUNCTION commerce.lookup_login(address text)
RETURNS TABLE(id uuid,password_hash text) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog AS $$
 SELECT i.id,i.password_hash FROM commerce.identities i WHERE i.email=address AND i.active
$$;
CREATE FUNCTION commerce.open_session(actor uuid,digest text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 INSERT INTO commerce.sessions(token_hash,actor_id,expires_at)
 SELECT digest,id,clock_timestamp()+interval '8 hours'
 FROM commerce.identities WHERE id=actor AND active
$$;
CREATE FUNCTION commerce.session_actor(digest text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT s.actor_id FROM commerce.sessions s JOIN commerce.identities i ON i.id=s.actor_id
 WHERE s.token_hash=digest AND s.expires_at>now() AND s.revoked_at IS NULL AND i.active
$$;
CREATE FUNCTION commerce.revoke_session(digest text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 UPDATE commerce.sessions SET revoked_at=clock_timestamp() WHERE token_hash=digest AND revoked_at IS NULL
$$;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA commerce FROM PUBLIC;
GRANT USAGE ON SCHEMA commerce TO commerce_runtime;
GRANT SELECT ON commerce.tenants,commerce.stores,commerce.memberships,commerce.audit_events TO commerce_runtime;
GRANT UPDATE (label) ON commerce.stores TO commerce_runtime;
GRANT INSERT ON commerce.audit_events,commerce.outbox TO commerce_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA commerce TO commerce_runtime;
COMMIT;
