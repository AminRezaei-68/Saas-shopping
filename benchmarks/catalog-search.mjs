import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { cpus, loadavg } from 'node:os';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { application } from '../src/server.mjs';
import { catalogAdmission } from '../src/catalog-admission.mjs';

assert.equal(process.env.COMMERCE_PG_TEST,'1','Run only through the disposable database script');
assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
assert.equal(process.env.PGDATABASE,'commerce');
const admin=new pg.Pool(),runtime=new pg.Pool({user:'commerce_runtime',max:5});
const queryStats=new Map();
const profiling=process.env.COMMERCE_LOAD_PROFILE==='1';
const mixed=process.env.COMMERCE_LOAD_MIXED==='1';
const searchCategory=mixed&&process.env.COMMERCE_LOAD_GENERAL!=='1'?'home':null;
let measuring=false;
const roundMs=n=>Number(n.toFixed(1));
const eventLoop=monitorEventLoopDelay({resolution:10});
const cpuSnapshot=()=>cpus().reduce(({total,idle},{times})=>({
 total:total+Object.values(times).reduce((a,b)=>a+b,0),idle:idle+times.idle
}),{total:0,idle:0});
const facade={query:async (...args)=>{
 if(!profiling||!measuring)return runtime.query(...args);
 const start=performance.now(), client=await runtime.connect(), connected=performance.now();
 let err;
 try{return await client.query(...args);}
 catch(error){err=error;throw error;}
 finally{
  const end=performance.now();
  client.release(err);
  const detected=args[0].match(/commerce[.]([a-z_]+)\(/)?.[1]??'other';
  const name=detected==='public_store'&&args[0].includes('commerce.public_store_theme')?'store_and_theme':detected;
  if(!queryStats.has(name))queryStats.set(name,[]);
  queryStats.get(name).push({queue:connected-start,query:end-connected,total:end-start});
 }
}};
const scale=process.env.COMMERCE_LOAD_SCALE==='1';
assert.ok(!scale||mixed,'Use the mixed fixture for capacity comparison');
const scaleAdmission=scale?catalogAdmission({activeLimit:8,waitingLimit:25,waitMs:1000}):null;
const harnessPool=profiling?facade:runtime;
const historicalPriceExperiment=['COMMERCE_LOAD_BOUNDED_PRICE','COMMERCE_LOAD_PRICE_PROJECTION','COMMERCE_LOAD_TEXT_COMPARE',
 'COMMERCE_LOAD_COMPARE','COMMERCE_LOAD_MIN_COMPARE','COMMERCE_LOAD_CATEGORY_COMPARE','COMMERCE_LOAD_STACKED_MIN']
 .some(flag=>process.env[flag]==='1');
const baselineRangePool=historicalPriceExperiment?{query:(sql,args)=>{
 // These experiments compare historical implementations inside the original generic function.
 if(sql==='SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)')
  return harnessPool.query('SELECT * FROM commerce.public_catalog_page($1,$2,$3,$4,$5,$6,$7)',args);
 if(process.env.COMMERCE_LOAD_BOUNDED_PRICE==='1'&&sql==='SELECT * FROM commerce.public_catalog_exact_price($1,$2,$3,$4,$5)')
  return harnessPool.query("SELECT * FROM commerce.public_catalog_page($1,$2,'low',$3,$3,$4,$5)",args);
 return harnessPool.query(sql,args);
}}:harnessPool;
const server=application(baselineRangePool,{warn:x=>console.error(x),listingAdmission:scaleAdmission});
const [tenant,store,otherTenant,otherStore]=Array.from({length:4},()=>randomUUID());
const concurrency=25, rounds=4, offersPerStore=Number(process.env.COMMERCE_LOAD_OFFER_COUNT??1500);
assert.ok([1500,5000].includes(offersPerStore)&& (scale||offersPerStore===1500));
const counts=async()=> (await admin.query(`SELECT
 (SELECT count(*)::text FROM commerce.checkout_drafts) AS holds,
 (SELECT count(*)::text FROM commerce.local_orders) AS orders,
 (SELECT count(*)::text FROM commerce.stock_movements) AS changes`)).rows[0];
try{
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Catalog benchmark','active'),($2,'Other catalog benchmark','active')",[tenant,otherTenant]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'benchmark-shop','فروشگاه آزمون',true),($3,$4,'benchmark-other','فروشگاه دیگر',true)",[store,tenant,otherStore,otherTenant]);
 for(const [t,s,prefix] of [[tenant,store,'own'],[otherTenant,otherStore,'other-only']]){
  await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
   SELECT gen_random_uuid(),$1,$2,$3||'-'||n,
    CASE WHEN n%20=0 THEN 'کتری مخفی ' WHEN n%4=0 THEN 'کتری آزمون ' ELSE 'چراغ آزمون ' END||n,
    CASE WHEN n%20=0 THEN 'کتری مخفی ' WHEN n%4=0 THEN 'کتری آزمون ' ELSE 'چراغ آزمون ' END||n,
    CASE WHEN n%20=0 THEN 'draft' ELSE 'published' END
   FROM generate_series(1,$4::int) AS n`,[t,s,prefix,offersPerStore]);
  await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
   SELECT gen_random_uuid(),tenant_id,store_id,id,slug,'نمونه',2000000
   FROM commerce.offers WHERE tenant_id=$1 AND store_id=$2`,[t,s]);
 }
 if(mixed){
  await admin.query(`UPDATE commerce.offers o SET category_id=(SELECT id FROM commerce.categories WHERE slug=
   CASE WHEN strpos(o.search_title,'کتری')>0 THEN 'kitchen-appliances' ELSE 'digital-accessories' END)`);
  await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr,active)
   SELECT gen_random_uuid(),o.tenant_id,o.store_id,o.id,o.slug||v.suffix,v.label,v.price,v.active
   FROM commerce.offers o CROSS JOIN (VALUES('-blue','آبی',2400000,true),('-hidden','پنهان',500000,false))
   v(suffix,label,price,active)`);
 }
 if(process.env.COMMERCE_LOAD_CATEGORY_COMPARE==='1'){
  assert.ok(mixed,'This experiment requires the categorized fixture');
  const standard=await readFile(new URL('../db/018_catalog_categories.sql',import.meta.url),'utf8');
  const start=standard.indexOf('CREATE FUNCTION commerce.public_catalog_page');
  const end=standard.indexOf('ALTER FUNCTION commerce.public_shop_categories',start);
  assert.ok(start>=0&&end>start,'Baseline SQL must be the fixed original function');
  const baseline=standard.slice(start,end).replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION');
  await admin.query('DROP INDEX IF EXISTS commerce.offers_public_category_scope;'+baseline);
 }
 await admin.query('ANALYZE commerce.offers');await admin.query('ANALYZE commerce.skus');
 if(process.env.COMMERCE_LOAD_PLAN==='1'){
  const connection=await admin.connect();
  try{
   const {rows:[source]}=await connection.query(`SELECT prosrc
    FROM pg_catalog.pg_proc WHERE oid='commerce.public_catalog_page(text,text,text,bigint,bigint,integer,text)'::regprocedure`);
   const args=['key','needle','ordering','minimum','maximum','page','category'];
   // Expand the fixed migration's SQL body so EXPLAIN includes nested plans, not just Function Scan.
   const inner=source.prosrc.replace(/\b(key|needle|ordering|minimum|maximum|page|category)\b/g,
    x=>'$'+(args.indexOf(x)+1)+'::'+(['bigint','bigint','int'][args.indexOf(x)-3]??'text'));
   await connection.query('BEGIN READ ONLY');
   await connection.query('SET LOCAL ROLE commerce_public_reader');
   await connection.query("SET LOCAL statement_timeout='5s'");
   await connection.query('SET LOCAL search_path=pg_catalog');
   const {rows:[row]}=await connection.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+inner,
    ['benchmark-shop','کتری','low',1000000,3000000,1,searchCategory]);
   console.log(JSON.stringify({plan:row['QUERY PLAN'][0]}));
   await connection.query('ROLLBACK');
  }finally{connection.release(true);}
 }

 if(process.env.COMMERCE_LOAD_COMPONENTS==='1'){
  assert.ok(scale&&mixed);
  const {inspectCatalogComponents}=await import('./catalog-components.mjs');
  console.log(JSON.stringify({offersPerStore,components:await inspectCatalogComponents(admin)}));
 }
 if(process.env.COMMERCE_LOAD_PAGING_PLAN==='1'){
  assert.ok(scale&&mixed&&offersPerStore===5000);
  const {inspectCatalogPaging}=await import('./catalog-paging-plan.mjs');
  const before=await counts();
  console.log(JSON.stringify({offersPerStore,paging:await inspectCatalogPaging(admin)},null,2));
  assert.deepEqual(await counts(),before);
 }else if(process.env.COMMERCE_LOAD_RECENT_ANCHOR==='1'){
  assert.ok(scale&&mixed&&offersPerStore===5000);
  const {compareRecentAnchors}=await import('./catalog-recent-anchor.mjs');
  const before=await counts();
  await compareRecentAnchors({admin,runtime,tenant});
  assert.deepEqual(await counts(),before);
 }else if(process.env.COMMERCE_LOAD_PRICE_REHEARSAL_HTTP==='1'){
  assert.ok(scale&&mixed&&offersPerStore===5000);
  const {checkPriceRehearsalHttp}=await import('./catalog-price-rehearsal-http.mjs');
  const before=await counts();
  await checkPriceRehearsalHttp({admin,runtime,tenant,store});
  assert.deepEqual(await counts(),before);
 }else if(process.env.COMMERCE_LOAD_PRICE_SHADOW_HTTP==='1'){
  assert.ok(scale&&mixed&&offersPerStore===5000);
  const {checkPriceShadowHttp}=await import('./catalog-price-shadow-http.mjs');
  const before=await counts();
  await checkPriceShadowHttp({admin,runtime,tenant,store});
  assert.deepEqual(await counts(),before);
 }else if(process.env.COMMERCE_LOAD_SORT_MATRIX==='1'){
  assert.ok(scale&&mixed&&offersPerStore===5000);
  const {measureCatalogSortMatrix}=await import('./catalog-sort-matrix.mjs');
  const before=await counts();
  await measureCatalogSortMatrix({admin,runtime,tenant});
  assert.deepEqual(await counts(),before);
 }else if(process.env.COMMERCE_LOAD_RANGE_ROUTE==='1'){
  assert.ok(scale&&mixed&&offersPerStore===5000);
  const {compareCatalogRangeRoutes}=await import('./catalog-range-route.mjs');
  const before=await counts();
  await compareCatalogRangeRoutes({admin,runtime,tenant});
  assert.deepEqual(await counts(),before);
 }else{
 const before=await counts();
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const url='http://127.0.0.1:'+server.address().port+'/shop/benchmark-shop?'+new URLSearchParams({q:'کتری',sort:'low',min:'100000',max:'300000',...(searchCategory?{cat:searchCategory}:{})});
 async function search(target=url){
  const started=performance.now();
  const res=await fetch(target,{redirect:'error',signal:AbortSignal.timeout(5000)});
  const html=await res.text(), elapsed=performance.now()-started;
  if(scale&&res.status===503){
   assert.equal(res.headers.get('retry-after'),'15');
   assert.match(html,/تلاش دوباره/);
   assert.doesNotMatch(html,/\/products\//);
   return null;
  }
  assert.equal(res.status,200);
  assert.equal([...html.matchAll(/href="\/shop\/benchmark-shop\/products\/own-\d+"/g)].length,24);
  assert.doesNotMatch(html,/کتری مخفی|\/products\/other-only-/);
  if(mixed){assert.match(html,/لوازم برقی آشپزخانه/);assert.match(html,/۲۰۰٬۰۰۰ تومان/);}
  return elapsed;
 }
 // Exclude one warm-up from the four measured bursts.
 if(profiling){
  const sockets=await Promise.all(Array.from({length:5},()=>runtime.connect()));
  for(const socket of sockets)socket.release();
 }
 assert.ok(Number.isFinite(await search()));
 const loadStart=profiling?loadavg()[0]:null,cpuStart=profiling?cpuSnapshot():null;
 if(profiling)eventLoop.enable();
 measuring=true;
 const timings=[];
 for(let wave=0;wave<rounds;wave++)timings.push(...await Promise.all(Array.from({length:concurrency},()=>search())));
 measuring=false;
 let host;
 if(profiling){
  eventLoop.disable();
  const cpuEnd=cpuSnapshot();
  const total=cpuEnd.total-cpuStart.total;
  host={load1Start:roundMs(loadStart),load1End:roundMs(loadavg()[0]),
   logicalCpus:cpus().length,cpuBusyPercent:total>0?roundMs(100*(1-(cpuEnd.idle-cpuStart.idle)/total)):null,
   nodeLoopP95Ms:roundMs(eventLoop.percentile(95)/1e6)};
 }
 const completed=timings.filter(Number.isFinite).sort((a,b)=>a-b);
 const percentile=p=>completed.length?roundMs(completed[Math.ceil(completed.length*p)-1]):null;
 if(scale)assert.ok(Number.isFinite(await search()),'Same search must recover after the burst');
 const after=await counts();
 assert.deepEqual(after,before);
 console.log(JSON.stringify({measuredRequests:timings.length,concurrency,rounds,offersPerStore,tenantCount:2,variantsPerOffer:mixed?3:1,categoryFilter:searchCategory,
  errors:0,successes:completed.length,temporaryRejections:timings.length-completed.length,
  p50Ms:percentile(.5),p95Ms:percentile(.95),maxMs:percentile(1),targetP95Ms:300,scale,host}));
 if(process.env.COMMERCE_LOAD_SELECTIVE_RANGE==='1'){
  assert.ok(scale&&offersPerStore===5000);
  const {compareSelectiveRange}=await import('./catalog-selective-range.mjs');
  const result=await compareSelectiveRange({admin,runtime,url,concurrency,rounds:2});
  assert.deepEqual(await counts(),before);
  console.log(JSON.stringify(result));
 }
 if(process.env.COMMERCE_LOAD_EXACT_PRICE==='1'){
  assert.ok(scale&&offersPerStore===5000);
  const {compareExactPrice}=await import('./catalog-exact-price.mjs');
  const result=await compareExactPrice({admin,runtime,url,concurrency,rounds});
  assert.deepEqual(await counts(),before);
  console.log(JSON.stringify(result));
 }
 if(process.env.COMMERCE_LOAD_BOUNDED_PRICE==='1'){
  assert.ok(scale&&offersPerStore===5000);
  const {compareBoundedPrice}=await import('./catalog-bounded-price.mjs');
  const result=await compareBoundedPrice({admin,runtime,url,search,concurrency,rounds});
  assert.deepEqual(await counts(),before);
  console.log(JSON.stringify(result));
 }
 if(process.env.COMMERCE_LOAD_PRICE_PROJECTION==='1'){
  assert.ok(scale&&offersPerStore===5000);
  const {comparePriceProjection}=await import('./catalog-price-projection.mjs');
  const result=await comparePriceProjection({admin,runtime,url,search,concurrency,rounds});
  assert.deepEqual(await counts(),before);
  console.log(JSON.stringify(result));
 }
 if(process.env.COMMERCE_LOAD_TEXT_COMPARE==='1'){
  assert.equal(searchCategory,'home','Use the same mixed, categorized fixture');
  const {compareTextCandidate}=await import('./catalog-text-candidate.mjs');
  const textResult=await compareTextCandidate({admin,runtime,url,search,concurrency,rounds});
  assert.deepEqual(await counts(),before);
  console.log(JSON.stringify(textResult));
 }
 if(process.env.COMMERCE_LOAD_RECENT_COMPARE==='1'){
  assert.ok(mixed,'Use the multi-variant fixture');
  const firstSql='SELECT * FROM commerce.public_catalog_first_page($1)';
  const oldSql="SELECT * FROM commerce.public_catalog_page($1,'','recent',NULL,NULL,1,NULL)";
  const scoped=await admin.query(`SELECT pg_get_userbyid(proowner) AS owner,prosecdef AS definer,
   has_function_privilege('commerce_runtime',oid,'EXECUTE') AS runtime,
   has_function_privilege('commerce_catalog_moderator',oid,'EXECUTE') AS moderator
   FROM pg_catalog.pg_proc WHERE oid='commerce.public_catalog_first_page(text)'::regprocedure`);
  assert.deepEqual(scoped.rows,[{owner:'commerce_public_reader',definer:true,runtime:true,moderator:false}]);
  await admin.query(`UPDATE commerce.offers SET created_at='infinity'::timestamptz WHERE slug IN ('own-1','own-2','own-3','own-20')`);
  await admin.query(`UPDATE commerce.skus SET active=false WHERE offer_id IN (SELECT id FROM commerce.offers WHERE slug='own-1')`);
  const stores=['benchmark-shop','benchmark-other','no-such-store'];
  const oldRows=await Promise.all(stores.map(x=>runtime.query(oldSql,[x]).then(r=>r.rows)));
  const newRows=await Promise.all(stores.map(x=>runtime.query(firstSql,[x]).then(r=>r.rows)));
  assert.deepEqual(newRows,oldRows);
  assert.equal(newRows[0].length,25);
  assert.ok(newRows[0].every(r=>r.cash_irr==='2000000'));
  assert.ok(newRows[0].every(r=>!['own-1','own-20'].includes(r.slug)));
  assert.deepEqual(newRows[0].slice(0,2).map(x=>x.slug).sort(),['own-2','own-3']);
  assert.deepEqual(newRows.at(-1),[]);
  let oldUses=0,newUses=0;
  let mode='baseline';
  const listingAdmission=process.env.COMMERCE_LOAD_RECENT_QUEUED==='1'
   ?catalogAdmission({activeLimit:8,waitingLimit:25,waitMs:1000}):null;
  const comparison=application({query:(sql,args)=>{
   if(sql===firstSql){
    if(mode==='baseline'){oldUses++;return runtime.query(oldSql,args);}
    newUses++;
   }
   return runtime.query(sql,args);
  }},{warn:x=>console.error(x),listingAdmission});
  try{
   comparison.listen(0,'127.0.0.1');await once(comparison,'listening');
   const origin='http://127.0.0.1:'+comparison.address().port;
   const paths=['/shop/benchmark-shop','/shop/benchmark-shop?p=1','/shop/benchmark-shop?p=2','/shop/benchmark-shop?sort=high',
    '/shop/benchmark-shop?cat=home','/shop/benchmark-shop?q='+encodeURIComponent('کتری'),
    '/shop/benchmark-shop?min=300000&max=100000','/shop/benchmark-other','/shop/missing'];
   const readPages=async()=>Promise.all(paths.map(async path=>{
    const r=await fetch(origin+path);return [r.status,await r.text()];
   }));
   const oldHtml=await readPages();
   mode='candidate';
   assert.deepEqual(await readPages(),oldHtml);
   assert.deepEqual([oldUses,newUses],[3,3]);
   const t=[];
   for(const variant of ['baseline','candidate','candidate','baseline']){
    mode=variant;
    const target=origin+paths[0];
    await search(target);
    const samples=[];
    for(let i=0;i<rounds;i++)samples.push(...await Promise.all(Array.from({length:concurrency},()=>search(target))));
    samples.sort((a,b)=>a-b);
    const p=q=>roundMs(samples[Math.ceil(samples.length*q)-1]);
    t.push({variant,responses:samples.length,p50Ms:p(.5),p95Ms:p(.95)});
   }
   assert.deepEqual(await counts(),before);
   console.log(JSON.stringify({firstPageComparison:t,identicalSqlCases:stores.length,identicalHttpCases:paths.length,concurrency,queued:Boolean(listingAdmission)}));
  }finally{if(comparison.listening)await new Promise(resolve=>comparison.close(resolve));}
 }
 const scopedWitness=process.env.COMMERCE_LOAD_SCOPED_WITNESS==='1';
 if(scopedWitness||process.env.COMMERCE_LOAD_CATEGORY_OPTIONS==='1'){
  assert.ok(mixed,'Use the multi-variant fixture');
  const raw=await readFile(new URL('../db/018_catalog_categories.sql',import.meta.url),'utf8');
  const previous=await readFile(new URL('../db/049_public_catalog_category_options.sql',import.meta.url),'utf8');
  const old=scopedWitness?previous:raw.slice(raw.indexOf('CREATE FUNCTION commerce.public_shop_categories'),
   raw.indexOf('CREATE FUNCTION commerce.public_catalog_page')).replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION');
  const candidate=scopedWitness?await readFile(new URL('../db/051_public_catalog_category_witness.sql',import.meta.url),'utf8'):previous;
  await admin.query(`INSERT INTO commerce.categories(id,slug,label)
   SELECT gen_random_uuid(),'empty-'||i,'دستهٔ خالی '||i FROM generate_series(1,128) n(i)`);
  await admin.query(`UPDATE commerce.offers SET category_id=(SELECT id FROM commerce.categories WHERE slug=
   CASE slug WHEN 'own-20' THEN 'empty-1' WHEN 'own-1' THEN 'empty-2' ELSE 'empty-3' END)
   WHERE slug IN ('own-20','own-1','other-only-1')`);
  await admin.query(`UPDATE commerce.skus SET active=false
   WHERE offer_id IN (SELECT id FROM commerce.offers WHERE slug='own-1')`);
  const publicRows=()=>Promise.all(['benchmark-shop','benchmark-other','missing'].map(key=>
   runtime.query('SELECT * FROM commerce.public_shop_categories($1)',[key]).then(x=>x.rows)));
  const attrs=async()=> (await admin.query(`SELECT proowner,prosecdef,proacl::text,proconfig FROM pg_catalog.pg_proc
   WHERE oid='commerce.public_shop_categories(text)'::regprocedure`)).rows[0];
  const want=await publicRows(),auth=await attrs(),pair=[];
  assert.ok(want[0].some(x=>x.slug==='home'));
  assert.ok(want[0].every(x=>!x.slug.startsWith('empty-')));
  assert.ok(want[1].some(x=>x.slug==='empty-3'));
  assert.deepEqual(want[2],[]);
  const urls=[url,url.replace(/\?.+$/,''),url.replace('benchmark-shop','benchmark-other'),url.replace('benchmark-shop','missing')];
  const pages=()=>Promise.all(urls.map(async x=>{const r=await fetch(x);return [r.status,await r.text()];}));
  const html=await pages();
  for(const [name,sql] of [['original',old],['candidate',candidate],['candidate',candidate],['original',old]]){
   await admin.query(sql);
   assert.deepEqual(await attrs(),auth);
   assert.deepEqual(await publicRows(),want);
   assert.deepEqual(await pages(),html);
   await search();
   const t=[];
   for(let wave=0;wave<rounds;wave++)t.push(...await Promise.all(Array.from({length:concurrency},()=>search())));
   const ready=t.filter(Number.isFinite).sort((a,b)=>a-b);
   pair.push({name,requests:t.length,successes:ready.length,temporaryRejections:t.length-ready.length,
    p95Ms:ready.length?roundMs(ready[Math.ceil(ready.length*.95)-1]):null});
  }
  assert.deepEqual(await counts(),before);
  console.log(JSON.stringify({categoryOptions:pair,scopedWitness,offersPerStore,identicalSqlCases:want.length,identicalHttpCases:html.length}));
 }
 if(process.env.COMMERCE_LOAD_METADATA_COMPARE==='1'){
  measuring=false;
  assert.ok(mixed,'Use the multi-variant fixture');
  const baselineModule=process.env.COMMERCE_LOAD_BASELINE;
  assert.equal(baselineModule,process.env.PGHOST.replace(/socket$/,'app-before/src/server.mjs'));
  const baseline=(await import(pathToFileURL(baselineModule))).application(runtime,{warn:x=>console.error(x)});
  const actor=randomUUID(),themed=randomUUID(),retired=randomUUID(),privateStore=randomUUID();
  await admin.query("INSERT INTO commerce.identities(id,email,password_hash) VALUES($1,'benchmark-theme@example.test','unused fixture')",[actor]);
  await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'benchmark-private','فروشگاه خصوصی',false)",[privateStore,tenant]);
  await admin.query(`INSERT INTO commerce.store_theme_revisions(id,tenant_id,store_id,actor_id,preset,headline)
   VALUES($1,$2,$3,$4,'minimal','نسخهٔ پیشین'),($5,$2,$3,$4,'electronics','عنوان عمومی تازه')`,[retired,tenant,store,actor,themed]);
  await admin.query('UPDATE commerce.stores SET active_theme_id=$1 WHERE id=$2',[themed,store]);
  try{
   baseline.listen(0,'127.0.0.1');await once(baseline,'listening');
   const oldOrigin='http://127.0.0.1:'+baseline.address().port;
   const newOrigin=new URL(url).origin;
   const paths=[new URL(url).pathname+new URL(url).search,'/shop/benchmark-other','/shop/benchmark-private',
    '/shop/unknown','/shop/benchmark-shop?min=-1'];
   for(const [i,path] of paths.entries()){
    const [old,newer]=await Promise.all([oldOrigin,newOrigin].map(x=>fetch(x+path)));
    assert.equal(newer.status,[200,200,404,404,422][i]);
    assert.equal(newer.status,old.status);
    const html=await newer.text();
    assert.equal(html,await old.text());
    if(i===0){assert.match(html,/عنوان عمومی تازه/);assert.doesNotMatch(html,/نسخهٔ پیشین/);}
    if(i===1)assert.match(html,/body class="theme-general"/);
    if(i===2)assert.doesNotMatch(html,/فروشگاه خصوصی/);
   }
   const samplesByVariant=[];
   for(const [variant,origin] of [['baseline',oldOrigin],['joined',newOrigin],['joined',newOrigin],['baseline',oldOrigin]]){
    const target=origin+paths[0],samples=[];
    await search(target);
    for(let wave=0;wave<rounds;wave++)
     samples.push(...await Promise.all(Array.from({length:concurrency},()=>search(target))));
    samples.sort((a,b)=>a-b);
    const p=q=>Number(samples[Math.ceil(samples.length*q)-1].toFixed(1));
    samplesByVariant.push({variant,requests:samples.length,errors:0,p50Ms:p(.5),p95Ms:p(.95)});
   }
   assert.deepEqual(await counts(),before);
   console.log(JSON.stringify({metadataComparison:samplesByVariant,identicalHttpCases:paths.length,concurrency}));
  }finally{if(baseline.listening)await new Promise(resolve=>baseline.close(resolve));}
 }
 if(process.env.COMMERCE_LOAD_COMPARE==='1'){
  measuring=false;
  // The database was created by the disposable harness above. Candidate only.
  await admin.query(`ALTER POLICY offer_public_published ON commerce.offers USING(
   state='published' AND (tenant_id,store_id) IN (SELECT s.tenant_id,s.id FROM commerce.stores s));
   ALTER POLICY sku_public_active ON commerce.skus USING(
   active AND (tenant_id,store_id,offer_id) IN (SELECT o.tenant_id,o.store_id,o.id FROM commerce.offers o));
  `);
  await search();
  const samples=[];
  for(let wave=0;wave<rounds;wave++)samples.push(...await Promise.all(Array.from({length:concurrency},()=>search())));
  samples.sort((a,b)=>a-b);
  assert.deepEqual(await counts(),before);
  console.log(JSON.stringify({candidate:'same_tuple_membership',measuredRequests:samples.length,errors:0,
   p50Ms:Number(samples[Math.ceil(samples.length*.5)-1].toFixed(1)),
   p95Ms:Number(samples[Math.ceil(samples.length*.95)-1].toFixed(1)),
   maxMs:Number(samples.at(-1).toFixed(1))}));
 }
 if(process.env.COMMERCE_LOAD_MIN_COMPARE==='1'){
  assert.ok(mixed,'Use the multi-variant fixture for this candidate');
  measuring=false;
  const cases=[['کتری','low',1000000,3000000,1,'home'],['کتری','high',null,null,2,null],
   ['','recent',null,null,1,null],['کتری','recent',null,900000,1,'home'],['چراغ','low',null,null,3,'electronics']];
  const readCases=()=>Promise.all(cases.map(args=>runtime.query('SELECT * FROM commerce.public_catalog_page($1,$2,$3,$4,$5,$6,$7)',
   ['benchmark-shop',...args]).then(x=>x.rows)));
  const prior=await readCases();
  await admin.query(`CREATE INDEX benchmark_active_sku_price ON commerce.skus(tenant_id,store_id,offer_id,cash_irr) WHERE active;
  CREATE OR REPLACE FUNCTION commerce.public_catalog_page(key text,needle text,ordering text,minimum bigint,maximum bigint,page integer,category text)
  RETURNS TABLE(slug text,title text,description text,cash_irr bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $candidate$
   WITH RECURSIVE selected(id) AS (
    SELECT c.id FROM commerce.categories c WHERE c.slug=category
    UNION
    SELECT c.id FROM commerce.categories c JOIN selected p ON c.parent_id=p.id
   ), matches AS (
    SELECT o.id,o.slug,o.title,o.description,o.created_at,k.price
    FROM commerce.stores s JOIN commerce.offers o ON o.tenant_id=s.tenant_id AND o.store_id=s.id
    JOIN LATERAL (
     SELECT k.cash_irr AS price FROM commerce.skus k
     WHERE k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id AND k.active
     ORDER BY k.cash_irr LIMIT 1
    ) k ON true
    WHERE s.slug=key AND length(needle)<=160 AND strpos(o.search_title,needle)>0
      AND (category IS NULL OR o.category_id IN (SELECT id FROM selected))
   )
   SELECT m.slug,m.title,m.description,m.price FROM matches m
   WHERE (minimum IS NULL OR m.price>=minimum) AND (maximum IS NULL OR m.price<=maximum)
   ORDER BY CASE WHEN ordering='low' THEN m.price END,
     CASE WHEN ordering='high' THEN m.price END DESC,m.created_at DESC,m.id
   LIMIT 25 OFFSET greatest(0,least(coalesce(page,1),250)-1)*24
  $candidate$`);
  const {rows:[auth]}=await admin.query(`SELECT pg_get_userbyid(proowner) AS owner,prosecdef AS definer
   FROM pg_catalog.pg_proc WHERE oid='commerce.public_catalog_page(text,text,text,bigint,bigint,integer,text)'::regprocedure`);
  assert.deepEqual(auth,{owner:'commerce_public_reader',definer:true});
  assert.deepEqual(await readCases(),prior);
  await search();
  const samples=[];
  for(let wave=0;wave<rounds;wave++)samples.push(...await Promise.all(Array.from({length:concurrency},()=>search())));
  samples.sort((a,b)=>a-b);assert.deepEqual(await counts(),before);
  console.log(JSON.stringify({candidate:'indexed_active_price',matchingCases:cases.length,measuredRequests:samples.length,errors:0,
   p50Ms:Number(samples[Math.ceil(samples.length*.5)-1].toFixed(1)),p95Ms:Number(samples[Math.ceil(samples.length*.95)-1].toFixed(1)),
   maxMs:Number(samples.at(-1).toFixed(1))}));
 }
 if(process.env.COMMERCE_LOAD_CATEGORY_COMPARE==='1'){
  assert.ok(mixed,'This experiment requires the categorized fixture');
  measuring=false;
  const cases=[['کتری','low',1000000,3000000,1,'home'],['کتری','recent',null,null,1,'kitchen-appliances'],
   ['کتری','high',null,null,2,null],['','recent',null,null,4,null],['کتری','low',null,900000,1,'home'],
   ['چراغ','low',null,null,3,'electronics'],['کتری','low',null,null,1,'unlisted-category']];
  const readCases=()=>Promise.all(cases.map(args=>runtime.query('SELECT * FROM commerce.public_catalog_page($1,$2,$3,$4,$5,$6,$7)',
   ['benchmark-shop',...args]).then(x=>x.rows)));
  const prior=await readCases();
  await admin.query(await readFile(new URL('../db/048_public_catalog_category_index.sql',import.meta.url),'utf8'));
  await admin.query('ANALYZE commerce.offers');
  const {rows:[owner]}=await admin.query(`SELECT pg_get_userbyid(proowner) AS role,prosecdef AS definer
   FROM pg_catalog.pg_proc WHERE oid='commerce.public_catalog_page(text,text,text,bigint,bigint,integer,text)'::regprocedure`);
  assert.deepEqual(owner,{role:'commerce_public_reader',definer:true});
  assert.deepEqual(await readCases(),prior);
  await search();
  const samples=[];
  for(let wave=0;wave<rounds;wave++)samples.push(...await Promise.all(Array.from({length:concurrency},()=>search())));
  samples.sort((a,b)=>a-b);assert.deepEqual(await counts(),before);
  console.log(JSON.stringify({candidate:'indexed_published_category',matchingCases:cases.length,measuredRequests:samples.length,errors:0,
   p50Ms:Number(samples[Math.ceil(samples.length*.5)-1].toFixed(1)),p95Ms:Number(samples[Math.ceil(samples.length*.95)-1].toFixed(1)),
   maxMs:Number(samples.at(-1).toFixed(1))}));
 }
 if(process.env.COMMERCE_LOAD_STACKED_MIN==='1'){
  assert.ok(mixed,'This experiment requires multiple variants');
  measuring=false;
  const cases=[['کتری','low',1000000,3000000,1,'home'],['کتری','high',null,null,2,null],
   ['','recent',null,null,1,null],['کتری','recent',null,900000,1,'home'],['چراغ','low',null,null,3,'electronics']];
  const readCases=()=>Promise.all(cases.map(args=>runtime.query('SELECT * FROM commerce.public_catalog_page($1,$2,$3,$4,$5,$6,$7)',
   ['benchmark-shop',...args]).then(x=>x.rows)));
  const prior=await readCases();
  const migration=await readFile(new URL('../db/048_public_catalog_category_index.sql',import.meta.url),'utf8');
  const normal=migration.slice(migration.indexOf('CREATE OR REPLACE FUNCTION'),migration.lastIndexOf('COMMIT;'));
  const original=`  SELECT o.id,o.slug,o.title,o.description,o.created_at,min(k.cash_irr) AS price
  FROM candidates o JOIN commerce.skus k ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
  GROUP BY o.id,o.slug,o.title,o.description,o.created_at`;
  assert.ok(normal.includes(original));
  const alternative=`  SELECT o.id,o.slug,o.title,o.description,o.created_at,k.price
  FROM candidates o JOIN LATERAL (
   SELECT v.cash_irr AS price FROM commerce.skus v
   WHERE v.tenant_id=o.tenant_id AND v.store_id=o.store_id AND v.offer_id=o.id AND v.active
   ORDER BY v.cash_irr LIMIT 1
  ) k ON true`;
  await admin.query('CREATE INDEX benchmark_stacked_variant_price ON commerce.skus(tenant_id,store_id,offer_id,cash_irr) WHERE active;'
   +normal.replace(original,alternative));
  await admin.query('ANALYZE commerce.skus');
  assert.deepEqual(await readCases(),prior);
  await search();
  const samples=[];
  for(let wave=0;wave<rounds;wave++)samples.push(...await Promise.all(Array.from({length:concurrency},()=>search())));
  samples.sort((a,b)=>a-b);assert.deepEqual(await counts(),before);
  console.log(JSON.stringify({candidate:'category_with_indexed_active_price',matchingCases:cases.length,measuredRequests:samples.length,errors:0,
   p50Ms:Number(samples[Math.ceil(samples.length*.5)-1].toFixed(1)),p95Ms:Number(samples[Math.ceil(samples.length*.95)-1].toFixed(1)),
   maxMs:Number(samples.at(-1).toFixed(1))}));
 }
 if(process.env.COMMERCE_LOAD_POOL_COMPARE==='1'){
  const shape=[];
  for(const max of [5,8,10,5]){
   const db=new pg.Pool({user:'commerce_runtime',max});
   const app=application(db);
   try{
    app.listen(0,'127.0.0.1');await once(app,'listening');
    const nextUrl=new URL(url);
    nextUrl.port=String(app.address().port);
    await search(nextUrl);
    const samples=[];
    for(let wave=0;wave<rounds;wave++)samples.push(...await Promise.all(Array.from({length:concurrency},()=>search(nextUrl))));
    samples.sort((a,b)=>a-b);
    shape.push({connections:max,requests:samples.length,
     p50Ms:Number(samples[Math.ceil(samples.length*.5)-1].toFixed(1)),
     p95Ms:Number(samples[Math.ceil(samples.length*.95)-1].toFixed(1))});
   }finally{
    if(app.listening)await new Promise(resolve=>app.close(resolve));
    await db.end();
   }
  }
  assert.deepEqual(await counts(),before);
  console.log(JSON.stringify({poolComparison:shape}));
 }
 if(process.env.COMMERCE_LOAD_STEADY==='1'){
  assert.ok(mixed,'Use the multi-variant fixture');
  const profile=[];
  const samplesPerWorker=12;
  for(const [phase,limit] of [['up',10],['up',25],['down',25],['down',10]]){
   await Promise.all(Array.from({length:limit},()=>search()));
   const started=performance.now(),cpuStart=cpuSnapshot();
   const workers=await Promise.all(Array.from({length:limit},async ()=>{
    const observed=[];
    for(let i=0;i<samplesPerWorker;i++)observed.push(await search());
    return observed;
   }));
   const duration=performance.now()-started,cpuEnd=cpuSnapshot(),cpuTotal=cpuEnd.total-cpuStart.total;
   const samples=workers.flat().sort((a,b)=>a-b);
   assert.equal(samples.length,limit*samplesPerWorker);
   const p=q=>roundMs(samples[Math.ceil(samples.length*q)-1]);
   profile.push({phase,concurrency:limit,requests:samples.length,errors:0,requestsPerSec:roundMs(samples.length*1000/duration),
    p50Ms:p(.5),p95Ms:p(.95),p99Ms:p(.99),cpuBusyPercent:cpuTotal>0?roundMs(100*(1-(cpuEnd.idle-cpuStart.idle)/cpuTotal)):null});
  }
  assert.deepEqual(await counts(),before);
  console.log(JSON.stringify({steady:profile,categoryFilter:searchCategory,offersPerStore,workersSubmitNextAfterResponse:true}));
 }
 if(process.env.COMMERCE_LOAD_RAMP==='1'){
  measuring=false;
  const capacity=[];
  const up=[1,5,10,15,25],down=[...up].reverse();
  for(const [direction,levels] of [['up',up],['down',down]]){
   for(const limit of levels){
    await search();
    const samples=[];
    // Use at least 24 observations per level; do not exceed the fixture's pilot concurrency.
    const batches=Math.max(4,Math.ceil(24/limit));
    for(let i=0;i<batches;i++)samples.push(...await Promise.all(Array.from({length:limit},()=>search())));
    samples.sort((a,b)=>a-b);
    capacity.push({direction,concurrency:limit,requests:samples.length,errors:0,
     p95Ms:Number(samples[Math.ceil(samples.length*.95)-1].toFixed(1))});
   }
  }
  assert.deepEqual(await counts(),before);
  console.log(JSON.stringify({capacity,targetP95Ms:300}));
 }
 if(profiling){
  const p95=values=>roundMs([...values].sort((a,b)=>a-b)[Math.ceil(values.length*.95)-1]);
  const profile=[];
  for(const [name,stats] of queryStats){
   profile.push({name,requests:stats.length,
    queueP95Ms:p95(stats.map(r=>r.queue)),queryRoundTripP95Ms:p95(stats.map(r=>r.query)),totalP95Ms:p95(stats.map(r=>r.total))});
  }
  assert.equal(profile.length,3);
  assert.ok(profile.every(x=>x.requests===(scale?completed.length:rounds*concurrency)));
  console.log(JSON.stringify({profile,host}));

 }
 }
}finally{
 if(server.listening)await new Promise(resolve=>server.close(resolve));
 await runtime.end();await admin.end();
}
