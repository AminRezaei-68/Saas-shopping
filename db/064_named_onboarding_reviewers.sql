BEGIN;
-- Only the maintenance owner provisions logins. The shared role now supplies
-- privileges, never a personal identity. Historical log rows stay unattributed.
CREATE TABLE commerce.onboarding_reviewers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 db_login name NOT NULL UNIQUE CHECK(db_login::text ~ '^commerce_reviewer_[a-z][a-z0-9_]{2,29}$'),
 enabled boolean NOT NULL DEFAULT false,
 can_review boolean NOT NULL DEFAULT false,
 valid_until timestamptz NOT NULL,
 revision uuid NOT NULL DEFAULT gen_random_uuid()
);
REVOKE ALL ON commerce.onboarding_reviewers FROM PUBLIC,commerce_runtime,commerce_onboarding_operator;
CREATE FUNCTION commerce.rotate_reviewer_revision() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.id IS DISTINCT FROM OLD.id OR NEW.db_login IS DISTINCT FROM OLD.db_login THEN
  RAISE EXCEPTION 'reviewer identity is immutable';
 END IF;
 NEW.revision:=gen_random_uuid();
 RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION commerce.rotate_reviewer_revision() FROM PUBLIC;
CREATE TRIGGER rotate_reviewer_revision BEFORE UPDATE ON commerce.onboarding_reviewers
 FOR EACH ROW EXECUTE FUNCTION commerce.rotate_reviewer_revision();

ALTER TABLE commerce.seller_review_log ADD COLUMN reviewer_id uuid REFERENCES commerce.onboarding_reviewers(id);
-- Historical entries retain a NULL; new entries must always be attributed.
ALTER TABLE commerce.seller_review_log ADD CONSTRAINT attributed_review CHECK (reviewer_id IS NOT NULL) NOT VALID;
GRANT SELECT ON commerce.onboarding_reviewers TO commerce_onboarding_decider;
GRANT UPDATE(revision) ON commerce.onboarding_reviewers TO commerce_onboarding_decider;
GRANT INSERT(reviewer_id) ON commerce.seller_review_log TO commerce_onboarding_decider;
GRANT CREATE ON SCHEMA commerce TO commerce_onboarding_decider;

-- session_user survives SET ROLE. No user ID, login or role is supplied by a form.
CREATE FUNCTION commerce.active_reviewer() RETURNS TABLE(reviewer_id uuid,revision uuid)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT r.id,r.revision FROM commerce.onboarding_reviewers r
 WHERE r.db_login=session_user AND r.enabled AND r.can_review AND r.valid_until>statement_timestamp()
   AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname=session_user AND rolcanlogin)
   AND pg_has_role(session_user,'commerce_onboarding_operator','USAGE')
$$;
ALTER FUNCTION commerce.active_reviewer() OWNER TO commerce_onboarding_decider;
REVOKE EXECUTE ON FUNCTION commerce.active_reviewer() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.active_reviewer() TO commerce_onboarding_operator;
ALTER POLICY application_ops_read ON commerce.seller_applications USING(EXISTS (SELECT 1 FROM commerce.active_reviewer()));
ALTER POLICY acceptance_ops_read ON commerce.seller_agreement_acceptances USING(EXISTS (SELECT 1 FROM commerce.active_reviewer()));

-- Keep migration 059's decision contract and serialization. Recheck permission
-- after the application lock, and hold it through the audit insert and commit.
CREATE OR REPLACE FUNCTION commerce.decide_seller_application(request_id uuid,outcome text,note text)
RETURNS TABLE(result text,tenant uuid,store uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a record; reviewer uuid;
BEGIN
 IF NOT EXISTS(SELECT FROM commerce.active_reviewer()) THEN
  RETURN QUERY SELECT 'missing'::text,NULL::uuid,NULL::uuid; RETURN;
 END IF;
 IF request_id IS NULL OR outcome IS NULL OR outcome NOT IN ('approved','rejected','needs_changes')
    OR note IS NULL OR char_length(btrim(note)) NOT BETWEEN 1 AND 500 THEN
  RETURN QUERY SELECT 'invalid'::text,NULL::uuid,NULL::uuid; RETURN;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(request_id::text,0));
 SELECT r.id INTO reviewer FROM commerce.onboarding_reviewers r
 WHERE r.db_login=session_user AND r.enabled AND r.can_review AND r.valid_until>clock_timestamp()
   AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname=session_user AND rolcanlogin)
   AND pg_has_role(session_user,'commerce_onboarding_operator','USAGE') FOR SHARE;
 IF NOT FOUND THEN RETURN QUERY SELECT 'missing'::text,NULL::uuid,NULL::uuid; RETURN; END IF;
 SELECT sa.id,sa.actor_id,sa.store_slug,sa.business_name,sa.state INTO a
 FROM commerce.seller_applications sa WHERE sa.id=request_id;
 IF NOT FOUND THEN RETURN QUERY SELECT 'missing'::text,NULL::uuid,NULL::uuid; RETURN; END IF;
 IF a.state<>'submitted' THEN RETURN QUERY SELECT 'application_conflict'::text,NULL::uuid,NULL::uuid; RETURN; END IF;

 IF outcome='approved' THEN
  IF NOT EXISTS (
   SELECT 1 FROM commerce.seller_agreement_acceptances s JOIN commerce.agreement_versions v ON v.version=s.agreement_version
   WHERE s.application_id=request_id AND s.actor_id=a.actor_id AND v.active
  ) THEN RETURN QUERY SELECT 'agreement_changed'::text,NULL::uuid,NULL::uuid; RETURN; END IF;
  tenant:=gen_random_uuid(); store:=gen_random_uuid();
  INSERT INTO commerce.tenants(id,label,state) VALUES(tenant,a.business_name,'active');
  INSERT INTO commerce.stores(id,tenant_id,slug,label) VALUES(store,tenant,a.store_slug,a.business_name);
  INSERT INTO commerce.memberships(id,actor_id,tenant_id,role) VALUES(gen_random_uuid(),a.actor_id,tenant,'owner');
 END IF;
 UPDATE commerce.seller_applications sa SET state=outcome,review_note=btrim(note),reviewed_at=now(),tenant_id=tenant
 WHERE sa.id=request_id AND sa.state='submitted';
 IF NOT FOUND THEN RAISE EXCEPTION 'application review no longer pending' USING ERRCODE='40001'; END IF;
 INSERT INTO commerce.seller_review_log(application_id,decision,reason,reviewer_id) VALUES(request_id,outcome,btrim(note),reviewer);
 result:='ok';
 RETURN NEXT;
END $$;
REVOKE CREATE ON SCHEMA commerce FROM commerce_onboarding_decider;
REVOKE EXECUTE ON FUNCTION commerce.decide_seller_application(uuid,text,text) FROM PUBLIC;
COMMIT;
