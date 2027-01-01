import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const asset=name=>readFileSync(new URL('../src/assets/seller.'+name,import.meta.url),'utf8');
const source=asset('js'),html=asset('html');
const sku={id:'one',code:'01',label:'مشکی',cash_irr:'9005',active:true,stock:2,reservedStock:1,availableStock:1,
 priceRevision:'v1',canViewPriceHistory:true};
const record={previousCashIrr:'8000',cashIrr:'9005',createdAt:'2026-01-01T00:00:00Z'};

// The real seller script, an isolated DOM and manually ordered replies, without a session.
async function fixture(item=sku){
 const nodes=new Map(),calls=[];
 const createElement=()=>({
  children:[],isConnected:true,textContent:'',handlers:{},querySelectorAll:()=>[],
  append(...xs){this.children.push(...xs);},focus(){this.focused=true;},
  contains(x){return this===x||this.children.some(child=>child.contains?.(x));},
  disconnect(){this.isConnected=false;for(const x of this.children)x.disconnect?.();},
  replaceChildren(){for(const x of this.children)x.disconnect?.();this.children=[];},
  addEventListener(k,f){this.handlers[k]=f;},setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];}
 });
 for(const [,id] of html.matchAll(/\bid="([^"]+)"/g))nodes.set(id,{...createElement(),id});
 const document={getElementById:id=>nodes.get(id),createElement};
 const fetch=(path,options)=>new Promise(resolve=>{
  if(!path.startsWith('/one/'))return;
  calls.push({path,method:options.method,body:options.body&&JSON.parse(options.body),
   reply:(status,data)=>resolve({ok:status===200,status,json:async()=>data})});
 });
 const api=runInNewContext(source+`
  ({mount(root,offer){
    by('workspace').hidden=false;by('installmentDraftBox').hidden=true;
    addVariantPanel(root,'/one/offers/a/variants',offer,'/one');
   },leave(){viewCounter++;}})`,{document,MutationObserver:class{observe(){}},fetch,URLSearchParams});
 const root=createElement();api.mount(root,item===sku?{id:'a'}:{id:'a',revision:'draft1'});
 const [panel]=root.children,[heading,rows,status]=panel.children;
 const toggle=(node,open=true)=>{node.open=open;return node.handlers.toggle();};
 const loading=toggle(panel);
 assert.equal(calls[0].path,'/one/offers/a/variants');
 calls.shift().reply(200,[item]);await loading;
 if(item!==sku)return {panel,rows,heading,status,api,calls,document,toggle};
 const [description,editor,history]=rows.children[0].children;
 const form=editor.children[2],[,input,save,feedback]=form.children;
 const submit=()=>form.handlers.submit({preventDefault(){}});
 return {panel,rows,heading,status,description,editor,history,form,input,save,feedback,submit,api,calls,document,toggle};
}

test('denied save drops all price tools and ignores a late history response; reopening uses new permissions',async()=>{
 for(const code of [401,403,404]){
  const {panel,rows,heading,status,editor,history,input,submit,calls,document,toggle}=await fixture();
  const reading=toggle(history),saving=submit();
  assert.deepEqual(calls.map(r=>r.method),['GET','POST']);
  document.activeElement=input;
  calls[1].reply(code,{});await saving;
  assert.equal(rows.children.length,0);assert.match(status.textContent,/دسترسی/);assert.equal(heading.focused,true);
  calls[0].reply(200,[record]);await reading;
  assert.equal(history.children[2].children.length,0);assert.equal(editor.isConnected,false);
  await submit();assert.equal(calls.length,2);
  await toggle(panel,false);const reopen=toggle(panel);
  calls[2].reply(200,[{...sku,canViewPriceHistory:false,priceRevision:null}]);await reopen;
  assert.equal(rows.children[0].children.length,1);assert.equal(status.textContent,'');
 }
});

