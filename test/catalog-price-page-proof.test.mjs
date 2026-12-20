import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { application } from '../src/server.mjs';

test('a cheaper older public offer defeats the narrow price head; hidden prices never enter results',
 {skip:process.env.COMMERCE_PG_TEST!=='1'},async(t)=>{
 const admin=new pg.Pool(), pool=new pg.Pool({user:'commerce_runtime'});
 t.after(async()=>{await pool.end();await admin.end();});
 const [tenant,store,other,otherStore]=Array.from({length:4},()=>randomUUID());
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Proof','active'),($2,'Other proof','active')",[tenant,other]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'proof-catalog','آزمون',true),($3,$4,'proof-other','دیگر',true)",[store,tenant,otherStore,other]);
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state,created_at)
  SELECT gen_random_uuid(),$1,$2,'proof-'||n,'کتری گواه '||n,'کتری گواه '||n,
   CASE WHEN n=142 THEN 'draft' ELSE 'published' END,CASE WHEN n>=141 THEN '-infinity'::timestamptz ELSE now() END
  FROM generate_series(1,142) AS n
  UNION ALL SELECT gen_random_uuid(),$3::uuid,$4::uuid,'not-proof','کتری گواه دیگر','کتری گواه دیگر','published','-infinity'::timestamptz`,
 [tenant,store,other,otherStore]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
  SELECT gen_random_uuid(),tenant_id,store_id,id,slug,'نمونه',CASE WHEN slug='proof-141' THEN 1990 WHEN slug='proof-142' OR slug='not-proof' THEN 1980 ELSE 2000 END
  FROM commerce.offers WHERE tenant_id=ANY($1::uuid[])`,[[tenant,other]]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr,active)
  SELECT gen_random_uuid(),tenant_id,store_id,id,'proof-inactive','پنهان',1980,false
  FROM commerce.offers WHERE tenant_id=$1 AND slug='proof-1'`,[tenant]);
 const current='SELECT * FROM commerce.public_catalog_narrow_low_price($1,$2,$3,$4,$5,$6,$7)';
 const baseline='SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)';
 const params=['proof-catalog','کتری گواه','low','1980','2010',1,null];
 const expected=[];
 for(const page of [1,2,3]){
  const args=[...params];args[5]=page;
  const ordinary=(await pool.query(baseline,args)).rows;
  assert.ok(ordinary.length>=24);
  assert.deepEqual((await pool.query(current,args)).rows,ordinary);
  assert.ok(ordinary.every(row=>row.slug!=='proof-142'&&row.slug!=='not-proof'));
  expected.push(ordinary);
 }
 assert.equal(expected[0][0].slug,'proof-141');
 assert.equal(expected[0][0].cash_irr,'1990');
 const issued=[];
 const record={query:(sql,args)=>{issued.push(sql);return pool.query(sql,args);},connect:()=>pool.connect()};
 const server=application(record,{narrowPricePreview:true});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const path='http://127.0.0.1:'+server.address().port+'/shop/proof-catalog?'+new URLSearchParams({q:'کتری گواه',sort:'low',min:'198',max:'201'});
 const res=await fetch(path);
 assert.equal(res.status,200);
 const html=await res.text();
 assert.match(html,/\/products\/proof-141/);
 assert.doesNotMatch(html,/\/products\/(?:proof-142|not-proof)/);
 assert.ok(issued.includes(current));
});
