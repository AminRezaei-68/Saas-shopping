import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { orderActivity } from '../src/reporting.mjs';

assert.equal(process.env.COMMERCE_PG_TEST,'1','Run only through the disposable database script');
assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
assert.equal(process.env.PGDATABASE,'commerce');
const admin=new pg.Pool(),pool=new pg.Pool({user:'commerce_runtime'});
try{
 const [actor,tenant,store,second]=Array.from({length:4},()=>randomUUID());
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Order activity','active')",[tenant]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'test-activity-a','الف',true),($3,$2,'test-activity-b','ب',true)",[store,tenant,second]);
 await admin.query("INSERT INTO commerce.identities(id,email,password_hash) VALUES($1,'activity-manager@example.test','fixture')",[actor]);
 await admin.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role) VALUES($1,$2,$3,$4,'manager')",[randomUUID(),actor,tenant,store]);
 const read=(id,days)=>orderActivity(pool,{actor,tenant,store:id},days);
 await assert.rejects(read(second,'7'),{status:404});
 const empty=await read(store,'1');
 assert.deepEqual(empty.most,[]);assert.deepEqual(empty.least,[]);assert.equal(empty.orders,'0');

 const args=[tenant,store];
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
  SELECT gen_random_uuid(),$1,$2,'test-'||n,'کالا '||n,'کالا '||n,'published' FROM generate_series(1,5000) n`,args);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
  SELECT gen_random_uuid(),$1,$2,id,slug,'نمونه',5000 FROM commerce.offers WHERE tenant_id=$1 AND store_id=$2`,args);
 await admin.query(`INSERT INTO commerce.local_cart_receipts(id,tenant_id,store_id,guest_hash,request_id,payload,receipt,expires_at)
  SELECT gen_random_uuid(),$1,$2,repeat('1',64),gen_random_uuid(),'{}','{"lines":[]}',now()+interval '10 minutes' FROM generate_series(1,5000)`,args);
 await admin.query(`INSERT INTO commerce.local_orders(id,tenant_id,store_id,cart_id,item_snapshot,goods_subtotal_irr,hold_expires_at,created_at)
  SELECT gen_random_uuid(),$1,$2,id,jsonb_build_array(jsonb_build_object('product','test-'||(row_number() over ()%2500+1),'quantity',2)),10000,now()+interval '10 minutes',now()-interval '2 hours'
  FROM commerce.local_cart_receipts WHERE tenant_id=$1 AND store_id=$2`,args);
 await admin.query('ANALYZE commerce.offers; ANALYZE commerce.skus; ANALYZE commerce.local_orders');
 const times=[];
 for(let n=0;n<11;n++){
  const start=performance.now(),data=await read(store,'30');
  assert.equal(data.orders,'5000');assert.equal(data.units,'10000');assert.equal(data.withoutOrders,'2500');
  if(n)times.push(Math.round(performance.now()-start));
 }
 console.log('10 warm sequential reads ms',times.sort((a,b)=>a-b));
}finally{await pool.end();await admin.end();}
