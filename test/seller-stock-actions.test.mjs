import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const asset=name=>readFileSync(new URL('../src/assets/seller.'+name,import.meta.url),'utf8');
const source=asset('js'),html=asset('html');
const stats={
 canExportCatalog:true,inventory:{on_hand:'6',available:'4',reserved:'2',catalog_valuation_irr:'123000'},
 drafts:{open:'0'},operations:{levels:{empty:'1',low:'2'},returns:null},daily:[]
};
const result=(filter,title)=>({filter,total:'1',pageSize:20,items:[
 {title,label:'مشکی',code:'ABC',stock:2,reservedStock:2,availableStock:0}
]});

// Exercise the shipped panel with synthetic stores only; never contact an account.
function panel(){
 const nodes=new Map(),pending=[];
 const createElement=()=>({
  hidden:false,children:[],textContent:'',querySelectorAll:()=>[],addEventListener(){},
  append(...xs){this.children.push(...xs);},replaceChildren(){this.children=[];this.textContent='';},
  setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];},
  focus(){this.focused=true;}
 });
 for(const [,id] of html.matchAll(/\bid="([^"]+)"/g))nodes.set(id,{...createElement(),id});
 const get=id=>{assert.ok(nodes.has(id),id);return nodes.get(id);};
 const fetch=path=>new Promise(resolve=>{
  if(path.includes('/stock-alerts?')||path.includes('/order-activity?'))pending.push({
   path,send:(data,status=200)=>resolve({ok:status===200,status,json:async()=>{if(data===null)throw new SyntaxError();return data;}})
  });
 });
 const api=runInNewContext(source+`
  ({mount(prefix,data){
    resetDashboard();by('workspace').hidden=false;
    renderDashboard(prefix,++viewCounter,data,returnMetricsRevision);
  }})`,{document:{getElementById:get,createElement},MutationObserver:class{observe(){}},fetch,URLSearchParams});
 api.mount('/one',stats);
 return {get,pending,api};
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('inventory shortcuts apply the correct filter, first page and latest response only',async()=>{
 const {get,pending}=panel();
 const [empty,low]=get('stockActions').children;
 assert.equal(empty.children[1].textContent,'۱');
 assert.equal(low.children[1].textContent,'۲');
 assert.equal(pending.length,0);
 empty.onclick();
 assert.equal(get('stockAlerts').open,true);
 assert.equal(get('stockAlertsFilter').focused,true);
 get('stockAlerts').ontoggle();
 low.onclick();
 assert.deepEqual(pending.map(p=>p.path),['/one/stock-alerts?filter=empty&page=1','/one/stock-alerts?filter=low&page=1']);
 pending[1].send(result('low','تازه'));await flush();
 pending[0].send(result('empty','قدیمی'));await flush();
 assert.equal(low.children[1].textContent,'۱');
 assert.match(get('stockAlertsRows').children[0].textContent,/تازه/);
 assert.equal(get('stockAlertsCsv').href,'/one/stock-alerts.csv?filter=low');
});

test('a store change clears reports, exports and alerts before delayed data arrives',async()=>{
 const {get,pending,api}=panel();
 const old=get('stockActions').children[0];
 old.onclick();get('stockAlerts').ontoggle();
 pending[0].send(result('empty','فروشگاه اول'));await flush();
 assert.equal(get('stockAlertsRows').children.length,1);
 assert.equal(get('stockAlertsCsv').hidden,false);
 get('stockAlertsRefresh').onclick();
 api.mount('/two',{...stats,canExportCatalog:false});
 pending[1].send(result('empty','دیررس'));await flush();
 old.onclick();
 assert.equal(pending.length,2);
 assert.equal(get('stockActions').children.length,0);
 assert.equal(get('stockAlertsRows').children.length,0);
 assert.equal(get('stockAlertsStatus').textContent,'');
 for(const id of ['stockActions','stockAlerts','orderActivity','stockAlertsCsv','opsReportCsv','catalogExport']){
  assert.equal(get(id).hidden,true,id);assert.equal(get(id).href,undefined,id);
 }
 assert.equal(get('opsReport').href,'/two/overview.html');
 api.mount('/three',null);
 assert.equal(get('dashboard').hidden,true);
 assert.equal(get('opsReport').href,undefined);
 assert.equal(get('metrics').children.length,0);
});

