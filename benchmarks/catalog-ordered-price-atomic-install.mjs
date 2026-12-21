import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';
import {installOrderedPriceSnapshot,snapshotQueries} from './catalog-ordered-price-snapshot.mjs';

export async function checkAtomicPriceSnapshotInstall({admin,runtime}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.equal(process.env.PGDATABASE,'commerce');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 const source='SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)';
 const inputs=[
  ['benchmark-shop','','high','800000','3500000',1,null],
  ['benchmark-shop','','low','800000','3500000',150,null],
 ];
 async function boundedRead(args,timeout='3s'){
  const c=await runtime.connect();
  try{
   await c.query('BEGIN READ ONLY');
   await c.query("SELECT set_config('statement_timeout',$1,true)",[timeout]);
   return (await c.query(source,args)).rows;
  }finally{
   try{await c.query('ROLLBACK');}finally{c.release(true);}
  }
 }
 const current=async()=>Promise.all(inputs.map(args=>boundedRead(args)));
 const baseline=await current();
 assert.ok(baseline.every(rows=>rows.length===25));
 const syncFile=(await readFile(new URL('./catalog-ordered-price-sync.sql',import.meta.url),'utf8')).trimEnd();
 // The standalone benchmark script owns transaction boundaries; merge only
 // its body into the same client transaction as bootstrap and backfill here.
 assert.equal(syncFile.match(/^BEGIN;$/gm)?.length,1);
 assert.equal(syncFile.match(/^COMMIT;$/gm)?.length,1);
 assert.ok(syncFile.endsWith('\nCOMMIT;'));
 const syncBody=syncFile.replace(/^BEGIN;$/m,'').slice(0,-'COMMIT;'.length);
 const remove=await readFile(new URL('./catalog-ordered-price-remove.sql',import.meta.url),'utf8');

 const visibility=async()=> (await admin.query(`SELECT
  to_regclass('commerce.benchmark_ordered_prices') IS NOT NULL AS projection,
  to_regprocedure('commerce.benchmark_snapshot_price_low(text,text,text,bigint,bigint,integer,text)') IS NOT NULL AS low,
  to_regprocedure('commerce.benchmark_snapshot_price_high(text,text,text,bigint,bigint,integer,text)') IS NOT NULL AS high,
  to_regprocedure('commerce.benchmark_snapshot_categories(text)') IS NOT NULL AS categories,
  to_regprocedure('commerce.benchmark_snapshot_refresh(uuid,uuid,uuid)') IS NOT NULL AS writer,
  EXISTS(SELECT 1 FROM pg_roles WHERE rolname='commerce_benchmark_snapshot_writer') AS role,
  (SELECT count(*)::int FROM pg_trigger WHERE tgrelid IN ('commerce.offers'::regclass,'commerce.skus'::regclass)
    AND tgname IN ('bench_snapshot_sku_change','bench_snapshot_offer_change')) AS triggers,
  has_schema_privilege('commerce_public_reader','commerce','CREATE') AS reader_create`)).rows[0];
 const neutral={projection:false,low:false,high:false,categories:false,writer:false,role:false,triggers:0,reader_create:false};
 async function referenceIsClean(){
  assert.deepEqual(await visibility(),neutral);
  assert.deepEqual(await current(),baseline);
 }
 async function transaction(fn){
  const c=await admin.connect();
  try{
   await c.query('BEGIN');
   await c.query("SET LOCAL lock_timeout='500ms'; SET LOCAL statement_timeout='15s'");
   await fn(c);
   await c.query('COMMIT');
  }catch(err){
   await c.query('ROLLBACK');
   throw err;
  }finally{c.release(true);}
 }
 async function install(beforeCommit=async()=>{}){
  await transaction(async c=>{
   // Block writes during fixture backfill. Later policy DDL may also
   // block readers until the transaction ends; the test measures that.
   await c.query('LOCK TABLE commerce.offers, commerce.skus IN SHARE ROW EXCLUSIVE MODE');
   await installOrderedPriceSnapshot(c,{deferVacuum:true});
   await c.query(syncBody);
   await beforeCommit(c);
  });
 }
 await referenceIsClean();
 if(process.env.COMMERCE_LOAD_SORT_SYNC_STAGED_INSTALL==='1'){
  // Keep the source-policy DDL window separate from the expensive work.
  // Parse only this repository-owned, fixed SQL fixture. Fail if its layout drifts.
  const sourcePattern=/^(CREATE ROLE |GRANT USAGE,CREATE ON SCHEMA |GRANT SELECT\(id,tenant_id|GRANT SELECT\(tenant_id,store_id|CREATE POLICY bench_snapshot_(offer|sku)_source )/;
  const lines=syncBody.split('\n');
  const sourceSteps=lines.filter(line=>sourcePattern.test(line));
  assert.equal(sourceSteps.length,6);
  const deferTemporaryCreate=line=>line.replace('USAGE,CREATE','USAGE');
  const setup=sourceSteps.map(deferTemporaryCreate).join('\n');
  const finish=lines.filter(line=>!sourcePattern.test(line)).join('\n');
  const stageLock='LOCK TABLE commerce.offers, commerce.skus IN ACCESS EXCLUSIVE MODE NOWAIT';
  const baseLock='LOCK TABLE commerce.offers, commerce.skus IN SHARE ROW EXCLUSIVE MODE';
  async function prepare(){
   await transaction(async c=>{
    await c.query(stageLock);
    await c.query(setup);
   });
  }
  const holding=await admin.connect();
  try{
   await holding.query('BEGIN');
   await holding.query('LOCK TABLE commerce.offers IN ACCESS SHARE MODE');
   await assert.rejects(prepare(),{code:'55P03'});
   await referenceIsClean();
  }finally{
   try{await holding.query('ROLLBACK');}finally{holding.release(true);}
  }
  const t=performance.now();
  await prepare();
  const prepareMs=Number((performance.now()-t).toFixed(1));
  assert.deepEqual(await visibility(),{...neutral,role:true});
  assert.deepEqual(await current(),baseline);
  const prepared=(await admin.query(`SELECT NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
   AND NOT has_schema_privilege(oid,'commerce','CREATE') AS restricted
   FROM pg_roles WHERE rolname='commerce_benchmark_snapshot_writer'`)).rows[0];
  assert.equal(prepared.restricted,true);
  async function complete(abort){
   await transaction(async c=>{
    await c.query(baseLock);
    await c.query('GRANT CREATE ON SCHEMA commerce TO commerce_benchmark_snapshot_writer');
    await installOrderedPriceSnapshot(c,{deferVacuum:true});
    await c.query(finish);
    assert.deepEqual(await visibility(),{...neutral,role:true});
    assert.deepEqual(await current(),baseline);
    if(abort)await c.query('SELECT 1/0');
   });
  }
  await assert.rejects(complete(true),{code:'22012'});
  assert.deepEqual(await visibility(),{...neutral,role:true});
  assert.deepEqual(await current(),baseline);
  // Cancel cleanly even if backfill never committed. Only the exact
  // source-side inverse is valid here: no projection objects exist to drop.
  const sourceCleanup=remove.split('\n').filter(line=>
   /^(DROP POLICY bench_snapshot_(offer|sku)_source |REVOKE SELECT\(id,tenant_id|REVOKE SELECT\(tenant_id,store_id|REVOKE USAGE ON SCHEMA |DROP ROLE commerce_benchmark_snapshot_writer;)/.test(line));
  assert.equal(sourceCleanup.length,6);
  await transaction(async c=>{
   await c.query(stageLock);
   await c.query(sourceCleanup.join('\n'));
  });
  await referenceIsClean();
  await prepare();
  await complete(false);
  for(const [ix,args] of inputs.entries()){
   assert.deepEqual((await runtime.query(snapshotQueries[args[2]],args)).rows,baseline[ix]);
  }
  await assert.rejects(runtime.query('SELECT * FROM commerce.benchmark_ordered_prices'),{code:'42501'});
  const settled=(await admin.query(`SELECT NOT has_schema_privilege(oid,'commerce','CREATE') AS restricted
   FROM pg_roles WHERE rolname='commerce_benchmark_snapshot_writer'`)).rows[0];
  assert.equal(settled.restricted,true);
  const r=performance.now();
  await transaction(async c=>{await c.query(stageLock);await c.query(remove);});
  const teardownMs=Number((performance.now()-r).toFixed(1));
  await referenceIsClean();
  console.log(JSON.stringify({activeReaderRefusedShortStage:true,preparationTotalMs:prepareMs,teardownTotalMs:teardownMs,
   preparedRoleRestricted:true,referencePagesDuringBackfillTransaction:4,failedBackfillPreservedReference:true,preparedOnlyCancellationClean:true,reprepareWorked:true,
   matchingCandidatePages:2,directProjectionReadDenied:true,teardownClean:true,fixtureOnly:true}));
  return;
 }
 const blocking=await admin.connect();
 try{
  await blocking.query('BEGIN');
  await blocking.query('LOCK TABLE commerce.skus IN ROW EXCLUSIVE MODE');
  await assert.rejects(install(),{code:'55P03'});
  await referenceIsClean();
 }finally{
  try{await blocking.query('ROLLBACK');}finally{blocking.release(true);}
 }

 await assert.rejects(install(async c=>{
  assert.equal((await c.query("SELECT to_regclass('commerce.benchmark_ordered_prices') IS NOT NULL AS exists")).rows[0].exists,true);
  assert.deepEqual(await visibility(),neutral);
  // Source policy DDL holds a strong lock. A bounded reference read
  // times out during that discrete step, then recovers after rollback.
  await assert.rejects(boundedRead(inputs[0],'500ms'),{code:'57014'});
  await c.query('SELECT 1/0'); // Fixture-only deterministic aborted install.
 }),{code:'22012'});
 await referenceIsClean();

 await install(async()=>assert.deepEqual(await visibility(),neutral));
 const active=await visibility();
 assert.deepEqual(active,{...neutral,projection:true,low:true,high:true,categories:true,writer:true,role:true,triggers:2});
 for(const [ix,args] of inputs.entries()){
  assert.deepEqual((await runtime.query(snapshotQueries[args[2]],args)).rows,baseline[ix]);
 }
 await transaction(c=>c.query(remove));
 await referenceIsClean();
 console.log(JSON.stringify({lockConflictAborted:true,failedInstallLeftNoArtifacts:true,uncommittedInstallInvisible:true,
  readerLockObservedAndRecovered:true,publicReferenceUnchangedAfterRollbackAndTeardown:true,exactCandidatePages:2,teardownClean:true,fixtureOnly:true}));
}
