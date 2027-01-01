import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { application } from '../src/server.mjs';
import { expireLocalBatch } from '../src/checkout-expiry.mjs';
import { makeCart } from '../src/checkout.mjs';
import { registerLocalOrder,cancelLocalOrder } from '../src/local-orders.mjs';
import { hashPassword,token } from '../src/security.mjs';

test('atomic store-scoped cart reservations preserve stock, totals and retries', {skip:process.env.COMMERCE_PG_TEST!=='1'},async(t)=>{
 const admin=new pg.Pool(), pool=new pg.Pool({user:'commerce_runtime'});
 const expiry=new pg.Pool({user:'commerce_expiry_worker',max:2});
 t.after(async()=>{await expiry.end();await pool.end();await admin.end()});
 const a=randomUUID(),b=randomUUID(),store=randomUUID(),other=randomUUID(),offerA=randomUUID(),offerB=randomUUID(),offerC=randomUUID();
 const owner=randomUUID(),outsider=randomUUID(),pw='Local order fixture 2581';
 const [skuA,skuB,skuC]=[randomUUID(),randomUUID(),randomUUID()].sort();
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Cart A','active'),($2,'Cart B','active')",[a,b]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'test-cart-a','آزمایش سبد',true),($3,$4,'test-cart-b','آزمایش دوم',true)",[store,a,other,b]);
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
  VALUES($1,$2,$3,'cart-product-a','محصول اول','محصول اول','published'),($4,$2,$3,'cart-product-b','محصول دوم','محصول دوم','published'),($5,$6,$7,'cart-product-c','محصول بیرونی','محصول بیرونی','published')`,[offerA,a,store,offerB,offerC,b,other]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
  VALUES($1,$2,$3,$4,'CART1','نمونه',99005),($5,$2,$3,$6,'CART2','نمونه',129000),($7,$8,$9,$10,'CART3','نمونه',9000)`,[skuA,a,store,offerA,skuB,offerB,skuC,b,other,offerC]);
 await admin.query(`INSERT INTO commerce.stock_balances(tenant_id,store_id,sku_id,on_hand)
  VALUES($1,$2,$3,5),($1,$2,$4,3),($5,$6,$7,3)`,[a,store,skuA,skuB,b,other,skuC]);
 await admin.query("INSERT INTO commerce.identities(id,email,password_hash) VALUES($1,'order-owner@example.test',$3),($2,'order-outsider@example.test',$3)",[owner,outsider,await hashPassword(pw)]);
 await admin.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,role) VALUES($1,$2,$3,'owner'),($4,$5,$6,'owner')",[randomUUID(),owner,a,randomUUID(),outsider,b]);
 const server=application(pool,{localCheckout:true,paymentExerciseEnabled:true,installmentExerciseEnabled:true,warn:e=>t.diagnostic(e)});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const addr='http://127.0.0.1:'+server.address().port;
 const call=(items,key,guest,shop='test-cart-a')=>fetch(addr+'/api/local-checkout/'+shop+'/cart',{method:'POST',
  headers:{Origin:addr,'Content-Type':'application/json','Idempotency-Key':key,'X-Guest-Token':guest},
  body:JSON.stringify({items})});
 const first={product:'cart-product-a',quantity:1,expectedCashIrr:'99005'};
 const second={product:'cart-product-b',quantity:1,expectedCashIrr:'129000'};
 const foreign={product:'cart-product-c',quantity:1,expectedCashIrr:'9000'};
 const guest=token(), key=randomUUID();
 const balances=async()=>(await admin.query('SELECT reserved FROM commerce.stock_balances WHERE sku_id=ANY($1::uuid[]) ORDER BY sku_id',[[skuA,skuB,skuC]])).rows.map(x=>x.reserved);
 assert.equal((await call([first,{...second,quantity:4}],key,guest)).status,409);
 assert.deepEqual(await balances(),[0,0,0]);
 assert.equal((await admin.query('SELECT count(*)::int AS n FROM commerce.checkout_drafts WHERE tenant_id=$1',[a])).rows[0].n,0);
 assert.equal((await call([first,{...second,expectedCashIrr:'42'}],key,guest)).status,409);
 assert.deepEqual(await balances(),[0,0,0]);
 assert.equal((await call([first,foreign],key,guest)).status,404);
 assert.equal((await call([first,first],key,guest)).status,422);
 const responses=await Promise.all([call([first,second],key,guest),call([second,first],key,guest)]);
 assert.deepEqual(responses.map(r=>r.status).sort(),[200,201]);
 const receipts=await Promise.all(responses.map(r=>r.json()));
 assert.equal(receipts[0].id,receipts[1].id);assert.equal(receipts[0].totalIrr,'228005');assert.equal(receipts[0].paymentEnabled,false);
 assert.equal(receipts[0].lines.length,2);
 assert.equal((await call([first],key,guest)).status,409);
 assert.equal((await call([first,second],key,guest,'test-cart-b')).status,404);
 assert.deepEqual(await balances(),[1,1,0]);
 await assert.rejects(pool.query('SELECT guest_hash FROM commerce.local_cart_receipts'),{code:'42501'});
 const raceGuests=[token(),token()];
 const raced=await Promise.all(raceGuests.map(secret=>call([first,{...second,quantity:2}],randomUUID(),secret)));
 assert.deepEqual(raced.map(r=>r.status).sort(),[201,409]);assert.deepEqual(await balances(),[2,3,0]);
 const checkout=(cartId,secret,shop='test-cart-a')=>fetch(addr+'/api/local-checkout/'+shop+'/orders',{
  method:'POST',headers:{Origin:addr,'Content-Type':'application/json','X-Guest-Token':secret},body:JSON.stringify({cartId})});
 await t.test('local order registration is guest scoped, idempotent and unpaid',async(orderTest)=>{
  assert.equal((await checkout(receipts[0].id,token())).status,404);
  assert.equal((await checkout(receipts[0].id,guest,'test-cart-b')).status,404);
  const responses=await Promise.all([checkout(receipts[0].id,guest),checkout(receipts[0].id,guest)]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,201]);
  const orders=await Promise.all(responses.map(r=>r.json()));
  assert.equal(orders[0].id,orders[1].id);
  assert.equal(orders[0].paymentEnabled,false);assert.equal(orders[0].fulfillmentEnabled,false);
  assert.equal(orders[0].goodsSubtotalIrr,'228005');assert.equal(orders[0].items[0].title,'محصول اول');
  assert.deepEqual(await balances(),[2,3,0]);
  const login=async email=>{
   const r=await fetch(addr+'/api/session',{method:'POST',headers:{Origin:addr,'Content-Type':'application/json'},body:JSON.stringify({email,password:pw})});
   assert.equal(r.status,201);return r.headers.get('set-cookie').split(';')[0];
  };
  const path='/api/tenants/'+a+'/stores/'+store+'/local-orders';
  const fetchOrders=async address=>fetch(addr+path,{headers:{Cookie:await login(address)}});
  assert.equal((await fetch(addr+path)).status,401);
  assert.equal((await fetchOrders('order-outsider@example.test')).status,404);
  const read=await fetchOrders('order-owner@example.test');assert.equal(read.status,200);
  const rows=await read.json();assert.equal(rows.length,1);assert.equal(rows[0].payment_state,'disabled');
  assert.equal(Object.hasOwn(rows[0],'cart_id'),false);
  assert.equal((await pool.query('SELECT id FROM commerce.local_orders')).rowCount,0);
  const simulation=(cookie,expectedStep)=>fetch(addr+path+'/'+rows[0].id+'/simulation',{
   method:'POST',headers:{Origin:addr,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({expectedStep})});
  const ownerCookie=await login('order-owner@example.test'), outsiderCookie=await login('order-outsider@example.test');
  const sales=randomUUID();
  await admin.query("INSERT INTO commerce.identities(id,email,password_hash) SELECT $1,'order-sales@example.test',password_hash FROM commerce.identities WHERE id=$2",[sales,owner]);
  await admin.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role) VALUES($1,$2,$3,$4,'sales')",[randomUUID(),sales,a,store]);
  const salesCookie=await login('order-sales@example.test');
  const settingsA='/api/tenants/'+a+'/stores/'+store+'/local-shipping';
  const settingsB='/api/tenants/'+b+'/stores/'+other+'/local-shipping';
  const shipRead=(url,cookie)=>fetch(addr+url,{headers:{Cookie:cookie}});
  const shipWrite=(url,cookie,input)=>fetch(addr+url+'/seller_delivery',{method:'POST',
   headers:{Origin:addr,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(input)});
  assert.equal((await shipRead(settingsA,outsiderCookie)).status,404);
  assert.equal((await shipRead(settingsA,salesCookie)).status,404);
  assert.equal((await shipWrite(settingsA,salesCookie,{enabled:false,cashIrr:'260000',expected:null})).status,404);
  const initial=await (await shipRead(settingsB,outsiderCookie)).json();
  const {cities,...savedDefaults}=initial.find(x=>x.method==='seller_delivery');
  assert.equal(cities.tehran,'تهران');
  assert.deepEqual(savedDefaults,{method:'seller_delivery',cashIrr:null,enabled:false,revision:null,coverage:null,cityRates:{},freeAboveIrr:null,weightPerKgIrr:null,eta:null});
  const badCity=await shipWrite(settingsB,outsiderCookie,{enabled:false,cashIrr:'260000',expected:null,coverage:['unknown']});
  assert.equal(badCity.status,422);
  const badRate=await shipWrite(settingsB,outsiderCookie,{enabled:false,cashIrr:'260000',expected:null,coverage:['tehran'],cityRates:{karaj:'120000'}});
  assert.equal(badRate.status,422);
  const badThreshold=await shipWrite(settingsB,outsiderCookie,{enabled:false,cashIrr:'260000',expected:null,freeAboveIrr:'0'});
  assert.equal(badThreshold.status,422);
  for(const eta of [{minDays:5,maxDays:2},{minDays:1,maxDays:61},{minDays:2},{minDays:'2',maxDays:4}]){
   assert.equal((await shipWrite(settingsB,outsiderCookie,{enabled:false,cashIrr:'260000',expected:null,eta})).status,422);
  }
  assert.equal((await shipWrite(settingsA,salesCookie,{enabled:false,cashIrr:'260000',expected:null,eta:{minDays:2,maxDays:4}})).status,404);
  const configured=await shipWrite(settingsB,outsiderCookie,{enabled:false,cashIrr:'260000',expected:null});
  assert.equal(configured.status,200);
  const version=(await configured.json()).revision;
  const concurrent=await Promise.all(['260015','260025'].map(cashIrr=>shipWrite(settingsB,outsiderCookie,{enabled:false,cashIrr,expected:version})));
  assert.deepEqual(concurrent.map(x=>x.status).sort(),[200,409]);
  assert.equal((await admin.query("SELECT count(*)::int AS n FROM commerce.audit_events WHERE store_id=$1 AND kind='shipping.seller_delivery.updated'",[other])).rows[0].n,2);
  assert.equal((await pool.query("SELECT method FROM commerce.local_shipping_methods")).rowCount,0);
  const returnUrl='/api/local-checkout/test-cart-a/orders/'+orders[0].id+'/return';
  const track=(secret=guest,shop='test-cart-a')=>fetch(addr+'/api/local-checkout/'+shop+'/orders/'+orders[0].id+'/tracking',{headers:{'X-Guest-Token':secret}});
  const expectTrack=async status=>assert.deepEqual(await (await track()).json(),{status,simulation:true});
  await expectTrack('registered');
  assert.equal((await track(token())).status,404);
  assert.equal((await track(guest,'test-cart-b')).status,404);
  const returnAs=(guestSecret=guest,method='GET',url=returnUrl)=>fetch(addr+url,{method,headers:{Origin:addr,'X-Guest-Token':guestSecret}});
  assert.deepEqual(await (await returnAs()).json(),{eligible:false,request:null});
  assert.equal((await returnAs(guest,'POST')).status,409);
  assert.equal((await simulation(outsiderCookie,0)).status,404);
  assert.equal((await simulation(ownerCookie,1)).status,409);
  const once=await Promise.all([simulation(ownerCookie,0),simulation(ownerCookie,0)]);
  assert.deepEqual(once.map(x=>x.status).sort(),[200,201]);
  await expectTrack('preparing');
  await orderTest.test('one stable tracking code is visible only after simulated shipping and to authorized viewers',async()=>{
   const simultaneous=await Promise.all([simulation(ownerCookie,1),simulation(ownerCookie,1)]);
   assert.deepEqual(simultaneous.map(x=>x.status).sort(),[200,201]);
   const shipped=await (await track()).json();
   const trackingCode=shipped.trackingCode;
   assert.match(trackingCode,/^DEMO-[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/);
   assert.deepEqual(shipped,{status:'shipped',simulation:true,trackingCode});
   assert.equal((await track(token())).status,404);
   assert.equal((await track(guest,'test-cart-b')).status,404);
   for(const roleCookie of [ownerCookie,salesCookie]){
    const visible=(await (await fetch(addr+path,{headers:{Cookie:roleCookie}})).json()).find(x=>x.id===orders[0].id);
    assert.equal(visible.simulation_tracking_code,trackingCode);
   }
   assert.equal((await fetch(addr+path,{headers:{Cookie:outsiderCookie}})).status,404);
   assert.equal((await pool.query('SELECT simulation_tracking_code FROM commerce.local_fulfillment_events')).rowCount,0);
   const done=await simulation(ownerCookie,2);assert.equal(done.status,201);
   assert.deepEqual(await done.json(),{simulationStep:3,replayed:false,realShipment:false});
   assert.deepEqual(await (await track()).json(),{status:'delivered',simulation:true,trackingCode});
  });
  assert.equal((await simulation(ownerCookie,0)).status,409);
  assert.deepEqual(await balances(),[2,3,0]);
  assert.equal((await admin.query("SELECT payment_state FROM commerce.local_orders WHERE id=$1",[rows[0].id])).rows[0].payment_state,'disabled');
  const blockedCancel=await returnAs(guest,'POST',returnUrl.replace(/return$/,'cancel'));
  assert.equal(blockedCancel.status,409);assert.equal((await blockedCancel.json()).code,'return_delivered');
  assert.deepEqual(await (await returnAs()).json(),{eligible:true,request:null});
  assert.equal((await returnAs(token(),'POST')).status,404);
  assert.equal((await returnAs(guest,'POST',returnUrl.replace('test-cart-a','test-cart-b'))).status,404);
  const returnsPath=path.replace(/local-orders$/,'local-returns');
  const listReturns=cookie=>fetch(addr+returnsPath,{headers:cookie?{Cookie:cookie}:{}});
  assert.equal((await listReturns()).status,401);
  assert.equal((await listReturns(outsiderCookie)).status,404);
  assert.equal((await listReturns(salesCookie)).status,404);
  const staff=async role=>{
   const actor=randomUUID(),email='order-'+role+'@example.test';
   await admin.query('INSERT INTO commerce.identities(id,email,password_hash) SELECT $1,$2,password_hash FROM commerce.identities WHERE id=$3',[actor,email,owner]);
   await admin.query('INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role) VALUES($1,$2,$3,$4,$5)',[randomUUID(),actor,a,store,role]);
   return login(email);
  };
  const finance=await staff('finance'),stockClerk=await staff('inventory');
  for(const cookie of [finance,stockClerk])assert.equal((await listReturns(cookie)).status,404);
  const beforeReturn=(await admin.query('SELECT on_hand,reserved FROM commerce.stock_balances WHERE tenant_id=$1 ORDER BY sku_id',[a])).rows;
  const created=await Promise.all([returnAs(guest,'POST'),returnAs(guest,'POST')]);
  assert.deepEqual(created.map(x=>x.status).sort(),[200,201]);
  assert.equal((await created[0].json()).request.status,'pending');
  const [entry]=await (await listReturns(ownerCookie)).json();
  assert.equal(entry.decision,null);assert.equal(entry.order_id,orders[0].id);
  assert.equal(Object.hasOwn(entry,'decided_by'),false);
  const decide=(cookie,decision)=>fetch(addr+returnsPath+'/'+entry.id+'/decide',{method:'POST',
   headers:{Origin:addr,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({decision})});
  const receive=cookie=>fetch(addr+returnsPath+'/'+entry.id+'/received',{method:'POST',headers:{Origin:addr,Cookie:cookie}});
  assert.equal((await receive(ownerCookie)).status,409);
  assert.equal((await decide(outsiderCookie,'approved')).status,404);
  assert.equal((await decide(salesCookie,'approved')).status,404);
  // Use a real pending request: a denied action must not decide it or leak its state.
  for(const cookie of [finance,stockClerk]){
   assert.equal((await decide(cookie,'approved')).status,404);
   assert.equal((await receive(cookie)).status,404);
  }
  assert.equal((await (await listReturns(ownerCookie)).json())[0].decision,null);
  const decisions=await Promise.all([decide(ownerCookie,'approved'),decide(ownerCookie,'declined')]);
  assert.deepEqual(decisions.map(x=>x.status).sort(),[200,409]);
  const saved=await decisions.find(x=>x.ok).json();
  assert.deepEqual(await (await decide(ownerCookie,saved.decision)).json(),saved);
  assert.equal((await (await returnAs()).json()).request.status,saved.decision);
  await orderTest.test('return receipt requires prior approval, stays private and never restocks or refunds',async()=>{
   assert.equal((await receive(salesCookie)).status,404);
   for(const cookie of [finance,stockClerk]){
    assert.equal((await listReturns(cookie)).status,404);
    assert.equal((await decide(cookie,saved.decision)).status,404);
    assert.equal((await receive(cookie)).status,404);
   }
   assert.equal((await receive(outsiderCookie)).status,404);
   if(saved.decision==='declined'){
    assert.equal((await receive(ownerCookie)).status,409);
   }else{
    const received=await Promise.all([receive(ownerCookie),receive(ownerCookie)]);
    assert.deepEqual(received.map(x=>x.status).sort(),[200,201]);
    const records=await Promise.all(received.map(x=>x.json()));
    assert.equal(records[0].receivedAt,records[1].receivedAt);
    assert.ok(records.every(x=>x.simulation&&x.stockChanged===false&&x.moneyRefunded===false));
    const guestView=await (await returnAs()).json();
    assert.equal(guestView.request.receivedAt,records[0].receivedAt);
    assert.equal((await returnAs(token())).status,404);
   }
   assert.equal((await pool.query('SELECT return_id FROM commerce.local_return_receipts')).rowCount,0);
  });

  assert.deepEqual(await pool.query('SELECT id FROM commerce.local_returns').then(x=>x.rows),[]);
  await assert.rejects(pool.query('SELECT decided_by FROM commerce.local_returns'),{code:'42501'});
  assert.deepEqual((await admin.query('SELECT on_hand,reserved FROM commerce.stock_balances WHERE tenant_id=$1 ORDER BY sku_id',[a])).rows,beforeReturn);
  assert.deepEqual((await admin.query('SELECT payment_state,cancelled_at FROM commerce.local_orders WHERE id=$1',[orders[0].id])).rows,
   [{payment_state:'disabled',cancelled_at:null}]);
  const reportPath='/api/tenants/'+a+'/stores/'+store+'/overview';
  const getReport=(suffix,cookie)=>fetch(addr+reportPath+suffix,{headers:{Cookie:cookie}});
  await orderTest.test('financial scope: summary is not permission to manage payments, drafts or reviews',async()=>{
   // Enable both offline exercises on the loopback fixture only, so a disabled
   // route cannot masquerade as authorization. Never issue a provider request.
   const root=reportPath.replace('/overview','/'),draft=randomUUID();
   const resource='installment-drafts/'+draft+'/';
   const getRoutes=['payment-readiness','payment-exercises','payment-exercise-runner','installment-drafts','installment-drafts?view=waiting'];
   const quote={cashIrr:'99005',totalIrr:'120000',downIrr:'10000',count:2,stepMonths:1};
   const writes=[
    ['payment-exercise-runner',{orderId:rows[0].id}],
    ['installment-preview',quote],
    ['installment-drafts',{skuId:skuA,requestId:randomUUID(),expectedCashIrr:quote.cashIrr,
     expectedVersion:0,totalIrr:quote.totalIrr,downIrr:quote.downIrr,count:2}],
    [resource+'review',{}],[resource+'review-decision',{decision:'checked'}],
    [resource+'application-exercise',{scenario:'sample_pass'}],[resource+'balance-preview',{amountIrr:'10000'}]
   ];
   const http=(cookie,suffix,payload,base=root)=>fetch(addr+base+suffix,{
    method:payload?'POST':'GET',headers:{Origin:addr,Cookie:cookie,...(payload?{'Content-Type':'application/json'}:{})},
    body:payload?JSON.stringify(payload):undefined
   });
   const hidden=async response=>{
    assert.equal(response.status,404);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(response.headers.get('content-disposition'),null);
    assert.equal((await response.json()).code,'missing');
   };
   for(const route of getRoutes){
    const allowed=await http(ownerCookie,route);
    assert.equal(allowed.status,200,route);await allowed.json();
    for(const cookie of [finance,stockClerk,salesCookie,outsiderCookie])await hidden(await http(cookie,route));
    await hidden(await http(finance,route,undefined,root.replace(a,b).replace(store,other)));
   }
   const snapshot=async()=> (await admin.query(`SELECT
    (SELECT count(*) FROM commerce.local_payment_exercise_attempts WHERE store_id=$1) AS attempts,
    (SELECT count(*) FROM commerce.local_installment_drafts WHERE store_id=$1) AS drafts,
    (SELECT count(*) FROM commerce.audit_events WHERE store_id=$1) AS changes`,[store])).rows[0];
   const before=await snapshot(),stockBefore=await balances();
   for(const cookie of [finance,stockClerk,salesCookie])
    for(const [route,input] of writes)await hidden(await http(cookie,route,input));
   assert.deepEqual(await snapshot(),before);
   assert.deepEqual(await balances(),stockBefore);
   // Permissions change while a browser still holds a valid cookie.
   const manager=await staff('manager');
   const managed=await http(manager,'payment-readiness');
   assert.equal(managed.status,200);assert.equal((await managed.json()).livePaymentsEnabled,false);
   // Use a live revision from the published fixture: an invalid request isn't an access test.
   const variants='offers/'+offerA+'/variants',price='skus/'+skuA+'/price';
   const readSku=async cookie=>{
    const response=await http(cookie,variants);
    assert.equal(response.status,200);
    return (await response.json()).find(row=>row.id===skuA);
   };
   const sku=await readSku(ownerCookie);
   assert.equal(sku.canViewPriceHistory,true);assert.ok(sku.priceRevision);
   assert.equal((await readSku(manager)).priceRevision,sku.priceRevision);
   const history=async cookie=>{
    const r=await http(cookie,price);assert.equal(r.status,200);return r.json();
   };
   const initial=await history(ownerCookie);
   assert.deepEqual(await history(manager),initial);
   const edit={expected:sku.priceRevision,cashIrr:String(BigInt(sku.cash_irr)+10n)};
   for(const cookie of [finance,stockClerk,salesCookie,outsiderCookie]){
    await hidden(await http(cookie,price));
    await hidden(await http(cookie,price,edit));
   }
   const stockSku=await readSku(stockClerk);
   assert.equal(stockSku.canViewPriceHistory,false);assert.equal(stockSku.priceRevision,null);
   const foreign=root.replace(a,b).replace(store,other);
   for(const data of [undefined,edit])await hidden(await http(manager,'skus/'+skuC+'/price',data,foreign));
   const changed=await admin.query("UPDATE commerce.memberships SET role='finance' WHERE actor_id=(SELECT id FROM commerce.identities WHERE email='order-manager@example.test') AND tenant_id=$1 AND store_id=$2",[a,store]);
   assert.equal(changed.rowCount,1);
   for(const route of getRoutes){
    const response=await http(manager,route);
    if(response.status===401)assert.equal((await response.json()).code,'required');
    else await hidden(response);
   }
   for(const data of [undefined,edit]){
    const response=await http(manager,price,data);
    if(response.status===401)assert.equal((await response.json()).code,'required');
    else await hidden(response);
   }
   const current=await readSku(ownerCookie);
   assert.equal(current.cash_irr,sku.cash_irr);assert.equal(current.priceRevision,sku.priceRevision);
   assert.deepEqual(await history(ownerCookie),initial);
   assert.deepEqual(await snapshot(),before);
  });
  await orderTest.test('finance reads only its own summary; inventory reads balances without manager reports',async()=>{
   const read=(url,cookie)=>fetch(addr+url,{headers:{Cookie:cookie}});
   const stockPath=reportPath.replace('/overview','/skus/'+skuA+'/adjustments');
   const stockRead=await read(stockPath,stockClerk);
   assert.equal(stockRead.status,200);
   const current=await stockRead.json();
   assert.equal(current.availableStock,current.stock-current.reservedStock);
   const summary=await getReport('',finance);
   assert.equal(summary.status,200);
   const body=await summary.json();
   assert.equal(body.canExportCatalog,false);
   assert.equal(body.operations.returns,null);
   assert.equal(body.sales.collectedIrr,null);
   const printable=await getReport('.html',finance);
   assert.equal(printable.status,200);
   assert.equal(printable.headers.get('cache-control'),'no-store');
   assert.doesNotMatch(await printable.text(),/مرجوعی آزمایشی|دریافت آزمایشی ثبت‌شده|در انتظار بررسی/);
   for(const suffix of ['','.html','.csv'])assert.equal((await getReport(suffix,stockClerk)).status,404);
   for(const cookie of [finance,stockClerk,salesCookie]){
    for(const path of [reportPath+'.csv',reportPath.replace('/overview','/catalog-export.csv'),
     reportPath.replace('/overview','/stock-alerts.csv?filter=low'),reportPath.replace('/overview','/stock-alerts'),reportPath.replace('/overview','/order-activity'),
     reportPath.replace(a,b).replace(store,other),stockPath.replace(skuA,skuC)]){
     const blocked=await read(path,cookie);
     assert.equal(blocked.status,404,path);
     assert.equal(blocked.headers.get('content-disposition'),null);
     assert.equal(blocked.headers.get('cache-control'),'no-store');
     assert.equal((await blocked.json()).code,'missing');
    }
   }
   assert.equal((await read(stockPath,finance)).status,404);
   const change=(path,cookie,delta,key=randomUUID())=>fetch(addr+path,{method:'POST',
    headers:{Cookie:cookie,Origin:addr,'Content-Type':'application/json','Idempotency-Key':key},
    body:JSON.stringify({delta,reason:'fixture'})});
   for(const cookie of [finance,salesCookie,outsiderCookie])assert.equal((await change(stockPath,cookie,1)).status,404);
   const foreignStock=stockPath.replace(a,b).replace(store,other).replace(skuA,skuC);
   assert.equal((await change(foreignStock,stockClerk,1)).status,404);
   assert.deepEqual(await (await read(stockPath,stockClerk)).json(),current);
   const key=randomUUID();
   // Two deliveries of the same intent before the caller has received either result.
   const replies=await Promise.all([change(stockPath,stockClerk,1,key),change(stockPath,stockClerk,1,key)]);
   assert.deepEqual(replies.map(r=>r.status).sort(),[200,201]);
   const written=replies.find(r=>r.status===201);
   const movement=await written.json();
   assert.equal(movement.available,current.availableStock+1);
   const duplicate=await replies.find(r=>r.status===200).json();
   assert.equal(duplicate.replayed,true);
   assert.equal(duplicate.id,movement.id);
   assert.equal((await change(stockPath,stockClerk,-1,key)).status,409);
   const repeat=await change(stockPath,stockClerk,1,key);
   assert.equal(repeat.status,200);
   assert.equal((await repeat.json()).id,movement.id);
   assert.equal((await change(stockPath,finance,1,key)).status,404);
   assert.equal((await change(stockPath,stockClerk,-1)).status,201);
   const after=await (await read(stockPath,stockClerk)).json();
   assert.equal(after.stock,current.stock);assert.equal(after.reservedStock,current.reservedStock);
   assert.equal(after.movements.filter(x=>x.id===movement.id).length,1);
   // Replaying a key still requires the current store role, even on the original session.
   const demoted=await admin.query(`UPDATE commerce.memberships SET role='finance'
    WHERE tenant_id=$1 AND store_id=$2 AND role='inventory'
      AND actor_id=(SELECT id FROM commerce.identities WHERE email='order-inventory@example.test')`,[a,store]);
   assert.equal(demoted.rowCount,1);
   const noStock=async response=>{
    assert.ok([401,404].includes(response.status));
    const body=await response.json();
    for(const field of ['movements','id','onHand','available','reserved','stock','availableStock','reservedStock','replayed'])
     assert.equal(Object.hasOwn(body,field),false,field);
   };
   await noStock(await read(stockPath,stockClerk));
   await noStock(await change(stockPath,stockClerk,1,key));
   await noStock(await change(stockPath,stockClerk,1));
   assert.deepEqual(await (await read(stockPath,ownerCookie)).json(),after);
  });
  const report=await (await getReport('',ownerCookie)).json();
  const missingStore=reportPath.replace(store,randomUUID());
  for(const path of [missingStore,missingStore+'.html',missingStore+'.csv',missingStore.replace('/overview','/order-activity')]){
   assert.equal((await fetch(addr+path,{headers:{Cookie:ownerCookie}})).status,404);
  }
  assert.equal(report.operations.simulation.delivered,'1');
  assert.equal(report.operations.orders.open,'1');
  assert.equal(report.operations.levels.empty,'1');
  assert.equal(report.sales.collectedIrr,null);
  await orderTest.test('store order activity counts unpaid registrations, not holds or revenue, and checks store roles',async()=>{
   const path=addr+reportPath.replace('/overview','/order-activity');
   const get=(cookie,suffix='')=>fetch(path+suffix,{headers:{Cookie:cookie}});
   assert.equal((await fetch(path)).status,401);
   for(const denied of [outsiderCookie,salesCookie])assert.equal((await get(denied)).status,404);
   for(const invalid of ['?days=0','?days=300','?days=1&days=7','?days=','?days=7.0'])assert.equal((await get(ownerCookie,invalid)).status,422);
   const response=await get(ownerCookie);
   assert.equal(response.status,200);
   assert.equal(response.headers.get('cache-control'),'no-store');
   const activity=await response.json();
   assert.equal(activity.days,7);assert.equal(activity.timezone,'Asia/Tehran');
   assert.equal(activity.daily.length,7);
   assert.equal(activity.orders,'1');assert.equal(activity.cancelled,'0');assert.equal(activity.units,'2');
   assert.equal(activity.daily.reduce((sum,x)=>sum+BigInt(x.orders),0n),1n);
   assert.deepEqual(activity.most.map(x=>[x.title,x.units]),[['محصول اول','1'],['محصول دوم','1']]);
   assert.deepEqual(activity.most,activity.least);assert.equal(activity.withoutOrders,'0');
   assert.doesNotMatch(JSON.stringify(activity),/محصول بیرونی|guest_hash|cart_id|cashIrr|[0-9a-f]{8}-[0-9a-f]{4}-/);
  });
  await orderTest.test('overview and stock alerts ignore inactive models and archived products, not physical stock',async()=>{
   const archived=randomUUID(),inactive=randomUUID(),archivedSku=randomUUID();
   await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
    VALUES($1,$2,$3,'cart-archived','بایگانی','بایگانی','archived')`,[archived,a,store]);
   await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr,active)
    VALUES($1,$2,$3,$4,'CART-OFF','غیرفعال',9000,false),($5,$2,$3,$6,'CART-OLD','قدیمی',9000,true)`,[inactive,a,store,offerA,archivedSku,archived]);
   await admin.query('INSERT INTO commerce.stock_balances(tenant_id,store_id,sku_id,on_hand) VALUES($1,$2,$3,0),($1,$2,$4,2)',[a,store,inactive,archivedSku]);
   const snapshot=await (await getReport('',ownerCookie)).json();
   assert.deepEqual(snapshot.operations.levels,report.operations.levels);
   assert.equal(BigInt(snapshot.inventory.on_hand),BigInt(report.inventory.on_hand)+2n);
   for(const filter of ['empty','low']){
    const alerts=await (await fetch(addr+reportPath.replace('/overview','/stock-alerts?filter='+filter),{headers:{Cookie:ownerCookie}})).json();
    assert.equal(alerts.total,snapshot.operations.levels[filter]);
   }
  });
  await orderTest.test('return report separates simulated stages for managers without leaking counts to other roles',async()=>{
   assert.deepEqual(report.operations.returns,{awaiting_decision:'0',awaiting_receipt:'0',
    received_simulated:saved.decision==='approved'?'1':'0',declined:saved.decision==='declined'?'1':'0'});
   const filtered=await getReport('',salesCookie);assert.equal(filtered.status,200);
   assert.equal((await filtered.json()).operations.returns,null);
   assert.doesNotMatch(await (await getReport('.html',salesCookie)).text(),/مرجوعی آزمایشی، بدون تغییر موجودی یا بازپرداخت/);
  });

  assert.equal((await getReport('.html',outsiderCookie)).status,404);
  assert.equal((await getReport('.csv',salesCookie)).status,404);
  assert.equal((await getReport('.csv',outsiderCookie)).status,404);
  assert.equal((await fetch(addr+reportPath+'.csv')).status,401);
  const csv=await getReport('.csv',ownerCookie);
  assert.equal(csv.status,200);
  assert.equal(csv.headers.get('cache-control'),'no-store');
  assert.match(csv.headers.get('content-disposition'),/store-operations[.]csv/);
  const csvData=Buffer.from(await csv.arrayBuffer()).toString('utf8');
  assert.equal(csvData[0],'\ufeff');
  assert.match(csvData,/"ارسال شبیه‌سازی‌شده"/);
  assert.match(csvData,/"وجه وصولی","","","ریال","به منبع واقعی متصل نیست"/);
  assert.match(csvData,/"مرجوعی آزمایشی، بدون تغییر موجودی یا بازپرداخت"/);
  assert.doesNotMatch(csvData,/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  assert.equal(csvData.split('\r\n').filter(line=>line.startsWith('"رزروهای آزمایشی هفت روز اخیر"')).length,7);
  const html=await getReport('.html',ownerCookie);
  assert.equal(html.headers.get('cache-control'),'no-store');
  const output=await html.text();
  assert.match(output,/گزارش عملیات همین فروشگاه/);assert.match(output,/به منبع واقعی متصل نیست/);
  assert.match(output,/مرجوعی آزمایشی، بدون تغییر موجودی یا بازپرداخت/);
  assert.equal(output.includes(rows[0].id),false);


 });
 const notRegistered=(await raced.find(x=>x.status===201).json()).id;
 await admin.query("UPDATE commerce.checkout_drafts SET expires_at=now()-interval '1 second' WHERE tenant_id=$1",[a]);
 await admin.query("UPDATE commerce.local_cart_receipts SET expires_at=now()-interval '1 second' WHERE tenant_id=$1",[a]);
 await admin.query("UPDATE commerce.local_orders SET hold_expires_at=now()-interval '1 second' WHERE tenant_id=$1",[a]);
 assert.equal((await expiry.query('SELECT commerce.expire_local_checkout(100) AS n')).rows[0].n,4);
 assert.deepEqual(await balances(),[0,0,0]);
 const replay=await call([first,second],key,guest);assert.equal(replay.status,200);assert.equal((await replay.json()).status,'expired');
 assert.deepEqual(await balances(),[0,0,0]);
 const previousOrder=await checkout(receipts[0].id,guest);assert.equal(previousOrder.status,200);
 assert.equal((await previousOrder.json()).reservationStatus,'expired');
 assert.equal((await checkout(notRegistered,raceGuests[raced.findIndex(x=>x.status===201)])).status,409);
 await t.test('expiry workers release only due reservations across stores, including concurrent retries',async()=>{
  const shopper=token(),retryKey=randomUUID();
  const hold=await makeCart(pool,'test-cart-a',token(),randomUUID(),{items:[first]});
  const otherHold=await makeCart(pool,'test-cart-b',shopper,retryKey,{items:[foreign]});
  assert.deepEqual(await balances(),[1,0,1]);
  const due=async held=>{
   await admin.query("UPDATE commerce.checkout_drafts SET expires_at=now()-interval '1 second' WHERE id=$1",[held.lines[0].draftId]);
   await admin.query("UPDATE commerce.local_cart_receipts SET expires_at=now()-interval '1 second' WHERE id=$1",[held.id]);
  };
  const sweep=()=>expireLocalBatch(expiry);
  await due(hold);
  // Exercise the actual database grants, independently of the application guard.
  await assert.rejects(pool.query('SELECT commerce.expire_local_checkout(100)'),{code:'42501'});
  for(const table of ['stock_balances','local_orders','memberships','checkout_drafts']){
   await assert.rejects(expiry.query('SELECT 1 FROM commerce.'+table+' LIMIT 1'),{code:'42501'});
  }
  const scoped=await expiry.connect();
  try{
   for(const name of ['commerce.actor','commerce.tenant','commerce.store']){
    await scoped.query('BEGIN');
    await scoped.query('SELECT set_config($1,$2,true)',[name,randomUUID()]);
    await assert.rejects(expireLocalBatch(scoped),/invalid_expiry_context/);
    await scoped.query('ROLLBACK');
   }
  }finally{scoped.release(true);}
  await assert.rejects(expireLocalBatch(admin),/invalid_expiry_context/);
  assert.deepEqual(await balances(),[1,0,1]);
  const releases=await Promise.all([sweep(),sweep()]);
  assert.deepEqual(releases.sort(),[0,1]);
  assert.deepEqual(await balances(),[0,0,1]);
  const replay=await makeCart(pool,'test-cart-b',shopper,retryKey,{items:[foreign]});
  assert.equal(replay.id,otherHold.id);
  assert.deepEqual(await balances(),[0,0,1]);
  await due(otherHold);
  assert.equal(await sweep(),1);
  assert.equal(await sweep(),0);
  assert.deepEqual(await balances(),[0,0,0]);
 });
 await t.test('cancelling an active two-line order releases stock only once',async()=>{
  const customer=token(), requestId=randomUUID();
  const hold=await call([first,second],requestId,customer);assert.equal(hold.status,201);
  const c=await hold.json(), placed=await (await checkout(c.id,customer)).json();
  const cancel=(secret,shop='test-cart-a')=>fetch(addr+'/api/local-checkout/'+shop+'/orders/'+placed.id+'/cancel',
    {method:'POST',headers:{Origin:addr,'X-Guest-Token':secret}});
  assert.equal((await cancel(token())).status,404);
  assert.equal((await cancel(customer,'test-cart-b')).status,404);
  assert.deepEqual(await balances(),[1,1,0]);
  const twice=await Promise.all([cancel(customer),cancel(customer)]);
  assert.deepEqual(twice.map(x=>x.status),[200,200]);
  assert.deepEqual((await Promise.all(twice.map(x=>x.json()))).map(x=>x.replayed).sort(),[false,true]);
  assert.deepEqual(await balances(),[0,0,0]);
  const history=async(secret,shop='test-cart-a')=>fetch(addr+'/api/local-checkout/'+shop+'/orders',{headers:secret?{'X-Guest-Token':secret}:{}});
  assert.equal((await history()).status,422);
  assert.deepEqual(await (await history(token())).json(),[]);
  assert.deepEqual(await (await history(customer,'test-cart-b')).json(),[]);
  const owned=await (await history(customer)).json();
  assert.equal(owned.length,1);assert.equal(owned[0].id,placed.id);assert.equal(owned[0].reservation_status,'cancelled');
  assert.equal(Object.hasOwn(owned[0],'cart_id'),false);
  assert.deepEqual(Object.keys(owned[0]).sort(),['created_at','goods_subtotal_irr','id','items','reservation_status']);
  const support=(secret,reason,shop='test-cart-a')=>fetch(addr+'/api/local-checkout/'+shop+'/orders/'+placed.id+'/support',{
   method:reason?'POST':'GET',headers:{Origin:addr,'X-Guest-Token':secret,'Content-Type':'application/json'},
   body:reason?JSON.stringify({reason}):undefined});
  assert.equal((await support(token(),'return_question')).status,404);
  assert.equal((await support(customer,'return_question','test-cart-b')).status,404);
  assert.equal((await support(customer,'unknown')).status,422);
  const notices=await Promise.all([support(customer,'return_question'),support(customer,'return_question')]);
  assert.deepEqual(notices.map(x=>x.status).sort(),[200,201]);
  const ticket=await notices[0].json();assert.equal(ticket.status,'submitted');
  assert.equal((await support(customer,'other')).status,409);
  const signIn=async email=>{
   const response=await fetch(addr+'/api/session',{method:'POST',headers:{Origin:addr,'Content-Type':'application/json'},body:JSON.stringify({email,password:pw})});
   assert.equal(response.status,201);return response.headers.get('set-cookie').split(';')[0];
  };
  const path='/api/tenants/'+a+'/stores/'+store+'/local-support';
  const review=(cookie)=>fetch(addr+path+'/'+ticket.id+'/review',{method:'POST',headers:{Origin:addr,Cookie:cookie}});
  const rivalCookie=await signIn('order-outsider@example.test'), ownerCookie=await signIn('order-owner@example.test');
  assert.equal((await review(rivalCookie)).status,404);
  const approvals=await Promise.all([review(ownerCookie),review(ownerCookie)]);
  assert.deepEqual(approvals.map(x=>x.status),[200,200]);
  assert.equal((await approvals[0].json()).reviewed_at,(await approvals[1].json()).reviewed_at);
  assert.equal((await (await support(customer)).json()).status,'reviewed');
  assert.deepEqual(await balances(),[0,0,0]);

  const old=await (await checkout(c.id,customer)).json();assert.equal(old.reservationStatus,'cancelled');
  const formerCart=await (await call([first,second],requestId,customer)).json();assert.equal(formerCart.status,'cancelled');
  assert.equal((await expiry.query('SELECT commerce.expire_local_checkout(100) AS n')).rows[0].n,0);
 });
 await t.test('delivery choice and price are checked before stock changes',async()=>{
  await admin.query(`INSERT INTO commerce.local_shipping_methods(tenant_id,store_id,method,cash_irr,coverage,city_rates,free_above_irr)
   VALUES($1,$2,'pickup',0,NULL,'{}',NULL),($1,$2,'seller_delivery',430000,ARRAY['tehran'],'{"tehran":"450000"}',327010)`,[a,store]);
  const secret=token(), requestId=randomUUID();
  await assert.rejects(makeCart(pool,'test-cart-a',secret,requestId,{items:[first]}),{status:409,code:'shipping_required'});
  await assert.rejects(makeCart(pool,'test-cart-a',secret,requestId,{items:[first],shipping:{method:'seller_delivery',cashIrr:'1',city:'tehran'}}),{status:409,code:'shipping_changed'});
  await assert.rejects(makeCart(pool,'test-cart-b',secret,requestId,{items:[foreign],shipping:{method:'seller_delivery',cashIrr:'450000'}}),{status:409,code:'shipping_changed'});
  assert.deepEqual(await balances(),[0,0,0]);
  await assert.rejects(makeCart(pool,'test-cart-a',secret,requestId,{items:[first],shipping:{method:'seller_delivery',cashIrr:'450000',city:'karaj'}}),{status:409,code:'shipping_changed'});
  assert.deepEqual(await balances(),[0,0,0]);
  await assert.rejects(makeCart(pool,'test-cart-a',secret,requestId,{items:[first],shipping:{method:'seller_delivery',cashIrr:'430000',city:'tehran'}}),{status:409,code:'shipping_changed'});
  assert.deepEqual(await balances(),[0,0,0]);
  assert.equal((await pool.query('SELECT * FROM commerce.public_local_shipping($1)',['test-cart-b'])).rowCount,0);
  assert.deepEqual((await pool.query('SELECT * FROM commerce.public_local_shipping($1)',['test-cart-a'])).rows,
   [{method:'pickup',cash_irr:'0'},{method:'seller_delivery',cash_irr:'430000'}]);
  const free={method:'seller_delivery',cashIrr:'0',city:'tehran'};
  const exact=[{...first,quantity:2},second];
  await assert.rejects(makeCart(pool,'test-cart-a',secret,requestId,{items:[first,second],shipping:free}),{status:409,code:'shipping_changed'});
  assert.deepEqual(await balances(),[0,0,0]);
  const qualified=await makeCart(pool,'test-cart-a',secret,requestId,{items:exact,shipping:free});
  assert.equal(qualified.totalIrr,'327010');assert.deepEqual(qualified.shipping,free);
  assert.deepEqual(await balances(),[2,1,0]);
  assert.deepEqual((await makeCart(pool,'test-cart-a',secret,requestId,{items:exact,shipping:free})).shipping,free);
  await admin.query("UPDATE commerce.checkout_drafts SET expires_at=now()-interval '1 second' WHERE id=ANY($1::uuid[])",
   [qualified.lines.map(x=>x.draftId)]);
  await admin.query("UPDATE commerce.local_cart_receipts SET expires_at=now()-interval '1 second' WHERE id=$1",[qualified.id]);
  assert.equal((await expiry.query('SELECT commerce.expire_local_checkout(100) AS n')).rows[0].n,2);
  assert.deepEqual(await balances(),[0,0,0]);
 });
 await t.test('weighted delivery quotes are read-only and mismatches roll reservations back',async()=>{
  const weights=(value)=>admin.query(`INSERT INTO commerce.local_sku_package_weights(tenant_id,store_id,sku_id,weight_g,revision)
   VALUES($1,$2,$3,$4,gen_random_uuid()) ON CONFLICT(tenant_id,store_id,sku_id) DO UPDATE SET weight_g=excluded.weight_g`,[a,store,skuA,value]);
  await admin.query("UPDATE commerce.local_shipping_methods SET weight_per_kg_irr=20000 WHERE store_id=$1 AND method='seller_delivery'",[store]);
  const quote=(items,city='tehran',shop='test-cart-a')=>fetch(addr+'/api/local-checkout/'+shop+'/shipping-quote',{method:'POST',
   headers:{Origin:addr,'Content-Type':'application/json'},body:JSON.stringify({items,city})});
  const delivery=(cashIrr)=>({method:'seller_delivery',cashIrr,city:'tehran'});
  const guest=token(),key=randomUUID();
  const records=async()=>(await admin.query(`SELECT (SELECT count(*) FROM commerce.checkout_drafts WHERE store_id=$1),
   (SELECT count(*) FROM commerce.local_cart_receipts WHERE store_id=$1) AS carts`,[store])).rows[0];
  const initial=await records();
  assert.equal((await (await quote([first])).json()).code,'shipping_weight_unavailable');
  assert.equal((await (await quote([first],'karaj')).json()).code,'shipping_changed');
  assert.equal((await (await quote([first],'tehran','test-cart-b')).json()).code,'shipping_changed');
  assert.equal((await (await quote([{...first,skuId:skuC}])).json()).code,'shipping_changed');
  await assert.rejects(makeCart(pool,'test-cart-a',guest,key,{items:[first],shipping:delivery('450000')}),{status:409,code:'shipping_weight_unavailable'});
  await weights(1000);
  assert.deepEqual(await (await quote([first])).json(),delivery('470000'));
  await weights(1001);
  assert.deepEqual(await (await quote([first])).json(),delivery('490000'));
  await assert.rejects(makeCart(pool,'test-cart-a',guest,key,{items:[first],shipping:delivery('470000')}),{status:409,code:'shipping_changed'});
  assert.deepEqual(await (await quote([{...first,quantity:2},second])).json(),delivery('0'));
  assert.deepEqual(await balances(),[0,0,0]);assert.deepEqual(await records(),initial);
  const responses=await Promise.all([0,1].map(()=>makeCart(pool,'test-cart-a',guest,key,{items:[first],shipping:delivery('490000')})));
  const held=responses.find(x=>!x.replayed);
  assert.equal(held.packageWeightGrams,1001);assert.equal(responses[0].id,responses[1].id);
  assert.deepEqual(await balances(),[1,0,0]);
  await weights(null);
  const replay=await makeCart(pool,'test-cart-a',guest,key,{items:[first],shipping:delivery('490000')});
  assert.equal(replay.packageWeightGrams,1001);assert.deepEqual(replay.shipping,delivery('490000'));
  await admin.query("UPDATE commerce.checkout_drafts SET expires_at=now()-interval '1 second' WHERE id=$1",[held.lines[0].draftId]);
  await admin.query("UPDATE commerce.local_cart_receipts SET expires_at=now()-interval '1 second' WHERE id=$1",[held.id]);
  assert.equal((await expiry.query('SELECT commerce.expire_local_checkout(100) AS n')).rows[0].n,1);
  assert.deepEqual(await balances(),[0,0,0]);
  await admin.query("UPDATE commerce.local_shipping_methods SET weight_per_kg_irr=NULL WHERE store_id=$1 AND method='seller_delivery'",[store]);
 });
 await t.test('delivery ETA is optional, verified before stock and frozen on order',async()=>{
  const customer=token(),key=randomUUID();
  const original={minDays:2,maxDays:4}, newer={minDays:6,maxDays:8};
  const base={method:'seller_delivery',cashIrr:'450000',city:'tehran'};
  const setEta=async eta=>admin.query(`UPDATE commerce.local_shipping_methods SET eta_min_days=$2,eta_max_days=$3
   WHERE store_id=$1 AND method='seller_delivery'`,[store,eta?.minDays??null,eta?.maxDays??null]);
  await setEta(original);
  for(const shipping of [base,{...base,eta:newer}]){
   await assert.rejects(makeCart(pool,'test-cart-a',customer,key,{items:[first],shipping}),{status:409,code:'shipping_changed'});
  }
  assert.deepEqual(await balances(),[0,0,0]);
  const captured={...base,eta:original};
  const held=await makeCart(pool,'test-cart-a',customer,key,{items:[first],shipping:captured});
  await setEta(newer);
  assert.deepEqual((await makeCart(pool,'test-cart-a',customer,key,{items:[first],shipping:captured})).shipping,captured);
  const order=await registerLocalOrder(pool,'test-cart-a',customer,held.id);
  const history=await fetch(addr+'/api/local-checkout/test-cart-a/orders',{headers:{'X-Guest-Token':customer}});
  assert.deepEqual((await history.json())[0].shipping,captured);
  await cancelLocalOrder(pool,'test-cart-a',customer,order.id);
  assert.deepEqual(await balances(),[0,0,0]);
  await setEta(null);
 });
 if(process.env.COMMERCE_BROWSER_TEST==='1'){
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch();
  try{
   const page=await browser.newPage({viewport:{width:390,height:844}});
   await page.goto(addr+'/shop/test-cart-a/products/cart-product-a');
   await page.locator('#cart-add').click();
   await page.locator('#cart-add').click();
   await page.getByText('تعداد این مدل در سبد خرید: ۲',{exact:true}).waitFor();
   assert.equal(await page.locator('#nav-cart-count').textContent(),'۲');
   await page.locator('#draft-qty').fill('10');
   await page.locator('#cart-add').click();
   await page.getByText(/حداکثر ۱۰ عدد از هر مدل/).waitFor();
   assert.equal(await page.locator('#nav-cart-count').textContent(),'۲');
   assert.deepEqual(await balances(),[0,0,0]);
   await page.goto(addr+'/shop/test-cart-a/products/cart-product-b');
   await page.locator('#cart-add').click();
   await page.getByRole('link',{name:'مشاهدهٔ سبد خرید',exact:true}).click();
   assert.match(page.url(),/\/cart$/);
   assert.equal(await page.locator('#cart-lines li').count(),2);
   assert.deepEqual(await balances(),[0,0,0]);
   await page.getByRole('button',{name:'کاهش تعداد محصول اول'}).click();
   assert.deepEqual(await balances(),[0,0,0]);
   await page.getByRole('button',{name:'افزایش تعداد محصول اول'}).click();
   assert.match(await page.locator('#cart-total').textContent(),/۳۲٬۷۰۱ تومان/);
   await page.getByRole('button',{name:'کاهش تعداد محصول اول'}).click();
   assert.deepEqual(await balances(),[0,0,0]);
   const pay=page.getByRole('button',{name:'پرداخت',exact:true}), method=page.getByLabel('روش تحویل',{exact:true});
   assert.equal(await pay.isDisabled(),true);
   await method.selectOption('pickup');
   assert.match(await page.locator('#shipping-cost').textContent(),/رایگان/);
   const city=page.getByLabel('شهر تحویل',{exact:true});
   assert.equal(await city.isVisible(),false);
   await method.selectOption('seller_delivery');
   await city.selectOption('other');
   await page.getByText('ارسال فروشگاه به این شهر فعال نیست.',{exact:true}).waitFor();
   assert.equal(await pay.isDisabled(),true);
   await city.selectOption('tehran');
   await page.getByText('ارسال فروشگاه به این شهر در دسترس است.',{exact:true}).waitFor();
   assert.match(await page.locator('#shipping-free-note').textContent(),/۹٬۹۰۰٫۵ تومان تا ارسال رایگان/);
   await page.getByRole('button',{name:'افزایش تعداد محصول اول'}).click();
   await page.getByText('این سفارش مشمول ارسال رایگان است.',{exact:true}).waitFor();
   assert.match(await page.locator('#shipping-total').textContent(),/۳۲٬۷۰۱ تومان/);
   await page.getByRole('button',{name:'کاهش تعداد محصول اول'}).click();
   assert.match(await page.locator('#shipping-total').textContent(),/۶۷٬۸۰۰٫۵ تومان/);

   assert.deepEqual(await balances(),[0,0,0]);
   await page.getByRole('button',{name:'پرداخت',exact:true}).click();
   await page.getByText('هیچ پرداختی انجام نشده است.',{exact:false}).waitFor();
   assert.match(await page.locator('#cart-total').textContent(),/۲۲٬۸۰۰٫۵ تومان/);
   assert.match(await page.locator('#shipping-total').textContent(),/۶۷٬۸۰۰٫۵ تومان/);
   await admin.query("UPDATE commerce.local_shipping_methods SET cash_irr=500000 WHERE tenant_id=$1 AND store_id=$2 AND method='seller_delivery'",[a,store]);
   await page.reload();
   assert.match(await page.locator('#shipping-total').textContent(),/۶۷٬۸۰۰٫۵ تومان/);

   const [placedResponse]=await Promise.all([
    page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/orders'),{timeout:10000}),
    page.locator('#cart-order').click()
   ]);
   assert.equal(placedResponse.status(),201,await placedResponse.text());
   await page.getByText('پرداخت و ارسال غیرفعال است.',{exact:false}).waitFor({timeout:8000});
   assert.match(await page.locator('#cart-order-result').textContent(),/شمارهٔ سفارش/);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
   const seller=await browser.newPage({viewport:{width:390,height:844}});
   await seller.goto(addr+'/seller');
   await seller.locator('#email').fill('order-owner@example.test');
   await seller.locator('#password').fill(pw);
   await seller.locator('#login button').click();
   await seller.locator('#shippingBox summary').click();
   await seller.getByLabel('هزینهٔ ارسال (تومان)',{exact:true}).fill('۵۵٬۰۰۰٫۵');
   const managedCities=seller.getByRole('group',{name:'شهرهای تحت پوشش',exact:true});
   await managedCities.getByRole('checkbox',{name:'تهران',exact:true}).uncheck();
   await managedCities.getByRole('checkbox',{name:'کرج',exact:true}).check();
   await managedCities.getByLabel('تعرفهٔ کرج (تومان)',{exact:true}).fill('۶۵٬۰۰۰٫۵');
   await seller.getByRole('button',{name:'ذخیرهٔ ارسال توسط فروشگاه',exact:true}).click();
   await seller.getByText('ذخیره شد؛ در سبد خرید دیده می‌شود.',{exact:true}).waitFor();
   const newBuyer=await browser.newPage({viewport:{width:390,height:844}});
   await newBuyer.goto(addr+'/shop/test-cart-a/cart');
   const newBuyerCity=newBuyer.getByLabel('شهر تحویل',{exact:true});
   const newBuyerMethod=newBuyer.getByLabel('روش تحویل',{exact:true});
   const pricedOption=newBuyerMethod.locator('option[value=seller_delivery]');
   await newBuyerMethod.selectOption('seller_delivery');
   await newBuyerCity.selectOption('tehran');
   await newBuyer.getByText('ارسال فروشگاه به این شهر فعال نیست.',{exact:true}).waitFor();
   await newBuyerCity.selectOption('karaj');
   await newBuyer.getByText('ارسال فروشگاه به این شهر در دسترس است.',{exact:true}).waitFor();
   assert.match(await pricedOption.textContent(),/۶۵٬۰۰۰٫۵ تومان/);
   await seller.getByRole('group',{name:'ارسال توسط فروشگاه',exact:true}).getByRole('checkbox',{name:'نمایش در سبد خرید',exact:true}).uncheck();
   await seller.getByRole('button',{name:'ذخیرهٔ ارسال توسط فروشگاه',exact:true}).click();
   await seller.getByText('ذخیره شد؛ در سبد خرید دیده نمی‌شود.',{exact:true}).waitFor();
   await newBuyer.reload();
   assert.equal(await newBuyer.getByLabel('روش تحویل',{exact:true}).locator('option[value=seller_delivery]').count(),0);
   await newBuyer.close();
   await seller.locator('#localOrders:visible').waitFor();
   await seller.locator('#localOrdersRows details').first().locator('summary').click();
   await seller.getByRole('button',{name:'ثبت بسته‌بندی تمرینی',exact:true}).click();
   await seller.getByRole('button',{name:'ثبت ارسال شبیه‌سازی‌شده',exact:true}).waitFor();
   const popup=seller.waitForEvent('popup');
   await seller.getByRole('link',{name:'گزارش قابل چاپ عملیات همین فروشگاه',exact:true}).click();
   const printable=await popup;
   await printable.getByRole('heading',{name:'گزارش عملیات همین فروشگاه',exact:true}).waitFor();
   assert.equal(await printable.locator('html').getAttribute('dir'),'rtl');
   await printable.close();
   const operationsDownload=seller.waitForEvent('download');
   await seller.getByRole('link',{name:'دانلود گزارش CSV عملیات همین فروشگاه',exact:true}).click();
   assert.equal((await operationsDownload).suggestedFilename(),'store-operations.csv');

   assert.equal(await seller.locator('#localOrdersRows details[open] .simulation-tracking-code').count(),0);
   await seller.getByRole('button',{name:'ثبت ارسال شبیه‌سازی‌شده',exact:true}).click();
   const staffCode=seller.locator('#localOrdersRows details[open] .simulation-tracking-code bdi');
   await staffCode.waitFor();
   const displayedCode=await staffCode.textContent();
   assert.match(displayedCode,/^DEMO-/);
   await seller.getByRole('button',{name:/ثبت تحویل/}).click();
   await page.getByRole('link',{name:'مشاهدهٔ سفارش',exact:true}).click();
   await page.getByRole('heading',{name:'سفارش‌های من',exact:true}).waitFor();
   await page.locator('#guest-history-list summary').first().click();
   await page.getByText('وضعیت آزمایشی: تحویل (بدون ارسال واقعی)',{exact:true}).waitFor();
   assert.equal(await page.locator('.order-tracking [aria-current=step]').textContent(),'تحویل');
   const buyerCode=page.locator('#guest-history-list .simulation-tracking-code:visible bdi');
   assert.equal(await buyerCode.textContent(),displayedCode);
   const address=page.url();
   const beforePrint=await balances();
   await page.getByRole('button',{name:'مشاهدهٔ پیش‌فاکتور',exact:true}).click();
   const receipt=page.getByRole('dialog',{name:'پیش‌فاکتور سفارش'});
   await receipt.waitFor();
   assert.equal(page.url(),address);
   assert.equal(await receipt.getByRole('row').count(),3);
   assert.match(await receipt.textContent(),/۲۲٬۸۰۰٫۵ تومان/);
   assert.match(await receipt.textContent(),/۶۷٬۸۰۰٫۵ تومان/);
   assert.match(await receipt.textContent(),/هزینهٔ تحویل: ۴۵٬۰۰۰ تومان/);
   assert.match(await receipt.textContent(),/روش تحویل: ارسال توسط فروشگاه • تهران/);
   assert.match(await receipt.textContent(),/فاکتور رسمی یا تأیید پرداخت نیست/);
   assert.equal(await receipt.locator('table').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
   await page.evaluate(()=>{window.print=()=>{document.body.dataset.printCalled='yes';};});
   await receipt.getByRole('button',{name:'چاپ پیش‌فاکتور',exact:true}).click();
   assert.equal(await page.locator('body').getAttribute('data-print-called'),'yes');
   await page.emulateMedia({media:'print'});
   assert.equal(await page.locator('main').isVisible(),false);
   assert.equal(await receipt.getByRole('heading').isVisible(),true);
   assert.equal(await receipt.locator('.receipt-actions').isVisible(),false);
   await page.emulateMedia({media:'screen'});
   await page.keyboard.press('Escape');
   await receipt.waitFor({state:'hidden'});
   assert.equal(await page.locator('#local-order-receipt article').textContent(),'');
   assert.deepEqual(await balances(),beforePrint);
   const otherGuest=await browser.newPage();
   await otherGuest.goto(addr+'/shop/test-cart-a');
   await otherGuest.getByRole('link',{name:'سفارش‌های من',exact:true}).click();
   await otherGuest.getByText('هنوز سفارشی ثبت نکرده‌اید.',{exact:true}).waitFor();
   assert.equal(await otherGuest.getByRole('button',{name:'مشاهدهٔ پیش‌فاکتور',exact:true}).count(),0);
   await otherGuest.close();
   await page.getByRole('button',{name:'درخواست مرجوعی',exact:true}).click();
   await page.getByText('درخواست مرجوعی در انتظار تصمیم است.',{exact:true}).waitFor();
   await seller.reload();
   await seller.getByRole('button',{name:'تأیید درخواست مرجوعی',exact:true}).click();
   await seller.getByRole('button',{name:'تأیید درخواست مرجوعی',exact:true}).waitFor({state:'hidden'});
   await page.locator('#guest-history-list summary').first().click();
   await page.locator('#guest-history-list summary').first().click();
   await page.getByText('درخواست تأیید شد؛ کالا دریافت نشده و وجهی برنگشته است.',{exact:true}).waitFor();
   await seller.locator('#returnMetricCells').getByText('تأییدشده، در انتظار دریافت: ۱',{exact:true}).waitFor();
   await seller.getByRole('button',{name:'ثبت دریافت آزمایشی',exact:true}).click();
   await seller.getByRole('button',{name:'ثبت دریافت آزمایشی',exact:true}).waitFor({state:'hidden'});
   await page.locator('#guest-history-list summary').first().click();
   await page.locator('#guest-history-list summary').first().click();
   await page.getByText('دریافت آزمایشی مرجوعی ثبت شد؛ موجودی تغییر نکرده و وجهی برنگشته است.',{exact:true}).waitFor();
   await seller.locator('#returnMetricCells').getByText('تأییدشده، در انتظار دریافت: ۰',{exact:true}).waitFor();
   await seller.locator('#returnMetricCells').getByText(/دریافت آزمایشی ثبت‌شده: [۱۲]/).waitFor();
   assert.deepEqual(await balances(),beforePrint);

   await page.getByRole('button',{name:'ارسال درخواست',exact:true}).click();
   await page.locator('#guest-history-list').getByText('در انتظار بررسی',{exact:false}).waitFor();

   await page.goto(addr+'/shop/test-cart-b');
   assert.equal(await page.locator('#cart-lines li').count(),0);
   await page.getByRole('link',{name:'سفارش‌های من',exact:true}).click();
   await page.getByText('هنوز سفارشی ثبت نکرده‌اید.',{exact:true}).waitFor();
   await page.goto(addr+'/seller');
   await page.locator('#email').fill('order-owner@example.test');
   await page.locator('#password').fill(pw);
   await page.locator('#login button').click();
   await page.locator('#localOrders:visible').waitFor();
   assert.equal(await page.locator('#localOrdersRows > li').count(),4);
   assert.match(await page.locator('#localOrdersRows').textContent(),/لغوشده/);
   await page.getByRole('button',{name:'ثبت بررسی درخواست',exact:true}).click();
   await page.locator('#supportRows').getByText(/سؤال دربارهٔ سفارش • بررسی شد/).waitFor();

   assert.deepEqual(await balances(),[1,1,0]);
   await seller.reload();
   await seller.locator('#shippingBox summary').click();
   await seller.getByLabel('هزینهٔ اضافه برای هر کیلوگرم یا بخشی از آن (تومان)',{exact:true}).fill('۲٬۰۰۰');
   await seller.getByLabel('حداقل روز',{exact:true}).fill('۲');
   await seller.getByLabel('حداکثر روز',{exact:true}).fill('۴');
   await seller.getByRole('group',{name:'ارسال توسط فروشگاه',exact:true}).getByRole('checkbox',{name:'نمایش در سبد خرید',exact:true}).check();
   await seller.getByRole('button',{name:'ذخیرهٔ ارسال توسط فروشگاه',exact:true}).click();
   await seller.getByText('ذخیره شد؛ در سبد خرید دیده می‌شود.',{exact:true}).waitFor();
   const weightedBuyer=await browser.newPage({viewport:{width:390,height:844}});
   await weightedBuyer.goto(addr+'/shop/test-cart-a/products/cart-product-a');
   await weightedBuyer.locator('#cart-add').click();
   await weightedBuyer.getByRole('link',{name:'مشاهدهٔ سبد خرید',exact:true}).click();
   const cityField=weightedBuyer.getByLabel('شهر تحویل',{exact:true});
   assert.equal(await cityField.isVisible(),false);
   const choice=weightedBuyer.getByLabel('روش تحویل',{exact:true}), weightedPay=weightedBuyer.getByRole('button',{name:'پرداخت',exact:true});
   await choice.selectOption('seller_delivery');
   await cityField.waitFor();
   assert.equal(await weightedPay.isDisabled(),true);
   await cityField.selectOption('other');
   await weightedBuyer.getByText('ارسال به این شهر در دسترس نیست. روش دیگری انتخاب کنید.',{exact:true}).waitFor();
   assert.equal(await weightedPay.isDisabled(),true);
   await cityField.selectOption('karaj');
   await weightedBuyer.getByText(/هزینهٔ ارسال این سبد مشخص نیست/).waitFor();
   assert.equal(await weightedPay.isDisabled(),true);
   await choice.selectOption('pickup');
   assert.equal(await cityField.isVisible(),false);
   assert.equal(await weightedPay.isDisabled(),false);
   await admin.query('UPDATE commerce.local_sku_package_weights SET weight_g=1001 WHERE sku_id=$1',[skuA]);
   await choice.selectOption('seller_delivery');
   await weightedBuyer.getByText('هزینهٔ تحویل: ۶۹٬۰۰۰٫۵ تومان',{exact:true}).waitFor();
   const etaText='تحویل تخمینی: ۲ تا ۴ روز پس از تکمیل خرید';
   assert.equal(await weightedBuyer.locator('#shipping-eta').textContent(),etaText);
   await weightedBuyer.getByRole('button',{name:'افزایش تعداد محصول اول'}).click();
   await weightedBuyer.getByText('هزینهٔ تحویل: ۷۱٬۰۰۰٫۵ تومان',{exact:true}).waitFor();
   assert.deepEqual(await balances(),[1,1,0]);
   await weightedPay.click();
   await weightedBuyer.getByText(/هیچ پرداختی انجام نشده است/).waitFor();
   assert.match(await weightedBuyer.locator('#shipping-cost').textContent(),/۷۱٬۰۰۰٫۵ تومان/);
   assert.deepEqual(await balances(),[3,1,0]);
   assert.equal(await weightedBuyer.locator('#shipping-eta').textContent(),etaText);
   await seller.getByLabel('حداقل روز',{exact:true}).fill('۶');
   await seller.getByLabel('حداکثر روز',{exact:true}).fill('۸');
   await seller.getByRole('button',{name:'ذخیرهٔ ارسال توسط فروشگاه',exact:true}).click();
   await seller.getByText('ذخیره شد؛ در سبد خرید دیده می‌شود.',{exact:true}).waitFor();
   await weightedBuyer.reload();
   assert.equal(await weightedBuyer.locator('#shipping-eta').textContent(),etaText);
   const [weightedOrder]=await Promise.all([
    weightedBuyer.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/orders'),{timeout:8000}),
    weightedBuyer.getByRole('button',{name:'ثبت سفارش آزمایشی',exact:true}).click()
   ]);
   assert.equal(weightedOrder.status(),201,await weightedOrder.text());
   await weightedBuyer.getByRole('link',{name:'مشاهدهٔ سفارش',exact:true}).click();
   await weightedBuyer.locator('#guest-history-list summary').first().click();
   await weightedBuyer.getByRole('button',{name:'مشاهدهٔ پیش‌فاکتور',exact:true}).click();
   await weightedBuyer.getByRole('dialog',{name:'پیش‌فاکتور سفارش'}).getByText(etaText,{exact:true}).waitFor();
  }finally{await browser.close();}
 }
});
