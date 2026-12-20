import { digest,tokenFormat,uuid } from './security.mjs';
import { slugOk,validPrice } from './catalog.mjs';
import { isShippingCity } from './shipping-cities.mjs';
import { isShippingEta } from './shipping-eta.mjs';
export class CheckoutError extends Error{constructor(status,code,recovery){super(code);this.code=code;this.status=status;this.recovery=recovery;}}
const stop=(s,c)=>{throw new CheckoutError(s,c);};
export async function makeDraft(pool,shop,product,token,key,v){
 if(!tokenFormat(token)||!uuid(key)||!validPrice(v.expectedCashIrr)||!Number.isInteger(v.quantity)||v.quantity<1||v.quantity>10||
  (v.skuId!==undefined&&!uuid(v.skuId)))stop(422,'invalid');
 const result=(await pool.query('SELECT * FROM commerce.reserve_local_checkout($1,$2,$3,$4,$5,$6,$7)',[shop,product,digest(token),key,v.quantity,v.expectedCashIrr,v.skuId??null])).rows[0];
 if(result.code==='missing')stop(404,'missing');
 if(['unavailable','conflict','price_changed'].includes(result.code))stop(409,'checkout_'+result.code);
 if(!['created','replayed'].includes(result.code))stop(422,'invalid');
 return {id:result.draft_id,status:result.state,cashIrr:result.cash_irr,totalIrr:String(BigInt(result.cash_irr)*BigInt(result.quantity)),quantity:result.quantity,expiresAt:result.expires_at,replayed:result.code==='replayed',paymentEnabled:false};
}
function cartItems(input){
 if(!Array.isArray(input.items)||input.items.length<1||input.items.length>8)stop(422,'invalid');
 const items=input.items.map(x=>{
  if(x===null||typeof x!=='object'||Array.isArray(x)||!slugOk(x.product)||
     !Number.isInteger(x.quantity)||x.quantity<1||x.quantity>10||!validPrice(x.expectedCashIrr)||
     (x.skuId!==undefined&&!uuid(x.skuId)))stop(422,'invalid');
  return {product:x.product,quantity:x.quantity,expectedCashIrr:x.expectedCashIrr,...(x.skuId?{skuId:x.skuId.toLowerCase()}:{})};
 });
 if(new Set(items.map(x=>x.product+':'+(x.skuId??''))).size!==items.length||
  items.some(x=>!x.skuId&&items.filter(y=>y.product===x.product).length>1))stop(422,'invalid');
 return items;
}
export async function quoteWeightedShipping(pool,shop,input){
 const items=cartItems(input),city=input.city??null;
 if(city!==null&&!isShippingCity(city))stop(422,'invalid');
 const {rows:[{result}]}=await pool.query('SELECT commerce.public_weighted_shipping($1,$2,$3) AS result',
  [shop,city,JSON.stringify(items)]);
 if(result.code)stop(result.code==='invalid'?422:409,result.code);
 return result;
}
export async function previewCart(pool,shop,input){
 if(!Object.keys(input).every(k=>k==='items'))stop(422,'invalid');
 const items=cartItems(input);
 const {rows:[{result}]}=await pool.query('SELECT commerce.preview_cart_lines($1,$2) AS result',[shop,JSON.stringify(items)]);
 if(result.code==='missing')stop(404,'missing');
 if(result.code)stop(422,'invalid');
 return result;
}
export async function makeCart(pool,shop,guest,key,input){
 if(!tokenFormat(guest)||!uuid(key))stop(422,'invalid');
 const items=cartItems(input);
 const shipping=input.shipping??null;
 if(shipping!==null&&(!['pickup','seller_delivery'].includes(shipping.method)||typeof shipping.cashIrr!=='string'||
   !/^(?:0|[1-9][0-9]{0,17})$/.test(shipping.cashIrr)||!Object.keys(shipping).every(k=>['method','cashIrr','city','eta'].includes(k))||
   (Object.hasOwn(shipping,'eta')&&(shipping.method!=='seller_delivery'||!isShippingEta(shipping.eta)))||
   (Object.hasOwn(shipping,'city')&&(shipping.method!=='seller_delivery'||!isShippingCity(shipping.city)))))stop(422,'invalid');
 const {rows:[{result}]}=await pool.query('SELECT commerce.reserve_cart_with_local_shipping($1,$2,$3,$4,$5) AS result',
  [shop,digest(guest),key,JSON.stringify(items),shipping===null?null:JSON.stringify(shipping)]);
 const {code,recovery,...receipt}=result;
 if(code==='missing')throw new CheckoutError(404,'missing',recovery);
 if(['shipping_required','shipping_changed','shipping_weight_unavailable'].includes(code))stop(409,code);
 if(['unavailable','conflict','price_changed'].includes(code))throw new CheckoutError(409,'checkout_'+code,recovery);
 if(!['created','replayed'].includes(code))stop(422,'invalid');
 return {...receipt,replayed:code==='replayed'};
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
