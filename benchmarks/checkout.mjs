import assert from 'node:assert/strict';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { application } from '../src/server.mjs';
import { token } from '../src/security.mjs';

assert.equal(process.env.COMMERCE_PG_TEST,'1','Run only through the disposable database script');
assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
assert.equal(process.env.PGDATABASE,'commerce');
const searchPressure=process.env.COMMERCE_CHECKOUT_SEARCH_PRESSURE==='1';
const reserveConnections=Number(process.env.COMMERCE_CHECKOUT_RESERVED_CONNECTIONS??0);
assert.ok([0,1,2].includes(reserveConnections),'Select shared five, split one/four or split two/three');
const split=reserveConnections>0;
assert.ok(!split||searchPressure,'Use the same search workload when comparing pools');
const runtimeLimit=split?reserveConnections:5,readLimit=split?5-reserveConnections:0;
const admin=new pg.Pool(),runtime=new pg.Pool({user:'commerce_runtime',max:runtimeLimit});
const reader=split?new pg.Pool({user:'commerce_runtime',max:readLimit}):null;
const allowedRead=new Set(['public_store','public_shop_categories','public_catalog_page']);
const routed={query:(sql,args)=>{
 const name=typeof sql==='string'?sql.match(/commerce[.]([a-z_]+)\(/)?.[1]:null;
 if(reader&&args?.[0]==='read-pressure'&&allowedRead.has(name))return reader.query(sql,args);
 return runtime.query(sql,args);
},connect:()=>runtime.connect()};
const server=application(split?routed:runtime,{localCheckout:true});
const [tenant,store,offer,sku]=Array.from({length:4},()=>randomUUID());
const concurrency=25,stock=12;
const percentile=(values,p)=>Number([...values].sort((a,b)=>a-b)[Math.ceil(values.length*p)-1].toFixed(1));
const balance=async()=> (await admin.query('SELECT on_hand,reserved FROM commerce.stock_balances WHERE sku_id=$1',[sku])).rows[0];
try{
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Checkout benchmark','active')",[tenant]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'checkout-benchmark','فروشگاه تسویهٔ نمونه',true)",[store,tenant]);
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
  VALUES($1,$2,$3,'benchmark-kettle','کتری نمونه','کتری نمونه','published')`,[offer,tenant,store]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
  VALUES($1,$2,$3,$4,'BENCH-CHECKOUT','آبی',180005)`,[sku,tenant,store,offer]);
 await admin.query('INSERT INTO commerce.stock_balances(tenant_id,store_id,sku_id,on_hand) VALUES($1,$2,$3,$4)',[tenant,store,sku,stock]);
 if(searchPressure){
  const [readerTenant,readerStore]=[randomUUID(),randomUUID()];
  await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Search pressure','active')",[readerTenant]);
  await admin.query(`INSERT INTO commerce.stores(id,tenant_id,slug,label,published)
   VALUES($1,$2,'read-pressure','فروشگاه جست‌وجوی نمونه',true)`,[readerStore,readerTenant]);
  await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state,category_id)
   SELECT gen_random_uuid(),$1,$2,'pressure-kettle-'||i,'کتری فهرست '||i,'کتری فهرست '||i,
    CASE WHEN i%20=0 THEN 'draft' ELSE 'published' END,c.id
   FROM generate_series(1,1500) n(i) CROSS JOIN commerce.categories c WHERE c.slug='kitchen-appliances'`,[readerTenant,readerStore]);
  await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr,active)
   SELECT gen_random_uuid(),o.tenant_id,o.store_id,o.id,o.slug||v.suffix,v.label,v.price,v.active
   FROM commerce.offers o CROSS JOIN (VALUES('-blue','آبی',2000000,true),('-navy','سرمه‌ای',2400000,true),('-inactive','ناموجود',500000,false))
    v(suffix,label,price,active) WHERE o.tenant_id=$1`,[readerTenant]);
  await admin.query('ANALYZE commerce.offers');await admin.query('ANALYZE commerce.skus');
 }
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const origin='http://127.0.0.1:'+server.address().port,shop=origin+'/shop/checkout-benchmark';
 for(const path of ['/products/benchmark-kettle','/cart','/checkout']){
  const r=await fetch(shop+path,{redirect:'error',signal:AbortSignal.timeout(5000)});
  assert.equal(r.status,200);await r.text();
 }
 assert.deepEqual(await balance(),{on_hand:stock,reserved:0});
 async function reserve(guest,key){
  const started=performance.now();
  const res=await fetch(origin+'/api/local-checkout/checkout-benchmark/cart',{
   method:'POST',signal:AbortSignal.timeout(5000),redirect:'error',
   headers:{Origin:origin,'Content-Type':'application/json','X-Guest-Token':guest,'Idempotency-Key':key},
   body:JSON.stringify({items:[{product:'benchmark-kettle',skuId:sku,quantity:1,expectedCashIrr:'180005'}]})});
  const data=await res.json();
  return {guest,key,status:res.status,data,ms:performance.now()-started};
 }
 const searchPath='/shop/read-pressure?'+new URLSearchParams({q:'کتری',cat:'home',sort:'low',min:'100000',max:'300000'});
 let activeSearch=0;
 async function search(){
  activeSearch++;
  const start=performance.now();
  try{
   const r=await fetch(origin+searchPath,{redirect:'error',signal:AbortSignal.timeout(7000)});
   assert.equal(r.status,200);
   const html=await r.text();
   assert.match(html,/۲۰۰٬۰۰۰ تومان/);
   assert.doesNotMatch(html,/benchmark-kettle|کتری نمونه/);
   const ids=[...html.matchAll(/href="\/shop\/read-pressure\/products\/pressure-kettle-(\d+)"/g)].map(x=>Number(x[1]));
   assert.equal(ids.length,24);
   assert.ok(ids.every(id=>id%20!==0));
   return performance.now()-start;
  }finally{activeSearch--;}
 }
 async function ready(){
  const start=performance.now();
  const r=await fetch(origin+'/health/ready',{redirect:'error',signal:AbortSignal.timeout(7000)});
  assert.equal(r.status,200);assert.deepEqual(await r.json(),{status:'ready'});
  return performance.now()-start;
 }
 if(searchPressure){
  const sockets=await Promise.all([...Array.from({length:runtimeLimit},()=>runtime.connect()),
   ...(reader?Array.from({length:readLimit},()=>reader.connect()):[])]);
  for(const socket of sockets)socket.release();
  await search();
 }
 const reads=searchPressure?Promise.all(Array.from({length:25},async()=>{
  const results=[];
  for(let i=0;i<8;i++)results.push(await search());
  return results;
 })):Promise.resolve([]);
 assert.equal(activeSearch,searchPressure?25:0);
 const writes=Promise.all(Array.from({length:concurrency},()=>reserve(token(),randomUUID())));
 const probes=Promise.all(Array.from({length:4},async(_,i)=>{
  if(i)await new Promise(r=>setTimeout(r,100*i));
  return ready();
 }));
 const [attempts,readWorkers,readiness]=await Promise.all([writes,reads,probes]);
 const readsMs=readWorkers.flat();
 const successes=attempts.filter(x=>x.status===201),denials=attempts.filter(x=>x.status===409);
 assert.equal(successes.length,stock);assert.equal(denials.length,concurrency-stock);
 assert.ok(denials.every(x=>x.data.code==='checkout_unavailable'));
 const ids=new Set(successes.map(x=>x.data.id));
 assert.equal(ids.size,stock);
 for(const {data} of successes){
  assert.equal(data.paymentEnabled,false);assert.equal(data.totalIrr,'180005');
  const duration=Date.parse(data.expiresAt)-Date.parse(data.serverTime);
  assert.ok(duration>895000&&duration<=900000);
 }
 const prior=successes[0],replay=await reserve(prior.guest,prior.key);
 assert.equal(replay.status,200);assert.equal(replay.data.id,prior.data.id);
 assert.equal(replay.data.expiresAt,prior.data.expiresAt);
 assert.deepEqual(await balance(),{on_hand:stock,reserved:stock});
 const {rows:[counts]}=await admin.query(`SELECT
  (SELECT count(*)::int FROM commerce.checkout_drafts WHERE tenant_id=$1) AS drafts,
  (SELECT count(*)::int FROM commerce.local_orders WHERE tenant_id=$1) AS orders,
  (SELECT count(*)::int FROM commerce.local_payment_exercise_attempts) AS payment_exercises,
  (SELECT count(*)::int FROM commerce.checkout_drafts WHERE tenant_id<>$1) AS other_drafts`,[tenant]);
 assert.deepEqual(counts,{drafts:stock,orders:0,payment_exercises:0,other_drafts:0});
 assert.equal(readsMs.length,searchPressure?200:0);
 const timings=attempts.map(x=>x.ms);
 console.log(JSON.stringify({concurrency,stock,reserved:successes.length,soldOut:denials.length,unexpected:0,replayed:true,
  orders:0,paymentEnabled:false,searchPressure,connections:split?{reserveAndReady:runtimeLimit,search:readLimit}:{shared:5},searches:readsMs.length,searchP95Ms:readsMs.length?percentile(readsMs,.95):null,
  readinessProbes:readiness.length,readinessMaxMs:percentile(readiness,1),
  p50Ms:percentile(timings,.5),p95Ms:percentile(timings,.95),maxMs:percentile(timings,1),targetP95Ms:500}));
}finally{
 if(server.listening)await new Promise(resolve=>server.close(resolve));
 if(reader)await reader.end();
 await runtime.end();await admin.end();
}
