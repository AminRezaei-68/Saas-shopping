import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter, once } from 'node:events';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { application } from '../src/server.mjs';
import { catalogAdmission } from '../src/catalog-admission.mjs';

test('public price filters and pagination show only published shop offers', {skip:process.env.COMMERCE_PG_TEST!=='1'},async(t)=>{
 const admin=new pg.Pool(), pool=new pg.Pool({user:'commerce_runtime'});
 t.after(async()=>{await pool.end();await admin.end()});
 const a=randomUUID(),b=randomUUID(),one=randomUUID(),two=randomUUID();
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Search One','active'),($2,'Search Two','active')",[a,b]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'filter-shop-a','فروشگاه فیلتر',true),($3,$4,'filter-shop-b','فروشگاه دیگر',true)",[one,a,two,b]);
 for(let i=1;i<=28;i++){
  const id=randomUUID(), tenant=i===28?b:a, store=i===28?two:one;
  await admin.query('INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state) VALUES($1,$2,$3,$4,$5,$6,$7)',
   [id,tenant,store,'filter-item-'+i,'کتری '+i,'کتری '+i,i===27?'draft':'published']);
  await admin.query('INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr) VALUES($1,$2,$3,$4,$5,$6,$7)',
   [randomUUID(),tenant,store,id,'FILTER-'+i,'نمونه',i*1000+5]);
 }
 await admin.query(`UPDATE commerce.offers o SET category_id=(SELECT id FROM commerce.categories WHERE slug=
  CASE WHEN o.slug IN ('filter-item-1','filter-item-2') THEN 'kitchen-appliances' ELSE 'digital-accessories' END)
  WHERE slug IN ('filter-item-1','filter-item-2','filter-item-27','filter-item-28')`);
 const listingAdmission=catalogAdmission({activeLimit:1,waitingLimit:0,waitMs:1000});
 const chosenQueries=[];
 const recordPool={query:(sql,args)=>{chosenQueries.push(sql);return pool.query(sql,args);},connect:()=>pool.connect()};
 const server=application(recordPool,{warn:e=>t.diagnostic(e),listingAdmission,broadPricePreview:true});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const addr='http://127.0.0.1:'+server.address().port;
 const path=addr+'/shop/filter-shop-a';
 const list=x=>Array.from(x.matchAll(/href="\/shop\/filter-shop-a\/products\/filter-item-(\d+)"/g),m=>Number(m[1]));
 const low=await(await fetch(path+'?sort=low')).text();
 assert.deepEqual(list(low),Array.from({length:24},(_,i)=>i+1));assert.match(low,/rel="next"/);
 const second=await(await fetch(path+'?sort=low&p=2')).text();
 assert.deepEqual(list(second),[25,26]);assert.match(second,/rel="prev"/);assert.doesNotMatch(second,/rel="next"/);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr,active)
  SELECT gen_random_uuid(),tenant_id,store_id,id,'EXACT-'||slug,'گونهٔ دیگر',26005,true
  FROM commerce.offers WHERE store_id=$1 AND slug IN ('filter-item-25','filter-item-26')`,[one]);
 const exact=await(await fetch(path+'?'+new URLSearchParams({min:'۲۶۰۰٫۵',max:'۲۶۰۰٫۵'}))).text();
 assert.deepEqual(list(exact),[26]);assert.match(exact,/۲٬۶۰۰٫۵ تومان/);
 const boundedPath=path+'?'+new URLSearchParams({min:'۲۶۰۰',max:'۲۶۰۱',sort:'high'});
 assert.deepEqual(list(await(await fetch(boundedPath)).text()),[26]);
 const fastParams=['filter-shop-a','کتری','low','1000','30000',1,null];
 const publicRange='SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)';
 const fastRange='SELECT * FROM commerce.public_catalog_broad_low_price($1,$2,$3,$4,$5,$6,$7)';
 for(const page of [1,2,3]){
  const args=[...fastParams];args[5]=page;
  const ordinary=(await pool.query(publicRange,args)).rows;
  assert.deepEqual((await pool.query(fastRange,args)).rows,ordinary);
  const started=chosenQueries.length;
  const html=await(await fetch(path+'?'+new URLSearchParams({q:'کتری',min:'100',max:'3000',sort:'low',p:page}))).text();
  assert.deepEqual(list(html),ordinary.slice(0,24).map(x=>Number(x.slug.slice('filter-item-'.length))));
  assert.ok(chosenQueries.slice(started).includes(page<=2?fastRange:publicRange));
  assert.equal(chosenQueries.slice(started).includes(fastRange),page<=2);
 }
 const started=chosenQueries.length;
 assert.equal((await fetch(path+'?min=2600&max=2601&sort=low')).status,200);
 assert.ok(chosenQueries.slice(started).includes(publicRange));
 assert.ok(!chosenQueries.slice(started).includes(fastRange));
 const {rows:[helperRole]}=await admin.query(`SELECT prosecdef AS definer,
  has_function_privilege('commerce_runtime',oid,'EXECUTE') AS app,
  has_function_privilege('commerce_catalog_moderator',oid,'EXECUTE') AS moderator
  FROM pg_catalog.pg_proc WHERE oid='commerce.catalog_top_tied_offers(text,text,bigint,integer,text)'::regprocedure`);
 assert.deepEqual(helperRole,{definer:false,app:false,moderator:false});
 const readBounds=target=>pool.query('SELECT * FROM commerce.'+target+"('filter-shop-a','','high',2000,26005,2,NULL)");
 const current=(await readBounds('public_catalog_bounded_price')).rows;
 assert.deepEqual(current,(await readBounds('public_catalog_page')).rows);
 assert.deepEqual(current.map(x=>x.slug),['filter-item-2']);
 const priceRole=(await admin.query(`SELECT pg_get_userbyid(proowner) AS owner,prosecdef AS definer,
  has_function_privilege('commerce_runtime',oid,'EXECUTE') AS app,
  has_function_privilege('commerce_catalog_moderator',oid,'EXECUTE') AS moderator
  FROM pg_catalog.pg_proc WHERE oid='commerce.public_catalog_bounded_price(text,text,text,bigint,bigint,integer,text)'::regprocedure`)).rows[0];
 assert.deepEqual(priceRole,{owner:'commerce_public_reader',definer:true,app:true,moderator:false});
 const role=(await admin.query(`SELECT pg_get_userbyid(proowner) AS owner,prosecdef AS definer,
  has_function_privilege('commerce_runtime',oid,'EXECUTE') AS app,
  has_function_privilege('commerce_catalog_moderator',oid,'EXECUTE') AS moderator
  FROM pg_catalog.pg_proc WHERE oid='commerce.public_catalog_exact_price(text,text,bigint,integer,text)'::regprocedure`)).rows[0];
 assert.deepEqual(role,{owner:'commerce_public_reader',definer:true,app:true,moderator:false});
 const reverse=await(await fetch(path+'?sort=high')).text();assert.equal(list(reverse)[0],26);
 const invalidFilters=await fetch(path+'?min=300&max=200&q='+encodeURIComponent('کتری'));
 assert.equal(invalidFilters.status,422);
 const invalidHtml=await invalidFilters.text();
 assert.match(invalidHtml,/کمترین قیمت نباید بیشتر از بیشترین قیمت باشد/);
 assert.match(invalidHtml,/name="q" maxlength="80" value="کتری"/);
 assert.deepEqual(list(invalidHtml),[]);
 const injection=await fetch(path+'?min='+encodeURIComponent('<script>invalid</script>'));
 assert.equal(injection.status,422);
 assert.doesNotMatch(await injection.text(),/<script>invalid<\/script>/);

 assert.equal((await fetch(path+'?sort=bad')).status,422);
 assert.equal((await fetch(path+'?p=251')).status,422);
 const home=await(await fetch(path+'?cat=home')).text();
 assert.deepEqual(list(home).sort(),[1,2]);assert.match(home,/لوازم برقی آشپزخانه/);
 assert.doesNotMatch(home,/لوازم جانبی دیجیتال/);
 const combined=await(await fetch(path+'?cat=kitchen-appliances&min=200')).text();assert.deepEqual(list(combined),[2]);
 await admin.query("UPDATE commerce.offers SET created_at='infinity'::timestamptz WHERE store_id=$1 AND slug IN ('filter-item-1','filter-item-2','filter-item-27')",[one]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr,active)
  SELECT $1,tenant_id,store_id,id,'FILTER-INACTIVE','گونهٔ پنهان',1,false
  FROM commerce.offers WHERE store_id=$2 AND slug='filter-item-2'`,[randomUUID(),one]);
 const first=(await pool.query("SELECT * FROM commerce.public_catalog_first_page('filter-shop-a')")).rows;
 const expected=(await pool.query("SELECT * FROM commerce.public_catalog_page('filter-shop-a','','recent',NULL,NULL,1,NULL)")).rows;
 assert.deepEqual(first,expected);
 assert.equal(first.length,25);
 assert.deepEqual(first.slice(0,2).map(x=>x.slug).sort(),['filter-item-1','filter-item-2']);
 assert.equal(first.find(x=>x.slug==='filter-item-2').cash_irr,'2005');
 const firstHtml=await(await fetch(path)).text();
 assert.deepEqual(list(firstHtml),first.slice(0,24).map(x=>Number(x.slug.slice('filter-item-'.length))));
 assert.match(firstHtml,/rel="next"/);

 const recentRows=(key,page)=>pool.query('SELECT * FROM commerce.public_catalog_recent_page($1,$2)',[key,page]).then(x=>x.rows);
 const genericRows=(key,page)=>pool.query("SELECT * FROM commerce.public_catalog_page($1,'','recent',NULL,NULL,$2,NULL)",[key,page]).then(x=>x.rows);
 for(const key of ['filter-shop-a','filter-shop-b','missing-store']){
  for(const p of [null,1,2,3,250])assert.deepEqual(await recentRows(key,p),await genericRows(key,p));
 }
 const secondRecent=await recentRows('filter-shop-a',2);
 assert.equal(secondRecent.length,2);
 assert.deepEqual(secondRecent[0],first[24]);
 const secondHtml=await(await fetch(path+'?p=2')).text();
 assert.deepEqual(list(secondHtml),secondRecent.map(x=>Number(x.slug.slice('filter-item-'.length))));
 assert.match(secondHtml,/rel="prev"/);assert.doesNotMatch(secondHtml,/rel="next"/);
 assert.deepEqual(list(await(await fetch(path+'?p=3')).text()),[]);
 const {rows:[recentRole]}=await admin.query(`SELECT pg_get_userbyid(proowner) AS owner,prosecdef AS definer,
  has_function_privilege('commerce_runtime',oid,'EXECUTE') AS app,
  has_function_privilege('commerce_catalog_moderator',oid,'EXECUTE') AS moderator
  FROM pg_catalog.pg_proc WHERE oid='commerce.public_catalog_recent_page(text,integer)'::regprocedure`);
 assert.deepEqual(recentRole,{owner:'commerce_public_reader',definer:true,app:true,moderator:false});

 assert.deepEqual(list(await(await fetch(path+'?cat=electronics')).text()),[]);
 const hiddenOffer=await fetch(path+'/products/filter-item-27');
 const unknownOffer=await fetch(path+'/products/filter-item-does-not-exist');
 assert.equal(hiddenOffer.status,404);assert.equal(unknownOffer.status,404);
 assert.match(hiddenOffer.headers.get('content-type'),/text\/html/);
 assert.equal(await hiddenOffer.text(),await unknownOffer.text());
 const unknownStore=await fetch(addr+'/shop/missing-store');
 assert.equal(unknownStore.status,404);
 assert.match(await unknownStore.text(),/بازگشت به صفحهٔ اصلی/);


 if(process.env.COMMERCE_BROWSER_TEST==='1'){
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch();
  try{
   const page=await browser.newPage({viewport:{width:390,height:844}});
   const hold=await listingAdmission(new EventEmitter());
   const target=path+'?q='+encodeURIComponent('کتری')+'&cat=home';
   try{
    const busy=await page.goto(target);
    assert.equal(busy.status(),503);
    assert.equal(busy.headers()['retry-after'],'15');
    await page.getByRole('link',{name:'تلاش دوباره',exact:true}).waitFor();
    assert.equal((await fetch(addr+'/health/ready')).status,200);
    assert.equal((await fetch(path+'/products/filter-item-1')).status,200);
   }finally{hold();}
   await page.getByRole('link',{name:'تلاش دوباره',exact:true}).click();
   await page.getByLabel('جست‌وجوی کالا').waitFor();
   assert.equal(new URL(page.url()).searchParams.get('cat'),'home');
   assert.equal(await page.getByLabel('جست‌وجوی کالا').inputValue(),'کتری');
   assert.equal(await page.locator('section[aria-label="کالاها"] article').count(),2);
   await page.goto(path);
   await page.getByRole('link',{name:'صفحهٔ بعد'}).click();
   await page.waitForURL(/p=2/);
   assert.equal(await page.locator('section[aria-label="کالاها"] article').count(),2);
   await page.getByRole('link',{name:'صفحهٔ قبل'}).click();
   await page.waitForURL(url=>url.searchParams.get('p')==='1');
   assert.equal(await page.locator('section[aria-label="کالاها"] article').count(),24);
   assert.equal(await page.locator('.catalog-options').evaluate(node=>node.open),false);
   await page.locator('.catalog-options summary').click();
   await page.getByLabel('مرتب‌سازی').selectOption('low');
   await page.getByRole('button',{name:'جست‌وجو',exact:true}).click();
   await page.getByRole('link',{name:'صفحهٔ بعد'}).click();
   assert.match(page.url(),/sort=low/);assert.match(page.url(),/p=2/);
   assert.equal(await page.locator('section[aria-label="کالاها"] article').count(),2);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
   await page.locator('#catalog-category').selectOption('home');
   await page.getByRole('button',{name:'جست‌وجو',exact:true}).click();
   await page.waitForURL(/cat=home/);
   assert.equal(await page.locator('section[aria-label="کالاها"] article').count(),2);
   const missing=await page.goto(path+'/products/filter-item-27');
   assert.equal(missing.status(),404);
   await page.getByRole('heading',{name:'کالا پیدا نشد',exact:true}).waitFor();
   await page.getByRole('link',{name:'بازگشت به فروشگاه',exact:true}).click();
   await page.getByRole('button',{name:'جست‌وجو',exact:true}).waitFor();
   assert.equal(page.url(),path);
   const invalid=await page.goto(path+'?min=300&max=200&q='+encodeURIComponent('کتری'));
   assert.equal(invalid.status(),422);
   await page.getByRole('alert').getByText('کمترین قیمت نباید بیشتر از بیشترین قیمت باشد.',{exact:true}).waitFor();
   assert.equal(await page.getByLabel('جست‌وجوی کالا').inputValue(),'کتری');
   assert.equal(await page.getByLabel('کمترین قیمت (تومان)',{exact:true}).inputValue(),'300');
   await page.getByLabel('بیشترین قیمت (تومان)',{exact:true}).fill('3000');
   await page.getByRole('button',{name:'جست‌وجو',exact:true}).click();
   await page.locator('section[aria-label="کالاها"] article').first().waitFor();
   assert.equal(await page.getByRole('alert').count(),0);



  }finally{await browser.close();}
 }

 // An offer without an active SKU cannot keep its leaf or parent visible.
 await admin.query("UPDATE commerce.skus SET active=false WHERE store_id=$1 AND code IN ('FILTER-1','FILTER-2')",[one]);
 const after=await(await fetch(path+'?cat=home')).text();
 assert.deepEqual(list(after),[]);
 assert.match(after,/دستهٔ در دسترس نیست/);
 assert.doesNotMatch(after,/لوازم برقی آشپزخانه|لوازم جانبی دیجیتال/);
 const foreign=await(await fetch(addr+'/shop/filter-shop-b')).text();
 assert.match(foreign,/لوازم جانبی دیجیتال/);
 await admin.query("UPDATE commerce.skus SET active=true WHERE store_id=$1 AND code='FILTER-2'",[one]);
 const restored=await(await fetch(path+'?cat=home')).text();
 assert.deepEqual(list(restored),[2]);
 assert.match(restored,/لوازم برقی آشپزخانه/);
 assert.doesNotMatch(restored,/دستهٔ در دسترس نیست/);
});
