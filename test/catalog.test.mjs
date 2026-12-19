import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { application } from '../src/server.mjs';
import { validPrice,toman,searchText } from '../src/catalog.mjs';
import { hashPassword,token } from '../src/security.mjs';

test('Persian search and exact Toman formatting',()=>{
 assert.equal(searchText('چاي‌ساز ١٢ كالا'),'چای ساز 12 کالا');
 assert.equal(toman('10000005'),'۱٬۰۰۰٬۰۰۰٫۵ تومان');
 assert.equal(validPrice('10000000'),true);
 for(const p of [100,'10.0','1e9','-1','9000000000000000001','01']) assert.equal(validPrice(p),false);
});
test('catalog writes are tenant-scoped and public reader exposes only moderated products', {skip:process.env.COMMERCE_PG_TEST!=='1'},async(t)=>{
 const admin=new pg.Pool(), pool=new pg.Pool({user:'commerce_runtime'}), mod=new pg.Pool({user:'commerce_catalog_moderator'});
 t.after(async()=>Promise.all([admin.end(),pool.end(),mod.end()]));
 const a=randomUUID(),b=randomUUID(),store=randomUUID(),foreign=randomUUID(),seller=randomUUID(),other=randomUUID(),pw='Catalog local test 9140',ph=await hashPassword(pw);
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Catalog A','active'),($2,'Catalog B','active')",[a,b]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label) VALUES($1,$2,'test-catalog','فروشگاه آزمایش'),($3,$4,'test-catalog-b','دوم')",[store,a,foreign,b]);
 await admin.query("INSERT INTO commerce.identities(id,email,password_hash) VALUES($1,'catalog@example.test',$3),($2,'catalog-other@example.test',$3)",[seller,other,ph]);
 await admin.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,role) VALUES($1,$2,$3,'owner'),($4,$5,$6,'owner')",[randomUUID(),seller,a,randomUUID(),other,b]);
 const server=application(pool,{warn:()=>{},localCheckout:true});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const origin='http://127.0.0.1:'+server.address().port;
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const r=(path,method='GET',cookie=null,payload=null,key=null)=>fetch(origin+path,{method,headers:{Origin:origin,...(key?{'Idempotency-Key':key}:{}),...(cookie?{Cookie:cookie}:{}),...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
 const login=async email=>{
  const x=await r('/api/session','POST',null,{email,password:pw});assert.equal(x.status,201);return x.headers.get('set-cookie').split(';')[0];
 };
 const cookie=await login('catalog@example.test'),foreignCookie=await login('catalog-other@example.test');
 const api='/api/tenants/'+a+'/stores/'+store+'/offers';
 const product={slug:'tea-maker',title:'چاي‌ساز ۱۲ <نمونه>',description:'شرح <em>آزمایشی</em>',sku:'TEA-001',variant:'استاندارد',cashIrr:'17000005'};
 assert.equal((await r('/shop/test-catalog')).status,404);
 assert.equal((await r(api,'POST',foreignCookie,product)).status,404);
 assert.equal((await r(api,'POST',cookie,{...product,cashIrr:'1.2'})).status,422);
 const created=await r(api,'POST',cookie,product);assert.equal(created.status,201);
 const {id,sku}=await created.json();
 const stock='/api/tenants/'+a+'/stores/'+store+'/skus/'+sku+'/adjustments', key=randomUUID();
 const update=(delta,reason,code=key,actor=cookie)=>r(stock,'POST',actor,{delta,reason},code);
 assert.equal((await update(1,'موجودی اول',key,foreignCookie)).status,404);
 assert.equal((await update(1,'موجودی اول')).status,201);
 const repeated=await update(1,'موجودی اول');
 assert.equal(repeated.status,200);assert.equal((await repeated.json()).onHand,1);
 assert.equal((await update(2,'موجودی اول')).status,409);
 const attempts=await Promise.all([update(-1,'خروج',randomUUID()),update(-1,'خروج',randomUUID())]);
 assert.deepEqual(attempts.map(x=>x.status).sort(),[201,409]);
 assert.equal((await admin.query('SELECT id FROM commerce.stock_movements WHERE sku_id=$1',[sku])).rowCount,2);
 assert.equal((await r(api,'POST',cookie,product)).status,409);
 assert.equal((await r(api,'GET',foreignCookie)).status,404);
 assert.equal((await (await r(api,'GET',cookie)).json())[0].state,'draft');
 await assert.rejects(pool.query("UPDATE commerce.offers SET state='published'"),{code:'42501'});
 await mod.query('UPDATE commerce.stores SET published=true WHERE id=$1',[store]);
 const hidden=await r('/shop/test-catalog');assert.equal(hidden.status,200);assert.match(await hidden.text(),/کالایی برای نمایش پیدا نشد/);
 await mod.query("UPDATE commerce.offers SET state='published' WHERE id=$1",[id]);
 const list=await r('/shop/test-catalog?q='+encodeURIComponent('چای ساز 12'));
 assert.equal(list.status,200);
 const source=await list.text();
 assert.match(source,/lang="fa"/);assert.match(source,/۱٬۷۰۰٬۰۰۰٫۵ تومان/);assert.match(source,/tea-maker/);assert.doesNotMatch(source,/<نمونه>|<em>/);
 assert.equal((await r('/shop/test-catalog-b/products/tea-maker')).status,404);
 assert.equal((await r('/shop/test-catalog/products/tea-maker')).status,200);
 if(process.env.COMMERCE_BROWSER_TEST==='1'){
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch();
  try{
   const page=await browser.newPage({viewport:{width:390,height:844}}), errors=[];
   page.on('pageerror',x=>errors.push(x.message));
   await page.goto(origin+'/seller');
   await page.getByLabel('ایمیل',{exact:true}).fill('catalog@example.test');
   await page.getByLabel('رمز عبور',{exact:true}).fill(pw);
   await page.getByRole('button',{name:'ورود',exact:true}).click();
   await page.getByText('وارد حساب شدی.').waitFor();
   await page.getByRole('heading',{name:'وضعیت فروشگاه',exact:true}).waitFor();
   await page.getByText('فروش و وجه وصولی: به درگاه واقعی متصل نیست.').waitFor();
   await page.getByLabel('نام کالا',{exact:true}).fill('کتری مرورگر');
   await page.getByLabel('نشانی کالا',{exact:true}).fill('browser-kettle');
   await page.getByLabel('کد کالا',{exact:true}).fill('BR-55');
   await page.getByLabel('نوع یا مشخصه',{exact:true}).fill('معمولی');
   await page.getByLabel('قیمت نقدی (تومان)',{exact:true}).fill('۱٬۲۰۰٬۰۰۰');
   await page.getByRole('button',{name:'ذخیرهٔ پیش‌نویس',exact:true}).click();
   await page.getByText('کالا به صورت پیش‌نویس ذخیره شد.').waitFor();
   await page.getByText('کتری مرورگر • پیش‌نویس').waitFor();
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
   await page.getByRole('link',{name:'مشاهدهٔ ویترین عمومی فروشگاه'}).click();
   await page.getByRole('heading',{name:'فروشگاه آزمایش',exact:true}).waitFor();
   assert.equal(await page.getByRole('link',{name:'کتری مرورگر'}).count(),0);
   assert.deepEqual(errors,[]);
  }finally{await browser.close();}
 }
 assert.equal((await update(1,'آماده‌سازی تست رزرو',randomUUID())).status,201);
 const reserve=(guest,key,qty=1,price='17000005')=>fetch(origin+'/api/local-checkout/test-catalog/products/tea-maker',
  {method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Guest-Token':guest,'Idempotency-Key':key},body:JSON.stringify({quantity:qty,expectedCashIrr:price})});
 const guestA=token(), guestB=token(), keyA=randomUUID(),keyB=randomUUID();
 const wrong=await reserve(guestA,keyA,1,'17000000');assert.equal(wrong.status,409);
 assert.equal((await wrong.json()).code,'checkout_price_changed');
 const results=await Promise.all([reserve(guestA,keyA),reserve(guestB,keyB)]);
 assert.deepEqual(results.map(x=>x.status).sort(),[201,409]);
 const aWon=results[0].status===201;
 const won=await results[aWon?0:1].json();assert.equal(won.paymentEnabled,false);assert.equal(won.totalIrr,'17000005');
 const again=await reserve(aWon?guestA:guestB,aWon?keyA:keyB);
 assert.equal(again.status,200);assert.equal((await again.json()).id,won.id);
 const conflict=await reserve(aWon?guestA:guestB,aWon?keyA:keyB,2);
 assert.equal(conflict.status,409);assert.equal((await conflict.json()).code,'checkout_conflict');
 assert.equal((await admin.query('SELECT reserved FROM commerce.stock_balances WHERE sku_id=$1',[sku])).rows[0].reserved,1);
 await assert.rejects(pool.query('SELECT guest_hash FROM commerce.checkout_drafts'),{code:'42501'});
 await admin.query("UPDATE commerce.checkout_drafts SET expires_at=now()-interval '1 second' WHERE id=$1",[won.id]);
 assert.equal((await pool.query('SELECT commerce.expire_local_checkout(100) AS n')).rows[0].n,1);
 assert.equal((await pool.query('SELECT commerce.expire_local_checkout(100) AS n')).rows[0].n,0);
 assert.equal((await admin.query('SELECT reserved FROM commerce.stock_balances WHERE sku_id=$1',[sku])).rows[0].reserved,0);
 const regained=await reserve(aWon?guestB:guestA,randomUUID());assert.equal(regained.status,201);
 const reportPath='/api/tenants/'+a+'/stores/'+store+'/overview';
 assert.equal((await r(reportPath,'GET',foreignCookie)).status,404);
 const rr=await r(reportPath,'GET',cookie);
 assert.equal(rr.status,200);
 const report=await rr.json();
 assert.deepEqual(report.inventory,{sku_count:process.env.COMMERCE_BROWSER_TEST==='1'?'2':'1',on_hand:'1',reserved:'1',available:'0',catalog_valuation_irr:'17000005'});
 assert.deepEqual(report.drafts,{created:'2',open:'1',expired:'1'});
 assert.equal(report.daily.length,7);
 assert.equal(report.daily.reduce((sum,z)=>sum+Number(z.reservations),0),2);
 assert.deepEqual(report.sales,{status:'not_connected',grossIrr:null,netIrr:null,collectedIrr:null});
 if(process.env.COMMERCE_BROWSER_TEST==='1'){
  assert.equal((await update(1,'آماده‌سازی تست مرورگر',randomUUID())).status,201);
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch();
  try{
   const page=await browser.newPage({viewport:{width:390,height:844}});
   await page.goto(origin+'/shop/test-catalog/products/tea-maker');
   await page.getByRole('button',{name:'رزرو آزمایشی',exact:true}).click();
   await page.getByText('هیچ مبلغی پرداخت نشده است.',{exact:false}).waitFor();
  }finally{await browser.close();}
 }
 await admin.query("UPDATE commerce.tenants SET state='suspended' WHERE id=$1",[a]);
 assert.equal((await r('/shop/test-catalog')).status,404);
});
