import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { installOrderedPriceSnapshot,snapshotQueries } from './catalog-ordered-price-snapshot.mjs';

export async function measureSnapshotWrites({admin,runtime,tenant}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 const {rows:targets}=await admin.query(`SELECT k.id,k.store_id,k.cash_irr::text AS price
  FROM commerce.skus k JOIN commerce.offers o ON o.id=k.offer_id AND o.tenant_id=k.tenant_id AND o.store_id=k.store_id
  WHERE k.tenant_id=$1 AND k.active AND o.state='published' AND k.code=o.slug
  ORDER BY k.id LIMIT 40`,[tenant]);
 assert.equal(targets.length,40);
 const workers=5, rounds=3;
 for(const phase of ['existing','synchronized-ordered-snapshot']){
  if(phase!=='existing'){
   await installOrderedPriceSnapshot(admin);
   await admin.query(await readFile(new URL('./catalog-ordered-price-sync.sql',import.meta.url),'utf8'));
   await admin.query(`ALTER POLICY bench_frozen_public_store ON commerce.benchmark_ordered_prices
    USING((tenant_id,store_id) IN (SELECT s.tenant_id,s.id FROM commerce.stores s))`);
  }
  const times=[];
  for(let i=0;i<rounds;i++){
   for(let offset=0;offset<targets.length;offset+=workers){
    const wave=targets.slice(offset,offset+workers);
    await Promise.all(wave.map(async x=>{
     const next=String(BigInt(x.price)+(phase==='existing'?1000n:2000n)+BigInt(i)*100n);
     const start=performance.now();
     const result=await admin.query('UPDATE commerce.skus SET cash_irr=$1 WHERE id=$2 AND tenant_id=$3 AND store_id=$4 RETURNING cash_irr::text AS price',[next,x.id,tenant,x.store_id]);
     times.push(performance.now()-start);
     assert.deepEqual(result.rows,[{price:next}]);
    }));
   }
  }
  if(phase!=='existing'){
   const {rows:[proof]}=await admin.query(`WITH expected AS (
    SELECT o.tenant_id,o.store_id,o.id AS offer_id,min(k.cash_irr) AS price
    FROM commerce.offers o JOIN commerce.skus k ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id AND k.active
    WHERE o.tenant_id=$1 AND o.state='published' GROUP BY o.id
   )
   SELECT count(*)::int AS differences FROM expected e
    FULL JOIN (SELECT * FROM commerce.benchmark_ordered_prices WHERE tenant_id=$1) actual USING(tenant_id,store_id,offer_id)
   WHERE e.price IS DISTINCT FROM actual.cash_irr`,[tenant]);
   assert.equal(proof.differences,0);
   for(const [order,page] of [['high',1],['low',150]]){
    const args=['benchmark-shop','',order,'800000','3500000',page,null];
    const baseline=(await runtime.query('SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)',args)).rows;
    assert.equal(baseline.length,25);
    assert.deepEqual((await runtime.query(snapshotQueries[order],args)).rows,baseline);
   }
  }
  const sorted=times.toSorted((a,b)=>a-b);
  const p=n=>Number(sorted[Math.ceil(n*sorted.length)-1].toFixed(2));
  console.log(JSON.stringify({phase,priceWrites:times.length,workers,p50Ms:p(.5),p95Ms:p(.95),maxMs:p(1),
   comparedExactPublicRows:phase!=='existing',publicAccessChanged:false,fixtureOnly:true}));
 }
}
