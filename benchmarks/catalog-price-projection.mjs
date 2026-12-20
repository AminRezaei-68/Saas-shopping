import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

export async function comparePriceProjection({admin,runtime,search,url,concurrency,rounds}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 await admin.query(await readFile(new URL('./catalog-price-projection.sql',import.meta.url),'utf8'));
 const raw=await readFile(new URL('../db/048_public_catalog_category_index.sql',import.meta.url),'utf8');
 const original=raw.slice(raw.indexOf('CREATE OR REPLACE FUNCTION'),raw.indexOf('COMMIT;'));
 const body=`SELECT o.id,o.slug,o.title,o.description,o.created_at,min(k.cash_irr) AS price
  FROM candidates o JOIN commerce.skus k ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
  GROUP BY o.id,o.slug,o.title,o.description,o.created_at`;
 const replacement=`SELECT o.id,o.slug,o.title,o.description,o.created_at,k.cash_irr AS price
  FROM candidates o JOIN commerce.benchmark_public_price k
   ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
  WHERE k.cash_irr IS NOT NULL`;
 assert.equal(original.split(body).length,2);
 const candidate=original.replace(body,replacement);
 const read='SELECT * FROM commerce.public_catalog_page($1,$2,$3,$4,$5,$6,$7)';
 const cases=[['benchmark-shop','کتری','low',1000000,3000000,1,'home'],['benchmark-shop','کتری','high',null,null,2,null],
  ['benchmark-shop','','recent',null,null,1,null],['benchmark-shop','نمی‌شود','recent',null,null,1,null],
  ['benchmark-other','کتری','low',null,null,1,'home'],['unknown','','recent',null,null,1,null]];
 const rows=()=>Promise.all(cases.map(args=>runtime.query(read,args).then(x=>x.rows)));
 const expected=await rows();
 await admin.query(candidate);
 assert.deepEqual(await rows(),expected);
 const compareCurrent=async(client,want)=>{
  const {rows:[row]}=await client.query(`SELECT
   (SELECT min(k.cash_irr)::text FROM commerce.skus k WHERE k.offer_id=o.id AND k.active) AS live,
   (SELECT p.cash_irr::text FROM commerce.benchmark_public_price p WHERE p.offer_id=o.id) AS projected
   FROM commerce.offers o JOIN commerce.stores s ON s.id=o.store_id WHERE s.slug='benchmark-shop' AND o.slug='own-4'`);
  assert.deepEqual(row,{live:want,projected:want});
 };
 await compareCurrent(admin,'2000000');
 const first=await admin.connect(),second=await admin.connect();
 try{
  await first.query('BEGIN');
  const scope="store_id=(SELECT id FROM commerce.stores WHERE slug='benchmark-shop')";
  await first.query("UPDATE commerce.skus SET cash_irr=2600000 WHERE code='own-4' AND "+scope);
  await compareCurrent(first,'2400000');
  await compareCurrent(admin,'2000000');
  let done=false;
  await second.query('BEGIN');
  const update=second.query("UPDATE commerce.skus SET cash_irr=2700000 WHERE code='own-4-blue' AND "+scope)
   .then(()=>{done=true;});
  await sleep(30);
  assert.equal(done,false);
  await first.query('COMMIT');
  await update;
  await compareCurrent(second,'2600000');
  await second.query('COMMIT');
  await compareCurrent(admin,'2600000');
  await first.query('BEGIN');
  await first.query("UPDATE commerce.skus SET active=false WHERE code IN ('own-4','own-4-blue') AND "+scope);
  await compareCurrent(first,null);
  await compareCurrent(admin,'2600000');
  await first.query('ROLLBACK');
  await compareCurrent(admin,'2600000');
  await admin.query("UPDATE commerce.skus SET cash_irr=CASE code WHEN 'own-4' THEN 2000000 ELSE 2400000 END WHERE code IN ('own-4','own-4-blue') AND "+scope);
  await compareCurrent(admin,'2000000');
 }finally{
  await first.query('ROLLBACK');await second.query('ROLLBACK');first.release();second.release();
 }
 assert.deepEqual(await rows(),expected);
 assert.equal((await admin.query("SELECT has_table_privilege('commerce_runtime','commerce.benchmark_public_price','SELECT') AS read, has_table_privilege('commerce_runtime','commerce.benchmark_public_price','UPDATE') AS write")).rows[0].read,false);
 assert.equal((await admin.query("SELECT has_table_privilege('commerce_runtime','commerce.benchmark_public_price','UPDATE') AS write")).rows[0].write,false);
 const results=[];
 for(const [name,sql] of [['baseline',original],['projected',candidate],['projected',candidate],['baseline',original]]){
  await admin.query(sql);
  assert.deepEqual(await rows(),expected);
  await search(url);
  const t=[];
  for(let i=0;i<rounds;i++)t.push(...await Promise.all(Array.from({length:concurrency},()=>search(url))));
  const good=t.filter(Number.isFinite).sort((a,b)=>a-b);
  results.push({name,requests:t.length,successes:good.length,temporaryRejections:t.length-good.length,
   p95Ms:good.length?Number(good[Math.ceil(.95*good.length)-1].toFixed(1)):null});
 }
 return {priceProjection:results,matchingSqlCases:cases.length,concurrentChanges:true,rollback:true};
}
