import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const port=process.env.COMMERCE_PREVIEW_PORT??'8778';
assert.ok(/^\d{4,5}$/.test(port)&&Number(port)>=1024&&Number(port)<=65535);
const origin='http://127.0.0.1:'+port,shop='/shop/demo-sarv';
const paths=[
 [shop,200,'form.catalog-filters button'],
 [shop+'/products/preview-two-colors',200,'#cart-add'],
 [shop+'/cart',200,'#cart-pay'],
 [shop+'/checkout',200,'#cart-heading'],
 [shop+'/orders',200,'#guest-history-refresh'],
 [shop+'/products/preview-unknown-item',404,'main a'],
 [shop+'?min=300&max=200',422,'form.catalog-filters button'],
 ['/seller',200,'#login button']
];
const browser=await chromium.launch();
let checked=0;
try{
 for(const width of [360,390,1280]){
  const page=await browser.newPage({viewport:{width,height:850}});
  const remote=[];
  page.on('request',req=>{if(!req.url().startsWith(origin+'/'))remote.push('unexpected destination');});
  try{
   for(const [path,status,selector] of paths){
    const response=await page.goto(origin+path,{timeout:6000});
    assert.equal(response?.status(),status,path);
    assert.equal(await page.locator('html').getAttribute('dir'),'rtl',path);
    assert.equal(await page.locator('html').getAttribute('lang'),'fa',path);
    const control=page.locator(selector);
    await control.waitFor({state:'attached',timeout:4000});
    const dimensions=await page.evaluate(()=>{
     const root=document.documentElement;
     return {viewport:root.clientWidth,used:root.scrollWidth};
    });
    assert.ok(dimensions.used<=dimensions.viewport+1,`${path} overflows at ${width}: ${JSON.stringify(dimensions)}`);
    if(await control.isVisible()){
     const box=await control.boundingBox();
     assert.ok(box&&box.x>=-1&&box.x+box.width<=width+1,`${path} clips a control at ${width}`);
    }
    if(path.endsWith('/preview-two-colors')){
     const picker=page.locator('#choice-sku');
     assert.equal(await picker.locator('option').count(),2);
     await picker.focus();
     assert.equal(await picker.evaluate(x=>document.activeElement===x),true);
    }
    checked++;
   }
   assert.deepEqual(remote,[]);
  }finally{await page.close();}
 }
}finally{await browser.close();}
console.log(JSON.stringify({checked,viewports:[360,390,1280],direction:'rtl',noHorizontalOverflow:true,localOnly:true}));
