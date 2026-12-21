import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { loadavg } from 'node:os';
import { application } from '../src/server.mjs';
import { catalogAdmission } from '../src/catalog-admission.mjs';

const general='SELECT * FROM commerce.public_catalog_page($1,$2,$3,$4,$5,$6,$7)';
const bounded='SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)';
const highFloor='SELECT * FROM commerce.benchmark_high_floor($1,$2,$3,$4,$5,$6,$7)';
const highProof='SELECT * FROM commerce.benchmark_high_page_proof($1,$2,$3,$4,$5,$6,$7)';
const highBand='SELECT * FROM commerce.benchmark_high_band($1,$2,$3,$4,$5,$6,$7)';
const shapes=[
 {name:'high-with-text',sort:'high',q:'کتری',p:1,bounds:true},
 {name:'high-without-text',sort:'high',q:'',p:1,bounds:true},
 {name:'high-deep-with-text',sort:'high',q:'کتری',p:20,bounds:true},
 {name:'low-without-text',sort:'low',q:'',p:1,bounds:true},
 {name:'low-deep-without-text',sort:'low',q:'',p:150,bounds:true},
 {name:'recent-deep-without-filters',sort:'recent',q:'',p:150,bounds:false},
];

function p95(samples){
 const sorted=[...samples].sort((a,b)=>a-b);
 return sorted.length?Number(sorted[Math.ceil(sorted.length*.95)-1].toFixed(1)):null;
}

