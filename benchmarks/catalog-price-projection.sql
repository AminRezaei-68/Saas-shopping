-- Benchmark only: the disposable harness creates this schema after the fixture.
BEGIN;
CREATE ROLE commerce_benchmark_price_projector NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE,CREATE ON SCHEMA commerce TO commerce_benchmark_price_projector;
CREATE TABLE commerce.benchmark_public_price (
 tenant_id uuid NOT NULL, store_id uuid NOT NULL, offer_id uuid NOT NULL,
 cash_irr bigint CHECK(cash_irr>=0),
 PRIMARY KEY(tenant_id,store_id,offer_id),
 FOREIGN KEY(tenant_id,store_id,offer_id) REFERENCES commerce.offers(tenant_id,store_id,id)
);
ALTER TABLE commerce.benchmark_public_price ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.benchmark_public_price FORCE ROW LEVEL SECURITY;
CREATE POLICY benchmark_price_public_read ON commerce.benchmark_public_price FOR SELECT TO commerce_public_reader
 USING(EXISTS(SELECT 1 FROM commerce.offers o
  WHERE o.tenant_id=benchmark_public_price.tenant_id AND o.store_id=benchmark_public_price.store_id AND o.id=benchmark_public_price.offer_id));
CREATE POLICY benchmark_projector_write ON commerce.benchmark_public_price TO commerce_benchmark_price_projector USING(true) WITH CHECK(true);
CREATE POLICY benchmark_read_active_skus ON commerce.skus FOR SELECT TO commerce_benchmark_price_projector USING(active);
GRANT SELECT(tenant_id,store_id,offer_id,cash_irr,active) ON commerce.skus TO commerce_benchmark_price_projector;
GRANT SELECT,INSERT,UPDATE(cash_irr) ON commerce.benchmark_public_price TO commerce_benchmark_price_projector;
GRANT SELECT ON commerce.benchmark_public_price TO commerce_public_reader;
INSERT INTO commerce.benchmark_public_price(tenant_id,store_id,offer_id,cash_irr)
 SELECT tenant_id,store_id,offer_id,min(cash_irr) FILTER(WHERE active) FROM commerce.skus GROUP BY tenant_id,store_id,offer_id;
CREATE FUNCTION commerce.benchmark_refresh_price(t uuid,s uuid,o uuid)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE price bigint;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('benchmark-public-price:'||o::text,0));
 SELECT min(k.cash_irr) INTO price FROM commerce.skus k
 WHERE k.tenant_id=t AND k.store_id=s AND k.offer_id=o AND k.active;
 INSERT INTO commerce.benchmark_public_price(tenant_id,store_id,offer_id,cash_irr)
 VALUES(t,s,o,price) ON CONFLICT(tenant_id,store_id,offer_id) DO UPDATE SET cash_irr=EXCLUDED.cash_irr;
END
$$;
ALTER FUNCTION commerce.benchmark_refresh_price(uuid,uuid,uuid) OWNER TO commerce_benchmark_price_projector;
REVOKE EXECUTE ON FUNCTION commerce.benchmark_refresh_price(uuid,uuid,uuid) FROM PUBLIC;
CREATE FUNCTION commerce.benchmark_project_sku()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='DELETE' THEN
  PERFORM commerce.benchmark_refresh_price(OLD.tenant_id,OLD.store_id,OLD.offer_id);
 ELSE
  IF TG_OP='UPDATE' AND (OLD.tenant_id,OLD.store_id,OLD.offer_id) IS DISTINCT FROM (NEW.tenant_id,NEW.store_id,NEW.offer_id) THEN
   RAISE EXCEPTION 'SKU movement is outside this benchmark';
  END IF;
  PERFORM commerce.benchmark_refresh_price(NEW.tenant_id,NEW.store_id,NEW.offer_id);
 END IF;
 RETURN NULL;
END
$$;
ALTER FUNCTION commerce.benchmark_project_sku() OWNER TO commerce_benchmark_price_projector;
REVOKE EXECUTE ON FUNCTION commerce.benchmark_project_sku() FROM PUBLIC;
CREATE TRIGGER benchmark_project_sku AFTER INSERT OR UPDATE OF active,cash_irr,tenant_id,store_id,offer_id OR DELETE ON commerce.skus
 FOR EACH ROW EXECUTE FUNCTION commerce.benchmark_project_sku();
REVOKE CREATE ON SCHEMA commerce FROM commerce_benchmark_price_projector;
ANALYZE commerce.benchmark_public_price;
COMMIT;
