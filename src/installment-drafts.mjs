import { randomUUID } from 'node:crypto';
import { transaction } from './db.mjs';
import { createSchedule,validSellerInterval,installmentBalancePreview } from './installments.mjs';
import { validPrice } from './catalog.mjs';
import { uuid } from './security.mjs';
import { CheckoutError } from './checkout.mjs';

const stop=(status,code)=>{throw new CheckoutError(status,code);};
const fields=(p='')=>`${p}id,${p}sku_id AS "skuId",${p}version,${p}cash_irr::text AS "cashIrr",${p}total_irr::text AS "totalIrr",
 ${p}down_irr::text AS "downIrr",${p}installment_count AS count,${p}step_months AS "stepMonths",${p}conditions,${p}schedule,${p}reference_at AS "referenceAt"`;
const exposed=fields();
const draft=row=>{
 const missingConditions=conditionKeys.filter(key=>!row.conditions?.[key]||row.conditions[key]==='unset');
 return {...row,missingConditions,exampleConditionsComplete:missingConditions.length===0,status:'draft',
  published:false,contractCreated:false,moneyReceived:false};
};
const conditionKeys=['eligibility','documents','guarantee'];
const conditionModes={eligibility:['unset','manual_review'],documents:['unset','separate_review','none_in_demo'],
 guarantee:['unset','separate_review','none_in_demo']};
const noConditions=Object.freeze({eligibility:'unset',documents:'unset',guarantee:'unset'});
function readConditions(input){
 if(!Object.hasOwn(input,'conditions'))return noConditions;
 const x=input.conditions;
 if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).length!==3||
  conditionKeys.some(k=>!Object.hasOwn(x,k)||!conditionModes[k].includes(x[k])))stop(422,'installment_conditions_invalid');
 return Object.fromEntries(conditionKeys.map(k=>[k,x[k]]));
}
async function withStore(pool,scope,fn){
 return transaction(pool,scope,async(c)=>{
  const {rows:[store]}=await c.query(`SELECT id,commerce.can_access(tenant_id,id,ARRAY['owner']) AS is_owner
   FROM commerce.stores WHERE tenant_id=$1 AND id=$2
   AND commerce.can_access(tenant_id,id,ARRAY['owner','manager'])`,[scope.tenant,scope.store]);
  if(!store)stop(404,'missing');
  return fn(c,[scope.tenant,scope.store],store);
 });
}

export function sellerInstallmentDrafts(pool,scope,onlyWaiting=false,exerciseEnabled=false){
 return withStore(pool,scope,async(c,args,store)=>{
  const {rows:skus}=await c.query(`SELECT k.id,o.title,k.label,k.cash_irr::text AS "cashIrr",k.price_revision AS "priceRevision",
   COALESCE((SELECT max(d.version) FROM commerce.local_installment_drafts d
     WHERE d.tenant_id=k.tenant_id AND d.store_id=k.store_id AND d.sku_id=k.id),0) AS version
   FROM commerce.skus k JOIN commerce.offers o ON o.tenant_id=k.tenant_id AND o.store_id=k.store_id AND o.id=k.offer_id
   WHERE k.tenant_id=$1 AND k.store_id=$2 AND k.active AND k.cash_irr>0 AND o.state<>'archived'
   ORDER BY o.title,k.label,k.id LIMIT 100`,args);
  const latest=`NOT EXISTS(SELECT 1 FROM commerce.local_installment_drafts newer
   WHERE newer.tenant_id=d.tenant_id AND newer.store_id=d.store_id AND newer.sku_id=d.sku_id AND newer.version>d.version)`;
  const queue=`r.submitted_at IS NOT NULL AND v.draft_id IS NULL AND k.active AND k.cash_irr=d.cash_irr AND k.price_revision=d.cash_price_revision AND o.state<>'archived' AND ${latest}`;
  const source=`FROM commerce.local_installment_drafts d
   LEFT JOIN commerce.skus k ON k.tenant_id=d.tenant_id AND k.store_id=d.store_id AND k.id=d.sku_id
   LEFT JOIN commerce.offers o ON o.tenant_id=k.tenant_id AND o.store_id=k.store_id AND o.id=k.offer_id
   LEFT JOIN commerce.local_installment_review_submissions r ON r.tenant_id=d.tenant_id AND r.store_id=d.store_id AND r.draft_id=d.id
   LEFT JOIN commerce.local_installment_review_decisions v ON v.tenant_id=d.tenant_id AND v.store_id=d.store_id AND v.draft_id=d.id
   WHERE d.tenant_id=$1 AND d.store_id=$2`;
  const {rows:sample}=await c.query(`
   WITH counter AS (SELECT count(*)::text AS waiting ${source} AND ${queue}), chosen AS (
    SELECT ${fields('d.')},o.title,k.label,d.created_at AS placed_at,
     d.cash_price_revision IS NULL AS price_untracked,
     k.price_revision IS DISTINCT FROM d.cash_price_revision AS price_revision_changed,
     CASE WHEN $3::boolean THEN r.submitted_at END AS queue_at,
     CASE WHEN k.active AND k.cash_irr>0 AND o.state<>'archived' THEN k.cash_irr::text END AS "currentCashIrr",
     ${latest} AS latest,r.submitted_at AS "reviewSubmittedAt",v.decision AS "reviewDecision",v.reason AS "reviewReason",v.decided_at AS "reviewDecidedAt"
    ${source} AND (NOT $3::boolean OR (${queue}))
    ORDER BY queue_at ASC,d.created_at DESC,d.id LIMIT 25
   )
   SELECT counter.waiting,chosen.* FROM counter LEFT JOIN chosen ON true
   ORDER BY chosen.queue_at ASC,chosen.placed_at DESC,chosen.id`,[...args,onlyWaiting]);
  const rows=sample.filter(row=>row.id!==null).map(({waiting,placed_at,queue_at,...row})=>row);
  return {skus,waitingCount:sample[0].waiting,drafts:rows.map(row=>{
   const {price_untracked,price_revision_changed,...visible}=row;
   const priceState=row.currentCashIrr===null?'unavailable':row.currentCashIrr!==row.cashIrr?'changed':
    price_untracked?'untracked':price_revision_changed?'revision_changed':'matches';
   const current=row.latest&&priceState==='matches';
   const item=draft({...visible,priceState,canSubmitReview:current&&!row.reviewSubmittedAt,
    canDecideReview:Boolean(store.is_owner&&current&&row.reviewSubmittedAt&&!row.reviewDecision),
    reviewState:row.reviewSubmittedAt?(!row.latest?'superseded':current?'submitted':'needs_update'):'not_submitted'});
   return {...item,canExercise:exerciseEnabled&&current&&row.reviewDecision==='checked'&&item.exampleConditionsComplete};
  })};
 });
}

