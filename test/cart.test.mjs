import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { application } from '../src/server.mjs';
import { token } from '../src/security.mjs';

test('atomic store-scoped cart reservations preserve stock, totals and retries', {skip:process.env.COMMERCE_PG_TEST!=='1'},async(t)=>{
 const admin=new pg.Pool(), pool=new pg.Pool({user:'commerce_runtime'});
 t.after(async()=>{await pool.end();await admin.end()});
 const a=randomUUID(),b=randomUUID(),store=randomUUID(),other=randomUUID(),offerA=randomUUID(),offerB=randomUUID(),offerC=randomUUID();
 const [skuA,skuB,skuC]=[randomUUID(),randomUUID(),randomUUID()].sort();
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Cart A','active'),($2,'Cart B','active')",[a,b]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'test-cart-a','آزمایش سبد',true),($3,$4,'test-cart-b','آزمایش دوم',true)",[store,a,other,b]);
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
  VALUES($1,$2,$3,'cart-product-a','محصول اول','محصول اول','published'),($4,$2,$3,'cart-product-b','محصول دوم','محصول دوم','published'),($5,$6,$7,'cart-product-c','محصول بیرونی','محصول بیرونی','published')`,[offerA,a,store,offerB,offerC,b,other]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
  VALUES($1,$2,$3,$4,'CART1','نمونه',99005),($5,$2,$3,$6,'CART2','نمونه',129000),($7,$8,$9,$10,'CART3','نمونه',9000)`,[skuA,a,store,offerA,skuB,offerB,skuC,b,other,offerC]);
 await admin.query(`INSERT INTO commerce.stock_balances(tenant_id,store_id,sku_id,on_hand)
  VALUES($1,$2,$3,5),($1,$2,$4,3),($5,$6,$7,3)`,[a,store,skuA,skuB,b,other,skuC]);
 const server=application(pool,{localCheckout:true,warn:e=>t.diagnostic(e)});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const addr='http://127.0.0.1:'+server.address().port;
 const call=(items,key,guest,shop='test-cart-a')=>fetch(addr+'/api/local-checkout/'+shop+'/cart',{method:'POST',
  headers:{Origin:addr,'Content-Type':'application/json','Idempotency-Key':key,'X-Guest-Token':guest},
  body:JSON.stringify({items})});
 const first={product:'cart-product-a',quantity:1,expectedCashIrr:'99005'};
 const second={product:'cart-product-b',quantity:1,expectedCashIrr:'129000'};
 const foreign={product:'cart-product-c',quantity:1,expectedCashIrr:'9000'};
 const guest=token(), key=randomUUID();
 const balances=async()=>(await admin.query('SELECT reserved FROM commerce.stock_balances WHERE sku_id=ANY($1::uuid[]) ORDER BY sku_id',[[skuA,skuB,skuC]])).rows.map(x=>x.reserved);
 assert.equal((await call([first,{...second,quantity:4}],key,guest)).status,409);
 assert.deepEqual(await balances(),[0,0,0]);
 assert.equal((await admin.query('SELECT count(*)::int AS n FROM commerce.checkout_drafts WHERE tenant_id=$1',[a])).rows[0].n,0);
 assert.equal((await call([first,{...second,expectedCashIrr:'42'}],key,guest)).status,409);
 assert.deepEqual(await balances(),[0,0,0]);
 assert.equal((await call([first,foreign],key,guest)).status,404);
 assert.equal((await call([first,first],key,guest)).status,422);
 const responses=await Promise.all([call([first,second],key,guest),call([second,first],key,guest)]);
 assert.deepEqual(responses.map(r=>r.status).sort(),[200,201]);
 const receipts=await Promise.all(responses.map(r=>r.json()));
 assert.equal(receipts[0].id,receipts[1].id);assert.equal(receipts[0].totalIrr,'228005');assert.equal(receipts[0].paymentEnabled,false);
 assert.equal(receipts[0].lines.length,2);
 assert.equal((await call([first],key,guest)).status,409);
 assert.equal((await call([first,second],key,guest,'test-cart-b')).status,404);
 assert.deepEqual(await balances(),[1,1,0]);
 await assert.rejects(pool.query('SELECT guest_hash FROM commerce.local_cart_receipts'),{code:'42501'});
 const raced=await Promise.all([call([first,{...second,quantity:2}],randomUUID(),token()),call([first,{...second,quantity:2}],randomUUID(),token())]);
 assert.deepEqual(raced.map(r=>r.status).sort(),[201,409]);assert.deepEqual(await balances(),[2,3,0]);
 await admin.query("UPDATE commerce.checkout_drafts SET expires_at=now()-interval '1 second' WHERE tenant_id=$1",[a]);
 await admin.query("UPDATE commerce.local_cart_receipts SET expires_at=now()-interval '1 second' WHERE tenant_id=$1",[a]);
 assert.equal((await pool.query('SELECT commerce.expire_local_checkout(100) AS n')).rows[0].n,4);
 assert.deepEqual(await balances(),[0,0,0]);
 const replay=await call([first,second],key,guest);assert.equal(replay.status,200);assert.equal((await replay.json()).status,'expired');
 assert.deepEqual(await balances(),[0,0,0]);
 if(process.env.COMMERCE_BROWSER_TEST==='1'){
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch();
  try{
   const page=await browser.newPage({viewport:{width:390,height:844}});
   await page.goto(addr+'/shop/test-cart-a/products/cart-product-a');
   await page.locator('#cart-add').click();
   await page.goto(addr+'/shop/test-cart-a/products/cart-product-b');
   await page.locator('#cart-add').click();
   await page.goto(addr+'/shop/test-cart-a');
   assert.equal(await page.locator('#cart-lines li').count(),2);
   await page.locator('#cart-reserve').click();
   await page.getByText('هیچ پرداختی انجام نشده است.',{exact:false}).waitFor();
   assert.match(await page.locator('#cart-result').textContent(),/۲۲٬۸۰۰٫۵ تومان/);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
   await page.goto(addr+'/shop/test-cart-b');
   assert.equal(await page.locator('#cart-lines li').count(),0);
   assert.deepEqual(await balances(),[1,1,0]);
  }finally{await browser.close();}
 }
});
