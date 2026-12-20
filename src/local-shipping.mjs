import { randomUUID } from 'node:crypto';
import { transaction } from './db.mjs';
import { uuid } from './security.mjs';
import { CheckoutError } from './checkout.mjs';
import { isShippingCity,shippingCities } from './shipping-cities.mjs';

const methods=['pickup','seller_delivery'];
async function ensureScope(c,s){
 const {rows:[store]}=await c.query(`SELECT id FROM commerce.stores WHERE tenant_id=$1 AND id=$2
  AND commerce.can_access(tenant_id,id,ARRAY['owner','manager'])`,[s.tenant,s.store]);
 if(!store)throw new CheckoutError(404,'missing');
}
export function localShippingSettings(pool,scope){
 return transaction(pool,scope,async(c)=>{
  await ensureScope(c,scope);
  const {rows}=await c.query(`SELECT method,cash_irr::text AS "cashIrr",enabled,revision,coverage,city_rates AS "cityRates",free_above_irr::text AS "freeAboveIrr",weight_per_kg_irr::text AS "weightPerKgIrr" FROM commerce.local_shipping_methods
    WHERE tenant_id=$1 AND store_id=$2`,[scope.tenant,scope.store]);
  return methods.map(method=>{
   const row=rows.find(x=>x.method===method)??{method,cashIrr:null,enabled:false,revision:null,coverage:null,cityRates:{},freeAboveIrr:null,weightPerKgIrr:null};
   return method==='seller_delivery'?{...row,cities:shippingCities}:row;
  });
 });
}
export function saveLocalShipping(pool,scope,method,input){
 const hasCoverage=Object.hasOwn(input,'coverage'), coverage=input.coverage;
 const hasRates=Object.hasOwn(input,'cityRates'), rates=input.cityRates;
 const hasWeight=Object.hasOwn(input,'weightPerKgIrr'),weight=input.weightPerKgIrr;
 if(hasWeight&&(method!=='seller_delivery'||(weight!==null&&(typeof weight!=='string'||!/^[1-9][0-9]{0,17}$/.test(weight)))))throw new CheckoutError(422,'invalid');
 const hasFree=Object.hasOwn(input,'freeAboveIrr'), free=input.freeAboveIrr;
 if(hasFree&&(method!=='seller_delivery'||(free!==null&&(typeof free!=='string'||!/^[1-9][0-9]{0,17}$/.test(free)))))throw new CheckoutError(422,'invalid');

 if(hasRates&&(!hasCoverage||method!=='seller_delivery'||!rates||typeof rates!=='object'||Array.isArray(rates)||
   Object.entries(rates).some(([city,value])=>!isShippingCity(city)||!Array.isArray(coverage)||!coverage.includes(city)||
     typeof value!=='string'||!/^(?:0|[1-9][0-9]{0,17})$/.test(value))))throw new CheckoutError(422,'invalid');
 if(hasCoverage&&(method!=='seller_delivery'||(coverage!==null&&(!Array.isArray(coverage)||coverage.length<1||coverage.length>7||
    !coverage.every(isShippingCity)||new Set(coverage).size!==coverage.length))))throw new CheckoutError(422,'invalid');
 if(!methods.includes(method)||!Object.keys(input).every(k=>['expected','enabled','cashIrr','coverage','cityRates','freeAboveIrr','weightPerKgIrr'].includes(k))||
   (input.expected!==null&&!uuid(input.expected))||typeof input.enabled!=='boolean'||typeof input.cashIrr!=='string'||
   !/^(?:0|[1-9][0-9]{0,17})$/.test(input.cashIrr)||(method==='pickup'&&input.cashIrr!=='0'))throw new CheckoutError(422,'invalid');
 return transaction(pool,scope,async(c)=>{
  await ensureScope(c,scope);
  const revision=randomUUID(), values=[scope.tenant,scope.store,method,input.cashIrr,input.enabled,revision,coverage??null,JSON.stringify(rates??{}),free??null,weight??null];
  const returning='RETURNING method,cash_irr::text AS "cashIrr",enabled,revision,coverage,city_rates AS "cityRates",free_above_irr::text AS "freeAboveIrr",weight_per_kg_irr::text AS "weightPerKgIrr"';
  const sql=input.expected===null
   ? `INSERT INTO commerce.local_shipping_methods(tenant_id,store_id,method,cash_irr,enabled,revision,coverage,city_rates,free_above_irr,weight_per_kg_irr)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(tenant_id,store_id,method) DO NOTHING ${returning}`
   : `UPDATE commerce.local_shipping_methods SET cash_irr=$4,enabled=$5,revision=$6,coverage=CASE WHEN $12::boolean THEN $7::text[] ELSE coverage END,
       city_rates=CASE WHEN $13::boolean THEN $8::jsonb WHEN $12::boolean THEN
        COALESCE((SELECT jsonb_object_agg(city,amount) FROM jsonb_each(city_rates) e(city,amount) WHERE city=ANY($7::text[])),'{}'::jsonb)
        ELSE city_rates END,free_above_irr=CASE WHEN $14::boolean THEN $9::numeric ELSE free_above_irr END,weight_per_kg_irr=CASE WHEN $15::boolean THEN $10::numeric ELSE weight_per_kg_irr END
     WHERE tenant_id=$1 AND store_id=$2 AND method=$3 AND revision=$11 ${returning}`;
  if(input.expected!==null)values.push(input.expected,hasCoverage,hasRates,hasFree,hasWeight);
  const {rows:[saved]}=await c.query(sql,values);
  if(!saved)throw new CheckoutError(409,'shipping_settings_changed');
  await c.query(`INSERT INTO commerce.audit_events(id,tenant_id,store_id,actor_id,kind,target_id)
   VALUES($1,$2,$3,$4,$5,$6)`,[randomUUID(),scope.tenant,scope.store,scope.actor,'shipping.'+method+'.updated',revision]);
  return saved;
 });
}
