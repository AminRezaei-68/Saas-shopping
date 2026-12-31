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
