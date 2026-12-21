import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {tokenFormat} from '../src/security.mjs';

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

const fixture=JSON.parse(await readFile(new URL('../.local/preview/operator-login.json',import.meta.url),'utf8'));
assert.equal(fixture.username,'admin@preview.test');
assert.ok(tokenFormat(fixture.password),'Expected the private operator sample login');
const browser=await chromium.launch();
try{
 for(const width of [390,1280]){
  const context=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block'}),blocked=[];
  try{
   await context.route('**/*',r=>{
    const u=new URL(r.request().url()),m=r.request().method();
    if(u.origin===base&&(m==='GET'||m==='POST'&&['/admin/login','/admin/logout'].includes(u.pathname)))return r.continue();
    blocked.push(m+' '+u.pathname);return r.abort();
   });
   const page=await context.newPage();page.setDefaultTimeout(10_000);
   await page.goto(base+'/admin');
   await page.getByLabel('ایمیل ادمین').fill(fixture.username);
   await page.getByLabel('رمز عبور').fill(fixture.password);
   const post=page.waitForResponse(r=>r.url()===base+'/admin/login');
   await page.getByRole('button',{name:'ورود',exact:true}).click();
   assert.equal((await post).status(),303);
   await page.getByRole('heading',{name:'درخواست فروشندگان',exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
   await page.getByRole('link',{name:'نیاز به اصلاح',exact:true}).click();
   await page.getByRole('heading',{name:'نیاز به اصلاح',exact:true}).waitFor();
   await page.getByRole('button',{name:'خروج',exact:true}).click();
   await page.getByRole('heading',{name:'ورود ادمین',exact:true}).waitFor();
   await page.goto(base+'/admin/reviews');
   await page.getByRole('heading',{name:'ورود ادمین',exact:true}).waitFor();
   assert.deepEqual(blocked,[]);
   console.log('PASS operator preview login, queue filter, logout, denial and no overflow on '+width);
  }finally{await context.close();}
 }
}finally{await browser.close();}
