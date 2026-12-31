import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp,readdir,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import pg from 'pg';
import { application } from '../src/server.mjs';
import { encodeProductImage } from '../src/media.mjs';
import { hashPassword } from '../src/security.mjs';

const png=()=>sharp({create:{width:24,height:24,channels:3,background:'#253b34'}}).png().toBuffer();
test('product media checks raster signature, output format and dimension bounds',async()=>{
 const source=await png();
 await assert.rejects(encodeProductImage(source,'image/jpeg'),{code:'image_invalid'});
 await assert.rejects(encodeProductImage(Buffer.from('<svg></svg>'),'image/png'),{code:'image_invalid'});
 const tooWide=await sharp({create:{width:4100,height:1,channels:3,background:'#ffffff'}}).png().toBuffer();
 await assert.rejects(encodeProductImage(tooWide,'image/png'),{code:'image_invalid'});
 const webp=await encodeProductImage(source,'image/png'), m=await sharp(webp).metadata();
 assert.equal(m.format,'webp');assert.ok(!m.exif);assert.equal(m.width,24);
});
test('concurrent media dedup preserves references across two shops and public moderation', {skip:process.env.COMMERCE_PG_TEST!=='1'},async(t)=>{
 const root=await mkdtemp(join(tmpdir(),'commerce-media.'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const admin=new pg.Pool(), pool=new pg.Pool({user:'commerce_runtime'});
 t.after(async()=>{await Promise.all([admin.end(),pool.end()]);});
 const a=randomUUID(),b=randomUUID(),sa=randomUUID(),sb=randomUUID(),oa=randomUUID(),ob=randomUUID(),aa=randomUUID(),ab=randomUUID();
 const pw='Only local media test password', password=await hashPassword(pw);
 await admin.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'Media A','active'),($2,'Media B','active')",[a,b]);
 await admin.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'test-media-a','اول',true),($3,$4,'test-media-b','دوم',true)",[sa,a,sb,b]);
 await admin.query("INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,state) VALUES($1,$2,$3,'lamp','چراغ','چراغ','published'),($4,$5,$6,'lamp','چراغ','چراغ','published')",[oa,a,sa,ob,b,sb]);
 await admin.query("INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr) VALUES($1,$2,$3,$4,'MA','استاندارد',30000),($5,$6,$7,$8,'MB','استاندارد',30000)",[randomUUID(),a,sa,oa,randomUUID(),b,sb,ob]);
 await admin.query("INSERT INTO commerce.identities(id,email,password_hash) VALUES($1,'media-a@example.test',$3),($2,'media-b@example.test',$3)",[aa,ab,password]);
 await admin.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,role) VALUES($1,$2,$3,'owner'),($4,$5,$6,'owner')",[randomUUID(),aa,a,randomUUID(),ab,b]);
 const staff=randomUUID(),membership=randomUUID();
 await admin.query("INSERT INTO commerce.identities(id,email,password_hash) VALUES($1,'media-staff@example.test',$2)",[staff,password]);
 await admin.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,store_id,role) VALUES($1,$2,$3,$4,'inventory')",[membership,staff,a,sa]);
 const server=application(pool,{mediaRoot:root,warn:()=>{}});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const origin='http://127.0.0.1:'+server.address().port;
 const login=async email=>{
  const r=await fetch(origin+'/api/session',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({email,password:pw})});
  assert.equal(r.status,201);return r.headers.get('set-cookie').split(';')[0];
 };
 const [ca,cb]=await Promise.all([login('media-a@example.test'),login('media-b@example.test')]);
 const uri=(t,s,o)=>'/api/tenants/'+t+'/stores/'+s+'/offers/'+o+'/media';
 const src=await png();
 const put=(url,c)=>fetch(origin+url+'?caption='+encodeURIComponent('چراغ <نمونه>'),{method:'POST',headers:{Origin:origin,Cookie:c,'Content-Type':'image/png'},body:src});
 const ua=uri(a,sa,oa),ub=uri(b,sb,ob);
 assert.equal((await put(ua,cb)).status,404);
 const [ra,rb]=await Promise.all([put(ua,ca),put(ub,cb)]);
 assert.equal(ra.status,201);assert.equal(rb.status,201);
 const x=await ra.json(),y=await rb.json();assert.notEqual(x.id,y.id);
 assert.deepEqual(Object.keys(x).sort(),['caption','id']);
 assert.equal((await admin.query('SELECT count(*)::int AS n FROM commerce.product_blobs')).rows[0].n,1);
 const firstShard=(await readdir(root))[0];assert.equal((await readdir(join(root,firstShard))).length,1);
 const del=(u,c)=>fetch(origin+u,{method:'DELETE',headers:{Origin:origin,Cookie:c}});
 const pa='/shop/test-media-a/products/lamp/media/'+x.id,pb='/shop/test-media-b/products/lamp/media/'+y.id;
 const staffCookie=await login('media-staff@example.test');
 const read=(url,c)=>fetch(origin+url,{headers:{Cookie:c}});
 const denyMedia=async()=>{
  assert.equal((await read(ua,staffCookie)).status,404);
  assert.equal((await put(ua,staffCookie)).status,404);
  assert.equal((await del(ua+'/'+x.id,staffCookie)).status,404);
 };
 for(const role of ['inventory','support','sales','finance']){
  await admin.query('UPDATE commerce.memberships SET role=$1 WHERE id=$2',[role,membership]);
  await denyMedia();
 }
 for(const role of ['manager','content']){
  await admin.query('UPDATE commerce.memberships SET role=$1 WHERE id=$2',[role,membership]);
  const response=await read(ua,staffCookie);
  assert.equal(response.status,200);
  assert.deepEqual((await response.json()).map(item=>item.id),[x.id]);
  assert.equal((await read(ub,staffCookie)).status,404);
 }
 await admin.query('UPDATE commerce.memberships SET active=false WHERE id=$1',[membership]);
 await denyMedia();
 assert.equal((await fetch(origin+pa)).status,200); // published, no seller session
 assert.equal((await fetch(origin+pa)).headers.get('Content-Type'),'image/webp');
 const listingA=await (await fetch(origin+'/shop/test-media-a')).text();
 const listingB=await (await fetch(origin+'/shop/test-media-b')).text();
 assert.ok(listingA.includes(pa));assert.ok(!listingA.includes(y.id));
 assert.ok(listingB.includes(pb));assert.ok(!listingB.includes(x.id));

 assert.equal((await fetch(origin+'/shop/test-media-a/products/lamp/media/'+y.id)).status,404);
 assert.equal((await del(ua+'/'+x.id,cb)).status,404);
 assert.equal((await del(ua+'/'+x.id,ca)).status,200);
 assert.equal((await fetch(origin+pa)).status,404);
 assert.equal((await fetch(origin+pb)).status,200);
 const listingAfter=await (await fetch(origin+'/shop/test-media-a')).text();
 assert.ok(!listingAfter.includes(x.id));assert.match(listingAfter,/تصویر ثبت نشده/);
 assert.equal((await admin.query('SELECT count(*)::int AS n FROM commerce.product_blobs')).rows[0].n,1);
 const html=await (await fetch(origin+'/shop/test-media-b/products/lamp')).text();
 assert.match(html,/&lt;نمونه&gt;/);assert.match(html,new RegExp(y.id));
 if(process.env.COMMERCE_BROWSER_TEST==='1'){
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch();
  try{
   // A catalog reader without edit permission should not see controls that always fail.
   await admin.query("UPDATE commerce.memberships SET role='inventory',active=true WHERE id=$1",[membership]);
   const reader=await browser.newPage({viewport:{width:390,height:844}});
   await reader.goto(origin+'/seller');
   await reader.getByLabel('ایمیل',{exact:true}).fill('media-staff@example.test');
   await reader.getByLabel('رمز عبور',{exact:true}).fill(pw);
   await reader.getByRole('button',{name:'ورود',exact:true}).click();
   await reader.getByText('چراغ • منتشرشده').click({timeout:8000});
   assert.equal(await reader.locator('#offers input[type="file"]').count(),0);
   assert.equal(await reader.getByRole('button',{name:'برداشتن عکس از کالا'}).count(),0);
   await reader.close();
   const page=await browser.newPage({viewport:{width:390,height:844}});
   await page.goto(origin+'/seller');
   await page.getByLabel('ایمیل',{exact:true}).fill('media-a@example.test');
   await page.getByLabel('رمز عبور',{exact:true}).fill(pw);
   await page.getByRole('button',{name:'ورود',exact:true}).click();
   await page.getByText('چراغ • منتشرشده').click();
   await page.getByLabel('عکس محصول (JPG، PNG یا WebP)').setInputFiles({name:'fixture.png',mimeType:'image/png',buffer:src});
   await page.getByLabel('توضیح عکس برای دسترس‌پذیری').fill('چراغ مرورگر');
   await page.getByRole('button',{name:'افزودن عکس',exact:true}).click();
   await page.getByText('عکس محصول ثبت شد.',{exact:true}).waitFor();
   await page.goto(origin+'/shop/test-media-a/products/lamp');
   await page.getByRole('img',{name:'چراغ مرورگر'}).waitFor();
   await page.waitForFunction(()=>document.querySelector('img')?.naturalWidth>0);
   await page.goto(origin+'/shop/test-media-a');
   await page.locator('.product-card .product-cover').waitFor();
   await page.waitForFunction(()=>document.querySelector('.product-cover')?.naturalWidth>0);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  }finally{await browser.close();}
 }
});
