import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {operatorFactor} from '../src/operator-factor.mjs';
import {hashPassword} from '../src/security.mjs';
import {apply} from '../src/onboarding.mjs';
import {localOperatorServer} from '../src/operator-preview.mjs';

test('local operator web login isolates sellers, pages the queue and records one decision', {skip:process.env.COMMERCE_PG_TEST!=='1'},async(t)=>{
 const admin=new pg.Pool(),seller=new pg.Pool({user:'commerce_runtime'}),operator=new pg.Pool({user:'commerce_onboarding_operator'});
 t.after(async()=>Promise.all([admin.end(),seller.end(),operator.end()]));
 const input=await admin.query("SELECT version FROM commerce.agreement_versions WHERE active");
 const version=input.rows[0]?.version??'operator-web-fixture';
 if(!input.rowCount)await admin.query("INSERT INTO commerce.agreement_versions(version,title,content,active) VALUES($1,'توافق نمونه','فقط برای آزمون',true)",[version]);
 const username='admin@preview.test',password='local operator fixture 0339';
 const passwordHash=await hashPassword(password),sellerPassword='different seller fixture 7712', sellerHash=await hashPassword(sellerPassword);
 const actions=[];
 for(let ix=0;ix<28;ix++){
  const id=randomUUID();
  await admin.query('INSERT INTO commerce.identities(id,email,password_hash) VALUES($1,$2,$3)',[id,'op-fixture-'+ix+'@example.test',sellerHash]);
  actions.push(await apply(seller,id,{storeSlug:'operator-web-'+ix,businessName:'درخواست نمونه '+ix,agreementVersion:version,accepted:true}));
 }
 // Public RFC 6238 test key, last six digits of Appendix B, SHA-1.
 const key=Buffer.from('12345678901234567890');
 const now=59000;
 let instant=now;
 const server=localOperatorServer(operator,{username,passwordHash,consumeCode:operatorFactor(key),clock:()=>instant});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const addr='http://127.0.0.1:'+server.address().port;
 const request=(p,values,headers={})=>fetch(addr+p,{method:values===undefined?'GET':'POST',redirect:'manual',
  headers:{...(values===undefined?{}:{Origin:addr,'Content-Type':'application/x-www-form-urlencoded'}),...headers},
  ...(values===undefined?{}:{body:new URLSearchParams(values)})});
 assert.equal((await request('/admin')).status,200);
 assert.equal((await request('/admin/reviews',undefined,{Cookie:'commerce_sid=FAKE'})).status,303);
 const first='/admin/reviews/'+actions[0].id;
 assert.equal((await request(first,{decision:'approved',reason:'تأیید ساختگی',confirm:'yes'})).status,401);
 assert.equal((await request('/admin/login',{username,password},{Origin:'https://example.invalid'})).status,403);
 assert.equal((await request('/admin/login',{username:'op-fixture-0@example.test',password:sellerPassword})).status,401);
 assert.equal((await request('/admin/login',{username,password})).status,401);
 const login=await request('/admin/login',{username,password,otp:'۲۸۷۰۸۲'});
 assert.equal(login.status,303);
 const cookie=login.headers.get('set-cookie');
 assert.match(cookie,/Path=\/admin; HttpOnly; SameSite=Strict; Max-Age=1800/);
 const auth={Cookie:cookie.split(';')[0]};
 const list=await request('/admin/reviews',undefined,auth);
 assert.equal(list.status,200);assert.equal(list.headers.get('cache-control'),'no-store');
 assert.match(await list.text(),/صفحهٔ بعد/);
 const following=await request('/admin/reviews?state=submitted&page=2',undefined,auth);
 assert.match(await following.text(),/صفحهٔ قبل/);
 assert.equal((await request('/admin/reviews?state=unknown',undefined,auth)).status,422);
 const fromPage=first+'?fromState=submitted&fromPage=2';
 const draftText='دلیل تمرینی < متن و & نشانه';
 const invalid=await request(fromPage,{decision:'approved',reason:draftText},auth);
 assert.equal(invalid.status,422);
 const rejectedHtml=await invalid.text();
 assert.match(rejectedHtml,/href="\/admin\/reviews\?state=submitted&amp;page=2"/);
 assert.match(rejectedHtml,/تأیید نهایی را علامت بزنید/);
 assert.match(rejectedHtml,/name="confirm"[^>]* aria-invalid="true" aria-describedby="review-error"/);
 assert.match(invalid.headers.get('content-security-policy'),/style-src 'self'; font-src 'self'/);
 assert.doesNotMatch(invalid.headers.get('content-security-policy'),/unsafe-inline/);
 assert.match(rejectedHtml,/<option value="approved" selected>/);
 assert.match(rejectedHtml,/دلیل تمرینی &lt; متن و &amp; نشانه<\/textarea>/);
 assert.doesNotMatch(rejectedHtml,/name="confirm"[^>]* checked/);
 assert.equal((await admin.query('SELECT count(*)::int AS n FROM commerce.seller_review_log WHERE application_id=$1',[actions[0].id])).rows[0].n,0);
 const fresh=await request(first,undefined,auth);
 assert.doesNotMatch(await fresh.text(),/دلیل تمرینی/);
 const badContext=await request(first+'?fromState=submitted&fromPage=999',undefined,auth);
 assert.match(await badContext.text(),/href="\/admin\/reviews\?state=submitted&amp;page=1"/);
 const final=await Promise.all([request(first,{decision:'approved',reason:'تأیید ساختگی',confirm:'yes'},auth),
  request(first,{decision:'approved',reason:'تأیید تکراری',confirm:'yes'},auth)]);
 assert.deepEqual(final.map(r=>r.status).sort(),[303,409]);
 const trace=await admin.query('SELECT count(*)::int AS n FROM commerce.seller_review_log WHERE application_id=$1',[actions[0].id]);
 assert.equal(trace.rows[0].n,1);
 assert.deepEqual((await admin.query("SELECT published FROM commerce.stores WHERE slug='operator-web-0'")).rows,[{published:false}]);
 assert.equal((await request('/admin/logout',{},auth)).status,303);
 assert.equal((await request(first,undefined,auth)).status,303);
 instant=1111111109000;
 const timed=await request('/admin/login',{username,password,otp:'081804'});
 assert.equal(timed.status,303);
 instant+=1800001;
 assert.equal((await request(first,undefined,{Cookie:timed.headers.get('set-cookie').split(';')[0]})).status,303);
 if(process.env.COMMERCE_BROWSER_TEST==='1'){
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch();
  try{
   for(const width of [390,1280]){
    const ctx=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block'});
    const outward=[];
    await ctx.route('**/*',r=>{if(r.request().url().startsWith(addr+'/'))return r.continue();outward.push(r.request().url());return r.abort();});
    const p=await ctx.newPage();
    await p.goto(addr+'/admin');await p.getByLabel('ایمیل ادمین').fill(username);await p.getByLabel('رمز عبور').fill(password);
    instant=width===390?1111111111000:1234567890000;
    await p.getByLabel('کد یک‌بارمصرف').fill(width===390?'۰۵۰۴۷۱':'005924');
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    const attempt=p.waitForResponse(r=>r.url()===addr+'/admin/login',{timeout:10_000});
    await p.getByRole('button',{name:'ورود',exact:true}).click();
    const response=await attempt;
    assert.equal(response.status(),303,'browser sign-in: '+(await p.locator('main').innerText()).slice(0,200));
    await p.getByRole('heading',{name:'درخواست فروشندگان',exact:true}).waitFor({timeout:10_000});
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await p.keyboard.press('Tab');
    assert.equal(await p.evaluate(()=>document.activeElement.textContent),'رفتن به محتوای اصلی');
    await p.keyboard.press('Enter');
    assert.equal(await p.evaluate(()=>document.activeElement.id),'operator-main');
    await p.keyboard.press('Tab');
    assert.equal(await p.evaluate(()=>document.activeElement.textContent),'در انتظار بررسی');
    await p.getByRole('link',{name:'صفحهٔ بعد',exact:true}).click();
    assert.equal(new URL(p.url()).searchParams.get('page'),'2');
    await p.getByRole('link',{name:/بررسی درخواست/}).first().click();
    await p.getByRole('link',{name:'بازگشت به فهرست در انتظار بررسی',exact:true}).click();
    assert.equal(new URL(p.url()).searchParams.get('page'),'2');
    await p.getByRole('link',{name:'صفحهٔ قبل',exact:true}).click();
    await p.getByRole('link',{name:'بررسی درخواست درخواست نمونه '+(width===390?'1':'2'),exact:true}).click();
    await p.getByLabel('تصمیم',{exact:true}).selectOption('needs_changes');
    await p.getByLabel('دلیل تصمیم',{exact:true}).fill('   ');
    await p.getByLabel('تصمیم و دلیل را بررسی کردم.').check();
    await p.getByRole('button',{name:'ثبت تصمیم',exact:true}).click();
    await p.getByRole('alert').getByText(/دلیل تصمیم را/).waitFor();
    assert.equal(await p.getByLabel('دلیل تصمیم',{exact:true}).getAttribute('aria-invalid'),'true');
    assert.equal(await p.getByLabel('دلیل تصمیم',{exact:true}).getAttribute('aria-describedby'),'review-error');
    assert.equal(await p.getByLabel('تصمیم',{exact:true}).inputValue(),'needs_changes');
    assert.equal(await p.getByLabel('تصمیم و دلیل را بررسی کردم.').isChecked(),false);
    await p.getByLabel('دلیل تصمیم',{exact:true}).fill('نشانی نمونه را روشن کنید.');
    await p.getByLabel('تصمیم و دلیل را بررسی کردم.').check();
    await p.getByRole('button',{name:'ثبت تصمیم',exact:true}).click();
    await p.getByText('تصمیم ثبت شد.',{exact:true}).waitFor();
    await p.getByText('نشانی نمونه را روشن کنید.',{exact:true}).waitFor();
    assert.equal(await p.getByRole('button',{name:'ثبت تصمیم',exact:true}).count(),0);
    await p.getByRole('link',{name:'بازگشت به فهرست نیاز به اصلاح'}).click();
    await p.getByRole('link',{name:'نیاز به اصلاح',exact:true}).waitFor();
    await p.getByRole('button',{name:'خروج',exact:true}).click();
    await p.getByRole('heading',{name:'ورود ادمین',exact:true}).waitFor();
    assert.deepEqual(outward,[]);await ctx.close();
   }
  }finally{await browser.close();}
 }
});
