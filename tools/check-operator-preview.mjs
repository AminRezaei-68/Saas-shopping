import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';

const base='http://127.0.0.1:8781',storefront='http://127.0.0.1:8778';
const fetchLocal=(url,options={})=>fetch(url,{redirect:'manual',signal:AbortSignal.timeout(3000),...options});
const publicAdmin=await fetchLocal(storefront+'/admin');
assert.equal(publicAdmin.status,404,'The storefront must not serve administrator pages');
const protectedQueue=await fetchLocal(base+'/admin/reviews');
assert.equal(protectedQueue.status,303);
assert.equal(protectedQueue.headers.get('location'),'/admin');
assert.equal(protectedQueue.headers.get('cache-control'),'no-store');
assert.match(protectedQueue.headers.get('content-security-policy')??'',/frame-ancestors 'none'/);
const denied=await fetchLocal(base+'/admin/login',{method:'POST',headers:{Origin:storefront}});
assert.equal(denied.status,403,'The seller preview may not initiate an operator sign-in');
console.log('PASS isolated operator entry, uncached unauthenticated queue, and seller-origin denial');

// Never read the operator's password or authenticator key for an automated probe.
// The authenticated journey runs against a disposable DB in operator-preview.test.mjs.
const browser=await chromium.launch();
try{
 for(const width of [390,1280]){
  const context=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block'}),blocked=[];
  try{
   await context.route('**/*',r=>{
    const u=new URL(r.request().url()),m=r.request().method();
    if(u.origin===base&&m==='GET')return r.continue();
    blocked.push(m+' '+u.pathname);return r.abort();
   });
   const page=await context.newPage();page.setDefaultTimeout(10_000);
   await page.goto(base+'/admin');
   const otp=page.getByLabel('کد یک‌بارمصرف',{exact:true});
   assert.equal(await otp.getAttribute('autocomplete'),'one-time-code');
   assert.equal(await otp.evaluate(e=>e.required&&e.inputMode==='numeric'),true);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
   await page.goto(base+'/admin/reviews');
   await page.getByRole('heading',{name:'ورود ادمین',exact:true}).waitFor();
   assert.deepEqual(blocked,[]);
   console.log('PASS operator preview MFA form, unsigned queue denial and no overflow on '+width);
  }finally{await context.close();}
 }
}finally{await browser.close();}
