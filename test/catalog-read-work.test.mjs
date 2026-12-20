import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { catalogReadWork } from '../src/catalog-read-work.mjs';

const response=()=>Object.assign(new EventEmitter(),{
 destroyed:false,
 close(){this.destroyed=true;this.emit('close');}
});
function deferred(){
 let resolve,reject;
 const wish=new Promise((a,b)=>{resolve=a;reject=b;});
 return {wish,resolve,reject};
}
test('a disconnected listing retains its exclusive client until cancellation replies',async()=>{
 const res=response(),answer=deferred(),signal=deferred(),released=[],cancelled=[];
 const c={processID:41,query:()=>answer.wish,release:e=>released.push(e)};
 const scope=catalogReadWork({connect:async()=>c},res,id=>{cancelled.push(id);return signal.wish;});
 const task=scope.pool.query('SELECT test');
 await Promise.resolve();
 res.close();
 await Promise.resolve();
 assert.deepEqual(cancelled,[41]);
 answer.resolve({rows:[]});
 await Promise.resolve();
 assert.deepEqual(released,[]);
 signal.resolve();
 await task;await scope.drain();
 assert.deepEqual(released,[true]);
 assert.equal(res.listenerCount('close'),0);
});

test('a query waiting for a client never starts if its listing has already disconnected',async()=>{
 const res=response(),borrow=deferred(),calls=[];
 const c={processID:42,query:()=>calls.push('query'),release:()=>calls.push('release')};
 const scope=catalogReadWork({connect:()=>borrow.wish},res,()=>calls.push('cancel'));
 const task=scope.pool.query('SELECT test');
 res.close();
 borrow.resolve(c);
 await assert.rejects(task,/response closed/);
 await scope.drain();
 assert.deepEqual(calls,['release']);
});

test('abandoning a listing cancels only its database read, then checkout succeeds', {skip:process.env.COMMERCE_PG_TEST!=='1',timeout:30000},async t=>{
 const [{default:pg},{get},{once},{randomUUID},{application},{catalogAdmission},{token}]=await Promise.all([
  import('pg'),import('node:http'),import('node:events'),import('node:crypto'),import('../src/server.mjs'),
  import('../src/catalog-admission.mjs'),import('../src/security.mjs')
 ]);
 const admin=new pg.Pool(),main=new pg.Pool({user:'commerce_runtime',max:1}),control=new pg.Pool({user:'commerce_runtime',max:1});
 const [tenant,store,offer,sku]=Array.from({length:4},()=>randomUUID());
 const started=deferred(),settled=deferred(),signals=[];
 const pool={query:(...args)=>main.query(...args),connect:async()=>{
  const client=await main.connect();
  return {processID:client.processID,release:err=>client.release(err),query:(sql,args)=>{
   if(sql.startsWith('SELECT * FROM commerce.public_catalog_page(')&&args[1]==='slow-fixture'){
    const task=client.query('SELECT pg_sleep(15)');
    started.resolve(client.processID);
    task.then(()=>settled.resolve('completed'),error=>settled.resolve(error.code));
    return task;
   }
   return client.query(sql,args);
  }};
 }};
 const server=application(pool,{localCheckout:true,warn:()=>{},reuseListingClient:true,listingAdmission:catalogAdmission({activeLimit:1,waitingLimit:1,waitMs:1000}),
  cancelListingQuery:async pid=>{
   const {rows:[row]}=await control.query('SELECT pg_catalog.pg_cancel_backend($1) AS cancelled',[pid]);
   assert.equal(row.cancelled,true);signals.push(pid);
  }});
 t.after(async()=>{
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  await Promise.all([admin.end(),main.end(),control.end()]);
 });
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Read cancel fixture','active')",[tenant]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'cancel-test-shop','فروشگاه آزمایشی',true)",[store,tenant]);
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
  VALUES($1,$2,$3,'cancel-test-kettle','کتری نمونه','کتری نمونه','published')`,[offer,tenant,store]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
  VALUES($1,$2,$3,$4,'CANCEL-FIXTURE','آبی',60000)`,[sku,tenant,store,offer]);
 await admin.query('INSERT INTO commerce.stock_balances(tenant_id,store_id,sku_id,on_hand) VALUES($1,$2,$3,1)',[tenant,store,sku]);
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const origin='http://127.0.0.1:'+server.address().port;
 const interrupted=get(origin+'/shop/cancel-test-shop?q=slow-fixture',r=>r.resume());
 interrupted.on('error',()=>{});
 const pid=await started.wish;
 let active=false;
 for(let i=0;i<60&&!active;i++){
  const {rows:[row]}=await admin.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND state='active' AND query='SELECT pg_sleep(15)') AS active",[pid]);
  active=row.active;
  if(!active)await sleep(20);
 }
 assert.equal(active,true);
 interrupted.destroy();
 const response=await fetch(origin+'/api/local-checkout/cancel-test-shop/cart',{
  method:'POST',signal:AbortSignal.timeout(7000),
  headers:{Origin:origin,'Content-Type':'application/json','X-Guest-Token':token(),'Idempotency-Key':randomUUID()},
  body:JSON.stringify({items:[{product:'cancel-test-kettle',skuId:sku,quantity:1,expectedCashIrr:'60000'}]})
 });
 assert.equal(await settled.wish,'57014');
 assert.deepEqual(signals,[pid]);
 assert.equal(response.status,201);
 const hold=await response.json();
 assert.equal(hold.paymentEnabled,false);
 assert.equal(hold.totalIrr,'60000');
 const {rows:[balance]}=await admin.query('SELECT on_hand,reserved FROM commerce.stock_balances WHERE sku_id=$1',[sku]);
 assert.deepEqual(balance,{on_hand:1,reserved:1});
 const {rows:[backend]}=await main.query('SELECT pg_backend_pid() AS pid');
 assert.equal(backend.pid,pid);
 const healthy=await fetch(origin+'/health/ready');assert.equal(healthy.status,200);await healthy.text();
 const normal=await fetch(origin+'/shop/cancel-test-shop');assert.equal(normal.status,200);
 assert.match(await normal.text(),/کتری نمونه/);
 assert.equal(signals.length,1);
});

