import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPaymentSandboxFixture } from '../tools/check-payment-sandbox-fixture.mjs';
const start=()=>({orderState:'awaiting',physical:3,reserved:1,available:2,confirmations:0,receipt:null});
function evidence(){
 const accepted={...start(),orderState:'confirmed',physical:2,reserved:0,confirmations:1,receipt:'fixture-receipt'};
 return {kind:'synthetic-only',scenarios:[
  {scenario:'accepted',quantity:1,before:start(),after:accepted},
  {scenario:'duplicate',quantity:1,before:{...accepted},after:{...accepted}},
  {scenario:'declined',quantity:1,before:start(),after:{...start(),orderState:'declined',reserved:0,available:3},reservationPolicy:'release'},
  {scenario:'unknown',quantity:1,before:start(),after:{...start(),orderState:'needs_review'}},
  {scenario:'expired',quantity:1,before:start(),after:{...start(),orderState:'needs_review',reserved:0,available:3}},
  {scenario:'mismatch',quantity:1,before:start(),after:{...start(),orderState:'needs_review'}}
 ]};
}
test('synthetic acceptance and duplicate record only one confirmation and never authorize live payments',()=>{
 const input=evidence(),original=structuredClone(input);
 assert.deepEqual(checkPaymentSandboxFixture(input),{ok:true,verifiedSyntheticScenarios:6,officialSandboxVerified:false,livePaymentsEnabled:false});
 assert.deepEqual(input,original);
 input.scenarios[1].after.confirmations=2;
 assert.equal(checkPaymentSandboxFixture(input).ok,false);
});
test('unknown, declined and expired do not consume stock and must follow the stated reservation policy',()=>{
 for(const index of [2,3,4,5]){
  const input=evidence(),entry=input.scenarios[index];
  entry.after.physical-=1;entry.after.available-=1;
  assert.equal(checkPaymentSandboxFixture(input).ok,false);
 }
 const hold=evidence();
 hold.scenarios[2].reservationPolicy='hold';
 hold.scenarios[2].after={...start(),orderState:'declined'};
 assert.equal(checkPaymentSandboxFixture(hold).ok,true);
});
test('replays must match the original receipt, quantity and counters',()=>{
 const input=evidence();
 input.scenarios[1].before.receipt='fixture-other';
 input.scenarios[1].after.receipt='fixture-other';
 assert.equal(checkPaymentSandboxFixture(input).code,'unrelated_replay');
});
test('accepts only a complete synthetic proof and rejects extra sensitive fields without echo',()=>{
 const extra=evidence();extra.scenarios[0].before.secret='not-to-be-logged';
 const invalid=checkPaymentSandboxFixture(extra);
 assert.deepEqual(invalid,{ok:false,code:'invalid_scenario',officialSandboxVerified:false});
 const incomplete=evidence();incomplete.scenarios.pop();
 assert.equal(checkPaymentSandboxFixture(incomplete).code,'invalid_shape');
 const duplicate=evidence();duplicate.scenarios[5]=duplicate.scenarios[3];
 assert.equal(checkPaymentSandboxFixture(duplicate).ok,false);
 const official=evidence();official.kind='official';
 assert.equal(checkPaymentSandboxFixture(official).officialSandboxVerified,false);
});
