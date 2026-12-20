import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { application } from '../src/server.mjs';
import { paymentReadiness } from '../src/payment-readiness.mjs';
import { hashPassword } from '../src/security.mjs';

test('seller payment readiness is store scoped, read-only and never reports live capability',{skip:process.env.COMMERCE_PG_TEST!=='1'},async(t)=>{
 const admin=new pg.Pool(),pool=new pg.Pool({user:'commerce_runtime'});
 t.after(async()=>{await pool.end();await admin.end();});
 const [tenant,other,store,draft,foreign,offer,sku,owner,manager,sales,outsider]=Array.from({length:11},()=>randomUUID());
 const pw='Local readiness fixture 5642',email='fixture-payment-owner@example.test';
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Payment A','active'),($2,'Payment B','active')",[tenant,other]);
 await admin.query(`INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES
  ($1,$2,'test-payment-visible','ویترین نمونه',true),($3,$2,'test-payment-hidden','فروشگاه پیش‌نویس',false),($4,$5,'test-payment-other','Other',true)`,[store,tenant,draft,foreign,other]);
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
  VALUES($1,$2,$3,'test-ready-item','نمونه','نمونه','published')`,[offer,tenant,store]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
  VALUES($1,$2,$3,$4,'READINESS1','نمونه',120000)`,[sku,tenant,store,offer]);
 await admin.query(`INSERT INTO commerce.identities(id,email,password_hash) VALUES
  ($1,$2,$3),($4,'fixture-payment-manager@example.test',$3),($5,'fixture-payment-sales@example.test',$3),($6,'fixture-payment-other@example.test',$3)`,
  [owner,email,await hashPassword(pw),manager,sales,outsider]);
 await admin.query(`INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role) VALUES
  (gen_random_uuid(),$1,$2,NULL,'owner'),(gen_random_uuid(),$3,$2,$4,'manager'),
  (gen_random_uuid(),$5,$2,$4,'sales'),(gen_random_uuid(),$6,$7,NULL,'owner')`,[owner,tenant,manager,store,sales,outsider,other]);
 const backend=await paymentReadiness(pool,{actor:owner,tenant,store});
 assert.deepEqual(backend,{
  livePaymentsEnabled:false,liveState:'not_connected',
  local:{checkoutEnabled:false,storePublished:true,hasPublishedVariant:true},
  checks:{merchant:'not_configured',domainAndCallback:'not_verified',sandboxPayment:'not_tested',activation:'not_available'}
 });
 assert.equal(await paymentReadiness(pool,{actor:manager,tenant,store:draft},{localCheckout:true}),null);
 assert.equal(await paymentReadiness(pool,{actor:owner,tenant,store:foreign},{localCheckout:true}),null);
 assert.equal(await paymentReadiness(pool,{actor:owner,tenant:other,store:foreign},{localCheckout:true}),null);
 const server=application(pool,{localCheckout:true,warn:e=>t.diagnostic(e)});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const addr='http://127.0.0.1:'+server.address().port;
 const path=(t=tenant,s=store)=>'/api/tenants/'+t+'/stores/'+s+'/payment-readiness';
 async function login(address){
  const response=await fetch(addr+'/api/session',{method:'POST',headers:{Origin:addr,'Content-Type':'application/json'},body:JSON.stringify({email:address,password:pw})});
  assert.equal(response.status,201);return response.headers.get('set-cookie').split(';')[0];
 }
 const Cookie=await login(email),managerCookie=await login('fixture-payment-manager@example.test');
 const salesCookie=await login('fixture-payment-sales@example.test'),otherCookie=await login('fixture-payment-other@example.test');
 const read=(cookie,p=path())=>fetch(addr+p,{headers:cookie?{Cookie:cookie}:{}});
 assert.equal((await read()).status,401);
 assert.equal((await read(salesCookie)).status,404);
 assert.equal((await read(otherCookie)).status,404);
 assert.equal((await read(Cookie,path(other,foreign))).status,404);
 assert.equal((await read(managerCookie,path(tenant,draft))).status,404);
 const response=await read(managerCookie);
 assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
 assert.deepEqual(await response.json(),{...backend,local:{...backend.local,checkoutEnabled:true}});
 const alternate=await (await read(Cookie,path(tenant,draft))).json();
 assert.deepEqual(alternate.local,{checkoutEnabled:true,storePublished:false,hasPublishedVariant:false});
 assert.equal(alternate.livePaymentsEnabled,false);
 const post=await fetch(addr+path(),{method:'POST',headers:{Origin:addr,Cookie,'Content-Type':'application/json'},body:'{}'});
 assert.equal(post.status,404);
 if(process.env.COMMERCE_BROWSER_TEST==='1'){
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch();
  try{
   const page=await browser.newPage({viewport:{width:390,height:844}});
   page.setDefaultTimeout(10000);await page.goto(addr+'/seller');
   await page.locator('#email').fill(email);
   await page.locator('#password').fill(pw);
   await page.locator('#login button').click();
   await page.locator('#stores').selectOption({label:'ویترین نمونه'});
   const panel=page.locator('#paymentReadiness');
   await panel.locator('summary').click();
   await panel.getByText('درگاه متصل نیست. هیچ پرداخت واقعی انجام نمی‌شود.',{exact:true}).waitFor();
   await panel.getByText('ویترین این فروشگاه منتشر شده است.',{exact:true}).waitFor();
   assert.equal(await panel.locator('form:visible,input:visible,button:visible').count(),0);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
   await page.locator('#stores').selectOption({label:'فروشگاه پیش‌نویس'});
   await panel.locator('summary').click();
   await panel.getByText('هنوز کالای منتشرشده با گونهٔ فعال ندارد.',{exact:true}).waitFor();
   assert.equal(await panel.getByText('ویترین این فروشگاه منتشر شده است.',{exact:true}).count(),0);
   await panel.getByText('فعال‌سازی پرداخت واقعی در این نسخه امکان‌پذیر نیست.',{exact:true}).waitFor();
  }finally{await browser.close();}
 }
});
