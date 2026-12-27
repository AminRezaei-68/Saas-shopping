import assert from 'node:assert/strict';
import { once } from 'node:events';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { application } from '../src/server.mjs';
import { token } from '../src/security.mjs';
import { catalogAdmission } from '../src/catalog-admission.mjs';
import { toman } from '../src/catalog.mjs';
import { installOrderedPriceSnapshot,snapshotQueries } from './catalog-ordered-price-snapshot.mjs';

assert.equal(process.env.COMMERCE_PG_TEST,'1','Run only through the disposable database script');
assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
assert.equal(process.env.PGDATABASE,'commerce');
const searchPressure=process.env.COMMERCE_CHECKOUT_SEARCH_PRESSURE==='1';
const snapshotTrial=process.env.COMMERCE_CHECKOUT_PRICE_SNAPSHOT??'';
assert.ok(['','existing','synchronized','synchronized-set-store','synchronized-bundled','synchronized-full-bundled','synchronized-projected-categories'].includes(snapshotTrial)&&(!snapshotTrial||searchPressure));
const snapshotEnabled=snapshotTrial.startsWith('synchronized');
const verifyRefresh=process.env.COMMERCE_CHECKOUT_VERIFY_REFRESH==='1';
assert.ok(!verifyRefresh||snapshotEnabled,'Refresh checks need a synchronized benchmark');
const variedPrices=process.env.COMMERCE_CHECKOUT_VARIED_PRICE==='1';
assert.ok(!variedPrices||snapshotTrial,'Varied prices require a pinned price-sort fixture');
const snapshotSort=process.env.COMMERCE_CHECKOUT_SNAPSHOT_SORT??'high';
assert.ok(['high','low'].includes(snapshotSort)&&(!snapshotTrial?snapshotSort==='high':true));
const snapshotPage=snapshotSort==='low'?150:1;
const snapshotNeedle=snapshotSort==='low'?'':'کتری';
const projectedCats=snapshotTrial==='synchronized-projected-categories';
const fullBundle=snapshotTrial==='synchronized-full-bundled'||projectedCats;
const snapshotBundle=snapshotTrial==='synchronized-bundled'||fullBundle;
const readContext=new AsyncLocalStorage();
let snapshotReads=0,bundleReads=0,fullBundleReads=0;
let referenceDisplay=null;
const waitingCategories=[];
const bundleSql=`SELECT
 (SELECT coalesce(jsonb_agg(to_jsonb(c)-'ordinality' ORDER BY c.ordinality),'[]'::jsonb)
  FROM commerce.${projectedCats?'benchmark_snapshot_categories':'public_shop_categories'}($1) WITH ORDINALITY c) AS categories,
 (SELECT coalesce(jsonb_agg((to_jsonb(p)-'ordinality')||jsonb_build_object('cash_irr',p.cash_irr::text) ORDER BY p.ordinality),'[]'::jsonb)
  FROM commerce.benchmark_snapshot_price_${snapshotSort}($1,$2,$3,$4,$5,$6,$7) WITH ORDINALITY p) AS products`;
const distributed=process.env.COMMERCE_CHECKOUT_DISTRIBUTED==='1';
const instrument=process.env.COMMERCE_CHECKOUT_PROFILE==='1';
const sampleLocks=process.env.COMMERCE_CHECKOUT_SAMPLE_LOCKS==='1';
assert.ok(!sampleLocks||instrument,'Measure queue alongside sampled locks');
const reserveStats=[];
let measuringWrites=false;
const reserveConnections=Number(process.env.COMMERCE_CHECKOUT_RESERVED_CONNECTIONS??0);
assert.ok([0,1,2].includes(reserveConnections),'Select shared five, split one/four or split two/three');
const split=reserveConnections>0;
assert.ok(!split||searchPressure,'Use the same search workload when comparing pools');
const runtimeLimit=split?reserveConnections:5,readLimit=split?5-reserveConnections:0;
const admin=new pg.Pool(),runtime=new pg.Pool({user:'commerce_runtime',max:runtimeLimit,application_name:'checkout-fixture-runtime'});
const reader=split?new pg.Pool({user:'commerce_runtime',max:readLimit}):null;
const snapshotPool=reader??runtime;
const allowedRead=new Set(['public_store','public_shop_categories','public_catalog_page']);
let broadReads=0,narrowReads=0;
function noteBroadRead(sql){
 if(typeof sql!=='string')return;
 if(sql.includes('commerce.public_catalog_broad_low_price('))broadReads++;
 if(sql.includes('commerce.public_catalog_narrow_low_price('))narrowReads++;
}
const bundleArgs=['read-pressure',snapshotNeedle,snapshotSort,'1000000','3000000',snapshotPage,null];
const fullBundleSql=bundleSql+`,
 (SELECT to_jsonb(x) FROM (
  SELECT s.slug,s.label,t.preset,t.headline FROM commerce.public_store($1) s
  LEFT JOIN LATERAL commerce.public_store_theme(s.slug) t ON true
 ) x) AS header`;
