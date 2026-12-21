import { isDeepStrictEqual } from 'node:util';

// A synthetic acceptance checklist for future sandbox evidence, not a payment
// adapter, database operation, or executable settlement rule.
const scenarios=['accepted','declined','duplicate','unknown','expired','mismatch'];
const states=['awaiting','confirmed','declined','needs_review'];
const snapshotKeys=['orderState','physical','reserved','available','confirmations','receipt'];
const fixtureId=x=>typeof x==='string'&&/^fixture-[a-z0-9][a-z0-9-]{0,31}$/.test(x);
const integer=(x,max=1_000_000_000)=>Number.isInteger(x)&&x>=0&&x<=max;

function exact(input,keys){
 return input!==null&&typeof input==='object'&&!Array.isArray(input)&&
  Object.keys(input).length===keys.length&&keys.every(key=>Object.hasOwn(input,key));
}
function valid(snapshot){
 return exact(snapshot,snapshotKeys)&&states.includes(snapshot.orderState)&&
  ['physical','reserved','available','confirmations'].every(key=>integer(snapshot[key]))&&
  snapshot.reserved<=snapshot.physical&&snapshot.available===snapshot.physical-snapshot.reserved&&
  (snapshot.receipt===null||fixtureId(snapshot.receipt));
}
function unchanged(a,b){
 return ['physical','reserved','available','confirmations','receipt'].every(key=>a[key]===b[key]);
}
function eligibleStart(s,n){
 return s.orderState==='awaiting'&&s.reserved>=n&&s.receipt===null&&s.confirmations===0;
}
function checked(entry){
 const keys=['scenario','quantity','before','after',...(entry?.scenario==='declined'?['reservationPolicy']:[])];
 if(!exact(entry,keys)||!scenarios.includes(entry.scenario)||!integer(entry.quantity,10)||entry.quantity===0||
    !valid(entry.before)||!valid(entry.after))return false;
 const {before:b,after:a,quantity:n,scenario}=entry;
 if(scenario==='duplicate')return b.orderState==='confirmed'&&b.confirmations===1&&fixtureId(b.receipt)&&isDeepStrictEqual(b,a);
 if(!eligibleStart(b,n))return false;
 if(scenario==='accepted')return a.orderState==='confirmed'&&a.physical===b.physical-n&&a.reserved===b.reserved-n&&
  a.available===b.available&&a.confirmations===1&&fixtureId(a.receipt);
 if(scenario==='declined'){
  if(!['hold','release'].includes(entry.reservationPolicy))return false;
  const released=entry.reservationPolicy==='release'?n:0;
  return a.orderState==='declined'&&a.physical===b.physical&&a.reserved===b.reserved-released&&
   a.available===b.available+released&&a.confirmations===0&&a.receipt===null;
 }
 if(scenario==='expired')return a.orderState==='needs_review'&&a.physical===b.physical&&a.reserved===b.reserved-n&&
   a.available===b.available+n&&a.confirmations===0&&a.receipt===null;
 return a.orderState==='needs_review'&&unchanged(a,b);
}

export function checkPaymentSandboxFixture(evidence){
 if(!exact(evidence,['kind','scenarios'])||evidence.kind!=='synthetic-only'||
     !Array.isArray(evidence.scenarios)||evidence.scenarios.length!==scenarios.length){
  return {ok:false,code:'invalid_shape',officialSandboxVerified:false};
 }
 const entries=new Map();
 for(const entry of evidence.scenarios){
  if(!checked(entry)||entries.has(entry.scenario))return {ok:false,code:'invalid_scenario',officialSandboxVerified:false};
  entries.set(entry.scenario,entry);
 }
 const accepted=entries.get('accepted'),duplicate=entries.get('duplicate');
 if(accepted.quantity!==duplicate.quantity||!isDeepStrictEqual(accepted.after,duplicate.before)){
  return {ok:false,code:'unrelated_replay',officialSandboxVerified:false};
 }
 return {ok:true,verifiedSyntheticScenarios:entries.size,officialSandboxVerified:false,livePaymentsEnabled:false};
}
