import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { application } from '../src/server.mjs';
import { hashPassword,token } from '../src/security.mjs';

test('staff activates a draft variant and the guest reserves only the chosen SKUs', {skip:process.env.COMMERCE_PG_TEST!=='1'},async(t)=>{
 const admin=new pg.Pool(),runtime=new pg.Pool({user:'commerce_runtime'}),mod=new pg.Pool({user:'commerce_catalog_moderator'});
 t.after(()=>Promise.all([admin.end(),runtime.end(),mod.end()]));
 const tenant=randomUUID(),store=randomUUID(),actor=randomUUID(),staff=randomUUID(),pw='Local variant fixture 4196',ph=await hashPassword(pw);
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Variant tenant','active')",[tenant]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label) VALUES($1,$2,'test-variant-shop','فروشگاه انتخاب گونه')",[store,tenant]);
 await admin.query("INSERT INTO commerce.identities(id,email,password_hash) VALUES($1,'variant-owner@example.test',$3),($2,'variant-sales@example.test',$3)",[actor,staff,ph]);
 await admin.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role) VALUES($1,$2,$3,$4,'owner'),($5,$6,$3,$4,'sales')",[randomUUID(),actor,tenant,store,randomUUID(),staff]);
 const server=application(runtime,{localCheckout:true,warn:()=>{}});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const origin='http://127.0.0.1:'+server.address().port;
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const request=(path,method='GET',data,cookie,extra)=>fetch(origin+path,{method,headers:{Origin:origin,...(data?{'Content-Type':'application/json'}:{}),...(cookie?{Cookie:cookie}:{}),...extra},...(data?{body:JSON.stringify(data)}:{})});
 async function login(email){const r=await request('/api/session','POST',{email,password:pw});assert.equal(r.status,201);return r.headers.get('set-cookie').split(';')[0];}
 const owner=await login('variant-owner@example.test'),sales=await login('variant-sales@example.test');
 const prefix='/api/tenants/'+tenant+'/stores/'+store;
 const created=await request(prefix+'/offers','POST',{slug:'demo-variant',title:'کالای دونوعی',description:'',sku:'V-FIRST',variant:'رنگ اول',cashIrr:'10000'},owner);
 assert.equal(created.status,201);
 const offer=await created.json(),base=prefix+'/offers/'+offer.id+'/variants';
 async function add(input){const r=await request(base,'POST',input,owner);assert.equal(r.status,201);return r.json();}
 const second=await add({sku:'V-SECOND',variant:'رنگ دوم',cashIrr:'15505'}),hidden=await add({sku:'V-HIDDEN',variant:'رنگ پنهان',cashIrr:'10'});
 const activate=(id,who=owner)=>request(base+'/'+id,'PATCH',{active:true},who);
 assert.equal((await activate(second.id,sales)).status,404);
 for(const [sku,n] of [[offer.sku,4],[second.id,3],[hidden.id,1]]){
  const r=await request(prefix+'/skus/'+sku+'/adjustments','POST',{delta:n,reason:'موجودی برای آزمایش گونه'},owner,{'Idempotency-Key':randomUUID()});assert.equal(r.status,201);
 }
 const productUrl='/shop/test-variant-shop/products/demo-variant';
 await mod.query('UPDATE commerce.stores SET published=true WHERE id=$1',[store]);
 assert.equal((await request(productUrl)).status,404);
 let browser,page;
 if(process.env.COMMERCE_BROWSER_TEST==='1'){
  const {chromium}=await import('playwright-core');browser=await chromium.launch();
  t.after(()=>browser.close());
  page=await browser.newPage({viewport:{width:390,height:844}});
  await page.goto(origin+'/seller');
  await page.getByLabel('ایمیل',{exact:true}).fill('variant-owner@example.test');
  await page.getByLabel('رمز عبور',{exact:true}).fill(pw);
  await page.getByRole('button',{name:'ورود',exact:true}).click();
  const panel=page.getByText('کالای دونوعی • پیش‌نویس',{exact:true});await panel.click();
  await panel.locator('..').getByText('گونه‌ها و قیمت‌ها',{exact:true}).click();
  await page.getByRole('button',{name:'فعال‌سازی رنگ دوم',exact:true}).click();
  await page.getByText('گونه فعال شد و فقط پس از انتشار کالا در ویترین نمایش داده می‌شود.',{exact:true}).waitFor();
 }else{
  assert.equal((await activate(second.id)).status,200);
 }
 assert.equal((await activate(second.id)).status,200);
 assert.equal((await request(productUrl)).status,404);
 await mod.query("UPDATE commerce.offers SET state='published' WHERE id=$1",[offer.id]);
 assert.equal((await activate(hidden.id)).status,409);
 const view=await request(productUrl);assert.equal(view.status,200);
 const html=await view.text();assert.match(html,/رنگ اول/);assert.match(html,/رنگ دوم/);assert.doesNotMatch(html,/رنگ پنهان/);
 const guest=token(),checkout='/api/local-checkout/test-variant-shop',product='demo-variant';
 const auth=(key)=>({'X-Guest-Token':guest,'Idempotency-Key':key});
 const one=(sku,amount,key=randomUUID())=>request(checkout+'/products/'+product,'POST',{skuId:sku,quantity:1,expectedCashIrr:amount},null,auth(key));
 assert.equal((await one(hidden.id,'10')).status,404);
 assert.equal((await one(randomUUID(),'10000')).status,404);
 assert.equal((await one(second.id,'10000')).status,409);
 const key=randomUUID(),single=await one(second.id,'15505',key);assert.equal(single.status,201);
 assert.equal((await one(offer.sku,'10000',key)).status,409);
 assert.equal((await one(second.id,'15505',key)).status,200);
 const balances=async()=>Object.fromEntries((await admin.query('SELECT sku_id,reserved FROM commerce.stock_balances WHERE store_id=$1',[store])).rows.map(x=>[x.sku_id,x.reserved]));
 assert.deepEqual(await balances(),{[offer.sku]:0,[second.id]:1,[hidden.id]:0});
 const items=[{product,skuId:offer.sku,quantity:1,expectedCashIrr:'10000'},{product,skuId:second.id,quantity:1,expectedCashIrr:'15505'}];
 const hold=(items,id=randomUUID())=>request(checkout+'/cart','POST',{items},null,auth(id));
 assert.equal((await hold([items[0],items[0]])).status,422);
 const nonAtomic=await hold([items[0],{...items[1],quantity:3}]);assert.equal(nonAtomic.status,409);
 const failure=await nonAtomic.json();
 assert.deepEqual(Object.fromEntries(failure.recovery.map(x=>[x.skuId,x.status])),{[offer.sku]:'available',[second.id]:'unavailable'});
 assert.ok(failure.recovery.every(x=>Object.keys(x).sort().join(',')==='product,skuId,status'));
 const priceFailure=await hold([items[0],{...items[1],expectedCashIrr:'1'}]);
 assert.equal(priceFailure.status,409);
 assert.equal((await priceFailure.json()).recovery.find(x=>x.skuId===second.id).status,'price_changed');
 assert.deepEqual(await balances(),{[offer.sku]:0,[second.id]:1,[hidden.id]:0});
 const cartKey=randomUUID(), cart=await hold(items,cartKey);assert.equal(cart.status,201);
 const receipt=await cart.json();
 assert.equal(receipt.totalIrr,'25505');assert.equal(receipt.paymentEnabled,false);
 assert.equal((await hold(items.toReversed(),cartKey)).status,200);
 assert.deepEqual(await balances(),{[offer.sku]:1,[second.id]:2,[hidden.id]:0});
 if(page){
  await page.goto(origin+productUrl);
  const select=page.getByLabel('گونهٔ کالا',{exact:true});
  await select.selectOption(offer.sku);
  await page.getByRole('button',{name:'افزودن / تغییر تعداد در سبد',exact:true}).click();
  await select.selectOption(second.id);
  assert.equal(await page.locator('#product-price').textContent(),'۱٬۵۵۰٫۵ تومان');
  await page.getByRole('button',{name:'افزودن / تغییر تعداد در سبد',exact:true}).click();
  await page.locator('#cart-lines').getByText(/کالای دونوعی.*رنگ اول/).waitFor();
  await page.locator('#cart-lines').getByText(/کالای دونوعی.*رنگ دوم/).waitFor();
  await page.getByRole('button',{name:'رزرو یک‌جای سبد',exact:true}).click();
  await page.getByRole('button',{name:'ثبت سفارش آزمایشی',exact:true}).click();
  await page.locator('#cart-order-result').getByText(/پرداخت و ارسال غیرفعال است/).waitFor();
  assert.deepEqual(await balances(),{[offer.sku]:2,[second.id]:3,[hidden.id]:0});
  const order=(await admin.query('SELECT item_snapshot,payment_state FROM commerce.local_orders WHERE store_id=$1',[store])).rows[0];
  assert.equal(order.payment_state,'disabled');assert.deepEqual(order.item_snapshot.map(x=>x.title).sort(),['کالای دونوعی • رنگ اول','کالای دونوعی • رنگ دوم']);
  await page.reload();
  await page.getByLabel('گونهٔ کالا',{exact:true}).selectOption(second.id);
  await page.getByText('این گونه فعلاً موجود نیست.',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  // A second buyer adds both choices; another hold then takes the last second variant.
  const replenished=await request(prefix+'/skus/'+second.id+'/adjustments','POST',{delta:1,reason:'نمونهٔ تغییر موجودی پس از افزودن به سبد'},owner,{'Idempotency-Key':randomUUID()});
  assert.equal(replenished.status,201);
  const next=await browser.newPage({viewport:{width:390,height:844}});
  await next.goto(origin+productUrl);
  const selectNext=next.getByLabel('گونهٔ کالا',{exact:true}),addNext=next.getByRole('button',{name:'افزودن / تغییر تعداد در سبد',exact:true});
  await selectNext.selectOption(offer.sku);await addNext.click();
  await selectNext.selectOption(second.id);await addNext.click();
  assert.equal((await one(second.id,'15505')).status,201);
  await next.getByRole('button',{name:'رزرو یک‌جای سبد',exact:true}).click();
  await next.locator('#cart-excluded').getByText('کالای دونوعی • رنگ دوم — برای تعداد انتخاب‌شده موجود نیست',{exact:true}).waitFor();
  assert.deepEqual(await balances(),{[offer.sku]:2,[second.id]:4,[hidden.id]:0});
  assert.equal(await next.locator('#cart-lines li').count(),2);
  await next.getByRole('button',{name:'فقط اقلام موجود را رزرو کن',exact:true}).click();
  await next.getByRole('button',{name:'ثبت سفارش آزمایشی',exact:true}).waitFor();
  assert.equal(await next.locator('#cart-lines li').count(),1);
  assert.deepEqual(await balances(),{[offer.sku]:3,[second.id]:4,[hidden.id]:0});
  await next.getByRole('button',{name:'ثبت سفارش آزمایشی',exact:true}).click();
  await next.locator('#cart-order-result').getByText(/پرداخت و ارسال غیرفعال است/).waitFor();
  const subset=(await admin.query('SELECT item_snapshot FROM commerce.local_orders WHERE store_id=$1 ORDER BY created_at DESC LIMIT 1',[store])).rows[0].item_snapshot;
  assert.deepEqual(subset.map(x=>x.title),['کالای دونوعی • رنگ اول']);
 }
});