test('denied history invalidates a pending edit and an older variant reload',async()=>{
 const {panel,rows,status,description,history,submit,calls,toggle}=await fixture();
 const before=description.textContent,saving=submit(),reading=toggle(history);
 await toggle(panel,false);const reload=toggle(panel);
 calls[1].reply(404,{});await reading;
 assert.equal(rows.children.length,0);
 calls[0].reply(200,{changed:true,cashIrr:'10005',priceRevision:'v2'});await saving;
 calls[2].reply(200,[sku]);await reload;
 assert.equal(description.textContent,before);assert.equal(rows.children.length,0);
 assert.match(status.textContent,/دسترسی/);assert.equal(calls.length,3);
});

test('history is cleared on close; transient errors keep the price input and accept one retry',async()=>{
 const {input,save,history,feedback,submit,calls,toggle}=await fixture();
 const reading=toggle(history);
 calls[0].reply(200,[record]);await reading;
 assert.equal(history.children[2].children.length,1);
 await toggle(history,false);assert.equal(history.children[2].children.length,0);
 input.value='۱٬۰۰۰٫۵';
 const saving=submit();await submit();
 assert.equal(calls.length,2);assert.deepEqual(calls[1].body,{cashIrr:'10005',expected:'v1'});
 calls[1].reply(503,{message:'موقت'});await saving;
 assert.equal(input.value,'۱٬۰۰۰٫۵');assert.equal(save.disabled,false);assert.equal(feedback.textContent,'موقت');
 const again=submit();calls[2].reply(200,{changed:true,cashIrr:'10005',priceRevision:'v2'});await again;
 assert.equal(input.value,'1000.5');assert.equal(calls.length,3);
 const update=submit();assert.equal(calls[3].body.expected,'v2');calls[3].reply(200,{changed:false,cashIrr:'10005',priceRevision:'v2'});await update;
});

test('a denied variants reload or leaving the store prevents stale price actions',async()=>{
 const {rows,history,submit,panel,toggle,calls}=await fixture();
 const reading=toggle(history);
 calls[0].reply(200,[record]);await reading;
 await toggle(panel,false);const reload=toggle(panel);
 calls[1].reply(403,{});await reload;assert.equal(rows.children.length,0);
 const other=await fixture(),before=other.description.textContent,saving=other.submit();
 other.api.leave();other.calls[0].reply(200,{changed:true,cashIrr:'30005',priceRevision:'v2'});await saving;
 assert.equal(other.description.textContent,before);await other.submit();assert.equal(other.calls.length,1);
 await submit();assert.equal(calls.length,2);
});
const draftSku={...sku,active:false,priceRevision:null,canViewPriceHistory:false,barcode:'00123',
 canEditBarcode:true,canSetPackageWeight:true,packageWeightGrams:500,packageWeightRevision:'weight1'};
async function editors(){
 const f=await fixture(draftSku);
 const [label,line,barcode,weight,,activate]=f.rows.children[0].children;
 const [,identifier]=line.children,[,barcodeForm]=barcode.children,[,barcodeInput,barcodeSave,barcodeStatus]=barcodeForm.children;
 const [summary,weightForm]=weight.children,[wrapper,,weightSave,reload,weightStatus]=weightForm.children;
 const [weightInput]=wrapper.children;
 const send=form=>form.handlers.submit({preventDefault(){}});
 barcodeInput.value='۰۰۹۸۷';weightInput.value='۱٬۲۰۰';
 return {...f,identifier,summary,activate,draft:f.panel.children[3],
  barcode:{input:barcodeInput,save:barcodeSave,status:barcodeStatus,submit:()=>send(barcodeForm)},
  weight:{input:weightInput,save:weightSave,status:weightStatus,submit:()=>send(weightForm),reload}};
}