export function saveInstallmentDraft(pool,scope,input){
 return withStore(pool,scope,async(c,args)=>{
  const {skuId,requestId,expectedCashIrr,expectedVersion,expectedPriceRevision,totalIrr,downIrr,count}=input;
  const stepMonths=Object.hasOwn(input,'stepMonths')?input.stepMonths:1;
  const conditions=readConditions(input);
  if(!Object.keys(input).every(k=>['skuId','requestId','expectedCashIrr','expectedVersion','expectedPriceRevision','totalIrr','downIrr','count','stepMonths','conditions'].includes(k))||
   !validSellerInterval(stepMonths)||
   !uuid(skuId)||!uuid(requestId)||(Object.hasOwn(input,'expectedPriceRevision')&&!uuid(expectedPriceRevision))||!Number.isInteger(expectedVersion)||expectedVersion<0||expectedVersion>=1000000||
   !validPrice(expectedCashIrr)||!validPrice(totalIrr)||!validPrice(downIrr)||!Number.isInteger(count))
   stop(422,'installment_preview_invalid');
  const sku=skuId.toLowerCase(),key=requestId.toLowerCase();
  // Serialize revisions for a store. The immutable request ID handles network retries separately.
  await c.query("SELECT pg_advisory_xact_lock(hashtext('local-installment-draft'),hashtext($1::text))",[scope.store]);
  const {rows:[prior]}=await c.query(`SELECT ${exposed},cash_price_revision AS bound_revision FROM commerce.local_installment_drafts
   WHERE tenant_id=$1 AND store_id=$2 AND request_id=$3`,[...args,key]);
  if(prior){
   const {bound_revision,...stored}=prior;
   if((expectedPriceRevision&&bound_revision!==expectedPriceRevision.toLowerCase())||prior.skuId!==sku||prior.version!==expectedVersion+1||prior.cashIrr!==expectedCashIrr||
      prior.totalIrr!==totalIrr||prior.downIrr!==downIrr||prior.count!==count||prior.stepMonths!==stepMonths||conditionKeys.some(k=>prior.conditions[k]!==conditions[k]))stop(409,'installment_draft_changed');
   return {item:draft(stored),replayed:true};
  }
  const {rows:[catalog]}=await c.query(`SELECT k.cash_irr::text AS cash,k.price_revision,
   COALESCE((SELECT max(d.version) FROM commerce.local_installment_drafts d
    WHERE d.tenant_id=k.tenant_id AND d.store_id=k.store_id AND d.sku_id=k.id),0) AS version
   FROM commerce.skus k JOIN commerce.offers o ON o.tenant_id=k.tenant_id AND o.store_id=k.store_id AND o.id=k.offer_id
   WHERE k.tenant_id=$1 AND k.store_id=$2 AND k.id=$3 AND k.active AND k.cash_irr>0 AND o.state<>'archived'`,[...args,sku]);
  if(!catalog)stop(404,'missing');
  if(catalog.cash!==expectedCashIrr||catalog.version!==expectedVersion||(expectedPriceRevision&&catalog.price_revision!==expectedPriceRevision.toLowerCase()))stop(409,'installment_draft_changed');
  const referenceAt=new Date().toISOString();
  let plan;
  try{plan=createSchedule({cashIrr:catalog.cash,totalIrr,downIrr,count,stepMonths,approvedAt:referenceAt});}
  catch(e){if(e instanceof RangeError)stop(422,'installment_preview_invalid');throw e;}
  const {rows:[saved]}=await c.query(`INSERT INTO commerce.local_installment_drafts
   (id,tenant_id,store_id,sku_id,actor_id,request_id,version,cash_irr,total_irr,down_irr,installment_count,schedule,reference_at,step_months,conditions)
   SELECT $1,k.tenant_id,k.store_id,k.id,$5,$6,$7,k.cash_irr,$9,$10,$11,$12,$13,$14,$15
   FROM commerce.skus k JOIN commerce.offers o ON o.tenant_id=k.tenant_id AND o.store_id=k.store_id AND o.id=k.offer_id
   WHERE k.tenant_id=$2 AND k.store_id=$3 AND k.id=$4 AND k.cash_irr=$8 AND k.price_revision=$16 AND k.active AND o.state<>'archived'
   RETURNING ${exposed}`,[randomUUID(),...args,sku,scope.actor,key,expectedVersion+1,catalog.cash,totalIrr,downIrr,count,JSON.stringify(plan.lines),referenceAt,stepMonths,JSON.stringify(conditions),catalog.price_revision]);
  if(!saved)stop(409,'installment_draft_changed');
  await c.query(`INSERT INTO commerce.audit_events(id,tenant_id,store_id,actor_id,kind,target_id)
   VALUES($1,$2,$3,$4,'installment.draft.created',$5)`,[randomUUID(),...args,scope.actor,saved.id]);
  return {item:draft(saved),replayed:false};
 }).catch(e=>{if(e.code==='PC047')stop(409,'installment_draft_changed');throw e;});
}


