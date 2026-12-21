import assert from 'node:assert/strict';

export const snapshotQueries=Object.fromEntries(['high','low'].map(order=>[order,
 'SELECT * FROM commerce.benchmark_snapshot_price_'+order+'($1,$2,$3,$4,$5,$6,$7)']));
export async function installOrderedPriceSnapshot(admin,{deferVacuum=false}={}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 // Frozen rows from a synthetic fixture only. This is not a deployable cache or a write model.
 await admin.query(`
  CREATE TABLE commerce.benchmark_ordered_prices(
   tenant_id uuid NOT NULL,store_id uuid NOT NULL,offer_id uuid NOT NULL,
   cash_irr bigint NOT NULL,created_at timestamptz NOT NULL,search_title text NOT NULL,category_id uuid,
   PRIMARY KEY(tenant_id,store_id,offer_id)
  );
  INSERT INTO commerce.benchmark_ordered_prices
  SELECT o.tenant_id,o.store_id,o.id,min(k.cash_irr),o.created_at,o.search_title,o.category_id
  FROM commerce.offers o JOIN commerce.stores s ON s.id=o.store_id AND s.tenant_id=o.tenant_id
  JOIN commerce.tenants t ON t.id=o.tenant_id
  JOIN commerce.skus k ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id AND k.active
  WHERE o.state='published' AND s.published AND t.state='active'
  GROUP BY o.id;
  CREATE INDEX benchmark_snapshot_price_high ON commerce.benchmark_ordered_prices(tenant_id,store_id,cash_irr DESC,created_at DESC,offer_id) INCLUDE(search_title);
  CREATE INDEX benchmark_snapshot_price_low ON commerce.benchmark_ordered_prices(tenant_id,store_id,cash_irr,created_at DESC,offer_id) INCLUDE(search_title);
  CREATE INDEX benchmark_snapshot_category ON commerce.benchmark_ordered_prices(tenant_id,store_id,category_id) WHERE category_id IS NOT NULL;
  ALTER TABLE commerce.benchmark_ordered_prices ENABLE ROW LEVEL SECURITY;
  ALTER TABLE commerce.benchmark_ordered_prices FORCE ROW LEVEL SECURITY;
  CREATE POLICY bench_frozen_public_store ON commerce.benchmark_ordered_prices FOR SELECT TO commerce_public_reader
   USING(EXISTS(SELECT 1 FROM commerce.stores s WHERE s.id=store_id AND s.tenant_id=benchmark_ordered_prices.tenant_id));
  GRANT SELECT ON commerce.benchmark_ordered_prices TO commerce_public_reader;
  GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;
 `);
 for(const order of ['high','low']){
  const direction=order==='high'?'DESC':'ASC';
  await admin.query(`
   CREATE FUNCTION commerce.benchmark_snapshot_price_${order}(key text,needle text,ordering text,minimum bigint,maximum bigint,page integer,category text)
   RETURNS TABLE(slug text,title text,description text,cash_irr bigint)
   LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
    WITH target AS MATERIALIZED (
     SELECT s.id,s.tenant_id FROM commerce.stores s WHERE s.slug=key
    ), pick AS MATERIALIZED (
     SELECT p.tenant_id,p.store_id,p.offer_id,p.cash_irr,p.created_at
     FROM target t JOIN commerce.benchmark_ordered_prices p ON p.tenant_id=t.tenant_id AND p.store_id=t.id
     WHERE ordering='${order}' AND category IS NULL AND length(needle)<=160 AND strpos(p.search_title,needle)>0
      AND (minimum IS NULL OR p.cash_irr>=minimum) AND (maximum IS NULL OR p.cash_irr<=maximum)
     ORDER BY p.cash_irr ${direction},p.created_at DESC,p.offer_id
     LIMIT 25 OFFSET greatest(0,least(coalesce(page,1),250)-1)*24
    )
    SELECT o.slug,o.title,o.description,p.cash_irr FROM pick p
    JOIN commerce.offers o ON o.tenant_id=p.tenant_id AND o.store_id=p.store_id AND o.id=p.offer_id
    ORDER BY p.cash_irr ${direction},p.created_at DESC,p.offer_id
   $$;
   ALTER FUNCTION commerce.benchmark_snapshot_price_${order}(text,text,text,bigint,bigint,integer,text) OWNER TO commerce_public_reader;
   REVOKE EXECUTE ON FUNCTION commerce.benchmark_snapshot_price_${order}(text,text,text,bigint,bigint,integer,text) FROM PUBLIC;
   GRANT EXECUTE ON FUNCTION commerce.benchmark_snapshot_price_${order}(text,text,text,bigint,bigint,integer,text) TO commerce_runtime;
  `);
 }
 await admin.query(`
  CREATE FUNCTION commerce.benchmark_snapshot_categories(key text)
  RETURNS TABLE(slug text,label text,parent_slug text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
   WITH RECURSIVE target AS MATERIALIZED (
    SELECT s.id,s.tenant_id FROM commerce.stores s WHERE s.slug=key
   ), visible(id) AS (
    SELECT DISTINCT p.category_id
    FROM target t JOIN commerce.benchmark_ordered_prices p ON p.tenant_id=t.tenant_id AND p.store_id=t.id
    WHERE p.category_id IS NOT NULL
    UNION
    SELECT c.parent_id FROM commerce.categories c JOIN visible v ON c.id=v.id WHERE c.parent_id IS NOT NULL
   )
   SELECT c.slug,c.label,p.slug FROM visible v JOIN commerce.categories c ON c.id=v.id
   LEFT JOIN commerce.categories p ON p.id=c.parent_id ORDER BY c.label,c.slug LIMIT 100
  $$;
  ALTER FUNCTION commerce.benchmark_snapshot_categories(text) OWNER TO commerce_public_reader;
  REVOKE EXECUTE ON FUNCTION commerce.benchmark_snapshot_categories(text) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION commerce.benchmark_snapshot_categories(text) TO commerce_runtime;
  REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
 `);
 if(!deferVacuum)await admin.query('VACUUM (ANALYZE) commerce.benchmark_ordered_prices');
 const {rows:[grant]}=await admin.query("SELECT has_table_privilege('commerce_runtime','commerce.benchmark_ordered_prices','SELECT') AS direct");
 assert.equal(grant.direct,false);
}
