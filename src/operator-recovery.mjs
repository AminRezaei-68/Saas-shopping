// Local maintenance only. The owner starts a hold and installs a fresh factor.
// Browser connections cannot create tickets, grant permission, or release holds.
import {randomUUID} from 'node:crypto';
import {uuid} from './security.mjs';
import {transaction} from './db.mjs';
import {requireOnboardingOperator,OnboardingError} from './onboarding.mjs';

const refused=()=>{throw new Error('Inactive or superseded recovery');};
const validRole=alias=>/^commerce_reviewer_[a-z][a-z0-9_]{2,29}$/.test(alias);
async function event(c,id,stage){
 await c.query('INSERT INTO commerce.reviewer_recovery_events(ticket,stage) VALUES($1,$2)',[id,stage]);
}
export async function requestRecovery(owner,subject,witness){
 if(!validRole(subject)||!validRole(witness)||subject===witness)refused();
 return transaction(owner,null,async c=>{
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,1))',[subject]);
  const {rows:previous}=await c.query(`SELECT q.id FROM commerce.reviewer_recoveries q
   JOIN commerce.onboarding_reviewers t ON t.id=q.subject_id
   WHERE t.db_login=$1 AND q.finished_at IS NULL AND q.replaced_at IS NULL FOR UPDATE OF q`,[subject]);
  const {rows}=await c.query(`SELECT * FROM commerce.onboarding_reviewers r
   WHERE r.db_login IN ($1,$2) AND r.can_review AND r.valid_until>clock_timestamp()
   AND EXISTS(SELECT FROM pg_roles WHERE rolname=r.db_login AND rolcanlogin)
   AND pg_has_role(r.db_login,'commerce_onboarding_operator','USAGE') ORDER BY r.id FOR UPDATE`,[subject,witness]);
  const target=rows.find(r=>r.db_login===subject),other=rows.find(r=>r.db_login===witness);
  if(!target||!other?.enabled||!other.can_witness||!target.enabled&&!target.recovery_hold)refused();
  for(const old of previous){
   await c.query('UPDATE commerce.reviewer_recoveries SET replaced_at=clock_timestamp() WHERE id=$1',[old.id]);
   await event(c,old.id,'superseded');
  }
  const {rows:[held]}=await c.query(`UPDATE commerce.onboarding_reviewers SET enabled=false,recovery_hold=true
   WHERE id=$1 RETURNING revision`,[target.id]);
  const {rows:[ticket]}=await c.query(`INSERT INTO commerce.reviewer_recoveries
   (subject_id,witness_id,subject_revision,witness_revision,opened_at,expires_at)
   VALUES($1,$2,$3,$4,statement_timestamp(),statement_timestamp()+interval '15 minutes') RETURNING id,expires_at`,
   [target.id,other.id,held.revision,other.revision]);
  await event(c,ticket.id,'requested');
  return ticket;
 });
}

async function approved(c,subject,id,lock=false){
 if(!uuid(id)||!validRole(subject))refused();
 const {rows:[row]}=await c.query(`SELECT q.id,q.subject_id FROM commerce.reviewer_recoveries q
 JOIN commerce.onboarding_reviewers t ON t.id=q.subject_id AND t.revision=q.subject_revision
 JOIN commerce.onboarding_reviewers w ON w.id=q.witness_id AND w.revision=q.witness_revision
 WHERE q.id=$1 AND t.db_login=$2 AND t.recovery_hold AND NOT t.enabled
 AND w.enabled AND w.can_witness AND q.approved_at IS NOT NULL AND q.finished_at IS NULL
 AND q.replaced_at IS NULL AND q.expires_at>clock_timestamp() AND NOT EXISTS (
  SELECT FROM commerce.onboarding_reviewers r WHERE r.id IN (w.id,t.id)
  AND (NOT r.can_review OR r.valid_until<=clock_timestamp()
   OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname=r.db_login AND rolcanlogin)
   OR NOT pg_has_role(r.db_login,'commerce_onboarding_operator','USAGE')))
 `+(lock?'FOR UPDATE OF q,t,w':''),[id,subject]);
 if(!row)refused();
 return row;
}

// Do not hold locks, or even a connection, during interactive enrollment.
// The versioned file is durable before the transaction changes the pointer.
// A failed or ambiguous commit must never overwrite the old or live file.
export async function rotateFactor(owner,subject,id,prepare){
 await approved(owner,subject,id);
 const version=randomUUID();
 if(await prepare(version)!==true)refused();
 await transaction(owner,null,async c=>{
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,1))',[subject]);
  const ticket=await approved(c,subject,id,true);
  const done=await c.query(`UPDATE commerce.reviewer_recoveries SET finished_at=clock_timestamp()
   WHERE id=$1 AND expires_at>clock_timestamp() AND finished_at IS NULL`,[ticket.id]);
  if(!done.rowCount)refused();
  await c.query(`UPDATE commerce.onboarding_reviewers SET enabled=true,recovery_hold=false,factor_version=$2
   WHERE id=$1`,[ticket.subject_id,version]);
  await event(c,id,'completed');
 });
}

export function pendingRecoveries(pool,session){
 return transaction(pool,null,async c=>{
  await requireOnboardingOperator(c,session);
  return (await c.query('SELECT ticket,login,expires_at FROM commerce.my_recoveries()')).rows;
 });
}
export function approveRecovery(pool,session,id,verify){
 return transaction(pool,null,async c=>{
  const actor=await requireOnboardingOperator(c,session);
  const {rowCount}=await c.query('SELECT 1 FROM commerce.my_recoveries() WHERE ticket=$1',[id]);
  if(!rowCount)throw new OnboardingError(409,'recovery_closed');
  if(verify(actor)!==true)throw new OnboardingError(422,'recovery_code');
  const {rows:[row]}=await c.query('SELECT commerce.approve_recovery($1,$2) AS ok',[id,actor.revision]);
  if(!row.ok)throw new OnboardingError(409,'recovery_closed');
  await requireOnboardingOperator(c,session);
 });
}
