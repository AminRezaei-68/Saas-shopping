import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { application } from '../src/server.mjs';
import { installOrderedPriceSnapshot,snapshotQueries } from './catalog-ordered-price-snapshot.mjs';

const shop='benchmark-shop';
const source='SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)';
const nonce='شناسه ویژه اجرای محدود';
const controlArgs=[
 [shop,nonce,'high','1000000','3000000',1,null],
 [shop,'','low','1000000','3000000',150,null]
];
function disposableOnly(){
 assert.equal(process.env.COMMERCE_PG_TEST,'1','Disposable database only');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 assert.equal(process.env.PGDATABASE,'commerce');
}

const price=x=>typeof x==='string'&&/^[1-9][0-9]{0,18}$/.test(x);
function allowed(args){
 if(!Array.isArray(args)||args.length!==7)return false;
 const [key,needle,sort,min,max,page,category]=args;
 return key===shop&&typeof needle==='string'&&needle.length<=160&&['high','low'].includes(sort)&&
  price(min)&&price(max)&&BigInt(min)<BigInt(max)&&Number.isInteger(page)&&page>=1&&page<=250&&category===null;
}
function shaped(result){
 if(!Array.isArray(result?.rows)||result.rows.length>25)return false;
 const seen=new Set();
 return result.rows.every(r=>{
  if(!r||typeof r.slug!=='string'||seen.has(r.slug)||typeof r.title!=='string'||
     typeof r.description!=='string'||!price(r.cash_irr))return false;
  seen.add(r.slug);return true;
 });
}
function scoped(req){
 if(req.method!=='GET'||req.headers.cookie||req.headers.authorization)return false;
 try{return new URL(req.url,'http://127.0.0.1').pathname==='/shop/'+shop;}catch{return false;}
}

