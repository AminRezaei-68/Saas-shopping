import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID,createHmac} from 'node:crypto';
import {mkdtempSync,rmSync,readFileSync,readdirSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {hashPassword,token} from '../src/security.mjs';
import {application} from '../src/server.mjs';
import {recoverSeller} from '../src/seller-recovery.mjs';
import {enrollSeller} from '../src/seller-factor.mjs';

const opts={skip:process.env.COMMERCE_PG_TEST!=='1'};
// Throwaway fixtures only. Never emit the key or code, even on failure.
function sample(dir,id,offset=0,version=null){
 const file=join(dir,version?'seller-'+id+'-'+version+'.json':
  readdirSync(dir).find(n=>n.startsWith('seller-'+id+'-')));
 const data=JSON.parse(readFileSync(file,'utf8'));
 const ctr=Buffer.alloc(8);ctr.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)+offset));
 const mac=createHmac('sha1',Buffer.from(data.key,'hex')).update(ctr).digest();
 return String((mac.readUInt32BE(mac.at(-1)&15)&0x7fffffff)%1000000).padStart(6,'0');
}
async function setup(t){
 const owner=new pg.Pool(),rt=new pg.Pool({user:'commerce_runtime',max:3});
 const dir=mkdtempSync(join(tmpdir(),'seller-factor-')),servers=[],pass=token(),hash=await hashPassword(pass);
 t.after(async()=>{
  for(const s of servers){s.close();s.closeAllConnections();}
  await Promise.all([rt.end(),owner.end()]);rmSync(dir,{recursive:true,force:true});
 });
 const a=randomUUID(),b=randomUUID(),one=randomUUID(),two=randomUUID(),other=randomUUID();
 await owner.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'A','active'),($2,'B','active')",[a,b]);
 for(const [id,tenant] of [[one,a],[two,a],[other,b]])
  await owner.query('INSERT INTO commerce.stores(id,tenant_id,slug,label) VALUES($1,$2,$3,$4)',[id,tenant,'s-'+id,'نمونه']);
 const add=async(role,tenant,store)=>{
  const id=randomUUID(),email=id+'@preview.test';
  await owner.query('INSERT INTO commerce.identities(id,email,password_hash) VALUES($1,$2,$3)',[id,email,hash]);
  await owner.query('INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role) VALUES($1,$2,$3,$4,$5)',[randomUUID(),id,tenant,store,role]);
  return {id,email};
 };
 const serve=async (folder=dir)=>{
  const server=application(rt,{sellerFactorDir:folder});
  servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  const call=async(method,path,cookie,payload)=>fetch(url+path,{method,headers:{Origin:url,...(cookie?{Cookie:cookie}:{}),
   ...(payload?{'Content-Type':'application/json'}:{})},body:payload?JSON.stringify(payload):undefined});
  const login=(person,otp,password=pass)=>call('POST','/api/session',null,{email:person.email,password,otp});
  return {call,login,url};
 };
 // A browser may cross a time window between enrollment and the replay check.
 // Reuse the exact consumed fixture value; do not recompute a different previous code.
 const enroll=async person=>{
  let consumed;
  await enrollSeller(owner,dir,person.id,a,()=>{
   consumed=sample(dir,person.id,-1);
   return consumed;
  });
  return consumed;
 };
 return {owner,rt,dir,pass,a,b,one,two,other,add,serve,enroll};
}
function cookie(res){assert.equal(res.status,201);return res.headers.get('set-cookie').split(';')[0];}

