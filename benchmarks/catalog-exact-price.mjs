import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { once } from 'node:events';
import { application } from '../src/server.mjs';
import { catalogAdmission } from '../src/catalog-admission.mjs';

export async function compareExactPrice({admin,runtime,url,concurrency,rounds}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 const raw=await readFile(new URL('../db/048_public_catalog_category_index.sql',import.meta.url),'utf8');
 const original=raw.slice(raw.indexOf('CREATE OR REPLACE FUNCTION'),raw.indexOf('COMMIT;'));
 const from=`FROM candidates o JOIN commerce.skus k ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
  GROUP BY o.id,o.slug,o.title,o.description,o.created_at`;
 const to=`FROM candidates o JOIN commerce.skus k ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
  WHERE minimum IS NULL OR maximum IS NULL OR minimum<>maximum
  GROUP BY o.id,o.slug,o.title,o.description,o.created_at
  UNION ALL
  SELECT o.id,o.slug,o.title,o.description,o.created_at,minimum AS price
  FROM candidates o
  JOIN (
   SELECT DISTINCT k.tenant_id,k.store_id,k.offer_id
   FROM target_store s JOIN commerce.skus k ON k.tenant_id=s.tenant_id AND k.store_id=s.id
   WHERE minimum=maximum AND k.active AND k.cash_irr=minimum
  ) eligible ON eligible.tenant_id=o.tenant_id AND eligible.store_id=o.store_id AND eligible.offer_id=o.id
  WHERE NOT EXISTS (
   SELECT 1 FROM commerce.skus cheaper
   WHERE cheaper.tenant_id=o.tenant_id AND cheaper.store_id=o.store_id AND cheaper.offer_id=o.id
    AND cheaper.active AND cheaper.cash_irr<minimum
  )`;
 assert.equal(original.split(from).length,2);
 const installed=process.env.COMMERCE_LOAD_EXACT_INSTALLED==='1';
 const isolated=installed||process.env.COMMERCE_LOAD_EXACT_ISOLATED==='1';
 // Keep the accepted generic query out of the isolated exact branch entirely.
 // The isolated SQL is benchmark-only and is used only for cases whose bounds are equal and non-null.
 const exactBody=to.slice(to.indexOf('  UNION ALL\n')+'  UNION ALL\n'.length);
 const oldBody='SELECT o.id,o.slug,o.title,o.description,o.created_at,min(k.cash_irr) AS price\n  '+from;
 const candidate=isolated?original.replace(oldBody,exactBody.trimStart()):original.replace(from,to);
 assert.notEqual(candidate,original);
 if(!installed)await admin.query('DROP INDEX IF EXISTS commerce.skus_visible_exact_price');
 const create='CREATE INDEX benchmark_exact_active_price ON commerce.skus(tenant_id,store_id,cash_irr,offer_id) WHERE active;';
 const drop='DROP INDEX IF EXISTS commerce.benchmark_exact_active_price;';
 await admin.query(`UPDATE commerce.skus k SET cash_irr=700000+(split_part(o.slug,'-',CASE WHEN o.slug LIKE 'own-%' THEN 2 ELSE 3 END)::int%13)*100000
   + CASE WHEN k.code LIKE '%-blue' THEN CASE WHEN right(o.slug,1)='2' THEN -200000 ELSE 100000 END ELSE 0 END
  FROM commerce.offers o WHERE o.id=k.offer_id AND o.tenant_id=k.tenant_id AND o.store_id=k.store_id AND k.active`);
 await admin.query('ANALYZE commerce.skus');
 const cases=[
  ['benchmark-shop','کتری','low',1300000,1300000,1,'home'],['benchmark-shop','کتری','high',1300000,1300000,2,'home'],
  ['benchmark-shop','کتری','recent',1300000,1300000,1,null],['benchmark-shop','کتری','low',1000000,1600000,1,'home'],
  ['benchmark-shop','کتری','high',null,1300000,1,null],['benchmark-shop','کتری','low',1300000,null,1,null],
  ['benchmark-shop','','recent',null,null,1,null],['benchmark-shop','کتری','low',500000,500000,1,'home'],
  ['benchmark-other','کتری','low',1300000,1300000,1,'home'],['unknown','','recent',1300000,1300000,1,null]
 ];
 const list='SELECT * FROM commerce.public_catalog_page($1,$2,$3,$4,$5,$6,$7)';
 const eligible=cases.map((args,index)=>({args,index})).filter(({args})=>!isolated||args[3]!==null&&args[3]===args[4]);
 const getRows=(selection=cases)=>Promise.all(selection.map(x=>runtime.query(list,x).then(r=>r.rows)));
 const expected=await getRows();
 assert.equal(expected[0].length,25);
 assert.equal(expected[1].length,25);
 assert.deepEqual(expected.at(-1),[]);
 const exactSql='SELECT * FROM commerce.public_catalog_exact_price($1,$2,$3,$4,$5)';
 const asBefore="SELECT * FROM commerce.public_catalog_page($1,$2,'low',$3,$3,$4,$5)";
 let route='baseline';
 const trial=application({query:(sql,args)=>runtime.query(sql===exactSql&&(!installed||route==='baseline')?asBefore:sql,args)},
  {listingAdmission:catalogAdmission({activeLimit:8,waitingLimit:25,waitMs:1000})});
 try{
 trial.listen(0,'127.0.0.1');await once(trial,'listening');
 const target=new URL(url);
 target.port=String(trial.address().port);
 target.searchParams.set('min','130000');target.searchParams.set('max','130000');
 const sample=async()=>{
  const r=await fetch(target,{redirect:'error',signal:AbortSignal.timeout(6000)});
  assert.equal(r.status,200);
  return r.text();
 };
 const expectedHtml=await sample();
 assert.equal([...expectedHtml.matchAll(/href="\/shop\/benchmark-shop\/products\/own-\d+"/g)].length,24);
 assert.match(expectedHtml,/۱۳۰٬۰۰۰ تومان/);
 assert.doesNotMatch(expectedHtml,/کتری مخفی|\/products\/other-only-/);
 const getAttrs=async()=> (await admin.query(`SELECT proowner,prosecdef,proacl::text,proconfig FROM pg_catalog.pg_proc
  WHERE oid='commerce.public_catalog_page(text,text,text,bigint,bigint,integer,text)'::regprocedure`)).rows[0];
 const privileges=await getAttrs(),results=[];
 for(const [name,sql] of [['baseline',drop+original],['exact',create+candidate],['exact',candidate],['baseline',drop+original]]){
  route=name;
  if(!installed)await admin.query(sql);
  assert.deepEqual(await getAttrs(),privileges);
  const selection=isolated&&name==='exact'?eligible:cases.map((args,index)=>({args,index}));
  const observed=installed&&name==='exact'
   ?await Promise.all(selection.map(({args:x})=>runtime.query(exactSql,[x[0],x[1],x[3],x[5],x[6]]).then(r=>r.rows)))
   :await getRows(selection.map(x=>x.args));
  assert.deepEqual(observed,selection.map(x=>expected[x.index]));
  assert.equal(await sample(),expectedHtml);
  const served=[];
  let rejected=0;
  for(let i=0;i<rounds;i++)await Promise.all(Array.from({length:concurrency},async()=>{
   const started=performance.now();
   const r=await fetch(target,{redirect:'error',signal:AbortSignal.timeout(6000)});
   const html=await r.text();
   if(r.status===503){
    assert.equal(r.headers.get('retry-after'),'15');
    assert.match(html,/تلاش دوباره/);
    rejected++;
    return;
   }
   assert.equal(r.status,200);
   assert.equal(html,expectedHtml);
   served.push(performance.now()-started);
  }));
  served.sort((a,b)=>a-b);
  assert.equal(served.length+rejected,rounds*concurrency);
  results.push({name,successes:served.length,temporaryRejections:rejected,
   p95Ms:served.length?Number(served[Math.ceil(.95*served.length)-1].toFixed(1)):null});
 }
 return {exactPriceComparison:results,matchingSqlCases:isolated?eligible.length:cases.length,concurrency,isolated,installed};
 }finally{if(trial.listening)await new Promise(resolve=>trial.close(resolve));}
}
