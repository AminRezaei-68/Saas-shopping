import { transaction } from './db.mjs';
import { digest, tokenFormat, uuid } from './security.mjs';
import { CheckoutError } from './checkout.mjs';

export async function guestSupport(pool,shop,guest,id,reason){
 if(!tokenFormat(guest)||!uuid(id)||(reason!==null&&!['order_question','return_question','other'].includes(reason)))throw new CheckoutError(422,'invalid');
 const {rows:[{result}]}=await pool.query('SELECT commerce.guest_local_support($1,$2,$3,$4) AS result',[shop,digest(guest),id,reason]);
 const {code,...request}=result;
 if(code==='missing')throw new CheckoutError(404,'missing');
 if(code==='conflict')throw new CheckoutError(409,'support_exists');
 if(!['created','read','empty'].includes(code))throw new CheckoutError(422,'invalid');
 return {created:code==='created',request:code==='empty'?null:request};
}
export function localSupportQueue(pool,scope,id=null){
 return transaction(pool,scope,async(c)=>{
  const {rows:[{allowed}]}=await c.query("SELECT commerce.can_access($1,$2,ARRAY['owner','manager','support']) AS allowed",[scope.tenant,scope.store]);
  if(!allowed)throw new CheckoutError(404,'missing');
  if(id){
   const {rows:[result]}=await c.query(`UPDATE commerce.local_support_requests SET reviewed_at=clock_timestamp(),reviewer_id=$4
    WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND reviewed_at IS NULL RETURNING id,reviewed_at`,[scope.tenant,scope.store,id,scope.actor]);
   if(result)return result;
   const {rows:[existing]}=await c.query(`SELECT id,reviewed_at FROM commerce.local_support_requests WHERE tenant_id=$1 AND store_id=$2 AND id=$3`,[scope.tenant,scope.store,id]);
   if(!existing)throw new CheckoutError(404,'missing');
   return existing;
  }
  return (await c.query(`SELECT id,order_id,reason,created_at,reviewed_at FROM commerce.local_support_requests
   WHERE tenant_id=$1 AND store_id=$2 ORDER BY reviewed_at NULLS FIRST,created_at DESC,id LIMIT 50`,[scope.tenant,scope.store])).rows;
 });
}
