BEGIN;
-- Provision this direct login in the isolated cluster before migrating.
-- It never joins the table-owning checkout processor or the HTTP runtime.
DO $guard$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM pg_catalog.pg_roles
   WHERE rolname='commerce_expiry_worker' AND rolcanlogin AND NOT rolsuper
     AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication
     AND NOT rolbypassrls AND NOT rolinherit
 ) OR EXISTS (
   SELECT 1 FROM pg_catalog.pg_auth_members
   WHERE member='commerce_expiry_worker'::regrole OR roleid='commerce_expiry_worker'::regrole
 ) THEN
  RAISE EXCEPTION 'isolated_expiry_login_required';
 END IF;
END
$guard$;
REVOKE EXECUTE ON FUNCTION commerce.expire_local_checkout(integer) FROM PUBLIC,commerce_runtime;
GRANT USAGE ON SCHEMA commerce TO commerce_expiry_worker;
GRANT EXECUTE ON FUNCTION commerce.expire_local_checkout(integer) TO commerce_expiry_worker;
COMMIT;
