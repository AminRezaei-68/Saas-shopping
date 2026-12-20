import { randomUUID } from 'node:crypto';
import { transaction } from './db.mjs';
import { uuid } from './security.mjs';
import { CheckoutError } from './checkout.mjs';

const methods=['pickup','seller_delivery'];
async function ensureScope(c,s){
 const {rows:[store]}=await c.query(`SELECT id FROM commerce.stores WHERE tenant_id=$1 AND id=$2
  AND commerce.can_access(tenant_id,id,ARRAY['owner','manager'])`,[s.tenant,s.store]);
 if(!store)throw new CheckoutError(404,'missing');
}
export function localShippingSettings(pool,scope){
 return transaction(pool,scope,async(c)=>{
  await ensureScope(c,scope);
  const {rows}=await c.query(`SELECT method,cash_irr::text AS "cashIrr",enabled,revision FROM commerce.local_shipping_methods
    WHERE tenant_id=$1 AND store_id=$2`,[scope.tenant,scope.store]);
  return methods.map(method=>rows.find(x=>x.method===method)??{method,cashIrr:null,enabled:false,revision:null});
 });
}
export function saveLocalShipping(pool,scope,method,input){
 if(!methods.includes(method)||Object.keys(input).length!==3||
   (input.expected!==null&&!uuid(input.expected))||typeof input.enabled!=='boolean'||typeof input.cashIrr!=='string'||
   !/^(?:0|[1-9][0-9]{0,17})$/.test(input.cashIrr)||(method==='pickup'&&input.cashIrr!=='0'))throw new CheckoutError(422,'invalid');
 return transaction(pool,scope,async(c)=>{
  await ensureScope(c,scope);
  const revision=randomUUID(), values=[scope.tenant,scope.store,method,input.cashIrr,input.enabled,revision];
  const returning='RETURNING method,cash_irr::text AS "cashIrr",enabled,revision';
  const sql=input.expected===null
   ? `INSERT INTO commerce.local_shipping_methods(tenant_id,store_id,method,cash_irr,enabled,revision)
     VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,store_id,method) DO NOTHING ${returning}`
   : `UPDATE commerce.local_shipping_methods SET cash_irr=$4,enabled=$5,revision=$6
     WHERE tenant_id=$1 AND store_id=$2 AND method=$3 AND revision=$7 ${returning}`;
  if(input.expected!==null)values.push(input.expected);
  const {rows:[saved]}=await c.query(sql,values);
  if(!saved)throw new CheckoutError(409,'shipping_settings_changed');
  await c.query(`INSERT INTO commerce.audit_events(id,tenant_id,store_id,actor_id,kind,target_id)
   VALUES($1,$2,$3,$4,$5,$6)`,[randomUUID(),scope.tenant,scope.store,scope.actor,'shipping.'+method+'.updated',revision]);
  return saved;
 });
}