test('seller: store role matrix, protected promotion, enrollment and cross-process single use',opts,async t=>{
 const {owner,rt,dir,a,b,one,two,other,add,serve,enroll}=await setup(t);
 const first=await serve(),second=await serve(),root='/api/tenants/'+a+'/stores/';
 const admin=await add('owner',a,null),manager=await add('manager',a,one),employee=await add('inventory',a,one);
 const outside=await add('owner',b,null);
 const old=cookie(await first.login(admin)),oldManager=cookie(await first.login(manager));
 const staff=cookie(await first.login(employee)),rival=cookie(await first.login(outside));
 const edit=(who,id)=>first.call('PATCH',root+id,who,{label:'فروشگاه جدید'});
 const permissions=async who=>{
  const response=await first.call('GET','/api/me/stores',who);
  assert.equal(response.status,200);
  return (await response.json()).map(x=>[x.id,x.can_view_payment_preview,x.can_view_overview]).sort();
 };
 assert.deepEqual(await permissions(old),[[one,true,true],[two,true,true]].sort());
 assert.deepEqual(await permissions(oldManager),[[one,true,true]]);
 assert.deepEqual(await permissions(rival),[[other,true,true]]);
 for(const role of ['inventory','finance','sales','support','content']){
  const member=role==='inventory'?staff:cookie(await first.login(await add(role,a,one)));
  const overview=['finance','sales'].includes(role);
  assert.deepEqual(await permissions(member),[[one,false,overview]],role);
  for(const suffix of ['/overview','/overview.html','/overview.csv','/stock-alerts','/order-activity']){
   const allowed=overview&&['/overview','/overview.html'].includes(suffix);
   assert.equal((await first.call('GET',root+one+suffix,member)).status,allowed?200:404,role+suffix);
   assert.equal((await first.call('GET',root+two+suffix,member)).status,404,role+suffix);
  }
  assert.equal((await first.call('GET',root+one,member)).status,200);
  assert.equal((await first.call('GET',root+two,member)).status,404);
  assert.equal((await edit(member,one)).status,404);
 }
 assert.equal((await edit(oldManager,one)).status,200);
 assert.equal((await edit(oldManager,two)).status,404);
 assert.equal((await edit(rival,one)).status,404);
 assert.equal((await owner.query('SELECT actor_id FROM commerce.audit_events WHERE tenant_id=$1',[a])).rowCount,1);
 await assert.rejects(enroll(employee));
 await assert.rejects(enroll(outside));
 await assert.rejects(rt.query('SELECT * FROM commerce.seller_factors'),{code:'42501'});
 await assert.rejects(rt.query('SET ROLE commerce_seller_gate'),{code:'42501'});
 await enroll(admin);
 await assert.rejects(enroll(admin));
 assert.equal((await first.call('GET',root+one,old)).status,401);
 assert.equal((await first.call('GET',root+one,oldManager)).status,401);
 assert.equal((await first.login(manager)).status,403);
 assert.equal((await first.call('GET',root+one,staff)).status,200);
 assert.equal((await first.call('GET','/api/tenants/'+b+'/stores/'+other,rival)).status,200);
 await owner.query("UPDATE commerce.memberships SET role='manager' WHERE actor_id=$1",[employee.id]);
 assert.equal((await edit(staff,one)).status,401);
 await enroll(manager);
 const scoped=cookie(await first.login(manager,sample(dir,manager.id)));
 assert.equal((await edit(scoped,one)).status,200);
 assert.equal((await edit(scoped,two)).status,404);
 const denied=await first.login(admin);
 assert.equal(denied.status,401);assert.equal((await denied.json()).code,'factor_needed');assert.equal(denied.headers.has('set-cookie'),false);
 assert.equal((await second.login(admin,sample(dir,admin.id,-1))).status,401);
 assert.equal((await (await serve(null)).login(admin,sample(dir,admin.id))).status,503);
 const proof=sample(dir,admin.id);
 const results=await Promise.all([first.login(admin,proof),second.login(admin,proof)]);
 assert.deepEqual(results.map(r=>r.status).sort(),[201,401]);
 const auth=cookie(results.find(r=>r.status===201));
 assert.equal((await edit(auth,two)).status,200);
 assert.equal((await second.login(admin,proof)).status,401);
 await rt.query('SELECT commerce.open_session($1,$2)',[admin.id,'no-password-fallback-'+admin.id]);
 assert.equal((await rt.query('SELECT commerce.session_actor($1) AS id',['no-password-fallback-'+admin.id])).rows[0].id,null);
 await owner.query('UPDATE commerce.identities SET active=false WHERE id=$1',[admin.id]);
 assert.equal((await first.call('GET',root+one,auth)).status,401);
});

