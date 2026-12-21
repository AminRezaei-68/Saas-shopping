import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { application } from '../src/server.mjs';
import { installOrderedPriceSnapshot,snapshotQueries } from './catalog-ordered-price-snapshot.mjs';

const source='SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)';
const categories='SELECT * FROM commerce.public_shop_categories($1)';
const projectionCategories='SELECT * FROM commerce.benchmark_snapshot_categories($1)';
const sampleShop='benchmark-shop';
function disposableOnly(){
 assert.equal(process.env.COMMERCE_PG_TEST,'1','Disposable database only');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 assert.equal(process.env.PGDATABASE,'commerce');
}

function makeShadow(runtime,{enabled=false}={}){
 disposableOnly();
 const context=new AsyncLocalStorage();
 const counts={matches:0,mismatches:0,unavailable:0};
 let active=0,attempted=0;
 function scoped(req){
  if(!enabled||req.method!=='GET'||req.headers.cookie||req.headers.authorization)return false;
  try{return new URL(req.url,'http://127.0.0.1').pathname==='/shop/'+sampleShop;}catch{return false;}
 }
 const numeric=x=>typeof x==='string'&&/^[1-9][0-9]{0,18}$/.test(x);
 function eligible(sql,args){
  if(!context.getStore()||sql!==source||!Array.isArray(args)||args.length!==7)return false;
  const [key,needle,sort,min,max,page,category]=args;
  return key===sampleShop&&typeof needle==='string'&&needle.length<=160&&['high','low'].includes(sort)&&
   numeric(min)&&numeric(max)&&BigInt(min)<BigInt(max)&&Number.isInteger(page)&&page>=1&&page<=250&&category===null;
 }
 const tuples=(rows)=>rows.map(({slug,cash_irr})=>[slug,cash_irr]);
 const catTuples=rows=>rows.map(({slug,label,parent_slug})=>[slug,label,parent_slug]);
 const pool={query:async(sql,args)=>{
  if(!eligible(sql,args)||active>=1||attempted>=16)return runtime.query(sql,args);
  active++;attempted++;
  let client,primary,closed=false;
  try{
   client=await runtime.connect();
   await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
   primary=await client.query(sql,args);
   try{
    await client.query("SET LOCAL statement_timeout='800ms'");
    const candidate=await client.query(snapshotQueries[args[2]],args);
    const currentCats=await client.query(categories,[args[0]]);
    const shadowCats=await client.query(projectionCategories,[args[0]]);
    await client.query('ROLLBACK');closed=true;
    const matches=isDeepStrictEqual(tuples(primary.rows),tuples(candidate.rows))
     &&isDeepStrictEqual(catTuples(currentCats.rows),catTuples(shadowCats.rows));
    counts[matches?'matches':'mismatches']++;
   }catch{
    counts.unavailable++;
   }
  }finally{
   active--;
   if(client){
    if(!closed)try{await client.query('ROLLBACK');closed=true;}catch{}
    client.release(!closed);
   }
  }
  return primary;
 }};
 return {pool, counts, attach(server){
  const [run]=server.listeners('request');
  assert.equal(server.listenerCount('request'),1);
  server.removeListener('request',run);
  server.on('request',(req,res)=>context.run(scoped(req),()=>run.call(server,req,res)));
 }};
}

async function start(runtime,enabled){
 const shadow=makeShadow(runtime,{enabled});
 const server=application(shadow.pool,{warn:()=>{}});
 shadow.attach(server);
 server.listen(0,'127.0.0.1');await once(server,'listening');
 return {origin:'http://127.0.0.1:'+server.address().port,counts:shadow.counts,stop:()=>new Promise(resolve=>server.close(resolve))};
}

