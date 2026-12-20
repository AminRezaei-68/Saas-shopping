import assert from 'node:assert/strict';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { application } from '../src/server.mjs';
import { catalogAdmission } from '../src/catalog-admission.mjs';

const bounded='SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)';
const generic='SELECT * FROM commerce.public_catalog_page($1,$2,$3,$4,$5,$6,$7)';
const concurrency=25, workersPerWave=concurrency, rounds=2;
const cases={
 broad:{min:'100000',max:'300000',q:'کتری'},
 narrow:{min:'199000',max:'201000',q:'کتری'},
};
const waveOrder=['bounded','generic','generic','bounded'];
function percentile(values){
 const sorted=[...values].sort((a,b)=>a-b);
 return values.length?Number(sorted[Math.ceil(values.length*.95)-1].toFixed(1)):null;
}

export async function compareCatalogRangeRoutes({admin,runtime,tenant}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 const servers={};
 const calls={bounded:0,generic:0};
 try{
  for(const path of Object.keys(calls)){
   const pool={query:(sql,args)=>{
    if(sql!==bounded)return runtime.query(sql,args);
    calls[path]++;
    return runtime.query(path==='generic'?generic:bounded,args);
   }};
   const instance=application(pool,{warn:error=>console.error(error),listingAdmission:catalogAdmission({
    activeLimit:5,waitingLimit:28,waitMs:1000,
   })});
   servers[path]=instance;
   instance.listen(0,'127.0.0.1');
   await once(instance,'listening');
  }
  async function get(path,params){
   const port=servers[path].address().port;
   const start=performance.now();
   const res=await fetch('http://127.0.0.1:'+port+'/shop/benchmark-shop?'+new URLSearchParams(params),{
    redirect:'error',signal:AbortSignal.timeout(8000),
   });
   const html=await res.text();
   const ms=performance.now()-start;
   if(res.status===503){
    assert.equal(res.headers.get('retry-after'),'15');
    assert.match(html,/تلاش دوباره/);
    assert.doesNotMatch(html,/\/products\//);
    return {html:null,ms};
   }
   assert.equal(res.status,200);
   assert.doesNotMatch(html,/کتری مخفی|\/products\/other-only-/);
   return {html,ms};
  }
  for(const distribution of ['uniform','varied']){
   if(distribution==='varied'){
    await admin.query(`UPDATE commerce.skus k
     SET cash_irr=CASE WHEN k.code LIKE '%-blue' THEN 2400000
      ELSE 800000+(substring(o.slug FROM '[0-9]+$')::int%251)*10000 END
     FROM commerce.offers o
     WHERE o.id=k.offer_id AND o.tenant_id=k.tenant_id AND o.store_id=k.store_id
      AND k.tenant_id=$1 AND k.active`,[tenant]);
    await admin.query('ANALYZE commerce.skus');
   }
   const expected={};
   for(const [name,filters] of Object.entries(cases)){
    expected[name]=[];
    for(const context of [{sort:'low',page:'1'},{sort:'high',page:'1'},{sort:'low',page:'2',cat:'home'}]){
     const params={...filters,...context};
     const first=(await get('bounded',params)).html;
     const second=(await get('generic',params)).html;
     assert.ok(first&&second);
     assert.equal(first,second,`${distribution}/${name}: byte-identical result, price, sorting and pagination`);
     if(context.page==='1')assert.match(first,/\/products\/own-\d+/);
     expected[name].push({params,html:first});
    }
   }
   for(const name of (distribution==='uniform'?['broad','narrow']:['narrow','broad'])){
    for(const path of waveOrder){
     const previous=calls[path], results=[];
     const start=performance.now();
     for(let round=0;round<rounds;round++){
      const reads=await Promise.all(Array.from({length:workersPerWave},(_,worker)=>{
       const test=expected[name][(worker+round)%expected[name].length];
       return get(path,test.params).then(result=>{
        if(result.html!==null)assert.equal(result.html,test.html);
        return result;
       });
      }));
      results.push(...reads);
     }
     const elapsedMs=performance.now()-start;
     const successes=results.filter(item=>item.html!==null);
     assert.ok(successes.length>0&&calls[path]-previous>=successes.length);
     const probe=expected[name][0];
     assert.equal((await get(path,probe.params)).html,probe.html);
     console.log(JSON.stringify({distribution,range:name,path,concurrency,
      requested:results.length,successful:successes.length,temporary:results.length-successes.length,
      p95Ms:percentile(successes.map(r=>r.ms)),elapsedMs:Number(elapsedMs.toFixed(1))}));
    }
   }
  }
 }finally{
  await Promise.all(Object.values(servers).map(instance=>instance.listening?new Promise(resolve=>instance.close(resolve)):undefined));
 }
}
