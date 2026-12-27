// Private preview: reuse the reviewer verification routine, not its credentials.
// Keep the key in a private file and the replay checkpoint in PostgreSQL.
import {join} from 'node:path';
import {lstatSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {uuid} from './security.mjs';
import {enrollOperator,readPrivateFactor,operatorFactor} from './operator-factor.mjs';

export function sellerKeyPath(directory,actor,version){
 if(!directory||!uuid(actor)||!uuid(version))throw Error('Invalid local seller factor');
 const stat=lstatSync(directory);
 if(!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o077)!==0)
  throw Error('Private seller directory required');
 return join(directory,'seller-'+actor+'-'+version+'.json');
}
function verify(directory,actor,version,previous,code,now){
 const {secret,last}=readPrivateFactor(sellerKeyPath(directory,actor,version));
 if(last!==-1)throw Error('Unexpected seller key file');
 let step;
 if(!operatorFactor(secret,previous,n=>{step=n;})(code,now))return null;
 return step;
}

// Local maintenance, never exposed via HTTP. Verify the authenticator before
// activating the tenant. No replacement, reset, or password-only fallback.
export async function enrollSeller(pool,directory,actor,tenant,confirm){
 if(!uuid(actor)||!uuid(tenant))throw Error('Invalid preview scope');
 const permitted=async c=>(await c.query(`SELECT FROM commerce.identities i JOIN commerce.memberships m ON m.actor_id=i.id
  WHERE i.id=$1 AND m.tenant_id=$2 AND i.active AND m.active AND m.role IN ('owner','manager')
  AND NOT EXISTS(SELECT FROM commerce.seller_factors WHERE actor_id=i.id)`,[actor,tenant])).rowCount>0;
 if(!await permitted(pool))throw Error('An active, unenrolled owner or manager is required');
 const version=randomUUID(),file=sellerKeyPath(directory,actor,version);
 const code=await confirm(enrollOperator(file));
 const clock=async c=>Number((await c.query('SELECT floor(extract(epoch FROM clock_timestamp())*1000) AS ms')).rows[0].ms);
 const step=verify(directory,actor,version,-1,code,await clock(pool));
 if(step===null)throw Error('Enrollment not confirmed');
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query('SELECT id FROM commerce.identities WHERE id=$1 FOR UPDATE',[actor]);
  await c.query("SELECT id FROM commerce.memberships WHERE actor_id=$1 AND tenant_id=$2 AND active AND role IN ('owner','manager') FOR SHARE",[actor,tenant]);
  if(!await permitted(c)||Math.floor((await clock(c))/30000)-step>1)throw Error('Enrollment changed');
  await c.query('INSERT INTO commerce.seller_factors(actor_id,version,last_step) VALUES($1,$2,$3)',[actor,version,step]);
  await c.query('INSERT INTO commerce.seller_factor_tenants(tenant_id) VALUES($1) ON CONFLICT DO NOTHING',[tenant]);
  await c.query('COMMIT');
 }catch(error){await c.query('ROLLBACK');throw error;}
 finally{c.release();}
}

// The attempt was already reserved before verifying the password.
export async function sellerProof(pool,directory,actor,code,stop){
 const {rows:[gate]}=await pool.query('SELECT * FROM commerce.seller_challenge($1)',[actor]);
 if(!gate.required)return null;
 if(!gate.version)stop(403,'factor_setup');
 if(code===undefined||code==='')stop(401,'factor_needed');
 let step;
 try{step=verify(directory,actor,gate.version,Number(gate.last_step),code,Number(gate.at_ms));}
 catch{stop(503,'factor_unavailable');}
 if(step===null)stop(401,'factor');
 return {version:gate.version,step};
}
