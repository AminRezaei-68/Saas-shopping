BEGIN;
CREATE TABLE commerce.agreement_versions (
 version text PRIMARY KEY, title text NOT NULL, content text NOT NULL,
 active boolean NOT NULL DEFAULT false, published_at timestamptz NOT NULL DEFAULT now(),
 CHECK (char_length(version) BETWEEN 1 AND 40),
 CHECK (char_length(content) BETWEEN 1 AND 50000)
);
CREATE UNIQUE INDEX one_active_agreement ON commerce.agreement_versions((true)) WHERE active;
CREATE TABLE commerce.seller_applications (
 id uuid PRIMARY KEY, actor_id uuid NOT NULL REFERENCES commerce.identities(id),
 store_slug text NOT NULL CHECK (store_slug ~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$'),
 business_name text NOT NULL CHECK (char_length(business_name) BETWEEN 1 AND 120),
 state text NOT NULL DEFAULT 'submitted' CHECK(state IN ('submitted','needs_changes','approved','rejected')),
 review_note text, reviewed_at timestamptz, tenant_id uuid REFERENCES commerce.tenants(id),
 submitted_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((state='approved')=(tenant_id IS NOT NULL))
);
CREATE UNIQUE INDEX active_applicant ON commerce.seller_applications(actor_id) WHERE state IN ('submitted','approved');
CREATE UNIQUE INDEX active_requested_slug ON commerce.seller_applications(store_slug) WHERE state IN ('submitted','approved');
CREATE TABLE commerce.seller_agreement_acceptances (
 application_id uuid PRIMARY KEY REFERENCES commerce.seller_applications(id), actor_id uuid NOT NULL REFERENCES commerce.identities(id),
 agreement_version text NOT NULL REFERENCES commerce.agreement_versions(version),
 accepted_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE commerce.seller_review_log (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), application_id uuid NOT NULL REFERENCES commerce.seller_applications(id),
 decision text NOT NULL, reason text NOT NULL, operator_user text NOT NULL DEFAULT session_user,
 decided_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE commerce.seller_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.seller_applications FORCE ROW LEVEL SECURITY;
ALTER TABLE commerce.seller_agreement_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.seller_agreement_acceptances FORCE ROW LEVEL SECURITY;
CREATE POLICY application_self_read ON commerce.seller_applications FOR SELECT TO commerce_runtime
 USING(actor_id=commerce.actor_scope());
CREATE POLICY application_self_submit ON commerce.seller_applications FOR INSERT TO commerce_runtime
 WITH CHECK(actor_id=commerce.actor_scope() AND state='submitted' AND tenant_id IS NULL AND review_note IS NULL AND reviewed_at IS NULL);
CREATE POLICY acceptance_self_read ON commerce.seller_agreement_acceptances FOR SELECT TO commerce_runtime
 USING(actor_id=commerce.actor_scope());
CREATE POLICY acceptance_self_insert ON commerce.seller_agreement_acceptances FOR INSERT TO commerce_runtime
 WITH CHECK(actor_id=commerce.actor_scope() AND EXISTS(SELECT 1 FROM commerce.seller_applications a
 WHERE a.id=application_id AND a.actor_id=commerce.actor_scope() AND a.state='submitted')
 AND EXISTS(SELECT 1 FROM commerce.agreement_versions v WHERE v.version=agreement_version AND v.active));
GRANT SELECT ON commerce.agreement_versions,commerce.seller_applications,commerce.seller_agreement_acceptances TO commerce_runtime;
GRANT INSERT (id,actor_id,store_slug,business_name) ON commerce.seller_applications TO commerce_runtime;
GRANT INSERT (application_id,actor_id,agreement_version) ON commerce.seller_agreement_acceptances TO commerce_runtime;
-- The separate operator account authorizes onboarding. It has no password/session privileges.
CREATE POLICY application_ops_read ON commerce.seller_applications FOR SELECT TO commerce_onboarding_operator USING(true);
CREATE POLICY application_ops_review ON commerce.seller_applications FOR UPDATE TO commerce_onboarding_operator
 USING(state='submitted') WITH CHECK(state IN ('needs_changes','approved','rejected'));
CREATE POLICY acceptance_ops_read ON commerce.seller_agreement_acceptances FOR SELECT TO commerce_onboarding_operator USING(true);
CREATE POLICY tenants_ops_create ON commerce.tenants FOR INSERT TO commerce_onboarding_operator WITH CHECK (state='active');
CREATE POLICY stores_ops_create ON commerce.stores FOR INSERT TO commerce_onboarding_operator WITH CHECK (NOT published);
CREATE POLICY membership_ops_create ON commerce.memberships FOR INSERT TO commerce_onboarding_operator
 WITH CHECK (role='owner' AND store_id IS NULL AND active);
GRANT USAGE ON SCHEMA commerce TO commerce_onboarding_operator;
GRANT SELECT ON commerce.agreement_versions,commerce.seller_applications,commerce.seller_agreement_acceptances TO commerce_onboarding_operator;
GRANT INSERT ON commerce.tenants,commerce.stores,commerce.memberships TO commerce_onboarding_operator;
GRANT UPDATE (state,review_note,reviewed_at,tenant_id) ON commerce.seller_applications TO commerce_onboarding_operator;
GRANT INSERT ON commerce.seller_review_log TO commerce_onboarding_operator;
COMMIT;
