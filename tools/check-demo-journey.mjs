import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// Explicitly pinned to the local demo, never an arbitrary host or a real store.
const origin='http://127.0.0.1:8778';
const demo='/shop/demo-sarv';
const product=demo+'/products/preview-two-colors';
const {username,password}=JSON.parse(await readFile(new URL('../.local/preview/demo-login.json',import.meta.url),'utf8'));
if(username!=='seller@preview.test'||typeof password!=='string'||!password)throw new Error('The sample preview login is required');
const browser=await chromium.launch();
const blocked=[];
const answers={};
async function contextFor(mode){
 const ctx=await browser.newContext({viewport:{width:360,height:800}});
 await ctx.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),method=req.method();
  if(url.origin===origin&&(method==='GET'||method==='HEAD'||
    mode==='seller'&&url.pathname==='/api/session'&&['POST','DELETE'].includes(method)||
    mode==='buyer'&&method==='POST'&&url.pathname==='/api/local-checkout/demo-sarv/cart-preview')){
   return route.continue();
  }
  blocked.push(method+' '+url.pathname);
  return route.abort();
 });
 return ctx;
}
try{
 const buyer=await contextFor('buyer');
 try{
  const page=await buyer.newPage();
  assert.equal((await page.goto(origin+demo)).status(),200);
  const filters=page.locator('.catalog-options');
  assert.equal(await filters.evaluate(node=>node.open),false);
  await filters.locator('summary').click();
  assert.equal(await page.getByLabel('کمترین قیمت (تومان)',{exact:true}).isVisible(),true);
  assert.equal((await page.goto(origin+product)).status(),200);
  await page.locator('#choice-sku').waitFor();
  const option=await page.locator('#choice-sku option[data-available="true"]').first().getAttribute('value');
  assert.ok(option,'One local sample model must be in stock');
  await page.locator('#choice-sku').selectOption(option);
  assert.equal(await page.locator('#variant-availability').textContent(),'موجود');
  await page.getByRole('button',{name:'افزودن به سبد خرید',exact:true}).click();
  await page.getByRole('link',{name:'مشاهدهٔ سبد خرید',exact:true}).click();
  await page.locator('#cart-lines li').first().waitFor();
  assert.equal(await page.locator('#cart-lines li').count(),1);
  const pay=page.getByRole('button',{name:'پرداخت',exact:true});
  assert.equal(await pay.count(),1);
  const box=await pay.boundingBox();
  assert.ok(box&&box.y+box.height<=800,'Mobile payment control is above the viewport end');
  const city=page.getByLabel('شهر تحویل',{exact:true});
  assert.equal(await city.isVisible(),false);
  if(await page.getByLabel('روش تحویل',{exact:true}).isVisible()){
   await page.getByLabel('روش تحویل',{exact:true}).selectOption('pickup');
   await page.waitForFunction(()=>!document.querySelector('#cart-pay').disabled);
   assert.equal(await city.isVisible(),false);
  }
  assert.equal(await page.locator('#cart-reserve').isVisible(),false);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  const direct=await buyer.newPage();
  assert.equal((await direct.goto(origin+demo+'/checkout')).status(),200);
  assert.equal(await direct.getByRole('heading',{name:'پرداخت',exact:true}).count(),1);
  assert.equal(await direct.locator('#checkout-timer').isVisible(),false);
  assert.equal(await direct.locator('#cart-reserve').isVisible(),false);
  answers.buyer=true;
 }finally{await buyer.close();}
 const seller=await contextFor('seller');
 try{
  const page=await seller.newPage();
  assert.equal((await page.goto(origin+'/seller')).status(),200);
  await page.locator('#email').fill(username);
  await page.locator('#password').fill(password);
  await page.locator('#login button').click();
  await page.locator('#billingLimitsRows li').first().waitFor();
  assert.equal(await page.locator('#billingLimitsRows li').count(),4);
  await page.locator('#opsReportCsv').waitFor();
  assert.match(await page.locator('#opsReportCsv').getAttribute('href'),/^\/api\/tenants\/[a-f\d-]+\/stores\/[a-f\d-]+\/overview\.csv$/i);
  const payment=page.locator('#paymentReadiness');
  await payment.locator('summary').click();
  await payment.getByText('درگاه متصل نیست. هیچ پرداخت واقعی انجام نمی‌شود.',{exact:true}).waitFor();
  assert.equal(await payment.locator('#paymentLiveChecks li').count(),4);
  await payment.getByText('پرداخت در محیط آزمایشی درگاه هنوز بررسی نشده است.',{exact:true}).waitFor();
  await payment.getByRole('heading',{name:'سوابق تمرین پرداخت',exact:true}).waitFor();
  assert.equal(await payment.locator('input[type=password],input[type=file]').count(),0);
  answers.gatewayNotConnected=true;
  const createLink=page.getByRole('link',{name:'افزودن کالا',exact:true});
  assert.equal(await page.locator('#onboardingPanel').evaluate(node=>node.open),false);
  const shortcut=await createLink.boundingBox();
  assert.ok(shortcut&&shortcut.y+shortcut.height<800,'Main seller action is above the viewport end');
  await createLink.click();
  await page.waitForURL(/#newOfferTitle$/);
  assert.equal(await page.getByLabel('رنگ یا مدل',{exact:true}).inputValue(),'معمولی');
  assert.equal(await page.locator('#offerWebAddress').evaluate(x=>x.open),false);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.locator('#logout').click();
  await page.locator('#login button').waitFor();
  answers.seller=true;
 }finally{await seller.close();}
 assert.deepEqual(blocked,[]);
 console.log(JSON.stringify({demo:'demo-sarv',viewport:360,...answers,reservations:false,orders:false,payments:false,externalRequests:false}));
}finally{await browser.close();}
