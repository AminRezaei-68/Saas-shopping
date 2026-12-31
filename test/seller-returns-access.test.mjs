import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const asset=ext=>readFileSync(new URL('../src/assets/seller.'+ext,import.meta.url),'utf8');
const js=asset('js'),html=asset('html');
const row=(id,decision=null)=>({id,order_id:'sample-'+id,decision,received_at:null});
const stats={awaiting_decision:'1',awaiting_receipt:'0',received_simulated:'0',declined:'0'};
const boot=`
 ({mount(prefix){
   ++viewCounter;by('workspace').hidden=false;resetDashboard();
   by('dashboard').hidden=false;
   for(const id of ['catalogExport','opsReportCsv','stockAlertsCsv']){
    by(id).href=prefix+'/fixture.csv';by(id).hidden=false;
   }
   renderReturnMetrics(${JSON.stringify(stats)});
   return loadReturns(prefix,viewCounter);
  },
  refresh:()=>loadReturns('/one',viewCounter),
  clear(){++viewCounter;resetDashboard();by('workspace').hidden=true;}
 })`;

// Only fixture replies; unrelated requests (including automatic sign-in) stay pending.
function fixture(){
 const waiting=[],nodes=new Map();
 const make=()=>({hidden:false,children:[],textContent:'',events:{},
  append(...items){this.children.push(...items);},replaceChildren(){this.children=[];this.textContent='';},
  setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];},
  addEventListener(k,f){this.events[k]=f;},querySelectorAll(){return [];}
 });
 for(const [,id] of html.matchAll(/\bid="([^"]+)"/g))nodes.set(id,{...make(),id});
 const get=id=>{assert.ok(nodes.has(id),id);return nodes.get(id);};
 const fetch=(path,options)=>new Promise(resolve=>{
  if(!path.startsWith('/one/')&&!path.startsWith('/two/'))return;
  waiting.push({path,options,reply:(data,status=200)=>resolve({ok:status===200,status,json:async()=>data})});
 });
 const api=runInNewContext(js+boot,{document:{getElementById:get,createElement:make},MutationObserver:class{observe(){}},fetch,URLSearchParams});
 const rows=get('returnsRows'),queue=get('returnsQueue');
 queue.hidden=true;
 return {api,get,waiting,rows,queue};
}

test('late return lists and actions cannot repopulate a different store or a signed-out view',async()=>{
 const {api,rows,waiting,queue,get}=fixture();
 const mounted=api.mount('/one');
 waiting.shift().reply([row('first')]);await mounted;
 const approve=rows.children[0].children.at(-1).children[0];
 const late=api.refresh(),recent=api.refresh();
 const [old,last]=waiting.splice(0);
 last.reply([row('latest','approved')]);await recent;
 old.reply([row('stale')]);await late;
 assert.equal(rows.children[0].children.find(x=>x.dir==='ltr').textContent,'sample-latest');
 await approve.events.click();assert.equal(waiting.length,0);
 const receive=rows.children[0].children.at(-1);
 const post=receive.events.click();
 assert.equal(waiting[0].path,'/one/local-returns/latest/received');
 const other=api.mount('/two');
 assert.equal(rows.children.length,0);assert.equal(queue.hidden,true);
 waiting.pop().reply([row('second')]);await other;
 waiting.shift().reply({message:'stale'},404);await post;
 assert.equal(rows.children[0].children.find(x=>x.dir==='ltr').textContent,'sample-second');
 assert.equal(get('status').textContent,'');
 const pending=api.refresh();api.clear();waiting.shift().reply([row('late')]);await pending;
 assert.equal(queue.hidden,true);assert.equal(rows.children.length,0);
 assert.equal(get('returnMetricCells').children.length,0);
});

test('access loss clears decisions, receipts, summary and export URLs even if a parallel read succeeds',async()=>{
 for(const status of [401,403,404]){
  for(const action of ['decide','received']){
   const {api,rows,waiting,queue,get}=fixture();
   const mounting=api.mount('/one');
   waiting.shift().reply([row('one',action==='received'?'approved':null)]);await mounting;
   const last=rows.children[0].children.at(-1);
   const command=(action==='received'?last:last.children[0]).events.click();
   assert.equal(waiting[0].path,'/one/local-returns/one/'+action);
   waiting.shift().reply({message:'denied'},status);await command;
   assert.equal(queue.hidden,true);assert.equal(rows.children.length,0);
   assert.equal(get('returnMetricCells').children.length,0);
   for(const id of ['catalogExport','stockAlertsCsv','opsReportCsv']){
    assert.equal(get(id).href,undefined);assert.equal(get(id).hidden,true);
   }
   assert.match(get('status').textContent,/دسترسی/);
  }
 }
 const {api,waiting,rows,get,queue}=fixture();
 const mounted=api.mount('/one');
 waiting.shift().reply([row('case')]);await mounted;
 const saved=rows.children[0].children.at(-1).children[0].events.click();
 waiting.shift().reply({});await new Promise(r=>setImmediate(r));
 assert.equal(waiting.length,2);
 waiting.find(x=>x.path.endsWith('/local-returns')).reply({},404);
 await new Promise(r=>setImmediate(r));
 waiting.find(x=>x.path.endsWith('/overview')).reply({operations:{returns:stats}});
 await saved;
 assert.equal(queue.hidden,true);assert.equal(rows.children.length,0);
 assert.equal(get('returnMetrics').hidden,true);
});

test('competing decision refreshes both the queue and counts; failure hides the obsolete controls',async()=>{
 const {api,waiting,rows,get,queue}=fixture();
 const mounted=api.mount('/one');
 waiting.shift().reply([row('case')]);await mounted;
 const buttons=rows.children[0].children.at(-1).children;
 const pending=buttons[1].events.click();
 assert.ok(buttons.every(x=>x.disabled));
 assert.equal(JSON.parse(waiting[0].options.body).decision,'declined');
 waiting.shift().reply({message:'conflict'},409);await new Promise(r=>setImmediate(r));
 waiting.find(x=>x.path.endsWith('/overview')).reply({operations:{returns:{...stats,awaiting_decision:'0',awaiting_receipt:'1'}}});
 waiting.find(x=>x.path.endsWith('/local-returns')).reply([row('case','approved')]);
 await pending;
 assert.match(get('returnsStatus').textContent,/تغییر/);
 assert.match(get('returnMetricCells').children[1].textContent,/۱/);
 assert.equal(rows.children[0].children.at(-1).textContent,'ثبت دریافت آزمایشی');
 const refresh=api.refresh();waiting.at(-1).reply({},503);await refresh;
 assert.equal(rows.children.length,0);assert.equal(queue.hidden,true);
 assert.match(get('status').textContent,/تازه کنید/);
});