export async function measureCatalogSortMatrix({admin,runtime,tenant}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 const compareVisibility=process.env.COMMERCE_LOAD_SORT_POLICY_HTTP==='1';
 const compareLean=process.env.COMMERCE_LOAD_SORT_UNFILTERED_PRICE==='1';
 const compareSnapshot=process.env.COMMERCE_LOAD_SORT_FROZEN_SNAPSHOT==='1';
 const useSyncSnapshot=process.env.COMMERCE_LOAD_SORT_SYNC_SNAPSHOT_HTTP==='1';
 assert.ok(!useSyncSnapshot||compareSnapshot);
 const checkSnapshotSync=process.env.COMMERCE_LOAD_SORT_SYNC_SNAPSHOT==='1';
 const maintenanceTrial=process.env.COMMERCE_LOAD_SORT_MAINTENANCE==='1';
 const leanQuery='SELECT * FROM commerce.benchmark_unfiltered_price_page($1,$2,$3)';
 const compareGrouped=process.env.COMMERCE_LOAD_SORT_POLICY_GROUPED==='1';
 const compareCustom=process.env.COMMERCE_LOAD_SORT_POLICY_CUSTOM==='1';
 assert.ok(!(compareGrouped&&compareCustom)&&(!(compareGrouped||compareCustom)||compareVisibility));
 const probeVisibility=process.env.COMMERCE_LOAD_SORT_POLICY_HTTP_PROBE==='1';
 assert.ok(!probeVisibility||compareVisibility);
 const compareBand=process.env.COMMERCE_LOAD_SORT_HIGH_BAND==='1';
 const bandDivider=Number(process.env.COMMERCE_LOAD_SORT_BAND_DIVIDER??4);
 const bandNoText=process.env.COMMERCE_LOAD_SORT_BAND_NO_TEXT==='1';
 assert.ok([4,5].includes(bandDivider)&&(!bandNoText||compareBand));
 const compareFloor=process.env.COMMERCE_LOAD_SORT_HIGH_FLOOR==='1';
 const compareProof=process.env.COMMERCE_LOAD_SORT_HIGH_PAGE_PROOF==='1';
 assert.ok((!compareProof||compareFloor)&&!(compareBand&&compareFloor));
 const compareHigh=compareBand||compareFloor;
 assert.ok(!compareVisibility||!compareHigh);
 assert.ok(!compareLean||(!compareVisibility&&!compareHigh));
 assert.ok(!compareSnapshot||(!compareVisibility&&!compareHigh&&!compareLean&&!maintenanceTrial));
 assert.ok(!maintenanceTrial||(!compareVisibility&&!compareHigh&&!compareLean));
 if(compareLean){
  await admin.query(await readFile(new URL('./catalog-unfiltered-price-page.sql',import.meta.url),'utf8'));
  await admin.query("UPDATE commerce.offers SET description=repeat('توضیحات ساختگی کالا. ',32)||slug");
  await admin.query('ANALYZE commerce.offers');
 }
 const signature='commerce.public_catalog_bounded_price(text,text,text,bigint,bigint,integer,text)';
 async function selectVisibilityPlan(enabled){
  // Changes are confined to the disposable benchmark database, between completed waves.
  const predicate=enabled?
   'active AND (tenant_id,store_id,offer_id) IN (SELECT o.tenant_id,o.store_id,o.id FROM commerce.offers o)':
   'active AND EXISTS(SELECT 1 FROM commerce.offers o WHERE o.id=offer_id AND o.tenant_id=skus.tenant_id AND o.store_id=skus.store_id)';
  await admin.query('ALTER POLICY sku_public_active ON commerce.skus USING('+predicate+'); ALTER FUNCTION '+signature+(enabled?' SET jit TO off':' RESET jit'));
 }
 const candidateSql=compareBand?highBand:compareProof?highProof:highFloor;
 const groupedSignature='commerce.benchmark_range_single_scan(text,text,text,bigint,bigint,integer,text)';
 const groupedQuery='SELECT * FROM commerce.benchmark_range_single_scan($1,$2,$3,$4,$5,$6,$7)';
 let overrideQuery;
 if(compareCustom){
  const {installCustomPricePlan,customPriceQuery}=await import('./catalog-price-custom-plan.mjs');
  await installCustomPricePlan(admin);overrideQuery=customPriceQuery;
 }
 if(compareGrouped){
  const {installSingleScan}=await import('./catalog-range-route.mjs');
  await installSingleScan(admin);
  await admin.query('ALTER FUNCTION '+groupedSignature+' SET jit TO off');
  overrideQuery=groupedQuery;
 }
 const candidateName=compareBand?(bandDivider===4?'band':'band-fifth'):compareProof?'page-proof':'floor';
 if(compareHigh){
  const source=await readFile(new URL(compareBand?'./catalog-high-band.sql':compareProof?'./catalog-high-page-proof.sql':'./catalog-high-floor.sql',import.meta.url),'utf8');
  assert.ok(!compareBand||source.includes('maximum-(maximum-minimum)/4'));
  await admin.query(compareBand?source.replace('maximum-(maximum-minimum)/4','maximum-(maximum-minimum)/'+bandDivider):source);
 }
 await admin.query(`UPDATE commerce.skus k SET cash_irr=
  CASE WHEN k.code LIKE '%-blue' THEN CASE WHEN n.product%11=0 THEN n.base-200000 ELSE 2400000 END
   ELSE n.base END
  FROM commerce.offers o CROSS JOIN LATERAL (
   SELECT substring(o.slug FROM '[0-9]+$')::int AS product,
    800000+(substring(o.slug FROM '[0-9]+$')::int%251)*10000 AS base
  ) n
  WHERE o.id=k.offer_id AND o.tenant_id=k.tenant_id AND o.store_id=k.store_id
   AND k.tenant_id=$1 AND k.active`,[tenant]);
 await admin.query('ANALYZE commerce.skus');
 if(process.env.COMMERCE_LOAD_SORT_SYNC_SNAPSHOT_WRITE_COST==='1'){
  assert.ok(!compareSnapshot&&!checkSnapshotSync&&!compareVisibility&&!compareHigh&&!compareLean&&!maintenanceTrial);
  const {measureSnapshotWrites}=await import('./catalog-ordered-price-write-cost.mjs');
  await measureSnapshotWrites({admin,runtime,tenant});
  return;
 }
 if(process.env.COMMERCE_LOAD_SORT_SYNC_ATOMIC_INSTALL==='1'){
  assert.ok(!checkSnapshotSync&&!compareSnapshot&&!compareVisibility&&!compareHigh&&!compareLean&&!maintenanceTrial);
  const {checkAtomicPriceSnapshotInstall}=await import('./catalog-ordered-price-atomic-install.mjs');
  await checkAtomicPriceSnapshotInstall({admin,runtime});
  return;
 }
 if(checkSnapshotSync){
  assert.ok(!compareSnapshot&&!compareVisibility&&!compareHigh&&!compareLean&&!maintenanceTrial);
  const {checkOrderedPriceSync}=await import('./catalog-ordered-price-sync.mjs');
  await checkOrderedPriceSync({admin,runtime,tenant});
  return;
 }
 let snapshotQueries;
 if(compareSnapshot){
  const experiment=await import('./catalog-ordered-price-snapshot.mjs');
  await experiment.installOrderedPriceSnapshot(admin);
  snapshotQueries=experiment.snapshotQueries;
  if(useSyncSnapshot){
   await admin.query(await readFile(new URL('./catalog-ordered-price-sync.sql',import.meta.url),'utf8'));
   await admin.query(`ALTER POLICY bench_frozen_public_store ON commerce.benchmark_ordered_prices
    USING((tenant_id,store_id) IN (SELECT s.tenant_id,s.id FROM commerce.stores s))`);
   await admin.query("UPDATE commerce.skus SET cash_irr=2700000 WHERE tenant_id=$1 AND code='own-4'",[tenant]);
   const args=['benchmark-shop','کتری','high','800000','3000000',1,null];
   assert.deepEqual((await runtime.query(snapshotQueries.high,args)).rows,(await runtime.query(bounded,args)).rows);
  }
 }
 if(process.env.COMMERCE_LOAD_SORT_FROZEN_PLAN==='1'){
  assert.ok(compareSnapshot);
  const {inspectOrderedPriceFunction}=await import('./catalog-price-function-plan.mjs');
  const scopeTrial=process.env.COMMERCE_LOAD_SORT_FROZEN_SCOPE_PLAN==='1';
  if(scopeTrial)console.log(JSON.stringify({fixturePolicy:'correlated-store'}));
  await inspectOrderedPriceFunction({admin,snapshotQueries});
  if(scopeTrial){
   const publicArgs=['benchmark-other','','high','800000','3000000',1,null];
   const baseline=(await runtime.query(snapshotQueries.high,publicArgs)).rows;
   assert.equal(baseline.length,25);
   // Same non-null compound key and existing public store rules; bench projection only.
   await admin.query(`ALTER POLICY bench_frozen_public_store ON commerce.benchmark_ordered_prices
    USING((tenant_id,store_id) IN (SELECT s.tenant_id,s.id FROM commerce.stores s))`);
   assert.deepEqual((await runtime.query(snapshotQueries.high,publicArgs)).rows,baseline);
   await admin.query("UPDATE commerce.stores SET published=false WHERE slug='benchmark-other'");
   assert.deepEqual((await runtime.query(snapshotQueries.high,publicArgs)).rows,[]);
   await admin.query("UPDATE commerce.stores SET published=true WHERE slug='benchmark-other'");
   assert.deepEqual((await runtime.query(snapshotQueries.high,publicArgs)).rows,baseline);
   console.log(JSON.stringify({fixturePolicy:'set-membership-store',hiddenStoreDenied:true,restoredVisibility:true}));
   await inspectOrderedPriceFunction({admin,snapshotQueries});
  }
  return;
 }
 if(process.env.COMMERCE_LOAD_SORT_POLICY_PLAN==='1'){
  assert.ok(!compareHigh&&process.env.COMMERCE_LOAD_PRICED_ANCHOR!=='1');
  const {inspectPriceVisibilityPolicy}=await import('./catalog-price-policy-plan.mjs');
  await inspectPriceVisibilityPolicy({admin,runtime,tenant});
  return;
 }
 if(process.env.COMMERCE_LOAD_SORT_SQL_PLAN==='1'){
  assert.ok(!compareHigh&&process.env.COMMERCE_LOAD_PRICED_ANCHOR!=='1');
  const {inspectPriceSort}=await import('./catalog-price-sort-plan.mjs');
  await inspectPriceSort({admin,runtime});
  return;
 }
 if(process.env.COMMERCE_LOAD_PRICED_ANCHOR==='1'){
  assert.ok(!compareHigh);
  const {comparePricedAnchors}=await import('./catalog-priced-anchor.mjs');
  await comparePricedAnchors({admin,runtime,tenant});
  return;
 }
 if(process.env.COMMERCE_LOAD_SORT_POLICY_NESTED_PLAN==='1'){
  assert.ok(compareVisibility&&!probeVisibility);
  const {inspectPriceFunction}=await import('./catalog-price-function-plan.mjs');
  await inspectPriceFunction({admin,selectVisibilityPlan});
  return;
 }
 let useFloor=false;
 if(probeVisibility){
  const targets=[shapes[0],shapes[4]], reference=new Map();
  for(const enabled of [false,true]){
   await selectVisibilityPlan(enabled);
   for(const t of targets){
    const connection=await runtime.connect();
    try{
     await connection.query('BEGIN READ ONLY');
     await connection.query("SET LOCAL statement_timeout='2500ms'");
     const started=performance.now();
     try{
      const result=await connection.query(bounded,['benchmark-shop',t.q,t.sort,'800000','3000000',t.p,null]);
      if(enabled)assert.deepEqual(result.rows,reference.get(t.name));
      else{assert.equal(result.rowCount,25);reference.set(t.name,result.rows);}
      console.log(JSON.stringify({variant:enabled?'scoped-jit-off':'existing',name:t.name,status:'ok',ms:Math.round(performance.now()-started),rows:result.rowCount}));
     }catch(error){
      if(error.code!=='57014'||!enabled)throw error;
      console.log(JSON.stringify({variant:'scoped-jit-off',name:t.name,status:'statement-timeout',ms:Math.round(performance.now()-started)}));
     }
    }finally{
     try{await connection.query('ROLLBACK');}finally{connection.release();}
    }
   }
  }
  await selectVisibilityPlan(false);
  return;
 }
 const queryPool=compareSnapshot?{query:(sql,args)=>runtime.query(useFloor&&sql===bounded&&args[6]===null&&snapshotQueries[args[2]]?snapshotQueries[args[2]]:sql,args)}:
  compareLean?{query:(sql,args)=>useFloor&&sql===general&&!args[1]&&['low','high'].includes(args[2])&&args[3]==null&&args[4]==null&&args[6]==null
  ?runtime.query(leanQuery,[args[0],args[2],args[5]]):runtime.query(sql,args)}:
  overrideQuery?{query:(sql,args)=>runtime.query(useFloor&&sql===bounded?overrideQuery:sql,args)}:
  compareHigh?{query:(sql,args)=>runtime.query(useFloor&&sql===bounded&&args[2]==='high'?candidateSql:sql,args)}:runtime;
 const server=application(queryPool,{broadPricePreview:true,narrowPricePreview:true,
  listingAdmission:catalogAdmission({activeLimit:5,waitingLimit:28,waitMs:1000})});
 try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const cases=new Map();
  const selected=maintenanceTrial||compareSnapshot?[shapes[0],shapes[4]]:compareLean?[
   {name:'unfiltered-high-first',sort:'high',q:'',p:1,bounds:false},
   {name:'unfiltered-low-deep',sort:'low',q:'',p:150,bounds:false},
  ]:compareVisibility?[shapes[0],shapes[4]]:bandNoText?[
   shapes[1],{name:'high-second-without-text',sort:'high',q:'',p:2,bounds:true},
  ]:compareHigh?[
   ...shapes.slice(0,2),
   {name:'high-second-with-text',sort:'high',q:'کتری',p:2,bounds:true},
  ]:shapes;
  for(const {name,sort,q,p,bounds} of selected){
   const args=['benchmark-shop',q,sort,bounds?'800000':null,bounds?'3000000':null,p,null];
   const expected=(await runtime.query(general,args)).rows;
   assert.equal(expected.length,25);
   if(bounds)assert.deepEqual((await runtime.query(bounded,args)).rows,expected);
   if(compareHigh)assert.deepEqual((await runtime.query(candidateSql,args)).rows,expected);
   if(compareSnapshot)assert.deepEqual((await runtime.query(snapshotQueries[sort],args)).rows,expected);
   if(compareLean)assert.deepEqual((await runtime.query(leanQuery,[args[0],sort,p])).rows,expected);
   if(!bounds&&sort==='recent')assert.deepEqual((await runtime.query("SELECT * FROM commerce.public_catalog_recent_page('benchmark-shop',$1)",[p])).rows,expected);
   const options=new URLSearchParams({sort,q,p:String(p),...(bounds?{min:'80000',max:'300000'}:{})});
   cases.set(name,{url:origin+'/shop/benchmark-shop?'+options,expected:expected.slice(0,24).map(x=>x.slug),args,expectedRows:expected});
  }
  async function get(name){
   const {url,expected}=cases.get(name), start=performance.now();
   const res=await fetch(url,{signal:AbortSignal.timeout(8000),redirect:'error'});
   const html=await res.text(), ms=performance.now()-start;
   if(res.status===503){
    assert.equal(res.headers.get('retry-after'),'15');
    assert.match(html,/تلاش دوباره/);
    assert.doesNotMatch(html,/\/products\//);
    return {pass:false,ms};
   }
   assert.equal(res.status,200);
   assert.doesNotMatch(html,/کتری مخفی|\/products\/other-only-/);
   const listed=[...html.matchAll(/href="\/shop\/benchmark-shop\/products\/(own-\d+)"/g)].map(x=>x[1]);
   assert.deepEqual(listed,expected);
   assert.match(html,/rel="next"/);
   return {pass:true,ms};
  }
  if(compareHigh)for(const args of [
   ['benchmark-shop','کتری','high','800000','3000000',20,null],
   ['benchmark-shop','کتری','high','800000','3000000',1,'home'],
   ['benchmark-shop','متن پیدا نمی‌شود','high','800000','3000000',1,null],
   ['benchmark-other','کتری','high','800000','3000000',2,null],
   ['benchmark-shop','کتری','high','1010000','1040000',1,null],
   ['benchmark-shop','','high','2360000','2760000',1,null],
  ])assert.deepEqual((await runtime.query(candidateSql,args)).rows,(await runtime.query(bounded,args)).rows);
  if(compareProof){
   const {rows:[saved]}=await admin.query(`SELECT o.created_at::text AS created,
    (SELECT jsonb_object_agg(k.code,k.cash_irr::text) FROM commerce.skus k
      WHERE k.tenant_id=o.tenant_id AND k.offer_id=o.id AND k.active) AS prices
    FROM commerce.offers o WHERE o.tenant_id=$1 AND o.slug='own-4'`,[tenant]);
   assert.ok(saved.prices['own-4']&&saved.prices['own-4-blue']);
   await admin.query("UPDATE commerce.offers SET created_at='-infinity' WHERE tenant_id=$1 AND slug='own-4'",[tenant]);
   await admin.query("UPDATE commerce.skus SET cash_irr=2990001 WHERE tenant_id=$1 AND active AND code IN ('own-4','own-4-blue')",[tenant]);
   const args=['benchmark-shop','کتری','high','800000','2990001',1,'home'];
   const expected=(await runtime.query(bounded,args)).rows;
   assert.equal(expected[0].slug,'own-4');
   assert.equal(String(expected[0].cash_irr),'2990001');
   assert.deepEqual((await runtime.query(highProof,args)).rows,expected);
   for(const [code,price] of Object.entries(saved.prices))
    await admin.query("UPDATE commerce.skus SET cash_irr=$2 WHERE tenant_id=$1 AND code=$3",[tenant,price,code]);
   await admin.query("UPDATE commerce.offers SET created_at=$2 WHERE tenant_id=$1 AND slug='own-4'",[tenant,saved.created]);
  }
  if(compareBand){
   const floor=String(3000000-Math.floor((3000000-800000)/bandDivider));
   for(const [q,p] of [['',1],['',2],['کتری',1],['کتری',2],['متن پیدا نمی‌شود',1]]){
    const window=(await runtime.query(bounded,['benchmark-shop',q,'high',floor,'3000000',p,null])).rowCount;
    console.log(JSON.stringify({bandProof:q==='متن پیدا نمی‌شود'?'no-match':q?'with-text':'without-text',floor,page:p,window,usesBand:window===25}));
   }
  }
  if(compareSnapshot){
   for(const args of [
    ['benchmark-other','','high','800000','3000000',2,null],
    ['missing-shop','','high','800000','3000000',1,null],
    ['benchmark-shop','پیدا نمی‌شود','low','800000','3000000',1,null],
   ])assert.deepEqual((await runtime.query(snapshotQueries[args[2]],args)).rows,(await runtime.query(bounded,args)).rows);
  }
  const names=[...cases.keys()];
  for(const name of names)assert.equal((await get(name)).pass,true);
  const waves=maintenanceTrial?[...[...names,...names.toReversed()].map(name=>[name,false]),
   ...[...names,...names.toReversed()].map(name=>[name,true])]:
   compareHigh||compareVisibility||compareLean||compareSnapshot?names.flatMap(name=>[false,true,true,false].map(flag=>[name,flag])):
   [...names,...names.toReversed()].map(name=>[name,false]);
  let maintained=false;
  for(const [name,flag] of waves){
   if(maintenanceTrial&&flag&&!maintained){
    await admin.query('VACUUM (ANALYZE) commerce.offers');
    await admin.query('VACUUM (ANALYZE) commerce.skus');
    maintained=true;
   }
   if(compareVisibility)await selectVisibilityPlan(flag);
   if(flag&&overrideQuery){
    const {args,expectedRows}=cases.get(name);
    assert.deepEqual((await runtime.query(overrideQuery,args)).rows,expectedRows);
   }
   useFloor=flag;
   const all=[], loadStart=loadavg()[0];
   for(let wave=0;wave<2;wave++)all.push(...await Promise.all(Array.from({length:25},()=>get(name))));
   const successful=all.filter(x=>x.pass);
   assert.ok(successful.length);
   assert.equal((await get(name)).pass,true);
   console.log(JSON.stringify({name,...(compareSnapshot?{variant:flag?(useSyncSnapshot?'synchronized-ordered-snapshot':'frozen-ordered-snapshot'):'existing'}:maintenanceTrial?{variant:flag?'after-fixture-maintenance':'before-fixture-maintenance'}:compareLean?{variant:flag?'late-display-fields':'existing'}:compareVisibility?{variant:flag?(compareCustom?'custom-request-plan':compareGrouped?'group-once-policy-jit-off':'set-membership-jit-off'):'existing'}:compareHigh?{useFloor,variant:candidateName}:{}),concurrency:25,requested:all.length,successful:successful.length,
    temporary:all.length-successful.length,p95Ms:p95(successful.map(x=>x.ms)),loadStart,loadEnd:loadavg()[0]}));
  }
 if(compareVisibility)await selectVisibilityPlan(false);
 }finally{
  if(server.listening)await new Promise(resolve=>server.close(resolve));
 }
}
