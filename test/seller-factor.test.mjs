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
import {enrollSeller} from '../src/seller-factor.mjs';

const opts={skip:process.env.COMMERCE_PG_TEST!=='1'};
// Throwaway fixtures only. Never emit the key or code, even on failure.
function sample(dir,id,offset=0){
 const file=join(dir,readdirSync(dir).find(n=>n.startsWith('seller-'+id+'-')));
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
 const enroll=person=>enrollSeller(owner,dir,person.id,a,()=>sample(dir,person.id,-1));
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
 for(const role of ['inventory','finance','sales','support','content']){
  const member=role==='inventory'?staff:cookie(await first.login(await add(role,a,one)));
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
 await enroll(person);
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
    await page.locator('#sellerOtp').fill(sample(dir,person.id,-1));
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
