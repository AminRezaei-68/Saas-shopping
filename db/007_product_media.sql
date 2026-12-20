BEGIN;
CREATE TABLE commerce.product_blobs (
 digest text PRIMARY KEY CHECK(digest ~ '^[0-9a-f]{64}$'),
 bytes integer NOT NULL CHECK(bytes BETWEEN 1 AND 4194304),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE commerce.product_media (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, store_id uuid NOT NULL, offer_id uuid NOT NULL,
 blob_digest text NOT NULL REFERENCES commerce.product_blobs(digest),
 caption text NOT NULL DEFAULT '' CHECK(char_length(caption)<=160),
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,store_id,offer_id) REFERENCES commerce.offers(tenant_id,store_id,id)
);
CREATE INDEX product_media_offers ON commerce.product_media(tenant_id,store_id,offer_id,created_at,id);
ALTER TABLE commerce.product_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.product_media FORCE ROW LEVEL SECURITY;
CREATE POLICY media_staff_read ON commerce.product_media FOR SELECT TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id));
CREATE POLICY media_staff_insert ON commerce.product_media FOR INSERT TO commerce_runtime
 WITH CHECK(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','content']));
CREATE POLICY media_staff_remove ON commerce.product_media FOR DELETE TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','content']));
GRANT INSERT ON commerce.product_blobs TO commerce_runtime;
GRANT INSERT,DELETE ON commerce.product_media TO commerce_runtime;
GRANT SELECT(id,tenant_id,store_id,offer_id,caption,created_at) ON commerce.product_media TO commerce_runtime;
GRANT USAGE,CREATE ON SCHEMA commerce TO commerce_public_reader;
CREATE POLICY media_public ON commerce.product_media FOR SELECT TO commerce_public_reader USING(
 EXISTS(SELECT 1 FROM commerce.offers o WHERE o.id=offer_id AND o.tenant_id=product_media.tenant_id AND o.store_id=product_media.store_id));
GRANT SELECT ON commerce.product_media TO commerce_public_reader;
CREATE FUNCTION commerce.public_image(key text,product text,asset uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT m.blob_digest FROM commerce.product_media m JOIN commerce.offers o
  ON o.id=m.offer_id AND o.tenant_id=m.tenant_id AND o.store_id=m.store_id
 JOIN commerce.stores s ON s.id=o.store_id AND s.tenant_id=o.tenant_id
 WHERE s.slug=key AND o.slug=product AND m.id=asset
$$;
CREATE FUNCTION commerce.public_images(key text,product text)
RETURNS TABLE(id uuid,caption text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT m.id,m.caption FROM commerce.product_media m JOIN commerce.offers o
  ON o.id=m.offer_id AND o.tenant_id=m.tenant_id AND o.store_id=m.store_id
 JOIN commerce.stores s ON s.id=o.store_id AND s.tenant_id=o.tenant_id
 WHERE s.slug=key AND o.slug=product ORDER BY m.created_at,m.id LIMIT 20
$$;
ALTER FUNCTION commerce.public_image(text,text,uuid) OWNER TO commerce_public_reader;
ALTER FUNCTION commerce.public_images(text,text) OWNER TO commerce_public_reader;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.public_image(text,text,uuid),commerce.public_images(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.public_image(text,text,uuid),commerce.public_images(text,text) TO commerce_runtime;
COMMIT;
