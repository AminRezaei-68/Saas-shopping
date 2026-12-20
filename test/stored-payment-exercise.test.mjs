import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { makeCart } from '../src/checkout.mjs';
import { registerLocalOrder } from '../src/local-orders.mjs';
import { token } from '../src/security.mjs';
import { storedPaymentExercise } from '../src/stored-payment-exercise.mjs';

test('payment exercises persist across DB connections and reconcile independently of orders and money',
 {skip:process.env.COMMERCE_PG_TEST!=='1'},async(t)=>{
 const admin=new pg.Pool(), pool=new pg.Pool({user:'commerce_runtime'}), reopened=new pg.Pool({user:'commerce_runtime'});
 t.after(async()=>{await pool.end();await reopened.end();await admin.end();});
 const [tenant,store,offer,sku,actor,sales,otherTenant,otherStore,outsider]=Array.from({length:9},()=>randomUUID());
 const slug='test-payment-exercise-db',product='sample-exercise-item';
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
  ($1,'db-exercise-owner@example.test','fixture'),($2,'db-exercise-sales@example.test','fixture'),($3,'db-exercise-other@example.test','fixture')`,[actor,sales,outsider]);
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
});
