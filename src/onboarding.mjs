import { randomUUID } from 'node:crypto';
import { transaction } from './db.mjs';
import { uuid } from './security.mjs';
const slugValid=(s)=>typeof s==='string' && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(s) && !['admin','api','www','ops','checkout','shop','staff'].includes(s);
export class OnboardingError extends Error{constructor(status,code){super(code);this.status=status;this.code=code;}}
const stop=(s,c)=>{throw new OnboardingError(s,c);};
export async function activeAgreement(pool){
 return (await pool.query('SELECT version,title,content FROM commerce.agreement_versions WHERE active')).rows[0]??null;
}
export async function applications(pool,actor){
 return transaction(pool,{actor},async(c)=>(await c.query('SELECT id,store_slug,business_name,state,review_note,submitted_at,reviewed_at,tenant_id FROM commerce.seller_applications ORDER BY submitted_at DESC,id LIMIT 50')).rows);
}
export async function apply(pool,actor,input){
 const {storeSlug,businessName,agreementVersion,accepted}=input;
 if(!slugValid(storeSlug)||typeof businessName!=='string'||!businessName.trim()||[...businessName.trim()].length>120||
    typeof agreementVersion!=='string'||agreementVersion.length>40||accepted!==true)stop(422,'invalid');
 return transaction(pool,{actor},async(c)=>{
  const version=(await c.query('SELECT version FROM commerce.agreement_versions WHERE active')).rows[0]?.version;
  if(version!==agreementVersion)stop(409,'agreement_changed');
  const id=randomUUID();
  try{
   await c.query('INSERT INTO commerce.seller_applications(id,actor_id,store_slug,business_name) VALUES($1,$2,$3,$4)',[id,actor,storeSlug,businessName.trim()]);
   await c.query('INSERT INTO commerce.seller_agreement_acceptances(application_id,actor_id,agreement_version) VALUES($1,$2,$3)',[id,actor,version]);
  }catch(e){if(e.code==='23505')stop(409,'application_conflict');if(e.code==='42501')stop(409,'agreement_changed');throw e;}
  return {id,state:'submitted'};
 });
}
// Invoke only from a separately authenticated operator connection, not the web runtime.
export async function review(pool,id,decision,reason){
 if(!uuid(id)||!['approved','rejected','needs_changes'].includes(decision)||
   typeof reason!=='string'||!reason.trim()||[...reason.trim()].length>500)stop(422,'invalid');
 return transaction(pool,null,async(c)=>{
  // Serialize competing operator decisions for this application.
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[id]);
  const a=(await c.query('SELECT id,actor_id,store_slug,business_name,state FROM commerce.seller_applications WHERE id=$1',[id])).rows[0];
  if(!a)stop(404,'missing');if(a.state!=='submitted')stop(409,'application_conflict');
  let tenant=null,store=null;
  if(decision==='approved'){
   const v=(await c.query('SELECT s.agreement_version FROM commerce.seller_agreement_acceptances s JOIN commerce.agreement_versions v ON v.version=s.agreement_version WHERE s.application_id=$1 AND s.actor_id=$2 AND v.active',[id,a.actor_id])).rows[0];
   if(!v)stop(409,'agreement_changed');
   tenant=randomUUID();store=randomUUID();
   await c.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,$2,'active')",[tenant,a.business_name]);
   await c.query('INSERT INTO commerce.stores(id,tenant_id,slug,label) VALUES($1,$2,$3,$4)',[store,tenant,a.store_slug,a.business_name]);
   await c.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,role) VALUES($1,$2,$3,'owner')",[randomUUID(),a.actor_id,tenant]);
  }
  const changed=await c.query('UPDATE commerce.seller_applications SET state=$2,review_note=$3,reviewed_at=now(),tenant_id=$4 WHERE id=$1 AND state=\'submitted\'',[id,decision,reason.trim(),tenant]);
  if(changed.rowCount!==1)stop(409,'application_conflict');
  await c.query('INSERT INTO commerce.seller_review_log(application_id,decision,reason) VALUES($1,$2,$3)',[id,decision,reason.trim()]);
  return {id,state:decision,tenant,store};
 });
}