export async function submitInstallmentReview(pool,scope,draftId){
 if(!uuid(draftId))stop(404,'missing');
 try{
  return await withStore(pool,scope,async(c,args)=>{
   await c.query("SELECT pg_advisory_xact_lock(hashtext('local-installment-draft'),hashtext($1::text))",[scope.store]);
   const key=draftId.toLowerCase(),all=[...args,key];
   const {rows:[exists]}=await c.query(`SELECT id FROM commerce.local_installment_drafts
    WHERE tenant_id=$1 AND store_id=$2 AND id=$3`,all);
   if(!exists)stop(404,'missing');
   const {rows:[previous]}=await c.query(`SELECT submitted_at FROM commerce.local_installment_review_submissions
    WHERE tenant_id=$1 AND store_id=$2 AND draft_id=$3`,all);
   if(previous)return {id:key,reviewSubmittedAt:previous.submitted_at,replayed:true,published:false,contractCreated:false};
   const {rows:[row]}=await c.query(`INSERT INTO commerce.local_installment_review_submissions(tenant_id,store_id,draft_id,submitted_by)
    VALUES($1,$2,$3,$4) RETURNING submitted_at`,[...all,scope.actor]);
   await c.query(`INSERT INTO commerce.audit_events(id,tenant_id,store_id,actor_id,kind,target_id)
    VALUES($1,$2,$3,$4,'installment.review.submitted',$5)`,[randomUUID(),...args,scope.actor,key]);
   return {id:key,reviewSubmittedAt:row.submitted_at,replayed:false,published:false,contractCreated:false};
  });
 }catch(e){if(e.code==='PC039')stop(409,'installment_review_stale');throw e;}
}


