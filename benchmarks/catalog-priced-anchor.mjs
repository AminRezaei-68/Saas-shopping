import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { application } from '../src/server.mjs';
import { catalogAdmission } from '../src/catalog-admission.mjs';

const offset='SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)';
const cursor='SELECT * FROM commerce.benchmark_catalog_priced_after($1,$2,$3,$4,$5,$6,$7,$8,$9)';
const compact='SELECT * FROM commerce.benchmark_catalog_priced_compact($1,$2,$3,$4,$5,$6,$7,$8,$9)';
const shapes=[
 ['low-deep','low','',150,null],
 ['high-deep','high','',50,null],
 ['high-deep-with-text','high','کتری',25,'home'],
];
export async function comparePricedAnchors({admin,runtime,tenant}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 const useCompact=process.env.COMMERCE_LOAD_PRICED_ANCHOR_COMPACT==='1';
 const seek=useCompact?compact:cursor;
 await admin.query(await readFile(new URL(useCompact?'./catalog-priced-anchor-compact.sql':'./catalog-priced-anchor.sql',import.meta.url),'utf8'));
 const read=(sql,args)=>runtime.query(sql,args).then(x=>x.rows);
 const cases=new Map();
 for(const [name,sort,q,page,category] of shapes){
  const args=['benchmark-shop',q,sort,'800000','3000000',page,category];
  const before=[...args];before[5]--;
  const anchor=(await read(offset,before))[23];
  assert.ok(anchor);
  const target=await read(offset,args);
  const stamped=[anchor.slug,String(anchor.cash_irr)];
  assert.deepEqual(await read(seek,[...args,...stamped]),target);
  for(const stamp of [[anchor.slug,String(BigInt(anchor.cash_irr)+1n)],['missing',stamped[1]],['other-only-7',stamped[1]],['own-20',stamped[1]]]){
   assert.deepEqual(await read(seek,[...args,...stamp]),target);
  }
  cases.set(name,{args,stamped,target,url:'/shop/benchmark-shop?'+new URLSearchParams({
   q,sort,p:String(page),min:'80000',max:'300000',...(category?{cat:category}:{}),
  })});
 }
 const test=cases.get('low-deep');
 const old=(await admin.query(`SELECT k.code,k.cash_irr::text FROM commerce.skus k
  JOIN commerce.offers o ON o.id=k.offer_id AND o.tenant_id=k.tenant_id AND o.store_id=k.store_id
  WHERE o.tenant_id=$1 AND o.slug=$2 AND k.active`,[tenant,test.stamped[0]])).rows;
 assert.ok(old.length);
 await admin.query("UPDATE commerce.skus SET cash_irr=3500000 WHERE tenant_id=$1 AND code=ANY($2::text[])",[tenant,old.map(x=>x.code)]);
 assert.deepEqual(await read(seek,[...test.args,...test.stamped]),await read(offset,test.args));
 for(const row of old)await admin.query("UPDATE commerce.skus SET cash_irr=$2 WHERE tenant_id=$1 AND code=$3",[tenant,row.cash_irr,row.code]);

 let active=null;
 const facade={query:(sql,args)=>active&&sql===offset
  ?runtime.query(seek,[...args,...active.stamped]):runtime.query(sql,args)};
 const server=application(facade,{listingAdmission:catalogAdmission({activeLimit:5,waitingLimit:28,waitMs:1000})});
 try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  async function get(data){
   const start=performance.now();
   const res=await fetch('http://127.0.0.1:'+server.address().port+data.url,{signal:AbortSignal.timeout(8000),redirect:'error'});
   const html=await res.text(), ms=performance.now()-start;
   if(res.status===503){
    assert.equal(res.headers.get('retry-after'),'15');
    assert.match(html,/تلاش دوباره/);
    assert.doesNotMatch(html,/\/products\//);
    return null;
   }
   assert.equal(res.status,200);
   assert.doesNotMatch(html,/کتری مخفی|\/products\/other-only-/);
   assert.deepEqual([...html.matchAll(/href="\/shop\/benchmark-shop\/products\/(own-\d+)"/g)].map(x=>x[1]),
    data.target.slice(0,24).map(x=>x.slug));
   return ms;
  }
  for(const [name,data] of cases){
   for(const flag of [false,true,true,false]){
    active=flag?data:null;assert.ok(Number.isFinite(await get(data)));
    const full=[];
    for(let n=0;n<2;n++)full.push(...await Promise.all(Array.from({length:25},()=>get(data))));
    const pass=full.filter(Number.isFinite).sort((a,b)=>a-b);
    assert.ok(pass.length);
    assert.ok(Number.isFinite(await get(data)));
    console.log(JSON.stringify({name,cursor:flag,variant:useCompact?'compact':'full-slices',concurrency:25,requested:full.length,successful:pass.length,
     temporary:full.length-pass.length,p95Ms:Number(pass[Math.ceil(pass.length*.95)-1].toFixed(1))}));
   }
  }
 }finally{
  if(server.listening)await new Promise(resolve=>server.close(resolve));
 }
}