const routed={query:async(sql,args)=>{
 const name=typeof sql==='string'?sql.match(/commerce[.]([a-z_]+)\(/)?.[1]:null;
 noteBroadRead(sql);
 const context=fullBundle?readContext.getStore():null;
 if(context&&args?.[0]==='read-pressure'){
  if(name==='public_store'&&sql.includes('commerce.public_store_theme(')){
   context.result=(await snapshotPool.query(fullBundleSql,bundleArgs)).rows[0];
   fullBundleReads++;bundleReads++;
   return {rows:context.result.header?[context.result.header]:[]};
  }
  if(context.result&&name==='public_shop_categories')return {rows:context.result.categories};
  if(context.result&&name==='public_catalog_bounded_price'){
   assert.deepEqual(args,bundleArgs);
   snapshotReads++;
   return {rows:context.result.products};
  }
 }
 if(snapshotBundle&&name==='public_shop_categories'&&args?.[0]==='read-pressure'){
  // The unchanged listing launches categories and prices in the same call stack. In
  // the fixture only, join those two reads when both arrive; fall back independently.
  return new Promise((resolve,reject)=>{
   const ticket={resolve,reject};
   waitingCategories.push(ticket);
   queueMicrotask(()=>{
    const i=waitingCategories.indexOf(ticket);
    if(i>=0){waitingCategories.splice(i,1);runtime.query(sql,args).then(resolve,reject);}
   });
  });
 }
 if(snapshotEnabled&&name==='public_catalog_bounded_price'&&args?.[0]==='read-pressure'&&args[2]===snapshotSort&&args[6]===null){
  snapshotReads++;
  const categories=snapshotBundle?waitingCategories.shift():null;
  if(!categories)return snapshotPool.query(snapshotQueries[snapshotSort],args);
  bundleReads++;
  try{
   const {rows:[result]}=await snapshotPool.query(bundleSql,args);
   categories.resolve({rows:result.categories});
   return {rows:result.products};
  }catch(error){categories.reject(error);throw error;}
 }
 if(reader&&args?.[0]==='read-pressure'&&allowedRead.has(name))return reader.query(sql,args);
 if(!instrument||!measuringWrites||name!=='reserve_cart_with_local_shipping')return runtime.query(sql,args);
 const at=performance.now(),client=await runtime.connect(),connected=performance.now();
 let err;
 try{return await client.query(sql,args);}
 catch(error){err=error;throw error;}
 finally{
  reserveStats.push({queue:connected-at,roundTrip:performance.now()-connected});
  client.release(err);
 }
},connect:async()=>{
 const client=await runtime.connect();
 if(!broadPricePreview&&!narrowPricePreview)return client;
 return {processID:client.processID,query:(...args)=>{noteBroadRead(args[0]);return client.query(...args);},
  release:(...args)=>client.release(...args)};
}};
const listingLimit=Number(process.env.COMMERCE_CHECKOUT_LISTING_LIMIT??0);
const listingWaiting=Number(process.env.COMMERCE_CHECKOUT_LISTING_WAITING??25);
assert.ok([0,5,8,12].includes(listingLimit)&&[12,25,28].includes(listingWaiting));
const listingAdmission=listingLimit?catalogAdmission({activeLimit:listingLimit,waitingLimit:listingWaiting,waitMs:1000}):null;
const abandon=process.env.COMMERCE_CHECKOUT_ABANDON==='1';
const cancellation=process.env.COMMERCE_CHECKOUT_CANCEL==='1';
assert.ok(!abandon||searchPressure&&listingAdmission&&!split,'Use the same admission and shared pool for abandonment comparison');
assert.ok(!cancellation||searchPressure&&listingAdmission&&!split,'Compare cancellation against the same admitted shared-pool workload');
const reuseListingClient=process.env.COMMERCE_CHECKOUT_CANCEL_REUSE==='1';
assert.ok(!reuseListingClient||cancellation);
const control=cancellation?new pg.Pool({user:'commerce_runtime',max:1,statement_timeout:1000}):null;
let cancellationSignals=0;
const cancelListingQuery=control?async pid=>{
 const {rows:[row]}=await control.query('SELECT pg_catalog.pg_cancel_backend($1) AS cancelled',[pid]);
 if(row.cancelled)cancellationSignals++;
}:null;
const broadPricePreview=process.env.COMMERCE_CHECKOUT_BROAD_RANGE==='1';
const narrowPricePreview=process.env.COMMERCE_CHECKOUT_NARROW_RANGE==='1';
assert.ok(!(broadPricePreview||narrowPricePreview)||searchPressure&&listingAdmission&&!split);
assert.ok(!broadPricePreview||!narrowPricePreview);
const server=application(split||instrument||broadPricePreview||narrowPricePreview||snapshotTrial?routed:runtime,
 {localCheckout:true,listingAdmission,cancelListingQuery,reuseListingClient,broadPricePreview,narrowPricePreview});
const [tenant,store,offer,sku]=Array.from({length:4},()=>randomUUID());
const concurrency=25,stock=12;
const stagger=process.env.COMMERCE_CHECKOUT_STAGGER==='1';
assert.ok(!stagger||searchPressure&&distributed&&listingAdmission&&!abandon,'Use one stable workload for staggered reservations');
const searchOnly=process.env.COMMERCE_CHECKOUT_SEARCH_ONLY==='1';
assert.ok(!searchOnly||searchPressure&&listingAdmission&&!abandon&&!stagger&&!sampleLocks,'Use the same admitted search workload in the read-only control');
const writeCount=searchOnly?0:concurrency,expectedHolds=searchOnly?0:stock;
const readerOffers=Number(process.env.COMMERCE_CHECKOUT_READER_OFFERS??1500);
assert.ok([1500,5000].includes(readerOffers)&& (searchPressure||readerOffers===1500));
assert.ok(snapshotPage===1||readerOffers===5000);
const searchWorkers=Number(process.env.COMMERCE_CHECKOUT_SEARCH_WORKERS??25);
assert.ok([25,40].includes(searchWorkers));
if(searchWorkers>25)assert.ok(searchPressure&&listingAdmission,'Use the bounded queue for the overload scenario');
const percentile=(values,p)=>values.length?Number([...values].sort((a,b)=>a-b)[Math.ceil(values.length*p)-1].toFixed(1)):null;
const targets=[{tenant,store,offer,sku,shopKey:'checkout-benchmark',product:'benchmark-kettle',stock:distributed?3:12,cash:'180005'}];
if(distributed){
 const [otherTenant,otherStore]=[randomUUID(),randomUUID()];
 for(let i=1;i<4;i++)targets.push({tenant:i<2?tenant:otherTenant,store:i<2?store:otherStore,
  offer:randomUUID(),sku:randomUUID(),shopKey:i<2?'checkout-benchmark':'checkout-benchmark-other',
  product:i%2===0?'benchmark-kettle':'benchmark-other-kettle',stock:3,cash:String(180005+i*100)});
}
// Run before measuring: the public reader must not see an uncommitted price or
// keep a stale minimum after a variant or its store disappears. Fixture only.
async function verifyPriceRefresh(admin,runtime,store,args,source){
 const check=async price=>{
  const reference=(await runtime.query(source,args)).rows;
  assert.equal(reference.find(row=>row.slug==='pressure-kettle-41')?.cash_irr,price);
  assert.deepEqual((await runtime.query(snapshotQueries.high,args)).rows,reference);
 };
 const writer=await admin.connect();
 try{
  const change=async(sql,params)=>{
   const {rowCount}=await writer.query(sql,[store,...params]);
   assert.equal(rowCount,1);
  };
  const price=value=>change("UPDATE commerce.skus SET cash_irr=$2 WHERE store_id=$1 AND code='pressure-kettle-41-blue'",[value]);
  const active=(variant,value)=>change('UPDATE commerce.skus SET active=$3 WHERE store_id=$1 AND code=$2',['pressure-kettle-41-'+variant,value]);
  const publish=value=>change('UPDATE commerce.stores SET published=$2 WHERE id=$1',[value]);
  await writer.query('BEGIN');
  await price(2900000);
  await check('2400000');
  await writer.query('ROLLBACK');
  await check('2400000');
  // Two writers change distinct variants. Confirm real overlap on the same
  // offer instead of relying on timer ordering, then compare the final minimum.
  const other=await admin.connect();
  try{
   await writer.query('BEGIN');
   await price(2900000);
   await other.query("SET lock_timeout='5s'");
   const pending=other.query("UPDATE commerce.skus SET cash_irr=2800000 WHERE store_id=$1 AND code='pressure-kettle-41-navy'",[store])
    .then(result=>({result}),error=>({error}));
   const deadline=performance.now()+3000;
   for(;;){
    const {rows:[{blocked}]}=await admin.query('SELECT $1::int=ANY(pg_blocking_pids($2::int)) AS blocked',[writer.processID,other.processID]);
    if(blocked)break;
    assert.ok(performance.now()<deadline,'Expected overlapping refreshes of one offer');
    await sleep(10);
   }
   await check('2400000');
   await writer.query('COMMIT');
   const {result,error}=await pending;
   if(error)throw error;
   assert.equal(result.rowCount,1);
   await check('2800000');
  }finally{other.release(true);}
  await writer.query('BEGIN');
  await change("UPDATE commerce.skus SET cash_irr=2400000 WHERE store_id=$1 AND code='pressure-kettle-41-navy'",[]);
  await active('navy',false);
  await check('2800000');
  await writer.query('COMMIT');
  await check('2900000');
  await active('blue',false);
  await check(undefined);
  await active('navy',true);
  await check('2400000');
  await publish(false);
  await check(undefined);
  assert.deepEqual((await runtime.query('SELECT * FROM commerce.benchmark_snapshot_categories($1)',[args[0]])).rows,[]);
  await publish(true);
  await writer.query('BEGIN');
  await price(2700000);
  await active('blue',true);
  await writer.query('COMMIT');
  await check('2400000');
 }finally{writer.release(true);}
}
const balance=async id=> (await admin.query('SELECT on_hand,reserved FROM commerce.stock_balances WHERE sku_id=$1',[id])).rows[0];
try{
 const seen=new Set();
 for(const x of targets){
  if(!seen.has(x.store)){
   seen.add(x.store);
   await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Checkout benchmark','active')",[x.tenant]);
   await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,$3,'فروشگاه تسویهٔ نمونه',true)",[x.store,x.tenant,x.shopKey]);
  }
  await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
   VALUES($1,$2,$3,$4,'کتری نمونه','کتری نمونه','published')`,[x.offer,x.tenant,x.store,x.product]);
  await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
   VALUES($1,$2,$3,$4,$5,'آبی',$6)`,[x.sku,x.tenant,x.store,x.offer,x.product,x.cash]);
  await admin.query('INSERT INTO commerce.stock_balances(tenant_id,store_id,sku_id,on_hand) VALUES($1,$2,$3,$4)',[x.tenant,x.store,x.sku,x.stock]);
 }
 if(searchPressure){
  const [readerTenant,readerStore]=[randomUUID(),randomUUID()];
  await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Search pressure','active')",[readerTenant]);
  await admin.query(`INSERT INTO commerce.stores(id,tenant_id,slug,label,published)
   VALUES($1,$2,'read-pressure','فروشگاه جست‌وجوی نمونه',true)`,[readerStore,readerTenant]);
  await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state,category_id)
   SELECT gen_random_uuid(),$1,$2,'pressure-kettle-'||i,'کتری فهرست '||i,'کتری فهرست '||i,
    CASE WHEN i%20=0 THEN 'draft' ELSE 'published' END,c.id
   FROM generate_series(1,$3::int) n(i) JOIN commerce.categories c
   ON c.slug=CASE WHEN NOT $4 OR i%3=0 THEN 'kitchen-appliances' WHEN i%3=1 THEN 'digital-accessories' ELSE 'home' END`,
   [readerTenant,readerStore,readerOffers,variedPrices]);
  await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr,active)
   SELECT gen_random_uuid(),o.tenant_id,o.store_id,o.id,o.slug||v.suffix,v.label,
    CASE WHEN NOT $2 OR NOT v.active OR n.i=41 THEN v.price
     WHEN n.i%11=0 THEN 3300000+(n.i*7919)%50000
     WHEN n.i%13=0 THEN 900000+(n.i*3571)%40000
     WHEN v.suffix='-blue' THEN 1300000+(n.i*7919)%750000
     ELSE 1900000+(n.i*3571)%360000 END,v.active
   FROM commerce.offers o CROSS JOIN (VALUES('-blue','آبی',2000000,true),('-navy','سرمه‌ای',2400000,true),('-inactive','ناموجود',500000,false))
    v(suffix,label,price,active)
   CROSS JOIN LATERAL (SELECT split_part(o.slug,'-',3)::int AS i) n
   WHERE o.tenant_id=$1`,[readerTenant,variedPrices]);
  await admin.query('ANALYZE commerce.offers');await admin.query('ANALYZE commerce.skus');
  if(snapshotEnabled){
   await installOrderedPriceSnapshot(admin);
   await admin.query(await readFile(new URL('./catalog-ordered-price-sync.sql',import.meta.url),'utf8'));
   if(snapshotTrial==='synchronized-set-store'||snapshotBundle)await admin.query(`ALTER POLICY bench_frozen_public_store ON commerce.benchmark_ordered_prices
    USING((tenant_id,store_id) IN (SELECT s.tenant_id,s.id FROM commerce.stores s))`);
  }
  if(snapshotTrial){
   const args=['read-pressure','کتری','high','1000000','3000000',1,null];
   const source='SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)';
   await admin.query("UPDATE commerce.skus SET cash_irr=2700000 WHERE store_id=$1 AND code='pressure-kettle-41-blue'",[readerStore]);
   const expected=(await runtime.query(source,args)).rows;
   assert.equal(expected[0].slug,'pressure-kettle-41');
   assert.equal(expected[0].cash_irr,'2400000');
   if(variedPrices){
    const page=(await runtime.query(source,bundleArgs)).rows.slice(0,24);
    assert.equal(page.length,24);
    assert.ok(new Set(page.map(x=>x.cash_irr)).size>1);
    referenceDisplay={ids:page.map(x=>Number(x.slug.split('-').at(-1))),prices:page.map(x=>toman(x.cash_irr))};
   }
   if(snapshotEnabled)assert.deepEqual((await runtime.query(snapshotQueries.high,args)).rows,expected);
   if(verifyRefresh)await verifyPriceRefresh(admin,runtime,readerStore,args,source);
   if(snapshotBundle){
    const {rows:[result]}=await runtime.query(bundleSql,bundleArgs);
    assert.deepEqual(result.products,(await runtime.query(source,bundleArgs)).rows);
    assert.deepEqual(result.categories,(await runtime.query('SELECT * FROM commerce.public_shop_categories($1)',[args[0]])).rows);
    if(fullBundle){
     const {rows:[full]}=await runtime.query(fullBundleSql,bundleArgs);
     const {rows:[head]}=await runtime.query(`SELECT s.slug,s.label,t.preset,t.headline FROM commerce.public_store($1) s
      LEFT JOIN LATERAL commerce.public_store_theme(s.slug) t ON true`,[args[0]]);
     assert.deepEqual(full.header,head);
     assert.deepEqual(full.categories,result.categories);
     assert.deepEqual(full.products,result.products);
    }
   }
  }
 }
 if(fullBundle)server.prependListener('request',req=>{
  const url=new URL(req.url,'http://127.0.0.1'),p=url.searchParams;
  const match=req.method==='GET'&&url.pathname==='/shop/read-pressure'&&[...p].length===(snapshotPage===1?4:5)&&
   p.get('q')===snapshotNeedle&&p.get('sort')===snapshotSort&&(p.get('p')??'1')===String(snapshotPage)&&
   p.get('min')==='100000'&&p.get('max')==='300000';
  // In the benchmark only, simulate a listing request carrying one response envelope.
  readContext.enterWith(match?{}:null);
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const origin='http://127.0.0.1:'+server.address().port,shop=origin+'/shop/checkout-benchmark';
 for(const path of ['/products/benchmark-kettle','/cart','/checkout']){
  const r=await fetch(shop+path,{redirect:'error',signal:AbortSignal.timeout(5000)});
  assert.equal(r.status,200);await r.text();
 }
 for(const t of targets)assert.deepEqual(await balance(t.sku),{on_hand:t.stock,reserved:0});
 async function reserve(target,guest,key,chosen=target.sku){
  const started=performance.now();
  const res=await fetch(origin+'/api/local-checkout/'+target.shopKey+'/cart',{
   method:'POST',signal:AbortSignal.timeout(5000),redirect:'error',
   headers:{Origin:origin,'Content-Type':'application/json','X-Guest-Token':guest,'Idempotency-Key':key},
   body:JSON.stringify({items:[{product:target.product,skuId:chosen,quantity:1,expectedCashIrr:target.cash}]})});
  const data=await res.json();
  return {target,guest,key,status:res.status,data,ms:performance.now()-started};
 }
 const searchPath='/shop/read-pressure?'+new URLSearchParams({q:snapshotTrial?snapshotNeedle:'کتری',...(snapshotTrial?{sort:snapshotSort,...(snapshotPage>1?{p:String(snapshotPage)}:{})}:{cat:'home',sort:'low'}),min:narrowPricePreview?'199000':'100000',max:narrowPricePreview?'201000':'300000'});
 let activeSearch=0;
 async function search(signal=AbortSignal.timeout(7000)){
  activeSearch++;
  const start=performance.now();
  try{
   const r=await fetch(origin+searchPath,{redirect:'error',signal});
   const html=await r.text();
   if(listingAdmission&&r.status===503){
    assert.equal(r.headers.get('retry-after'),'15');
    assert.match(html,/تلاش دوباره/);
    assert.doesNotMatch(html,/pressure-kettle-|SQL|commerce[.]/);
    return {ms:performance.now()-start,status:503};
   }
   assert.equal(r.status,200);
   if(!variedPrices)assert.match(html,/۲۰۰٬۰۰۰ تومان/);
   assert.doesNotMatch(html,/benchmark-kettle|کتری نمونه/);
   const ids=[...html.matchAll(/href="\/shop\/read-pressure\/products\/pressure-kettle-(\d+)"/g)].map(x=>Number(x[1]));
   assert.equal(ids.length,24);
   assert.ok(ids.every(id=>id%20!==0));
   if(referenceDisplay){
    assert.deepEqual(ids,referenceDisplay.ids);
    assert.deepEqual([...html.matchAll(/<p class="price">([^<]+)<\/p>/g)].map(x=>x[1]),referenceDisplay.prices);
   }
   return {ms:performance.now()-start,status:200};
  }finally{activeSearch--;}
 }
 async function ready(){
  const start=performance.now();
  const r=await fetch(origin+'/health/ready',{redirect:'error',signal:AbortSignal.timeout(7000)});
  assert.equal(r.status,200);assert.deepEqual(await r.json(),{status:'ready'});
  return performance.now()-start;
 }
 if(distributed&&!searchOnly){
  const wrongShop=await reserve(targets[0],token(),randomUUID(),targets[2].sku);
  assert.equal(wrongShop.status,404);
  assert.equal(wrongShop.data.code,'missing');
  for(const t of targets)assert.deepEqual(await balance(t.sku),{on_hand:t.stock,reserved:0});
 }
 if(searchPressure){
  const sockets=await Promise.all([...Array.from({length:runtimeLimit},()=>runtime.connect()),
   ...(reader?Array.from({length:readLimit},()=>reader.connect()):[])]);
  for(const socket of sockets)socket.release();
  await search();
 }
 const plannedAbandon=abandon?12:0;
 const closedPages=Promise.all(Array.from({length:plannedAbandon},async(_,i)=>{
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),25+(i%4)*15);
  try{
   const r=await search(AbortSignal.any([controller.signal,AbortSignal.timeout(7000)]));
   return r.status===200?'finished':'temporary';
  }catch(e){
   if(controller.signal.aborted&&e.name==='AbortError')return 'closed';
   throw e;
  }finally{clearTimeout(timer);}
 }));
 const workloadStart=performance.now();
 let readDurationMs=0;
 const reads=searchPressure?Promise.all(Array.from({length:searchWorkers},async()=>{
  const results=[];
  for(let i=0;i<8;i++){
   const response=await search();
   results.push(response);
   if(searchWorkers>25&&response.status===503)break;
  }
  return results;
 })).then(results=>{readDurationMs=performance.now()-workloadStart;return results;}):Promise.resolve([]);
 assert.equal(activeSearch,searchPressure?searchWorkers+plannedAbandon:0);
 measuringWrites=true;
 const writes=Promise.all(Array.from({length:writeCount},async(_,i)=>{
  const wave=stagger?Math.floor(i/5):0;
  if(wave)await sleep(250*wave);
  const cooperativeReads=activeSearch;
  const result=await reserve(targets[i%targets.length],token(),randomUUID());
  return {...result,wave,cooperativeReads};
 })).finally(()=>{measuringWrites=false;});
 const probes=Promise.all(Array.from({length:4},async(_,i)=>{
  if(i)await sleep((stagger?300:100)*i);
  return ready();
 }));
 async function lockSamples(){
  const samples=[];
  while(measuringWrites){
   const {rows:[row]}=await admin.query(`SELECT count(*)::int AS active,
    count(*) FILTER(WHERE wait_event_type='Lock')::int AS locked
    FROM pg_catalog.pg_stat_activity
    WHERE application_name='checkout-fixture-runtime' AND usename='commerce_runtime'
     AND datname=current_database() AND state='active'
     AND query LIKE 'SELECT commerce.reserve_cart_with_local_shipping(%'`);
   samples.push(row);
   await sleep(10);
  }
  return samples;
 }
 const [attempts,readWorkers,readiness,locks,abandonedPages]=await Promise.all([writes,reads,probes,sampleLocks?lockSamples():[],closedPages]);
 assert.equal(abandonedPages.length,plannedAbandon);
 if(abandon)assert.ok(abandonedPages.some(x=>x==='closed'),'This workload must include disconnects');
 else {
  assert.equal(cancellationSignals,0);
  assert.equal(control?.totalCount??0,0,'The control pool must stay closed when nothing is abandoned');
 }
 if(sampleLocks)assert.ok(locks.length>0&&locks.every(x=>x.locked<=x.active));
 const responses=readWorkers.flat();
 const readsMs=responses.filter(x=>x.status===200).map(x=>x.ms);
 const temporaryRejections=responses.length-readsMs.length;
 const searchRecovered=listingAdmission&&searchPressure?(await search()).status===200:null;
 if(searchRecovered!==null)assert.ok(searchRecovered);
 const successes=attempts.filter(x=>x.status===201),denials=attempts.filter(x=>x.status===409);
 assert.equal(successes.length,expectedHolds);assert.equal(denials.length,writeCount-expectedHolds);
 assert.ok(denials.every(x=>x.data.code==='checkout_unavailable'));
 const ids=new Set(successes.map(x=>x.data.id));
 assert.equal(ids.size,expectedHolds);
 for(const {data,target} of successes){
  assert.equal(data.paymentEnabled,false);assert.equal(data.totalIrr,target.cash);
  const duration=Date.parse(data.expiresAt)-Date.parse(data.serverTime);
  assert.ok(duration>895000&&duration<=900000);
 }
 for(const target of targets){
  if(searchOnly){
   assert.deepEqual(await balance(target.sku),{on_hand:target.stock,reserved:0});
   continue;
  }
  const wins=successes.filter(x=>x.target===target);
  assert.equal(wins.length,target.stock);
  const prior=wins[0],replay=await reserve(target,prior.guest,prior.key);
  assert.equal(replay.status,200);assert.equal(replay.data.id,prior.data.id);
  assert.equal(replay.data.expiresAt,prior.data.expiresAt);
  assert.deepEqual(await balance(target.sku),{on_hand:target.stock,reserved:target.stock});
  const {rows:[{count}]}=await admin.query(`SELECT count(*)::int AS count FROM commerce.checkout_drafts
   WHERE tenant_id=$1 AND store_id=$2 AND sku_id=$3 AND state='held'`,[target.tenant,target.store,target.sku]);
  assert.equal(count,target.stock);
 }
 const {rows:[counts]}=await admin.query(`SELECT
  (SELECT count(*)::int FROM commerce.checkout_drafts) AS drafts,
  (SELECT count(*)::int FROM commerce.local_cart_receipts) AS receipts,
  (SELECT count(*)::int FROM commerce.local_orders) AS orders,
  (SELECT count(*)::int FROM commerce.local_payment_exercise_attempts) AS payment_exercises`);
 assert.deepEqual(counts,{drafts:expectedHolds,receipts:expectedHolds,orders:0,payment_exercises:0});
 if(searchWorkers===25)assert.equal(responses.length,searchPressure?200:0);
 else assert.ok(responses.length>=searchWorkers&&responses.length<=searchWorkers*8&&temporaryRejections>0);
 if(!listingAdmission)assert.equal(temporaryRejections,0);
 assert.ok(!broadPricePreview||broadReads>=readsMs.length);
 assert.ok(!narrowPricePreview||narrowReads>=readsMs.length);
 assert.ok(!snapshotEnabled||snapshotReads>=readsMs.length);
 assert.ok(!snapshotBundle||bundleReads>=readsMs.length);
 assert.ok(!fullBundle||fullBundleReads>=readsMs.length);
 assert.equal(reserveStats.length,instrument?writeCount:0);
 const timings=attempts.map(x=>x.ms);
 const reservationWaves=Array.from({length:searchOnly?0:stagger?5:1},(_,wave)=>{
  const selected=attempts.filter(a=>a.wave===wave);
  if(stagger)assert.ok(selected.every(a=>a.cooperativeReads>0),'Each write wave must overlap search');
  return {wave,requests:selected.length,reserved:selected.filter(x=>x.status===201).length,
   activeSearchAtSubmit:Math.min(...selected.map(x=>x.cooperativeReads)),maxMs:percentile(selected.map(x=>x.ms),1)};
 });
 console.log(JSON.stringify({verifyRefresh,snapshotTrial:snapshotTrial||null,snapshotSort:snapshotTrial?snapshotSort:null,snapshotPage:snapshotTrial?snapshotPage:null,variedPrices,snapshotReads,bundleReads,fullBundleReads,projectedCats,concurrency:writeCount,searchOnly,stock,reserved:successes.length,soldOut:denials.length,unexpected:0,replayed:!searchOnly,
  orders:0,paymentEnabled:false,searchPressure,broadPricePreview,broadReads,narrowPricePreview,narrowReads,skus:targets.length,stores:new Set(targets.map(x=>x.store)).size,
  reserveQueueP95Ms:instrument?percentile(reserveStats.map(x=>x.queue),.95):null,
  reserveSqlRoundTripP95Ms:instrument?percentile(reserveStats.map(x=>x.roundTrip),.95):null,connections:split?{reserveAndReady:runtimeLimit,search:readLimit}:{shared:5},listingLimit,listingWaiting,
  searchWorkers:searchPressure?searchWorkers:0,readerOffers:searchPressure?readerOffers:0,searches:responses.length,temporaryRejections,searchRecovered,searchP95Ms:readsMs.length?percentile(readsMs,.95):null,
  searchSuccessPerSec:readDurationMs>0?Number((readsMs.length*1000/readDurationMs).toFixed(1)):null,
  staggeredReservations:stagger,reservationWaves,
  readinessProbes:readiness.length,readinessMaxMs:percentile(readiness,1),
  cancelledExperiment:cancellation,reuseListingClient,plannedAbandon,abandoned:abandonedPages.filter(x=>x==='closed').length,
  finishedBeforeClose:abandonedPages.filter(x=>x==='finished').length,cancellationSignals,
  lockSamples:sampleLocks?{snapshots:locks.length,withActive:locks.filter(x=>x.active>0).length,
    withLock:locks.filter(x=>x.locked>0).length,maxConcurrentLockWaiters:Math.max(...locks.map(x=>x.locked))}:null,
  p50Ms:percentile(timings,.5),p95Ms:percentile(timings,.95),maxMs:percentile(timings,1),targetP95Ms:500}));
}finally{
 if(server.listening)await new Promise(resolve=>server.close(resolve));
 if(control)await control.end();
 if(reader)await reader.end();
 await runtime.end();await admin.end();
}