test('denied stock or order refresh clears all reports and invalidates the other delayed response',async()=>{
 for(const code of [401,403,404])for(const denied of [0,1]){
  const {get,pending}=panel();
  get('stockActions').children[0].onclick();get('stockAlerts').ontoggle();
  get('orderActivity').open=true;get('orderActivity').ontoggle();
  assert.equal(pending.length,2);
  assert.match(pending[1].path,/order-activity/);
  pending[denied].send(code===401?null:{message:'missing'},code);await flush();
  assert.equal(get('dashboard').hidden,true);
  assert.equal(get('dashboardShortcut').hidden,true);
  assert.match(get('status').textContent,/دسترسی/);
  for(const id of ['opsReport','opsReportCsv','catalogExport','stockAlertsCsv']){
   assert.equal(get(id).hidden,true,id);assert.equal(get(id).href,undefined,id);
  }
  assert.equal(get('metrics').children.length,0);
  assert.equal(get('activityRefresh').onclick,null);
  assert.equal(get('stockAlertsRefresh').onclick,null);
  // An old request must stay inert even if a details element is opened again.
  get('orderActivity').open=get('stockAlerts').open=true;
  pending[1-denied].send(denied?result('empty','قدیمی'):{
   orders:'1',units:'1',cancelled:'0',withoutOrders:'0',daily:[],most:[],least:[]
  });await flush();
  for(const id of ['activityMetrics','stockAlertsRows','stockActions','returnMetricCells'])
   assert.equal(get(id).children.length,0,id);
  assert.equal(get('stockAlertsCsv').href,undefined);
  assert.equal(get('activityStatus').textContent,'');
 }
});

test('a temporary stock failure keeps the retry action and a stale denial cannot clear a new store',async()=>{
 const {api,get,pending}=panel();
 get('stockActions').children[0].onclick();get('stockAlerts').ontoggle();
 pending[0].send({message:'بعداً امتحان کنید.'},503);await flush();
 assert.equal(get('dashboard').hidden,false);
 assert.match(get('stockAlertsStatus').textContent,/بعداً/);
 get('stockAlertsRefresh').onclick();
 api.mount('/two',stats);
 pending[1].send({},404);await flush();
 assert.equal(get('dashboard').hidden,false);
 assert.equal(get('opsReportCsv').href,'/two/overview.csv');
});

test('sold out variants may come back; zero counts remain actionable and empty CSV stays unavailable',async()=>{
 const {get,pending,api}=panel();
 api.mount('/two',{...stats,operations:{levels:{empty:'0',low:'0'},returns:null}});
 const empty=get('stockActions').children[0];
 empty.onclick();get('stockAlerts').ontoggle();
 pending[0].send(result('empty','آخرین گونه'));await flush();
 assert.equal(empty.children[1].textContent,'۱');
 assert.equal(get('stockAlertsCsv').hidden,false);
 get('stockAlertsRefresh').onclick();
 assert.equal(get('stockAlertsCsv').href,undefined);
 pending[1].send({total:'0',items:[],filter:'empty',pageSize:20});await flush();
 assert.equal(empty.children[1].textContent,'۰');
 assert.equal(get('stockAlertsCsv').hidden,true);
 assert.equal(get('stockAlertsCsv').href,undefined);
 assert.equal(get('stockAlertsRows').children.length,0);
});

// Isolate the shipped stock form; no network, account or persistent browser state.
function stockForm(){
 const calls=[],sku={id:'fixture',label:'نمونه'},updates=[];
 const node=()=>({
  children:[],events:{},querySelectorAll:()=>[],value:'',isConnected:true,open:true,
  addEventListener(k,fn){this.events[k]=fn;},setAttribute(){},
  append(...xs){this.children.push(...xs);},replaceChildren(){this.children=[];},reset(){}
 });
 const document={createElement:node,getElementById:()=>node()};
 const fetch=(api,options)=>new Promise(resolve=>{
  if(api.endsWith('/adjustments'))calls.push({options,reply:(status,data={})=>resolve({
   ok:status>=200&&status<300,status,json:async()=>data
  })});
 });
 const api=runInNewContext(source+`
  ({mount(parent,sku,describe){addStockControls(parent,'/fixture/adjustments',sku,describe);},
    changeStore(){++viewCounter;},logout(){++viewCounter;stockIntents.clear();}})`,
 {document,fetch,URLSearchParams,MutationObserver:class{observe(){}},Option:class{},crypto:{randomUUID:()=>String(calls.length)}});
 const mount=()=>{
  const row=node();api.mount(row,sku,()=>updates.push(sku.stock));
  const panel=row.children[0], [,form,status,,history]=panel.children;
  const [,direction,,amount,,reason,save]=form.children;
  const submit=()=>form.events.submit({preventDefault(){}});
  const open=async()=>{panel.events.toggle();await new Promise(r=>setImmediate(r));};
  return {panel,direction,amount,reason,save,status,history,submit,open};
 };
 return {api,calls,updates,mount};
}
const countFixture=n=>({stock:n,reservedStock:2,availableStock:n-2,movements:[
 {created_at:'2026-12-01T00:00:00Z',delta:1,reason:'نمونهٔ قبلی',resulting_on_hand:n}
]});

test('stock role loss clears prior reasons and prevents resubmission of an uncertain adjustment',async()=>{
 for(const code of [401,403,404]){
  const {mount,calls}=stockForm(),box=mount();
  await box.open();calls[0].reply(200,countFixture(6));await new Promise(r=>setImmediate(r));
  assert.equal(box.history.children.length,1);
  box.amount.value='۳';box.reason.value='اصلاح نمونه';
  const sent=box.submit();calls[1].reply(503);await sent;
  assert.match(box.save.textContent,/دوباره/);
  const retry=box.submit();calls[2].reply(code);await retry;
  assert.equal(calls[1].options.headers['Idempotency-Key'],calls[2].options.headers['Idempotency-Key']);
  assert.equal(calls[1].options.body,calls[2].options.body);
  assert.equal(box.history.children.length,0);
  assert.equal(box.reason.value,'');
  assert.ok(box.save.disabled&&box.reason.disabled);
  assert.match(box.status.textContent,/دسترسی/);
  await box.submit();await box.open();assert.equal(calls.length,3);
 }
});

