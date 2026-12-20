BEGIN;
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname='commerce_billing_operator') THEN
  CREATE ROLE commerce_billing_operator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
 END IF;
END $$;
CREATE TABLE commerce.subscription_plan_versions (
 id uuid PRIMARY KEY,
 code text NOT NULL CHECK(code ~ '^[a-z][a-z0-9_]{1,39}$'),
 version integer NOT NULL CHECK(version>0),
 title text NOT NULL CHECK(char_length(btrim(title)) BETWEEN 1 AND 100),
 cadence text NOT NULL CHECK(cadence IN ('month','year')),
 price_irr bigint NOT NULL CHECK(price_irr>=0),
 product_limit integer NOT NULL CHECK(product_limit>=0),
 storage_limit_bytes bigint NOT NULL CHECK(storage_limit_bytes>=0),
 staff_limit integer NOT NULL CHECK(staff_limit>=0),
 store_limit integer NOT NULL CHECK(store_limit>=0),
 entitlements jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(entitlements)='object' AND octet_length(entitlements::text)<=4096),
 UNIQUE(code,version)
);
CREATE TABLE commerce.subscription_periods (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL REFERENCES commerce.tenants(id),
 plan_id uuid NOT NULL REFERENCES commerce.subscription_plan_versions(id),
 kind text NOT NULL CHECK(kind IN ('trial','term')),
 starts_at timestamptz NOT NULL,
 ends_at timestamptz NOT NULL,
 grace_ends_at timestamptz NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now(),
 CHECK(isfinite(starts_at) AND isfinite(ends_at) AND isfinite(grace_ends_at)
   AND ends_at>starts_at AND grace_ends_at>=ends_at AND grace_ends_at<=ends_at+interval '744 hours'
   AND (kind<>'trial' OR grace_ends_at=ends_at)),
 EXCLUDE USING gist (tenant_id WITH =, tstzrange(starts_at,ends_at,'[)') WITH &&)
);
CREATE UNIQUE INDEX one_trial_per_tenant ON commerce.subscription_periods(tenant_id) WHERE kind='trial';
CREATE INDEX subscription_period_lookup ON commerce.subscription_periods(tenant_id,starts_at DESC);
CREATE TABLE commerce.subscription_cancellations (
 period_id uuid PRIMARY KEY REFERENCES commerce.subscription_periods(id),
 recorded_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE commerce.subscription_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.subscription_periods FORCE ROW LEVEL SECURITY;
CREATE POLICY subscription_manager_read ON commerce.subscription_periods FOR SELECT TO commerce_runtime
 USING(commerce.can_access(tenant_id,NULL,ARRAY['owner','manager']));
CREATE POLICY subscription_operator_read ON commerce.subscription_periods FOR SELECT TO commerce_billing_operator USING(true);
CREATE POLICY subscription_operator_insert ON commerce.subscription_periods FOR INSERT TO commerce_billing_operator WITH CHECK(true);
ALTER TABLE commerce.subscription_cancellations ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.subscription_cancellations FORCE ROW LEVEL SECURITY;
CREATE POLICY subscription_cancel_manager_read ON commerce.subscription_cancellations FOR SELECT TO commerce_runtime
 USING(EXISTS(SELECT 1 FROM commerce.subscription_periods p WHERE p.id=period_id));
CREATE POLICY subscription_cancel_operator_read ON commerce.subscription_cancellations FOR SELECT TO commerce_billing_operator USING(true);
CREATE POLICY subscription_cancel_operator_insert ON commerce.subscription_cancellations FOR INSERT TO commerce_billing_operator WITH CHECK(true);
GRANT USAGE ON SCHEMA commerce TO commerce_billing_operator;
GRANT SELECT ON commerce.subscription_plan_versions,commerce.subscription_periods,commerce.subscription_cancellations TO commerce_runtime,commerce_billing_operator;
GRANT INSERT(id,code,version,title,cadence,price_irr,product_limit,storage_limit_bytes,staff_limit,store_limit,entitlements) ON commerce.subscription_plan_versions TO commerce_billing_operator;
GRANT INSERT(id,tenant_id,plan_id,kind,starts_at,ends_at,grace_ends_at) ON commerce.subscription_periods TO commerce_billing_operator;
GRANT INSERT(period_id) ON commerce.subscription_cancellations TO commerce_billing_operator;
COMMIT;
