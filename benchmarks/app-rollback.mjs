import assert from 'node:assert/strict';
import { once } from 'node:events';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { application as current } from '../src/server.mjs';
import { token } from '../src/security.mjs';

const root=process.env.COMMERCE_BENCHMARK_CLUSTER;
assert.equal(process.env.COMMERCE_PG_TEST,'1');
assert.match(root??'',/^\/tmp\/commerce-pg\.[A-Za-z0-9]+$/);
assert.equal(await realpath(root),root);
assert.equal(process.env.PGHOST,join(root,'socket'));
assert.equal(process.env.PGDATABASE,'commerce');
const previousPath=join(root,'app-before','src','server.mjs');
assert.equal(await realpath(previousPath),previousPath);
const {application:previous}=await import(pathToFileURL(previousPath).href);
const admin=new pg.Pool();
const [tenant,store,offer,sku]=Array.from({length:4},()=>randomUUID());
const guest=token(),otherGuest=token(),key=randomUUID();
const api='/api/local-checkout/rollback-shop', product='/shop/rollback-shop/products/rollback-item';
const items=[{product:'rollback-item',quantity:1,expectedCashIrr:'180005',skuId:sku}];
function productContract(response){
 assert.equal(response.status,200);
 assert.match(response.type,/text\/html/);
 const title=/<h1>([^<]+)<\/h1>/.exec(response.body)?.[1];
 const price=/id="product-price">([^<]+)<\/p>/.exec(response.body)?.[1];
 const item=/data-product="([^"]+)"/.exec(response.body)?.[1];
 const cash=/data-cash="([^"]+)"/.exec(response.body)?.[1];
 const canAdd=/<button [^>]*id="cart-add"[^>]*>افزودن به سبد خرید<\/button>/.test(response.body);
 const cartLink=/href="\/shop\/rollback-shop\/cart"/.test(response.body);
 return {title,price,item,cash,canAdd,cartLink};
}
let live=null;
async function start(app){
 assert.equal(live,null);
 const pool=new pg.Pool({user:'commerce_runtime',connectionTimeoutMillis:1500});
 const server=app(pool,{localCheckout:true});live={server,pool};
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const origin='http://127.0.0.1:'+server.address().port;
 return async(path,input,secret=guest)=>{
  const r=await fetch(origin+path,{redirect:'error',signal:AbortSignal.timeout(5000),method:input?'POST':'GET',
   headers:input?{Origin:origin,'Content-Type':'application/json','X-Guest-Token':secret,'Idempotency-Key':key}:{'X-Guest-Token':secret},
   body:input?JSON.stringify(input):undefined});
  const type=r.headers.get('content-type');
  return {status:r.status,type,body:type.startsWith('application/json')?await r.json():await r.text()};
 };
}
async function stop(){
 if(!live)return;
 const {server,pool}=live;live=null;
 if(server.listening)await new Promise(resolve=>server.close(resolve));
 await pool.end();
}
try{
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Rollback benchmark','active')",[tenant]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'rollback-shop','فروشگاه بازگشت',true)",[store,tenant]);
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
  VALUES($1,$2,$3,'rollback-item','کالای آزمون بازگشت','کالای آزمون بازگشت','published')`,[offer,tenant,store]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
  VALUES($1,$2,$3,$4,'ROLLBACK-CHECK','نمونه',180005)`,[sku,tenant,store,offer]);
 await admin.query('INSERT INTO commerce.stock_balances(tenant_id,store_id,sku_id,on_hand) VALUES($1,$2,$3,4)',[tenant,store,sku]);
 const missing='/shop/rollback-shop/products/missing-product';
 let call=await start(current);
 assert.equal((await call('/health/ready')).status,200);
 const page=await call(product);
 const contract=productContract(page);
 assert.deepEqual(contract,{title:'کالای آزمون بازگشت',price:'۱۸٬۰۰۰٫۵ تومان',item:'rollback-item',cash:'180005',canAdd:true,cartLink:true});
 assert.match((await call(missing)).type,/text\/html/);
 const cart=await call(api+'/cart',{items});
 assert.equal(cart.status,201);assert.equal(cart.body.paymentEnabled,false);
 const order=await call(api+'/orders',{cartId:cart.body.id});
 assert.equal(order.status,201);assert.equal(order.body.paymentEnabled,false);
 const history=await call(api+'/orders');assert.equal(history.status,200);
 assert.match(JSON.stringify(history.body),new RegExp(order.body.id));
 await stop();
 call=await start(previous);
 assert.equal((await call('/health/ready')).status,200);
 assert.deepEqual(productContract(await call(product)),contract);
 assert.match((await call(missing)).type,/application\/json/);
 assert.deepEqual(await call(api+'/orders'),history);
 assert.doesNotMatch(JSON.stringify((await call(api+'/orders',undefined,otherGuest)).body),new RegExp(order.body.id));
 const replay=await call(api+'/cart',{items});
 assert.equal(replay.status,200);assert.equal(replay.body.id,cart.body.id);
 assert.equal(replay.body.expiresAt,cart.body.expiresAt);
 const repeatOrder=await call(api+'/orders',{cartId:cart.body.id});
 assert.equal(repeatOrder.status,200);assert.equal(repeatOrder.body.id,order.body.id);
 await stop();
 call=await start(current);
 assert.equal((await call('/health/ready')).status,200);
 assert.deepEqual(await call(product),page);
 assert.deepEqual(await call(api+'/orders'),history);
 const {rows:[records]}=await admin.query(`SELECT b.on_hand,b.reserved,
  (SELECT count(*)::int FROM commerce.local_orders WHERE tenant_id=$1) AS orders,
  (SELECT payment_state FROM commerce.local_orders WHERE id=$3) AS payment
  FROM commerce.stock_balances b WHERE b.tenant_id=$1 AND b.sku_id=$2`,[tenant,sku,order.body.id]);
 assert.deepEqual(records,{on_hand:4,reserved:1,orders:1,payment:'disabled'});
 console.log(JSON.stringify({currentReady:true,previousReady:true,forwardReady:true,
  sameOrder:true,sameHoldAndExpiry:true,duplicateOrders:0,guestIsolation:true,paid:false,schemaDowngrade:false}));
}finally{await stop();await admin.end();}