test('stock: rejected history after saving clears the form without reporting that the write failed',async()=>{
 const {mount,calls}=stockForm(),box=mount();
 await box.open();calls[0].reply(200,countFixture(7));await flush();
 box.amount.value='۲';box.reason.value='کاهش نمونه';box.direction.value='subtract';
 const pending=box.submit();
 assert.equal(JSON.parse(calls[1].options.body).delta,-2);
 calls[1].reply(201,{replayed:false});await flush();
 calls[2].reply(404);await pending;
 assert.match(box.status.textContent,/ثبت شد.*دسترسی/);
 assert.equal(box.history.children.length,0);
 assert.equal(box.reason.value,'');assert.equal(box.save.disabled,true);
 await box.submit();assert.equal(calls.length,3);
});

test('inventory: a late read cannot replace a newer receipt and an obsolete form cannot clear a new intent',async()=>{
 const {mount,api,calls,updates}=stockForm(),first=mount();
 await first.open();
 first.amount.value='٢';first.reason.value='ورود نمونه';
 const saved=first.submit();
 await first.submit();assert.equal(calls.length,2);
 calls[1].reply(201,{replayed:false});await new Promise(r=>setImmediate(r));
 calls[2].reply(200,countFixture(8));await saved;
 calls[0].reply(200,countFixture(6));await new Promise(r=>setImmediate(r));
 assert.deepEqual(updates,[8]);
 first.amount.value='۱';first.reason.value='پیش از خروج';
 const pending=first.submit();
 api.logout();
 const second=mount();second.amount.value='۲';second.reason.value='نمونهٔ دوم';
 const next=second.submit();
 calls[4].reply(503);await next;
 calls[3].reply(201);await new Promise(r=>setImmediate(r));
 assert.equal(calls.length,5);
 await pending;
 const repeat=second.submit();
 assert.equal(calls[4].options.headers['Idempotency-Key'],calls[5].options.headers['Idempotency-Key']);
 calls[5].reply(200,{replayed:true});await new Promise(r=>setImmediate(r));
 calls[6].reply(200,countFixture(10));await repeat;
 assert.match(second.status.textContent,/قبلاً/);
 assert.deepEqual(updates,[8,10]);
 api.changeStore();await second.submit();assert.equal(calls.length,7);
});

if(process.env.COMMERCE_BROWSER_TEST==='1')test('RTL stock actions: keyboard, mobile layout and export scope',async()=>{
 const {chromium}=await import('playwright-core');
 const browser=await chromium.launch();
 try{
  for(const width of [320,1280]){
   const page=await browser.newPage({viewport:{width,height:820}});
   await page.setContent(html.replace(/<(?:link|script)\b[^>]*>(?:<\/script>)?/g,''));
   await page.addStyleTag({content:asset('css')});
   await page.addScriptTag({content:`
    const fetch=async path=>{
     if(!path.includes('/stock-alerts?'))return new Promise(()=>{}); // Do not mount a session over the fixture.
     if(window.denyStock)return {ok:false,status:404,json:async()=>({message:'missing'})};
     const filter=new URL(path,'https://example.invalid').searchParams.get('filter');
     return {ok:true,json:async()=>({...${JSON.stringify(result('empty','نمونه'))},filter})};
    };
    ${source}
    by('workspace').hidden=false;resetDashboard();
    renderDashboard('/one',++viewCounter,${JSON.stringify(stats)},returnMetricsRevision);
   `});
   const buttons=page.locator('#stockActions button');
   await buttons.first().waitFor({timeout:5000});
   assert.equal(await buttons.count(),2);
   assert.ok(await buttons.evaluateAll(xs=>xs.every(x=>x.offsetHeight>=44&&x.getBoundingClientRect().left>=0&&x.getBoundingClientRect().right<=innerWidth)));
   for(const [i,filter] of ['empty','low'].entries()){
    await buttons.nth(i).press('Enter');
    await page.locator('#stockAlertsCsv[href$="filter='+filter+'"]:visible').waitFor({timeout:5000});
    assert.equal(await page.locator('#stockAlertsFilter').inputValue(),filter);
    assert.equal(await page.locator('#stockAlertsFilter:focus').count(),1);
   }
   await page.evaluate(()=>{window.denyStock=true;});
   await page.locator('#stockAlertsRefresh').click();
   await page.locator('#dashboard').waitFor({state:'hidden',timeout:5000});
   assert.match(await page.locator('#status').textContent(),/دسترسی/);
   assert.equal(await page.locator('#metrics span,#stockAlertsRows li,#stockActions button').count(),0);
   assert.equal(await page.locator('#dashboard a[href]').count(),0);
   assert.equal(await page.locator('#dashboardShortcut').isVisible(),false);
   await page.close();
  }
 }finally{await browser.close();}
});
