import { randomUUID } from 'node:crypto';
import { transaction } from './db.mjs';
import { uuid } from './security.mjs';
export class InventoryError extends Error{constructor(status,code){super(code);this.code=code;this.status=status;}}
const stop=(s,c)=>{throw new InventoryError(s,c);};
export function stockHistory(pool,{actor,tenant,store,sku}){
 return transaction(pool,{actor,tenant,store},async(c)=>{
  const row=(await c.query(`
   SELECT b.on_hand AS stock,b.reserved AS "reservedStock",b.on_hand-b.reserved AS "availableStock",
    COALESCE(h.movements,'[]'::jsonb) AS movements
   FROM commerce.stock_balances b
   LEFT JOIN LATERAL(
    SELECT jsonb_agg(to_jsonb(m) ORDER BY m.created_at DESC,m.id DESC) AS movements FROM (
     SELECT id,created_at,delta,reason,resulting_on_hand,resulting_reserved
     FROM commerce.stock_movements
     WHERE tenant_id=b.tenant_id AND store_id=b.store_id AND sku_id=b.sku_id
     ORDER BY created_at DESC,id DESC LIMIT 20
    ) m
   ) h ON true
   WHERE b.tenant_id=$1 AND b.store_id=$2 AND b.sku_id=$3
    AND commerce.can_access(b.tenant_id,b.store_id,ARRAY['owner','manager','inventory'])
  `,[tenant,store,sku])).rows[0];
  if(!row)stop(404,'missing');
  return row;
 });
}
export async function adjust(pool,{actor,tenant,store,sku},input,key){
 if(!uuid(key)||!Number.isInteger(input.delta)||!input.delta||Math.abs(input.delta)>1_000_000||
  typeof input.reason!=='string'||!input.reason.trim()||[...input.reason.trim()].length>160)stop(422,'invalid');
 const {delta}=input, reason=input.reason.trim();
 return transaction(pool,{actor,tenant,store},async(c)=>{
  const allowed=(await c.query("SELECT commerce.can_access($1,$2,ARRAY['owner','manager','inventory']) AS allowed",[tenant,store])).rows[0].allowed;
  if(!allowed)stop(404,'missing');
  const current=(await c.query('SELECT on_hand,reserved FROM commerce.stock_balances WHERE tenant_id=$1 AND store_id=$2 AND sku_id=$3 FOR UPDATE',[tenant,store,sku])).rows[0];
  if(!current)stop(404,'missing');
  const before=(await c.query('SELECT id,delta,reason,resulting_on_hand AS on_hand,resulting_reserved AS reserved FROM commerce.stock_movements WHERE tenant_id=$1 AND store_id=$2 AND sku_id=$3 AND request_key=$4',[tenant,store,sku,key])).rows[0];
  if(before){
   if(before.delta!==delta||before.reason!==reason)stop(409,'inventory_conflict');
   return {id:before.id,onHand:before.on_hand,reserved:before.reserved,available:before.on_hand-before.reserved,replayed:true};
  }
  const next=current.on_hand+delta;
  if(next<current.reserved||next>2_147_483_647)stop(409,'inventory_unavailable');
  const changed=await c.query('UPDATE commerce.stock_balances SET on_hand=$1 WHERE tenant_id=$2 AND store_id=$3 AND sku_id=$4',[next,tenant,store,sku]);
  if(changed.rowCount!==1)stop(404,'missing');
  const id=randomUUID();
  await c.query(`INSERT INTO commerce.stock_movements(id,tenant_id,store_id,sku_id,actor_id,request_key,delta,reason,resulting_on_hand,resulting_reserved)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[id,tenant,store,sku,actor,key,delta,reason,next,current.reserved]);
  return {id,onHand:next,reserved:current.reserved,available:next-current.reserved,replayed:false};
 });
}
