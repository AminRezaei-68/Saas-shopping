import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {operatorFactor} from '../src/operator-factor.mjs';
import {hashPassword} from '../src/security.mjs';
import {provisionReviewer} from '../tools/fixtures/reviewer.mjs';
import {apply} from '../src/onboarding.mjs';
import {localOperatorServer} from '../src/operator-preview.mjs';

test('local operator web login isolates sellers, pages the queue and records one decision', {skip:process.env.COMMERCE_PG_TEST!=='1'},async(t)=>{
 const admin=new pg.Pool(),seller=new pg.Pool({user:'commerce_runtime'}),{pool:operator,reviewerId}=await provisionReviewer(admin,'admin');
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
 const server=localOperatorServer([{pool:operator,username,passwordHash,consumeCode:operatorFactor(key)}],{clock:()=>instant});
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
 assert.deepEqual((await admin.query('SELECT reviewer_id,operator_user FROM commerce.seller_review_log WHERE application_id=$1',[actions[0].id])).rows,
  [{reviewer_id:reviewerId,operator_user:'commerce_reviewer_admin'}]);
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
    await p.locator('main .identity bdi').waitFor();
    assert.equal(await p.locator('main .identity bdi').innerText(),username);
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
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

test('two named reviewers: independent sessions, attributable decisions, no stale or unauthorized writes',
 {skip:process.env.COMMERCE_PG_TEST!=='1'},async t=>{
 const owner=new pg.Pool(),seller=new pg.Pool({user:'commerce_runtime'}),shared=new pg.Pool({user:'commerce_onboarding_operator'});
 const a=await provisionReviewer(owner,'first'),b=await provisionReviewer(owner,'second');
 t.after(async()=>Promise.all([owner,seller,shared,a.pool,b.pool].map(p=>p.end())));
 const version=(await owner.query('SELECT version FROM commerce.agreement_versions WHERE active')).rows[0]?.version??'named-op-fixture';
 await owner.query("INSERT INTO commerce.agreement_versions(version,title,content,active) VALUES($1,'نمونه','آزمون',true) ON CONFLICT DO NOTHING",[version]);
 const passwordHash=await hashPassword('named test password 12345');
 const ids=[];
 for(const alias of ['one','two','three','four']){
  const actor=randomUUID();
  await owner.query('INSERT INTO commerce.identities(id,email,password_hash) VALUES($1,$2,$3)',[actor,'seller-'+alias+'@fixture.test',passwordHash]);
  ids.push((await apply(seller,actor,{storeSlug:'named-'+alias,businessName:'درخواست '+alias,agreementVersion:version,accepted:true})).id);
 }
 const accounts=await Promise.all([a,b].map(async({pool},i)=>{
  const password=randomUUID(),username=(i?'second':'first')+'@preview.test';
  return {username,password,pool,passwordHash:await hashPassword(password),consumeCode:code=>code===(i?'123456':'654321')};
 }));
 const server=localOperatorServer(accounts);
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const origin='http://127.0.0.1:'+server.address().port,root=origin+'/admin';
 const send=(path,cookie,fields)=>fetch(root+path,{redirect:'manual',method:fields?'POST':'GET',
  headers:{Origin:origin,...(cookie?{Cookie:cookie}:{})},body:fields?new URLSearchParams(fields):undefined});
 const login=(i,otp)=>send('/login',null,{username:accounts[i].username,password:accounts[i].password,otp});
 const cookie=async(i,otp)=>{
  const r=await login(i,otp);assert.equal(r.status,303);
  return r.headers.get('set-cookie').split(';')[0];
 };
 const change=(who,clause)=>owner.query('UPDATE commerce.onboarding_reviewers SET '+clause+' WHERE id=$1',[who.reviewerId]);
 const decide=(who,i,extra={})=>send('/reviews/'+ids[i],who,{decision:'rejected',reason:'دادهٔ آزمایشی',confirm:'yes',...extra});
 const log=async i=>(await owner.query('SELECT operator_user,reviewer_id FROM commerce.seller_review_log WHERE application_id=$1',[ids[i]])).rows;
 assert.equal((await login(0,'123456')).status,401);
 const alice=await cookie(0,'654321'),bob=await cookie(1,'123456');
 const page=await send('/reviews',alice);
 assert.equal(page.status,200);assert.match(await page.text(),/first@preview\.test/);
 assert.match(await (await send('/reviews/'+ids[1],bob)).text(),/second@preview\.test/);
 assert.equal((await decide(alice,0,{reviewer_id:b.reviewerId})).status,422);
 assert.deepEqual(await log(0),[]);
 assert.equal((await decide(alice,0)).status,303);
 assert.equal((await decide(bob,1)).status,303);
 assert.deepEqual(await log(0),[{operator_user:a.login,reviewer_id:a.reviewerId}]);
 assert.deepEqual(await log(1),[{operator_user:b.login,reviewer_id:b.reviewerId}]);
 assert.equal((await decide(bob,0)).status,409);
 assert.equal((await log(0)).length,1);
 const direct="SELECT result FROM commerce.decide_seller_application($1,'approved','fixture')";
 assert.equal((await shared.query(direct,[ids[2]])).rows[0].result,'missing');
 assert.equal((await shared.query('SELECT id FROM commerce.seller_applications')).rowCount,0);
 await assert.rejects(a.pool.query('UPDATE commerce.onboarding_reviewers SET enabled=true'),{code:'42501'});
 await assert.rejects(a.pool.query('SET ROLE '+b.login),{code:'42501'});
 await assert.rejects(seller.query('SELECT * FROM commerce.active_reviewer()'),{code:'42501'});
 await change(a,'can_review=false');
 assert.equal((await decide(alice,2)).status,401);
 assert.equal((await a.pool.query(direct,[ids[2]])).rows[0].result,'missing');
 assert.equal((await a.pool.query('SELECT id FROM commerce.seller_applications')).rowCount,0);
 assert.equal((await login(0,'654321')).status,401);
 assert.equal((await send('/reviews',bob)).status,200);
 await owner.query('ALTER ROLE '+a.login+' NOLOGIN');
 await change(a,'can_review=true');
 assert.equal((await a.pool.query(direct,[ids[2]])).rows[0].result,'missing');
 await owner.query('ALTER ROLE '+a.login+' LOGIN');
 await change(a,'enabled=false');
 assert.equal((await login(0,'654321')).status,401);
 await change(b,'enabled=false');await change(b,'enabled=true');
 assert.equal((await decide(bob,2)).status,401,'re-enabling must not resurrect a previous session');
 const fresh=await cookie(1,'123456');
 await change(b,"valid_until=now()-interval '1 second'");
 assert.equal((await send('/reviews',fresh)).status,401);
 assert.equal((await b.pool.query(direct,[ids[2]])).rows[0].result,'missing');
 assert.deepEqual(await log(2),[]);
 await change(b,"valid_until=now()+interval '1 hour'");
 const pending=await cookie(1,'123456');
 // Simulated loss of a session between the write and the transaction's last
 // check rolls back the log, seller status, membership, tenant and store together.
 const {review,requireOnboardingOperator}=await import('../src/onboarding.mjs');
 const who=await requireOnboardingOperator(b.pool);
 let checks=0;
 await assert.rejects(review(b.pool,ids[2],'approved','لغو آزمایشی',{...who,live:()=>++checks===1}),{status:401});
 assert.equal(checks,2);
 assert.deepEqual(await log(2),[]);
 assert.equal((await owner.query("SELECT count(*)::int AS n FROM commerce.stores WHERE slug='named-three'")).rows[0].n,0);
 // A revocation that wins the race while this request is queued must win at commit.
 const lock=await owner.connect();
 try{
  await lock.query('BEGIN');
  await lock.query('SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,0))',[ids[3]]);
  const response=decide(pending,3);
  let waiting=false;
  for(let i=0;i<100&&!waiting;i++){
   const q=await owner.query("SELECT 1 FROM pg_stat_activity WHERE usename=$1 AND wait_event='advisory'",[b.login]);
   waiting=q.rowCount>0;if(!waiting)await new Promise(resolve=>setTimeout(resolve,20));
  }
  assert.equal(waiting,true);
  await change(b,'enabled=false');
  await lock.query('COMMIT');
  assert.equal((await response).status,401);
 }finally{await lock.query('ROLLBACK');lock.release();}
 assert.deepEqual(await log(3),[]);
 assert.deepEqual((await owner.query('SELECT state,tenant_id FROM commerce.seller_applications WHERE id=ANY($1)',[ids.slice(2)])).rows,
  Array(2).fill({state:'submitted',tenant_id:null}));
});
