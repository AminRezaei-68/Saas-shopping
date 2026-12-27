import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { application } from '../src/server.mjs';
import { hashPassword } from '../src/security.mjs';

test('P5 local journey keeps the buyer order unpaid across a seller exercise and releases the hold on cancellation',
 {skip:process.env.COMMERCE_PG_TEST!=='1'||process.env.COMMERCE_BROWSER_TEST!=='1'},async(t)=>{
 const admin=new pg.Pool(),pool=new pg.Pool({user:'commerce_runtime'});
 t.after(async()=>{await pool.end();await admin.end();});
 const [tenant,store,offer,black,blue,actor]=Array.from({length:6},()=>randomUUID());
 const slug='phase-five-preview',product='phase-five-kettle',email='fixture-phase-five@example.test',password='Phase five isolated fixture 2684';
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Phase 5','active')",[tenant]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,$3,'فروشگاه آزمون فاز پنج',true)",[store,tenant,slug]);
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
  VALUES($1,$2,$3,$4,'کتری نمونه','کتری نمونه','published')`,[offer,tenant,store,product]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
  VALUES($1,$2,$3,$4,'P5-BLACK','مشکی',12000000),($5,$2,$3,$4,'P5-BLUE','آبی',12500000)`,[black,tenant,store,offer,blue]);
 await admin.query(`INSERT INTO commerce.stock_balances(tenant_id,store_id,sku_id,on_hand)
  VALUES($1,$2,$3,0),($1,$2,$4,2)`,[tenant,store,black,blue]);
 await admin.query(`INSERT INTO commerce.local_sku_package_weights(tenant_id,store_id,sku_id,weight_g,revision)
  VALUES($1,$2,$3,1250,gen_random_uuid())`,[tenant,store,blue]);
 await admin.query(`INSERT INTO commerce.local_shipping_methods(tenant_id,store_id,method,cash_irr,coverage,weight_per_kg_irr,eta_min_days,eta_max_days)
  VALUES($1,$2,'seller_delivery',450000,ARRAY['tehran'],20000,2,4)`,[tenant,store]);
 await admin.query("INSERT INTO commerce.identities(id,email,password_hash) VALUES($1,$2,$3)",[actor,email,await hashPassword(password)]);
 await admin.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,role) VALUES($1,$2,$3,'owner')",[randomUUID(),actor,tenant]);
 const stock=async()=>((await admin.query('SELECT on_hand,reserved FROM commerce.stock_balances WHERE sku_id=$1',[blue])).rows[0]);
 const server=application(pool,{localCheckout:true,paymentExerciseEnabled:true,warn:e=>t.diagnostic(e)});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const addr='http://127.0.0.1:'+server.address().port,shop=addr+'/shop/'+slug;
 const {chromium}=await import('playwright-core');
 const browser=await chromium.launch();
 try{
  const buyer=await browser.newPage({viewport:{width:390,height:844}});
  const seller=await browser.newPage({viewport:{width:390,height:844}});
  const stranger=await browser.newPage({viewport:{width:390,height:844}});
  const remote=[];
  for(const page of [buyer,seller,stranger]){
   page.setDefaultTimeout(10000);
   page.on('request',req=>{if(!req.url().startsWith(addr+'/'))remote.push(req.url());});
  }
  await buyer.goto(shop+'/products/'+product);
  const variants=buyer.locator('#choice-sku');
  await variants.selectOption(black);
  assert.equal(await buyer.locator('#cart-add').isDisabled(),true);
  assert.equal(await variants.inputValue(),black);
  assert.equal(await buyer.locator('#product-cart-link').isVisible(),false);
  const offered=buyer.getByRole('list',{name:'گزینه‌های موجود',exact:true}).getByRole('button',{name:/انتخاب آبی/});
  await offered.focus();await buyer.keyboard.press('Enter');
  assert.equal(await variants.inputValue(),blue);
  assert.equal(await variants.evaluate(x=>x===document.activeElement),true);
  assert.equal(await buyer.locator('#product-cart-link').isVisible(),false);
  assert.deepEqual(await stock(),{on_hand:2,reserved:0});
  await buyer.getByRole('button',{name:'افزودن به سبد خرید',exact:true}).click();
  assert.deepEqual(await stock(),{on_hand:2,reserved:0});
  await buyer.getByRole('link',{name:'مشاهدهٔ سبد خرید',exact:true}).click();
  await buyer.getByLabel('روش تحویل',{exact:true}).selectOption('seller_delivery');
  await buyer.getByLabel('شهر تحویل',{exact:true}).selectOption('tehran');
  await buyer.getByText('هزینهٔ تحویل: ۴۹٬۰۰۰ تومان',{exact:true}).waitFor();
  await buyer.getByText('تحویل تخمینی: ۲ تا ۴ روز پس از تکمیل خرید',{exact:true}).waitFor();
  const increase=buyer.getByRole('button',{name:/افزایش تعداد.*آبی/});
  const decrease=buyer.getByRole('button',{name:/کاهش تعداد.*آبی/});
  await increase.focus();await buyer.keyboard.press('Enter');
  await buyer.getByText('هزینهٔ تحویل: ۵۱٬۰۰۰ تومان',{exact:true}).waitFor();
  await increase.and(buyer.locator(':focus')).waitFor();
  assert.equal(await buyer.locator('#cart-total').getAttribute('role'),'status');
  await buyer.getByText('جمع کالاها: ۲٬۵۰۰٬۰۰۰ تومان',{exact:true}).waitFor();
  await decrease.focus();await buyer.keyboard.press('Enter');
  await buyer.getByText('هزینهٔ تحویل: ۴۹٬۰۰۰ تومان',{exact:true}).waitFor();
  await increase.and(buyer.locator(':focus')).waitFor();
  const remove=buyer.getByRole('button',{name:/حذف.*آبی.*از سبد/});
  await remove.focus();await buyer.keyboard.press('Enter');
  await buyer.getByText('سبد خرید خالی است.',{exact:true}).waitFor();
  await buyer.getByRole('link',{name:'ادامهٔ خرید',exact:true}).and(buyer.locator(':focus')).waitFor();
  assert.deepEqual(await stock(),{on_hand:2,reserved:0});
  await buyer.goto(shop+'/products/'+product);
  await variants.selectOption(blue);
  await buyer.getByRole('button',{name:'افزودن به سبد خرید',exact:true}).click();
  await buyer.getByRole('link',{name:'مشاهدهٔ سبد خرید',exact:true}).click();
  await buyer.getByLabel('روش تحویل',{exact:true}).selectOption('seller_delivery');
  await buyer.getByLabel('شهر تحویل',{exact:true}).selectOption('tehran');
  await buyer.getByText('هزینهٔ تحویل: ۴۹٬۰۰۰ تومان',{exact:true}).waitFor();

  assert.match(await buyer.locator('#shipping-total').textContent(),/۱٬۲۹۹٬۰۰۰ تومان/);
  assert.equal(await buyer.locator('#cart-lines li').count(),1);
  assert.match(await buyer.locator('#cart-lines li').textContent(),/آبی/);
  assert.deepEqual(await stock(),{on_hand:2,reserved:0});
  const pay=buyer.getByRole('button',{name:'پرداخت',exact:true});
  assert.equal(await pay.count(),1);
  await pay.focus();await buyer.keyboard.press('Enter');
  await buyer.getByText(/هیچ پرداختی انجام نشده است/).waitFor();
  await buyer.locator('#cart-heading').and(buyer.locator(':focus')).waitFor();
  assert.equal(await buyer.locator('#checkout-timer').getAttribute('aria-live'),'off');
  await buyer.locator('#checkout-timer').waitFor();
  assert.deepEqual(await stock(),{on_hand:2,reserved:1});
  await buyer.reload();
  await buyer.locator('#checkout-timer').waitFor();
  assert.deepEqual(await stock(),{on_hand:2,reserved:1});
  const [placed]=await Promise.all([buyer.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/orders'),{timeout:10000}),
   buyer.getByRole('button',{name:'ثبت سفارش آزمایشی',exact:true}).click()]);
  assert.equal(placed.status(),201);
  const {id:orderId,paymentEnabled,fulfillmentEnabled}=await placed.json();
  assert.equal(paymentEnabled,false);assert.equal(fulfillmentEnabled,false);

  await seller.goto(addr+'/seller');
  await seller.locator('#email').fill(email);
  await seller.locator('#password').fill(password);
  await seller.locator('#login button').click();
  const activity=seller.locator('#orderActivity');
  await activity.locator('summary').click();
  await activity.locator('#activityResult').waitFor();
  assert.match(await activity.locator('#activityMetrics').textContent(),/سفارش لغونشده۱/);
  assert.match(await activity.locator('#activityProducts').textContent(),/کتری نمونه۱ عدد/);
  await activity.locator('#activityRank').selectOption('least');
  assert.equal(await activity.locator('#activityProducts li').count(),1);
  for(const period of ['1','30']){
   await activity.locator('#activityDays').selectOption(period);
   await activity.locator('#activityResult').waitFor();
   assert.equal(await activity.locator('#orderTrend li').count(),Number(period));
  }
  assert.equal(await activity.evaluate(el=>el.scrollWidth>el.clientWidth),false);
  await activity.locator('summary').click();
  const alerts=seller.locator('#stockAlerts');
  await alerts.waitFor();
  const alertUrl=addr+'/api/tenants/'+tenant+'/stores/'+store+'/stock-alerts';
  assert.equal((await buyer.request.get(alertUrl)).status(),401);
  assert.equal((await seller.request.get(alertUrl.replace(tenant,randomUUID()))).status(),404);
  assert.equal((await seller.request.get(alertUrl+'?page=0')).status(),422);
  await alerts.locator(':scope > summary').click();
  const blackRow=alerts.getByRole('listitem').filter({hasText:'P5-BLACK'});
  const blueRow=alerts.getByRole('listitem').filter({hasText:'P5-BLUE'});
  await blackRow.waitFor();await blueRow.waitFor();
  assert.match(await blueRow.textContent(),/موجودی فیزیکی: ۲.*رزروشده: ۱.*آزاد: ۱/);
  await alerts.getByLabel('وضعیت موجودی آزاد',{exact:true}).selectOption('empty');
  await blackRow.waitFor();
  assert.equal(await blueRow.count(),0);
  await alerts.getByLabel('وضعیت موجودی آزاد',{exact:true}).selectOption('low');
  await blueRow.waitFor();
  assert.equal(await blackRow.count(),0);
  const stockExport=alerts.getByRole('link',{name:'دانلود CSV همهٔ موارد این فیلتر',exact:true});
  await stockExport.waitFor();
  const stockExportUrl=addr+await stockExport.getAttribute('href');
  assert.match(stockExportUrl,/stock-alerts\.csv\?filter=low$/);
  assert.equal((await buyer.request.get(stockExportUrl)).status(),401);
  const report=await seller.request.get(stockExportUrl);
  assert.equal(report.status(),200);
  assert.match(report.headers()['content-disposition'],/attachment.*stock-alerts\.csv/);
  const csv=await report.text();
  assert.match(csv,/stock,reserved_stock,available_stock/);
  assert.match(csv,/"P5-BLUE","2","1","1"/);
  assert.doesNotMatch(csv,/P5-BLACK/);


  const panel=seller.locator('#paymentReadiness');
  await panel.locator('summary').click();
  await panel.getByLabel('سفارش آزمایشی',{exact:true}).selectOption(orderId);
  await panel.getByLabel('نتیجهٔ شبیه‌سازی',{exact:true}).selectOption('unknown');
  await panel.getByRole('button',{name:'اجرای تمرین پرداخت',exact:true}).click();
  await panel.getByText('نتیجه قطعی نبود و برای بررسی ثبت شد. هیچ وجهی دریافت نشد.',{exact:true}).waitFor();
  await panel.locator('#paymentExerciseRows li').filter({hasText:orderId}).filter({hasText:'نیازمند بررسی'}).waitFor();
  assert.deepEqual(await stock(),{on_hand:2,reserved:1});

  await buyer.getByRole('link',{name:'مشاهدهٔ سفارش',exact:true}).click();
  await buyer.locator('#guest-history-list summary').first().click();
  const openReceipt=buyer.getByRole('button',{name:'مشاهدهٔ پیش‌فاکتور',exact:true});
  await openReceipt.focus();
  await buyer.keyboard.press('Enter');
  const receipt=buyer.getByRole('dialog',{name:'پیش‌فاکتور سفارش'});
  await receipt.waitFor();
  assert.equal(await receipt.evaluate(x=>x.contains(document.activeElement)),true);
  assert.match(await receipt.textContent(),/هیچ مبلغی پرداخت نشده است/);
  assert.match(await receipt.textContent(),/۱٬۲۹۹٬۰۰۰ تومان/);
  assert.match(await receipt.textContent(),/آبی/);
  assert.doesNotMatch(await receipt.textContent(),/نیازمند بررسی|رد آزمایشی/);
  await buyer.keyboard.press('Escape');
  await receipt.waitFor({state:'hidden'});
  await openReceipt.and(buyer.locator(':focus')).waitFor();
  await buyer.keyboard.press('Enter');
  await receipt.waitFor();
  await receipt.getByRole('button',{name:'بستن',exact:true}).and(buyer.locator(':focus')).waitFor();
  await buyer.keyboard.press('Enter');
  await receipt.waitFor({state:'hidden'});
  await openReceipt.and(buyer.locator(':focus')).waitFor();


  await stranger.goto(shop+'/orders');
  await stranger.getByText('هنوز سفارشی ثبت نکرده‌اید.',{exact:true}).waitFor();
  await buyer.goto(shop+'/checkout');
  buyer.once('dialog',dialog=>dialog.accept());
  const [cancelled]=await Promise.all([buyer.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/cancel'),{timeout:10000}),
   buyer.getByRole('button',{name:'لغو سفارش',exact:true}).click()]);
  assert.equal(cancelled.status(),200);
  await alerts.getByRole('button',{name:'به‌روزرسانی فهرست',exact:true}).click();
  await alerts.getByText(/P5-BLUE.*موجودی فیزیکی: ۲.*رزروشده: ۰.*آزاد: ۲/).waitFor();

  assert.deepEqual(await stock(),{on_hand:2,reserved:0});
  const final=(await admin.query(`SELECT o.payment_state,o.cancelled_at,
    (SELECT count(*)::int FROM commerce.local_fulfillment_events WHERE order_id=o.id) AS shipment_steps,
    (SELECT state FROM commerce.local_payment_exercise_attempts WHERE order_id=o.id) AS exercise_state
   FROM commerce.local_orders o WHERE o.id=$1`,[orderId])).rows[0];
  await activity.locator('summary').click();
  await activity.locator('#activityEmpty').waitFor();
  assert.match(await activity.locator('#activityMetrics').textContent(),/سفارش لغونشده۰.*سفارش لغوشده۱/);
  assert.equal(await activity.locator('#activityProducts li').count(),0);
  assert.equal(final.payment_state,'disabled');assert.ok(final.cancelled_at);
  assert.equal(final.shipment_steps,0);assert.equal(final.exercise_state,'needs_reconciliation');

  await admin.query("INSERT INTO commerce.local_shipping_methods(tenant_id,store_id,method,cash_irr) VALUES($1,$2,'pickup',0)",[tenant,store]);
  await stranger.goto(shop+'/products/'+product);
  await stranger.locator('#choice-sku').selectOption(blue);
  await stranger.getByRole('button',{name:'افزودن به سبد خرید',exact:true}).click();
  await admin.query('UPDATE commerce.skus SET cash_irr=12600000 WHERE id=$1',[blue]);
  const preflight=addr+'/api/local-checkout/'+slug+'/cart-preview';
  const inspect=items=>stranger.request.post(preflight,{headers:{origin:addr},data:{items}});
  const drift=await inspect([{product,skuId:blue,quantity:1,expectedCashIrr:'12500000'}]);
  assert.equal(drift.status(),200);
  assert.deepEqual(await drift.json(),{lines:[{product,skuId:blue,status:'price_changed',currentCashIrr:'12600000'}]});
  const absent=await inspect([{product,skuId:randomUUID(),quantity:1,expectedCashIrr:'12500000'}]);
  assert.equal(absent.status(),200);
  const absentLine=(await absent.json()).lines[0];
  assert.equal(absentLine.status,'missing');assert.equal(Object.hasOwn(absentLine,'currentCashIrr'),false);
  await stranger.getByRole('link',{name:'مشاهدهٔ سبد خرید',exact:true}).click();
  const review=stranger.locator('#cart-review-lines');
  await review.getByText(/قیمت قبلی: ۱٬۲۵۰٬۰۰۰ تومان.*قیمت جدید: ۱٬۲۶۰٬۰۰۰ تومان/).waitFor();
  await stranger.getByLabel('روش تحویل',{exact:true}).selectOption('pickup');
  const stalePay=stranger.getByRole('button',{name:'پرداخت',exact:true});
  assert.equal(await stalePay.isDisabled(),true);
  await review.getByRole('button',{name:/پذیرش قیمت جدید.*آبی/}).click();
  await stranger.getByText('جمع کالاها: ۱٬۲۶۰٬۰۰۰ تومان',{exact:true}).waitFor();
  await stranger.getByText('قیمت جدید پذیرفته شد؛ هنوز رزروی انجام نشده است.',{exact:true}).waitFor();
  await stranger.waitForFunction(()=>!document.querySelector('#cart-pay').disabled);
  assert.equal(await review.locator('li').count(),0);
  assert.deepEqual(await stock(),{on_hand:2,reserved:0});
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM commerce.local_cart_receipts WHERE store_id=$1',[store])).rows[0].n,1);
  await admin.query('UPDATE commerce.skus SET cash_irr=12700000 WHERE id=$1',[blue]);
  await stalePay.click();
  await stranger.getByText('قیمت تغییر کرد و هیچ قلمی رزرو نشد. برای دیدن و پذیرش قیمت جدید به سبد خرید برگردید.',{exact:true}).waitFor();
  assert.equal(await stranger.locator('#checkout-timer').isVisible(),false);
  assert.deepEqual(await stock(),{on_hand:2,reserved:0});
  await stranger.getByRole('link',{name:'بازگشت به سبد خرید',exact:true}).click();
  await review.getByText(/قیمت قبلی: ۱٬۲۶۰٬۰۰۰ تومان.*قیمت جدید: ۱٬۲۷۰٬۰۰۰ تومان/).waitFor();
  assert.equal(await stalePay.isDisabled(),true);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM commerce.local_cart_receipts WHERE store_id=$1',[store])).rows[0].n,1);

  await admin.query('UPDATE commerce.stock_balances SET on_hand=0 WHERE sku_id=$1',[blue]);
  await buyer.goto(shop+'/products/'+product);
  await variants.selectOption(black);
  assert.equal(await buyer.getByRole('list',{name:'گزینه‌های موجود',exact:true}).count(),0);
  assert.equal(await buyer.locator('#cart-add').isDisabled(),true);
  await admin.query('UPDATE commerce.skus SET active=false WHERE id=$1',[black]);
  await buyer.reload();
  await buyer.getByText('این کالا فعلاً ناموجود است.',{exact:true}).waitFor();
  assert.equal(await buyer.locator('#cart-add').isDisabled(),true);
  assert.deepEqual(remote,[]);
 }finally{await browser.close();}
});
