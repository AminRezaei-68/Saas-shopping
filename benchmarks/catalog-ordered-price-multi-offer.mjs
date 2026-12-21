import assert from 'node:assert/strict';
import {snapshotQueries} from './catalog-ordered-price-snapshot.mjs';

// This rehearsal must use the parent benchmark's disposable database and roles.
export async function checkMultiOfferReads({admin,runtime,tenant,home}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.equal(process.env.PGDATABASE,'commerce');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 const slugs=['own-7','own-8','own-9','own-10'];
 const tag='آزمون همخوانی چندقلمی';
 const ids=(await admin.query(`UPDATE commerce.offers SET search_title=$4
  WHERE tenant_id=$1 AND store_id=$2 AND slug=ANY($3::text[])
  RETURNING slug,id`,[tenant,home,slugs,tag])).rows;
 assert.deepEqual(ids.map(x=>x.slug).sort(),[...slugs].sort());
 const offers=new Map(ids.map(x=>[x.slug,x.id]));
 const initial=[1000000,1100000,1200000,1300000];
 const firstCommit=[1750000,850000,1200000,1300000];
 const secondCommit=[1750000,850000,1800000,900000];
 let exactReads=0;
 const source='SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)';
 async function expect(c,prices){
  for(const order of ['low','high']){
   const args=['benchmark-shop',tag,order,'800000','3500000',1,null];
   const expected=slugs.map((slug,ix)=>[slug,String(prices[ix])])
    .sort((a,b)=>(order==='low'?1:-1)*(Number(a[1])-Number(b[1])));
   const reference=(await c.query(source,args)).rows;
   const candidate=(await c.query(snapshotQueries[order],args)).rows;
   assert.deepEqual(candidate,reference);
   assert.deepEqual(candidate.map(x=>[x.slug,x.cash_irr]),expected);
   exactReads++;
  }
 }
 async function setPrice(c,ix,price){
  const q=await c.query('UPDATE commerce.skus SET cash_irr=$4 WHERE tenant_id=$1 AND store_id=$2 AND offer_id=$3 AND active',
   [tenant,home,offers.get(slugs[ix]),price]);
  assert.ok(q.rowCount>0);
 }
 const clients=[];
 const take=async pool=>{const c=await pool.connect();clients.push(c);return c;};
 const beginRead=c=>c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 const beginWrite=async c=>{
  await c.query('BEGIN');
  await c.query("SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='5s'");
 };
 try{
  for(const [ix,n] of initial.entries())await setPrice(admin,ix,n);
  const a=await take(admin),b=await take(admin),old=await take(runtime),fresh=await take(runtime);
  await beginRead(old); await expect(old,initial);
  await Promise.all([beginWrite(a),beginWrite(b)]);
  await Promise.all([setPrice(a,0,firstCommit[0]),setPrice(b,2,secondCommit[2])]);
  await beginRead(fresh); await expect(fresh,initial); await fresh.query('COMMIT');
  await Promise.all([setPrice(a,1,firstCommit[1]),setPrice(b,3,secondCommit[3])]);
  await a.query('COMMIT');
  await beginRead(fresh); await expect(fresh,firstCommit); await fresh.query('COMMIT');
  await b.query('ROLLBACK');
  await beginRead(fresh); await expect(fresh,firstCommit); await fresh.query('COMMIT');
  await beginWrite(b); await setPrice(b,2,secondCommit[2]); await setPrice(b,3,secondCommit[3]); await b.query('COMMIT');
  await expect(old,initial); await old.query('COMMIT');
  await beginRead(fresh); await expect(fresh,secondCommit); await fresh.query('COMMIT');
  console.log(JSON.stringify({exactReads,offers:4,overlappingWriters:2,rollbackInvisible:true,pinnedReaderStable:true,freshReaderObservedAtomicBatches:true,fixtureOnly:true}));
 }finally{
  await Promise.allSettled(clients.map(c=>c.query('ROLLBACK').finally(()=>c.release(true))));
 }
}
