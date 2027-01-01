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
async function fixture(){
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
  ({mount(root){
    by('workspace').hidden=false;by('installmentDraftBox').hidden=true;
    addVariantPanel(root,'/one/offers/a/variants',{id:'a'},'/one');
   },leave(){viewCounter++;}})`,{document,MutationObserver:class{observe(){}},fetch,URLSearchParams});
 const root=createElement();api.mount(root);
 const [panel]=root.children,[heading,rows,status]=panel.children;
 const toggle=(node,open=true)=>{node.open=open;return node.handlers.toggle();};
 const loading=toggle(panel);
 assert.equal(calls[0].path,'/one/offers/a/variants');
 calls.shift().reply(200,[sku]);await loading;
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
