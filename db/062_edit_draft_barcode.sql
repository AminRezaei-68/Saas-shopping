BEGIN;
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname='commerce_barcode_editor') THEN
  CREATE ROLE commerce_barcode_editor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
 END IF;
END $$;
GRANT USAGE,CREATE ON SCHEMA commerce TO commerce_barcode_editor;
GRANT EXECUTE ON FUNCTION commerce.actor_scope(),commerce.tenant_scope(),commerce.store_scope(),commerce.can_access(uuid,uuid,text[])
 TO commerce_barcode_editor;
GRANT SELECT(actor_id,tenant_id,store_id,role,active) ON commerce.memberships TO commerce_barcode_editor;
GRANT SELECT(id,tenant_id,store_id,state) ON commerce.offers TO commerce_barcode_editor;
GRANT SELECT(id,tenant_id,store_id,offer_id,barcode),UPDATE(barcode) ON commerce.skus TO commerce_barcode_editor;
CREATE POLICY barcode_editor_draft_read ON commerce.offers FOR SELECT TO commerce_barcode_editor
 USING(state='draft' AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','content']));
CREATE POLICY barcode_editor_sku_read ON commerce.skus FOR SELECT TO commerce_barcode_editor
 USING(EXISTS(SELECT 1 FROM commerce.offers o WHERE o.id=skus.offer_id AND o.tenant_id=skus.tenant_id AND o.store_id=skus.store_id));
CREATE POLICY barcode_editor_sku_update ON commerce.skus FOR UPDATE TO commerce_barcode_editor
 USING(EXISTS(SELECT 1 FROM commerce.offers o WHERE o.id=skus.offer_id AND o.tenant_id=skus.tenant_id AND o.store_id=skus.store_id))
 WITH CHECK(EXISTS(SELECT 1 FROM commerce.offers o WHERE o.id=skus.offer_id AND o.tenant_id=skus.tenant_id AND o.store_id=skus.store_id));

CREATE FUNCTION commerce.change_draft_barcode(t uuid,s uuid,k uuid,expected text,desired text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE current_barcode text;
BEGIN
 IF (desired IS NOT NULL AND desired !~ '^[0-9]{3,24}$') OR (expected IS NOT NULL AND expected !~ '^[0-9]{3,24}$') THEN
  RETURN jsonb_build_object('code','barcode_invalid');
 END IF;
 IF commerce.can_access(t,s,ARRAY['owner','manager','content']) IS NOT TRUE THEN
  RETURN jsonb_build_object('code','missing');
 END IF;
 SELECT x.barcode INTO current_barcode FROM commerce.skus x
 WHERE x.tenant_id=t AND x.store_id=s AND x.id=k FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('code','missing'); END IF;
 IF current_barcode IS DISTINCT FROM expected THEN RETURN jsonb_build_object('code','barcode_changed'); END IF;
 IF current_barcode IS NOT DISTINCT FROM desired THEN RETURN jsonb_build_object('code','ok','barcode',desired,'changed',false); END IF;
 UPDATE commerce.skus x SET barcode=desired WHERE x.tenant_id=t AND x.store_id=s AND x.id=k;
 IF NOT FOUND THEN RETURN jsonb_build_object('code','missing'); END IF;
 RETURN jsonb_build_object('code','ok','barcode',desired,'changed',true);
END $$;
ALTER FUNCTION commerce.change_draft_barcode(uuid,uuid,uuid,text,text) OWNER TO commerce_barcode_editor;
REVOKE CREATE ON SCHEMA commerce FROM commerce_barcode_editor;
REVOKE EXECUTE ON FUNCTION commerce.change_draft_barcode(uuid,uuid,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.change_draft_barcode(uuid,uuid,uuid,text,text) TO commerce_runtime;
COMMIT;
