import { digest,tokenFormat,uuid } from './security.mjs';
import { validPrice } from './catalog.mjs';
export class CheckoutError extends Error{constructor(status,code){super(code);this.code=code;this.status=status;}}
const stop=(s,c)=>{throw new CheckoutError(s,c);};
export async function makeDraft(pool,shop,product,token,key,v){
 if(!tokenFormat(token)||!uuid(key)||!validPrice(v.expectedCashIrr)||!Number.isInteger(v.quantity)||v.quantity<1||v.quantity>10)stop(422,'invalid');
 const result=(await pool.query('SELECT * FROM commerce.reserve_local_checkout($1,$2,$3,$4,$5,$6)',[shop,product,digest(token),key,v.quantity,v.expectedCashIrr])).rows[0];
 if(result.code==='missing')stop(404,'missing');
 if(['unavailable','conflict','price_changed'].includes(result.code))stop(409,'checkout_'+result.code);
 if(!['created','replayed'].includes(result.code))stop(422,'invalid');
 return {id:result.draft_id,status:result.state,cashIrr:result.cash_irr,totalIrr:String(BigInt(result.cash_irr)*BigInt(result.quantity)),quantity:result.quantity,expiresAt:result.expires_at,replayed:result.code==='replayed',paymentEnabled:false};
}
export function expirationWorker(pool,warn=console.error){
 let pending=false;
 const run=async()=>{
  if(pending)return;pending=true;
  try{await pool.query('SELECT commerce.expire_local_checkout(100)');}
  catch{warn(JSON.stringify({event:'checkout_expiry_failed'}));}
  finally{pending=false;}
 };
 const timer=setInterval(run,10_000);timer.unref();void run();
 return ()=>clearInterval(timer);
}
