BEGIN;
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname='commerce_onboarding_decider') THEN
  CREATE ROLE commerce_onboarding_decider NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
 END IF;
END $$;
CREATE POLICY application_decider_read ON commerce.seller_applications FOR SELECT TO commerce_onboarding_decider USING(true);
CREATE POLICY application_decider_update ON commerce.seller_applications FOR UPDATE TO commerce_onboarding_decider
 USING(state='submitted') WITH CHECK(state IN ('needs_changes','approved','rejected'));
CREATE POLICY acceptance_decider_read ON commerce.seller_agreement_acceptances FOR SELECT TO commerce_onboarding_decider USING(true);
CREATE POLICY tenants_decider_create ON commerce.tenants FOR INSERT TO commerce_onboarding_decider WITH CHECK(state='active');
CREATE POLICY stores_decider_create ON commerce.stores FOR INSERT TO commerce_onboarding_decider WITH CHECK(NOT published);
CREATE POLICY membership_decider_create ON commerce.memberships FOR INSERT TO commerce_onboarding_decider
 WITH CHECK(role='owner' AND store_id IS NULL AND active);
GRANT USAGE,CREATE ON SCHEMA commerce TO commerce_onboarding_decider;
GRANT SELECT(id,actor_id,store_slug,business_name,state) ON commerce.seller_applications TO commerce_onboarding_decider;
GRANT SELECT(application_id,actor_id,agreement_version) ON commerce.seller_agreement_acceptances TO commerce_onboarding_decider;
GRANT SELECT(version,active) ON commerce.agreement_versions TO commerce_onboarding_decider;
GRANT INSERT(id,label,state) ON commerce.tenants TO commerce_onboarding_decider;
GRANT INSERT(id,tenant_id,slug,label) ON commerce.stores TO commerce_onboarding_decider;
GRANT INSERT(id,actor_id,tenant_id,role) ON commerce.memberships TO commerce_onboarding_decider;
GRANT UPDATE(state,review_note,reviewed_at,tenant_id) ON commerce.seller_applications TO commerce_onboarding_decider;
GRANT INSERT(application_id,decision,reason) ON commerce.seller_review_log TO commerce_onboarding_decider;

CREATE FUNCTION commerce.decide_seller_application(request_id uuid,outcome text,note text)
RETURNS TABLE(result text,tenant uuid,store uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a record;
BEGIN
 IF session_user<>'commerce_onboarding_operator' THEN
  RETURN QUERY SELECT 'missing'::text,NULL::uuid,NULL::uuid; RETURN;
 END IF;
 IF request_id IS NULL OR outcome IS NULL OR outcome NOT IN ('approved','rejected','needs_changes')
    OR note IS NULL OR char_length(btrim(note)) NOT BETWEEN 1 AND 500 THEN
  RETURN QUERY SELECT 'invalid'::text,NULL::uuid,NULL::uuid; RETURN;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(request_id::text,0));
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
 INSERT INTO commerce.seller_review_log(application_id,decision,reason) VALUES(request_id,outcome,btrim(note));
 result:='ok';
 RETURN NEXT;
END $$;
ALTER FUNCTION commerce.decide_seller_application(uuid,text,text) OWNER TO commerce_onboarding_decider;
REVOKE CREATE ON SCHEMA commerce FROM commerce_onboarding_decider;
REVOKE EXECUTE ON FUNCTION commerce.decide_seller_application(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.decide_seller_application(uuid,text,text) TO commerce_onboarding_operator;

DROP POLICY application_ops_review ON commerce.seller_applications;
DROP POLICY tenants_ops_create ON commerce.tenants;
DROP POLICY stores_ops_create ON commerce.stores;
DROP POLICY membership_ops_create ON commerce.memberships;
REVOKE UPDATE(state,review_note,reviewed_at,tenant_id) ON commerce.seller_applications FROM commerce_onboarding_operator;
REVOKE INSERT ON commerce.tenants,commerce.stores,commerce.memberships,commerce.seller_review_log FROM commerce_onboarding_operator;
COMMIT;
