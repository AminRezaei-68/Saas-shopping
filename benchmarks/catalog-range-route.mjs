import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { cpus, loadavg } from 'node:os';
import { performance } from 'node:perf_hooks';
import { application } from '../src/server.mjs';
import { catalogAdmission } from '../src/catalog-admission.mjs';
import { useBroadLowPrice } from '../src/catalog-broad-range.mjs';

const bounded='SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)';
const generic='SELECT * FROM commerce.public_catalog_page($1,$2,$3,$4,$5,$6,$7)';
const concurrency=25, workersPerWave=concurrency, rounds=2;
const rareCase={min:'199000',max:'201000',q:'کتری گروه کم‌یاب'};
const cases={
 broad:{min:'100000',max:'300000',q:'کتری'},
 narrow:{min:'199000',max:'201000',q:'کتری'},
};
const singleScan='SELECT * FROM commerce.benchmark_range_single_scan($1,$2,$3,$4,$5,$6,$7)';
const pricePrefix='SELECT * FROM commerce.benchmark_range_price_prefix($1,$2,$3,$4,$5,$6,$7)';
const tieSql='SELECT * FROM commerce.benchmark_range_price_ties($1,$2,$3,$4,$5,$6,$7)';
const narrowSql='SELECT * FROM commerce.benchmark_narrow_price_ties($1,$2,$3,$4,$5,$6,$7)';
const sparseSql='SELECT * FROM commerce.benchmark_sparse_text_price($1,$2,$3,$4,$5,$6,$7)';
const combinedSql='SELECT * FROM commerce.benchmark_sparse_tie_combined($1,$2,$3,$4,$5,$6,$7)';
const proofSql='SELECT * FROM commerce.benchmark_price_page_proof($1,$2,$3,$4,$5,$6,$7)';

export async function installSingleScan(admin){
 const raw=await readFile(new URL('../db/053_public_catalog_bounded_price.sql',import.meta.url),'utf8');
 const filter='WHERE k.active AND k.cash_irr BETWEEN minimum AND maximum';
 const group='GROUP BY k.tenant_id,k.store_id,k.offer_id';
 const disqualify=`  WHERE NOT EXISTS (
   SELECT 1 FROM commerce.skus cheaper
   WHERE cheaper.tenant_id=o.tenant_id AND cheaper.store_id=o.store_id AND cheaper.offer_id=o.id
    AND cheaper.active AND cheaper.cash_irr<minimum
  )
`;
 for(const needle of [filter,group,disqualify])assert.equal(raw.split(needle).length,2);
 // If no active price is at or below the upper bound, there is no match.
 // Otherwise the minimum of those active prices is the real lowest price.
 await admin.query(raw.replaceAll('public_catalog_bounded_price','benchmark_range_single_scan')
  .replace(filter,'WHERE k.active AND k.cash_irr<=maximum')
  .replace(group,group+' HAVING min(k.cash_irr)>=minimum')
  .replace(disqualify,''));
}

async function checkBoundaries({admin,runtime,skuScope,alternateSql}){
 await admin.query(`UPDATE commerce.offers SET search_title='کتری آزمون مرز ویژه'
  WHERE tenant_id=$1 AND slug IN ('own-4','own-8','own-12','own-16','own-24')`,[skuScope]);
 await admin.query(`UPDATE commerce.skus
  SET active=active AND code NOT IN ('own-24','own-24-blue'),
   cash_irr=CASE code WHEN 'own-4' THEN 900000 WHEN 'own-8' THEN 1000000 WHEN 'own-12' THEN 3000000
    WHEN 'own-16' THEN 3100000 WHEN 'own-12-blue' THEN 3100000 WHEN 'own-16-blue' THEN 3200000 ELSE cash_irr END
  WHERE tenant_id=$1 AND code=ANY($2::text[])`,[skuScope,[
  'own-4','own-8','own-12','own-16','own-24','own-12-blue','own-16-blue','own-24-blue',
 ]]);
 const params=['benchmark-shop','کتری آزمون مرز ویژه','low',1000000,3000000,1,null];
 const projected=async query=>(await runtime.query(query,params)).rows.map(x=>[x.slug,String(x.cash_irr)]);
 assert.deepEqual(await projected(bounded),[['own-8','1000000'],['own-12','3000000']]);
 assert.deepEqual(await projected(alternateSql),await projected(bounded));
}

