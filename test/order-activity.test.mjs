import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { transaction } from '../src/db.mjs';
import { orderActivity, overview, operationsCsv, stockAlerts } from '../src/reporting.mjs';

test('seller activity uses Tehran calendar boundaries and isolates stores with identical product slugs',
 {skip:process.env.COMMERCE_PG_TEST!=='1'},async(t)=>{
 const admin=new pg.Pool(),pool=new pg.Pool({user:'commerce_runtime',max:1});
 t.after(async()=>{await pool.end();await admin.end();});
 const [actor,tenant,store,second]=Array.from({length:4},()=>randomUUID());
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Order activity','active')",[tenant]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'test-activity-a','الف',true),($3,$2,'test-activity-b','ب',true)",[store,tenant,second]);
 await admin.query("INSERT INTO commerce.identities(id,email,password_hash) VALUES($1,'activity-manager@example.test','fixture')",[actor]);
 await admin.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role) VALUES($1,$2,$3,$4,'manager')",[randomUUID(),actor,tenant,store]);
 const read=(id,days)=>orderActivity(pool,{actor,tenant,store:id},days);
 await assert.rejects(read(second,'7'),{status:404});
 const empty=await read(store,'1');
 assert.deepEqual(empty.most,[]);assert.deepEqual(empty.least,[]);assert.equal(empty.orders,'0');
 for(let i=0;i<7;i++){
  const offer=randomUUID(),slug='activity-'+i;
  await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
   VALUES($1,$2,$3,$4,$4,$4,'published')`,[offer,tenant,store,slug]);
  await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
   VALUES($1,$2,$3,$4,$5,'نمونه',5000)`,[randomUUID(),tenant,store,offer,slug]);
 }
 const place=async(id,offset,lines)=>{
  const cart=randomUUID();
  await admin.query(`INSERT INTO commerce.local_cart_receipts(id,tenant_id,store_id,guest_hash,request_id,payload,receipt,expires_at)
   VALUES($1,$2,$3,repeat('1',64),$4,'{}','{"lines":[]}',now()+interval '10 minutes')`,[cart,tenant,id,randomUUID()]);
  await admin.query(`INSERT INTO commerce.local_orders(id,tenant_id,store_id,cart_id,item_snapshot,goods_subtotal_irr,hold_expires_at,created_at)
   VALUES($1,$2,$3,$4,$5,5000,now()+interval '10 minutes',
    (((now() AT TIME ZONE 'Asia/Tehran')::date-6)::timestamp AT TIME ZONE 'Asia/Tehran')+$6::interval)`,
   [randomUUID(),tenant,id,cart,JSON.stringify(lines),offset]);
 };
 const item=(n,quantity)=>({product:'activity-'+n,quantity});
 await place(store,'0 seconds',[item(1,1),item(1,2),item(2,2),item(3,4),item(4,5),item(5,6),item(6,7)]);
 await place(store,'-1 millisecond',[item(2,9)]);
 await place(second,'0 seconds',[item(1,10)]);
 const otherOffer=randomUUID();
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state)
  VALUES($1,$2,$3,'activity-1','دیگر','دیگر','published')`,[otherOffer,tenant,second]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
  VALUES($1,$2,$3,$4,'activity-1','نمونه',5000)`,[randomUUID(),tenant,second,otherOffer]);
 const week=await read(store,'7');
 assert.equal(week.orders,'1');assert.equal(week.units,'27');assert.equal(week.withoutOrders,'1');
 assert.deepEqual(week.most.map(x=>x.units),['7','6','5','4','3']);
 assert.deepEqual(week.least.map(x=>x.units),['2','3','4','5','6']);
 assert.deepEqual(week.daily.map(x=>x.orders),['1','0','0','0','0','0','0']);
 const month=await read(store,'30');
 assert.equal(month.orders,'2');assert.equal(month.units,'36');
 assert.equal(month.most[0].slug,'activity-2');
 assert.equal((await read(store,'1')).units,'0');

 await t.test('staff reads respect role, store, tenant and revocation on a reused connection',async()=>{
  // Deliberately omit WHERE: filtering must come from the runtime RLS policies.
  const check=async(scope,products,orders)=>transaction(pool,scope,async c=>{
   for(const table of ['offers','skus','local_orders']){
    const {rows}=await c.query(`SELECT store_id FROM commerce.${table}`);
    const expected=table==='local_orders'?orders:products;
    assert.deepEqual(rows.map(row=>row.store_id).sort(),[...expected].sort(),table);
   }
  });
  const first=Array(7).fill(store),both=[...first,second],allOrders=[store,store,second];
  await check({actor,tenant},first,[store,store]);
  await check({actor,tenant,store:second},[],[]);
  await check({actor,tenant:randomUUID(),store},[],[]);
  await check(null,[],[]);
  // The dashboard summary, SKU detail and both export paths have different access rules.
  const checkReports=async(scope,mode)=>{
   const denied={status:404,code:'missing'};
   if(mode==='none')await assert.rejects(overview(pool,scope),denied);
   else{
    const stats=await overview(pool,scope);
    assert.equal(stats.canExportCatalog,mode==='full');
    assert.equal(stats.operations.orders.total,scope.store===store?'2':'1');
    if(mode==='summary'){
     assert.equal(stats.operations.returns,null);
     assert.throws(()=>operationsCsv(stats),denied);
    }
    else assert.ok(operationsCsv(stats).length>0);
   }
   for(const file of [false,true]){
    const report=stockAlerts(pool,scope,'empty','1',file);
    if(mode!=='full')await assert.rejects(report,denied);
    else if(file)assert.ok((await report).length>0);
    else assert.equal((await report).filter,'empty');
   }
  };
  const other={actor,tenant,store:second};
  await checkReports(other,'none');
  await checkReports({actor,tenant,store},'full');
  await checkReports({actor,tenant:randomUUID(),store},'none');
  const membership=randomUUID();
  await admin.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role) VALUES($1,$2,$3,$4,'inventory')",
   [membership,actor,tenant,second]);
  for(const role of ['inventory','support','content','sales','finance']){
   await admin.query("UPDATE commerce.memberships SET role=$1 WHERE id=$2",[role,membership]);
   const allowed=['sales','finance'].includes(role);
   await checkReports(other,allowed?'summary':'none');
   await check({actor,tenant},both,allowed?allOrders:[store,store]);
   await check({actor,tenant,store:second},[second],allowed?[second]:[]);
   await assert.rejects(read(second,'7'),{status:404});
  }
  await admin.query("UPDATE commerce.memberships SET role='owner',store_id=NULL WHERE id=$1",[membership]);
  await check({actor,tenant},both,allOrders);
  await check({actor,tenant,store:second},[second],[second]);
  assert.equal((await read(second,'7')).units,'10');
  await checkReports(other,'full');
  await admin.query('UPDATE commerce.memberships SET active=false WHERE id=$1',[membership]);
  await check({actor,tenant},first,[store,store]);
  await assert.rejects(read(second,'7'),{status:404});
  await checkReports(other,'none');
  await check(null,[],[]);
 });
});