test('seller: shared sign-in budget persists across application instances; private files fail closed',opts,async t=>{
 const {owner,dir,a,add,serve,enroll}=await setup(t),person=await add('owner',a,null);
 await enroll(person);
 const [left,right]=await Promise.all([serve(),serve()]);
 const file=join(dir,readdirSync(dir)[0]);
 chmodSync(file,0o644);
 assert.equal((await left.login(person,sample(dir,person.id))).status,503);
 chmodSync(file,0o600);
 for(let n=0;n<7;n++)assert.equal((await (n%2?right:left).login(person,'bad',n<3?token():undefined)).status,401);
 const after=await serve();
 assert.equal((await after.login(person,sample(dir,person.id))).status,401);
 assert.equal((await owner.query('SELECT used FROM commerce.seller_login_windows WHERE actor_id=$1',[person.id])).rows[0].used,8);
 await owner.query("UPDATE commerce.seller_login_windows SET opened_at=now()-interval '16 minutes' WHERE actor_id=$1",[person.id]);
 assert.equal((await after.login(person,sample(dir,person.id))).status,201);
});

test('seller: RTL, fresh Persian code, error feedback and cleared fields on a narrow screen', {skip:process.env.COMMERCE_BROWSER_TEST!=='1'||opts.skip},async t=>{
 const {dir,a,add,serve,enroll,pass}=await setup(t),person=await add('owner',a,null);
 const usedAtEnrollment=await enroll(person);
 const {url}=await serve();
 const {chromium}=await import('playwright-core');
 const browser=await chromium.launch();
 try{
  for(const width of [1280,320]){
   const page=await browser.newPage({viewport:{width,height:810},serviceWorkers:'block'});
   page.setDefaultTimeout(6000);
   await page.goto(url+'/seller');
   await page.locator('#email').fill(person.email);
   await page.locator('#password').fill(pass);
   await page.locator('#login button').click();
   await page.locator('#sellerSecond[open]').waitFor();
   assert.match(await page.locator('#status').innerText(),/دومرحله‌ای/);
   assert.equal(await page.locator('#password').inputValue(),'');
   assert.equal(await page.locator('#email').inputValue(),person.email);
   assert.equal(await page.evaluate(()=>document.documentElement.dir==='rtl'&&document.documentElement.scrollWidth<=innerWidth),true);
   assert.equal(await page.locator('#sellerOtp').getAttribute('dir'),'ltr');
   if(width===1280){
    await page.locator('#password').fill(pass);
    await page.locator('#sellerOtp').fill(usedAtEnrollment);
    await page.locator('#login button').click();
    await page.locator('#sellerOtp[aria-invalid=true]').waitFor();
    assert.equal(await page.locator('#sellerOtp').inputValue(),'');
    assert.equal(await page.locator('#password').inputValue(),'');
   }
   if(width===320){
    await page.locator('#password').fill(pass);
    await page.locator('#sellerOtp').fill(sample(dir,person.id).replace(/\d/g,d=>'۰۱۲۳۴۵۶۷۸۹'[+d]));
    await page.locator('#login button').click();
    await page.locator('#workspace').waitFor();
    assert.equal(await page.locator('#sellerOtp').inputValue(),'');
   }
   await page.close();
  }
 }finally{await browser.close();}
});

// A distinct owner confirms with both credentials. Only the target activates
// the replacement. These accounts exist in the throwaway PG cluster only.
async function recoverySetup(t){
 const ctx=await setup(t);
 const {owner,dir,pass,a,one,add,enroll}=ctx;
 const subject=await add('manager',a,one),witness=await add('owner',a,null);
 await enroll(subject);await enroll(witness);
 const status=async()=> (await owner.query('SELECT version,recovery_hold FROM commerce.seller_factors WHERE actor_id=$1',[subject.id])).rows[0];
 const history=async()=> (await owner.query(`SELECT *,completed_at IS NOT NULL AS done,replaced_at IS NOT NULL AS replaced
  FROM commerce.seller_recoveries WHERE subject_id=$1 ORDER BY opened_at`,[subject.id])).rows;
 const args=(who=witness)=>({subject:subject.id,witness:who.id,tenant:a,password:pass,witnessPassword:pass,
  subjectEmail:subject.email,witnessEmail:who.email,otp:sample(dir,who.id)});
 const run=(input,confirm)=>recoverSeller(owner,dir,input,confirm);
 const fresh=(_key,version)=>sample(dir,subject.id,-1,version);
 return {...ctx,subject,witness,status,history,args,run,fresh};
}

