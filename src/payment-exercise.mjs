import { randomUUID } from 'node:crypto';
import { uuid } from './security.mjs';

export class PaymentExerciseError extends Error {
 constructor(code){super(code);this.code=code;}
}
const stop=code=>{throw new PaymentExerciseError(code);};
const id=x=>uuid(x)?x.toLowerCase():stop('invalid');
const syntheticMerchant=x=>typeof x==='string'&&/^fixture-[a-z0-9][a-z0-9-]{0,31}$/.test(x);
const maxIrr=9000000000000000000n;

function amountForProvider(irr,unit){
 if(typeof irr!=='string'||!/^[1-9][0-9]{0,18}$/.test(irr))stop('invalid_amount');
 const n=BigInt(irr);
 if(n>maxIrr||!['IRR','IRT'].includes(unit))stop('invalid_amount');
 if(unit==='IRT'&&n%10n!==0n)stop('amount_not_exact');
 return String(unit==='IRT'?n/10n:n);
}

/**
 * Offline teaching/test adapter. The provider evidence is a test fixture
 * supplied by the caller of this factory, never by a browser or HTTP request.
 * No database, URL, credentials, payment session, dispatch or ledger writes.
 */
export function createPaymentExercise({clock=Date.now,verifyFixture=async()=>null,maxAttempts=500,verificationTimeoutMs=1000}={}){
 if(typeof clock!=='function'||typeof verifyFixture!=='function'||!Number.isInteger(maxAttempts)||maxAttempts<1||maxAttempts>5000||
  !Number.isInteger(verificationTimeoutMs)||verificationTimeoutMs<1||verificationTimeoutMs>5000)stop('invalid_setup');
 const attempts=new Map(), byRequest=new Map(), byOrder=new Map();
 const scopeKey=scope=>id(scope?.tenant)+':'+id(scope?.store);
 const snapshot=entry=>Object.freeze({
  id:entry.expected.id,orderId:entry.expected.orderId,state:entry.state,reason:entry.reason,
  amountIrr:entry.expected.amountIrr,providerUnit:entry.expected.unit,simulation:true,moneyReceived:false
 });
 function start(scope,input){
  const scoped=scopeKey(scope);
  const key=scoped+':'+id(input?.idempotencyKey), order=scoped+':'+id(input?.orderId);
  const {fixtureMerchant,amountIrr,unit,holdUntil}=input;
  if(!syntheticMerchant(fixtureMerchant)||!Number.isSafeInteger(holdUntil))stop('invalid');
  const units=amountForProvider(amountIrr,unit);
  const payload=JSON.stringify([order,fixtureMerchant,amountIrr,unit,holdUntil]);
  const prior=byRequest.get(key);
  if(prior){
   if(prior.payload!==payload)stop('idempotency_conflict');
   return snapshot(prior);
  }
  if(byOrder.has(order))stop('order_already_attempted');
  const started=clock();
  if(!Number.isSafeInteger(started)||holdUntil<=started||holdUntil-started>900000)stop('hold_invalid');
  if(attempts.size>=maxAttempts)stop('exercise_limit');
  const expected=Object.freeze({
   id:randomUUID(),orderId:id(input.orderId),fixtureMerchant,amountIrr,amountUnits:units,unit,holdUntil,started
  });
  const entry={scoped,expected,payload,state:'awaiting_verification',reason:null,inFlight:null};
  attempts.set(expected.id,entry);byRequest.set(key,entry);byOrder.set(order,entry);
  return snapshot(entry);
 }

 async function verify(scope,attemptId){
  const scoped=scopeKey(scope),entry=attempts.get(id(attemptId));
  if(!entry||entry.scoped!==scoped)stop('missing');
  if(entry.state==='simulated_verified'||entry.state==='simulated_declined')return snapshot(entry);
  if(entry.inFlight)return entry.inFlight;
  const {expected}=entry;
  const reconcile=reason=>{
   entry.state='needs_reconciliation';entry.reason=reason;
   return snapshot(entry);
  };
  entry.inFlight=Promise.resolve().then(async()=>{
   let evidence,timer;
   try{
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('fixture timeout')),verificationTimeoutMs);});
    evidence=await Promise.race([timeout,Promise.resolve().then(()=>verifyFixture(expected))]);
   }catch{return reconcile('provider_unavailable');}
   finally{clearTimeout(timer);}
   if(!evidence||!['verified','declined'].includes(evidence.status))return reconcile('provider_status_unknown');
   if(evidence.attemptId!==expected.id||evidence.fixtureMerchant!==expected.fixtureMerchant||
      evidence.amountUnits!==expected.amountUnits||evidence.unit!==expected.unit)
    return reconcile('evidence_mismatch');
   if(evidence.status==='verified'){
    const checkedAt=clock();
    if(!Number.isSafeInteger(checkedAt)||checkedAt<expected.started||checkedAt>=expected.holdUntil)return reconcile('hold_expired');
   }
   entry.state=evidence.status==='verified'?'simulated_verified':'simulated_declined';
   entry.reason=null;
   return snapshot(entry);
  }).finally(()=>{entry.inFlight=null;});
  return entry.inFlight;
 }
 return Object.freeze({start,verify});
}
