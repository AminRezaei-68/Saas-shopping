import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {tokenFormat} from '../src/security.mjs';

const base='http://127.0.0.1:8781';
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
