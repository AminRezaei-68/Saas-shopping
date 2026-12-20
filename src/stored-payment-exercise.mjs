import { randomUUID } from 'node:crypto';
import { transaction } from './db.mjs';
import { uuid } from './security.mjs';
import { PaymentExerciseError, syntheticMerchant, amountForProvider, inspectPaymentFixture } from './payment-exercise.mjs';

const stop=code=>{throw new PaymentExerciseError(code);};
const id=x=>uuid(x)?x.toLowerCase():stop('invalid');
const terminal=s=>s==='simulated_verified'||s==='simulated_declined';
const visible=r=>Object.freeze({id:r.id,orderId:r.order_id,amountIrr:r.amount_irr,providerUnit:r.provider_unit,
 state:r.state,reason:r.reason,simulation:true,moneyReceived:false});
const fields='id,order_id,request_id,fixture_merchant,amount_irr::text,provider_unit,state,reason,hold_until';
const orderLock=(c,order)=>c.query("SELECT pg_advisory_xact_lock(hashtext('local-fulfillment'),hashtext($1::text))",[order]);

/** Private, offline persistence; no route, provider network or financial write. */
export function storedPaymentExercise(pool,{verifyFixture=async()=>null,timeoutMs=1000}={}){
 if(typeof verifyFixture!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>1500)stop('invalid_setup');
 async function scopeTransaction(scope,fn){
  const actor=id(scope?.actor),tenant=id(scope?.tenant),store=id(scope?.store);
  return transaction(pool,{actor,tenant,store},async(c)=>{
   const {rows:[result]}=await c.query("SELECT commerce.can_access($1,$2,ARRAY['owner','manager']) AS allowed",[tenant,store]);
   if(!result?.allowed)stop('missing');
   return fn(c,{actor,tenant,store});
  });
 }
 const orderInfo=(c,s,orderId)=>c.query(`
  SELECT exercise_total_irr::text AS amount_irr,hold_expires_at AS hold_until,clock_timestamp() AS observed_at,
   cancelled_at IS NULL AND hold_expires_at>clock_timestamp() AS is_open
  FROM commerce.local_orders WHERE tenant_id=$1 AND store_id=$2 AND id=$3`,[s.tenant,s.store,orderId]).then(r=>r.rows[0]);
 return Object.freeze({
  async eligibleOrders(scope){
   return scopeTransaction(scope,async(c,s)=>{
    const {rows}=await c.query(`
     SELECT o.id,o.exercise_total_irr::text AS "amountIrr",o.created_at AS "createdAt"
     FROM commerce.local_orders o
     WHERE o.tenant_id=$1 AND o.store_id=$2 AND o.payment_state='disabled'
      AND o.cancelled_at IS NULL AND o.hold_expires_at>clock_timestamp()
      AND o.exercise_total_irr BETWEEN 1 AND 9000000000000000000
      AND NOT EXISTS(SELECT 1 FROM commerce.local_payment_exercise_attempts e
       WHERE e.tenant_id=o.tenant_id AND e.store_id=o.store_id AND e.order_id=o.id)
     ORDER BY o.created_at DESC,o.id DESC LIMIT 20`,[s.tenant,s.store]);
    return rows;
   });
  },
  async list(scope){
   return scopeTransaction(scope,async(c,s)=>{
    const {rows}=await c.query(`SELECT ${fields},updated_at FROM commerce.local_payment_exercise_attempts
     WHERE tenant_id=$1 AND store_id=$2 ORDER BY updated_at DESC,id DESC LIMIT 25`,[s.tenant,s.store]);
    return rows.map(row=>({...visible(row),updatedAt:row.updated_at}));
   });
  },
  async start(scope,input){
   const orderId=id(input?.orderId),requestId=id(input?.requestId),{fixtureMerchant,unit}=input;
   if(!syntheticMerchant(fixtureMerchant)||!['IRR','IRT'].includes(unit))stop('invalid');
   return scopeTransaction(scope,async(c,s)=>{
    await orderLock(c,orderId);
    const replay=async()=>{
     const {rows:[prior]}=await c.query(`SELECT ${fields} FROM commerce.local_payment_exercise_attempts
      WHERE tenant_id=$1 AND store_id=$2 AND request_id=$3`,[s.tenant,s.store,requestId]);
     if(!prior)return null;
     if(prior.order_id!==orderId||prior.fixture_merchant!==fixtureMerchant||prior.provider_unit!==unit)stop('idempotency_conflict');
     return visible(prior);
    };
    const prior=await replay();if(prior)return prior;
    const source=await orderInfo(c,s,orderId);
    if(!source)stop('missing');
    if(!source.is_open)stop('hold_invalid');
    if(source.amount_irr===null)stop('total_unknown');
    amountForProvider(source.amount_irr,unit);
    const {rows:[saved]}=await c.query(`INSERT INTO commerce.local_payment_exercise_attempts
     (id,tenant_id,store_id,order_id,actor_id,request_id,fixture_merchant,amount_irr,provider_unit,hold_until,created_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT DO NOTHING RETURNING ${fields}`,
     [randomUUID(),s.tenant,s.store,orderId,s.actor,requestId,fixtureMerchant,source.amount_irr,unit,source.hold_until,source.observed_at]);
    if(saved)return visible(saved);
    const concurrent=await replay();if(concurrent)return concurrent;
    stop('order_already_attempted');
   });
  },
  async verify(scope,attempt){
   attempt=id(attempt);
   return scopeTransaction(scope,async(c,s)=>{
    const get=async()=>(await c.query(`SELECT ${fields} FROM commerce.local_payment_exercise_attempts
     WHERE tenant_id=$1 AND store_id=$2 AND id=$3`,[s.tenant,s.store,attempt])).rows[0];
    const hint=await get();if(!hint)stop('missing');
    await orderLock(c,hint.order_id);
    const current=await get();if(!current)stop('missing');
    if(terminal(current.state))return visible(current);
    const proof=await inspectPaymentFixture(Object.freeze({
     id:current.id,orderId:current.order_id,fixtureMerchant:current.fixture_merchant,amountIrr:current.amount_irr,
     amountUnits:amountForProvider(current.amount_irr,current.provider_unit),unit:current.provider_unit
    }),verifyFixture,timeoutMs);
    if(proof.status==='verified'){
     const source=await orderInfo(c,s,current.order_id);
     if(!source?.is_open)proof.reason='hold_expired';
    }
    const state=proof.reason?'needs_reconciliation':proof.status==='verified'?'simulated_verified':'simulated_declined';
    const {rows:[saved]}=await c.query(`UPDATE commerce.local_payment_exercise_attempts SET
     state=CASE WHEN $4='simulated_verified' AND hold_until<=statement_timestamp() THEN 'needs_reconciliation' ELSE $4 END,
     reason=CASE WHEN $4='simulated_verified' AND hold_until<=statement_timestamp() THEN 'hold_expired' ELSE $5 END,
     updated_at=clock_timestamp()
     WHERE tenant_id=$1 AND store_id=$2 AND id=$3 RETURNING ${fields}`,[s.tenant,s.store,attempt,state,proof.reason??null]);
    return visible(saved);
   });
  }
 });
}
