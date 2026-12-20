import { randomUUID } from 'node:crypto';
import { transaction } from './db.mjs';
import { createSchedule } from './installments.mjs';
import { validPrice } from './catalog.mjs';
import { uuid } from './security.mjs';
import { CheckoutError } from './checkout.mjs';

const stop=(status,code)=>{throw new CheckoutError(status,code);};
const fields=(p='')=>`${p}id,${p}sku_id AS "skuId",${p}version,${p}cash_irr::text AS "cashIrr",${p}total_irr::text AS "totalIrr",
 ${p}down_irr::text AS "downIrr",${p}installment_count AS count,${p}schedule,${p}reference_at AS "referenceAt"`;
const exposed=fields();
const draft=row=>({...row,status:'draft',published:false,contractCreated:false,moneyReceived:false});
async function withStore(pool,scope,fn){
 return transaction(pool,scope,async(c)=>{
  const {rows:[store]}=await c.query(`SELECT id FROM commerce.stores WHERE tenant_id=$1 AND id=$2
   AND commerce.can_access(tenant_id,id,ARRAY['owner','manager'])`,[scope.tenant,scope.store]);
  if(!store)stop(404,'missing');
  return fn(c,[scope.tenant,scope.store]);
 });
}

export function sellerInstallmentDrafts(pool,scope){
 return withStore(pool,scope,async(c,args)=>{
  const {rows:skus}=await c.query(`SELECT k.id,o.title,k.label,k.cash_irr::text AS "cashIrr",
   COALESCE((SELECT max(d.version) FROM commerce.local_installment_drafts d
     WHERE d.tenant_id=k.tenant_id AND d.store_id=k.store_id AND d.sku_id=k.id),0) AS version
   FROM commerce.skus k JOIN commerce.offers o ON o.tenant_id=k.tenant_id AND o.store_id=k.store_id AND o.id=k.offer_id
   WHERE k.tenant_id=$1 AND k.store_id=$2 AND k.active AND k.cash_irr>0 AND o.state<>'archived'
   ORDER BY o.title,k.label,k.id LIMIT 100`,args);
  const {rows}=await c.query(`SELECT ${fields('d.')},o.title,k.label,
   CASE WHEN k.active AND k.cash_irr>0 AND o.state<>'archived' THEN k.cash_irr::text END AS "currentCashIrr"
   FROM commerce.local_installment_drafts d
   LEFT JOIN commerce.skus k ON k.tenant_id=d.tenant_id AND k.store_id=d.store_id AND k.id=d.sku_id
   LEFT JOIN commerce.offers o ON o.tenant_id=k.tenant_id AND o.store_id=k.store_id AND o.id=k.offer_id
   WHERE d.tenant_id=$1 AND d.store_id=$2 ORDER BY d.created_at DESC,d.id LIMIT 25`,args);
  return {skus,drafts:rows.map(row=>draft({...row,priceState:row.currentCashIrr===null?'unavailable':
   row.currentCashIrr===row.cashIrr?'matches':'changed'}))};
 });
}

export function saveInstallmentDraft(pool,scope,input){
 return withStore(pool,scope,async(c,args)=>{
  const {skuId,requestId,expectedCashIrr,expectedVersion,totalIrr,downIrr,count}=input;
  if(!Object.keys(input).every(k=>['skuId','requestId','expectedCashIrr','expectedVersion','totalIrr','downIrr','count'].includes(k))||
   !uuid(skuId)||!uuid(requestId)||!Number.isInteger(expectedVersion)||expectedVersion<0||expectedVersion>=1000000||
   !validPrice(expectedCashIrr)||!validPrice(totalIrr)||!validPrice(downIrr)||!Number.isInteger(count))
   stop(422,'installment_preview_invalid');
  const sku=skuId.toLowerCase(),key=requestId.toLowerCase();
  // Serialize revisions for a store. The immutable request ID handles network retries separately.
  await c.query("SELECT pg_advisory_xact_lock(hashtext('local-installment-draft'),hashtext($1::text))",[scope.store]);
  const {rows:[prior]}=await c.query(`SELECT ${exposed} FROM commerce.local_installment_drafts
   WHERE tenant_id=$1 AND store_id=$2 AND request_id=$3`,[...args,key]);
  if(prior){
   if(prior.skuId!==sku||prior.version!==expectedVersion+1||prior.cashIrr!==expectedCashIrr||
      prior.totalIrr!==totalIrr||prior.downIrr!==downIrr||prior.count!==count)stop(409,'installment_draft_changed');
   return {item:draft(prior),replayed:true};
  }
  const {rows:[catalog]}=await c.query(`SELECT k.cash_irr::text AS cash,
   COALESCE((SELECT max(d.version) FROM commerce.local_installment_drafts d
    WHERE d.tenant_id=k.tenant_id AND d.store_id=k.store_id AND d.sku_id=k.id),0) AS version
   FROM commerce.skus k JOIN commerce.offers o ON o.tenant_id=k.tenant_id AND o.store_id=k.store_id AND o.id=k.offer_id
   WHERE k.tenant_id=$1 AND k.store_id=$2 AND k.id=$3 AND k.active AND k.cash_irr>0 AND o.state<>'archived'`,[...args,sku]);
  if(!catalog)stop(404,'missing');
  if(catalog.cash!==expectedCashIrr||catalog.version!==expectedVersion)stop(409,'installment_draft_changed');
  const referenceAt=new Date().toISOString();
  let plan;
  try{plan=createSchedule({cashIrr:catalog.cash,totalIrr,downIrr,count,approvedAt:referenceAt});}
  catch(e){if(e instanceof RangeError)stop(422,'installment_preview_invalid');throw e;}
  const {rows:[saved]}=await c.query(`INSERT INTO commerce.local_installment_drafts
   (id,tenant_id,store_id,sku_id,actor_id,request_id,version,cash_irr,total_irr,down_irr,installment_count,schedule,reference_at)
   SELECT $1,k.tenant_id,k.store_id,k.id,$5,$6,$7,k.cash_irr,$9,$10,$11,$12,$13
   FROM commerce.skus k JOIN commerce.offers o ON o.tenant_id=k.tenant_id AND o.store_id=k.store_id AND o.id=k.offer_id
   WHERE k.tenant_id=$2 AND k.store_id=$3 AND k.id=$4 AND k.cash_irr=$8 AND k.active AND o.state<>'archived'
   RETURNING ${exposed}`,[randomUUID(),...args,sku,scope.actor,key,expectedVersion+1,catalog.cash,totalIrr,downIrr,count,JSON.stringify(plan.lines),referenceAt]);
  if(!saved)stop(409,'installment_draft_changed');
  await c.query(`INSERT INTO commerce.audit_events(id,tenant_id,store_id,actor_id,kind,target_id)
   VALUES($1,$2,$3,$4,'installment.draft.created',$5)`,[randomUUID(),...args,scope.actor,saved.id]);
  return {item:draft(saved),replayed:false};
 });
}
