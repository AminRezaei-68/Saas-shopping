BEGIN;
-- Private pilot. Derive facts from committed changes, not caller-supplied
-- event strings. No foreign keys: deleting a session must not erase history.
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname='commerce_access_reader') THEN
  CREATE ROLE commerce_access_reader NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
 END IF;
 IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname='commerce_access_reader'
    AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit))
 OR EXISTS (SELECT FROM pg_catalog.pg_auth_members WHERE member='commerce_access_reader'::regrole
    OR roleid='commerce_access_reader'::regrole) THEN
  RAISE EXCEPTION 'isolated_access_reader_required';
 END IF;
END $$;

CREATE SCHEMA commerce_access;
REVOKE ALL ON SCHEMA commerce_access FROM PUBLIC,commerce_runtime;
CREATE TABLE commerce_access.events (
 event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 happened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 kind text NOT NULL CHECK(kind IN ('attempt_reserved','session_opened','factor_session_opened',
  'session_revoked','recovery_held','recovery_replaced','recovery_completed')),
 actor_id uuid NOT NULL,
 tenant_id uuid,
 witness_id uuid,
 recovery_id uuid,
 CHECK (CASE WHEN kind LIKE 'recovery_%' THEN
   tenant_id IS NOT NULL AND witness_id IS NOT NULL AND recovery_id IS NOT NULL AND actor_id<>witness_id
  ELSE tenant_id IS NULL AND witness_id IS NULL AND recovery_id IS NULL END)
);
CREATE INDEX access_by_actor ON commerce_access.events(actor_id,event_id);
CREATE UNIQUE INDEX access_recovery_stage ON commerce_access.events(recovery_id,kind) WHERE recovery_id IS NOT NULL;
REVOKE ALL ON commerce_access.events FROM PUBLIC,commerce_runtime;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA commerce_access FROM PUBLIC,commerce_runtime;
GRANT USAGE ON SCHEMA commerce_access TO commerce_access_reader;
GRANT SELECT ON commerce_access.events TO commerce_access_reader;

-- No grants on this function. A failed insert rolls back the source action.
CREATE FUNCTION commerce_access.capture() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE label text;
BEGIN
 IF TG_TABLE_SCHEMA<>'commerce' THEN RAISE EXCEPTION 'Unexpected event source'; END IF;
 IF TG_TABLE_NAME='seller_login_windows' THEN
  -- A real attempt budget was consumed, NOT evidence of a wrong password.
  INSERT INTO commerce_access.events(kind,actor_id) VALUES('attempt_reserved',NEW.actor_id);
 ELSIF TG_TABLE_NAME='sessions' THEN
  IF TG_OP='INSERT' THEN
   label:=CASE WHEN NEW.seller_factor IS NULL THEN 'session_opened' ELSE 'factor_session_opened' END;
  ELSIF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
   label:='session_revoked';
  ELSE RETURN NULL;
  END IF;
  INSERT INTO commerce_access.events(kind,actor_id) VALUES(label,NEW.actor_id);
 ELSIF TG_TABLE_NAME='seller_recoveries' THEN
  IF TG_OP='INSERT' THEN label:='recovery_held';
  ELSIF OLD.replaced_at IS NULL AND NEW.replaced_at IS NOT NULL THEN label:='recovery_replaced';
  ELSIF OLD.completed_at IS NULL AND NEW.completed_at IS NOT NULL THEN label:='recovery_completed';
  ELSE RETURN NULL;
  END IF;
  INSERT INTO commerce_access.events(kind,actor_id,tenant_id,witness_id,recovery_id)
   VALUES(label,NEW.subject_id,NEW.tenant_id,NEW.witness_id,NEW.id);
 ELSE RAISE EXCEPTION 'Unexpected event source';
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION commerce_access.capture() FROM PUBLIC,commerce_runtime,commerce_access_reader;
CREATE TRIGGER capture_seller_attempt AFTER INSERT OR UPDATE OF used ON commerce.seller_login_windows
 FOR EACH ROW EXECUTE FUNCTION commerce_access.capture();
CREATE TRIGGER capture_seller_session AFTER INSERT OR UPDATE OF revoked_at ON commerce.sessions
 FOR EACH ROW EXECUTE FUNCTION commerce_access.capture();
CREATE TRIGGER capture_seller_recovery AFTER INSERT OR UPDATE OF completed_at,replaced_at ON commerce.seller_recoveries
 FOR EACH ROW EXECUTE FUNCTION commerce_access.capture();
COMMIT;
