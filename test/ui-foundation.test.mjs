import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { storefront } from '../src/catalog.mjs';
import { application } from '../src/server.mjs';
import { localOperatorServer } from '../src/operator-preview.mjs';
import { hashPassword } from '../src/security.mjs';

test('public card render loads covers once for only visible offers, escapes labels and uses local URLs',async()=>{
 const calls=[];
 const rows=Array.from({length:25},(_,i)=>({slug:'product-'+i,title:'کالا <نمونه> '+i,description:'شرح <unsafe>',cash_irr:'1000'}));
 const pool={query:async(sql,params)=>{
  calls.push({sql,params});
  if(sql.includes('commerce.public_store('))return {rows:[{slug:'safe-shop',label:'نمونه',preset:'general'}]};
  if(sql.includes('commerce.public_shop_categories'))return {rows:[]};
  if(sql.includes('commerce.public_catalog_first_page'))return {rows};
  if(sql.includes('commerce.public_images'))return {rows:[{slug:'product-0',id:'8b41f117-52dd-49ce-ae8a-236cd4a0f4e0'}]};
  throw new Error('unexpected SQL');
 }};
 const html=await storefront(pool,'safe-shop',undefined,undefined,false,true);
 const covers=calls.filter(c=>c.sql.includes('commerce.public_images'));
 assert.equal(covers.length,1);assert.equal(covers[0].params[0],'safe-shop');
 assert.deepEqual(covers[0].params[1],rows.slice(0,24).map(x=>x.slug));
 assert.match(html,/src="\/shop\/safe-shop\/products\/product-0\/media\/8b41f117-52dd-49ce-ae8a-236cd4a0f4e0"/);
 assert.match(html,/تصویر ثبت نشده/);assert.match(html,/&lt;نمونه&gt;/);
 assert.doesNotMatch(html,/<unsafe>/);assert.doesNotMatch(html,/products\/product-24/);
 assert.match(html,/href="#shop-main"/);assert.match(html,/dir="rtl" lang="fa"/);
 calls.length=0;await storefront(pool,'safe-shop',undefined,undefined,false,false);
 assert.equal(calls.some(c=>c.sql.includes('commerce.public_images')),false);
});

test('both local surfaces serve bundled Persian fonts with strict same-origin styling',async t=>{
 const pool={query:async()=>{throw new Error('asset route must not query data');}};
 const store=application(pool);
 const operator=localOperatorServer([{pool,username:'fixture@preview.test',consumeCode:()=>false,passwordHash:await hashPassword('fixture password only')}]);
 const servers=[store,operator];
 t.after(()=>Promise.all(servers.map(s=>new Promise(resolve=>s.close(resolve)))));
 for(const server of servers){server.listen(0,'127.0.0.1');await once(server,'listening');}
 const origins=servers.map(s=>'http://127.0.0.1:'+s.address().port);
 for(const [i,page,css,prefix] of [[0,'/seller','/assets/store.css','/assets/'],[1,'/admin','/admin/assets/operator.css','/admin/assets/']]){
  const res=await fetch(origins[i]+page);assert.equal(res.status,200);
  assert.match(res.headers.get('content-security-policy'),/font-src 'self'/);
  assert.doesNotMatch(res.headers.get('content-security-policy'),/unsafe-inline/);
  const stylesheet=await fetch(origins[i]+css);assert.equal(stylesheet.status,200);
  const text=await stylesheet.text();assert.match(text,/@font-face/);assert.match(text,/Commerce Persian/);
  for(const weight of ['regular','bold']){
   const font=await fetch(origins[i]+prefix+'noto-sans-arabic-'+weight+'.woff');
   assert.equal(font.status,200);assert.equal(font.headers.get('content-type'),'font/woff');
   assert.equal(font.headers.get('cross-origin-resource-policy'),'same-origin');
   assert.equal(Buffer.from(await font.arrayBuffer()).subarray(0,4).toString(),'wOFF');
  }
 }
 if(process.env.COMMERCE_BROWSER_TEST==='1'){
  const {chromium}=await import('playwright-core');const browser=await chromium.launch();
  try{
   for(const width of [360,390,1280]){
    const page=await browser.newPage({viewport:{width,height:844}});
    for(const [i,path] of [[0,'/seller'],[1,'/admin']]){
     await page.goto(origins[i]+path);
     await page.evaluate(()=>document.fonts.ready);
     assert.equal(await page.evaluate(()=>document.fonts.check('16px "Commerce Persian"','فروشگاه')),true);
     assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
     assert.equal(await page.locator('html').getAttribute('dir'),'rtl');
    }
    await page.close();
   }
  }finally{await browser.close();}
 }
});
