BEGIN;
-- Opt-in per tenant in the private preview. No secret material in the database.
CREATE TABLE commerce.seller_factor_tenants (
 tenant_id uuid PRIMARY KEY REFERENCES commerce.tenants(id)
);
CREATE TABLE commerce.seller_factors (
 actor_id uuid PRIMARY KEY REFERENCES commerce.identities(id),
 version uuid NOT NULL UNIQUE,
 last_step bigint NOT NULL CHECK(last_step>=0)
);
ALTER TABLE commerce.sessions ADD COLUMN seller_factor uuid;
REVOKE ALL ON commerce.seller_factors,commerce.seller_factor_tenants FROM PUBLIC,commerce_runtime;

-- Restricted membership read for the login decision only. No tenant context yet.
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='commerce_seller_gate') THEN
  CREATE ROLE commerce_seller_gate NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
 END IF;
END $$;
GRANT USAGE,CREATE ON SCHEMA commerce TO commerce_seller_gate;
GRANT EXECUTE ON FUNCTION commerce.actor_scope() TO commerce_seller_gate;
GRANT SELECT(actor_id,tenant_id,active,role) ON commerce.memberships TO commerce_seller_gate;
GRANT SELECT ON commerce.seller_factor_tenants TO commerce_seller_gate;
CREATE POLICY seller_gate_read ON commerce.memberships FOR SELECT TO commerce_seller_gate
 USING(active AND role IN ('owner','manager'));
CREATE FUNCTION commerce.privileged_factor_required(person uuid) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT FROM commerce.memberships m JOIN commerce.seller_factor_tenants p USING(tenant_id)
 WHERE m.actor_id=person AND m.active AND m.role IN ('owner','manager'))
$$;
ALTER FUNCTION commerce.privileged_factor_required(uuid) OWNER TO commerce_seller_gate;
REVOKE CREATE ON SCHEMA commerce FROM commerce_seller_gate;
REVOKE EXECUTE ON FUNCTION commerce.privileged_factor_required(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.privileged_factor_required(uuid) TO CURRENT_USER;

-- Enrollment permanently invalidates earlier sessions. The identity lock also
-- serializes setup against the existing password-only session writer.
CREATE FUNCTION commerce.bind_seller_factor() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 PERFORM id FROM commerce.identities WHERE id=NEW.actor_id AND active FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Inactive seller'; END IF;
 UPDATE commerce.sessions SET revoked_at=clock_timestamp()
  WHERE actor_id=NEW.actor_id AND revoked_at IS NULL;
 RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION commerce.bind_seller_factor() FROM PUBLIC;
CREATE TRIGGER bind_seller_factor BEFORE INSERT OR UPDATE OF version ON commerce.seller_factors
 FOR EACH ROW EXECUTE FUNCTION commerce.bind_seller_factor();

-- Bound by the identity table: never persist submitted usernames or IPs.
-- In-process IP and email budgets still apply to unknown accounts.
CREATE TABLE commerce.seller_login_windows(
 actor_id uuid PRIMARY KEY REFERENCES commerce.identities(id) ON DELETE CASCADE,
 opened_at timestamptz NOT NULL,
 used int NOT NULL CHECK(used BETWEEN 1 AND 8)
);
REVOKE ALL ON commerce.seller_login_windows FROM PUBLIC,commerce_runtime;
CREATE FUNCTION commerce.claim_seller_login(person uuid) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE at_time timestamptz:=clock_timestamp();
BEGIN
 INSERT INTO commerce.seller_login_windows AS w(actor_id,opened_at,used)
 SELECT id,at_time,1 FROM commerce.identities WHERE id=person AND active
 ON CONFLICT(actor_id) DO UPDATE SET
  used=CASE WHEN w.opened_at<=at_time-interval '15 minutes' THEN 1 ELSE w.used+1 END,
  opened_at=CASE WHEN w.opened_at<=at_time-interval '15 minutes' THEN at_time ELSE w.opened_at END
 WHERE w.used<8 OR w.opened_at<=at_time-interval '15 minutes';
 RETURN FOUND;
END $$;
REVOKE EXECUTE ON FUNCTION commerce.claim_seller_login(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.claim_seller_login(uuid) TO commerce_runtime;

CREATE FUNCTION commerce.seller_challenge(person uuid)
RETURNS TABLE(required boolean,version uuid,last_step bigint,at_ms bigint)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT f.version IS NOT NULL OR commerce.privileged_factor_required(person),f.version,f.last_step,
        floor(extract(epoch FROM statement_timestamp())*1000)::bigint
 FROM (SELECT person AS id) i LEFT JOIN commerce.seller_factors f ON f.actor_id=i.id
$$;

-- Keep the original signature for unprotected demo users. Recheck after the
-- lock in a new statement so enrollment cannot race password-only issuance.
CREATE OR REPLACE FUNCTION commerce.open_session(actor uuid,digest text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM id FROM commerce.identities WHERE id=actor AND active FOR SHARE;
 IF NOT FOUND OR EXISTS(SELECT FROM commerce.seller_factors WHERE actor_id=actor)
    OR commerce.privileged_factor_required(actor) THEN RETURN; END IF;
 INSERT INTO commerce.sessions(token_hash,actor_id,expires_at)
 VALUES(digest,actor,clock_timestamp()+interval '8 hours');
END $$;

-- The HTTP service verifies both credentials. The database is the sole
-- replay checkpoint; never write shared replay state to a local file.
CREATE FUNCTION commerce.open_seller_session(person uuid,digest text,expected uuid,used_step bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE current_step bigint;
BEGIN
 PERFORM id FROM commerce.identities WHERE id=person AND active FOR SHARE;
 IF NOT FOUND THEN RETURN; END IF;
 current_step:=floor(extract(epoch FROM clock_timestamp())/30);
 UPDATE commerce.seller_factors SET last_step=used_step
 WHERE actor_id=person AND version=expected AND last_step<used_step
   AND used_step IN (current_step,current_step-1);
 IF NOT FOUND THEN RETURN; END IF;
 INSERT INTO commerce.sessions(token_hash,actor_id,expires_at,seller_factor)
 VALUES(digest,person,clock_timestamp()+interval '8 hours',expected);
END $$;
CREATE OR REPLACE FUNCTION commerce.session_actor(digest text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT s.actor_id FROM commerce.sessions s JOIN commerce.identities i ON i.id=s.actor_id
 LEFT JOIN commerce.seller_factors f ON f.actor_id=i.id
 WHERE s.token_hash=digest AND s.expires_at>now() AND s.revoked_at IS NULL AND i.active
 AND ((s.seller_factor IS NOT NULL AND s.seller_factor=f.version)
 OR (s.seller_factor IS NULL AND f.actor_id IS NULL AND NOT commerce.privileged_factor_required(i.id)))
$$;
REVOKE EXECUTE ON FUNCTION commerce.seller_challenge(uuid),commerce.open_seller_session(uuid,text,uuid,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.seller_challenge(uuid),commerce.open_seller_session(uuid,text,uuid,bigint) TO commerce_runtime;
COMMIT;
