import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { installOrderedPriceSnapshot,snapshotQueries } from './catalog-ordered-price-snapshot.mjs';

export async function checkOrderedPriceSync({admin,runtime,tenant}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 const removal=process.env.COMMERCE_LOAD_SORT_SYNC_SNAPSHOT_REMOVAL==='1';
 const sourceBoundary=async()=>({
  policies:(await admin.query(`SELECT tablename,policyname,roles,cmd,qual,with_check FROM pg_policies
   WHERE schemaname='commerce' AND tablename IN ('offers','skus') ORDER BY tablename,policyname`)).rows,
  columnACL:(await admin.query(`SELECT c.relname,a.attname,a.attacl::text AS acl
   FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
   WHERE a.attrelid IN ('commerce.offers'::regclass,'commerce.skus'::regclass)
    AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attnum`)).rows,
  schemaCreate:(await admin.query(`SELECT has_schema_privilege('commerce_public_reader','commerce','CREATE') AS reader,
   has_schema_privilege('commerce_runtime','commerce','CREATE') AS runtime`)).rows,
 });
 const beforeBoundary=removal?await sourceBoundary():null;
 await installOrderedPriceSnapshot(admin);
 await admin.query(await readFile(new URL('./catalog-ordered-price-sync.sql',import.meta.url),'utf8'));
 const cases=[
  ['benchmark-shop','کتری','high','800000','3500000',1,null],
  ['benchmark-shop','','low','800000','3500000',150,null],
  ['benchmark-other','','high','800000','3500000',1,null],
 ];
 async function compare(){
  for(const args of cases){
   const expected=(await runtime.query('SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)',args)).rows;
   assert.deepEqual((await runtime.query(snapshotQueries[args[2]],args)).rows,expected);
  }
 }
 const {rows:[focus]}=await admin.query("SELECT id,store_id FROM commerce.offers WHERE tenant_id=$1 AND slug='own-4'",[tenant]);
 assert.ok(focus);
 const home=focus.store_id;
 const pair=async connection=>(await connection.query(`
  SELECT (SELECT min(cash_irr)::text FROM commerce.skus WHERE tenant_id=$1 AND store_id=$2 AND offer_id=$3 AND active) AS current,
   (SELECT cash_irr::text FROM commerce.benchmark_ordered_prices WHERE tenant_id=$1 AND store_id=$2 AND offer_id=$3) AS recorded
 `,[tenant,home,focus.id])).rows[0];
 const initial=await pair(admin);
 assert.equal(initial.recorded,initial.current);
 assert.ok(initial.current);
 await compare();
 const first=await admin.connect(),second=await admin.connect();
 try{
  await first.query('BEGIN');await second.query('BEGIN');
  await first.query("UPDATE commerce.skus SET cash_irr=2500000 WHERE tenant_id=$1 AND store_id=$2 AND code='own-4'",[tenant,home]);
  assert.deepEqual(await pair(admin),initial);
  let done=false;
  const pending=second.query("UPDATE commerce.skus SET cash_irr=2700000 WHERE tenant_id=$1 AND store_id=$2 AND code='own-4-blue'",[tenant,home])
   .then(()=>{done=true;});
  pending.catch(()=>{});
  await delay(40);assert.equal(done,false);
  await first.query('COMMIT');await pending;
  assert.deepEqual(await pair(second),{current:'2500000',recorded:'2500000'});
  await second.query('COMMIT');
  assert.deepEqual(await pair(admin),{current:'2500000',recorded:'2500000'});
  await compare();

  await first.query('BEGIN');
  await first.query('UPDATE commerce.skus SET active=false WHERE tenant_id=$1 AND store_id=$2 AND offer_id=$3',[tenant,home,focus.id]);
  assert.deepEqual(await pair(first),{current:null,recorded:null});
  assert.deepEqual(await pair(admin),{current:'2500000',recorded:'2500000'});
  await first.query('ROLLBACK');
  assert.deepEqual(await pair(admin),{current:'2500000',recorded:'2500000'});

  await admin.query("UPDATE commerce.offers SET state='draft' WHERE id=$1",[focus.id]);
  assert.deepEqual(await pair(admin),{current:'2500000',recorded:null});
  await compare();
  await admin.query("UPDATE commerce.offers SET state='published',search_title='کتری عنوان تازه آزمایش' WHERE id=$1",[focus.id]);
  assert.deepEqual(await pair(admin),{current:'2500000',recorded:'2500000'});
  const renamed=['benchmark-shop','عنوان تازه آزمایش','high','800000','3500000',1,null];
  const found=(await runtime.query(snapshotQueries.high,renamed)).rows;
  assert.deepEqual(found,(await runtime.query('SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)',renamed)).rows);
  assert.deepEqual(found.map(x=>x.slug),['own-4']);
  if(process.env.COMMERCE_LOAD_SORT_SYNC_SNAPSHOT_READER_FENCE==='1'){
   const observer=await runtime.connect();
   const precise=async(c,args)=>{
    const source=(await c.query('SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)',args)).rows;
    assert.deepEqual((await c.query(snapshotQueries[args[2]],args)).rows,source);
    return source;
   };
   const after=['benchmark-shop','عنوان همزمان نمونه','high','800000','3500000',1,null];
   try{
    await observer.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    assert.deepEqual((await precise(observer,renamed)).map(x=>[x.slug,x.cash_irr]),[['own-4','2500000']]);
    await first.query('BEGIN');
    await first.query("UPDATE commerce.skus SET cash_irr=2350000 WHERE tenant_id=$1 AND store_id=$2 AND code='own-4'",[tenant,home]);
    await first.query("UPDATE commerce.offers SET search_title='کتری عنوان همزمان نمونه' WHERE id=$1",[focus.id]);
    assert.deepEqual((await precise(observer,renamed)).map(x=>[x.slug,x.cash_irr]),[['own-4','2500000']]);
    assert.deepEqual(await precise(observer,after),[]);
    await first.query('COMMIT');
    // An already open read remains consistent; a fresh request sees both edits together.
    assert.deepEqual((await precise(observer,renamed)).map(x=>[x.slug,x.cash_irr]),[['own-4','2500000']]);
    assert.deepEqual(await precise(observer,after),[]);
    await observer.query('COMMIT');
    assert.deepEqual(await precise(observer,renamed),[]);
    assert.deepEqual((await precise(observer,after)).map(x=>[x.slug,x.cash_irr]),[['own-4','2350000']]);
    await first.query('BEGIN');
    await first.query("UPDATE commerce.skus SET cash_irr=2500000 WHERE tenant_id=$1 AND store_id=$2 AND code='own-4'",[tenant,home]);
    await first.query("UPDATE commerce.offers SET search_title='کتری عنوان تازه آزمایش' WHERE id=$1",[focus.id]);
    await first.query('COMMIT');
    console.log(JSON.stringify({readerSnapshotConsistent:true,freshReaderObservedPriceAndTitleTogether:true}));
   }finally{
    try{await observer.query('ROLLBACK');}finally{observer.release();}
   }
  }
  if(process.env.COMMERCE_LOAD_SORT_SYNC_SNAPSHOT_MULTI_OFFER==='1'){
   const {checkMultiOfferReads}=await import('./catalog-ordered-price-multi-offer.mjs');
   await checkMultiOfferReads({admin,runtime,tenant,home});
  }
  await admin.query('UPDATE commerce.stores SET published=false WHERE id=$1',[home]);
  assert.deepEqual((await runtime.query(snapshotQueries.high,renamed)).rows,[]);
  assert.equal((await pair(admin)).recorded,'2500000');
  await admin.query('UPDATE commerce.stores SET published=true WHERE id=$1',[home]);
  await compare();
  const categoryRead=async()=>{
   const scope=['benchmark-shop'];
   const projected=(await runtime.query('SELECT * FROM commerce.benchmark_snapshot_categories($1)',scope)).rows;
   const original=(await runtime.query('SELECT * FROM commerce.public_shop_categories($1)',scope)).rows;
   assert.deepEqual(projected,original);
   return projected;
  };
  await categoryRead();
  const category=(await admin.query(`INSERT INTO commerce.categories(id,parent_id,slug,label)
   SELECT gen_random_uuid(),id,'benchmark-new-leaf','زیر‌دستهٔ ساختگی تازه'
   FROM commerce.categories WHERE slug='kitchen-appliances' RETURNING id`)).rows[0];
  assert.ok(category);
  await admin.query('UPDATE commerce.offers SET category_id=$1 WHERE id=$2',[category.id,focus.id]);
  assert.ok((await categoryRead()).some(x=>x.slug==='benchmark-new-leaf'&&x.parent_slug==='kitchen-appliances'));
  await admin.query('UPDATE commerce.skus SET active=false WHERE offer_id=$1',[focus.id]);
  assert.ok(!(await categoryRead()).some(x=>x.slug==='benchmark-new-leaf'));
  await admin.query('UPDATE commerce.stores SET published=false WHERE id=$1',[home]);
  assert.deepEqual(await categoryRead(),[]);
  await admin.query('UPDATE commerce.stores SET published=true WHERE id=$1',[home]);
  await categoryRead();
  console.log(JSON.stringify({categoryAncestryMatched:true,categoryVisibilityFromActiveVariants:true}));
  await assert.rejects(runtime.query('SELECT * FROM commerce.benchmark_ordered_prices'),{code:'42501'});
  if(removal){
   const source='SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)';
   const baseline=[];
   for(const args of cases)baseline.push((await runtime.query(source,args)).rows);
   await first.query('BEGIN');
   await first.query(await readFile(new URL('./catalog-ordered-price-remove.sql',import.meta.url),'utf8'));
   await first.query('COMMIT');
   for(let ix=0;ix<cases.length;ix++)assert.deepEqual((await runtime.query(source,cases[ix])).rows,baseline[ix]);
   await admin.query("UPDATE commerce.skus SET active=true,cash_irr=2450000 WHERE tenant_id=$1 AND store_id=$2 AND code='own-4'",[tenant,home]);
   const rows=(await runtime.query(source,renamed)).rows;
   assert.deepEqual(rows.map(x=>[x.slug,x.cash_irr]),[['own-4','2450000']]);
   const removed=(await admin.query("SELECT to_regclass('commerce.benchmark_ordered_prices') IS NULL AS gone")).rows[0];
   assert.equal(removed.gone,true);
   assert.equal((await admin.query(`SELECT NOT EXISTS(SELECT 1 FROM pg_roles WHERE
    rolname='commerce_benchmark_snapshot_writer') AS gone`)).rows[0].gone,true);
   assert.deepEqual(await sourceBoundary(),beforeBoundary);
   console.log(JSON.stringify({projectionRemoved:true,temporaryRoleRemoved:true,sourcePrivilegesRestored:true,referenceUnchanged:true,regularSkuWriteStillWorks:true}));
  }

  console.log(JSON.stringify({concurrentSkuChanges:true,rolledBackUncommittedDeactivation:true,offerPublication:true,
   changedSearchTitle:true,hiddenStoreDenied:true,storeReopened:true,directProjectionReadDenied:true,fixtureOnly:true}));
 }finally{
  try{await first.query('ROLLBACK');await second.query('ROLLBACK');}finally{first.release(true);second.release(true);}
 }
}
