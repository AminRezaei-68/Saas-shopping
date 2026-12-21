-- Disposable prototype only. No application path uses this writer or projection.
BEGIN;
CREATE ROLE commerce_benchmark_snapshot_writer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE,CREATE ON SCHEMA commerce TO commerce_benchmark_snapshot_writer;
GRANT SELECT(id,tenant_id,store_id,state,created_at,search_title,category_id) ON commerce.offers TO commerce_benchmark_snapshot_writer;
GRANT SELECT(tenant_id,store_id,offer_id,active,cash_irr) ON commerce.skus TO commerce_benchmark_snapshot_writer;
GRANT SELECT,INSERT,DELETE,UPDATE(cash_irr,created_at,search_title,category_id) ON commerce.benchmark_ordered_prices TO commerce_benchmark_snapshot_writer;
CREATE POLICY bench_snapshot_offer_source ON commerce.offers FOR SELECT TO commerce_benchmark_snapshot_writer USING(state='published');
CREATE POLICY bench_snapshot_sku_source ON commerce.skus FOR SELECT TO commerce_benchmark_snapshot_writer USING(active);
CREATE POLICY bench_snapshot_writer ON commerce.benchmark_ordered_prices TO commerce_benchmark_snapshot_writer USING(true) WITH CHECK(true);

-- The store's current visibility is still enforced at read time by the public-store policy.
INSERT INTO commerce.benchmark_ordered_prices(tenant_id,store_id,offer_id,cash_irr,created_at,search_title,category_id)
 SELECT o.tenant_id,o.store_id,o.id,min(k.cash_irr),o.created_at,o.search_title,o.category_id
 FROM commerce.offers o JOIN commerce.skus k ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id AND k.active
 WHERE o.state='published' GROUP BY o.id
 ON CONFLICT DO NOTHING;

CREATE FUNCTION commerce.benchmark_snapshot_refresh(t uuid,s uuid,i uuid)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('bench-snapshot-refresh:'||i::text,0));
 INSERT INTO commerce.benchmark_ordered_prices(tenant_id,store_id,offer_id,cash_irr,created_at,search_title,category_id)
 SELECT o.tenant_id,o.store_id,o.id,min(k.cash_irr),o.created_at,o.search_title,o.category_id
 FROM commerce.offers o JOIN commerce.skus k ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id AND k.active
 WHERE o.tenant_id=t AND o.store_id=s AND o.id=i AND o.state='published' GROUP BY o.id
 ON CONFLICT(tenant_id,store_id,offer_id) DO UPDATE
 SET cash_irr=excluded.cash_irr,created_at=excluded.created_at,search_title=excluded.search_title,category_id=excluded.category_id;
 IF NOT FOUND THEN
  DELETE FROM commerce.benchmark_ordered_prices p WHERE p.tenant_id=t AND p.store_id=s AND p.offer_id=i;
 END IF;
END $$;
ALTER FUNCTION commerce.benchmark_snapshot_refresh(uuid,uuid,uuid) OWNER TO commerce_benchmark_snapshot_writer;
REVOKE EXECUTE ON FUNCTION commerce.benchmark_snapshot_refresh(uuid,uuid,uuid) FROM PUBLIC;

CREATE FUNCTION commerce.benchmark_snapshot_after_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_TABLE_NAME='skus' THEN
  IF TG_OP='DELETE' THEN
   PERFORM commerce.benchmark_snapshot_refresh(OLD.tenant_id,OLD.store_id,OLD.offer_id);
  ELSE
   IF TG_OP='UPDATE' AND (OLD.tenant_id,OLD.store_id,OLD.offer_id) IS DISTINCT FROM (NEW.tenant_id,NEW.store_id,NEW.offer_id) THEN
    RAISE EXCEPTION 'SKU moves are not covered by this benchmark';
   END IF;
   PERFORM commerce.benchmark_snapshot_refresh(NEW.tenant_id,NEW.store_id,NEW.offer_id);
  END IF;
 ELSE
  IF TG_OP='DELETE' THEN
   PERFORM commerce.benchmark_snapshot_refresh(OLD.tenant_id,OLD.store_id,OLD.id);
  ELSE
   PERFORM commerce.benchmark_snapshot_refresh(NEW.tenant_id,NEW.store_id,NEW.id);
  END IF;
 END IF;
 RETURN NULL;
END $$;
ALTER FUNCTION commerce.benchmark_snapshot_after_change() OWNER TO commerce_benchmark_snapshot_writer;
REVOKE EXECUTE ON FUNCTION commerce.benchmark_snapshot_after_change() FROM PUBLIC;

CREATE TRIGGER bench_snapshot_sku_change AFTER INSERT OR UPDATE OF active,cash_irr,tenant_id,store_id,offer_id OR DELETE
 ON commerce.skus FOR EACH ROW EXECUTE FUNCTION commerce.benchmark_snapshot_after_change();
CREATE TRIGGER bench_snapshot_offer_change AFTER INSERT OR UPDATE OF state,created_at,search_title,category_id OR DELETE
 ON commerce.offers FOR EACH ROW EXECUTE FUNCTION commerce.benchmark_snapshot_after_change();
REVOKE CREATE ON SCHEMA commerce FROM commerce_benchmark_snapshot_writer;
COMMIT;