test('two abandoned pages do not cancel the retained read on a shared pool',async()=>{
 const responses=[response(),response(),response()];
 const answers=responses.map(()=>deferred());
 const signals=responses.map(()=>deferred());
 const cancels=[],releases=[];
 let index=0;
 const pool={connect:async()=>{
  const id=index++;
  return {processID:70+id,query:()=>answers[id].wish,release:e=>releases.push([id,e])};
 }};
 const work=responses.map(res=>catalogReadWork(pool,res,pid=>{
  cancels.push(pid);return signals[pid-70].wish;
 }));
 const queries=work.map(w=>w.pool.query('SELECT fixture'));
 await Promise.resolve();
 responses[0].close();responses[2].close();
 await Promise.resolve();
 assert.deepEqual(cancels,[70,72]);
 const valid={rows:[{title:'کتری نمونه'}]};
 answers[1].resolve(valid);
 assert.deepEqual(await queries[1],valid);
 assert.deepEqual(releases,[[1,undefined]]);
 for(const i of [0,2]){
  signals[i].resolve();
  answers[i].resolve({rows:[]});
 }
 await Promise.all(queries);await Promise.all(work.map(w=>w.drain()));
 assert.deepEqual(cancels,[70,72]);
 assert.deepEqual(releases.sort((a,b)=>a[0]-b[0]),[[0,true],[1,undefined],[2,true]]);
});

test('after acknowledged cancellation, successful synchronization permits reuse',async()=>{
 const res=response(),answer=deferred(),signal=deferred(),sync=deferred(),queries=[],released=[];
 const driver={processID:88,query:(sql)=>{
  queries.push(sql);return sql==='SELECT 1'?sync.wish:answer.wish;
 },release:error=>released.push(error)};
 const work=catalogReadWork({connect:async()=>driver},res,()=>signal.wish,{reuseAfterCancel:true});
 const request=work.pool.query('SELECT slow');
 await Promise.resolve();
 res.close();
 answer.reject(Object.assign(new Error('cancelled'),{code:'57014'}));
 await Promise.resolve();
 signal.resolve();
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(queries,['SELECT slow','SELECT 1']);
 assert.deepEqual(released,[]);
 sync.resolve({rows:[{}]});
 await assert.rejects(request,{code:'57014'});
 await work.drain();
 assert.deepEqual(released,[undefined]);
});
