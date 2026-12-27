BEGIN;
-- The maintenance owner opens and completes requests. A named, delegated
-- reviewer can only inspect and approve the requests explicitly assigned to them.
ALTER TABLE commerce.onboarding_reviewers
 ADD COLUMN can_witness boolean NOT NULL DEFAULT false,
 ADD COLUMN recovery_hold boolean NOT NULL DEFAULT false,
 ADD COLUMN factor_version uuid,
 ADD CONSTRAINT held_reviewer_is_disabled CHECK (NOT recovery_hold OR NOT enabled);

CREATE TABLE commerce.reviewer_recoveries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 subject_id uuid NOT NULL REFERENCES commerce.onboarding_reviewers(id),
 witness_id uuid NOT NULL REFERENCES commerce.onboarding_reviewers(id),
 subject_revision uuid NOT NULL,
 witness_revision uuid NOT NULL,
 opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL,
 approved_at timestamptz,
 finished_at timestamptz,
 replaced_at timestamptz,
 CHECK (subject_id<>witness_id),
 CHECK (expires_at>opened_at AND expires_at<=opened_at+interval '15 minutes'),
 CHECK (approved_at IS NULL OR (approved_at>=opened_at AND approved_at<expires_at)),
 CHECK (finished_at IS NULL OR (approved_at IS NOT NULL AND finished_at>=approved_at AND finished_at<expires_at)),
 CHECK (replaced_at IS NULL OR finished_at IS NULL)
);
CREATE UNIQUE INDEX one_recovery_per_subject ON commerce.reviewer_recoveries(subject_id)
 WHERE finished_at IS NULL AND replaced_at IS NULL;

-- No free-text notes, request bodies, passwords, code material or cookies in the trail.
CREATE TABLE commerce.reviewer_recovery_events (
 ticket uuid NOT NULL REFERENCES commerce.reviewer_recoveries(id),
 stage text NOT NULL CHECK(stage IN ('requested','approved','completed','superseded')),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 actor_login name NOT NULL DEFAULT session_user,
 PRIMARY KEY(ticket,stage)
);
REVOKE ALL ON commerce.reviewer_recoveries,commerce.reviewer_recovery_events
 FROM PUBLIC,commerce_onboarding_operator,commerce_runtime;
GRANT SELECT,UPDATE(approved_at) ON commerce.reviewer_recoveries TO commerce_onboarding_decider;
GRANT INSERT(ticket,stage) ON commerce.reviewer_recovery_events TO commerce_onboarding_decider;
GRANT CREATE ON SCHEMA commerce TO commerce_onboarding_decider;

CREATE FUNCTION commerce.reviewer_factor_context() RETURNS TABLE(factor_version uuid,can_witness boolean)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT r.factor_version,r.can_witness FROM commerce.onboarding_reviewers r
 JOIN commerce.active_reviewer() a ON a.reviewer_id=r.id WHERE r.db_login=session_user
$$;
-- The same conditions govern listing and approval. An intervening suspension,
-- renewal or change of either person's permissions invalidates the request.
CREATE FUNCTION commerce.my_recoveries() RETURNS TABLE(ticket uuid,login name,expires_at timestamptz)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT q.id,t.db_login,q.expires_at FROM commerce.reviewer_recoveries q
 JOIN commerce.onboarding_reviewers t ON t.id=q.subject_id AND t.revision=q.subject_revision
 JOIN commerce.onboarding_reviewers w ON w.id=q.witness_id AND w.revision=q.witness_revision
 JOIN commerce.active_reviewer() a ON a.reviewer_id=w.id
 WHERE w.can_witness AND t.recovery_hold AND NOT t.enabled AND t.can_review
   AND t.valid_until>statement_timestamp() AND q.expires_at>statement_timestamp()
   AND q.approved_at IS NULL AND q.finished_at IS NULL AND q.replaced_at IS NULL
 ORDER BY q.expires_at,q.id LIMIT 33
$$;
CREATE FUNCTION commerce.approve_recovery(request_id uuid,expected_revision uuid) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE item commerce.reviewer_recoveries%ROWTYPE;
BEGIN
 SELECT * INTO item FROM commerce.reviewer_recoveries q WHERE q.id=request_id
  AND q.witness_revision=expected_revision AND q.approved_at IS NULL AND q.finished_at IS NULL
  AND q.replaced_at IS NULL AND q.expires_at>clock_timestamp()
  AND q.witness_id IN (SELECT reviewer_id FROM commerce.active_reviewer()) FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM r.id FROM commerce.onboarding_reviewers r
  WHERE r.id IN (item.subject_id,item.witness_id) ORDER BY r.id FOR SHARE;
 IF NOT EXISTS(SELECT FROM commerce.my_recoveries() WHERE ticket=request_id) THEN RETURN false; END IF;
 UPDATE commerce.reviewer_recoveries SET approved_at=clock_timestamp()
  WHERE id=request_id AND approved_at IS NULL AND expires_at>clock_timestamp();
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO commerce.reviewer_recovery_events(ticket,stage) VALUES(request_id,'approved');
 RETURN true;
END $$;
ALTER FUNCTION commerce.reviewer_factor_context() OWNER TO commerce_onboarding_decider;
ALTER FUNCTION commerce.my_recoveries() OWNER TO commerce_onboarding_decider;
ALTER FUNCTION commerce.approve_recovery(uuid,uuid) OWNER TO commerce_onboarding_decider;
REVOKE CREATE ON SCHEMA commerce FROM commerce_onboarding_decider;
REVOKE EXECUTE ON FUNCTION commerce.reviewer_factor_context(),commerce.my_recoveries(),commerce.approve_recovery(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.reviewer_factor_context(),commerce.my_recoveries(),commerce.approve_recovery(uuid,uuid) TO commerce_onboarding_operator;
COMMIT;
