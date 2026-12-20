import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { application } from '../src/server.mjs';

test('recent next links continue from their public anchor and preserve numbered fallback',
 {skip:process.env.COMMERCE_PG_TEST!=='1'},async(t)=>{
 const admin=new pg.Pool(), pool=new pg.Pool({user:'commerce_runtime'});
 t.after(async()=>{await pool.end();await admin.end();});
 const [tenant,store,other,otherStore]=Array.from({length:4},()=>randomUUID());
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Anchor test','active'),($2,'Other anchor','active')",[tenant,other]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'anchor-catalog','آزمون',true),($3,$4,'anchor-other','دیگر',true)",[store,tenant,otherStore,other]);
 await admin.query(`INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state,created_at)
  SELECT gen_random_uuid(),$1,$2,'anchor-'||n,'کالای آزمون '||n,'کالای آزمون '||n,
   CASE WHEN n=650 THEN 'draft' ELSE 'published' END,now()-(n%5)*interval '1 second'
  FROM generate_series(1,650) n
  UNION ALL SELECT gen_random_uuid(),$3::uuid,$4::uuid,'other-mark','کالای دیگر','کالای دیگر','published',now()`,
 [tenant,store,other,otherStore]);
 await admin.query(`INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr)
  SELECT gen_random_uuid(),tenant_id,store_id,id,slug,'نمونه',2000 FROM commerce.offers WHERE tenant_id=ANY($1::uuid[])`,
 [[tenant,other]]);
 const active='SELECT * FROM commerce.public_catalog_recent_after($1,$2,$3)';
 const numbered='SELECT * FROM commerce.public_catalog_recent_page($1,$2)';
 const issued=[];
 const record={query:(sql,args)=>{issued.push(sql);return pool.query(sql,args);},connect:()=>pool.connect()};
 const server=application(record,{recentAnchorPreview:true});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const path='http://127.0.0.1:'+server.address().port+'/shop/anchor-catalog';
 const slugs=html=>[...html.matchAll(/href="\/shop\/anchor-catalog\/products\/(anchor-\d+)"/g)].map(x=>x[1]);
 const link=(html,rel)=>new URL(html.match(new RegExp('rel="'+rel+'" href="([^"]+)"'))[1].replaceAll('&amp;','&'),path);
 const read=async url=>{
  const response=await fetch(url);assert.equal(response.status,200);return response.text();
 };
 const start=await read(path+'?p=24'), next=link(start,'next');
 const anchor=slugs(start).at(-1);
 assert.equal(next.searchParams.get('after'),anchor);
 assert.equal(next.searchParams.get('p'),'25');
 assert.equal(link(start,'prev').searchParams.has('after'),false);
 const page25=await read(path+'?p=25');
 const before=issued.length;
 assert.deepEqual(slugs(await read(next)),slugs(page25));
 assert.ok(issued.slice(before).includes(active));
 for(const marker of ['other-mark','anchor-650','missing-anchor','"invalid marker"']){
  const url=new URL(next);url.searchParams.set('after',marker);
  assert.deepEqual(slugs(await read(url)),slugs(page25));
 }
 const earlier=issued.length;
 await read(path+'?p=20&after='+anchor);
 await read(path+'?p=25&sort=low&after='+anchor);
 assert.ok(!issued.slice(earlier).includes(active));
 assert.ok(issued.slice(earlier).includes(numbered));

 if(process.env.COMMERCE_BROWSER_TEST==='1'){
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch();
  try{
   const page=await browser.newPage({viewport:{width:390,height:844}});
   await page.goto(path+'?p=24');
   await page.getByRole('link',{name:'صفحهٔ بعد'}).click();
   await page.waitForURL(url=>url.searchParams.get('after')===anchor&&url.searchParams.get('p')==='25');
   assert.equal(await page.locator('section[aria-label="کالاها"] article').count(),24);
   await page.getByRole('link',{name:'صفحهٔ قبل'}).click();
   await page.waitForURL(url=>url.searchParams.get('p')==='24'&&!url.searchParams.has('after'));
  }finally{await browser.close();}
 }
 await admin.query("UPDATE commerce.skus SET active=false WHERE tenant_id=$1 AND code=$2",[tenant,anchor]);
 assert.deepEqual(slugs(await read(next)),slugs(await read(path+'?p=25')));
});
