// Private preview maintenance only. Never route this through the HTTP pool.
import {randomUUID} from 'node:crypto';
import {transaction} from './db.mjs';
import {uuid,verifyPassword} from './security.mjs';
import {enrollOperator} from './operator-factor.mjs';
import {sellerKeyPath,sellerProof,verifySellerCode} from './seller-factor.mjs';

function requireCheck(ok){
 if(!ok)throw Error('Seller recovery refused');
}

// Use the same persistent attempt limit as login, outside any rollback.
// Carry the matched hash only in memory, to detect password changes.
async function credential(pool,actor,password){
 const {rows:[person]}=await pool.query(`SELECT email,password_hash,commerce.claim_seller_login(id) AS allowed
  FROM commerce.identities WHERE id=$1 AND active`,[actor]);
 requireCheck(person?.allowed&&person.email.endsWith('@preview.test')&&
  await verifyPassword(password,person.password_hash));
 return person;
}

// Stable lock order across simultaneous ceremonies. Never hold a DB lock while
// waiting for a person at the terminal. Recheck scope in BOTH transactions.
async function participants(c,scope){
 const {subject,witness,tenant,account,owner}=scope;
 const pair=[subject,witness];
 const people=await c.query(`SELECT id,email,password_hash FROM commerce.identities
  WHERE id=ANY($1::uuid[]) AND active ORDER BY id FOR UPDATE`,[pair]);
 for(const [id,person] of [[subject,account],[witness,owner]]){
  const current=people.rows.find(x=>x.id===id);
  requireCheck(current?.password_hash===person.password_hash&&current.email===person.email);
 }
 requireCheck((await c.query(`SELECT FROM commerce.tenants t JOIN commerce.seller_factor_tenants p ON t.id=p.tenant_id
  WHERE t.id=$1 AND t.state='active' FOR SHARE`,[tenant])).rowCount===1);
 const {rows:roles}=await c.query(`SELECT actor_id,tenant_id,store_id,role,active FROM commerce.memberships
  WHERE actor_id=ANY($1::uuid[]) ORDER BY id FOR SHARE`,[pair]);
 // The key is identity-wide: no tenant owner may rekey a shared identity.
 requireCheck(!roles.some(m=>m.actor_id===subject&&m.tenant_id!==tenant));
 requireCheck(roles.some(m=>m.actor_id===subject&&m.tenant_id===tenant&&m.active&&['owner','manager'].includes(m.role)));
 requireCheck(roles.some(m=>m.actor_id===witness&&m.tenant_id===tenant&&m.active&&m.role==='owner'&&m.store_id===null));
 const {rows:keys}=await c.query(`SELECT actor_id,version,recovery_hold FROM commerce.seller_factors
  WHERE actor_id=ANY($1::uuid[]) ORDER BY actor_id FOR UPDATE`,[pair]);
 const target=keys.find(k=>k.actor_id===subject),other=keys.find(k=>k.actor_id===witness);
 requireCheck(target&&other&&!other.recovery_hold);
 return {target,other};
}

async function hold(pool,scope,proof){
 const {subject,tenant,witness}=scope,id=randomUUID();
 return transaction(pool,null,async c=>{
  const {target,other}=await participants(c,scope);
  requireCheck(other.version===proof.version);
  // Consume the witness code without creating a witness session.
  requireCheck((await c.query(`UPDATE commerce.seller_factors SET last_step=$3
   WHERE actor_id=$1 AND version=$2 AND last_step<$3 AND NOT recovery_hold
   AND $3::bigint IN (floor(extract(epoch FROM clock_timestamp())/30)::bigint,
                       floor(extract(epoch FROM clock_timestamp())/30)::bigint-1)`,
   [witness,proof.version,proof.step])).rowCount===1);
  await c.query(`UPDATE commerce.seller_recoveries SET replaced_at=clock_timestamp()
   WHERE subject_id=$1 AND completed_at IS NULL AND replaced_at IS NULL`,[subject]);
  await c.query(`INSERT INTO commerce.seller_recoveries
   (id,tenant_id,subject_id,witness_id,old_version,witness_version,opened_at,expires_at)
   SELECT $1,$2,$3,$4,$5,$6,stamp,stamp+interval '15 minutes' FROM (SELECT clock_timestamp() AS stamp) q`,
   [id,tenant,subject,witness,target.version,other.version]);
  await c.query('UPDATE commerce.seller_factors SET recovery_hold=true WHERE actor_id=$1',[subject]);
  return id;
 });
}

export async function recoverSeller(pool,directory,{subject,tenant,witness,password,witnessPassword,otp,subjectEmail,witnessEmail},confirm){
 requireCheck([subject,tenant,witness].every(uuid)&&subject!==witness&&typeof confirm==='function');
 const account=await credential(pool,subject,password);
 const owner=await credential(pool,witness,witnessPassword);
 requireCheck(account.email===subjectEmail&&owner.email===witnessEmail);
 const proof=await sellerProof(pool,directory,witness,otp,()=>requireCheck(false));
 requireCheck(proof);
 const scope={subject,tenant,witness,account,owner};
 const id=await hold(pool,scope,proof);
 // From here failures leave the old version suspended. Never delete an
 // unreferenced key on an ambiguous commit: inspect the audit row offline.
 const version=randomUUID(),file=sellerKeyPath(directory,subject,version);
 const code=await confirm(enrollOperator(file),version);
 await transaction(pool,null,async c=>{
  const {target,other}=await participants(c,scope);
  requireCheck(target.recovery_hold&&other.version===proof.version);
  const {rows:[now]}=await c.query('SELECT floor(extract(epoch FROM clock_timestamp())*1000) AS ms');
  const step=verifySellerCode(directory,subject,version,-1,code,Number(now.ms));
  requireCheck(step!==null);
  const completed=await c.query(`UPDATE commerce.seller_recoveries SET completed_at=clock_timestamp(),new_version=$6
   WHERE id=$1 AND subject_id=$2 AND witness_id=$3 AND old_version=$4 AND witness_version=$5
    AND tenant_id=$7 AND replaced_at IS NULL AND completed_at IS NULL AND expires_at>clock_timestamp()`,
   [id,subject,witness,target.version,other.version,version,tenant]);
  requireCheck(completed.rowCount===1);
  const changed=await c.query(`UPDATE commerce.seller_factors SET version=$2,last_step=$3,recovery_hold=false
   WHERE actor_id=$1 AND recovery_hold AND version=$4`,[subject,version,step,target.version]);
  requireCheck(changed.rowCount===1);
 });
 return id;
}
