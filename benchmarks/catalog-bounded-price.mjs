import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

export async function compareBoundedPrice({admin,runtime,search,url,concurrency,rounds}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 const raw=await readFile(new URL('../db/048_public_catalog_category_index.sql',import.meta.url),'utf8');
 const original=raw.slice(raw.indexOf('CREATE OR REPLACE FUNCTION'),raw.indexOf('COMMIT;'));
 const from=`SELECT o.id,o.slug,o.title,o.description,o.created_at,min(k.cash_irr) AS price
  FROM candidates o JOIN commerce.skus k ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
  GROUP BY o.id,o.slug,o.title,o.description,o.created_at`;
 // Applying the upper bound before picking the least active price preserves MIN.
 // Applying the lower bound here would incorrectly hide a cheaper active SKU.
 const to=`SELECT o.id,o.slug,o.title,o.description,o.created_at,k.cash_irr AS price
  FROM candidates o
  JOIN LATERAL (
   SELECT v.cash_irr FROM commerce.skus v
   WHERE v.tenant_id=o.tenant_id AND v.store_id=o.store_id AND v.offer_id=o.id AND v.active
    AND (maximum IS NULL OR v.cash_irr<=maximum)
   ORDER BY v.cash_irr LIMIT 1
  ) k ON true`;
 assert.equal(original.split(from).length,2);
 const candidate=original.replace(from,to);
 const start="CREATE INDEX benchmark_bounded_active_price ON commerce.skus(tenant_id,store_id,offer_id,cash_irr) WHERE active;";
 const stop="DROP INDEX IF EXISTS commerce.benchmark_bounded_active_price;";
 await admin.query(`UPDATE commerce.skus SET cash_irr=CASE
  WHEN code='own-4' THEN 800000 WHEN code='own-8' THEN 3100000 WHEN code='own-8-blue' THEN 3200000
  WHEN code='own-12' THEN 1000000 WHEN code='own-16' THEN 3000000 WHEN code='own-16-blue' THEN 3100000
  ELSE cash_irr END WHERE code IN ('own-4','own-8','own-8-blue','own-12','own-16','own-16-blue')`);
 await admin.query("UPDATE commerce.skus SET active=false WHERE code IN ('own-24','own-24-blue')");
 const cases=[
  ['benchmark-shop','کتری آزمون 4','low',1000000,3000000,1,'home'],
  ['benchmark-shop','کتری آزمون 8','low',1000000,3000000,1,'home'],
  ['benchmark-shop','کتری آزمون 12','low',1000000,1000000,1,'home'],
  ['benchmark-shop','کتری آزمون 16','low',3000000,3000000,1,'home'],
  ['benchmark-shop','کتری آزمون 24','recent',null,null,1,'home'],
  ['benchmark-shop','کتری','low',1000000,3000000,1,'home'],
  ['benchmark-shop','کتری','high',null,3000000,2,null],
  ['benchmark-shop','کتری','recent',1000000,null,1,'home'],
  ['benchmark-shop','','high',null,null,1,null],
  ['benchmark-shop','کتری','recent',3000000,1000000,1,null],
  ['benchmark-other','کتری','low',1000000,3000000,1,'home'],
  ['missing-shop','کتری','low',1000000,3000000,1,'home']
 ];
 const rows=()=>Promise.all(cases.map(args=>runtime.query('SELECT * FROM commerce.public_catalog_page($1,$2,$3,$4,$5,$6,$7)',args).then(r=>r.rows)));
 const expected=await rows();
 assert.ok(expected[0].every(r=>r.slug!=='own-4'));
 assert.ok(expected[1].every(r=>r.slug!=='own-8'));
 assert.deepEqual(expected[2].map(r=>[r.slug,r.cash_irr]),[['own-12','1000000']]);
 assert.deepEqual(expected[3].map(r=>[r.slug,r.cash_irr]),[['own-16','3000000']]);
 assert.ok(expected[4].every(r=>r.slug!=='own-24'));
 assert.deepEqual(expected[9],[]);
 assert.deepEqual(expected[11],[]);
 const access=async()=> (await admin.query(`SELECT proowner,prosecdef,proacl::text,proconfig FROM pg_catalog.pg_proc
  WHERE oid='commerce.public_catalog_page(text,text,text,bigint,bigint,integer,text)'::regprocedure`)).rows[0];
 const auth=await access(),results=[];
 const exact=new URL(url);
 exact.searchParams.set('min','200000');exact.searchParams.set('max','200000');
 for(const [name,sql] of [['baseline',stop+original],['bounded',start+candidate],['bounded',candidate],['baseline',stop+original]]){
  await admin.query(sql);
  assert.deepEqual(await access(),auth);
  assert.deepEqual(await rows(),expected);
  for(const [shape,target] of [['range',url],['exact',exact]]){
   assert.ok(Number.isFinite(await search(target)));
   const timing=[];
   for(let i=0;i<rounds;i++)timing.push(...await Promise.all(Array.from({length:concurrency},()=>search(target))));
   const good=timing.filter(Number.isFinite).sort((a,b)=>a-b);
   results.push({name,shape,requests:timing.length,successes:good.length,temporaryRejections:timing.length-good.length,
    p95Ms:good.length?Number(good[Math.ceil(.95*good.length)-1].toFixed(1)):null});
  }
 }
 return {boundedPriceComparison:results,matchingSqlCases:cases.length,concurrency};
}
