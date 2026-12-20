import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { application } from '../src/server.mjs';
import { subscriptionOverview } from '../src/subscription.mjs';
import { transaction } from '../src/db.mjs';
import { hashPassword } from '../src/security.mjs';

test('versioned subscription, expiry, cancellation and scoped seller HTTP', {skip:process.env.COMMERCE_PG_TEST!=='1'},async(t)=>{
 const admin=new pg.Pool(), pool=new pg.Pool({user:'commerce_runtime'});
 let op;
 t.after(async()=>{op?.release(true);await pool.end();await admin.end()});
 const a=randomUUID(), b=randomUUID(), extra=randomUUID(), shop=randomUUID(), owner=randomUUID(), staff=randomUUID();
 const manager=randomUUID(), storeManager=randomUUID(), disabled=randomUUID(), former=randomUUID(), outsider=randomUUID();
 const old=randomUUID(), upgrade=randomUUID(), trial=randomUUID(), past=randomUUID(), next=randomUUID(), future=randomUUID();
 const pass='Local subscription fixture 1277', hash=await hashPassword(pass);
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Subscription A','active'),($2,'Subscription B','active'),($3,'Subscription C','active')",[a,b,extra]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label) VALUES($1,$2,'test-billing-shop','فروشگاه آزمایشی')",[shop,a]);
 const secondShop=randomUUID(),otherShop=randomUUID();
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'billing-second-shop','فروشگاه دوم',false),($3,$4,'billing-other-shop','فروشگاه دیگر',true)",[secondShop,a,otherShop,b]);
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state) VALUES
  (gen_random_uuid(),$1,$2,'billing-item-draft','draft','draft','draft'),
  (gen_random_uuid(),$1,$3,'billing-item-live','live','live','published'),
  (gen_random_uuid(),$1,$3,'billing-item-old','old','old','archived'),
  (gen_random_uuid(),$4,$5,'billing-item-other','other','other','published')`,[a,shop,secondShop,b,otherShop]);
 await admin.query("INSERT INTO commerce.identities(id,email,password_hash) VALUES($1,'billing-owner@example.test',$3),($2,'billing-staff@example.test',$3)",[owner,staff,hash]);
 await admin.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role) VALUES($1,$2,$3,NULL,'owner'),($4,$5,$3,$6,'sales'),($7,$2,$8,NULL,'owner')",[randomUUID(),owner,a,randomUUID(),staff,shop,randomUUID(),extra]);
 await admin.query(`INSERT INTO commerce.identities(id,email,password_hash,active) VALUES
  ($1,'billing-manager@example.test',$6,true),($2,'billing-shop-manager@example.test',$6,true),
  ($3,'billing-disabled@example.test',$6,false),($4,'billing-former@example.test',$6,true),
  ($5,'billing-outsider@example.test',$6,true)`,[manager,storeManager,disabled,former,outsider,hash]);
 await admin.query(`INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role,active) VALUES
  (gen_random_uuid(),$1,$6,NULL,'manager',true),
  (gen_random_uuid(),$2,$6,$7,'manager',true),
  (gen_random_uuid(),$3,$6,$7,'sales',true),
  (gen_random_uuid(),$4,$6,$7,'sales',false),
  (gen_random_uuid(),$5,$9,NULL,'owner',true),
  (gen_random_uuid(),$8,$6,$10,'inventory',true)`,[manager,storeManager,disabled,former,outsider,a,shop,staff,b,secondShop]);
 const assets=await admin.query(`INSERT INTO commerce.product_blobs(digest,bytes) VALUES
  (repeat('1',64),701),(repeat('2',64),302),(repeat('3',64),990),(repeat('4',64),5000) RETURNING digest`);
 const [shared,archived,foreign]=assets.rows.map(r=>r.digest);
 await admin.query(`INSERT INTO commerce.product_media(id,tenant_id,store_id,offer_id,blob_digest)
  SELECT gen_random_uuid(),tenant_id,store_id,id,
   CASE slug WHEN 'billing-item-old' THEN $2::text WHEN 'billing-item-other' THEN $3::text ELSE $1::text END
  FROM commerce.offers WHERE slug IN ('billing-item-draft','billing-item-live','billing-item-old','billing-item-other')`,[shared,archived,foreign]);
 op=await admin.connect();
 await op.query('SET ROLE commerce_billing_operator');
 const add=(id, tenant, plan, kind, from, to, grace)=>op.query(`
  INSERT INTO commerce.subscription_periods(id,tenant_id,plan_id,kind,starts_at,ends_at,grace_ends_at)
  VALUES($1,$2,$3,$4,now()+$5::interval,now()+$6::interval,now()+$7::interval)`,[id,tenant,plan,kind,from,to,grace]);
 await op.query(`INSERT INTO commerce.subscription_plan_versions(id,code,version,title,cadence,price_irr,product_limit,storage_limit_bytes,staff_limit,store_limit,entitlements)
  VALUES($1,'sample',1,'پلن نخست','month',45005,50,1000,3,1,'{"themes":false}'),($2,'sample',2,'پلن بعدی','year',90001,100,2000,6,2,'{"themes":true}')`,[old,upgrade]);
 await add(trial,a,old,'trial','-8 days','-3 days','-3 days');
 await add(past,a,old,'term','-2 days','-1 day','2 days');
 await add(next,a,upgrade,'term','3 days','20 days','22 days');
 await add(future,extra,upgrade,'term','1 day','9 days','10 days');
 await assert.rejects(add(randomUUID(),a,old,'term','-1.5 days','5 days','6 days'),{code:'23P01'});
 await assert.rejects(add(randomUUID(),a,old,'trial','30 days','31 days','31 days'),{code:'23505'});
 await assert.rejects(op.query('UPDATE commerce.subscription_plan_versions SET price_irr=0'),{code:'42501'});
 await assert.rejects(op.query('DELETE FROM commerce.subscription_periods'),{code:'42501'});
 await assert.rejects(pool.query('INSERT INTO commerce.subscription_cancellations(period_id) VALUES($1)',[past]),{code:'42501'});
 assert.equal((await pool.query('SELECT id FROM commerce.subscription_periods')).rowCount,0);

 const activeServer=application(pool,{warn:e=>t.diagnostic(e)});
 activeServer.listen(0,'127.0.0.1');await once(activeServer,'listening');
 t.after(()=>new Promise(resolve=>activeServer.close(resolve)));
 const addr='http://127.0.0.1:'+activeServer.address().port;
 const call=(tenant,cookie)=>fetch(addr+'/api/tenants/'+tenant+'/subscription',{headers:cookie?{Cookie:cookie}:{}});
 const login=async email=>{
  const r=await fetch(addr+'/api/session',{method:'POST',headers:{Origin:addr,'Content-Type':'application/json'},body:JSON.stringify({email,password:pass})});
  assert.equal(r.status,201);return r.headers.get('set-cookie').split(';')[0];
 };
 const cookie=await login('billing-owner@example.test'), restricted=await login('billing-staff@example.test');
 assert.equal((await call(a)).status,401);
 assert.equal((await call(a,restricted)).status,404);
 assert.equal((await call(b,cookie)).status,404);
 assert.equal((await call(a,await login('billing-shop-manager@example.test'))).status,404);
 assert.equal((await call(b,await login('billing-outsider@example.test'))).status,200);
 const meter=(actor,tenant,target=tenant,store)=>transaction(pool,{actor,tenant,store},async(c)=>
  (await c.query('SELECT * FROM commerce.subscription_capacity($1)',[target])).rows);
 const expected={staff:'4',storage_bytes:'1003'};
 assert.deepEqual(await meter(owner,a),[expected]);
 assert.deepEqual(await meter(manager,a),[expected]);
 assert.deepEqual(await meter(outsider,b),[{staff:'1',storage_bytes:'990'}]);
 assert.deepEqual(await meter(owner,extra),[{staff:'1',storage_bytes:'0'}]);
 assert.deepEqual(await meter(owner,a,b),[]);
 assert.deepEqual(await meter(outsider,a),[]);
 assert.deepEqual(await meter(owner,a,a,shop),[]);
 assert.deepEqual(await meter(storeManager,a),[]);
 assert.deepEqual(await meter(staff,a),[]);
 assert.equal((await pool.query('SELECT * FROM commerce.subscription_capacity($1)',[a])).rowCount,0);
 await assert.rejects(pool.query('SELECT digest,bytes FROM commerce.product_blobs'),{code:'42501'});
 await assert.rejects(pool.query('SELECT blob_digest FROM commerce.product_media'),{code:'42501'});
 await assert.rejects(pool.query('SET ROLE commerce_subscription_meter'),{code:'42501'});
 assert.deepEqual(await transaction(pool,{actor:owner,tenant:a},async(c)=>
  (await c.query('SELECT DISTINCT actor_id FROM commerce.memberships')).rows),[{actor_id:owner}]);
 const current=await call(a,cookie);assert.equal(current.status,200);
 const snapshot=await current.json();
 assert.equal(snapshot.state,'grace');assert.equal(snapshot.current.version,1);assert.equal(snapshot.current.price_irr,'45005');
 assert.deepEqual(snapshot.current.entitlements,{themes:false});assert.equal(snapshot.next.version,2);
 assert.deepEqual(snapshot.usage,{products:'2',stores:'2',...expected});
 assert.equal(snapshot.billing,'not_connected');assert.equal(snapshot.limitsEnforced,false);
 const futureOnly=await (await call(extra,cookie)).json();assert.equal(futureOnly.state,'scheduled');assert.equal(futureOnly.current,null);assert.equal(futureOnly.usage,null);
 if(process.env.COMMERCE_BROWSER_TEST==='1'){
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch();
  try{
   const page=await browser.newPage({viewport:{width:390,height:844}});
   await page.goto(addr+'/seller');
   await page.locator('#email').fill('billing-owner@example.test');
   await page.locator('#password').fill(pass);
   await page.locator('#login button').click();
   await page.locator('#billing:visible').waitFor();
   assert.match(await page.locator('#billingState').textContent(),/مهلت تمدید/);
   assert.match(await page.locator('#billingPlan').textContent(),/۴٬۵۰۰٫۵ تومان/);
   assert.match(await page.locator('#billingNext').textContent(),/پلن بعدی/);
   assert.deepEqual(await page.locator('#billingLimitsRows li').allTextContents(),
    ['تعداد کالا: ۲ از ۵۰','فضای عکس کالا (بایت): ۱٬۰۰۳ از ۱٬۰۰۰ (بیشتر از سقف پلن)','حساب‌های فعال تیم: ۴ از ۳ (بیشتر از سقف پلن)','تعداد فروشگاه‌ها: ۲ از ۱ (بیشتر از سقف پلن)']);
   assert.equal(await page.getByText('دریافت وجه و اعمال سقف‌های پلن هنوز فعال نیست.',{exact:true}).isVisible(),true);
   assert.match(await page.locator('#billingLimits p').textContent(),/هر حساب فعال تیم و عکس یکسان/);

   assert.equal(await page.locator('html').getAttribute('dir'),'rtl');
   const login=await browser.newPage();
   await login.goto(addr+'/seller');
   await login.locator('#email').fill('billing-staff@example.test');
   await login.locator('#password').fill(pass);
   await login.locator('#login button').click();
   await login.locator('#workspace:visible').waitFor();
   assert.equal(await login.locator('#billing').isVisible(),false);
  }finally{await browser.close();}
 }
 await admin.query('DELETE FROM commerce.product_media WHERE tenant_id=$1 AND blob_digest=$2 AND store_id=$3',[a,shared,shop]);
 assert.deepEqual(await meter(owner,a),[expected]); // The reference in the second shop still owns the same asset.
 await admin.query('DELETE FROM commerce.product_media WHERE tenant_id=$1 AND blob_digest=$2',[a,archived]);
 assert.deepEqual(await meter(owner,a),[{staff:'4',storage_bytes:'701'}]); // An orphaned blob is not tenant usage.
 await op.query('INSERT INTO commerce.subscription_cancellations(period_id) VALUES($1)',[past]);
 assert.equal((await subscriptionOverview(pool,{actor:owner,tenant:a})).state,'cancelled');
 assert.deepEqual((await admin.query('SELECT id FROM commerce.stores WHERE tenant_id=$1 ORDER BY id',[a])).rows.map(x=>x.id),[shop,secondShop].sort());
});