async function installTieVariant(admin,base){
 const helper=await readFile(new URL('./catalog-price-tie-head.sql',import.meta.url),'utf8');
 const grant='GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;';
 const pivot='SELECT max(prefix.cash_irr) AS price';
 const focused='), focused AS MATERIALIZED (';
 const current='SELECT x.* FROM (SELECT price FROM cap WHERE price<maximum OFFSET 0) p';
 for(const marker of [grant,pivot,focused,current])assert.equal(base.split(marker).length,2);
 const candidate=base.replaceAll('benchmark_range_price_prefix','benchmark_range_price_ties')
  .replace(grant,()=>grant+'\n'+helper)
  .replace(pivot,pivot+', min(prefix.cash_irr) AS first_price, count(*) AS sampled')
  .replace(focused,`), ties AS MATERIALIZED (
  SELECT x.* FROM (
   SELECT price FROM cap WHERE price=first_price AND sampled>=128 OFFSET 0
  ) t
  CROSS JOIN LATERAL commerce.benchmark_top_tied_offers(key,needle,t.price,page,category)
   WITH ORDINALITY AS x
 `+focused)
  .replace(current,`SELECT t.* FROM ties t WHERE (SELECT count(*) FROM ties)=25
  UNION ALL
  SELECT x.* FROM (
   SELECT price FROM cap WHERE price<maximum AND (SELECT count(*) FROM ties)<25 OFFSET 0
  ) p`);
 await admin.query(candidate);
 const {rows:[helperRole]}=await admin.query(`SELECT prosecdef AS definer,
  has_function_privilege('commerce_runtime',oid,'EXECUTE') AS app,
  has_function_privilege('commerce_catalog_moderator',oid,'EXECUTE') AS moderator
  FROM pg_catalog.pg_proc WHERE oid='commerce.benchmark_top_tied_offers(text,text,bigint,integer,text)'::regprocedure`);
 assert.deepEqual(helperRole,{definer:false,app:false,moderator:false});
}

function prefixEligible([,,ordering,minimum,maximum,page]){
 return useBroadLowPrice(ordering,minimum,maximum,page);
}

function hostMeter(){
 return cpus().reduce(({total,idle},{times})=>({
  total:total+Object.values(times).reduce((a,b)=>a+b,0),idle:idle+times.idle,
 }),{total:0,idle:0});
}

function percentile(values){
 const sorted=[...values].sort((a,b)=>a-b);
 return values.length?Number(sorted[Math.ceil(values.length*.95)-1].toFixed(1)):null;
}

