import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { inspectPriceSort } from './catalog-price-sort-plan.mjs';

export async function inspectPriceVisibilityPolicy({admin,runtime,tenant}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 const suspended=randomUUID(),hiddenStore=randomUUID(),suspendedStore=randomUUID();
 const hiddenOffer=randomUUID(),suspendedOffer=randomUUID();
 const hiddenSku=randomUUID(),suspendedSku=randomUUID();
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Suspended fixture','suspended')",[suspended]);
 await admin.query(`INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES
  ($1,$2,'benchmark-hidden-shop','Hidden fixture',false),($3,$4,'benchmark-suspended-shop','Suspended fixture',true)`,
  [hiddenStore,tenant,suspendedStore,suspended]);
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state) VALUES
  ($1,$2,$3,'hidden-shop-item','Hidden item','hidden item','published'),
  ($4,$5,$6,'suspended-shop-item','Suspended item','suspended item','published')`,
  [hiddenOffer,tenant,hiddenStore,suspendedOffer,suspended,suspendedStore]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr) VALUES
  ($1,$2,$3,$4,'visibility-hidden','Hidden',2500000),($5,$6,$7,$8,'visibility-suspended','Suspended',2500000)`,
  [hiddenSku,tenant,hiddenStore,hiddenOffer,suspendedSku,suspended,suspendedStore,suspendedOffer]);
 await admin.query('ANALYZE commerce.tenants; ANALYZE commerce.stores; ANALYZE commerce.offers; ANALYZE commerce.skus');
 const roles=['commerce_public_reader','commerce_checkout_processor'];
 async function visibility(){
  const connection=await admin.connect();
  try{
   const counts={};
   for(const role of roles){
    await connection.query('BEGIN READ ONLY');await connection.query('SET LOCAL ROLE '+role);
    const {rows}=await connection.query('SELECT id FROM commerce.skus ORDER BY id');
    counts[role]=rows.map(x=>x.id);
    assert.ok(rows.length>5000);
    assert.ok(!counts[role].includes(hiddenSku)&&!counts[role].includes(suspendedSku));
    await connection.query('ROLLBACK');
   }
   return counts;
  }finally{connection.release(true);}
 }
 const original=(await admin.query("SELECT roles::text[] AS roles,cmd,qual FROM pg_policies WHERE schemaname='commerce' AND tablename='skus' AND policyname='sku_public_active'")).rows[0];
 assert.deepEqual(original.roles.toSorted(),roles.toSorted());assert.equal(original.cmd,'SELECT');
 const before=await visibility();
 const diagnoseJit=process.env.COMMERCE_LOAD_SORT_POLICY_JIT_DIAG==='1';
 await inspectPriceSort({admin,runtime,variant:'existing-policy',diagnoseJit});
 if(diagnoseJit)await inspectPriceSort({admin,runtime,variant:'existing-policy',diagnoseJit,jitOff:true});
 // Same active flag, same non-null compound key and same offer RLS, but express the test as set membership.
 await admin.query(`ALTER POLICY sku_public_active ON commerce.skus USING(
  active AND (tenant_id,store_id,offer_id) IN (SELECT o.tenant_id,o.store_id,o.id FROM commerce.offers o)
 )`);
 const policy=(await admin.query("SELECT roles::text[] AS roles,cmd FROM pg_policies WHERE schemaname='commerce' AND tablename='skus' AND policyname='sku_public_active'")).rows[0];
 assert.deepEqual(policy,{roles:original.roles,cmd:original.cmd});
 assert.deepEqual(await visibility(),before);
 assert.equal((await runtime.query('SELECT id FROM commerce.skus WHERE active AND id=$1',[hiddenSku])).rowCount,0);
 console.log(JSON.stringify({sameVisibleIds:Object.fromEntries(roles.map(role=>[role,before[role].length])),hiddenStoreAndSuspendedTenantDenied:true}));
 await inspectPriceSort({admin,runtime,variant:'set-membership-policy',diagnoseJit});
 if(diagnoseJit)await inspectPriceSort({admin,runtime,variant:'set-membership-policy',diagnoseJit,jitOff:true});
}
