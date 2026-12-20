import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { application } from '../src/server.mjs';
import pg from 'pg';
import { makeCart } from '../src/checkout.mjs';
import { registerLocalOrder } from '../src/local-orders.mjs';
import { hashPassword, token } from '../src/security.mjs';
import { storedPaymentExercise } from '../src/stored-payment-exercise.mjs';

test('payment exercises persist across DB connections and reconcile independently of orders and money',
 {skip:process.env.COMMERCE_PG_TEST!=='1'},async(t)=>{
 const admin=new pg.Pool(), pool=new pg.Pool({user:'commerce_runtime'}), reopened=new pg.Pool({user:'commerce_runtime'});
 t.after(async()=>{await pool.end();await reopened.end();await admin.end();});
 const [tenant,store,offer,sku,actor,sales,otherTenant,otherStore,outsider]=Array.from({length:9},()=>randomUUID());
 const slug='test-payment-exercise-db',product='sample-exercise-item',password='Local exercise history fixture 9284';
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Exercise A','active'),($2,'Exercise B','active')",[tenant,otherTenant]);
 await admin.query(`INSERT INTO commerce.stores(id,tenant_id,slug,label,published)
  VALUES($1,$2,$3,'تمرین پرداخت',true),($4,$5,'test-payment-exercise-other','Other',true)`,[store,tenant,slug,otherStore,otherTenant]);
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
  VALUES($1,$2,$3,$4,'نمونه','نمونه','published')`,[offer,tenant,store,product]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
  VALUES($1,$2,$3,$4,'DB-PAY-1','نمونه',120000)`,[sku,tenant,store,offer]);
 await admin.query('INSERT INTO commerce.stock_balances(tenant_id,store_id,sku_id,on_hand) VALUES($1,$2,$3,6)',[tenant,store,sku]);
 await admin.query("INSERT INTO commerce.local_shipping_methods(tenant_id,store_id,method,cash_irr) VALUES($1,$2,'seller_delivery',450000)",[tenant,store]);
 await admin.query(`INSERT INTO commerce.identities(id,email,password_hash) VALUES
  ($1,'db-exercise-owner@example.test',$4),($2,'db-exercise-sales@example.test',$4),($3,'db-exercise-other@example.test',$4)`,[actor,sales,outsider,await hashPassword(password)]);
 await admin.query(`INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role) VALUES
  (gen_random_uuid(),$1,$2,NULL,'owner'),(gen_random_uuid(),$3,$2,$4,'sales'),(gen_random_uuid(),$5,$6,NULL,'owner')`,[actor,tenant,sales,store,outsider,otherTenant]);
 const scope={actor,tenant,store};
 const args=orderId=>({orderId,requestId:randomUUID(),fixtureMerchant:'fixture-sarv',unit:'IRT'});
 async function draftOrder(shipping={method:'seller_delivery',cashIrr:'450000'}){
  const guest=token();
  const hold=await makeCart(pool,slug,guest,randomUUID(),{
   items:[{product,quantity:1,expectedCashIrr:'120000'}],...(shipping?{shipping}:{})
  });
  return registerLocalOrder(pool,slug,guest,hold.id);
 }
 const order=await draftOrder(), input=args(order.id);
 const {rows:[stockBefore]}=await admin.query('SELECT on_hand,reserved FROM commerce.stock_balances WHERE sku_id=$1',[sku]);
 let reads=0,mode='mismatch';
 const fixture=async expected=>{
  reads++;
  assert.equal(expected.amountUnits,'57000');
  return {status:'verified',attemptId:expected.id,fixtureMerchant:expected.fixtureMerchant,
   amountUnits:mode==='mismatch'?'57001':expected.amountUnits,unit:expected.unit};
 };
 const worker=storedPaymentExercise(pool,{verifyFixture:fixture});
 const secondWorker=storedPaymentExercise(reopened,{verifyFixture:fixture});
 const [first,replay]=await Promise.all([worker.start(scope,input),secondWorker.start(scope,input)]);
 assert.deepEqual(first,replay);
 assert.equal(first.amountIrr,'570000');assert.equal(first.state,'awaiting_verification');
 await assert.rejects(worker.start(scope,{...input,requestId:randomUUID()}),{code:'order_already_attempted'});
 await assert.rejects(worker.start(scope,{...input,fixtureMerchant:'fixture-other'}),{code:'idempotency_conflict'});
 await assert.rejects(worker.start({...scope,actor:sales},input),{code:'missing'});
 await assert.rejects(secondWorker.verify({actor:outsider,tenant:otherTenant,store:otherStore},first.id),{code:'missing'});
 await assert.rejects(worker.verify({...scope,actor:sales},first.id),{code:'missing'});
 assert.equal((await pool.query('SELECT id FROM commerce.local_payment_exercise_attempts')).rowCount,0);
 const review=await secondWorker.verify(scope,first.id);
 assert.deepEqual({state:review.state,reason:review.reason},{state:'needs_reconciliation',reason:'evidence_mismatch'});
 mode='correct';
 const positive=await Promise.all([worker.verify(scope,first.id),secondWorker.verify(scope,first.id)]);
 assert.equal(reads,2);assert.deepEqual(positive[0],positive[1]);
 assert.equal(positive[0].state,'simulated_verified');assert.equal(positive[0].moneyReceived,false);
 assert.equal((await secondWorker.start(scope,input)).state,'simulated_verified');
 assert.deepEqual((await admin.query('SELECT on_hand,reserved FROM commerce.stock_balances WHERE sku_id=$1',[sku])).rows,[stockBefore]);
 assert.deepEqual((await admin.query('SELECT payment_state FROM commerce.local_orders WHERE id=$1',[order.id])).rows,[{payment_state:'disabled'}]);

 const lateOrder=await draftOrder(),late=await worker.start(scope,args(lateOrder.id));
 await admin.query("UPDATE commerce.local_orders SET hold_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[lateOrder.id]);
 assert.equal((await secondWorker.verify(scope,late.id)).reason,'hold_expired');
 await admin.query("UPDATE commerce.local_shipping_methods SET enabled=false WHERE store_id=$1",[store]);
 const unknown=await draftOrder(null);
 await assert.rejects(worker.start(scope,args(unknown.id)),{code:'total_unknown'});
 assert.equal((await admin.query('SELECT count(*)::int AS n FROM commerce.local_payment_exercise_attempts WHERE store_id=$1',[store])).rows[0].n,2);
 await t.test('only authorized sellers can read payment exercise history, which never presents revenue',async()=>{
  const server=application(pool,{localCheckout:true,warn:e=>t.diagnostic(e)});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try{
   const addr='http://127.0.0.1:'+server.address().port;
   const path=(tenantId=tenant,storeId=store)=>'/api/tenants/'+tenantId+'/stores/'+storeId+'/payment-exercises';
   const headers={Origin:addr,'Content-Type':'application/json'};
   const login=async email=>{
    const r=await fetch(addr+'/api/session',{method:'POST',headers,body:JSON.stringify({email,password})});
    assert.equal(r.status,201);return r.headers.get('set-cookie').split(';')[0];
   };
   const ownerCookie=await login('db-exercise-owner@example.test');
   const salesCookie=await login('db-exercise-sales@example.test'),outsideCookie=await login('db-exercise-other@example.test');
   const read=(Cookie,relative=path())=>fetch(addr+relative,{headers:Cookie?{Cookie}:{}});
   assert.equal((await read()).status,401);
   assert.equal((await read(salesCookie)).status,404);
   assert.equal((await read(outsideCookie)).status,404);
   assert.deepEqual(await (await read(outsideCookie,path(otherTenant,otherStore))).json(),[]);
   const response=await read(ownerCookie);
   assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
   const history=await response.json();
   assert.deepEqual(history.map(r=>r.state),['needs_reconciliation','simulated_verified']);
   assert.ok(history.every(r=>r.simulation===true&&r.moneyReceived===false&&r.amountIrr==='570000'));
   assert.deepEqual(Object.keys(history[0]).sort(),['amountIrr','id','moneyReceived','orderId','providerUnit','reason','simulation','state','updatedAt']);
   assert.equal((await fetch(addr+path(),{method:'POST',headers:{...headers,Cookie:ownerCookie},body:'{}'})).status,404);
   assert.equal((await read(ownerCookie,path().replace('payment-exercises','payment-exercise-runner'))).status,404);
   if(process.env.COMMERCE_BROWSER_TEST==='1'){
    const {chromium}=await import('playwright-core');
    const browser=await chromium.launch();
    try{
     const page=await browser.newPage({viewport:{width:390,height:844}});
     page.setDefaultTimeout(10000);await page.goto(addr+'/seller');
     await page.locator('#email').fill('db-exercise-owner@example.test');
     await page.locator('#password').fill(password);
     await page.locator('#login button').click();
     const panel=page.locator('#paymentReadiness');
     await panel.locator('summary').click();
     await panel.getByRole('heading',{name:'سوابق تمرین پرداخت',exact:true}).waitFor();
     assert.equal(await panel.locator('#paymentExerciseRows li').count(),2);
     await panel.getByText(/تأیید آزمایشی، بدون دریافت وجه/).waitFor();
     await panel.getByText(/نیازمند بررسی.*مهلت رزرو تمام شده بود/).waitFor();
     assert.equal(await panel.locator('form:visible,input:visible,button:visible').count(),0);
     assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    }finally{await browser.close();}
   }
  }finally{await new Promise(resolve=>server.close(resolve));}
 });

 await t.test('preview-only run completes one exercise and never charges or dispatches',async()=>{
  await admin.query("UPDATE commerce.local_shipping_methods SET enabled=true WHERE store_id=$1",[store]);
  const apiOrder=await draftOrder(),browserOrder=await draftOrder(),unknownOrder=await draftOrder();
  const stock=async()=>((await admin.query('SELECT on_hand,reserved FROM commerce.stock_balances WHERE sku_id=$1',[sku])).rows[0]);
  const stockBefore=await stock();
  const server=application(pool,{localCheckout:true,paymentExerciseEnabled:true,warn:e=>t.diagnostic(e)});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try{
   const addr='http://127.0.0.1:'+server.address().port;
   const path='/api/tenants/'+tenant+'/stores/'+store+'/payment-exercise-runner';
   const headers={Origin:addr,'Content-Type':'application/json'};
   const login=async email=>{
    const r=await fetch(addr+'/api/session',{method:'POST',headers,body:JSON.stringify({email,password})});
    assert.equal(r.status,201);return r.headers.get('set-cookie').split(';')[0];
   };
   const ownerCookie=await login('db-exercise-owner@example.test');
   const salesCookie=await login('db-exercise-sales@example.test'),outsideCookie=await login('db-exercise-other@example.test');
   const options=Cookie=>fetch(addr+path,{headers:Cookie?{Cookie}:{}});
   const send=(Cookie,payload)=>fetch(addr+path,{method:'POST',
    headers:{...headers,...(Cookie?{Cookie}:{})},body:JSON.stringify(payload)});
   assert.equal((await options()).status,401);
   assert.equal((await options(salesCookie)).status,404);
   assert.equal((await send(outsideCookie,{orderId:apiOrder.id})).status,404);
   assert.equal((await send(ownerCookie,{orderId:apiOrder.id,amountIrr:'1'})).status,422);
   const before=await (await options(ownerCookie)).json();
   assert.deepEqual(new Set(before.map(x=>x.id)),new Set([apiOrder.id,browserOrder.id,unknownOrder.id]));
   const result=await Promise.all([send(ownerCookie,{orderId:apiOrder.id}),send(ownerCookie,{orderId:apiOrder.id})]);
   assert.deepEqual(result.map(x=>x.status),[200,200]);
   const rows=await Promise.all(result.map(x=>x.json()));
   assert.deepEqual(rows[0],rows[1]);assert.equal(rows[0].state,'simulated_verified');assert.equal(rows[0].moneyReceived,false);
   assert.equal((await send(ownerCookie,{orderId:apiOrder.id,scenario:'decline'})).status,409);
   assert.equal((await send(ownerCookie,{orderId:unknownOrder.id,scenario:'other'})).status,422);
   const unknownResult=await (await send(ownerCookie,{orderId:unknownOrder.id,scenario:'unknown'})).json();
   assert.equal(unknownResult.state,'needs_reconciliation');
   assert.equal(unknownResult.reason,'provider_status_unknown');
   assert.equal(unknownResult.moneyReceived,false);
   assert.deepEqual(await (await send(ownerCookie,{orderId:unknownOrder.id,scenario:'unknown'})).json(),unknownResult);
   const after=await (await options(ownerCookie)).json();
   assert.deepEqual(after.map(x=>x.id),[browserOrder.id]);
   if(process.env.COMMERCE_BROWSER_TEST==='1'){
    const {chromium}=await import('playwright-core');
    const browser=await chromium.launch();
    try{
     const page=await browser.newPage({viewport:{width:390,height:844}});
     page.setDefaultTimeout(10000);await page.goto(addr+'/seller');
     await page.locator('#email').fill('db-exercise-owner@example.test');
     await page.locator('#password').fill(password);
     await page.locator('#login button').click();
     const panel=page.locator('#paymentReadiness');
     await panel.locator('summary').click();
     await panel.getByLabel('سفارش آزمایشی',{exact:true}).selectOption(browserOrder.id);
     await panel.getByLabel('نتیجهٔ شبیه‌سازی',{exact:true}).selectOption('decline');
     await panel.getByRole('button',{name:'اجرای تمرین پرداخت',exact:true}).click();
     await panel.getByText('رد آزمایشی ثبت شد. هیچ وجهی دریافت نشد.',{exact:true}).waitFor();
     await panel.locator('#paymentExerciseRows').getByText(browserOrder.id,{exact:true}).waitFor();
     await panel.locator('#paymentExerciseRows li').filter({hasText:browserOrder.id}).filter({hasText:'رد آزمایشی'}).waitFor();
     await panel.getByRole('button',{name:'اجرای تمرین پرداخت',exact:true}).waitFor({state:'hidden'});
    }finally{await browser.close();}
   }
   assert.deepEqual(await stock(),stockBefore);
   const payments=await admin.query('SELECT DISTINCT payment_state FROM commerce.local_orders WHERE store_id=$1',[store]);
   assert.deepEqual(payments.rows,[{payment_state:'disabled'}]);
  }finally{await new Promise(resolve=>server.close(resolve));}
 });

});