test('seller recovery: suspend first, reject stale sessions and consume each code once',opts,async t=>{
 const {owner,rt,dir,serve,subject,witness,status,history,args,run,fresh}=await recoverySetup(t);
 const first=await serve(),second=await serve(),old=await status();
 const session=cookie(await first.login(subject,sample(dir,subject.id)));
 const check=()=>second.call('GET','/api/me/stores',session);
 assert.equal((await check()).status,200);
 await assert.rejects(rt.query('SELECT * FROM commerce.seller_recoveries'),{code:'42501'});
 await assert.rejects(rt.query('UPDATE commerce.seller_factors SET recovery_hold=false'),{code:'42501'});
 const proof=args();
 let consumed;
 const ticket=await run(proof,async(key,version)=>{
  assert.equal((await check()).status,401);
  assert.equal((await status()).recovery_hold,true);
  const gate=(await rt.query('SELECT * FROM commerce.seller_challenge($1)',[subject.id])).rows[0];
  assert.equal(gate.required,true);assert.equal(gate.version,null);
  const held=await second.login(subject,sample(dir,subject.id,0,old.version));
  assert.equal(held.status,403);assert.equal((await held.json()).code,'factor_hold');
  assert.equal(held.headers.has('set-cookie'),false);
  await assert.rejects(run(proof,()=>assert.fail('witness code reused')));
  consumed=fresh(key,version);return consumed;
 });
 const current=await status(),[row]=await history();
 const facts=(await owner.query(`SELECT kind,tenant_id,witness_id,recovery_id FROM commerce_access.events
  WHERE actor_id=$1 ORDER BY event_id`,[subject.id])).rows;
 assert.deepEqual(facts.filter(r=>r.kind!=='attempt_reserved').map(r=>r.kind),
  ['factor_session_opened','recovery_held','session_revoked','recovery_completed']);
 assert.deepEqual(facts.filter(r=>r.recovery_id).map(r=>[r.tenant_id,r.witness_id,r.recovery_id]),
  [[row.tenant_id,witness.id,ticket],[row.tenant_id,witness.id,ticket]]);
 assert.equal(row.id,ticket);assert.equal(row.done,true);assert.equal(row.replaced,false);
 assert.equal(row.witness_id,witness.id);assert.equal(row.old_version,old.version);
 assert.equal(row.new_version,current.version);assert.notEqual(current.version,old.version);
 assert.equal(current.recovery_hold,false);
 assert.equal((await owner.query('SELECT FROM commerce.sessions WHERE actor_id=$1 AND revoked_at IS NULL',[subject.id])).rowCount,0);
 assert.equal((await check()).status,401);
 assert.equal((await second.login(subject,consumed)).status,401);
 assert.equal((await first.login(subject)).status,401);
 assert.equal((await second.login(subject,sample(dir,subject.id,0,current.version))).status,201);
 assert.equal((await check()).status,401);
});

test('seller recovery: no self, staff, other tenant, wrong credentials or shared identity',opts,async t=>{
 const {owner,dir,a,b,one,other,add,enroll,subject,witness,status,history,args,run}=await recoverySetup(t);
 const manager=await add('manager',a,one),outside=await add('owner',b,null);
 await enroll(manager);
 await enrollSeller(owner,dir,outside.id,b,()=>sample(dir,outside.id,-1));
 const initial=await status(),valid=args();
 for(const request of [args(subject),args(manager),args(outside),{...valid,password:token()},
  {...valid,witnessPassword:token()},{...valid,otp:'not-a-code'}]){
  await assert.rejects(run(request,()=>assert.fail('not authorized')));
 }
 await owner.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role) VALUES($1,$2,$3,$4,'inventory')",
  [randomUUID(),subject.id,b,other]);
 await assert.rejects(run(args(witness),()=>assert.fail('cannot rotate across tenants')));
 assert.deepEqual(await status(),initial);assert.deepEqual(await history(),[]);
});

