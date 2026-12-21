import {pathToFileURL} from 'node:url';
import {checkPaymentSandboxFixture} from './check-payment-sandbox-fixture.mjs';

const prereqNames=['providerSelected','sandboxAccessAvailable','callbackAgreed','externalTestAuthorized','isolatedEnvironmentPrepared'];
const MAX_BYTES=16_384;
const locked={
 mode:'offline-checklist-only',
 officialSandboxVerified:false,
 externalTestAuthorizedByTool:false,
 livePaymentsEnabled:false,
 releaseApproved:false,
};
const exact=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&
 Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const invalid=code=>({...locked,validChecklist:false,stage:'invalid_input',code});
const empty=()=>({prerequisites:Object.fromEntries(prereqNames.map(k=>[k,false])),syntheticEvidence:null});

export function checkPilotGatewayPreflight(input=empty()){
 if(!exact(input,['prerequisites','syntheticEvidence'])||!exact(input.prerequisites,prereqNames)||
    prereqNames.some(k=>typeof input.prerequisites[k]!=='boolean'))return invalid('checklist_shape');
 const synthetic=input.syntheticEvidence===null?null:checkPaymentSandboxFixture(input.syntheticEvidence);
 if(synthetic&&!synthetic.ok)return invalid('synthetic_evidence');
 const outstanding=prereqNames.filter(k=>!input.prerequisites[k]);
 // These booleans are declarations only. This tool cannot authenticate a
 // provider, confirm permissions, verify payments, or authorize a release.
 const stage=outstanding.length===0?'official_sandbox_evidence_pending':
  synthetic?'synthetic_evidence_only':'prerequisites_incomplete';
 return {...locked,validChecklist:true,stage,declaredOutstanding:outstanding,
  verifiedSyntheticScenarios:synthetic?.verifiedSyntheticScenarios??0};
}

async function cli(args){
 if(!args.length)return checkPilotGatewayPreflight();
 if(args.length!==1||args[0]!=='--stdin')return invalid('usage');
 try{
  const chunks=[];
  let size=0;
  for await(const data of process.stdin){
   size+=data.length;
   if(size>MAX_BYTES)return invalid('input_limit');
   chunks.push(data);
  }
  return checkPilotGatewayPreflight(JSON.parse(Buffer.concat(chunks).toString('utf8')));
 }catch{
  return invalid('invalid_json');
 }
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const result=await cli(process.argv.slice(2));
 console.log(JSON.stringify(result));
 process.exitCode=result.validChecklist?0:2;
}