export async function compareCatalogRangeRoutes({admin,runtime,tenant}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 const prototype=process.env.COMMERCE_LOAD_RANGE_SINGLE_SCAN==='1';
 const prefix=process.env.COMMERCE_LOAD_RANGE_PREFIX==='1';
 const guard=process.env.COMMERCE_LOAD_RANGE_PREFIX_GUARD==='1';
 const ties=process.env.COMMERCE_LOAD_RANGE_TIES==='1';
 const narrow=process.env.COMMERCE_LOAD_RANGE_NARROW_TIES==='1';
 const clustered=process.env.COMMERCE_LOAD_RANGE_NARROW_CLUSTERED==='1';
 const sparseText=process.env.COMMERCE_LOAD_RANGE_SPARSE_TEXT==='1';
 const combined=process.env.COMMERCE_LOAD_RANGE_COMBINED_TEXT==='1';
 const proof=process.env.COMMERCE_LOAD_RANGE_PAGE_PROOF==='1';
 assert.ok(!proof||combined);
 assert.ok(!combined||sparseText);
 const smallHead=process.env.COMMERCE_LOAD_RANGE_NARROW_SMALL_HEAD==='1';
 assert.ok(!smallHead||clustered&&narrow);
 assert.ok(!clustered||narrow||sparseText);
 assert.ok(!sparseText||!prefix&&!prototype&&!narrow&&clustered);
 assert.ok(!narrow||!prefix&&!prototype);
 assert.ok(!prefix||!prototype);
 assert.ok(!guard||prefix);
 assert.ok(!ties||guard&&prefix);
 if(guard){
  const check=(ordering,minimum,maximum,page)=>prefixEligible(['x','',ordering,minimum,maximum,page,null]);
  assert.equal(check('low','1000000','3000000',1),true);
  assert.equal(check('low','1990000','2010000',2),false);
  assert.equal(check('high','1000000','3000000',1),false);
  assert.equal(check('low','1000000','3000000',3),false);
  assert.equal(check('low','9223372036854775806','9223372036854775807',1),false);
 }
 const control=ties?'basePrefix':'bounded';
 const alternative=proof?'pageProof':combined?'combinedText':sparseText?'sparseText':narrow?'narrowTies':ties?'priceTies':prefix?'pricePrefix':prototype?'singleScan':'generic';
 const alternateSql=proof?proofSql:combined?combinedSql:sparseText?sparseSql:narrow?narrowSql:ties?tieSql:prefix?pricePrefix:prototype?singleScan:generic;
 if(prototype)await installSingleScan(admin);
 if(sparseText)await admin.query(await readFile(new URL(proof?'./catalog-price-page-proof.sql':combined?'./catalog-sparse-tie-combined.sql':'./catalog-sparse-text-price.sql',import.meta.url),'utf8'));
 if(narrow){
  let candidate=await readFile(new URL('./catalog-narrow-ties.sql',import.meta.url),'utf8');
  if(smallHead){
   const unbounded=await readFile(new URL('./catalog-price-tie-head.sql',import.meta.url),'utf8');
   assert.equal(unbounded.split('LIMIT (128*').length,2);
   const compact=unbounded.replaceAll('benchmark_top_tied_offers','benchmark_compact_tied_offers')
    .replace('LIMIT (128*','LIMIT (32*');
   const grant='GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;';
   candidate=candidate.replaceAll('catalog_top_tied_offers','benchmark_compact_tied_offers')
    .replace(grant,()=>grant+'\n'+compact);
  }
  await admin.query(candidate);
 }
 if(prefix){
  const base=await readFile(new URL('./catalog-price-prefix.sql',import.meta.url),'utf8');
  await admin.query(base);
  if(ties)await installTieVariant(admin,base);
  const {rows:[privileges]}=await admin.query(`SELECT pg_get_userbyid(proowner) AS owner,prosecdef AS definer,
   has_function_privilege('commerce_runtime',oid,'EXECUTE') AS app,
   has_function_privilege('commerce_catalog_moderator',oid,'EXECUTE') AS moderator
   FROM pg_catalog.pg_proc WHERE oid='commerce.benchmark_range_price_prefix(text,text,text,bigint,bigint,integer,text)'::regprocedure`);
  assert.deepEqual(privileges,{owner:'commerce_public_reader',definer:true,app:true,moderator:false});
 }
 const waveOrder=[control,alternative,alternative,control];
 const servers={};
 const calls={[control]:0,[alternative]:0};
 let prefixCalls=0;
 try{
  for(const path of Object.keys(calls)){
   const pool={query:(sql,args)=>{
    if(sql!==bounded)return runtime.query(sql,args);
    calls[path]++;
    const useAlternative=path===alternative&&(!guard||prefixEligible(args));
    if(useAlternative&&prefix)prefixCalls++;
    return runtime.query(useAlternative?alternateSql:ties&&path===control&&prefixEligible(args)?pricePrefix:bounded,args);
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
  for(const distribution of (smallHead||combined?['uniform','varied','clustered']:clustered?['clustered']:['uniform','varied'])){
   const cluster=distribution==='clustered';
   if(distribution==='varied'){
    await admin.query(`UPDATE commerce.skus k
     SET cash_irr=CASE WHEN k.code LIKE '%-blue' THEN 2400000
      ELSE 800000+(substring(o.slug FROM '[0-9]+$')::int%251)*10000 END
     FROM commerce.offers o
     WHERE o.id=k.offer_id AND o.tenant_id=k.tenant_id AND o.store_id=k.store_id
      AND k.tenant_id=$1 AND k.active`,[tenant]);
    if(prototype||prefix||narrow)await checkBoundaries({admin,runtime,skuScope:tenant,alternateSql});
    await admin.query('ANALYZE commerce.skus');
   }
   if(cluster){
    await admin.query(`UPDATE commerce.skus k
      SET cash_irr=CASE WHEN k.code LIKE '%-blue' THEN 2400000
       ELSE (ARRAY[1990000,2000000,2000000,2010000,900000])[1+(substring(o.slug FROM '[0-9]+$')::int%5)] END
      FROM commerce.offers o WHERE o.id=k.offer_id AND o.tenant_id=k.tenant_id AND o.store_id=k.store_id
       AND k.active AND k.tenant_id=$1`,[tenant]);
    await admin.query(`UPDATE commerce.offers SET search_title='کتری گروه کم یاب'
      WHERE tenant_id=$1 AND slug IN ('own-8','own-12')`,[tenant]);
    await admin.query('ANALYZE commerce.offers');await admin.query('ANALYZE commerce.skus');
    // The store has a large first price group, but none of those products matches 'کتری':
    // every kettle in this group is a draft. The shortcut must fall back to later prices.
    const {rows:[sample]}=await admin.query(`SELECT count(*)::int AS total,
      count(*) FILTER(WHERE strpos(o.search_title,'کتری')>0)::int AS matches
      FROM commerce.skus k JOIN commerce.offers o ON o.id=k.offer_id AND o.tenant_id=k.tenant_id AND o.store_id=k.store_id
      WHERE k.tenant_id=$1 AND k.active AND k.cash_irr=1990000 AND o.state='published'`,[tenant]);
    assert.deepEqual(sample,{total:750,matches:0});
    const {rows:full}=await runtime.query(bounded,['benchmark-shop','کتری','low','1990000','2010000',1,'home']);
    assert.equal(full.length,25);
    assert.ok(full.every(row=>String(row.cash_irr)==='2000000'));
    const {rows:rare}=await runtime.query(alternateSql,['benchmark-shop','کتری گروه کم یاب','low','1990000','2010000',1,'home']);
    assert.deepEqual(rare.map(x=>x.slug).sort(),['own-12','own-8']);
   }
   if(sparseText){
    for(const n of [64,65]){
     const needle='آزمون حد '+n;
     const {rowCount}=await admin.query(`UPDATE commerce.offers SET search_title=search_title||' '||$2
      WHERE tenant_id=$1 AND id IN (
       SELECT id FROM commerce.offers WHERE tenant_id=$1 AND state='published' ORDER BY id LIMIT $3)`,[tenant,needle,n]);
     assert.equal(rowCount,n);
     for(const page of [1,2,3]){
      const args=['benchmark-shop',needle,'high',1000000,3000000,page,null];
      assert.deepEqual((await runtime.query(alternateSql,args)).rows,(await runtime.query(bounded,args)).rows);
     }
    }
   }
   const expected={};
   for(const [name,filters] of Object.entries(cluster?{narrow:sparseText?{...cases.narrow,q:'کتری آزمون'}:cases.narrow,rare:rareCase}:combined?{narrow:cases.narrow}:cases).filter(([key])=>!narrow||key==='narrow'||key==='rare')){
    expected[name]=[];
    for(const context of [{sort:'low',page:'1'},{sort:prefix||narrow||combined?'low':'high',page:'1',...(prefix||narrow||combined?{cat:'home'}:{})},{sort:'low',page:'2',cat:'home'}]){
     const params={...filters,...context};
     const first=(await get(control,params)).html;
     const second=(await get(alternative,params)).html;
     assert.ok(first&&second);
     assert.equal(first,second,`${distribution}/${name}: byte-identical result, price, sorting and pagination`);
     if(context.page==='1')assert.match(first,/\/products\/own-\d+/);
     expected[name].push({params,html:first});
    }
   }
   if(ties&&distribution==='uniform'){
    // The full first and second pages are reached by the ties shortcut.
    const helper='SELECT * FROM commerce.benchmark_top_tied_offers($1,$2,$3,$4,$5)';
    const conn=await admin.connect();
    try{
     await conn.query('BEGIN READ ONLY');
     await conn.query('SET LOCAL ROLE commerce_public_reader');
     for(const [needle,page,category,expectedSize] of [['کتری',1,null,25],['کتری',2,'home',25],['پیدا نمی‌شود',1,null,0]]){
      const params=['benchmark-shop',needle,'2000000',page,category];
      const {rows}=await conn.query(helper,params);
      assert.equal(rows.length,expectedSize);
      assert.deepEqual(rows,(await conn.query(bounded,[params[0],needle,'low','1000000','3000000',page,category])).rows);
     }
     await conn.query('ROLLBACK');
    }finally{conn.release(true);}
   }
   if(prefix||narrow||sparseText){
    for(const args of [
     ['benchmark-shop','کتری','high',1000000,3000000,1,null],
     ['benchmark-shop','کتری','low',1000000,3000000,3,null],
     ['benchmark-shop','کتری','low',1000000,3000000,250,null],
     ['benchmark-shop','عبارت بدون نتیجه','low',1000000,3000000,1,null],
     ['missing','کتری','low',1000000,3000000,1,null],
     ['benchmark-shop','عبارت بدون نتیجه','low',1990000,2010000,1,null],
     ['benchmark-shop','کتری آزمون ۴','low',1990000,2010000,2,'home'],
     ['benchmark-other','کتری','low',1990000,2010000,2,null],
    ])assert.deepEqual((await runtime.query(alternateSql,args)).rows,(await runtime.query(bounded,args)).rows);
   }
   for(const name of (cluster?['narrow','rare']:narrow||combined?['narrow']:distribution==='uniform'?['broad','narrow']:['narrow','broad'])){
    for(const path of waveOrder){
     const previous=calls[path], previousPrefix=prefixCalls, results=[];
     const cpuStart=hostMeter(), loadStart=loadavg()[0];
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
     const cpuEnd=hostMeter(), cpuTotal=cpuEnd.total-cpuStart.total;
     const cpuBusy=cpuTotal>0?Number((100*(1-(cpuEnd.idle-cpuStart.idle)/cpuTotal)).toFixed(1)):null;
     const successes=results.filter(item=>item.html!==null);
     assert.ok(successes.length>0&&calls[path]-previous>=successes.length);
     const routed=prefixCalls-previousPrefix;
     if(guard){
      if(path===alternative&&name==='broad')assert.ok(routed>=successes.length);
      else assert.equal(routed,0);
     }
     const probe=expected[name][0];
     assert.equal((await get(path,probe.params)).html,probe.html);
     console.log(JSON.stringify({distribution,range:name,path,concurrency,
      requested:results.length,successful:successes.length,temporary:results.length-successes.length,
      ...(prefix?{guard,prefixCalls:routed}:{}),host:{loadStart,loadEnd:loadavg()[0],cpuBusy},
      p95Ms:percentile(successes.map(r=>r.ms)),elapsedMs:Number(elapsedMs.toFixed(1))}));
    }
   }
  }
 }finally{
  await Promise.all(Object.values(servers).map(instance=>instance.listening?new Promise(resolve=>instance.close(resolve)):undefined));
 }
}
