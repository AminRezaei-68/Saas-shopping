BEGIN;
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname='commerce_price_writer') THEN
  CREATE ROLE commerce_price_writer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
 END IF;
END $$;
ALTER TABLE commerce.skus ADD COLUMN price_revision uuid NOT NULL DEFAULT gen_random_uuid();
CREATE TABLE commerce.sku_price_history(
 tenant_id uuid NOT NULL, store_id uuid NOT NULL, sku_id uuid NOT NULL, actor_id uuid NOT NULL,
 previous_cash_irr bigint NOT NULL CHECK(previous_cash_irr>=0),
 cash_irr bigint NOT NULL CHECK(cash_irr>=0 AND cash_irr<>previous_cash_irr),
 revision uuid PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(tenant_id,store_id,sku_id) REFERENCES commerce.skus(tenant_id,store_id,id)
);
CREATE INDEX sku_price_history_scope ON commerce.sku_price_history(tenant_id,store_id,sku_id,created_at);
ALTER TABLE commerce.sku_price_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.sku_price_history FORCE ROW LEVEL SECURITY;
CREATE POLICY price_history_write ON commerce.sku_price_history FOR INSERT TO commerce_price_writer
 WITH CHECK(actor_id=commerce.actor_scope() AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY price_writer_offers ON commerce.offers FOR SELECT TO commerce_price_writer
 USING(state='published' AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY price_writer_skus_read ON commerce.skus FOR SELECT TO commerce_price_writer
 USING(active AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY price_writer_skus_write ON commerce.skus FOR UPDATE TO commerce_price_writer
 USING(active AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']))
 WITH CHECK(active AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
GRANT USAGE,CREATE ON SCHEMA commerce TO commerce_price_writer;
GRANT EXECUTE ON FUNCTION commerce.actor_scope(),commerce.tenant_scope(),commerce.store_scope(),commerce.can_access(uuid,uuid,text[]) TO commerce_price_writer;
GRANT SELECT(actor_id,tenant_id,store_id,role,active) ON commerce.memberships TO commerce_price_writer;
GRANT SELECT(id,tenant_id,store_id,state) ON commerce.offers TO commerce_price_writer;
GRANT SELECT(id,tenant_id,store_id,offer_id,cash_irr,active,price_revision),UPDATE(cash_irr,price_revision)
 ON commerce.skus TO commerce_price_writer;
GRANT INSERT ON commerce.sku_price_history TO commerce_price_writer;
CREATE FUNCTION commerce.change_sku_price(t uuid,s uuid,k uuid,expected uuid,next_cash bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE previous record; next_revision uuid;
BEGIN
 IF expected IS NULL OR next_cash IS NULL OR next_cash<0 OR next_cash>9000000000000000000
  THEN RETURN jsonb_build_object('code','invalid'); END IF;
 IF commerce.can_access(t,s,ARRAY['owner','manager']) IS NOT TRUE
  THEN RETURN jsonb_build_object('code','missing'); END IF;
 SELECT v.cash_irr,v.price_revision INTO previous
 FROM commerce.skus v JOIN commerce.offers o ON o.tenant_id=v.tenant_id AND o.store_id=v.store_id AND o.id=v.offer_id
 WHERE v.tenant_id=t AND v.store_id=s AND v.id=k AND v.active AND o.state='published'
 FOR UPDATE OF v;
 IF NOT FOUND THEN RETURN jsonb_build_object('code','missing'); END IF;
 IF previous.price_revision<>expected THEN RETURN jsonb_build_object('code','price_revision_changed'); END IF;
 IF previous.cash_irr=next_cash
  THEN RETURN jsonb_build_object('code','ok','cashIrr',next_cash::text,'priceRevision',expected,'changed',false); END IF;
 next_revision:=gen_random_uuid();
 UPDATE commerce.skus v SET cash_irr=next_cash,price_revision=next_revision
 WHERE v.tenant_id=t AND v.store_id=s AND v.id=k;
 INSERT INTO commerce.sku_price_history(tenant_id,store_id,sku_id,actor_id,previous_cash_irr,cash_irr,revision)
 VALUES(t,s,k,commerce.actor_scope(),previous.cash_irr,next_cash,next_revision);
 RETURN jsonb_build_object('code','ok','cashIrr',next_cash::text,'priceRevision',next_revision,'changed',true);
END $$;
ALTER FUNCTION commerce.change_sku_price(uuid,uuid,uuid,uuid,bigint) OWNER TO commerce_price_writer;
REVOKE CREATE ON SCHEMA commerce FROM commerce_price_writer;
REVOKE EXECUTE ON FUNCTION commerce.change_sku_price(uuid,uuid,uuid,uuid,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.change_sku_price(uuid,uuid,uuid,uuid,bigint) TO commerce_runtime;
COMMIT;
