import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {sellerKeyPath} from '../src/seller-factor.mjs';
import {linkSync,mkdirSync,readdirSync,unlinkSync,chmodSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {operatorFactor,enrollOperator,enrollmentKey,openOperatorFactor} from '../src/operator-factor.mjs';
import {localOperatorServer} from '../src/operator-preview.mjs';
import {hashPassword} from '../src/security.mjs';

// Public SHA-1 fixture from RFC 6238 Appendix B, truncated to six digits.
const key=Buffer.from('12345678901234567890');
const a=1111111109000,b=1111111111000;
test('operator authenticator checks time, leading zero, localized digits and single use',()=>{
 assert.equal(enrollmentKey(key),'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
 const verify=operatorFactor(key);
 for(const bad of ['','87082','2870820','۲۸۷۰۸X',null,[],123456])assert.equal(verify(bad,59000),false);
 assert.equal(verify('287082',59000),true);
 assert.equal(verify('۲۸۷۰۸۲',60000),false);
 assert.equal(verify('050471',a),false);
 assert.equal(verify('٠٨١٨٠٤',b),true);
 assert.equal(verify('۰۵۰۴۷۱',b),true);
 assert.equal(verify('081804',a),false);
 assert.equal(operatorFactor(key)('287082',90000),false);
 assert.equal(operatorFactor(key)('287082',60000),true);
 assert.equal(operatorFactor(key)('287082',29000),false);
 assert.equal(verify('005924',1234567890000),true);
 assert.equal(verify('279037',2000000000000),true);
});

test('private enrollment is explicit, exclusive and preserves consumption after restart',t=>{
 const dir=mkdtempSync(join(tmpdir(),'operator-test-'));
 t.after(()=>rmSync(dir,{force:true,recursive:true}));
 const file=join(dir,'factor.json');
 assert.throws(()=>openOperatorFactor(file),{code:'ENOENT'});
 const provision=enrollOperator(file);
 assert.match(provision,/^[A-Z2-7]{32}$/);
 assert.equal(enrollmentKey(Buffer.from(JSON.parse(readFileSync(file)).key,'hex')),provision);
 assert.throws(()=>enrollOperator(file),{code:'EEXIST'});
 symlinkSync(file,file+'.link');
 assert.throws(()=>openOperatorFactor(file+'.link'));
 chmodSync(file,0o644);
 assert.throws(()=>openOperatorFactor(file));
 chmodSync(file,0o600);
 writeFileSync(file,JSON.stringify({key:key.toString('hex'),last:-1}));
 assert.equal(openOperatorFactor(file)('081804',a),true);
 assert.equal(openOperatorFactor(file)('081804',b),false);
 assert.equal(openOperatorFactor(file)('050471',b),true);
 writeFileSync(file,'{}');
 assert.throws(()=>openOperatorFactor(file));
});

test('operator login requires both factors, rotates the session and never logs credentials',async t=>{
 const username='operator@preview.test',password='test-only operator pass';
 const passwordHash=await hashPassword(password),events=[];
 let now=a;
 assert.throws(()=>localOperatorServer(null,{username,passwordHash}));
 const pool={query:async sql=>({rows:[sql.includes('active_reviewer')?{reviewer_id:'operator-id',revision:'v1'}:{login:'commerce_reviewer_operator',authorized:true}]})};
 const server=localOperatorServer([{pool,username,passwordHash,consumeCode:operatorFactor(key)}],{
  clock:()=>now,audit:event=>events.push(event)});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base='http://127.0.0.1:'+server.address().port+'/admin';
 const credentials={username,password,otp:'081804'};
 const post=data=>fetch(base+'/login',{method:'POST',body:new URLSearchParams(data),redirect:'manual',
  headers:{Origin:new URL(base).origin}});
 const status=cookie=>fetch(base,{headers:{Cookie:cookie},redirect:'manual'}).then(r=>r.status);
 for(const [fields,expected] of [[{...credentials,otp:''},401], [{...credentials,otp:'123456'},401],
   [{...credentials,password:'different test password'},401],[Object.entries(credentials).concat([['otp','081804']]),422]]){
  const response=await post(fields);
  assert.equal(response.status,expected);
  assert.equal(response.headers.has('set-cookie'),false);
  assert.doesNotMatch(await response.text(),/081804|test-only operator pass/);
 }
 const results=await Promise.all([post(credentials),post(credentials)]);
 assert.deepEqual(results.map(r=>r.status).sort(),[303,401]);
 const cookie=results.find(r=>r.status===303).headers.get('set-cookie').split(';')[0];
 assert.equal(await status(cookie),303);
 now=b;
 const next=await post({...credentials,otp:'050471'});
 assert.equal(next.status,303);
 assert.equal(await status(cookie),200);
 assert.equal(await status(next.headers.get('set-cookie').split(';')[0]),303);
 assert.equal((await post(credentials)).status,401);
 assert.equal((await post(credentials)).status,429);
 assert.deepEqual(events.map(e=>e.event),['operator_login_denied','operator_login_denied','operator_login_denied',
  'operator_login_accepted','operator_login_denied','operator_login_accepted','operator_login_denied','operator_login_limited']);
 assert.ok(events.every(e=>Object.keys(e).sort().join(',')==='at,event'));
 now+=1800000;
 assert.equal(await status(next.headers.get('set-cookie').split(';')[0]),200);
 assert.equal(events.at(-1).event,'operator_session_expired');
 assert.equal((await post(credentials)).status,401);
});

test('a failed replay-state write never accepts a code',()=>{
 const verify=operatorFactor(key,-1,()=>{throw new Error('fixture unavailable');});
 assert.throws(()=>verify('081804',a),/fixture unavailable/);
 assert.equal(verify('081804',a),false);
});

test('private factors: check directory on enrollment, read and replay checkpoint; refuse hard links',t=>{
 const base=mkdtempSync(join(tmpdir(),'factor-storage-'));
 t.after(()=>rmSync(base,{recursive:true,force:true}));
 const dir=join(base,'keys'),file=join(dir,'operator.json'),alias=join(base,'alias');
 mkdirSync(dir,{mode:0o700});
 symlinkSync(base,alias,'dir');
 const actor=randomUUID(),version=randomUUID();
 assert.equal(sellerKeyPath(dir,actor,version),join(dir,'seller-'+actor+'-'+version+'.json'));
 assert.throws(()=>sellerKeyPath(join(alias,'keys'),actor,version),/private factor directory/);
 const indirect=join(alias,'keys','operator.json');
 assert.throws(()=>enrollOperator(indirect),/private factor directory/);
 assert.deepEqual(readdirSync(dir),[]);
 enrollOperator(file);
 writeFileSync(file,JSON.stringify({key:key.toString('hex'),last:-1}));
 assert.throws(()=>openOperatorFactor(indirect),/private factor directory/);
 linkSync(file,file+'.copy');
 assert.throws(()=>openOperatorFactor(file),/private operator fixture/);
 unlinkSync(file+'.copy');
 const verify=openOperatorFactor(file);
 chmodSync(dir,0o755);
 try{
  assert.throws(()=>enrollOperator(join(dir,'other')),/private factor directory/);
  assert.throws(()=>openOperatorFactor(file),/private factor directory/);
  assert.throws(()=>verify('081804',a),/private factor directory/);
  assert.deepEqual(readdirSync(dir),['operator.json']);
  assert.equal(JSON.parse(readFileSync(file)).last,-1);
 }finally{chmodSync(dir,0o700);}
 assert.equal(openOperatorFactor(file)('081804',a),true);
 assert.equal(openOperatorFactor(file)('081804',a),false);
});
