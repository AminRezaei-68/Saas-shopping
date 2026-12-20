import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createPaymentExercise } from '../src/payment-exercise.mjs';

const initial=100000;
const ready=(overrides={})=>({
 orderId:randomUUID(),idempotencyKey:randomUUID(),fixtureMerchant:'fixture-sarv',
 amountIrr:'125050',unit:'IRR',holdUntil:initial+900000,...overrides
});
const scope=()=>({tenant:randomUUID(),store:randomUUID()});
const evidence=(x,status='verified')=>({status,attemptId:x.id,fixtureMerchant:x.fixtureMerchant,amountUnits:x.amountUnits,unit:x.unit});

test('offline payment exercise preserves exact rial/toman and retries one attempt',async()=>{
 const shop=scope(),data=ready({unit:'IRT'});
 let verifications=0;
 const exercise=createPaymentExercise({clock:()=>initial,verifyFixture:async x=>{
  verifications++;assert.equal(x.amountUnits,'12505');return evidence(x);
 }});
 const first=exercise.start(shop,data);
 const repeat=exercise.start(shop,data);
 assert.deepEqual(repeat,first);
 assert.throws(()=>exercise.start(shop,{...data,amountIrr:'125060'}),{code:'idempotency_conflict'});
 assert.throws(()=>exercise.start(shop,{...data,idempotencyKey:randomUUID()}),{code:'order_already_attempted'});
 assert.throws(()=>exercise.start(shop,ready({amountIrr:'125051',unit:'IRT'})),{code:'amount_not_exact'});
 assert.throws(()=>exercise.start(shop,ready({amountIrr:'0'})),{code:'invalid_amount'});
 assert.throws(()=>exercise.start(shop,ready({fixtureMerchant:'real-merchant-example'})),{code:'invalid'});
 const results=await Promise.all([exercise.verify(shop,first.id),exercise.verify(shop,first.id),exercise.verify(shop,first.id)]);
 assert.equal(verifications,1);assert.deepEqual(results,[results[0],results[0],results[0]]);
 assert.equal(results[0].state,'simulated_verified');
 assert.equal(results[0].moneyReceived,false);
 assert.equal(exercise.start(shop,data).state,'simulated_verified');
});

test('attempt ID is not a credential and neither shop nor amount can be mixed',async()=>{
 const shop=scope();
 let adjust;
 const exercise=createPaymentExercise({clock:()=>initial,verifyFixture:async x=>({...evidence(x),...adjust})});
 for(const fixture of [{fixtureMerchant:'fixture-other'},{amountUnits:'125060'},{unit:'IRT'},{attemptId:randomUUID()}]){
  adjust=fixture;
  const attempt=exercise.start(shop,ready());
  await assert.rejects(exercise.verify({...shop,store:randomUUID()},attempt.id),{code:'missing'});
  await assert.rejects(exercise.verify({...shop,tenant:randomUUID()},attempt.id),{code:'missing'});
  const result=await exercise.verify(shop,attempt.id);
  assert.equal(result.state,'needs_reconciliation');
  assert.equal(result.reason,'evidence_mismatch');
  assert.equal(result.moneyReceived,false);
 }
});

test('timeout, unknown and late verification fail closed and do not start a second payment',async()=>{
 const shop=scope();let now=initial, scenario='throw';
 const exercise=createPaymentExercise({clock:()=>now,verificationTimeoutMs:20,verifyFixture:async x=>{
  if(scenario==='hang')return new Promise(()=>{});
  if(scenario==='throw')throw new Error('test timeout');
  return scenario==='unknown'?null:evidence(x);
 }});
 const data=ready(),attempt=exercise.start(shop,data);
 assert.equal((await exercise.verify(shop,attempt.id)).reason,'provider_unavailable');
 scenario='hang';
 assert.equal((await exercise.verify(shop,attempt.id)).reason,'provider_unavailable');
 scenario='unknown';
 assert.equal((await exercise.verify(shop,attempt.id)).reason,'provider_status_unknown');
 assert.throws(()=>exercise.start(shop,{...data,idempotencyKey:randomUUID()}),{code:'order_already_attempted'});
 scenario='verified';now=data.holdUntil;
 const late=await exercise.verify(shop,attempt.id);
 assert.equal(late.reason,'hold_expired');
 assert.equal(late.state,'needs_reconciliation');
 assert.equal(late.moneyReceived,false);
 assert.throws(()=>exercise.start(shop,ready({holdUntil:now})),{code:'hold_invalid'});
});

test('reconciliation can recheck authoritative fixtures but never treats decline as payment',async()=>{
 const shop=scope();let scenario='unknown';let reads=0;
 const exercise=createPaymentExercise({clock:()=>initial,verifyFixture:async x=>{
  reads++;return scenario==='unknown'?null:evidence(x,scenario);
 }});
 const first=exercise.start(shop,ready());
 assert.equal((await exercise.verify(shop,first.id)).state,'needs_reconciliation');
 scenario='verified';
 assert.equal((await exercise.verify(shop,first.id)).state,'simulated_verified');
 const second=exercise.start(shop,ready());scenario='declined';
 const declined=await exercise.verify(shop,second.id);
 assert.equal(declined.state,'simulated_declined');assert.equal(declined.moneyReceived,false);
 scenario='verified';
 assert.deepEqual(await exercise.verify(shop,second.id),declined);
 assert.equal(reads,3);
});