test('seller recovery: bad confirmation, expiry and changed authority never resume a suspended account',opts,async t=>{
 const {owner,dir,a,add,enroll,subject,history,status,run,args,fresh}=await recoverySetup(t);
 const initial=await status();
 await assert.rejects(run(args(),()=> 'invalid'),/Seller recovery refused/);
 assert.equal((await status()).recovery_hold,true);
 const nextOwner=async()=>{const x=await add('owner',a,null);await enroll(x);return x;};
 const newWitness=await nextOwner();
 await assert.rejects(run(args(newWitness),async(key,version)=>{
  await owner.query("UPDATE commerce.seller_recoveries SET opened_at=opened_at-interval '16 minutes',expires_at=expires_at-interval '16 minutes' WHERE subject_id=$1 AND replaced_at IS NULL",[subject.id]);
  return fresh(key,version);
 }),/Seller recovery refused/);
 const changed=await nextOwner();
 await assert.rejects(run(args(changed),async(key,version)=>{
  await owner.query('UPDATE commerce.memberships SET active=false WHERE actor_id=$1',[changed.id]);
  return fresh(key,version);
 }),/Seller recovery refused/);
 assert.deepEqual(await status(),{version:initial.version,recovery_hold:true});
 assert.equal((await history()).filter(r=>!r.replaced&&!r.done).length,1);
 assert.equal((await history()).some(r=>r.done),false);
 const finalWitness=await nextOwner(),input=args(finalWitness);
 const outcomes=await Promise.allSettled([1,2].map(()=>run(input,fresh)));
 assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);
 const rows=await history();
 assert.equal(rows.filter(r=>r.done).length,1);assert.equal(rows.filter(r=>r.replaced).length,3);
 const ledger=await owner.query(`SELECT kind,count(*)::int n FROM commerce_access.events
  WHERE actor_id=$1 AND recovery_id IS NOT NULL GROUP BY kind`,[subject.id]);
 assert.deepEqual(Object.fromEntries(ledger.rows.map(r=>[r.kind,r.n])),
  {recovery_held:4,recovery_replaced:3,recovery_completed:1});
 assert.equal((await status()).recovery_hold,false);
});

test('seller access ledger: rollback, reader isolation and no credential material',opts,async t=>{
 const {owner,rt,a,add,serve}=await setup(t);
 const local=await serve(),person=await add('owner',a,null);
 const events=async()=> (await owner.query('SELECT * FROM commerce_access.events WHERE actor_id=$1 ORDER BY event_id',[person.id])).rows;
 const labels=async()=> (await events()).map(row=>row.kind);
 // One reserved attempt, not a claim about why authentication failed.
 assert.equal((await local.login(person,undefined,token())).status,401);
 assert.deepEqual(await labels(),['attempt_reserved']);
 const session=cookie(await local.login(person));
 assert.deepEqual(await labels(),['attempt_reserved','attempt_reserved','session_opened']);
 assert.equal((await local.call('DELETE','/api/session',session)).status,200);
 assert.equal((await local.call('DELETE','/api/session',session)).status,200);
 assert.deepEqual(await labels(),['attempt_reserved','attempt_reserved','session_opened','session_revoked']);
 const rows=await events();
 for(const row of rows){
  assert.deepEqual(Object.keys(row).sort(),['actor_id','event_id','happened_at','kind','recovery_id','tenant_id','witness_id']);
  assert.ok(row.happened_at instanceof Date);
  assert.equal(row.actor_id,person.id);
  assert.equal(row.tenant_id,null);assert.equal(row.witness_id,null);assert.equal(row.recovery_id,null);
 }
 const c=await owner.connect();
 try{
  await c.query('BEGIN');
  await c.query('SELECT commerce.claim_seller_login($1)',[person.id]);
  assert.equal((await c.query('SELECT FROM commerce_access.events WHERE actor_id=$1',[person.id])).rowCount,5);
  await c.query('ROLLBACK');
  await c.query('BEGIN');
  await c.query('SET LOCAL ROLE commerce_access_reader');
  assert.equal((await c.query('SELECT FROM commerce_access.events WHERE actor_id=$1',[person.id])).rowCount,4);
  await assert.rejects(c.query('DELETE FROM commerce_access.events WHERE false'),{code:'42501'});
 }finally{await c.query('ROLLBACK');c.release();}
 assert.deepEqual(await events(),rows);
 for(const query of ['SELECT * FROM commerce_access.events','DELETE FROM commerce_access.events WHERE false',
  "UPDATE commerce_access.events SET kind='session_opened' WHERE false",
  "INSERT INTO commerce_access.events(kind,actor_id) VALUES('attempt_reserved',gen_random_uuid())",
  'SET ROLE commerce_access_reader']){
  await assert.rejects(rt.query(query),{code:'42501'});
 }
 assert.deepEqual(await events(),rows);
});

