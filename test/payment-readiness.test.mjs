import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { application } from '../src/server.mjs';
import { paymentReadiness } from '../src/payment-readiness.mjs';
import { localDueDate } from '../src/installments.mjs';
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
 await t.test('installment schedule is just an exact store-scoped preview, not a financial record',async()=>{
  const send=(cookie,payload,pathTenant=tenant,pathStore=store)=>fetch(addr+'/api/tenants/'+pathTenant+'/stores/'+pathStore+'/installment-preview',{
   method:'POST',headers:{Origin:addr,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(payload)
  });
  const input={cashIrr:'9000',totalIrr:'10000',downIrr:'2000',count:3};
  assert.equal((await send(null,input)).status,401);
  assert.equal((await send(salesCookie,input)).status,404);
  assert.equal((await send(otherCookie,input)).status,404);
  assert.equal((await send(Cookie,input,other,foreign)).status,404);
  const approved=await send(managerCookie,input);assert.equal(approved.status,200);
  const quote=await approved.json();
  assert.equal(quote.simulation,true);assert.equal(quote.contractCreated,false);assert.equal(quote.moneyReceived,false);
  assert.deepEqual(quote.lines.map(x=>x.unitsIrr),['2666','2666','2668']);
  assert.ok(quote.lines.every(x=>x.timeZone==='Asia/Tehran'));
  assert.equal(quote.financingDifferenceIrr,'1000');
  const spaced=await (await send(managerCookie,{...input,stepMonths:2})).json();
  assert.equal(spaced.stepMonths,2);
  assert.deepEqual(spaced.lines.map(x=>x.jalali),[2,4,6].map(m=>localDueDate(spaced.referenceAt,m).jalali));
  assert.deepEqual(spaced.lines.map(x=>x.amountIrr??x.unitsIrr),['2666','2666','2668']);
  assert.equal((await send(Cookie,{...input,stepMonths:4})).status,422);
  assert.equal((await send(Cookie,{...input,count:13,stepMonths:6})).status,422);

  for(const payload of [{...input,totalIrr:'2000'},{...input,count:37},{...input,providerUnit:'IRT'}]){
   assert.equal((await send(Cookie,payload)).status,422);
  }
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM commerce.local_orders WHERE store_id=$1',[store])).rows[0].n,0);
 });
 await t.test('installment drafts freeze the catalog price and are never public',async()=>{
  const draftsPath=(t=tenant,s=store)=>'/api/tenants/'+t+'/stores/'+s+'/installment-drafts';
  const send=(cookie,payload)=>fetch(addr+draftsPath(),{method:'POST',
   headers:{Origin:addr,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(payload)});
  const source=(await (await read(Cookie,draftsPath())).json()).skus;
  assert.equal(source[0].cashIrr,'120000');assert.equal(source[0].version,0);
  assert.equal((await read(salesCookie,draftsPath())).status,404);
  assert.equal((await read(otherCookie,draftsPath())).status,404);
  const input={skuId:sku,requestId:randomUUID(),expectedVersion:0,expectedCashIrr:'120000',totalIrr:'140000',downIrr:'20000',count:3};
  assert.equal((await send(salesCookie,input)).status,404);
  assert.equal((await send(Cookie,{...input,expectedCashIrr:'120001'})).status,409);
  assert.equal((await send(Cookie,{...input,skuId:randomUUID()})).status,404);
  const concurrent=await Promise.all([send(Cookie,input),send(managerCookie,input)]);
  assert.deepEqual(concurrent.map(x=>x.status).sort(),[200,201]);
  const [first,replay]=await Promise.all(concurrent.map(x=>x.json()));
  assert.deepEqual(first,replay);
  assert.equal(first.version,1);assert.equal(first.cashIrr,'120000');assert.equal(first.count,3);
  assert.equal(first.published,false);assert.equal(first.contractCreated,false);assert.equal(first.moneyReceived,false);
  assert.deepEqual(first.schedule.map(x=>x.unitsIrr),['40000','40000','40000']);
  assert.equal((await send(Cookie,{...input,totalIrr:'150000'})).status,409);
  assert.equal((await send(Cookie,{...input,requestId:randomUUID()})).status,409);
  assert.equal((await send(Cookie,{...input,requestId:randomUUID(),expectedVersion:1,conditions:{eligibility:'manual_review',documents:'personal_data',guarantee:'unset'}})).status,422);
  const conditions={eligibility:'manual_review',documents:'separate_review',guarantee:'none_in_demo'};
  const revision={...input,requestId:randomUUID(),expectedVersion:1,totalIrr:'170000',stepMonths:2,conditions};
  const updated=await send(Cookie,revision);
  assert.equal(updated.status,201);assert.equal((await updated.json()).version,2);
  const history=await (await read(Cookie,draftsPath())).json();
  assert.deepEqual(history.drafts.map(x=>x.totalIrr),['170000','140000']);
  assert.deepEqual(history.drafts.map(x=>x.version),[2,1]);
  assert.deepEqual(history.drafts.map(x=>x.stepMonths),[2,1]);
  assert.deepEqual(history.drafts[0].conditions,conditions);
  assert.deepEqual(history.drafts[1].conditions,{eligibility:'unset',documents:'unset',guarantee:'unset'});
  assert.equal((await send(Cookie,{...revision,conditions:{...conditions,guarantee:'separate_review'}})).status,409);

  assert.deepEqual(history.drafts[0].schedule.map(x=>x.jalali),[2,4,6].map(m=>localDueDate(history.drafts[0].referenceAt,m).jalali));
  assert.deepEqual(history.drafts[1].schedule.map(x=>x.jalali),[1,2,3].map(m=>localDueDate(history.drafts[1].referenceAt,m).jalali));

  assert.equal(history.skus[0].version,2);
  assert.equal((await read(null,draftsPath())).status,401);
  assert.equal((await pool.query('SELECT id FROM commerce.local_installment_drafts')).rowCount,0);
  const publicPage=await (await fetch(addr+'/shop/test-payment-visible/products/test-ready-item')).text();
  assert.doesNotMatch(publicPage,/طرح اقساط|پیش‌نویس|۱۷٬۰۰۰/);
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM commerce.audit_events WHERE store_id=$1 AND kind='installment.draft.created'`,[store])).rows[0].n,2);
 });
 await t.test('draft condition checklist distinguishes unspecified from sample-ready without publishing',async()=>{
  const base='/api/tenants/'+tenant+'/stores/'+store+'/installment-drafts';
  const {drafts:[configured,legacy]}=await (await read(Cookie,base)).json();
  assert.equal(configured.exampleConditionsComplete,true);assert.deepEqual(configured.missingConditions,[]);
  assert.equal(legacy.exampleConditionsComplete,false);assert.deepEqual(legacy.missingConditions,['eligibility','documents','guarantee']);
  assert.ok([configured,legacy].every(x=>x.status==='draft'&&x.published===false&&x.contractCreated===false));
 });
 await t.test('internal review accepts only the latest valid draft and cannot publish it',async()=>{
  const base='/api/tenants/'+tenant+'/stores/'+store+'/installment-drafts';
  const {drafts:[current,old]}=await (await read(Cookie,base)).json();
  assert.equal(current.canSubmitReview,true);assert.equal(old.canSubmitReview,false);
  const queuePath=base+'?view=waiting';
  const empty=await (await read(Cookie,queuePath)).json();
  assert.equal(empty.waitingCount,'0');assert.deepEqual(empty.drafts,[]);
  assert.equal((await read(salesCookie,queuePath)).status,404);
  assert.equal((await read(otherCookie,queuePath)).status,404);
  assert.equal((await read(Cookie,base+'?view=other')).status,422);
  const review=(cookie,id)=>fetch(addr+base+'/'+id+'/review',{method:'POST',headers:{Origin:addr,Cookie:cookie}});
  assert.equal((await review(Cookie,old.id)).status,409);
  assert.equal((await review(salesCookie,current.id)).status,404);
  assert.equal((await review(otherCookie,current.id)).status,404);
  const simultaneous=await Promise.all([review(Cookie,current.id),review(managerCookie,current.id)]);
  assert.deepEqual(simultaneous.map(x=>x.status).sort(),[200,201]);
  const records=await Promise.all(simultaneous.map(x=>x.json()));
  assert.ok(records.every(x=>x.published===false&&x.contractCreated===false));
  assert.equal(records[0].reviewSubmittedAt,records[1].reviewSubmittedAt);
  const submitted=(await (await read(Cookie,base)).json()).drafts[0];
  assert.equal(submitted.reviewState,'submitted');assert.equal(submitted.canSubmitReview,false);
  assert.equal(submitted.status,'draft');assert.equal(submitted.published,false);
  const queued=await (await read(managerCookie,queuePath)).json();
  assert.equal(queued.waitingCount,'1');assert.deepEqual(queued.drafts.map(x=>x.id),[current.id]);
  await admin.query('UPDATE commerce.skus SET cash_irr=120010 WHERE id=$1',[sku]);
  const stale=await (await read(Cookie,queuePath)).json();
  assert.equal(stale.waitingCount,'0');assert.deepEqual(stale.drafts,[]);
  await admin.query('UPDATE commerce.skus SET cash_irr=120000 WHERE id=$1',[sku]);
  assert.equal((await pool.query('SELECT draft_id FROM commerce.local_installment_review_submissions')).rowCount,0);
  const publicPage=await (await fetch(addr+'/shop/test-payment-visible/products/test-ready-item')).text();
  assert.doesNotMatch(publicPage,/بازبینی داخلی|طرح اقساط/);
 });
 await t.test('only the store owner records one internal decision and it never publishes the draft',async()=>{
  const base='/api/tenants/'+tenant+'/stores/'+store+'/installment-drafts';
  const {drafts:[submitted,old]}=await (await read(Cookie,base)).json();
  assert.equal(submitted.canDecideReview,true);
  assert.equal((await (await read(managerCookie,base)).json()).drafts[0].canDecideReview,false);
  const decide=(cookie,id,decision,reason)=>fetch(addr+base+'/'+id+'/review-decision',{method:'POST',
   headers:{Origin:addr,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({decision,reason})});
  assert.equal((await decide(Cookie,old.id,'checked')).status,404);
  assert.equal((await decide(managerCookie,submitted.id,'checked')).status,404);
  assert.equal((await decide(otherCookie,submitted.id,'checked')).status,404);
  assert.equal((await decide(Cookie,submitted.id,'publish')).status,422);
  assert.equal((await decide(Cookie,submitted.id,'changes_requested')).status,422);
  assert.equal((await decide(Cookie,submitted.id,'changes_requested','not_a_reason')).status,422);
  assert.equal((await decide(Cookie,submitted.id,'checked','schedule')).status,422);
  const results=await Promise.all([decide(Cookie,submitted.id,'checked'),decide(Cookie,submitted.id,'checked')]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,201]);
  const decisions=await Promise.all(results.map(r=>r.json()));
  assert.ok(decisions.every(x=>x.decision==='checked'&&x.published===false&&x.contractCreated===false));
  assert.equal(decisions[0].reviewDecidedAt,decisions[1].reviewDecidedAt);
  assert.equal((await decide(Cookie,submitted.id,'changes_requested')).status,409);
  const {drafts:[after]}=await (await read(managerCookie,base)).json();
  assert.equal(after.reviewDecision,'checked');assert.equal(after.canDecideReview,false);
  assert.equal(after.status,'draft');assert.equal(after.published,false);
  const cleared=await (await read(Cookie,base+'?view=waiting')).json();
  assert.equal(cleared.waitingCount,'0');assert.deepEqual(cleared.drafts,[]);
  assert.equal((await pool.query('SELECT draft_id FROM commerce.local_installment_review_decisions')).rowCount,0);
 });
 await t.test('historical installment versions keep their price and due dates after catalog changes',async()=>{
  const draftsPath='/api/tenants/'+tenant+'/stores/'+store+'/installment-drafts';
  const get=async()=>(await (await read(Cookie,draftsPath)).json());
  const before=await get();
  assert.ok(before.drafts.every(x=>x.priceState==='matches'));
  await admin.query('UPDATE commerce.skus SET cash_irr=125010 WHERE id=$1',[sku]);
  const repriced=await get();
  assert.ok(repriced.drafts.every(x=>x.priceState==='changed'&&x.cashIrr==='120000'&&x.currentCashIrr==='125010'));
  assert.equal(repriced.drafts[0].reviewState,'needs_update');
  assert.equal(repriced.drafts[0].canSubmitReview,false);
  assert.deepEqual(repriced.drafts.map(x=>x.schedule),before.drafts.map(x=>x.schedule));
  const priceSnapshot=repriced.drafts.map(x=>x.cashIrr);
  await admin.query('UPDATE commerce.skus SET active=false WHERE id=$1',[sku]);
  const inactive=await get();
  assert.ok(inactive.drafts.every(x=>x.priceState==='unavailable'&&x.currentCashIrr===null));
  assert.deepEqual(inactive.drafts.map(x=>x.cashIrr),priceSnapshot);
  assert.equal(inactive.skus.length,0);
  await admin.query('UPDATE commerce.skus SET active=true WHERE id=$1',[sku]);
 });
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
   const estimate=page.locator('#installmentPreview');
   await estimate.locator('summary').click();
   await estimate.getByLabel('مبلغ خرید نقدی فرضی (تومان)',{exact:true}).fill('۹۰۰');
   await estimate.getByLabel('مبلغ کل اقساط با پیش‌پرداخت (تومان)',{exact:true}).fill('۱٬۰۰۰');
   await estimate.getByLabel('پیش‌پرداخت (تومان)',{exact:true}).fill('۲۰۰');
   await estimate.getByLabel('فاصلهٔ قسط‌ها در برآورد',{exact:true}).selectOption('3');
   await estimate.getByRole('button',{name:'محاسبهٔ آزمایشی',exact:true}).click();
   await estimate.locator('#installmentPreviewRows li').filter({hasText:'قسط ۳'}).waitFor();
   assert.match(await estimate.locator('#installmentPreviewRows li').last().textContent(),/۲۶۶٫۸ تومان/);
   assert.match(await estimate.locator('#installmentPreviewStatus').textContent(),/تفاوت با خرید نقدی: ۱۰۰ تومان/);
   assert.match(await estimate.locator('#installmentPreviewStatus').textContent(),/فاصلهٔ قسط‌ها: هر ۳ ماه/);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
   await page.locator('#stores').selectOption({label:'ویترین نمونه'});
   const drafts=page.locator('#installmentDraftBox');
   await drafts.locator(':scope > summary').click();
   await drafts.getByLabel('رنگ یا مدل کالا برای طرح اقساط',{exact:true}).selectOption(sku);
   await drafts.getByText('قیمت نقدی کالا: ۱۲٬۵۰۱ تومان',{exact:true}).waitFor();
   const oldVersion=drafts.locator('#installmentDraftRows details').filter({hasText:'نسخهٔ ۱'});
   await oldVersion.locator('summary').click();
   await oldVersion.getByText('قیمت نقدی کالا عوض شده است؛ این نسخه با قیمت پیشین نگه داشته شد.',{exact:true}).waitFor();
   await oldVersion.getByText('قیمت نقدی ثبت‌شده در این نسخه: ۱۲٬۰۰۰ تومان',{exact:true}).waitFor();
   await oldVersion.getByText('قیمت نقدی امروز: ۱۲٬۵۰۱ تومان',{exact:true}).waitFor();
   assert.equal(await oldVersion.getByRole('list',{name:'جدول اقساط این نسخه'}).locator('li').count(),3);
   await oldVersion.getByRole('button',{name:'پیش‌نمایش کارت اقساط',exact:true}).click();
   const card=page.getByRole('dialog',{name:'پیش‌نمایش کارت اقساط'});
   await card.getByText('فقط برای فروشنده؛ این طرح در ویترین خریدار منتشر نشده است.',{exact:true}).waitFor();
   await card.getByText('این پیش‌نمایش مربوط به قیمت ثبت‌شدهٔ نسخه است، نه قیمت امروز کالا.',{exact:true}).waitFor();
   assert.equal(await card.getByText('۱۲٬۰۰۰ تومان',{exact:true}).count(),1);
   await card.getByText('شروط تعیین‌نشده در این نسخه:',{exact:true}).waitFor();
   assert.deepEqual(await card.locator('.installment-condition-checklist li').allTextContents(),
    ['شیوهٔ بررسی درخواست','وضعیت مدارک','وضعیت تضمین']);
   await card.getByText('مبلغ هر قسط و سررسید نمونه',{exact:true}).click();
   assert.equal(await card.locator('ol li').count(),3);
   assert.equal(await card.locator('form,a').count(),0);
   assert.equal(await card.locator('button').count(),1);
   assert.equal(await card.evaluate(node=>node.getBoundingClientRect().width<=innerWidth),true);
   await card.getByRole('button',{name:'بستن پیش‌نمایش',exact:true}).click();
   await card.waitFor({state:'hidden'});
   await oldVersion.getByRole('button',{name:'استفاده از شرایط این نسخه',exact:true}).click();
   await drafts.getByText('شرایط در فرم کپی شد؛ هنوز نسخهٔ تازه ذخیره نشده است.',{exact:true}).waitFor();
   assert.equal(await drafts.getByLabel('مبلغ کل طرح (تومان)',{exact:true}).inputValue(),'14000');
   assert.equal(await drafts.getByLabel('پیش‌پرداخت طرح (تومان)',{exact:true}).inputValue(),'2000');
   assert.equal(await drafts.getByLabel('تعداد قسط طرح',{exact:true}).inputValue(),'3');
   assert.equal(await drafts.getByLabel('فاصلهٔ قسط‌های طرح',{exact:true}).inputValue(),'1');
   assert.equal((await admin.query('SELECT count(*)::int AS n FROM commerce.local_installment_drafts WHERE store_id=$1',[store])).rows[0].n,2);

   await drafts.getByLabel('پیش‌پرداخت طرح (تومان)',{exact:true}).fill('۲٬۰۰۰');
   await drafts.getByLabel('فاصلهٔ قسط‌های طرح',{exact:true}).selectOption('6');
   await drafts.getByText('شروط نمونهٔ این طرح',{exact:true}).click();
   await drafts.getByLabel('شیوهٔ بررسی درخواست',{exact:true}).selectOption('manual_review');
   await drafts.getByLabel('وضعیت مدارک طرح',{exact:true}).selectOption('separate_review');
   await drafts.getByLabel('وضعیت تضمین طرح',{exact:true}).selectOption('none_in_demo');

   await drafts.getByRole('button',{name:'ذخیرهٔ پیش‌نویس طرح',exact:true}).click();
   await drafts.getByText('نسخهٔ ۳ ذخیره شد؛ در ویترین منتشر نشده است.',{exact:true}).waitFor();
   const newVersion=drafts.locator('#installmentDraftRows details').filter({hasText:'نسخهٔ ۳'});
   await newVersion.locator('summary').click();
   await newVersion.getByText('قیمت نقدی این نسخه با قیمت امروز یکسان است.',{exact:true}).waitFor();
   await newVersion.getByText('فاصلهٔ اقساط: هر ۶ ماه',{exact:true}).waitFor();
   await newVersion.getByText('مدارک: مدارک در فرایند جدا بررسی شوند',{exact:true}).waitFor();
   await newVersion.getByText('تضمین: در نمونه تضمینی درخواست نمی‌شود',{exact:true}).waitFor();
   await newVersion.getByText('هر سه شرط نمونه مشخص است؛ به معنی مجوز انتشار یا تأیید اعتبار نیست.',{exact:true}).waitFor();

   await newVersion.getByRole('button',{name:'ارسال برای بازبینی داخلی',exact:true}).click();
   await newVersion.getByRole('button',{name:'ارسال برای بازبینی داخلی',exact:true}).waitFor({state:'hidden'});
   await newVersion.locator('summary').click();
   await newVersion.getByText('برای بازبینی داخلی ثبت شد؛ منتشر نشده است.',{exact:true}).waitFor();
   await drafts.getByLabel('نمای نسخه‌ها',{exact:true}).selectOption('waiting');
   await drafts.locator('#installmentDraftRows li').filter({hasText:'نسخهٔ ۲'}).waitFor({state:'hidden'});
   await newVersion.locator('summary').waitFor();
   assert.equal(await drafts.locator('#installmentDraftRows > li').count(),1);
   await drafts.getByText('۱ طرح در انتظار بازبینی داخلی',{exact:true}).waitFor();
   await newVersion.locator('summary').click();
   await newVersion.getByRole('button',{name:'نیازمند اصلاح',exact:true}).click();
   assert.equal(await newVersion.getByRole('button',{name:'ثبت نیاز به اصلاح',exact:true}).isDisabled(),true);
   await newVersion.getByLabel('علت اصلاح',{exact:true}).selectOption('schedule');
   await newVersion.getByRole('button',{name:'ثبت نیاز به اصلاح',exact:true}).click();
   await newVersion.getByRole('button',{name:'نیازمند اصلاح',exact:true}).waitFor({state:'hidden'});
   await drafts.getByText('طرح معتبری در انتظار بازبینی نیست.',{exact:true}).waitFor();
   assert.equal(await drafts.locator('#installmentDraftRows > li').count(),0);
   await drafts.getByLabel('نمای نسخه‌ها',{exact:true}).selectOption('all');
   await newVersion.locator('summary').click();
   await newVersion.getByText('نتیجهٔ داخلی این نسخه: نیازمند اصلاح؛ مجوز انتشار نیست.',{exact:true}).waitFor();
   await newVersion.getByText('علت اصلاح: تعداد یا سررسید قسط‌ها',{exact:true}).waitFor();
   const base=path(tenant,store).replace('/payment-readiness','/installment-drafts');
   const {drafts:[updated]}=await (await read(Cookie,base)).json();
   const repeat=reason=>fetch(addr+base+'/'+updated.id+'/review-decision',{method:'POST',
    headers:{Origin:addr,Cookie,'Content-Type':'application/json'},body:JSON.stringify({decision:'changes_requested',reason})});
   assert.equal(updated.reviewReason,'schedule');
   const same=await repeat('schedule');assert.equal(same.status,200);assert.equal((await same.json()).replayed,true);
   assert.equal((await repeat('amounts')).status,409);


   const priorReview=drafts.locator('#installmentDraftRows details').filter({hasText:'نسخهٔ ۲'});
   await priorReview.locator('summary').click();
   await priorReview.getByText('این نسخه برای بازبینی ثبت شده بود؛ نسخهٔ تازه‌تری وجود دارد.',{exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);


  }finally{await browser.close();}
 }
});
