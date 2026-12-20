import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash,randomUUID } from 'node:crypto';
import { mkdir,readFile,realpath,rename,stat,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import sharp from 'sharp';
import { attachImage } from '../src/media.mjs';
import { application } from '../src/server.mjs';

const run=promisify(execFile), root=process.env.COMMERCE_BENCHMARK_CLUSTER;
assert.equal(process.env.COMMERCE_PG_TEST,'1');
assert.match(root??'',/^\/tmp\/commerce-pg\.[A-Za-z0-9]+$/);
assert.equal(await realpath(root),root);
assert.equal(process.env.PGHOST,join(root,'socket'));
assert.equal(process.env.PGDATABASE,'commerce');
const original=join(root,'media-source'),backup=join(root,'media-backup'),restored=join(root,'media-restored');
const database='commerce_media_restore',dump=join(root,'media.dump');
const admin=new pg.Pool(),runtime=new pg.Pool({user:'commerce_runtime'});
const [tenant,store,published,draft,owner]=Array.from({length:5},()=>randomUUID());
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
let restoredPool,server,browser;
try{
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Media recovery','active')",[tenant]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'media-recovery-shop','فروشگاه عکس بازیابی',true)",[store,tenant]);
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
  VALUES($1,$3,$4,'media-lamp','چراغ بازیابی','چراغ بازیابی','published'),
   ($2,$3,$4,'private-draft','چراغ خصوصی','چراغ خصوصی','draft')`,[published,draft,tenant,store]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
  VALUES(gen_random_uuid(),$1,$2,$3,'RESTORE-IMAGE','نمونه',720000)`,[tenant,store,published]);
 await admin.query("INSERT INTO commerce.identities(id,email,password_hash) VALUES($1,'fixture-media-recovery@example.test','unused-benchmark-identity')",[owner]);
 await admin.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,role) VALUES(gen_random_uuid(),$1,$2,'owner')",[owner,tenant]);
 const png=await sharp({create:{width:24,height:24,channels:3,background:'#253b34'}}).png().toBuffer();
 const scope={actor:owner,tenant,store};
 const saved=await attachImage(runtime,original,{...scope,offer:published},png,'image/png','چراغ نمونهٔ بازیابی');
 const hidden=await attachImage(runtime,original,{...scope,offer:draft},png,'image/png','شرح خصوصی نمونه');
 assert.notEqual(saved.id,hidden.id);
 const {rows:blobs}=await admin.query('SELECT digest,bytes FROM commerce.product_blobs');
 assert.equal(blobs.length,1);
 const {digest,bytes}=blobs[0];
 assert.match(digest,/^[a-f0-9]{64}$/);
 const shard=digest.slice(0,2),name=digest+'.webp';
 const canonical=await readFile(join(original,shard,name));
 assert.equal(sha(canonical),digest);assert.equal(canonical.length,bytes);
 for(const place of [backup,restored]){
  await mkdir(join(place,shard),{recursive:true,mode:0o700});
 }
 await writeFile(join(backup,shard,name),canonical,{flag:'wx',mode:0o600});
 const back=await readFile(join(backup,shard,name));
 assert.equal(sha(back),digest);
 await writeFile(join(restored,shard,name),back,{flag:'wx',mode:0o600});
 assert.equal((await stat(join(restored,shard,name))).mode&0o077,0);
 await run(join(process.env.PGBIN,'pg_dump'),['-Fc','-f',dump,'commerce'],{timeout:30000});
 await admin.query('CREATE DATABASE commerce_media_restore');
 await run(join(process.env.PGBIN,'pg_restore'),['-d',database,'--exit-on-error',dump],{timeout:30000});
 const restoreAdmin=new pg.Pool({database});
 try{
  const actual=(await restoreAdmin.query(`SELECT
   (SELECT count(*)::int FROM commerce.product_blobs) AS blobs,
   (SELECT count(*)::int FROM commerce.product_media) AS references`)).rows[0];
  assert.deepEqual(actual,{blobs:1,references:2});
 }finally{await restoreAdmin.end();}
 restoredPool=new pg.Pool({database,user:'commerce_runtime'});
 await assert.rejects(restoredPool.query('SELECT blob_digest FROM commerce.product_media'),{code:'42501'});
 server=application(restoredPool,{mediaRoot:restored});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const origin='http://127.0.0.1:'+server.address().port;
 const product='/shop/media-recovery-shop/products/media-lamp',path=product+'/media/'+saved.id;
 const get=(route)=>fetch(origin+route,{redirect:'error',signal:AbortSignal.timeout(7000)});
 const ok=await get(path);assert.equal(ok.status,200);
 assert.equal(ok.headers.get('content-type'),'image/webp');
 assert.equal(sha(Buffer.from(await ok.arrayBuffer())),digest);
 assert.equal((await get('/shop/media-recovery-shop/products/private-draft/media/'+hidden.id)).status,404);
 assert.equal((await get(product+'/media/'+hidden.id)).status,404);
 const file=join(restored,shard,name);
 await rename(file,file+'.hold');
 assert.equal((await get(path)).status,404);
 await rename(file+'.hold',file);
 if(process.env.COMMERCE_BROWSER_TEST==='1'){
  const {chromium}=await import('playwright-core');browser=await chromium.launch();
  const page=await browser.newPage({viewport:{width:390,height:844}});
  await page.goto(origin+product);
  const image=page.getByRole('img',{name:'چراغ نمونهٔ بازیابی',exact:true});
  await image.waitFor();
  assert.equal(await image.evaluate(x=>x.complete&&x.naturalWidth===24),true);
  assert.doesNotMatch(await page.locator('main').textContent(),/شرح خصوصی نمونه/);
 }
 console.log(JSON.stringify({restoredBlobs:1,restoredReferences:2,publicImageRestored:true,privateImageHidden:true,
  missingBlobReturns404:true,mobileImageLoaded:Boolean(browser),separateDatabase:true}));
}finally{
 if(browser)await browser.close();
 if(server?.listening)await new Promise(resolve=>server.close(resolve));
 if(restoredPool)await restoredPool.end();
 await runtime.end();await admin.end();
}
