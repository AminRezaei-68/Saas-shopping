import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { once } from 'node:events';
import { application } from '../src/server.mjs';
import { catalogAdmission } from '../src/catalog-admission.mjs';
import { ceilingRouteCache } from './ceiling-route-cache.mjs';
import { setTimeout as sleep } from 'node:timers/promises';

export async function compareSelectiveRange({admin,runtime,url,concurrency,rounds}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 const raw=await readFile(new URL('../db/048_public_catalog_category_index.sql',import.meta.url),'utf8');
 const original=raw.slice(raw.indexOf('CREATE OR REPLACE FUNCTION'),raw.indexOf('COMMIT;'));
 const from=`SELECT o.id,o.slug,o.title,o.description,o.created_at,min(k.cash_irr) AS price
  FROM candidates o JOIN commerce.skus k ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
  GROUP BY o.id,o.slug,o.title,o.description,o.created_at`;
 const to=`SELECT o.id,o.slug,o.title,o.description,o.created_at,k.price
  FROM candidates o
  JOIN (
   SELECT k.tenant_id,k.store_id,k.offer_id,min(k.cash_irr) AS price
   FROM target_store s JOIN commerce.skus k ON k.tenant_id=s.tenant_id AND k.store_id=s.id
   WHERE k.active AND k.cash_irr BETWEEN minimum AND maximum
   GROUP BY k.tenant_id,k.store_id,k.offer_id
  ) k ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
  WHERE NOT EXISTS (
   SELECT 1 FROM commerce.skus cheaper
   WHERE cheaper.tenant_id=o.tenant_id AND cheaper.store_id=o.store_id AND cheaper.offer_id=o.id
    AND cheaper.active AND cheaper.cash_irr<minimum
  )`;
 assert.equal(original.split(from).length,2);
 const installed=process.env.COMMERCE_LOAD_RANGE_INSTALLED==='1';
 const upperOnly=process.env.COMMERCE_LOAD_UPPER_ONLY==='1';
 const adaptive=process.env.COMMERCE_LOAD_CEILING_ADAPTIVE==='1';
 assert.ok(!adaptive||upperOnly&&installed);
 if(adaptive)await admin.query(await readFile(new URL('./catalog-adaptive-ceiling.sql',import.meta.url),'utf8'));
 const keepRoute=process.env.COMMERCE_LOAD_CEILING_ROUTE_CACHE==='1';
 assert.ok(!keepRoute||adaptive);
 const routingOnly=process.env.COMMERCE_LOAD_CEILING_ROUTING_ONLY==='1';
 // Freeze the hint clock in the freshness test so a slow machine cannot hide a stale hint behind an expiry.
 const routeCache=keepRoute?ceilingRouteCache(routingOnly?{now:()=>0}:{}):null;
 if(keepRoute)await admin.query('GRANT EXECUTE ON FUNCTION commerce.benchmark_ceiling_has_many(text,bigint) TO commerce_runtime');
 const materialized=upperOnly||installed||process.env.COMMERCE_LOAD_RANGE_MATERIALIZED==='1';
 const revised=original.replace(from,upperOnly?to.slice(0,to.indexOf('\n  WHERE NOT EXISTS'))
  .replace('k.cash_irr BETWEEN minimum AND maximum','k.cash_irr<=maximum'):to);
 const candidate=materialized?revised.replace('candidates AS (','candidates AS MATERIALIZED ('):revised;
 assert.notEqual(candidate,original);
 const current='SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)';
 const list='SELECT * FROM commerce.public_catalog_page($1,$2,$3,$4,$5,$6,$7)';
 let route='baseline';
 const withZeroLowerBound=args=>[...args.slice(0,3),'0',...args.slice(4)];
 const adaptiveSql='SELECT * FROM commerce.benchmark_adaptive_ceiling($1,$2,$3,$4,$5,$6)';
 const upperQuery=async args=>{
  if(routeCache){
   const many=await routeCache.many(args[0],args[4],async()=>{
    const {rows:[row]}=await runtime.query('SELECT commerce.benchmark_ceiling_has_many($1,$2) AS many',[args[0],args[4]]);
    return row.many;
   });
   return many?runtime.query(list,args):runtime.query(current,withZeroLowerBound(args));
  }
  return adaptive?runtime.query(adaptiveSql,[...args.slice(0,3),...args.slice(4)]):runtime.query(current,withZeroLowerBound(args));
 };
 const dedicated=application({query:(sql,args)=>{
  if(installed&&upperOnly&&route==='prefilter'&&sql===list&&args[3]===null&&args[4]!==null)
   return upperQuery(args);
  return runtime.query(sql===current&&(!installed||route==='baseline')?list:sql,args);
 }},{listingAdmission:catalogAdmission({activeLimit:8,waitingLimit:25,waitMs:1000})});
 try{
 dedicated.listen(0,'127.0.0.1');await once(dedicated,'listening');
 function target(low,high,sort='low'){
  const dest=new URL(url);
  dest.port=String(dedicated.address().port);
  if(upperOnly)dest.searchParams.delete('min');else dest.searchParams.set('min',String(low));
  dest.searchParams.set('max',String(high));
  dest.searchParams.set('sort',sort);
  return dest;
 }
 const inputs=[
  ['benchmark-shop','کتری','low',1300000,1400000,1,'home'],['benchmark-shop','کتری','high',1300000,1400000,2,'home'],
  ['benchmark-shop','کتری','recent',1300000,1400000,1,null],['benchmark-shop','کتری','low',700000,2100000,1,'home'],
  ['benchmark-shop','مرز آزمون','low',1300000,1400000,1,'home'],['benchmark-shop','کتری','low',500000,600000,1,null],
  ['benchmark-other','کتری','low',1300000,1400000,1,'home'],['missing','','low',1300000,1400000,1,null],
  ['benchmark-shop','کتری','low',1950000,2050000,1,null],['benchmark-shop','کتری','high',1400000,1300000,1,'home']
 ].map((row,i)=>upperOnly?[...row.slice(0,3),null,i===0||i===1?800000:i===9?0:row[4],...row.slice(5)]:row);
 const rows=(sql=list)=>Promise.all(inputs.map(x=>
  (upperOnly&&installed&&sql===current?upperQuery(x):runtime.query(sql,x)).then(r=>r.rows)));
 const getAttrs=async()=> (await admin.query(`SELECT proowner,prosecdef,proacl::text,proconfig FROM pg_catalog.pg_proc
  WHERE oid='commerce.public_catalog_page(text,text,text,bigint,bigint,integer,text)'::regprocedure`)).rows[0];
 const privileges=await getAttrs(),results=[];
 for(const distribution of ['diverse','uniform']){
  if(distribution==='diverse'){
   await admin.query(`UPDATE commerce.skus k SET cash_irr=700000+(split_part(o.slug,'-',CASE WHEN o.slug LIKE 'own-%' THEN 2 ELSE 3 END)::int%13)*100000
    + CASE WHEN k.code LIKE '%-blue' THEN CASE WHEN right(o.slug,1)='2' THEN -200000 ELSE 100000 END ELSE 0 END
    FROM commerce.offers o WHERE o.id=k.offer_id AND o.tenant_id=k.tenant_id AND o.store_id=k.store_id AND k.active`);
   await admin.query("UPDATE commerce.skus SET cash_irr=CASE code WHEN 'own-4' THEN 1200000 ELSE 1400000 END WHERE code IN ('own-4','own-4-blue')");
   await admin.query("UPDATE commerce.offers SET search_title='کتری مرز آزمون' WHERE slug='own-4'");
  }else await admin.query("UPDATE commerce.skus SET cash_irr=2000000 WHERE active");
  await admin.query('ANALYZE commerce.skus');
  routeCache?.clear();
  if(adaptive){
   const {rows:[routing]}=await admin.query(`SELECT commerce.benchmark_ceiling_has_many('benchmark-shop',800000) AS low,
    commerce.benchmark_ceiling_has_many('benchmark-shop',2100000) AS high,
    commerce.benchmark_ceiling_has_many('unknown-store',2100000) AS unknown`);
   assert.deepEqual(routing,{low:false,high:true,unknown:false});
   console.log(JSON.stringify({distribution,ceilingRouting:routing}));
   if(routingOnly){
    const c=await admin.connect(), key='benchmark-shop', cap=800000;
    const branch=async client=>(await client.query('SELECT commerce.benchmark_ceiling_has_many($1,$2) AS many',[key,cap])).rows[0].many;
    const expected=async client=>(await client.query(list,[key,'کتری','low',null,cap,1,'home'])).rows;
    const actual=async client=>(await client.query(adaptiveSql,[key,'کتری','low',cap,1,'home'])).rows;
    const oldRows=await expected(admin);
    assert.deepEqual(await actual(admin),oldRows);
    try{
     await c.query('BEGIN');
     const {rowCount}=await c.query(`UPDATE commerce.skus SET cash_irr=700000 WHERE id IN (
       SELECT k.id FROM commerce.skus k JOIN commerce.offers o ON o.id=k.offer_id AND o.tenant_id=k.tenant_id AND o.store_id=k.store_id
       JOIN commerce.stores s ON s.id=k.store_id AND s.tenant_id=k.tenant_id
       WHERE s.slug=$1 AND k.active AND k.cash_irr>$2 AND o.state='published'
       LIMIT 1600)`,[key,cap]);
     assert.equal(rowCount,1600);
     assert.equal(await branch(c),true);
     assert.equal(await branch(admin),false);
     assert.deepEqual(await actual(c),await expected(c));
     assert.deepEqual(await actual(admin),oldRows);
     await c.query('ROLLBACK');
     assert.equal(await branch(admin),false);
     assert.deepEqual(await actual(admin),oldRows);
    }finally{
     await c.query('ROLLBACK');c.release();
    }
    const {rows:[privileges]}=await admin.query(`SELECT
     has_function_privilege('commerce_runtime','commerce.benchmark_ceiling_has_many(text,bigint)','EXECUTE') AS probe,
     has_function_privilege('commerce_runtime','commerce.benchmark_adaptive_ceiling(text,text,text,bigint,integer,text)','EXECUTE') AS listing`);
    assert.deepEqual(privileges,{probe:keepRoute,listing:true});
    if(routeCache){
     const args=[key,'مرز آزمون','low',null,cap,1,'home'];
     assert.deepEqual((await upperQuery(args)).rows,[]);
     const oldHint=routeCache.stats().probes;
     const moved=await admin.query(`UPDATE commerce.skus SET cash_irr=700000 WHERE id IN (
       SELECT k.id FROM commerce.skus k JOIN commerce.offers o ON o.id=k.offer_id AND o.tenant_id=k.tenant_id AND o.store_id=k.store_id
       JOIN commerce.stores s ON s.id=k.store_id AND s.tenant_id=k.tenant_id
       WHERE s.slug=$1 AND k.active AND k.cash_irr>$2 AND o.state='published' LIMIT 1600)`,[key,cap]);
     assert.equal(moved.rowCount,1600);
     await admin.query("UPDATE commerce.skus SET cash_irr=600000 WHERE code='own-4'");
     assert.equal(await branch(admin),true);
     const fresh=(await upperQuery(args)).rows;
     assert.deepEqual(fresh,(await runtime.query(list,args)).rows);
     assert.deepEqual(fresh.map(x=>[x.slug,x.cash_irr]),[['own-4','600000']]);
     assert.equal(routeCache.stats().probes,oldHint);
    }
    return {ceilingRoutingRollback:true,scopedProbe:!keepRoute,outsideSnapshotUnchanged:true,committedPriceWithOldHint:keepRoute};
   }
  }
  if(process.env.COMMERCE_LOAD_SELECTIVE_RANGE_PLAN==='1'){
   const connection=await admin.connect();
   try{
    await connection.query('BEGIN READ ONLY');
    await connection.query('SET LOCAL ROLE commerce_public_reader');
    await connection.query("SET LOCAL statement_timeout='5s'");
    await connection.query('SET LOCAL search_path=pg_catalog');
    const fields=['key','needle','ordering','minimum','maximum','page','category'], types=['text','text','text','bigint','bigint','int','text'];
    const plans=[];
    for(const [name,sql] of [['baseline',original],['prefilter',candidate]]){
     const inner=sql.slice(sql.indexOf('WITH RECURSIVE'),sql.lastIndexOf('$$')).trim()
      .replace(/\b(key|needle|ordering|minimum|maximum|page|category)\b/g,
       x=>'$'+(fields.indexOf(x)+1)+'::'+types[fields.indexOf(x)]);
     const {rows:[r]}=await connection.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+inner,inputs[0]);
     const plan=r['QUERY PLAN'][0];
     const nodes=[];
     function visit(node){
      nodes.push({node:node['Node Type'],alias:node.Alias,index:node['Index Name'],calls:node['Actual Loops'],
       rows:node['Actual Rows'],time:node['Actual Total Time']});
      for(const child of node.Plans??[])visit(child);
     }
     visit(plan.Plan);
     assert.equal(plan.Plan['Actual Rows'],25);
     plans.push({name,executionMs:plan['Execution Time'],hotNodes:nodes
      .sort((a,b)=>(b.calls*b.time)-(a.calls*a.time)).slice(0,12)});
    }
    await connection.query('ROLLBACK');
    return {selectiveRangePlan:plans,distribution,materialized};
   }finally{connection.release(true);}
  }
  route='baseline';
  if(!installed)await admin.query(original);
  const expected=await rows();
  assert.deepEqual(expected.at(-1),[]);
  assert.deepEqual(expected[7],[]);
  if(distribution==='diverse'){
   assert.equal(expected[0].length,25);
   if(upperOnly){
    assert.ok(expected[4].some(x=>x.slug==='own-4'&&x.cash_irr==='1200000'));
    assert.ok(expected[0].every(x=>Number(x.cash_irr)<=800000));
   }else{
    assert.ok(expected[4].every(x=>x.slug!=='own-4'));
    assert.ok(expected[0].every(x=>Number(x.cash_irr)>=1300000&&Number(x.cash_irr)<=1400000));
   }
  }
  const scenarios=distribution==='diverse'?
   [['narrow',target(130000,upperOnly?80000:140000)],['wide',target(70000,210000)]]:
   [['narrow',target(195000,205000)]];
  const htmlFor=new Map();
  for(const [shape,dest] of scenarios){
   const r=await fetch(dest);assert.equal(r.status,200);
   const html=await r.text();
   assert.equal([...html.matchAll(/href="\/shop\/benchmark-shop\/products\/own-\d+"/g)].length,24);
   assert.doesNotMatch(html,/کتری مخفی|\/products\/other-only-/);
   htmlFor.set(shape,html);
  }
  for(const [name,sql] of [['baseline',original],['prefilter',candidate],['prefilter',candidate],['baseline',original]]){
   route=name;
   if(!installed)await admin.query(sql);
   assert.deepEqual(await getAttrs(),privileges);
   assert.deepEqual(await rows(installed&&name==='prefilter'?current:list),expected);
   // Each measured arm starts with an empty hint cache, including both candidate repetitions.
   routeCache?.clear();
   for(const [shape,dest] of scenarios){
    const served=[];
    let rejected=0,timeouts=0;
    for(let i=0;i<rounds;i++)await Promise.all(Array.from({length:concurrency},async()=>{
     const started=performance.now();
     let r,html;
     try{
      r=await fetch(dest,{redirect:'error',signal:AbortSignal.timeout(12000)});
      html=await r.text();
     }catch(error){
      if(error.name!=='TimeoutError'&&error.name!=='AbortError')throw error;
      timeouts++;return;
     }
     if(r.status===503){
      assert.equal(r.headers.get('retry-after'),'15');
      assert.match(html,/تلاش دوباره/);
      rejected++;return;
     }
     assert.equal(r.status,200);
     assert.equal(html,htmlFor.get(shape));
     served.push(performance.now()-started);
    }));
    served.sort((a,b)=>a-b);
    assert.equal(served.length+rejected+timeouts,rounds*concurrency);
    const outcome={distribution,name,shape,successes:served.length,temporaryRejections:rejected,timeouts,
     p95Ms:served.length?Number(served[Math.ceil(.95*served.length)-1].toFixed(1)):null};
    results.push(outcome);
    console.log(JSON.stringify({selectiveRangeArm:outcome}));
    const deadline=performance.now()+15000;
    let idleChecks=0;
    while(idleChecks<2){
     idleChecks=runtime.waitingCount===0&&runtime.idleCount===runtime.totalCount?idleChecks+1:0;
     assert.ok(performance.now()<deadline,'Previous search wave did not drain before the next arm');
     await sleep(50);
    }
    if(name==='prefilter'&&(timeouts>0||(outcome.p95Ms??Infinity)>4000)){
     if(!installed)await admin.query(original);
     return {selectiveRangeComparison:results,halted:'timeouts_or_severe_latency',concurrency};
    }
   }
  }
 }
 return {selectiveRangeComparison:results,matchingSqlCasesPerDistribution:inputs.length,concurrency,materialized,installed,upperOnly,adaptive,routeCache:routeCache?.stats()??null};
 }finally{if(dedicated.listening)await new Promise(resolve=>dedicated.close(resolve));}
}
