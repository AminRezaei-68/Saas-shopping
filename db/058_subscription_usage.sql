BEGIN;
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname='commerce_subscription_meter') THEN
  CREATE ROLE commerce_subscription_meter NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
 END IF;
END $$;
CREATE INDEX active_memberships_tenant_actor ON commerce.memberships(tenant_id,actor_id) WHERE active;
CREATE POLICY subscription_meter_memberships ON commerce.memberships FOR SELECT TO commerce_subscription_meter
 USING(tenant_id=commerce.tenant_scope() AND commerce.store_scope() IS NULL AND active);
CREATE POLICY subscription_meter_media ON commerce.product_media FOR SELECT TO commerce_subscription_meter
 USING(tenant_id=commerce.tenant_scope() AND commerce.store_scope() IS NULL);
GRANT USAGE,CREATE ON SCHEMA commerce TO commerce_subscription_meter;
GRANT EXECUTE ON FUNCTION commerce.actor_scope(),commerce.tenant_scope(),commerce.store_scope(),commerce.can_access(uuid,uuid,text[])
 TO commerce_subscription_meter;
GRANT SELECT(actor_id,tenant_id,store_id,role,active) ON commerce.memberships TO commerce_subscription_meter;
GRANT SELECT(id,active) ON commerce.identities TO commerce_subscription_meter;
GRANT SELECT(tenant_id,blob_digest) ON commerce.product_media TO commerce_subscription_meter;
GRANT SELECT(digest,bytes) ON commerce.product_blobs TO commerce_subscription_meter;

-- Meter actual active team accounts and unique stored product assets, without exposing metadata.
CREATE FUNCTION commerce.subscription_capacity(t uuid)
RETURNS TABLE(staff text,storage_bytes text) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF commerce.can_access(t,NULL,ARRAY['owner','manager']) IS NOT TRUE THEN RETURN; END IF;
 RETURN QUERY SELECT
  (SELECT count(DISTINCT m.actor_id)::text
   FROM commerce.memberships m JOIN commerce.identities i ON i.id=m.actor_id AND i.active
   WHERE m.tenant_id=t AND m.active),
  (SELECT coalesce(sum(b.bytes),0)::text
   FROM (SELECT DISTINCT m.blob_digest FROM commerce.product_media m WHERE m.tenant_id=t) AS refs
   JOIN commerce.product_blobs b ON b.digest=refs.blob_digest);
END $$;
ALTER FUNCTION commerce.subscription_capacity(uuid) OWNER TO commerce_subscription_meter;
REVOKE CREATE ON SCHEMA commerce FROM commerce_subscription_meter;
REVOKE EXECUTE ON FUNCTION commerce.subscription_capacity(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.subscription_capacity(uuid) TO commerce_runtime;
COMMIT;
