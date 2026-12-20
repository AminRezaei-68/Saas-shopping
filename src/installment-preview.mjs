import { transaction } from './db.mjs';
import { createSchedule } from './installments.mjs';
import { CheckoutError } from './checkout.mjs';

export function sellerInstallmentPreview(pool,scope,input){
 return transaction(pool,scope,async(c)=>{
  const {rows:[store]}=await c.query(`SELECT id FROM commerce.stores WHERE tenant_id=$1 AND id=$2
   AND commerce.can_access(tenant_id,id,ARRAY['owner','manager'])`,[scope.tenant,scope.store]);
  if(!store)throw new CheckoutError(404,'missing');
  if(!Object.keys(input).every(k=>['cashIrr','totalIrr','downIrr','count'].includes(k))||input.cashIrr==='0')
   throw new CheckoutError(422,'installment_preview_invalid');
  const approvedAt=new Date().toISOString();
  try{
   const {cashIrr,totalIrr,downIrr,count}=input;
   const plan=createSchedule({cashIrr,totalIrr,downIrr,count,stepMonths:1,approvedAt});
   return {...plan,referenceAt:approvedAt,simulation:true,contractCreated:false,moneyReceived:false};
  }catch(e){if(e instanceof RangeError)throw new CheckoutError(422,'installment_preview_invalid');throw e;}
 });
}
