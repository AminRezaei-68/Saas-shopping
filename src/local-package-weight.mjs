import { randomUUID } from 'node:crypto';
import { transaction } from './db.mjs';
import { uuid } from './security.mjs';
import { CheckoutError } from './checkout.mjs';

export function saveLocalPackageWeight(pool,scope,input){
 if(!input||Object.keys(input).length!==2||(input.expected!==null&&!uuid(input.expected))||
    (input.grams!==null&&(!Number.isInteger(input.grams)||input.grams<1||input.grams>100000)))throw new CheckoutError(422,'invalid');
 return transaction(pool,scope,async(c)=>{
  const keys=[scope.tenant,scope.store,scope.sku];
  const visible=await c.query(`SELECT id FROM commerce.skus WHERE tenant_id=$1 AND store_id=$2 AND id=$3
   AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager'])`,keys);
  if(!visible.rowCount)throw new CheckoutError(404,'missing');
  const revision=randomUUID(), args=[...keys,input.grams,revision];
  const returning='RETURNING weight_g AS grams,revision';
  const sql=input.expected===null
   ? `INSERT INTO commerce.local_sku_package_weights(tenant_id,store_id,sku_id,weight_g,revision)
     VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,store_id,sku_id) DO NOTHING ${returning}`
   : `UPDATE commerce.local_sku_package_weights SET weight_g=$4,revision=$5 WHERE tenant_id=$1 AND store_id=$2 AND sku_id=$3 AND revision=$6 ${returning}`;
  if(input.expected!==null)args.push(input.expected);
  const {rows:[saved]}=await c.query(sql,args);
  if(!saved)throw new CheckoutError(409,'package_weight_changed');
  await c.query(`INSERT INTO commerce.audit_events(id,tenant_id,store_id,actor_id,kind,target_id)
   VALUES($1,$2,$3,$4,'catalog.package_weight.updated',$5)`,[randomUUID(),scope.tenant,scope.store,scope.actor,scope.sku]);
  return saved;
 });
}
