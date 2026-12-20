import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { application } from '../src/server.mjs';
import { catalogAdmission } from '../src/catalog-admission.mjs';

const offset='SELECT * FROM commerce.public_catalog_recent_page($1,$2)';
const cursor='SELECT * FROM commerce.benchmark_catalog_recent_after($1,$2,$3)';
export async function compareRecentAnchors({admin,runtime,tenant}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 await admin.query(await readFile(new URL('./catalog-recent-anchor.sql',import.meta.url),'utf8'));
 await admin.query(`UPDATE commerce.offers SET created_at=now()-(substring(slug FROM '[0-9]+$')::int%7)*interval '1 second'
  WHERE tenant_id=$1`,[tenant]);
 await admin.query('ANALYZE commerce.offers');
 const read=(sql,args)=>runtime.query(sql,args).then(x=>x.rows);
 const anchors=new Map(), expected=new Map();
 for(const page of [2,3,50,150,198,199]){
  const prior=await read(offset,['benchmark-shop',page-1]);
  const marker=prior[23]?.slug;
  const target=await read(offset,['benchmark-shop',page]);
  if(marker){
   assert.deepEqual(await read(cursor,['benchmark-shop',page,marker]),target);
   anchors.set(page,marker);
  }
  expected.set(page,target);
 }
 for(const anchor of ['missing','other-only-7','own-20',null]){
  assert.deepEqual(await read(cursor,['benchmark-shop',150,anchor]),expected.get(150));
 }
 const last=expected.get(198).at(-1).slug;
 assert.deepEqual(await read(cursor,['benchmark-shop',199,last]),[]);
 let route='offset';
 const facade={query:(sql,args)=>route==='cursor'&&sql===offset&&anchors.has(args[1])
  ?runtime.query(cursor,[...args,anchors.get(args[1])]):runtime.query(sql,args)};
 const server=application(facade,{listingAdmission:catalogAdmission({activeLimit:5,waitingLimit:28,waitMs:1000})});
 try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  async function get(page){
   const start=performance.now();
   const res=await fetch('http://127.0.0.1:'+server.address().port+'/shop/benchmark-shop?p='+page,{
    signal:AbortSignal.timeout(8000),redirect:'error',
   });
   const html=await res.text(), ms=performance.now()-start;
   if(res.status===503){
    assert.equal(res.headers.get('retry-after'),'15');
    assert.match(html,/تلاش دوباره/);
    assert.doesNotMatch(html,/\/products\//);
    return null;
   }
   assert.equal(res.status,200);
   assert.doesNotMatch(html,/مخفی|\/products\/other-only-/);
   assert.deepEqual([...html.matchAll(/href="\/shop\/benchmark-shop\/products\/(own-\d+)"/g)].map(x=>x[1]),
    expected.get(page).slice(0,24).map(x=>x.slug));
   return ms;
  }
  for(const page of [2,50,150]){
   for(const flag of ['offset','cursor','cursor','offset']){
    route=flag;assert.ok(Number.isFinite(await get(page)));
    const full=[];
    for(let n=0;n<2;n++)full.push(...await Promise.all(Array.from({length:25},()=>get(page))));
    const pass=full.filter(Number.isFinite).sort((a,b)=>a-b);
    assert.ok(pass.length);
    assert.ok(Number.isFinite(await get(page)));
    console.log(JSON.stringify({page,route,concurrency:25,requested:full.length,successful:pass.length,
     temporary:full.length-pass.length,p95Ms:Number(pass[Math.ceil(pass.length*.95)-1].toFixed(1))}));
   }
  }
 }finally{
  if(server.listening)await new Promise(resolve=>server.close(resolve));
 }
}