test('seller: RTL store switch drops the previous payment preview without a forbidden request', {skip:process.env.COMMERCE_BROWSER_TEST!=='1'||opts.skip},async t=>{
 const {owner,pass,a,one,two,add,serve}=await setup(t);
 const person=await add('manager',a,one);
 const warehouse=randomUUID();
 await owner.query("INSERT INTO commerce.stores(id,tenant_id,slug,label) VALUES($1,$2,$3,'انبار نمونه')",[warehouse,a,'s-'+warehouse]);
 await owner.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role) VALUES($1,$2,$3,$4,'inventory')",
  [randomUUID(),person.id,a,warehouse]);
 await owner.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role) VALUES($1,$2,$3,$4,'finance')",
  [randomUUID(),person.id,a,two]);
 const {url}=await serve();
 const {chromium}=await import('playwright-core');
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage({viewport:{width:360,height:820},serviceWorkers:'block'});
  page.setDefaultTimeout(7000);
  const requests=[],reports=[];
  page.on('request',r=>{if(/\/(overview|local-returns)$/.test(r.url()))reports.push(new URL(r.url()).pathname);});
  page.on('request',r=>{if(r.url().endsWith('/payment-readiness'))requests.push(new URL(r.url()).pathname);});
  await page.goto(url+'/seller');
  await page.locator('#email').fill(person.email);
  await page.locator('#password').fill(pass);
  await page.locator('#login button').click();
  await page.locator('#status').filter({hasText:'وارد حساب شدی.'}).waitFor();
  const select=page.locator('#stores'),panel=page.locator('#paymentReadiness');
  const switchTo=async id=>{
   if(await select.inputValue()!==id)await select.selectOption(id);
   await page.locator('#catalogEmpty').waitFor({state:'visible'});
  };
  await switchTo(one);
  await panel.waitFor({state:'visible'});
  await panel.locator('summary').click();
  // Only synthetic options; local payments and the provider are off.
  await page.evaluate(()=>{
   document.querySelector('#paymentRunnerOrder').add(new Option('نمونه','fixture'));
   document.querySelector('#paymentRunnerState').textContent='نمونه';
  });
  await page.locator('#opsReportCsv[href]').waitFor({state:'attached'});
  await switchTo(two);
  await page.locator('#opsReport[href$="/'+two+'/overview.html"]').waitFor({state:'attached'});
  assert.equal(await page.locator('#opsReportCsv').getAttribute('href'),null);
  assert.equal(await page.locator('#stockActions button').count(),0);
  assert.equal(await page.locator('#returnMetricCells span').count(),0);
  assert.equal(await panel.isVisible(),false);
  assert.equal(await page.locator('#paymentRunnerOrder option').count(),0);
  assert.equal(await page.locator('#paymentRunnerState').textContent(),'');
  assert.equal(await page.locator('#paymentHeadline').textContent(),'');
  assert.deepEqual(requests,['/api/tenants/'+a+'/stores/'+one+'/payment-readiness']);
  await switchTo(warehouse);
  assert.equal(await page.locator('#dashboard').isVisible(),false);
  assert.equal(await page.locator('#opsReport').getAttribute('href'),null);
  assert.equal(await page.locator('#metrics span').count(),0);
  assert.equal(reports.some(p=>p.includes('/'+warehouse+'/')),false);
  assert.equal(reports.some(p=>p.endsWith('/'+two+'/local-returns')),false);
  assert.ok(reports.some(p=>p.endsWith('/'+two+'/overview')));
  await switchTo(one);
  await panel.waitFor({state:'visible'});
  assert.equal(await panel.evaluate(e=>e.open),false);
  assert.equal(requests.length,2);
  await page.locator('#logout').click();
  await page.locator('#login').waitFor({state:'visible'});
  assert.equal(await page.locator('#paymentHeadline').textContent(),'');
  assert.equal(await page.locator('#paymentLocalChecks').locator('li').count(),0);
 }finally{await browser.close();}
});
