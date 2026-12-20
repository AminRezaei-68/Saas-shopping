import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { application } from '../src/server.mjs';
import { transaction } from '../src/db.mjs';
import { hashPassword,digest,token } from '../src/security.mjs';
const go=process.env.COMMERCE_PG_TEST==='1';
test('runtime RLS and authenticated HTTP isolate two sellers and two stores', {skip:!go},async(t)=>{
 const admin=new pg.Pool(), pool=new pg.Pool({user:'commerce_runtime',max:1});
 t.after(async()=>{await pool.end();await admin.end();});
 const a=randomUUID(),b=randomUUID(),first=randomUUID(),second=randomUUID(),foreign=randomUUID();
 const owner=randomUUID(), staff=randomUUID(), rival=randomUUID();
 const pass='Local fixture only 7123', ph=await hashPassword(pass);
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'A','active'),($2,'B','active')",[a,b]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label) VALUES($1,$2,'test-a1','اول'),($3,$2,'test-a2','دوم'),($4,$5,'test-b1','بیرونی')",[first,a,second,foreign,b]);
 await admin.query("INSERT INTO commerce.identities(id,email,password_hash) VALUES($1,'a@example.test',$4),($2,'staff@example.test',$4),($3,'b@example.test',$4)",[owner,staff,rival,ph]);
 await admin.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role) VALUES($1,$2,$3,NULL,'owner'),($4,$5,$3,$6,'sales'),($7,$8,$9,NULL,'owner')",[randomUUID(),owner,a,randomUUID(),staff,first,randomUUID(),rival,b]);
 await t.test('runtime role is nonowner and reads no seller data with no scope',async()=>{
  const flags=(await pool.query("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0];
  assert.deepEqual(flags,{rolsuper:false,rolbypassrls:false});
  assert.equal((await pool.query('SELECT id FROM commerce.stores')).rowCount,0);
  assert.equal((await pool.query('SELECT id FROM commerce.tenants')).rowCount,0);
  await assert.rejects(pool.query('SELECT password_hash FROM commerce.identities'),{code:'42501'});
 });
 await t.test('transaction scopes, pool reuse and rollback are isolated',async()=>{
  const read=c=>c.query('SELECT id FROM commerce.stores ORDER BY id');
  assert.deepEqual((await transaction(pool,{actor:owner,tenant:a},read)).rows.map(x=>x.id),[first,second].sort());
  assert.equal((await transaction(pool,{actor:owner,tenant:b},read)).rowCount,0);
  assert.equal((await transaction(pool,{actor:owner,tenant:a,store:foreign},read)).rowCount,0);
  assert.deepEqual((await transaction(pool,{actor:staff,tenant:a},read)).rows,[{id:first}]);
  await assert.rejects(transaction(pool,{actor:rival,tenant:b},async()=>{throw new Error('test rollback');}));
  assert.equal((await pool.query('SELECT id FROM commerce.stores')).rowCount,0);
 });
 await t.test('database integrity and write privileges',async()=>{
  await assert.rejects(admin.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role) VALUES($1,$2,$3,$4,'sales')",[randomUUID(),owner,a,foreign]),{code:'23503'});
  await assert.rejects(pool.query('UPDATE commerce.stores SET tenant_id=$1',[b]),{code:'42501'});
  await assert.rejects(pool.query('DELETE FROM commerce.audit_events'),{code:'42501'});
  assert.equal((await transaction(pool,{actor:staff,tenant:a,store:first},c=>c.query("UPDATE commerce.stores SET label='not allowed' WHERE id=$1",[first]))).rowCount,0);
 });
 const originServer=application(pool,{warn:()=>{}});
 originServer.listen(0,'127.0.0.1');await once(originServer,'listening');
 t.after(()=>new Promise(resolve=>originServer.close(resolve)));
 const addr='http://127.0.0.1:'+originServer.address().port;
 const call=(method,path,opts={})=>fetch(addr+path,{method,headers:{...(opts.origin===false?{}:{Origin:addr}),...(opts.cookie?{Cookie:opts.cookie}:{}),...(opts.payload?{'Content-Type':'application/json'}:{})},...(opts.payload?{body:JSON.stringify(opts.payload)}:{})});
 let auth, lower;
 await t.test('HTTP readiness, unauthenticated denial, origin and login',async()=>{
  assert.equal((await call('GET','/health/ready')).status,200);
  assert.equal((await call('GET','/api/tenants/'+a)).status,401);
  assert.equal((await call('POST','/api/session',{origin:false,payload:{email:'a@example.test',password:pass}})).status,403);
  const x=await call('POST','/api/session',{payload:{email:'a@example.test',password:pass}});
  assert.equal(x.status,201);auth=x.headers.get('set-cookie').split(';')[0];
  const y=await call('POST','/api/session',{payload:{email:'staff@example.test',password:pass}});
  assert.equal(y.status,201);lower=y.headers.get('set-cookie').split(';')[0];
 });
 await t.test('HTTP listing, changing stores, scoped role and audit',async()=>{
  const list=await call('GET','/api/tenants/'+a+'/stores',{cookie:auth});
  assert.equal(list.status,200);assert.equal((await list.json()).length,2);
  assert.equal((await call('GET','/api/tenants/'+b+'/stores/'+foreign,{cookie:auth})).status,404);
  assert.equal((await call('PATCH','/api/tenants/'+b+'/stores/'+foreign,{cookie:auth,payload:{label:'نه'}})).status,404);
  assert.equal((await call('GET','/api/tenants/'+a+'/stores/'+second,{cookie:lower})).status,404);
  assert.equal((await call('PATCH','/api/tenants/'+a+'/stores/'+first,{cookie:lower,payload:{label:'نه'}})).status,404);
  const x=await call('PATCH','/api/tenants/'+a+'/stores/'+first,{cookie:auth,payload:{label:' فروشگاه سپهر '}});
  assert.equal(x.status,200);assert.equal((await x.json()).label,'فروشگاه سپهر');
  const log=await call('GET','/api/tenants/'+a+'/audit',{cookie:auth});
  assert.equal((await log.json()).length,1);
  assert.equal((await call('GET','/api/tenants/'+a+'/audit',{cookie:lower})).status,200);
  assert.equal((await (await call('GET','/api/tenants/'+a+'/audit',{cookie:lower})).json()).length,0);
 });
 await t.test('disabling an account revokes active sessions permanently without affecting other users',async()=>{
  const secondLogin=await call('POST','/api/session',{payload:{email:'a@example.test',password:pass}});
  assert.equal(secondLogin.status,201);
  const secondCookie=secondLogin.headers.get('set-cookie').split(';')[0];
  const pendingToken=digest(token());
  const maintenance=await admin.connect(), issuer=await pool.connect();
  let issuance;
  try{
   const pid=(await issuer.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
   await maintenance.query('BEGIN');
   await maintenance.query('UPDATE commerce.identities SET active=false WHERE id=$1',[owner]);
   issuance=issuer.query('SELECT commerce.open_session($1,$2)',[owner,pendingToken]);
   issuance.catch(()=>{});
   let observed=false;
   for(let attempt=0;attempt<80&&!observed;attempt++){
    observed=(await admin.query("SELECT wait_event_type='Lock' AS locked FROM pg_stat_activity WHERE pid=$1",[pid])).rows[0]?.locked===true;
    if(!observed)await new Promise(resolve=>setTimeout(resolve,10));
   }
   assert.equal(observed,true,'issuance waits for the account change');
   await maintenance.query('COMMIT');
   await issuance;
   assert.equal((await admin.query('SELECT count(*)::int AS n FROM commerce.sessions WHERE token_hash=$1',[pendingToken])).rows[0].n,0);
  }finally{
   await maintenance.query('ROLLBACK');
   maintenance.release();
   if(issuance)await issuance.catch(()=>{});
   issuer.release();
  }
  assert.equal((await call('GET','/api/me/stores',{cookie:auth})).status,401);
  assert.equal((await call('GET','/api/me/stores',{cookie:secondCookie})).status,401);
  assert.equal((await call('POST','/api/session',{payload:{email:'a@example.test',password:pass}})).status,401);
  assert.equal((await call('GET','/api/me/stores',{cookie:lower})).status,200);
  await admin.query('UPDATE commerce.identities SET active=true WHERE id=$1',[owner]);
  assert.equal((await call('GET','/api/me/stores',{cookie:auth})).status,401);
  assert.equal((await call('GET','/api/me/stores',{cookie:secondCookie})).status,401);
  const fresh=await call('POST','/api/session',{payload:{email:'a@example.test',password:pass}});
  assert.equal(fresh.status,201);auth=fresh.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('GET','/api/me/stores',{cookie:auth})).status,200);
  await assert.rejects(pool.query('SET ROLE commerce_session_revoker'),{code:'42501'});
 });
 await t.test('logout revokes old cookie',async()=>{
  assert.equal((await call('DELETE','/api/session',{cookie:auth})).status,200);
  assert.equal((await call('GET','/api/tenants/'+a,{cookie:auth})).status,401);
 });
});
