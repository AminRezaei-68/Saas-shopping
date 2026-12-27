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
const applicationFields=new Set(['storeSlug','businessName','agreementVersion','accepted']);
export async function apply(pool,actor,input){
 if(!input||typeof input!=='object'||Array.isArray(input))stop(422,'invalid');
 if(Object.keys(input).some(key=>!applicationFields.has(key)))stop(422,'application_fields');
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
// Bind the session to a named database login. The runtime and SET ROLE are not identities.
export async function requireOnboardingOperator(c,session){
 const {rows:[role]}=await c.query("SELECT session_user AS login, current_user=session_user AND pg_has_role(session_user,'commerce_onboarding_operator','USAGE') AS authorized");
 if(role.authorized!==true)stop(404,'missing');
 const {rows:[actor]}=await c.query('SELECT reviewer_id,revision,factor_version,can_witness FROM commerce.active_reviewer() CROSS JOIN commerce.reviewer_factor_context()');
 if(!actor&&!session)stop(404,'missing');
 if(!actor||session&&(session.id!==actor.reviewer_id||session.revision!==actor.revision||!session.live()))
  stop(401,'reviewer_inactive');
 return {login:role.login,id:actor.reviewer_id,revision:actor.revision,factorVersion:actor.factor_version,canWitness:actor.can_witness===true};
}
export async function review(pool,id,decision,reason,session){
 if(!uuid(id)||!['approved','rejected','needs_changes'].includes(decision)||
   typeof reason!=='string'||!reason.trim()||[...reason.trim()].length>500)stop(422,'invalid');
 return transaction(pool,null,async(c)=>{
  // Serialize before revalidating the web session, including while a competing decision holds the lock.
  if(session)await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,0))',[id]);
  await requireOnboardingOperator(c,session);
  const {rows:[entry]}=await c.query('SELECT * FROM commerce.decide_seller_application($1,$2,$3)',[id,decision,reason.trim()]);
  // Discard the entire decision if access changed while the database was waiting.
  if(session)await requireOnboardingOperator(c,session);
  if(entry.result!=='ok')stop(entry.result==='invalid'?422:entry.result==='missing'?404:409,entry.result);
  return {id,state:decision,tenant:entry.tenant,store:entry.store};
 });
}
