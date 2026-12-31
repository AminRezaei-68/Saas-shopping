BEGIN;
-- Local maintenance only. One row per witnessed hold. Never store credentials,
-- one-time codes, token hashes, file paths or enrollment material here.
CREATE TABLE commerce.seller_recoveries (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL REFERENCES commerce.tenants(id),
 subject_id uuid NOT NULL REFERENCES commerce.identities(id),
 witness_id uuid NOT NULL REFERENCES commerce.identities(id),
 old_version uuid NOT NULL,
 witness_version uuid NOT NULL,
 opened_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL,
 replaced_at timestamptz,
 completed_at timestamptz,
 new_version uuid UNIQUE,
 CHECK(subject_id<>witness_id AND old_version<>witness_version),
 CHECK(expires_at=opened_at+interval '15 minutes'),
 CHECK(replaced_at IS NULL OR (replaced_at>=opened_at AND completed_at IS NULL)),
 CHECK((new_version IS NULL)=(completed_at IS NULL)),
 CHECK(completed_at IS NULL OR
  (completed_at>=opened_at AND completed_at<expires_at AND new_version<>old_version))
);
CREATE UNIQUE INDEX one_seller_recovery ON commerce.seller_recoveries(subject_id)
 WHERE replaced_at IS NULL AND completed_at IS NULL;
REVOKE ALL ON commerce.seller_recoveries FROM PUBLIC,commerce_runtime;
ALTER TABLE commerce.seller_factors ADD COLUMN recovery_hold boolean NOT NULL DEFAULT false;

-- The existing bind trigger handles the version change. Revoke immediately
-- when entering the hold too, even if the new enrollment is never confirmed.
CREATE FUNCTION commerce.hold_seller_sessions() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 UPDATE commerce.sessions SET revoked_at=clock_timestamp()
 WHERE actor_id=NEW.actor_id AND revoked_at IS NULL;
 RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION commerce.hold_seller_sessions() FROM PUBLIC;
CREATE TRIGGER hold_seller_sessions AFTER UPDATE OF recovery_hold ON commerce.seller_factors
 FOR EACH ROW WHEN (NEW.recovery_hold AND NOT OLD.recovery_hold)
 EXECUTE FUNCTION commerce.hold_seller_sessions();

CREATE OR REPLACE FUNCTION commerce.seller_challenge(person uuid)
RETURNS TABLE(required boolean,version uuid,last_step bigint,at_ms bigint)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT f.version IS NOT NULL OR commerce.privileged_factor_required(person),
        CASE WHEN NOT f.recovery_hold THEN f.version END,f.last_step,
        floor(extract(epoch FROM statement_timestamp())*1000)::bigint
 FROM (SELECT person AS id) i LEFT JOIN commerce.seller_factors f ON f.actor_id=i.id
$$;

-- The HTTP service verifies both credentials. The database is the sole
-- replay checkpoint; never write shared replay state to a local file.
CREATE OR REPLACE FUNCTION commerce.open_seller_session(person uuid,digest text,expected uuid,used_step bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE current_step bigint;
BEGIN
 PERFORM id FROM commerce.identities WHERE id=person AND active FOR SHARE;
 IF NOT FOUND THEN RETURN; END IF;
 current_step:=floor(extract(epoch FROM clock_timestamp())/30);
 UPDATE commerce.seller_factors SET last_step=used_step
 WHERE actor_id=person AND NOT recovery_hold AND version=expected AND last_step<used_step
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
 AND ((s.seller_factor IS NOT NULL AND s.seller_factor=f.version AND NOT f.recovery_hold)
 OR (s.seller_factor IS NULL AND f.actor_id IS NULL AND NOT commerce.privileged_factor_required(i.id)))
$$;
COMMIT;
