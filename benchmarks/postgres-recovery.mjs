import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { poolFromEnv } from '../src/db.mjs';
import { application } from '../src/server.mjs';

const run=promisify(execFile), root=process.env.COMMERCE_BENCHMARK_CLUSTER;
assert.equal(process.env.COMMERCE_PG_TEST,'1');
assert.match(root??'',/^\/tmp\/commerce-pg\.[A-Za-z0-9]+$/);
assert.equal(await realpath(root),root);
assert.equal(process.env.PGHOST,join(root,'socket'));
assert.equal(process.env.PGDATABASE,'commerce');
const control=join(process.env.PGBIN, 'pg_ctl'), data=join(root,'db');
const admin=new pg.Pool(), warnings=[];
const [tenant,store,offer,sku]=Array.from({length:4},()=>randomUUID());
try{
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Recovery benchmark','active')",[tenant]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'recovery-shop','فروشگاه بازیابی',true)",[store,tenant]);
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
  VALUES($1,$2,$3,'recovery-item','کالای آزمون بازیابی','کالای آزمون بازیابی','published')`,[offer,tenant,store]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
  VALUES($1,$2,$3,$4,'RECOVERY-CHECK','نمونه',160005)`,[sku,tenant,store,offer]);
}finally{await admin.end();}
process.env.PGUSER='commerce_runtime';
const pool=poolFromEnv({warn:event=>warnings.push(event)});
const server=application(pool,{warn:event=>warnings.push(event)});
try{
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const origin='http://127.0.0.1:'+server.address().port;
 const get=async path=>{
  const r=await fetch(origin+path,{redirect:'error',signal:AbortSignal.timeout(7500)});
  return {status:r.status,body:await r.text()};
 };
 const check=async (path,status)=>(assert.equal((await get(path)).status,status));
 await check('/health/live',200);await check('/health/ready',200);
 const before=await get('/shop/recovery-shop/products/recovery-item');
 assert.equal(before.status,200);assert.match(before.body,/کالای آزمون بازیابی/);
 await run(control,['-D',data,'-m','fast','-w','stop'],{timeout:15000});
 await check('/health/live',200);
 await check('/health/ready',503);
 const failure=await get('/shop/recovery-shop/products/recovery-item');
 assert.equal(failure.status,503);
 assert.equal(JSON.parse(failure.body).code,'unavailable');
 assert.doesNotMatch(failure.body,/postgres|connection|socket|ECONN/i);
 await run(control,['-D',data,'-l',join(root,'log'),'-o',"-h '' -k "+join(root,'socket')+' -p 5432','-w','start'],{timeout:15000});
 await check('/health/ready',200);
 assert.deepEqual(await get('/shop/recovery-shop/products/recovery-item'),before);
 assert.ok(warnings.some(x=>JSON.parse(x).event==='request_failed'));
 assert.ok(warnings.some(x=>x==='{"event":"db_idle_connection_lost"}'));
 assert.ok(warnings.every(event=>/^(?:\{"event":"db_idle_connection_lost"\}|\{"event":"request_failed","requestId":"[0-9a-f-]+"\})$/.test(event)));

 console.log(JSON.stringify({liveWhileDown:200,readinessWhileDown:503,storefrontWhileDown:503,
  readinessRecovered:200,sameProductAfterRestart:true,physicalCluster:'disposable-local'}));
}finally{
 if(server.listening)await new Promise(resolve=>server.close(resolve));
 await pool.end();
}
