import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { application } from '../src/server.mjs';
import { hashPassword } from '../src/security.mjs';

test('P6 local preview takes one plan from manager draft to owner review without changing the buyer storefront',
 {skip:process.env.COMMERCE_PG_TEST!=='1'||process.env.COMMERCE_BROWSER_TEST!=='1'},async(t)=>{
 const admin=new pg.Pool(),pool=new pg.Pool({user:'commerce_runtime'});
 t.after(async()=>{await pool.end();await admin.end();});
 const [tenant,store,offer,sku,manager,owner]=Array.from({length:6},()=>randomUUID());
 const slug='phase-six-preview',product='phase-six-item',password='Phase six isolated fixture 2684';
 const managerEmail='fixture-six-manager@example.test',ownerEmail='fixture-six-owner@example.test';
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Phase 6','active')",[tenant]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,$3,'فروشگاه آزمون فاز شش',true)",[store,tenant,slug]);
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
  VALUES($1,$2,$3,$4,'کالای نمونهٔ اقساط','کالای نمونهٔ اقساط','published')`,[offer,tenant,store,product]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
  VALUES($1,$2,$3,$4,'P6-BLUE','آبی',10000)`,[sku,tenant,store,offer]);
 await admin.query('INSERT INTO commerce.stock_balances(tenant_id,store_id,sku_id,on_hand) VALUES($1,$2,$3,2)',[tenant,store,sku]);
 await admin.query(`INSERT INTO commerce.identities(id,email,password_hash) VALUES($1,$2,$5),($3,$4,$5)`,
  [manager,managerEmail,owner,ownerEmail,await hashPassword(password)]);
 await admin.query(`INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role) VALUES
  (gen_random_uuid(),$1,$3,$4,'manager'),(gen_random_uuid(),$2,$3,NULL,'owner')`,[manager,owner,tenant,store]);
 const server=application(pool,{localCheckout:true,paymentExerciseEnabled:true,installmentExerciseEnabled:true,warn:e=>t.diagnostic(e)});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const addr='http://127.0.0.1:'+server.address().port,shop=addr+'/shop/'+slug;
 const {chromium}=await import('playwright-core');
 const browser=await chromium.launch();
 try{
  const ownerPage=await browser.newPage({viewport:{width:390,height:844}});
  const managerPage=await browser.newPage({viewport:{width:390,height:844}});
  const guest=await browser.newPage({viewport:{width:390,height:844}});
  const remote=[];
  for(const page of [ownerPage,managerPage,guest]){
   page.setDefaultTimeout(10000);
   page.on('request',req=>{if(!req.url().startsWith(addr+'/'))remote.push(req.url());});
  }
  async function login(page,email){
   await page.goto(addr+'/seller');
   await page.locator('#email').fill(email);
   await page.locator('#password').fill(password);
   await page.locator('#login button').click();
   const panel=page.locator('#installmentDraftBox');
   await panel.locator(':scope > summary').click();
   return panel;
  }
  async function checkStorefront(){
   await guest.goto(shop+'/products/'+product);
   await guest.getByRole('button',{name:'افزودن به سبد خرید',exact:true}).waitFor();
   assert.match(await guest.locator('#product-price').textContent(),/۱٬۰۰۰ تومان/);
   assert.doesNotMatch(await guest.locator('main').textContent(),/پیش‌نویس|بازبینی داخلی|درخواست اعتبار|طرح اقساط/);
  }
  await checkStorefront();
  const managerPanel=await login(managerPage,managerEmail);
  await managerPanel.getByLabel('رنگ یا مدل کالا برای طرح اقساط',{exact:true}).selectOption(sku);
  await managerPanel.getByText('قیمت نقدی کالا: ۱٬۰۰۰ تومان',{exact:true}).waitFor();
  await managerPanel.getByLabel('مبلغ کل طرح (تومان)',{exact:true}).fill('۱٬۳۰۰');
  await managerPanel.getByLabel('پیش‌پرداخت طرح (تومان)',{exact:true}).fill('۳۰۰');
  await managerPanel.getByLabel('فاصلهٔ قسط‌های طرح',{exact:true}).selectOption('2');
  await managerPanel.getByText('شروط نمونهٔ این طرح',{exact:true}).click();
  await managerPanel.getByLabel('شیوهٔ بررسی درخواست',{exact:true}).selectOption('manual_review');
  await managerPanel.getByLabel('وضعیت مدارک طرح',{exact:true}).selectOption('none_in_demo');
  await managerPanel.getByLabel('وضعیت تضمین طرح',{exact:true}).selectOption('none_in_demo');
  const [created]=await Promise.all([
   managerPage.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/installment-drafts')),
   managerPanel.getByRole('button',{name:'ذخیرهٔ پیش‌نویس طرح',exact:true}).click()
  ]);
  assert.equal(created.status(),201);
  const draft=await created.json();
  assert.equal(draft.published,false);assert.equal(draft.contractCreated,false);assert.equal(draft.moneyReceived,false);
  assert.equal(draft.stepMonths,2);
  assert.deepEqual(draft.schedule.map(x=>x.unitsIrr),['3333','3333','3334']);
  const managerVersion=managerPanel.locator('#installmentDraftRows details').filter({hasText:'نسخهٔ ۱'});
  await managerVersion.locator('summary').click();
  await managerVersion.getByText('فاصلهٔ اقساط: هر ۲ ماه',{exact:true}).waitFor();
  await managerVersion.getByRole('button',{name:'پیش‌نمایش کارت اقساط',exact:true}).click();
  const card=managerPage.getByRole('dialog',{name:'پیش‌نمایش کارت اقساط'});
  await card.getByText('فقط برای فروشنده؛ این طرح در ویترین خریدار منتشر نشده است.',{exact:true}).waitFor();
  assert.equal(await card.locator('form,a').count(),0);
  await card.getByRole('button',{name:'بستن پیش‌نمایش',exact:true}).click();
  await managerVersion.getByRole('button',{name:'ارسال برای بازبینی داخلی',exact:true}).click();
  await managerPanel.locator('#installmentDraftStatus').getByText('برای بازبینی داخلی ثبت شد؛ منتشر نشده است.',{exact:true}).waitFor();
  await managerPanel.getByText('۱ طرح در انتظار بازبینی داخلی',{exact:true}).waitFor();
  assert.equal(await managerPanel.getByRole('button',{name:'بررسی شد',exact:true}).count(),0);

  const ownerPanel=await login(ownerPage,ownerEmail);
  await ownerPanel.getByLabel('نمای نسخه‌ها',{exact:true}).selectOption('waiting');
  const version=ownerPanel.locator('#installmentDraftRows details').filter({hasText:'نسخهٔ ۱'});
  await version.locator(':scope > summary').click();
  await version.getByRole('button',{name:'بررسی شد',exact:true}).click();
  await ownerPanel.getByText('طرح معتبری در انتظار بازبینی نیست.',{exact:true}).waitFor();
  assert.equal(await ownerPanel.locator('#installmentDraftRows > li').count(),0);
  await ownerPanel.getByLabel('نمای نسخه‌ها',{exact:true}).selectOption('all');
  await version.locator(':scope > summary').click();
  await version.getByText('نتیجهٔ داخلی این نسخه: بررسی شد؛ مجوز انتشار نیست.',{exact:true}).waitFor();
  const exercise=version.locator('details').filter({hasText:'تمرین درخواست اقساط'});
  await version.getByText('تمرین درخواست اقساط',{exact:true}).click();
  const exercisePath=addr+'/api/tenants/'+tenant+'/stores/'+store+'/installment-drafts/'+draft.id+'/application-exercise';
  const options=data=>({headers:{origin:addr},data});
  assert.equal((await guest.request.post(exercisePath,options({scenario:'sample_pass'}))).status(),401);
  assert.equal((await ownerPage.request.post(exercisePath.replace(tenant,randomUUID()),options({scenario:'sample_pass'}))).status(),404);
  assert.equal((await managerPage.request.post(exercisePath,options({scenario:'sample_stop',unexpected:'fixture-only'}))).status(),422);
  const run=exercise.getByRole('button',{name:'اجرای تمرین',exact:true});
  await run.click();
  await exercise.getByText('تمرین به پایان رسید. درخواست یا نتیجهٔ اعتبار ثبت نشد.',{exact:true}).waitFor();
  await exercise.getByLabel('سناریوی نمونه',{exact:true}).selectOption('sample_stop');
  await run.click();
  await exercise.getByText('تمرین در بررسی شرایط متوقف شد. درخواست یا نتیجهٔ اعتبار ثبت نشد.',{exact:true}).waitFor();
  await version.getByText('پیش‌نمایش ماندهٔ اقساط',{exact:true}).click();
  const balance=version.locator('details').filter({hasText:'پیش‌نمایش ماندهٔ اقساط'});
  await balance.getByLabel('مبلغ فرضی (تومان)',{exact:true}).fill('۴۰۰');
  await balance.getByRole('button',{name:'محاسبهٔ مانده',exact:true}).click();
  await balance.getByText('ماندهٔ فرضی: ۶۰۰ تومان • سررسیدگذشته: ۰ تومان • هیچ دریافتی ثبت نشد.',{exact:true}).waitFor();
  const balanceRows=balance.getByRole('list',{name:'ماندهٔ فرضی هر قسط'}).getByRole('listitem');
  assert.match(await balanceRows.nth(0).textContent(),/پوشش کامل.*۳۳۳٫۳ تومان/);
  assert.match(await balanceRows.nth(1).textContent(),/۶۶٫۷ تومان.*۲۶۶٫۶ تومان/);
  await balance.getByLabel('مبلغ فرضی (تومان)',{exact:true}).fill('۱۰۰۰٫۱');
  await balance.getByRole('button',{name:'محاسبهٔ مانده',exact:true}).click();
  await balance.getByText('مبلغ فرضی باید بیشتر از صفر و حداکثر برابر جمع قسط‌های نسخه باشد.',{exact:true}).waitFor();
  assert.equal(await balanceRows.count(),0);



  await checkStorefront();
  const {rows:[result]}=await admin.query(`SELECT d.cash_irr::text,d.total_irr::text,d.step_months,d.schedule,
    (r.submitted_by=$2) AS submitted_by_manager,(v.decided_by=$3) AS decided_by_owner,v.decision
   FROM commerce.local_installment_drafts d JOIN commerce.local_installment_review_submissions r ON r.draft_id=d.id
    JOIN commerce.local_installment_review_decisions v ON v.draft_id=d.id WHERE d.id=$1`,[draft.id,manager,owner]);
  assert.equal(result.cash_irr,'10000');assert.equal(result.total_irr,'13000');assert.equal(result.step_months,2);
  assert.deepEqual(result.schedule,draft.schedule);
  assert.equal(result.submitted_by_manager,true);assert.equal(result.decided_by_owner,true);assert.equal(result.decision,'checked');
  const counters=(await admin.query(`SELECT
   (SELECT count(*)::int FROM commerce.local_orders WHERE store_id=$1) AS orders,
   (SELECT count(*)::int FROM commerce.local_payment_exercise_attempts WHERE store_id=$1) AS exercises,
   (SELECT reserved FROM commerce.stock_balances WHERE store_id=$1 AND sku_id=$2) AS reserved`,[store,sku])).rows[0];
  assert.deepEqual(counters,{orders:0,exercises:0,reserved:0});
  const attemptLogs=(await admin.query("SELECT count(*)::int AS n FROM commerce.audit_events WHERE store_id=$1 AND kind LIKE 'installment.%'",[store])).rows[0].n;
  assert.equal(attemptLogs,3,'Only draft, submission and review were recorded');
  const sellerSkuPath=addr+'/api/tenants/'+tenant+'/stores/'+store+'/offers/'+offer+'/variants';
  const sellerPricePath=addr+'/api/tenants/'+tenant+'/stores/'+store+'/skus/'+sku+'/price';
  const skuLookup=async()=> (await (await ownerPage.request.get(sellerSkuPath)).json()).find(x=>x.id===sku);
  const oldSku=await skuLookup();
  const ownerDraftForm=ownerPanel.locator('#installmentDraftForm');
  await ownerDraftForm.getByLabel('رنگ یا مدل کالا برای طرح اقساط',{exact:true}).selectOption(sku);
  await ownerDraftForm.getByLabel('مبلغ کل طرح (تومان)',{exact:true}).fill('۱٬۷۰۰');
  await ownerDraftForm.getByLabel('پیش‌پرداخت طرح (تومان)',{exact:true}).fill('۴۰۰');
  const sellerOffer=ownerPage.locator('#offers > li > details > summary').filter({hasText:'کالای نمونهٔ اقساط'});
  await sellerOffer.click();
  await sellerOffer.locator('..').getByText('گونه‌ها و قیمت‌ها',{exact:true}).click();
  const editPrice=ownerPage.getByText('ویرایش قیمت آبی',{exact:true});
  await editPrice.click();
  const priceForm=editPrice.locator('..');
  await priceForm.getByLabel('قیمت جدید به تومان',{exact:true}).fill('۱٬۱۰۰');
  const [repriced]=await Promise.all([
   ownerPage.waitForResponse(r=>r.request().method()==='POST'&&r.url()===sellerPricePath),
   priceForm.getByRole('button',{name:'ذخیرهٔ قیمت',exact:true}).click()
  ]);
  assert.equal(repriced.status(),200);
  await ownerPanel.getByText('قیمت نقدی کالا به‌روز شد. مبلغ‌ها و شروط فرم تغییر نکرده‌اند؛ قبل از ذخیره آن‌ها را بررسی کنید.',{exact:true}).waitFor();
  await ownerPanel.getByText('قیمت نقدی کالا: ۱٬۱۰۰ تومان',{exact:true}).waitFor();
  assert.equal(await ownerDraftForm.getByLabel('مبلغ کل طرح (تومان)',{exact:true}).inputValue(),'۱٬۷۰۰');
  assert.equal(await ownerDraftForm.getByLabel('پیش‌پرداخت طرح (تومان)',{exact:true}).inputValue(),'۴۰۰');
  await version.getByText('قیمت نقدی کالا عوض شده است؛ این نسخه با قیمت پیشین نگه داشته شد.',{exact:true}).waitFor();
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM commerce.local_installment_drafts WHERE sku_id=$1',[sku])).rows[0].n,1);
  assert.notEqual((await repriced.json()).priceRevision,oldSku.priceRevision);
  assert.equal((await ownerPage.request.post(exercisePath,options({scenario:'sample_pass'}))).status(),409);
  await guest.reload();
  await guest.getByText('۱٬۱۰۰ تومان',{exact:true}).waitFor();
  const back=await ownerPage.request.post(sellerPricePath,options({cashIrr:'10000',expected:(await repriced.json()).priceRevision}));
  assert.equal(back.status(),200);
  assert.equal((await ownerPage.request.post(exercisePath,options({scenario:'sample_pass'}))).status(),409);
  const listing=await (await ownerPage.request.get(addr+'/api/tenants/'+tenant+'/stores/'+store+'/installment-drafts')).json();
  const old=listing.drafts.find(x=>x.id===draft.id);
  assert.equal(old.priceState,'revision_changed');assert.equal(old.currentCashIrr,old.cashIrr);
  assert.equal(old.canExercise,false);assert.deepEqual(old.schedule,draft.schedule);
  await ownerPage.reload();
  await ownerPanel.locator(':scope > summary').click();
  await version.locator(':scope > summary').click();
  await version.getByText('مبلغ به عدد قبلی برگشته، اما قیمت در این فاصله تغییر کرده است. برای بازبینی، نسخهٔ تازه بسازید.',{exact:true}).waitFor();
  assert.equal(await version.getByText('تمرین درخواست اقساط',{exact:true}).count(),0);
  await checkStorefront();
  const draftPath=addr+'/api/tenants/'+tenant+'/stores/'+store+'/installment-drafts';
  const staleDraft=await managerPage.request.post(draftPath,options({skuId:sku,expectedVersion:1,
   expectedCashIrr:'10000',expectedPriceRevision:oldSku.priceRevision,requestId:randomUUID(),
   totalIrr:'13000',downIrr:'3000',count:3}));
  assert.equal(staleDraft.status(),409);
  const updated=await ownerPage.request.post(sellerPricePath,options({cashIrr:'11000',expected:(await back.json()).priceRevision}));
  assert.equal(updated.status(),200);
  await managerPage.reload();
  await managerPanel.locator(':scope > summary').click();
  await managerVersion.locator(':scope > summary').click();
  await managerVersion.getByRole('button',{name:'استفاده از شرایط این نسخه',exact:true}).click();
  await managerPanel.getByText('شرایط در فرم کپی شد؛ هنوز نسخهٔ تازه ذخیره نشده است.',{exact:true}).waitFor();
  await managerPanel.getByText('قیمت نقدی کالا: ۱٬۱۰۰ تومان',{exact:true}).waitFor();
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM commerce.local_installment_drafts WHERE sku_id=$1',[sku])).rows[0].n,1);
  const [createdAgain]=await Promise.all([
   managerPage.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/installment-drafts')),
   managerPanel.getByRole('button',{name:'ذخیرهٔ پیش‌نویس طرح',exact:true}).click()
  ]);
  assert.equal(createdAgain.status(),201);
  const second=await createdAgain.json();assert.equal(second.version,2);assert.equal(second.cashIrr,'11000');assert.equal(second.totalIrr,'13000');
  const nextVersion=managerPanel.locator('#installmentDraftRows details').filter({hasText:'نسخهٔ ۲'});
  await nextVersion.locator(':scope > summary').click();
  await nextVersion.getByRole('button',{name:'ارسال برای بازبینی داخلی',exact:true}).click();
  await managerPanel.locator('#installmentDraftStatus').getByText('برای بازبینی داخلی ثبت شد؛ منتشر نشده است.',{exact:true}).waitFor();
  await ownerPage.reload();
  await ownerPanel.locator(':scope > summary').click();
  await ownerPanel.getByLabel('نمای نسخه‌ها',{exact:true}).selectOption('waiting');
  const pending=ownerPanel.locator('#installmentDraftRows details').filter({hasText:'نسخهٔ ۲'});
  await pending.locator(':scope > summary').click();
  await pending.getByRole('button',{name:'بررسی شد',exact:true}).click();
  await ownerPanel.getByText('طرح معتبری در انتظار بازبینی نیست.',{exact:true}).waitFor();
  const both=(await admin.query(`SELECT d.version,d.cash_irr::text,d.schedule,v.decision
   FROM commerce.local_installment_drafts d JOIN commerce.local_installment_review_decisions v ON v.draft_id=d.id
   WHERE d.sku_id=$1 ORDER BY d.version`,[sku])).rows;
  assert.deepEqual(both.map(x=>[x.version,x.cash_irr,x.decision]),[[1,'10000','checked'],[2,'11000','checked']]);
  assert.deepEqual(both[0].schedule,draft.schedule);
  await guest.reload();
  await guest.getByText('۱٬۱۰۰ تومان',{exact:true}).waitFor();
  assert.doesNotMatch(await guest.locator('main').textContent(),/پیش‌نویس|بازبینی داخلی|درخواست اعتبار|طرح اقساط/);
  const finalCounters=(await admin.query(`SELECT
   (SELECT count(*)::int FROM commerce.local_orders WHERE store_id=$1) AS orders,
   (SELECT reserved FROM commerce.stock_balances WHERE store_id=$1 AND sku_id=$2) AS reserved`,[store,sku])).rows[0];
  assert.deepEqual(finalCounters,{orders:0,reserved:0});
  const comparisonStore=randomUUID();
  await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label) VALUES($1,$2,'zz-phase-six-empty','فروشگاه دوم آزمایشی')",[comparisonStore,tenant]);
  await ownerPage.reload();
  await ownerPanel.locator(':scope > summary').click();
  await ownerPage.locator('#offers > li > details > summary').filter({hasText:'کالای نمونهٔ اقساط'}).click();
  await ownerPage.getByText('گونه‌ها و قیمت‌ها',{exact:true}).click();
  const freshEdit=ownerPage.getByText('ویرایش قیمت آبی',{exact:true});
  await freshEdit.click();
  const freshForm=freshEdit.locator('..');
  await freshForm.getByLabel('قیمت جدید به تومان',{exact:true}).fill('۱٬۲۰۰');
  let signalPending, releasePending;
  const delayed=new Promise(resolve=>{signalPending=resolve;});
  const release=new Promise(resolve=>{releasePending=resolve;});
  const pathMatcher=url=>url.href===draftPath;
  await ownerPage.route(pathMatcher,async route=>{
   const response=await route.fetch();
   signalPending();
   await release;
   await route.fulfill({response});
  },{times:1});
  try{
   await freshForm.getByRole('button',{name:'ذخیرهٔ قیمت',exact:true}).click();
   await Promise.race([delayed,new Promise((_,reject)=>{const timeout=setTimeout(()=>reject(new Error('Missing delayed draft response')),8000);timeout.unref();})]);
   await ownerPage.locator('#stores').selectOption(comparisonStore);
   await ownerPanel.locator(':scope > summary').click();
   await ownerPanel.getByText('هنوز کالایی با گونهٔ فعال و مبلغ نقدی مشخص برای طرح وجود ندارد.',{exact:true}).waitFor();
   const finished=ownerPage.waitForResponse(r=>r.url()===draftPath);
   releasePending();
   await finished;
   assert.equal(await ownerPage.locator('#stores').inputValue(),comparisonStore);
   assert.equal(await ownerPanel.locator('#installmentDraftRows li').count(),0);
   assert.equal(await ownerPanel.getByText('کالای نمونهٔ اقساط',{exact:false}).count(),0);
  }finally{releasePending();}
  assert.deepEqual(remote,[]);
 }finally{await browser.close();}
});
