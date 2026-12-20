import { randomUUID } from 'node:crypto';
import { transaction } from './db.mjs';
import { digest, tokenFormat, uuid } from './security.mjs';
import { CheckoutError } from './checkout.mjs';

export async function registerLocalOrder(pool,shop,guest,cart){
 if(!tokenFormat(guest)||!uuid(cart))throw new CheckoutError(422,'invalid');
 const {rows:[{result}]}=await pool.query('SELECT commerce.register_order_with_local_shipping($1,$2,$3) AS result',[shop,digest(guest),cart]);
 const {code,...receipt}=result;
 if(code==='missing')throw new CheckoutError(404,'missing');
 if(code==='expired')throw new CheckoutError(409,'checkout_expired');
 if(!['created','replayed'].includes(code))throw new CheckoutError(422,'invalid');
 return {...receipt,replayed:code==='replayed'};
}
export async function cancelLocalOrder(pool,shop,guest,id){
 if(!tokenFormat(guest)||!uuid(id))throw new CheckoutError(422,'invalid');
 const {rows:[{result}]}=await pool.query('SELECT commerce.cancel_local_order($1,$2,$3) AS result',[shop,digest(guest),id]).catch(error=>{
  if(error.code==='PC024')throw new CheckoutError(409,'return_delivered');
  throw error;
 });
 const {code,...receipt}=result;
 if(code==='missing')throw new CheckoutError(404,'missing');
 if(code==='expired')throw new CheckoutError(409,'checkout_expired');
 if(!['cancelled','replayed'].includes(code))throw new CheckoutError(422,'invalid');
 return {...receipt,status:'cancelled',replayed:code==='replayed'};
}
export async function guestLocalTracking(pool,shop,guest,id){
 if(!tokenFormat(guest)||!uuid(id))throw new CheckoutError(422,'invalid');
 const {rows:[{data}]}=await pool.query('SELECT commerce.guest_local_tracking($1,$2,$3) AS data',[shop,digest(guest),id]);
 if(!data)throw new CheckoutError(404,'missing');
 return data;
}
export async function guestLocalOrders(pool,shop,guest){
 if(!tokenFormat(guest))throw new CheckoutError(422,'invalid');
 const {rows}=await pool.query('SELECT commerce.guest_orders_with_local_shipping($1,$2) AS receipt',[shop,digest(guest)]);
 return rows.map(x=>x.receipt);
}
export async function listLocalOrders(pool,scope){
 return transaction(pool,scope,async(c)=>{
  const {rows:[{allowed}]}=await c.query("SELECT commerce.can_access($1,$2,ARRAY['owner','manager','sales','finance']) AS allowed",[scope.tenant,scope.store]);
  if(!allowed)throw new CheckoutError(404,'missing');
  return (await c.query(`
   SELECT o.id,item_snapshot,goods_subtotal_irr,hold_expires_at,created_at,payment_state,fulfillment_method,
    commerce.can_access(o.tenant_id,o.store_id,ARRAY['owner','manager','sales']) AS can_simulate,
    coalesce((SELECT max(e.step) FROM commerce.local_fulfillment_events e WHERE e.order_id=o.id AND e.tenant_id=o.tenant_id AND e.store_id=o.store_id),0) AS simulation_step,
    (SELECT e.simulation_tracking_code FROM commerce.local_fulfillment_events e
     WHERE e.order_id=o.id AND e.tenant_id=o.tenant_id AND e.store_id=o.store_id AND e.step=2
      AND commerce.can_access(o.tenant_id,o.store_id,ARRAY['owner','manager','sales'])) AS simulation_tracking_code,
    CASE WHEN cancelled_at IS NOT NULL THEN 'cancelled' WHEN hold_expires_at>now() THEN 'held' ELSE 'expired' END AS reservation_status
   FROM commerce.local_orders o WHERE tenant_id=$1 AND store_id=$2 ORDER BY created_at DESC,id DESC LIMIT 50
  `,[scope.tenant,scope.store])).rows;
 });
}

export async function simulateLocalFulfillment(pool,scope,id,expected){
 if(!Number.isInteger(expected)||expected<0||expected>2)throw new CheckoutError(422,'invalid');
 try{
  return await transaction(pool,scope,async(c)=>{
   const {rows:[order]}=await c.query(`SELECT id FROM commerce.local_orders WHERE id=$1 AND tenant_id=$2 AND store_id=$3
    AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','sales'])`,[id,scope.tenant,scope.store]);
   if(!order)throw new CheckoutError(404,'missing');
   await c.query("SELECT pg_advisory_xact_lock(hashtext('local-fulfillment'),hashtext($1::text))",[order.id]);
   const {rows:[{step}]}=await c.query(`SELECT coalesce(max(step),0) AS step FROM commerce.local_fulfillment_events
    WHERE order_id=$1 AND tenant_id=$2 AND store_id=$3`,[id,scope.tenant,scope.store]);
   const {rows:[{is_open}]}=await c.query(`SELECT cancelled_at IS NULL AND hold_expires_at>clock_timestamp() AS is_open
    FROM commerce.local_orders WHERE id=$1 AND tenant_id=$2 AND store_id=$3`,[id,scope.tenant,scope.store]);
   if(!is_open)throw new CheckoutError(409,'simulation_conflict');
   if(step===expected+1)return {simulationStep:step,replayed:true,realShipment:false};
   if(step!==expected)throw new CheckoutError(409,'simulation_conflict');
   await c.query(`INSERT INTO commerce.local_fulfillment_events(id,tenant_id,store_id,order_id,actor_id,step)
    VALUES($1,$2,$3,$4,$5,$6)`,[randomUUID(),scope.tenant,scope.store,id,scope.actor,expected+1]);
   return {simulationStep:expected+1,replayed:false,realShipment:false};
  });
 }catch(e){if(e.code==='PC014')throw new CheckoutError(409,'simulation_conflict');throw e;}
}
