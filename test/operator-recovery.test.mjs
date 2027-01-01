import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID,randomBytes,createHmac} from 'node:crypto';
import {symlinkSync,mkdtempSync,rmSync,writeFileSync,readFileSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {provisionReviewer} from '../tools/fixtures/reviewer.mjs';
import {requestRecovery,rotateFactor,approveRecovery,pendingRecoveries} from '../src/operator-recovery.mjs';
import {requireOnboardingOperator} from '../src/onboarding.mjs';
import {localOperatorServer} from '../src/operator-preview.mjs';
import {hashPassword} from '../src/security.mjs';
import {liveOperatorFactor,versionedFactorPath,enrollOperator,openOperatorFactor} from '../src/operator-factor.mjs';

const dbTest={skip:process.env.COMMERCE_PG_TEST!=='1'};
async function setup(t,aliases){
 const owner=new pg.Pool(),people=[];
 t.after(()=>Promise.all([owner,...people.map(x=>x.pool)].map(p=>p.end())));
 for(const alias of aliases)people.push(await provisionReviewer(owner,alias));
 const permission=(person,grant)=>owner.query('UPDATE commerce.onboarding_reviewers SET can_witness=$2 WHERE id=$1',[person.reviewerId,grant]);
 const status=async person=>(await owner.query('SELECT * FROM commerce.onboarding_reviewers WHERE id=$1',[person.reviewerId])).rows[0];
 const events=async id=>(await owner.query('SELECT stage,actor_login FROM commerce.reviewer_recovery_events WHERE ticket=$1 ORDER BY recorded_at',[id])).rows;
 const bind=async person=>({...await requireOnboardingOperator(person.pool),live:()=>true});
 return {people,owner,permission,status,events,bind};
}

test('recovery: no self approval, unauthorized disclosure, stale delegation, replay or partial reactivation',dbTest,async t=>{
 const {people:[a,b,c],owner,permission,status,events,bind}=await setup(t,['lost','witness','other']);
 const request=()=>requestRecovery(owner,a.login,b.login);
 await assert.rejects(request());
 await permission(a,true);await permission(b,true);await permission(c,true);
 await assert.rejects(requestRecovery(owner,a.login,a.login));
 assert.equal((await status(a)).enabled,true);
 const before=await bind(a),approver=await bind(b),stranger=await bind(c);
 const first=await request();
 assert.equal((await status(a)).enabled,false);
 await assert.rejects(requireOnboardingOperator(a.pool,before),{status:401});
 await assert.rejects(owner.query('UPDATE commerce.onboarding_reviewers SET enabled=true WHERE id=$1',[a.reviewerId]),{code:'23514'});
 await assert.rejects(b.pool.query('SELECT * FROM commerce.reviewer_recovery_events'),{code:'42501'});
 await assert.rejects(b.pool.query('UPDATE commerce.reviewer_recoveries SET finished_at=now()'),{code:'42501'});
 assert.deepEqual(await pendingRecoveries(c.pool,stranger),[]);
 assert.equal((await pendingRecoveries(b.pool,approver))[0].ticket,first.id);
 await assert.rejects(approveRecovery(c.pool,stranger,first.id,()=>true),{status:409});
 await assert.rejects(approveRecovery(b.pool,approver,first.id,()=>false),{status:422});
 await assert.rejects(rotateFactor(owner,a.login,first.id,()=>assert.fail('not approved')));
 assert.equal((await c.pool.query('SELECT commerce.approve_recovery($1,$2) AS ok',[first.id,approver.revision])).rows[0].ok,false);
 const second=await request();
 await assert.rejects(approveRecovery(b.pool,approver,first.id,()=>true),{status:409});
 assert.deepEqual((await events(first.id)).map(x=>x.stage),['requested','superseded']);
 const attempts=await Promise.allSettled([1,2].map(()=>approveRecovery(b.pool,approver,second.id,()=>true)));
 assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);
 const log=await events(second.id);
 assert.equal(log.length,2);assert.deepEqual(log[1],{stage:'approved',actor_login:b.login});
 await assert.rejects(rotateFactor(owner,c.login,second.id,()=>true));
 await assert.rejects(rotateFactor(owner,a.login,second.id,()=>false));
 assert.equal((await status(a)).enabled,false);
 await assert.rejects(rotateFactor(owner,a.login,second.id,async()=>{
  await permission(b,false);await permission(b,true);return true;
 }));
 assert.equal((await status(a)).factor_version,null);
 await assert.rejects(pendingRecoveries(b.pool,approver),{status:401});
 const third=await request(),renewed=await bind(b);
 let checks=0;
 await assert.rejects(approveRecovery(b.pool,{...renewed,live:()=>++checks===1},third.id,()=>true),{status:401});
 assert.deepEqual((await events(third.id)).map(e=>e.stage),['requested']);
 await owner.query("UPDATE commerce.reviewer_recoveries SET opened_at=now()-interval '16 min',expires_at=now()-interval '1 min' WHERE id=$1",[third.id]);
 await assert.rejects(approveRecovery(b.pool,renewed,third.id,()=>true),{status:409});
 const fourth=await request();
 await approveRecovery(b.pool,renewed,fourth.id,()=>true);
 await assert.rejects(rotateFactor(owner,a.login,fourth.id,async()=>{
  await owner.query('UPDATE commerce.onboarding_reviewers SET enabled=false WHERE id=$1',[a.reviewerId]);return true;
 }));
 assert.equal((await status(a)).recovery_hold,true);
 assert.equal((await events(fourth.id)).length,2);
});

