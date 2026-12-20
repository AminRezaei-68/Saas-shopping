import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { poolFromEnv } from '../src/db.mjs';
import { application } from '../src/server.mjs';
import { token } from '../src/security.mjs';

const run=promisify(execFile), root=process.env.COMMERCE_BENCHMARK_CLUSTER;
assert.equal(process.env.COMMERCE_PG_TEST,'1');
assert.match(root??'',/^\/tmp\/commerce-pg\.[A-Za-z0-9]+$/);
assert.equal(await realpath(root),root);
assert.equal(process.env.PGHOST,join(root,'socket'));
assert.equal(process.env.PGDATABASE,'commerce');
const control=join(process.env.PGBIN, 'pg_ctl'), data=join(root,'db');
const adminUser=process.env.PGUSER,admin=new pg.Pool(), warnings=[];
assert.ok(adminUser&&adminUser!=='commerce_runtime');
const [tenant,store,offer,sku]=Array.from({length:4},()=>randomUUID());
try{
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Recovery benchmark','active')",[tenant]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'recovery-shop','فروشگاه بازیابی',true)",[store,tenant]);
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
  VALUES($1,$2,$3,'recovery-item','کالای آزمون بازیابی','کالای آزمون بازیابی','published')`,[offer,tenant,store]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
  VALUES($1,$2,$3,$4,'RECOVERY-CHECK','نمونه',160005)`,[sku,tenant,store,offer]);
 await admin.query('INSERT INTO commerce.stock_balances(tenant_id,store_id,sku_id,on_hand) VALUES($1,$2,$3,2)',[tenant,store,sku]);
}finally{await admin.end();}
process.env.PGUSER='commerce_runtime';
const pool=poolFromEnv({warn:event=>warnings.push(event)});
const server=application(pool,{warn:event=>warnings.push(event),localCheckout:true});
let browser=null;
try{
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const origin='http://127.0.0.1:'+server.address().port;
 const get=async path=>{
  const r=await fetch(origin+path,{redirect:'error',signal:AbortSignal.timeout(7500)});
  return {status:r.status,body:await r.text(),type:r.headers.get('content-type'),retry:r.headers.get('retry-after')};
 };
 const check=async (path,status)=>(assert.equal((await get(path)).status,status));
 const recoveryGuest=token(), recoveryKey=randomUUID();
 const reserve=async(host=origin)=>{
  const r=await fetch(host+'/api/local-checkout/recovery-shop/cart',{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(7500),
   headers:{Origin:host,'Content-Type':'application/json','X-Guest-Token':recoveryGuest,'Idempotency-Key':recoveryKey},
   body:JSON.stringify({items:[{product:'recovery-item',skuId:sku,quantity:1,expectedCashIrr:'160005'}]})});
  return {status:r.status,data:await r.json()};
 };
 await check('/health/live',200);await check('/health/ready',200);
 const before=await get('/shop/recovery-shop/products/recovery-item');
 assert.equal(before.status,200);assert.match(before.body,/کالای آزمون بازیابی/);
 const held=await reserve();
 assert.equal(held.status,201);assert.equal(held.data.paymentEnabled,false);
 assert.equal(held.data.totalIrr,'160005');
 await run(control,['-D',data,'-m','fast','-w','stop'],{timeout:15000});
 await check('/health/live',200);
 const unhealthy=await get('/health/ready');
 assert.equal(unhealthy.status,503);assert.equal(JSON.parse(unhealthy.body).code,'unavailable');
 assert.match(unhealthy.type,/application\/json/);
 const failure=await get('/shop/recovery-shop/products/recovery-item');
 assert.equal(failure.status,503);assert.match(failure.type,/text\/html/);assert.equal(failure.retry,'15');
 assert.match(failure.body,/فروشگاه موقتاً در دسترس نیست/);
 assert.doesNotMatch(failure.body,/postgres|connection|socket|ECONN/i);
 const holdWhileDown=await reserve();
 assert.equal(holdWhileDown.status,503);
 assert.equal(holdWhileDown.data.code,'unavailable');
 assert.doesNotMatch(JSON.stringify(holdWhileDown.data),/postgres|connection|socket|ECONN/i);
 let page=null;
 if(process.env.COMMERCE_BROWSER_TEST==='1'){
  const {chromium}=await import('playwright-core');browser=await chromium.launch();
  page=await browser.newPage({viewport:{width:390,height:844}});
  const shown=await page.goto(origin+'/shop/recovery-shop/products/recovery-item?from=fixture');
  assert.equal(shown.status(),503);assert.equal(await page.locator('html').getAttribute('dir'),'rtl');
  await page.getByRole('heading',{name:'فروشگاه موقتاً در دسترس نیست',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 }

 await run(control,['-D',data,'-l',join(root,'log'),'-o',"-h '' -k "+join(root,'socket')+' -p 5432','-w','start'],{timeout:15000});
 await check('/health/ready',200);
 assert.deepEqual(await get('/shop/recovery-shop/products/recovery-item'),before);
 const replayed=await reserve();
 assert.equal(replayed.status,200);
 assert.equal(replayed.data.id,held.data.id);
 assert.equal(replayed.data.expiresAt,held.data.expiresAt);
 assert.equal(replayed.data.paymentEnabled,false);
 const auditor=new pg.Pool({user:adminUser});
 try{
  const {rows:[audit]}=await auditor.query(`SELECT
   (SELECT on_hand FROM commerce.stock_balances WHERE sku_id=$1) AS stock,
   (SELECT reserved FROM commerce.stock_balances WHERE sku_id=$1) AS reserved,
   (SELECT count(*)::int FROM commerce.local_cart_receipts WHERE store_id=$2) AS receipts,
   (SELECT count(*)::int FROM commerce.local_orders WHERE store_id=$2) AS orders,
   (SELECT count(*)::int FROM commerce.local_payment_exercise_attempts WHERE store_id=$2) AS payments`,[sku,store]);
  assert.deepEqual(audit,{stock:2,reserved:1,receipts:1,orders:0,payments:0});
 }finally{await auditor.end();}
 if(page){
  await page.getByRole('link',{name:'تلاش دوباره',exact:true}).click();
  await page.getByRole('heading',{name:'کالای آزمون بازیابی',exact:true}).waitFor();
  assert.match(page.url(),/[?]from=fixture$/);
 }

 // Restore the synthetic cluster snapshot to a second DB, never to the source or preview.
 const restoredName='recovery_restore', dump=join(root,'held-reservation.dump');
 const restoreAdmin=new pg.Pool({user:adminUser,database:restoredName});
 const setup=new pg.Pool({user:adminUser});
 const restoreProcess={timeout:30000,env:{...process.env,PGUSER:adminUser}};
 let restoredRuntime,restoredServer;
 try{
  await setup.query('CREATE DATABASE recovery_restore');
  await run(join(process.env.PGBIN,'pg_dump'),['-Fc','-f',dump,'commerce'],restoreProcess);
  await run(join(process.env.PGBIN,'pg_restore'),['--exit-on-error','-d',restoredName,dump],restoreProcess);
  restoredRuntime=new pg.Pool({user:'commerce_runtime',database:restoredName,max:2});
  restoredServer=application(restoredRuntime,{localCheckout:true,warn:event=>warnings.push(event)});
  restoredServer.listen(0,'127.0.0.1');await once(restoredServer,'listening');
  const secondOrigin='http://127.0.0.1:'+restoredServer.address().port;
  const afterRestore=await reserve(secondOrigin);
  assert.equal(afterRestore.status,200);
  assert.equal(afterRestore.data.id,held.data.id);
  assert.equal(afterRestore.data.expiresAt,held.data.expiresAt);
  assert.equal(afterRestore.data.paymentEnabled,false);
  const {rows:[audit]}=await restoreAdmin.query(`SELECT
   (SELECT on_hand FROM commerce.stock_balances WHERE sku_id=$1) AS stock,
   (SELECT reserved FROM commerce.stock_balances WHERE sku_id=$1) AS reserved,
   (SELECT count(*)::int FROM commerce.local_cart_receipts WHERE store_id=$2) AS receipts,
   (SELECT count(*)::int FROM commerce.local_orders WHERE store_id=$2) AS orders,
   (SELECT count(*)::int FROM commerce.local_payment_exercise_attempts WHERE store_id=$2) AS payments`,[sku,store]);
  assert.deepEqual(audit,{stock:2,reserved:1,receipts:1,orders:0,payments:0});
  await assert.rejects(restoredRuntime.query('SELECT guest_hash FROM commerce.local_cart_receipts'),{code:'42501'});
 }finally{
  if(restoredServer?.listening)await new Promise(resolve=>restoredServer.close(resolve));
  await Promise.all([restoredRuntime?.end(),restoreAdmin.end(),setup.end()]);
 }
 assert.ok(warnings.some(x=>JSON.parse(x).event==='request_failed'));
 assert.ok(warnings.some(x=>x==='{"event":"db_idle_connection_lost"}'));
 assert.ok(warnings.every(event=>/^(?:\{"event":"db_idle_connection_lost"\}|\{"event":"request_failed","requestId":"[0-9a-f-]+"\})$/.test(event)));

 console.log(JSON.stringify({liveWhileDown:200,readinessWhileDown:503,storefrontWhileDown:503,
  readinessRecovered:200,sameProductAfterRestart:true,mobileRetried:Boolean(page),holdWhileDown:503,replayedSameHold:true,
  holdDeadlineUnchanged:true,replayedSameHoldAfterRestore:true,restoredRuntimeCannotReadGuestHash:true,reserved:1,orders:0,payments:0,physicalCluster:'disposable-local'}));
}finally{
 if(browser)await browser.close();
 if(server.listening)await new Promise(resolve=>server.close(resolve));
 await pool.end();
}
