import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { application } from '../src/server.mjs';
import { hashPassword } from '../src/security.mjs';

test('seller preview, publishing, concurrent theme edits and restoration stay within store scope', {skip:process.env.COMMERCE_PG_TEST!=='1'},async(t)=>{
 const admin=new pg.Pool(), pool=new pg.Pool({user:'commerce_runtime'});
 t.after(async()=>{await pool.end();await admin.end()});
 const a=randomUUID(),b=randomUUID(),first=randomUUID(),other=randomUUID(),draft=randomUUID(),offer=randomUUID(),owner=randomUUID(),staff=randomUUID(),rival=randomUUID();
 const pass='Local theme fixture 1277', hash=await hashPassword(pass);
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Theme A','active'),($2,'Theme B','active')",[a,b]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'test-theme-a','فروشگاه آزمایشی قالب',true),($3,$4,'test-theme-b','فروشگاه دیگر',true),($5,$2,'test-theme-draft','فروشگاه منتشرنشده',false)",[first,a,other,b,draft]);
 await admin.query("INSERT INTO commerce.identities(id,email,password_hash) VALUES($1,'theme-owner@example.test',$4),($2,'theme-staff@example.test',$4),($3,'theme-rival@example.test',$4)",[owner,staff,rival,hash]);
 await admin.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role) VALUES($1,$2,$3,NULL,'owner'),($4,$5,$3,$6,'sales'),($7,$8,$9,NULL,'owner')",[randomUUID(),owner,a,randomUUID(),staff,first,randomUUID(),rival,b]);
 await admin.query("INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state) VALUES($1,$2,$3,'sample-theme-offer','محصول آزمایشی','محصول آزمایشی','published')",[offer,a,first]);
 await admin.query("INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr) VALUES($1,$2,$3,$4,'THEME-1','نمونه',12500000)",[randomUUID(),a,first,offer]);

 const service=application(pool,{warn:e=>t.diagnostic(e)});
 service.listen(0,'127.0.0.1');await once(service,'listening');
 t.after(()=>new Promise(resolve=>service.close(resolve)));
 const addr='http://127.0.0.1:'+service.address().port;
 const call=(path,cookie,value)=>fetch(addr+path,{method:value?'POST':'GET',headers:{...(cookie?{Cookie:cookie}:{}),...(value?{Origin:addr,'Content-Type':'application/json'}:{})},body:value?JSON.stringify(value):undefined});
 const path=(tenant,store)=>'/api/tenants/'+tenant+'/stores/'+store+'/theme';
 const login=async email=>{
  const r=await call('/api/session',null,{email,password:pass});
  assert.equal(r.status,201);return r.headers.get('set-cookie').split(';')[0];
 };
 const cookie=await login('theme-owner@example.test'), restricted=await login('theme-staff@example.test'), foreign=await login('theme-rival@example.test');
 const own=path(a,first), second=path(b,other), closed=path(a,draft);
 assert.equal((await call(own)).status,401);
 assert.equal((await call(own,restricted)).status,404);
 assert.equal((await call(own,foreign,{expected:null,preset:'minimal',headline:''})).status,404);
 assert.equal((await call(own,cookie,{expected:null,preset:'missing',headline:''})).status,422);
 const before=await (await call(own,cookie)).json();assert.deepEqual(before.active,{id:null,preset:'general',headline:''});
 const seeded=await call(second,foreign,{expected:null,preset:'minimal',headline:'فروشگاه مستقل'});
 assert.equal(seeded.status,201);const foreignId=(await seeded.json()).id;
 assert.equal((await call(own,cookie,{expected:null,restoreFrom:foreignId})).status,404);
 assert.equal((await call(closed,cookie,{expected:null,preset:'minimal',headline:'فروشگاه خصوصی'})).status,201);
 assert.equal((await call('/shop/test-theme-draft')).status,404);
 assert.equal((await pool.query("SELECT preset FROM commerce.public_store_theme('test-theme-draft')")).rowCount,0);

 let firstId;
 if(process.env.COMMERCE_BROWSER_TEST==='1'){
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch();
  try{
   const page=await browser.newPage({viewport:{width:390,height:844}});
   await page.goto(addr+'/seller');
   await page.locator('#email').fill('theme-owner@example.test');
   await page.locator('#password').fill(pass);
   await page.locator('#login button').click();
   await page.locator('#themeBox summary').click();
   await page.locator('#themePreset').selectOption('electronics');
   await page.locator('#themeHeadline').fill('ارسال < سریع');
   assert.equal(await page.locator('#themeSample').getAttribute('class'),'theme-electronics');
   assert.match(await (await call('/shop/test-theme-a')).text(),/body class="theme-general"/);
   await page.locator('#themeForm button').click();
   await page.getByText('نسخهٔ قالب ذخیره شد.').waitFor();
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  }finally{await browser.close();}
  firstId=(await (await call(own,cookie)).json()).active.id;
 }else{
  const result=await call(own,cookie,{expected:null,preset:'electronics',headline:'ارسال < سریع'});
  assert.equal(result.status,201);firstId=(await result.json()).id;
 }
 assert.equal(typeof firstId,'string');
 const page=await (await call('/shop/test-theme-a')).text();
 assert.match(page,/body class="theme-electronics"/);assert.match(page,/ارسال &lt; سریع/);assert.match(page,/محصول آزمایشی/);
 const themes=await Promise.all('minimal general'.split(' ').map(preset=>call(own,cookie,{expected:firstId,preset,headline:'تغییر همزمان'})));
 assert.deepEqual(themes.map(x=>x.status).sort(),[201,409]);
 const updated=(await themes.find(x=>x.status===201).json()).id;
 const restored=await call(own,cookie,{expected:updated,restoreFrom:firstId});assert.equal(restored.status,201);
 const final=await (await call(own,cookie)).json();assert.equal(final.active.preset,'electronics');assert.equal(final.active.restored_from,firstId);assert.equal(final.history.length,3);
 assert.match(await (await call('/shop/test-theme-b')).text(),/فروشگاه مستقل/);
 assert.equal((await pool.query('SELECT id FROM commerce.store_theme_revisions')).rowCount,0);
 assert.equal((await admin.query('SELECT count(*)::int AS n FROM commerce.audit_events WHERE store_id=$1 AND kind LIKE $2',[first,'theme.%'])).rows[0].n,3);
});