// No production import, real data or active-preview connection. An opt-in
// instance parks permanently on failed preflight or a candidate execution error.
function makeRehearsal(runtime,{enabled=false}={}){
 disposableOnly();
 const context=new AsyncLocalStorage();
 const counts={candidate:0,failed:0,reference:0};
 let state=enabled===true?'pending':'disabled',inFlight=0;
 const readReference=(sql,args)=>{if(sql===source)counts.reference++;return runtime.query(sql,args);};
 async function readOnly(task){
  const c=await runtime.connect();
  let closed=false;
  try{
   await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
   return await task(c);
  }finally{
   try{await c.query('ROLLBACK');closed=true;}finally{c.release(!closed);}
  }
 }
 async function checked(c,args){
  await c.query("SET LOCAL statement_timeout='800ms'");
  const result=await c.query(snapshotQueries[args[2]],args);
  if(!shaped(result))throw new Error('Rejected benchmark response shape');
  return result;
 }
 return {
  pool:{connect:(...args)=>runtime.connect(...args),query:async(sql,args)=>{
   if(state!=='enabled'||!context.getStore()||sql!==source||!allowed(args)||inFlight>=1){
    return readReference(sql,args);
   }
   inFlight++;
   try{
    const result=await readOnly(c=>checked(c,args));
    if(state==='enabled'){counts.candidate++;return result;}
   }catch{counts.failed++;if(state==='enabled')state='parked';}
   finally{inFlight--;}
   return readReference(sql,args);
  }},
  async activate(){
   if(state!=='pending')return false;
   state='checking';
   try{
    const matched=await readOnly(async c=>{
     for(const args of controlArgs){
      await c.query("SET LOCAL statement_timeout='4s'");
      const expected=await c.query(source,args);
      if(!expected.rows.length||!isDeepStrictEqual(expected.rows,(await checked(c,args)).rows))return false;
     }
     return true;
    });
    if(state==='checking')state=matched?'enabled':'parked';
   }catch{if(state==='checking')state='parked';}
   return state==='enabled';
  },
  disable(){state='disabled';},
  status(){return {state,...counts};},
  attach(server){
   const [run]=server.listeners('request');
   assert.equal(server.listenerCount('request'),1);
   server.removeListener('request',run);
   server.on('request',(req,res)=>context.run(scoped(req),()=>run.call(server,req,res)));
  }
 };
}
async function start(runtime,enabled){
 const runner=makeRehearsal(runtime,{enabled});
 const server=application(runner.pool,{warn:()=>{}});
 runner.attach(server);
 server.listen(0,'127.0.0.1');await once(server,'listening');
 return {origin:'http://127.0.0.1:'+server.address().port,runner,stop:()=>new Promise(resolve=>server.close(resolve))};
}
export async function checkPriceRehearsalHttp({admin,runtime,tenant,store}){
 disposableOnly();
 const high='/shop/'+shop+'?'+new URLSearchParams({q:nonce,min:'100000',max:'300000',sort:'high'});
 const low='/shop/'+shop+'?min=100000&max=300000&sort=low&p=150';
 await admin.query("UPDATE commerce.offers SET search_title=$2 WHERE tenant_id=$1 AND slug='own-4'",[tenant,'کتری '+nonce]);
 const instances=[];
 const newServer=async(...args)=>{const s=await start(runtime,...args);instances.push(s);return s;};
 const off=await newServer();
 const get=async(server,path,headers)=>{
  const response=await fetch(server.origin+path,{headers,signal:AbortSignal.timeout(7000)});
  return {status:response.status,cache:response.headers.get('cache-control'),body:await response.text()};
 };
 const same=async(s,path,status=200,headers)=>{
  const current=await get(off,path,headers);
  assert.equal(current.status,status);
  assert.deepEqual(await get(s,path,headers),current);
  return current.body;
 };
 try{
  assert.equal(await off.runner.activate(),false);
  assert.match((await get(off,high)).body,/own-4/);
  const missing=await newServer(true);
  assert.equal(await missing.runner.activate(),false);
  assert.equal(missing.runner.status().state,'parked');
  await same(missing,high);
  await installOrderedPriceSnapshot(admin);
  await admin.query(await readFile(new URL('./catalog-ordered-price-sync.sql',import.meta.url),'utf8'));
  const on=await newServer(true);
  await same(on,high);
  assert.equal(on.runner.status().candidate,0);
  assert.equal(await on.runner.activate(),true);
  await same(on,high);await same(on,low);
  assert.equal(on.runner.status().candidate,2);
  for(const path of ['/shop/benchmark-other?min=100000&max=300000&sort=low',
   '/shop/benchmark-shop?min=100000&max=300000&sort=low&cat=home',
   '/shop/benchmark-shop?min=200000&max=200000&sort=low','/shop/benchmark-shop?min=100000&sort=low',
   '/shop/benchmark-shop?min=100000&max=300000&sort=recent','/shop/benchmark-shop/products/own-4']){
   await same(on,path);
  }
  await same(on,'/shop/benchmark-shop?min=300000&max=100000&sort=low',422);
  await same(on,high,200,{Cookie:'commerce_sid=synthetic'});
  assert.equal(on.runner.status().candidate,2);
  await admin.query("UPDATE commerce.skus SET cash_irr=1750000 WHERE tenant_id=$1 AND code='own-4'",[tenant]);
  assert.match(await same(on,high),/۱۷۵٬۰۰۰ تومان/);
  await admin.query('UPDATE commerce.stores SET published=false WHERE id=$1',[store]);
  await same(on,high,404);
  await admin.query('UPDATE commerce.stores SET published=true WHERE id=$1',[store]);
  assert.equal(on.runner.status().candidate,3);
  assert.equal(off.runner.status().candidate,0);
  await assert.rejects(runtime.query('SELECT * FROM commerce.benchmark_ordered_prices'),{code:'42501'});
  on.runner.disable();
  await same(on,high);
  assert.equal(on.runner.status().candidate,3);
  assert.equal(await on.runner.activate(),false);

  // Deliberate disposable-only divergence: startup must reject the candidate.
  await admin.query("UPDATE commerce.benchmark_ordered_prices p SET cash_irr=1800000 FROM commerce.offers o WHERE p.offer_id=o.id AND o.tenant_id=$1 AND o.slug='own-4'",[tenant]);
  const mismatched=await newServer(true);
  assert.equal(await mismatched.runner.activate(),false);
  assert.equal(mismatched.runner.status().state,'parked');await same(mismatched,high);
  await admin.query("UPDATE commerce.skus SET cash_irr=cash_irr WHERE tenant_id=$1 AND code='own-4'",[tenant]);
  const fail=await newServer(true);
  assert.equal(await fail.runner.activate(),true);
  await admin.query('DROP FUNCTION commerce.benchmark_snapshot_price_high(text,text,text,bigint,bigint,integer,text)');
  await same(fail,high);await same(fail,low);
  assert.deepEqual(fail.runner.status(),{state:'parked',candidate:0,failed:1,reference:2});
  console.log(JSON.stringify({fixtureOnly:true,defaultOff:true,preflightRejectsMissingAndMismatch:true,
   matchingActiveReads:3,scopeAndVisibilityPreserved:true,killSwitch:true,failedQueryParkedCandidate:true,
   unchangedReferenceResponse:true}));
 }finally{await Promise.all(instances.map(s=>s.stop()));}
}