test('denied barcode or weight locks the old editors, hides draft actions and rejects late responses',async()=>{
 for(const key of ['barcode','weight'])for(const code of [401,403,404]){
  const f=await editors(),target=f[key],other=f[key==='weight'?'barcode':'weight'];
  f.document.activeElement=target.input;
  const first=target.submit(),late=other.submit(),before=f.summary.textContent;
  await target.submit();assert.equal(f.calls.length,2);
  f.calls[0].reply(code,{});await first;
  assert.equal(f.rows.children.length,0);assert.ok(f.heading.focused);assert.match(f.status.textContent,/دسترسی/);
  assert.equal(f.draft.hidden,true);assert.equal(target.save.disabled,true);
  f.calls[1].reply(200,{grams:1200,revision:'weight2',barcode:'00987',changed:true});await late;
  assert.equal(f.summary.textContent,before);assert.equal(f.identifier.textContent,'00123');
  await target.submit();await other.submit();assert.equal(f.calls.length,2);
  await f.toggle(f.panel,false);const reopen=f.toggle(f.panel);
  f.calls[2].reply(200,[{...draftSku,canEditBarcode:false,canSetPackageWeight:false}]);await reopen;
  assert.equal(f.rows.children[0].children.filter(x=>x.handlers?.submit||x.children?.some(y=>y.handlers?.submit)).length,0);
  assert.equal(f.draft.hidden,true);
 }
});

test('transient barcode and weight errors keep input, successful retries use the latest values',async()=>{
 const {barcode,weight,identifier,summary,calls}=await editors();
 for(const editor of [barcode,weight]){
  const value=editor.input.value,save=editor.submit();calls.at(-1).reply(503,{message:'خطای موقت'});await save;
  assert.equal(editor.input.value,value);assert.equal(editor.save.disabled,false);assert.match(editor.status.textContent,/موقت/);
 }
 const one=barcode.submit(),two=weight.submit();
 assert.deepEqual(calls[2].body,{expected:'00123',barcode:'۰۰۹۸۷'});
 assert.deepEqual(calls[3].body,{expected:'weight1',grams:1200});
 calls[2].reply(200,{barcode:'00987',changed:true});calls[3].reply(200,{grams:1200,revision:'weight2'});
 await Promise.all([one,two]);assert.equal(identifier.textContent,'00987');assert.match(summary.textContent,/۱٬۲۰۰/);
 weight.input.value='';barcode.input.value='';
 const clear=weight.submit(),remove=barcode.submit();
 assert.deepEqual(calls[4].body,{expected:'weight2',grams:null});assert.equal(calls[5].body.expected,'00987');
 calls[4].reply(200,{grams:null,revision:'weight3'});calls[5].reply(200,{barcode:null,changed:true});
 await Promise.all([clear,remove]);assert.equal(identifier.textContent,'');assert.equal(weight.input.value,'');
});

test('a variant refresh or store change isolates delayed edits; weight conflicts permit reloading',async()=>{
 const f=await editors(),saving=f.weight.submit();
 f.calls[0].reply(409,{message:'وزن عوض شد.'});await saving;
 assert.equal(f.weight.reload.hidden,false);
 const pending=f.barcode.submit();f.weight.reload.handlers.click();
 assert.equal(f.calls[2].method,'GET');
 f.calls[2].reply(200,[{...draftSku,packageWeightGrams:700}]);await new Promise(resolve=>setImmediate(resolve));
 const row=f.rows.children[0];
 f.calls[1].reply(403,{});await pending;
 assert.equal(f.rows.children[0],row);assert.equal(f.status.textContent,'');
 const next=await editors(),before=next.summary.textContent,one=next.weight.submit(),two=next.barcode.submit();
 next.api.leave();
 next.calls[0].reply(200,{grams:1200,revision:'weight2'});next.calls[1].reply(401,{});
 await Promise.all([one,two]);assert.equal(next.summary.textContent,before);assert.equal(next.rows.children.length,1);
 await next.barcode.submit();await next.weight.submit();assert.equal(next.calls.length,2);
});

test('draft activation and variant creation also invalidate stale permissions',async()=>{
 for(const action of ['activate','create']){
  const f=await editors();
  const fields=f.draft.children.filter(x=>x.id);
  assert.equal(fields.length,4);fields.forEach((x,i)=>x.value=['B','آبی','۳۰۰',''][i]);
  const send=()=>action==='activate'?f.activate.handlers.click():f.draft.handlers.submit({preventDefault(){}});
  const write=send();assert.equal(f.calls[0].method,action==='activate'?'PATCH':'POST');
  f.calls[0].reply(404,{});await write;
  assert.equal(f.rows.children.length,0);assert.equal(f.draft.hidden,true);
  await send();assert.equal(f.calls.length,1);
 }
});

