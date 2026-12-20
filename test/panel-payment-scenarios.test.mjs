import test from 'node:test';
import assert from 'node:assert/strict';
import { merchantForPanelExercise, verifyPanelExerciseFixture } from '../src/panel-payment-scenarios.mjs';

test('seller preview fixtures cannot turn unknown or unrecognized results into successful payment',async()=>{
 const expected={id:'attempt',amountUnits:'570000',unit:'IRR'};
 for(const [scenario,result] of [['approve','verified'],['decline','declined'],['unknown',undefined]]){
  const fixtureMerchant=merchantForPanelExercise(scenario);
  const proof=await verifyPanelExerciseFixture({...expected,fixtureMerchant});
  assert.equal(proof?.status,result);
  if(proof)assert.deepEqual(proof,{status:result,attemptId:expected.id,fixtureMerchant,amountUnits:expected.amountUnits,unit:expected.unit});
 }
 assert.equal(merchantForPanelExercise('constructor'),undefined);
 assert.equal(merchantForPanelExercise(null),undefined);
 assert.equal(await verifyPanelExerciseFixture({...expected,fixtureMerchant:'fixture-other'}),null);
});
