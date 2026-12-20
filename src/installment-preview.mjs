import { transaction } from './db.mjs';
import { createSchedule,validSellerInterval } from './installments.mjs';
import { CheckoutError } from './checkout.mjs';

export function sellerInstallmentPreview(pool,scope,input){
 return transaction(pool,scope,async(c)=>{
  const {rows:[store]}=await c.query(`SELECT id FROM commerce.stores WHERE tenant_id=$1 AND id=$2
   AND commerce.can_access(tenant_id,id,ARRAY['owner','manager'])`,[scope.tenant,scope.store]);
  if(!store)throw new CheckoutError(404,'missing');
  const stepMonths=Object.hasOwn(input,'stepMonths')?input.stepMonths:1;
  if(!Object.keys(input).every(k=>['cashIrr','totalIrr','downIrr','count','stepMonths'].includes(k))||input.cashIrr==='0'||!validSellerInterval(stepMonths))
   throw new CheckoutError(422,'installment_preview_invalid');
  const approvedAt=new Date().toISOString();
  try{
   const {cashIrr,totalIrr,downIrr,count}=input;
   const plan=createSchedule({cashIrr,totalIrr,downIrr,count,stepMonths,approvedAt});
   return {...plan,referenceAt:approvedAt,simulation:true,contractCreated:false,moneyReceived:false};
  }catch(e){if(e instanceof RangeError)throw new CheckoutError(422,'installment_preview_invalid');throw e;}
 });
}