if(process.env.COMMERCE_BROWSER_TEST==='1')test('mobile price: loss of access removes history and returns keyboard focus to the offer',async()=>{
 const {chromium}=await import('playwright-core');
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage({viewport:{width:320,height:760}});
  page.setDefaultTimeout(5000);
  await page.setContent(html.replace(/<(?:link|script)\b[^>]*>(?:<\/script>)?/g,''));
  await page.addStyleTag({content:asset('css')});
  await page.addScriptTag({content:`
   const fetch=async(path,options)=>{
    if(path==='/one/variants')return {ok:true,json:async()=>[${JSON.stringify(sku)}]};
    if(path==='/one/skus/one/price'){
     if(options.method==='POST')return {ok:false,status:404,json:async()=>({code:'missing'})};
     return {ok:true,json:async()=>[${JSON.stringify(record)}]};
    }
    return new Promise(()=>{});
   };
   ${source}
   by('workspace').hidden=false;
   const host=document.createElement('div');host.id='price-demo';by('workspace').prepend(host);
   addVariantPanel(host,'/one/variants',{id:'a'},'/one');
  `});
  const panel=page.locator('#price-demo'),summary=panel.locator(':scope > details > summary');
  await summary.press('Enter');
  await panel.getByText('سابقهٔ قیمت مشکی',{exact:true}).click();
  await panel.locator('ul ul li').waitFor();
  await panel.getByText('ویرایش قیمت مشکی',{exact:true}).click();
  const input=panel.locator('input');
  await input.fill('۱۰۰۰٫۵');await input.press('Enter');
  await panel.getByText(/دسترسی یا وضعیت کالا/).waitFor();
  assert.equal(await panel.locator('form,ul li').count(),0);
  assert.equal(await summary.evaluate(el=>document.activeElement===el),true);
 }finally{await browser.close();}
});
if(process.env.COMMERCE_BROWSER_TEST==='1')test('mobile draft: barcode and package weight denial leave a keyboard-accessible message and no stale form',async()=>{
 const {chromium}=await import('playwright-core');
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage({viewport:{width:320,height:760}});
  page.setDefaultTimeout(5000);
  await page.setContent(html.replace(/<(?:link|script)\b[^>]*>(?:<\/script>)?/g,''));
  await page.addStyleTag({content:asset('css')});
  await page.addScriptTag({content:`
   const fetch=async path=>{
    if(path==='/one/variants')return {ok:true,json:async()=>[${JSON.stringify(draftSku)}]};
    if(path.startsWith('/one/skus/'))return {ok:false,status:403,json:async()=>({})};
    return new Promise(()=>{});
   };
   ${source}
   by('workspace').hidden=false;
   const root=document.createElement('div');root.id='variant-demo';by('workspace').prepend(root);
   for(const id of ['a','b']){
    addVariantPanel(root,'/one/variants',{id,revision:'draft1'},'/one');
   }
  `});
  const offers=page.locator('#variant-demo > details');
  for(const i of [0,1]){
   const offer=offers.nth(i),heading=offer.locator(':scope > summary');
   await heading.press('Enter');
   const editor=offer.locator('ul li details').nth(i);
   await editor.locator('summary').press('Enter');
   const input=editor.locator('input');
   await input.fill(i?'۱٬۲۰۰':'۰۰۹۸۷');await input.press('Enter');
   await offer.getByText(/دسترسی یا وضعیت کالا/).waitFor();
   assert.equal(await offer.locator('ul li,form:visible').count(),0);
   assert.equal(await heading.evaluate(el=>document.activeElement===el),true);
   const message=offer.locator(':scope > p[role=status]');
   assert.ok(await message.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  }
 }finally{await browser.close();}
});
