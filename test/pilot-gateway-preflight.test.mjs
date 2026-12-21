import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {checkPilotGatewayPreflight as check} from '../tools/check-pilot-gateway-preflight.mjs';

const keys=['providerSelected','sandboxAccessAvailable','callbackAgreed','externalTestAuthorized','isolatedEnvironmentPrepared'];
const input=(yes=false)=>({prerequisites:Object.fromEntries(keys.map(k=>[k,yes])),syntheticEvidence:null});
const start={orderState:'awaiting',physical:3,reserved:1,available:2,confirmations:0,receipt:null};
const confirmed={...start,orderState:'confirmed',physical:2,reserved:0,confirmations:1,receipt:'fixture-local'};
const review={...start,orderState:'needs_review'};
const fixture=()=>({kind:'synthetic-only',scenarios:[
 {scenario:'accepted',quantity:1,before:start,after:confirmed},
 {scenario:'duplicate',quantity:1,before:confirmed,after:confirmed},
 {scenario:'declined',quantity:1,reservationPolicy:'hold',before:start,after:{...start,orderState:'declined'}},
 {scenario:'unknown',quantity:1,before:start,after:review},
 {scenario:'expired',quantity:1,before:start,after:{...review,reserved:0,available:3}},
 {scenario:'mismatch',quantity:1,before:start,after:review},
]});
function locked(result){
 for(const key of ['officialSandboxVerified','externalTestAuthorizedByTool','livePaymentsEnabled','releaseApproved']){
  assert.equal(result[key],false,key);
 }
}
test('default is offline with all prerequisites outstanding',()=>{
 const result=check();
 locked(result);
 assert.equal(result.stage,'prerequisites_incomplete');
 assert.deepEqual(result.declaredOutstanding,keys);
});
test('six consistent synthetic scenarios are not provider evidence',()=>{
 const result=check({...input(),syntheticEvidence:fixture()});
 locked(result);
 assert.equal(result.stage,'synthetic_evidence_only');
 assert.equal(result.verifiedSyntheticScenarios,6);
 assert.deepEqual(result.declaredOutstanding,keys);
 const fakeOfficial=check({...input(),syntheticEvidence:{...fixture(),kind:'official'}});
 locked(fakeOfficial);
 assert.equal(fakeOfficial.code,'synthetic_evidence');
});
test('each prerequisite is independent and all declarations still leave the official result pending',()=>{
 for(const syntheticEvidence of [null,fixture()]){
  const result=check({...input(true),syntheticEvidence});
  locked(result);
  assert.equal(result.stage,'official_sandbox_evidence_pending');
  assert.deepEqual(result.declaredOutstanding,[]);
 }
 for(const key of keys){
  const mostly=input(true);
  mostly.prerequisites[key]=false;
  assert.deepEqual(check(mostly).declaredOutstanding,[key]);
  mostly.prerequisites[key]='yes';
  assert.equal(check(mostly).validChecklist,false);
 }
});
test('CLI only accepts bounded stdin and never echoes rejected data',()=>{
 const cli=fileURLToPath(new URL('../tools/check-pilot-gateway-preflight.mjs',import.meta.url));
 function run(args,input,code,rCode){
  const r=spawnSync(process.execPath,[cli,...args],{input,encoding:'utf8',timeout:3000});
  assert.equal(r.status,code,r.stderr||r.error?.message);
  assert.equal(r.stderr,'');
  assert.doesNotMatch(r.stdout,/must-not-echo/);
  const output=JSON.parse(r.stdout);
  locked(output);
  if(rCode)assert.equal(output.code,rCode);
  return output;
 }
 assert.equal(run([],undefined,0).stage,'prerequisites_incomplete');
 assert.equal(run(['--stdin'],JSON.stringify(input(true)),0).stage,'official_sandbox_evidence_pending');
 run(['must-not-echo'],undefined,2,'usage');
 run(['--stdin'],'{invalid must-not-echo',2,'invalid_json');
 run(['--stdin'],JSON.stringify({...input(),secret:'must-not-echo'}),2,'checklist_shape');
 run(['--stdin'],'must-not-echo'.repeat(1500),2,'input_limit');
});