export async function checkPriceShadowHttp({admin,runtime,tenant,store}){
 disposableOnly();
 const high='/shop/benchmark-shop?q=شناسه+ویژه+محک&min=100000&max=300000&sort=high';
 const low='/shop/benchmark-shop?min=100000&max=300000&sort=low&p=150';
 await admin.query("UPDATE commerce.offers SET search_title='کتری شناسه ویژه محک' WHERE tenant_id=$1 AND slug='own-4'",[tenant]);
 const off=await start(runtime);
 let on;
 const get=async(server,path,headers)=>{const r=await fetch(server.origin+path,{headers,signal:AbortSignal.timeout(7000)});
  return {status:r.status,cache:r.headers.get('cache-control'),body:await r.text()};
 };
 const equal=async(path,status=200,headers)=>{
  const left=await get(off,path,headers),right=await get(on,path,headers);
  assert.equal(left.status,status);assert.deepEqual(right,left);return left.body;
 };
 try{
  // Tests that startup and the default handler do not depend on projection objects.
  const baseline=await get(off,high);
  assert.equal(baseline.status,200);assert.match(baseline.body,/own-4/);
  assert.deepEqual(off.counts,{matches:0,mismatches:0,unavailable:0});
  await installOrderedPriceSnapshot(admin);
  await admin.query(await readFile(new URL('./catalog-ordered-price-sync.sql',import.meta.url),'utf8'));
  on=await start(runtime,true);
  await equal(high);
  await equal(low);
  assert.deepEqual(on.counts,{matches:2,mismatches:0,unavailable:0});
  for(const path of ['/shop/benchmark-other?min=100000&max=300000&sort=low',
   '/shop/benchmark-shop?min=100000&max=300000&sort=low&cat=home',
   '/shop/benchmark-shop?min=200000&max=200000&sort=low',
   '/shop/benchmark-shop?min=100000&sort=low',
   '/shop/benchmark-shop?min=100000&max=300000&sort=recent',
   '/shop/benchmark-shop/products/own-4']){
   await equal(path);
  }
  await equal('/shop/benchmark-shop?min=300000&max=100000&sort=low',422);
  await equal(high,200,{Cookie:'commerce_sid=synthetic'});
  assert.deepEqual(on.counts,{matches:2,mismatches:0,unavailable:0});
  await admin.query("UPDATE commerce.skus SET cash_irr=1750000 WHERE tenant_id=$1 AND code='own-4'",[tenant]);
  assert.match(await equal(high),/۱۷۵٬۰۰۰ تومان/);
  await admin.query('UPDATE commerce.stores SET published=false WHERE id=$1',[store]);
  await equal(high,404);
  assert.deepEqual(on.counts,{matches:3,mismatches:0,unavailable:0});
  await admin.query('UPDATE commerce.stores SET published=true WHERE id=$1',[store]);
  await assert.rejects(runtime.query('SELECT * FROM commerce.benchmark_ordered_prices'),{code:'42501'});
  // Inject isolated fixture errors to verify the customer always sees the unchanged reference.
  await admin.query("UPDATE commerce.benchmark_ordered_prices p SET cash_irr=1800000 FROM commerce.offers o WHERE p.offer_id=o.id AND o.tenant_id=$1 AND o.slug='own-4'",[tenant]);
  assert.match(await equal(high),/۱۷۵٬۰۰۰ تومان/);
  assert.deepEqual(on.counts,{matches:3,mismatches:1,unavailable:0});
  await admin.query('DROP FUNCTION commerce.benchmark_snapshot_price_high(text,text,text,bigint,bigint,integer,text)');
  assert.match(await equal(high),/۱۷۵٬۰۰۰ تومان/);
  assert.deepEqual(on.counts,{matches:3,mismatches:1,unavailable:1});
  assert.deepEqual(off.counts,{matches:0,mismatches:0,unavailable:0});
  console.log(JSON.stringify({shadowScopeReadOnly:true,defaultOff:true,customerHtmlUnchanged:true,
   hiddenStoreDenied:true,unrelatedRequestsSkipped:true,exactCounters:on.counts,fixtureOnly:true}));
 }finally{if(on)await on.stop();await off.stop();}
}