export async function decideInstallmentReview(pool,scope,draftId,input){
 if(!uuid(draftId))stop(404,'missing');
 try{
  return await withStore(pool,scope,async(c,args,store)=>{
   if(!store.is_owner)stop(404,'missing');
   const suppliedReason=Object.hasOwn(input,'reason')?input.reason:null;
   if(!Object.keys(input).every(k=>k==='decision'||k==='reason')||!['checked','changes_requested'].includes(input.decision)||
    (suppliedReason!==null&&!['amounts','schedule','presentation'].includes(suppliedReason))||
    (input.decision==='checked'&&suppliedReason!==null))stop(422,'invalid');
   await c.query("SELECT pg_advisory_xact_lock(hashtext('local-installment-draft'),hashtext($1::text))",[scope.store]);
   const id=draftId.toLowerCase(),all=[...args,id];
   const {rows:[exists]}=await c.query(`SELECT draft_id FROM commerce.local_installment_review_submissions
    WHERE tenant_id=$1 AND store_id=$2 AND draft_id=$3`,all);
   if(!exists)stop(404,'missing');
   const {rows:[previous]}=await c.query(`SELECT decision,reason,decided_at FROM commerce.local_installment_review_decisions
    WHERE tenant_id=$1 AND store_id=$2 AND draft_id=$3`,all);
   if(previous){
    if(previous.decision!==input.decision||previous.reason!==suppliedReason)stop(409,'installment_review_decided');
    return {id,decision:previous.decision,reason:previous.reason,reviewDecidedAt:previous.decided_at,published:false,contractCreated:false,replayed:true};
   }
   if(input.decision==='changes_requested'&&suppliedReason===null)stop(422,'installment_review_reason_required');
   const {rows:[saved]}=await c.query(`INSERT INTO commerce.local_installment_review_decisions(tenant_id,store_id,draft_id,decision,decided_by,reason)
    VALUES($1,$2,$3,$4,$5,$6) RETURNING decision,reason,decided_at`,[...all,input.decision,scope.actor,suppliedReason]);
   await c.query(`INSERT INTO commerce.audit_events(id,tenant_id,store_id,actor_id,kind,target_id)
    VALUES($1,$2,$3,$4,$5,$6)`,[randomUUID(),...args,scope.actor,'installment.review.'+saved.decision,id]);
   return {id,decision:saved.decision,reason:saved.reason,reviewDecidedAt:saved.decided_at,published:false,contractCreated:false,replayed:false};
  });
 }catch(e){if(e.code==='PC040')stop(409,'installment_review_stale');throw e;}
}

/** A read-only, synthetic walkthrough. No applicant, decision, or financial side effects. */
function withExerciseVersion(pool,scope,draftId,fn){
 return withStore(pool,scope,async(c,args)=>{
  const {rows:[row]}=await c.query(`SELECT d.id,d.version,d.conditions,d.schedule,v.decision,
   k.active AND k.cash_irr=d.cash_irr AND k.price_revision=d.cash_price_revision AND o.state<>'archived' AND NOT EXISTS (
    SELECT 1 FROM commerce.local_installment_drafts n WHERE n.tenant_id=d.tenant_id
     AND n.store_id=d.store_id AND n.sku_id=d.sku_id AND n.version>d.version
   ) AS current
   FROM commerce.local_installment_drafts d
   JOIN commerce.skus k ON k.tenant_id=d.tenant_id AND k.store_id=d.store_id AND k.id=d.sku_id
   JOIN commerce.offers o ON o.tenant_id=k.tenant_id AND o.store_id=k.store_id AND o.id=k.offer_id
   LEFT JOIN commerce.local_installment_review_decisions v
    ON v.tenant_id=d.tenant_id AND v.store_id=d.store_id AND v.draft_id=d.id
   WHERE d.tenant_id=$1 AND d.store_id=$2 AND d.id=$3`,[...args,draftId]);
  if(!row)stop(404,'missing');
  if(!row.current||row.decision!=='checked'||!draft(row).exampleConditionsComplete)
   stop(409,'installment_exercise_unavailable');
  return fn(row);
 });
}
export function exerciseInstallmentApplication(pool,scope,draftId,input){
 return withExerciseVersion(pool,scope,draftId,row=>{
  if(Object.keys(input).length!==1||!['sample_pass','sample_stop'].includes(input.scenario))stop(422,'invalid');
  return {draftId:row.id,version:row.version,simulation:true,
   outcome:input.scenario==='sample_pass'?'walkthrough_complete':'walkthrough_stopped',
   requestSaved:false,creditDecision:false,contractCreated:false,moneyReceived:false};
 });
}

export function previewInstallmentBalance(pool,scope,draftId,input){
 return withExerciseVersion(pool,scope,draftId,row=>{
  if(Object.keys(input).length!==1||!validPrice(input.amountIrr)||input.amountIrr==='0')
   stop(422,'installment_balance_amount');
  try{
   return {draftId:row.id,version:row.version,...installmentBalancePreview(row.schedule,input.amountIrr,new Date().toISOString())};
  }catch(error){if(error instanceof RangeError)stop(422,'installment_balance_amount');throw error;}
 });
}
