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
const admin=new pg.Pool(),runtime=new pg.Pool({user:'commerce_runtime',max:5});
const server=application(runtime,{localCheckout:true});
const [tenant,store,offer,sku]=Array.from({length:4},()=>randomUUID());
const concurrency=25,stock=12;
const balance=async()=> (await admin.query('SELECT on_hand,reserved FROM commerce.stock_balances WHERE sku_id=$1',[sku])).rows[0];
try{
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Checkout benchmark','active')",[tenant]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'checkout-benchmark','فروشگاه تسویهٔ نمونه',true)",[store,tenant]);
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
  VALUES($1,$2,$3,'benchmark-kettle','کتری نمونه','کتری نمونه','published')`,[offer,tenant,store]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
  VALUES($1,$2,$3,$4,'BENCH-CHECKOUT','آبی',180005)`,[sku,tenant,store,offer]);
 await admin.query('INSERT INTO commerce.stock_balances(tenant_id,store_id,sku_id,on_hand) VALUES($1,$2,$3,$4)',[tenant,store,sku,stock]);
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
 const attempts=await Promise.all(Array.from({length:concurrency},()=>reserve(token(),randomUUID())));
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
  (SELECT count(*)::int FROM commerce.local_orders WHERE tenant_id=$1) AS orders`,[tenant]);
 assert.deepEqual(counts,{drafts:stock,orders:0});
 const timings=attempts.map(x=>x.ms).sort((a,b)=>a-b);
 const percentile=p=>Number(timings[Math.ceil(timings.length*p)-1].toFixed(1));
 console.log(JSON.stringify({concurrency,stock,reserved:successes.length,soldOut:denials.length,unexpected:0,replayed:true,
  orders:0,paymentEnabled:false,p50Ms:percentile(.5),p95Ms:percentile(.95),maxMs:percentile(1),targetP95Ms:500}));
}finally{
 if(server.listening)await new Promise(resolve=>server.close(resolve));
 await runtime.end();await admin.end();
}
