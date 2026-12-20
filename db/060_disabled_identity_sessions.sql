BEGIN;
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname='commerce_session_revoker') THEN
  CREATE ROLE commerce_session_revoker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
 END IF;
END $$;
GRANT USAGE,CREATE ON SCHEMA commerce TO commerce_session_revoker;
GRANT SELECT(actor_id,revoked_at),UPDATE(revoked_at) ON commerce.sessions TO commerce_session_revoker;
CREATE FUNCTION commerce.revoke_disabled_identity_sessions()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 UPDATE commerce.sessions SET revoked_at=clock_timestamp()
 WHERE actor_id=NEW.id AND revoked_at IS NULL;
 RETURN NULL;
END $$;
ALTER FUNCTION commerce.revoke_disabled_identity_sessions() OWNER TO commerce_session_revoker;
REVOKE CREATE ON SCHEMA commerce FROM commerce_session_revoker;
REVOKE EXECUTE ON FUNCTION commerce.revoke_disabled_identity_sessions() FROM PUBLIC;
CREATE TRIGGER revoke_disabled_identity_sessions
AFTER UPDATE OF active ON commerce.identities FOR EACH ROW WHEN(OLD.active AND NOT NEW.active)
EXECUTE FUNCTION commerce.revoke_disabled_identity_sessions();

-- Use the same identity row as the disabling transaction. Once disabled, no
-- concurrent login can insert an unrevoked session from an older active snapshot.
CREATE OR REPLACE FUNCTION commerce.open_session(actor uuid,digest text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 INSERT INTO commerce.sessions(token_hash,actor_id,expires_at)
 SELECT digest,id,clock_timestamp()+interval '8 hours'
 FROM commerce.identities WHERE id=actor AND active FOR SHARE
$$;
COMMIT;
