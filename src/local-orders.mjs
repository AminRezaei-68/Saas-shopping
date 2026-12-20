import { transaction } from './db.mjs';
import { digest, tokenFormat, uuid } from './security.mjs';
import { CheckoutError } from './checkout.mjs';

export async function registerLocalOrder(pool,shop,guest,cart){
 if(!tokenFormat(guest)||!uuid(cart))throw new CheckoutError(422,'invalid');
 const {rows:[{result}]}=await pool.query('SELECT commerce.register_local_order($1,$2,$3) AS result',[shop,digest(guest),cart]);
 const {code,...receipt}=result;
 if(code==='missing')throw new CheckoutError(404,'missing');
 if(code==='expired')throw new CheckoutError(409,'checkout_expired');
 if(!['created','replayed'].includes(code))throw new CheckoutError(422,'invalid');
 return {...receipt,replayed:code==='replayed'};
}
export async function cancelLocalOrder(pool,shop,guest,id){
 if(!tokenFormat(guest)||!uuid(id))throw new CheckoutError(422,'invalid');
 const {rows:[{result}]}=await pool.query('SELECT commerce.cancel_local_order($1,$2,$3) AS result',[shop,digest(guest),id]);
 const {code,...receipt}=result;
 if(code==='missing')throw new CheckoutError(404,'missing');
 if(code==='expired')throw new CheckoutError(409,'checkout_expired');
 if(!['cancelled','replayed'].includes(code))throw new CheckoutError(422,'invalid');
 return {...receipt,status:'cancelled',replayed:code==='replayed'};
}
export async function listLocalOrders(pool,scope){
 return transaction(pool,scope,async(c)=>{
  const {rows:[{allowed}]}=await c.query("SELECT commerce.can_access($1,$2,ARRAY['owner','manager','sales','finance']) AS allowed",[scope.tenant,scope.store]);
  if(!allowed)throw new CheckoutError(404,'missing');
  return (await c.query(`
   SELECT id,item_snapshot,goods_subtotal_irr,hold_expires_at,created_at,payment_state,
    CASE WHEN cancelled_at IS NOT NULL THEN 'cancelled' WHEN hold_expires_at>now() THEN 'held' ELSE 'expired' END AS reservation_status
   FROM commerce.local_orders WHERE tenant_id=$1 AND store_id=$2 ORDER BY created_at DESC,id DESC LIMIT 50
  `,[scope.tenant,scope.store])).rows;
 });
}