// Test-only dynamic codes for isolated, random TOTP fixtures. Never print the material.
function code(file,now){
 const data=JSON.parse(readFileSync(file,'utf8'));
 const ctr=Buffer.alloc(8);ctr.writeBigUInt64BE(BigInt(Math.floor(now/30000)));
 const mac=createHmac('sha1',Buffer.from(data.key,'hex')).update(ctr).digest();
 return String((mac.readUInt32BE(mac.at(-1)&15)&0x7fffffff)%1_000_000).padStart(6,'0');
}
test('private operator panel: a witness confirms with a fresh code; old sessions and factors stay revoked after a live rotation',dbTest,async t=>{
 const {people:[a,b],owner,permission,status,events}=await setup(t,['target','delegate']);
 await permission(b,true);
 const dir=mkdtempSync(join(tmpdir(),'private-recovery-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 let now=1710000000000;
 const accounts=await Promise.all([a,b].map(async person=>{
  const username=person.login.slice('commerce_reviewer_'.length)+'@preview.test',password=randomUUID();
  const file=join(dir,randomUUID());
  enrollOperator(file);
  return {pool:person.pool,username,password,passwordHash:await hashPassword(password),consumeCode:liveOperatorFactor(file),file};
 }));
 const server=localOperatorServer(accounts,{clock:()=>now});
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(done=>server.close(done)));
 const origin='http://127.0.0.1:'+server.address().port;
 const send=(path,cookie,body,source=origin)=>fetch(origin+'/admin'+path,{redirect:'manual',headers:{Origin:source,...(cookie?{Cookie:cookie}:{})},
  method:body?'POST':'GET',body:body?new URLSearchParams(body):undefined});
 const login=(i,otp)=>send('/login',null,{username:accounts[i].username,password:accounts[i].password,otp});
 const cookie=async i=>{
  const res=await login(i,code(accounts[i].file,now));assert.equal(res.status,303);
  return res.headers.get('set-cookie').split(';')[0];
 };
 const old=await cookie(0),witness=await cookie(1);
 assert.doesNotMatch(await (await send('/reviews',old)).text(),/href="\/admin\/recovery"/);
 assert.equal((await send('/recovery',old)).status,404);
 const first=await requestRecovery(owner,a.login,b.login);
 const url='/recovery/'+first.id;
 assert.equal((await send('/reviews',old)).status,401);
 assert.equal((await send('/reviews',old)).status,303);
 assert.equal((await send(url,null,{otp:'123456',confirm:'yes'})).status,401);
 assert.equal((await send(url,witness,{otp:'123456',confirm:'yes'},'https://example.invalid')).status,403);
 assert.equal((await send(url,witness,{otp:code(accounts[1].file,now),confirm:'yes'})).status,422,'login code cannot approve');
 const submitted=await send(url,witness,{otp:'012345'});
 assert.equal(submitted.status,422);assert.doesNotMatch(await submitted.text(),/012345| checked/);
 assert.equal((await send(url,witness,{otp:'654321',confirm:'yes',witness:a.reviewerId})).status,422);
 const ticket=await requestRecovery(owner,a.login,b.login);
 now+=30000;
 if(process.env.COMMERCE_BROWSER_TEST==='1'){
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch();
  try{
   for(const width of [1280,320]){
    const ctx=await browser.newContext({viewport:{width,height:810},serviceWorkers:'block'});
    const page=await ctx.newPage();page.setDefaultTimeout(6000);
    await ctx.addCookies([{url:origin+'/admin/',name:witness.split('=')[0],value:witness.split('=')[1]}]);
    await page.goto(origin+'/admin/reviews');
    await page.getByRole('link',{name:'تأیید بازیابی رمزساز',exact:true}).click();
    await page.getByText(ticket.id,{exact:true}).waitFor();
    await page.getByText(accounts[1].username,{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.dir),"rtl");
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    if(width===1280){
     const bad=code(accounts[1].file,now-30000);
     await page.getByRole('textbox').fill(bad);
     await page.getByRole('checkbox').check();
     await page.getByRole('button',{name:'تأیید بازیابی رمزساز'}).click();
     await page.getByRole('alert').waitFor();
     assert.equal(await page.getByRole('checkbox').isChecked(),false);
     assert.equal(await page.getByRole('textbox').inputValue(),'');
    }
    if(width===320){
     await page.getByRole('textbox').fill(code(accounts[1].file,now).replace(/\d/g,d=>'۰۱۲۳۴۵۶۷۸۹'[Number(d)]));
     await page.getByRole('checkbox').check();
     await page.getByRole('button',{name:'تأیید بازیابی رمزساز'}).click();
     await page.getByRole('status').waitFor();
     assert.equal(await page.getByRole('checkbox').count(),0);
    }
    await ctx.close();
   }
  }finally{await browser.close();}
 }else assert.equal((await send('/recovery/'+ticket.id,witness,{otp:code(accounts[1].file,now),confirm:'yes'})).status,303);
 const base=accounts[0].file;
 const complete=prepare=>rotateFactor(owner,a.login,ticket.id,prepare);
 const alias=join(dir,'alias');
 symlinkSync(dir,alias,'dir');
 const before=await status(a);
 await assert.rejects(complete(async version=>{
  enrollOperator(versionedFactorPath(join(alias,'replacement'),version));
  return true;
 }),/private factor directory/);
 const held=await status(a);
 assert.equal(held.recovery_hold,true);
 assert.equal(held.enabled,false);
 assert.equal(held.factor_version,before.factor_version);
 assert.deepEqual((await events(ticket.id)).map(e=>e.stage),['requested','approved']);
 const both=await Promise.allSettled([0,1].map(()=>complete(async version=>{
  const file=versionedFactorPath(base,version);
  enrollOperator(file);
  return openOperatorFactor(file)(code(file,now),now);
 })));
 assert.equal(both.filter(r=>r.status==='fulfilled').length,1);
 const after=await status(a);
 assert.equal(after.enabled,true);assert.equal(after.recovery_hold,false);
 assert.equal(after.id,a.reviewerId);assert.ok(after.factor_version);
 await assert.rejects(complete(()=>assert.fail('ticket cannot be reused')));
 assert.deepEqual((await events(ticket.id)).map(e=>e.stage),['requested','approved','completed']);
 assert.equal((await send('/reviews',old)).status,303);
 assert.equal((await send('/reviews',witness)).status,200);
 const chosen=versionedFactorPath(base,after.factor_version);
 now+=60000;
 while(code(base,now)===code(chosen,now))now+=30000;
 assert.equal((await login(0,code(base,now))).status,401);
 assert.equal((await login(0,code(chosen,now))).status,303);
 unlinkSync(chosen);
 assert.throws(()=>accounts[0].consumeCode(code(base,now),now,{factorVersion:after.factor_version}));
});
