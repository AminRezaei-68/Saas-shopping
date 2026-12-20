import { transaction } from './db.mjs';
import { digest, tokenFormat, uuid } from './security.mjs';
import { CheckoutError } from './checkout.mjs';

export async function guestLocalReturn(pool,shop,guest,id,write){
 if(!tokenFormat(guest)||!uuid(id))throw new CheckoutError(422,'invalid');
 const {rows:[{result:{code,...request}}]}=await pool.query('SELECT commerce.guest_local_return($1,$2,$3,$4) AS result',[shop,digest(guest),id,write]);
 if(code==='missing')throw new CheckoutError(404,'missing');
 if(code==='ineligible'&&write)throw new CheckoutError(409,'return_ineligible');
 if(!['ineligible','eligible','created','read'].includes(code))throw new CheckoutError(422,'invalid');
 return {created:code==='created',data:{eligible:code!=='ineligible',request:['created','read'].includes(code)?request:null}};
}
export function localReturns(pool,scope,id=null,decision=null){
 return transaction(pool,scope,async(c)=>{
  const {rows:[{allowed}]}=await c.query("SELECT commerce.can_access($1,$2,ARRAY['owner','manager']) AS allowed",[scope.tenant,scope.store]);
  if(!allowed)throw new CheckoutError(404,'missing');
  const args=[scope.tenant,scope.store];
  const cols='id,order_id,requested_at,decision,decided_at';
  if(!id)return (await c.query(`SELECT ${cols} FROM commerce.local_returns WHERE tenant_id=$1 AND store_id=$2
   ORDER BY decided_at NULLS FIRST,requested_at DESC,id LIMIT 50`,args)).rows;
  if(!['approved','declined'].includes(decision))throw new CheckoutError(422,'invalid');
  args.push(id);
  const where='tenant_id=$1 AND store_id=$2 AND id=$3';
  const {rows:[saved]}=await c.query(`UPDATE commerce.local_returns SET decision=$4,decided_at=clock_timestamp(),decided_by=$5
   WHERE ${where} AND decision IS NULL RETURNING ${cols}`,[...args,decision,scope.actor]);
  if(saved)return saved;
  const {rows:[existing]}=await c.query(`SELECT ${cols} FROM commerce.local_returns WHERE ${where}`,args);
  if(!existing)throw new CheckoutError(404,'missing');
  if(existing.decision!==decision)throw new CheckoutError(409,'return_decided');
  return existing;
 });
}
