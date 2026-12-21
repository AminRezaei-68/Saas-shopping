-- Disposable benchmark teardown. Fails if an unexpected dependency exists.
DROP TRIGGER bench_snapshot_sku_change ON commerce.skus;
DROP TRIGGER bench_snapshot_offer_change ON commerce.offers;
DROP FUNCTION commerce.benchmark_snapshot_after_change();
DROP FUNCTION commerce.benchmark_snapshot_refresh(uuid,uuid,uuid);
DROP FUNCTION commerce.benchmark_snapshot_price_low(text,text,text,bigint,bigint,integer,text);
DROP FUNCTION commerce.benchmark_snapshot_price_high(text,text,text,bigint,bigint,integer,text);
DROP FUNCTION commerce.benchmark_snapshot_categories(text);
DROP POLICY bench_snapshot_offer_source ON commerce.offers;
DROP POLICY bench_snapshot_sku_source ON commerce.skus;
DROP TABLE commerce.benchmark_ordered_prices;
REVOKE SELECT(id,tenant_id,store_id,state,created_at,search_title,category_id) ON commerce.offers FROM commerce_benchmark_snapshot_writer;
REVOKE SELECT(tenant_id,store_id,offer_id,active,cash_irr) ON commerce.skus FROM commerce_benchmark_snapshot_writer;
REVOKE USAGE ON SCHEMA commerce FROM commerce_benchmark_snapshot_writer;
DROP ROLE commerce_benchmark_snapshot_writer;
