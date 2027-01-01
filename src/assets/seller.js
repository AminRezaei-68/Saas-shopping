'use strict';
const by=(id)=>document.getElementById(id);
const show=(message)=>{by('status').textContent=message??'';};
let selected=undefined, agreement=undefined, shops=[], candidate=null, themeState=null, viewCounter=0;
let needsCorrection=null,returnMetricsRevision=0,returnQueueRevision=0,previewRevision=0,draftHistoryRevision=0;
let queuedInstallmentPrice=null;
const stockIntents=new Map();
const label={draft:'پیش‌نویس',published:'منتشرشده',archived:'بایگانی',submitted:'در صف بازبینی',needs_changes:'نیاز به اصلاح',approved:'تأییدشده',rejected:'ردشده'};
async function request(path,method='GET',value,headers={}){
 const r=await fetch(path,{method,headers:{...(value?{'Content-Type':'application/json'}:{}),...headers},body:value?JSON.stringify(value):undefined});
 if(r.ok)return r.json();
 // Keep the HTTP status even if the session expired with an empty response.
 const x=await r.json().catch(()=>null);
 throw Object.assign(new Error(x?.message??'درخواست انجام نشد.'),{status:r.status,code:x?.code});
}
function list(el,items,render){
 el.replaceChildren();
 for(const x of items){const li=document.createElement('li');li.textContent=render(x);el.append(li);}
}
function openWorkspace(signedIn){by('sign-in').hidden=signedIn;by('workspace').hidden=!signedIn;by('sellerIntro').hidden=signedIn&&shops.length>0;}
const billingStates={not_configured:'هنوز پلنی ثبت نشده است.',scheduled:'اشتراک برای آینده ثبت شده است.',trial:'دورهٔ آزمایشی',active:'فعال',grace:'مهلت تمدید',expired:'منقضی',cancelled:'لغوشده'};
async function loadBilling(chosen,view){
 const same=()=>view===viewCounter&&selected?.id===chosen.id&&!by('workspace').hidden;
 try{
  const result=await request('/api/tenants/'+chosen.tenant+'/subscription');
  if(!same())return;
  by('billingState').textContent=billingStates[result.state]??'وضعیت نامشخص';
  const date=new Intl.DateTimeFormat('fa-IR',{calendar:'persian',timeZone:'Asia/Tehran',dateStyle:'medium',timeStyle:'short'});
  const amount=new Intl.NumberFormat('fa-IR');
  const current=result.current;
  const value=current&&BigInt(current.price_irr);
  const end=current&&(result.state==='grace'?current.grace_ends_at:current.ends_at);
  by('billingPlan').textContent=current?(current.title+' • '+(current.kind==='trial'?'بدون دریافت وجه':amount.format(value/10n)+(value%10n?'٫'+amount.format(value%10n):'')+' تومان (قیمت پلن)')+' • پایان دوره: '+date.format(new Date(end))+(current.ends_without_grace&&['trial','active'].includes(result.state)?' • تمدید خودکار انجام نمی‌شود.':'')):'';
  by('billingNext').textContent=result.next?('پلن بعدی: '+result.next.title+' از '+date.format(new Date(result.next.starts_at))):'';
  const limits=by('billingLimits'),rows=by('billingLimitsRows');
  limits.hidden=!current;
  rows.replaceChildren();
  if(current){
   const n=value=>amount.format(BigInt(value));
   const usage=result.usage;
   const ratio=(seen,limit)=>seen==null?'نامشخص (سقف: '+n(limit)+')':n(seen)+' از '+n(limit)+(BigInt(seen)>BigInt(limit)?' (بیشتر از سقف پلن)':'');
   list(rows,['تعداد کالا: '+ratio(usage?.products,current.product_limit),'فضای عکس کالا (بایت): '+ratio(usage?.storage_bytes,current.storage_limit_bytes),
    'حساب‌های فعال تیم: '+ratio(usage?.staff,current.staff_limit),'تعداد فروشگاه‌ها: '+ratio(usage?.stores,current.store_limit)],x=>x);
  }

  by('billing').hidden=false;
 }catch(e){
  if(e.status===404||!same())return;
  by('billingState').textContent='وضعیت اشتراک در دسترس نیست.';
  by('billing').hidden=false;
 }
}
const parseToman=value=>{
   const normalized=value.trim().replace(/[۰-۹٠-٩]/g,c=>String(c.charCodeAt(0)-(c.charCodeAt(0)>=1776?1776:1632))).replace(/[٬,]/g,'').replace('٫','.');
   if(!/^\d{1,17}(?:\.\d)?$/.test(normalized))return null;
   const [whole,decimal='0']=normalized.split('.');
   return String(BigInt(whole)*10n+BigInt(decimal));
  };
const installmentInterval=(step,fmt)=>step===1?'ماهانه':'هر '+fmt.format(step)+' ماه';
function configureInstallmentPreview(prefix,view){
 const box=by('installmentPreview'),form=by('installmentPreviewForm'),status=by('installmentPreviewStatus'),rows=by('installmentPreviewRows');
 const current=()=>view===viewCounter&&!by('workspace').hidden;
 const money=new Intl.NumberFormat('fa-IR');
 const toman=value=>{const n=BigInt(value);return money.format(n/10n)+(n%10n?'٫'+money.format(n%10n):'')+' تومان';};
 const faDigits=text=>String(text).replace(/[0-9]/g,x=>'۰۱۲۳۴۵۶۷۸۹'[x]);
 form.oninput=()=>{status.textContent='';rows.replaceChildren();};
 form.onsubmit=async e=>{
  e.preventDefault();if(!current())return;
  const button=form.querySelector('button');if(button.disabled)return;
  status.textContent='';rows.replaceChildren();
  const data=new FormData(form),cashIrr=parseToman(data.get('cash')),totalIrr=parseToman(data.get('total')),downIrr=parseToman(data.get('down'));
  const countText=data.get('count').trim().replace(/[۰-۹٠-٩]/g,c=>String(c.charCodeAt(0)-(c.charCodeAt(0)>=1776?1776:1632)));
  if(!cashIrr||!totalIrr||!downIrr||!/^\d{1,2}$/.test(countText)){status.textContent='مبلغ‌ها را به تومان و تعداد را به‌صورت عدد وارد کنید.';return;}
  const revision=++previewRevision;for(const x of form.elements)x.disabled=true;
  try{
   const x=await request(prefix+'/installment-preview','POST',{cashIrr,totalIrr,downIrr,count:Number(countText),stepMonths:Number(data.get('step'))});
   if(!current()||revision!==previewRevision)return;
   if(x.simulation!==true||x.contractCreated!==false||x.moneyReceived!==false||!Array.isArray(x.lines))throw new Error('برآورد معتبر نرسید.');
   const date=new Intl.DateTimeFormat('fa-IR',{calendar:'persian',timeZone:'Asia/Tehran',dateStyle:'medium'});
   status.textContent='برآورد از '+date.format(new Date(x.referenceAt))+' • فاصلهٔ قسط‌ها: '+installmentInterval(x.stepMonths,money)+' • پیش‌پرداخت: '+toman(x.downIrr)+' • کل پرداخت: '+toman(x.totalIrr)+' • تفاوت با خرید نقدی: '+toman(x.financingDifferenceIrr);
   list(rows,x.lines,line=>'قسط '+money.format(line.sequence)+' • '+toman(line.unitsIrr)+' • سررسید '+faDigits(line.jalali.replaceAll('-','/')));
  }catch(e){if(current()&&revision===previewRevision)status.textContent=e.message;}
  finally{if(current()&&revision===previewRevision)for(const x of form.elements)x.disabled=false;}
 };
 box.hidden=false;
}
const draftConditionLabels={
 eligibility:{unset:'تعیین نشده',manual_review:'بررسی انسانی پیش‌بینی شده'},
 documents:{unset:'تعیین نشده',separate_review:'مدارک در فرایند جدا بررسی شوند',none_in_demo:'در نمونه مدرکی درخواست نمی‌شود'},
 guarantee:{unset:'تعیین نشده',separate_review:'تضمین جداگانه بررسی شود',none_in_demo:'در نمونه تضمینی درخواست نمی‌شود'}
};
function printDraftConditions(x){
 return [['eligibility','شیوهٔ بررسی'],['documents','مدارک'],['guarantee','تضمین']].map(([key,title])=>
  title+': '+(draftConditionLabels[key][x.conditions?.[key]]??'تعیین نشده'));
}
function installmentConditionsChecklist(x){
 const labels={eligibility:'شیوهٔ بررسی درخواست',documents:'وضعیت مدارک',guarantee:'وضعیت تضمین'};
 const missing=Array.isArray(x.missingConditions)?x.missingConditions.filter(k=>Object.hasOwn(labels,k)):null;
 const box=document.createElement('div'),text=document.createElement('p');
 box.className='installment-condition-checklist';
 if(missing?.length){
  text.textContent='شروط تعیین‌نشده در این نسخه:';
  const ul=document.createElement('ul');list(ul,missing,key=>labels[key]);
  box.append(text,ul);
 }else{
  text.textContent=missing&&x.exampleConditionsComplete===true?
   'هر سه شرط نمونه مشخص است؛ به معنی مجوز انتشار یا تأیید اعتبار نیست.':
   'وضعیت تکمیل شروط نمونه مشخص نیست.';
  box.append(text);
 }
 return box;
}
function showInstallmentCard(x,title,toman,money){
 const dialog=by('installmentCard'),body=by('installmentCardBody');
 if(dialog.open)return;
 const name=document.createElement('h4'), warning=document.createElement('p'), summary=document.createElement('dl');
 const terms=document.createElement('details'), termLabel=document.createElement('summary'), schedule=document.createElement('ol');
 name.textContent=title;
 warning.textContent=x.priceState==='matches'?'مبلغ‌ها نمونه‌اند و درخواست اعتبار یا خرید ایجاد نمی‌کنند.':
  'این پیش‌نمایش مربوط به قیمت ثبت‌شدهٔ نسخه است، نه قیمت امروز کالا.';
 for(const [label,value] of [
  ['قیمت نقدی این نسخه',toman(x.cashIrr)],['مبلغ کل اقساط',toman(x.totalIrr)],
  ['پیش‌پرداخت',toman(x.downIrr)],['تعداد اقساط',money.format(x.count)],['فاصلهٔ اقساط',installmentInterval(x.stepMonths,money)],
  ['تفاوت با قیمت نقدی',toman(BigInt(x.totalIrr)-BigInt(x.cashIrr))]
 ]){
  const dt=document.createElement('dt'),dd=document.createElement('dd');
  dt.textContent=label;dd.textContent=value;summary.append(dt,dd);
 }
 termLabel.textContent='مبلغ هر قسط و سررسید نمونه';
 list(schedule,x.schedule,r=>'قسط '+money.format(r.sequence)+' • '+toman(r.unitsIrr)+' • '+r.jalali.replace(/[0-9]/g,n=>'۰۱۲۳۴۵۶۷۸۹'[n]).replaceAll('-','/'));
 const conditions=document.createElement('ul');conditions.setAttribute('aria-label','شروط نمونهٔ نسخه');
 list(conditions,printDraftConditions(x),value=>value);
 terms.append(termLabel,schedule);body.replaceChildren(name,warning,summary,conditions,installmentConditionsChecklist(x),terms);dialog.showModal();
}
by('closeInstallmentCard').addEventListener('click',()=>by('installmentCard').close());
by('installmentCard').addEventListener('close',()=>by('installmentCardBody').replaceChildren());

function setupOrderActivity(prefix,view){
 const box=by('orderActivity'),days=by('activityDays'),rank=by('activityRank'),status=by('activityStatus');
 const result=by('activityResult'),metrics=by('activityMetrics'),products=by('activityProducts');
 const fa=new Intl.NumberFormat('fa-IR');
 const generation=dashboardRevision;
 const mounted=()=>generation===dashboardRevision&&view===viewCounter&&!by('workspace').hidden;
 const current=()=>mounted()&&box.open;
 let revision=0,data=null;
 const renderRank=()=>{
  const items=rank.value==='least'?data.least:data.most;
  products.replaceChildren();
  by('activityEmpty').hidden=items.length>0;
  for(const item of items){
   const li=document.createElement('li'),title=document.createElement('bdi'),count=document.createElement('strong');
   title.textContent=item.title;count.textContent=fa.format(BigInt(item.units))+' عدد';
   li.append(title,count);products.append(li);
  }
 };
 const load=async()=>{
  if(!current())return;
  const sent=++revision;
  data=null;result.hidden=true;status.textContent='در حال دریافت گزارش…';
  try{
   const next=await request(prefix+'/order-activity?days='+days.value);
   if(!current()||sent!==revision)return;
   data=next;
   metrics.replaceChildren();
   for(const [name,value] of [['سفارش لغونشده',data.orders],['واحد کالا',data.units],['سفارش لغوشده',data.cancelled],['کالای منتشرشده بدون سفارش',data.withoutOrders]]){
    const cell=document.createElement('span'),count=document.createElement('strong');
    count.textContent=fa.format(BigInt(value));cell.append(name,count);metrics.append(cell);
   }
   renderTrend('orderTrend',data.daily,'orders');
   renderRank();
   result.hidden=false;
   status.textContent='گزارش '+days.selectedOptions[0].textContent+' آماده است.';
  }catch(error){
   if(!mounted()||sent!==revision)return;
   if(reportAccessLost(error)){hideRestrictedReports();return;}
   if(box.open){
    data=null;result.hidden=true;
    status.textContent='گزارش دریافت نشد. «به‌روزرسانی گزارش» را بزنید.';
   }
  }
 };
 box.hidden=false;days.value='7';rank.value='most';
 box.ontoggle=()=>{if(box.open)void load();else revision++;};
 days.onchange=load;by('activityRefresh').onclick=load;
 rank.onchange=()=>{if(current()&&data)renderRank();};
}

function renderTrend(id,series,key){
 const fa=new Intl.NumberFormat('fa-IR');
 const max=Math.max(1,...series.map(x=>Number(x[key])));
 const localDay=new Intl.DateTimeFormat('fa-IR',{calendar:'persian',timeZone:'Asia/Tehran',month:'short',day:'numeric'});
 by(id).replaceChildren();
 for(const x of series){
  const li=document.createElement('li'),m=document.createElement('meter'),title=document.createElement('span');
  title.textContent=localDay.format(new Date(x.day+'T12:00:00Z'))+': '+fa.format(BigInt(x[key]));
  m.min=0;m.max=max;m.value=Number(x[key]);m.setAttribute('aria-label',title.textContent);li.append(title,m);by(id).append(li);
 }
}

// Retire in-flight reports on access loss without invalidating the rest of the store.
let dashboardRevision=0;
function resetDashboard(){
 ++dashboardRevision;
 clearReturns();
 by('dashboard').hidden=by('dashboardShortcut').hidden=true;
 for(const id of ['metrics','draftTrend','activityMetrics','activityProducts','orderTrend','stockAlertsRows','returnMetricCells','stockActions'])by(id).replaceChildren();
 for(const id of ['orderActivity','stockAlerts']){
  const box=by(id);box.hidden=true;box.ontoggle=null;box.open=false;
 }
 for(const id of ['activityResult','returnMetrics','stockActions','stockAlertsPrev','stockAlertsNext'])by(id).hidden=true;
 for(const id of ['activityStatus','stockAlertsStatus'])by(id).textContent='';
 for(const id of ['opsReportCsv','catalogExport','stockAlertsCsv','opsReport']){
  by(id).removeAttribute('href');by(id).hidden=true;
 }
 for(const id of ['stockAlertsPrev','stockAlertsNext','stockAlertsRefresh','activityRefresh'])by(id).onclick=null;
 for(const id of ['stockAlertsFilter','activityDays','activityRank'])by(id).onchange=null;
}

function setupStockAlerts(prefix,view,levels){
 const box=by('stockAlerts'),filter=by('stockAlertsFilter'),rows=by('stockAlertsRows'),status=by('stockAlertsStatus');
 const prev=by('stockAlertsPrev'),next=by('stockAlertsNext'),refresh=by('stockAlertsRefresh'),csv=by('stockAlertsCsv');
 const fa=new Intl.NumberFormat('fa-IR');
 const generation=dashboardRevision;
 const same=()=>generation===dashboardRevision&&view===viewCounter&&!by('workspace').hidden;
 let revision=0,page=1;
 box.hidden=false;filter.value='all';prev.hidden=next.hidden=csv.hidden=true;rows.replaceChildren();status.textContent='';
 const load=async requested=>{
  if(!same()||!box.open)return;
  page=requested;
  const sent=++revision;
  rows.replaceChildren();prev.hidden=next.hidden=csv.hidden=true;csv.removeAttribute('href');status.textContent='در حال بارگیری موجودی…';
  try{
   const result=await request(prefix+'/stock-alerts?'+new URLSearchParams({filter:filter.value,page:String(requested)}));
   if(!same()||sent!==revision||!box.open)return;
   const total=BigInt(result.total);
   if(counts.has(result.filter))counts.get(result.filter).textContent=fa.format(total);
   if(!result.items.length&&requested>1){void load(1);return;}
   status.textContent=total===0n?'گونه‌ای در این وضعیت نیست.':
    'صفحهٔ '+fa.format(requested)+' • '+fa.format(total)+' گونه';
   list(rows,result.items,x=>x.title+' • '+x.label+' • کد '+x.code+' • موجودی فیزیکی: '+fa.format(BigInt(x.stock))+
    ' • رزروشده: '+fa.format(BigInt(x.reservedStock))+' • آزاد: '+fa.format(BigInt(x.availableStock)));
   prev.hidden=requested===1;next.hidden=BigInt(requested*result.pageSize)>=total;
   if(total>0n&&total<=2000n)csv.href=prefix+'/stock-alerts.csv?'+new URLSearchParams({filter:result.filter});
   csv.hidden=total===0n||total>2000n;
   if(total>2000n)status.textContent+=' • برای دانلود، فیلتری با حداکثر ۲٬۰۰۰ گونه انتخاب کنید.';

  }catch(error){
   if(!same()||sent!==revision)return;
   if(reportAccessLost(error)){hideRestrictedReports();return;}
   if(box.open)status.textContent=error.message;
  }
 };
 // Opening a closed panel triggers toggle; an already open panel needs an explicit reload.
 const actions=by('stockActions'),counts=new Map();
 for(const [value,title] of [['empty','ناموجود'],['low','کم‌موجود']]){
  const button=document.createElement('button');
  button.type='button';button.className='secondary';
  button.setAttribute('aria-controls',box.id);
  const count=document.createElement('strong');
  counts.set(value,count);
  count.textContent=fa.format(BigInt(levels[value]));
  button.append(title+' ',count,' گونه');
  button.onclick=()=>{
   if(!same()||box.hidden)return;
   filter.value=value;
   if(box.open)void load(1);else box.open=true;
   filter.focus();
  };
  actions.append(button);
 }
 actions.hidden=false;
 box.ontoggle=()=>{if(box.open)void load(1);else revision++;};
 filter.onchange=()=>void load(1);
 prev.onclick=()=>{if(!prev.hidden)void load(page-1);};
 next.onclick=()=>{if(!next.hidden)void load(page+1);};
 refresh.onclick=()=>void load(page);
}

function refreshInstallmentsAfterPrice(prefix,view,skuId){
 if(view!==viewCounter||by('workspace').hidden||by('installmentDraftBox').hidden)return;
 const form=by('installmentDraftForm');
 if(form.querySelector('button').disabled){queuedInstallmentPrice={prefix,view,skuId};return;}
 queuedInstallmentPrice=null;
 void loadInstallmentDrafts(prefix,view,{preserveStatus:true,preferred:by('installmentDraftSku').value,changedSku:skuId});
}

async function loadInstallmentDrafts(prefix,view,{preserveStatus=false,preferred,changedSku}={}){
 const box=by('installmentDraftBox'),form=by('installmentDraftForm'),message=by('installmentDraftStatus');
 const field=by('installmentDraftSku'),cash=by('installmentDraftCash'),rows=by('installmentDraftRows');
 const filter=by('installmentDraftView'),queueStatus=by('installmentDraftQueue'),revision=++draftHistoryRevision;
 const sameStore=()=>view===viewCounter&&!by('workspace').hidden;
 const current=()=>sameStore()&&revision===draftHistoryRevision;
 const money=new Intl.NumberFormat('fa-IR');
 const toman=value=>{const n=BigInt(value);return money.format(n/10n)+(n%10n?'٫'+money.format(n%10n):'')+' تومان';};
 const path=prefix+'/installment-drafts';
 try{
  const queue=filter.value==='waiting';
  const result=await request(path+(queue?'?view=waiting':''));if(!current())return;
  const {skus,drafts,waitingCount}=result,names=new Map(skus.map(x=>[x.id,x]));
  const opened=changedSku?new Set([...rows.querySelectorAll('details[data-draft-id][open]')].map(x=>x.dataset.draftId)):new Set();
  const selection=changedSku?field.value:preferred;
  filter.onchange=()=>{
   rows.replaceChildren();queueStatus.textContent='در حال به‌روزرسانی فهرست…';
   void loadInstallmentDrafts(prefix,view,{preserveStatus:true,preferred:field.value});
  };
  queueStatus.textContent=waitingCount==='0'?'طرح معتبری در انتظار بازبینی نیست.':
   money.format(BigInt(waitingCount))+' طرح در انتظار بازبینی داخلی'+(drafts.length===25?' • نمایش حداکثر ۲۵ نسخه':'');
  field.replaceChildren(new Option('انتخاب کالا',''),...skus.map(x=>new Option(x.title+' • '+x.label,x.id)));
  if(selection&&names.has(selection))field.value=selection;
  const updateCash=()=>{const x=names.get(field.value);cash.textContent=x?'قیمت نقدی کالا: '+toman(x.cashIrr):'';};
  field.onchange=updateCash;updateCash();
  rows.replaceChildren();
  for(const x of drafts){
   const item=document.createElement('li'), details=document.createElement('details'), summary=document.createElement('summary');
   details.dataset.draftId=x.id;details.open=opened.has(x.id);
   const title=x.title&&x.label?x.title+' • '+x.label:'گونهٔ خارج از فهرست فعلی';
   summary.textContent=title+' • نسخهٔ '+money.format(x.version)+' • '+toman(x.totalIrr)+' • منتشر نشده';
   details.append(summary);
   const amounts=document.createElement('ul'), dates=document.createElement('ol');
   list(amounts,[
    'قیمت نقدی ثبت‌شده در این نسخه: '+toman(x.cashIrr),
    'قیمت نقدی امروز: '+(x.currentCashIrr===null?'در دسترس نیست':toman(x.currentCashIrr)),
    'مبلغ کل طرح: '+toman(x.totalIrr),
    'پیش‌پرداخت: '+toman(x.downIrr),
    'فاصلهٔ اقساط: '+installmentInterval(x.stepMonths,money),
    'تفاوت با قیمت نقدی همین نسخه: '+toman(BigInt(x.totalIrr)-BigInt(x.cashIrr))
   ],y=>y);
   const note=document.createElement('p');
   note.textContent={
    changed:'قیمت نقدی کالا عوض شده است؛ این نسخه با قیمت پیشین نگه داشته شد.',
    revision_changed:'مبلغ به عدد قبلی برگشته، اما قیمت در این فاصله تغییر کرده است. برای بازبینی، نسخهٔ تازه بسازید.',
    untracked:'این پیش‌نویس پیش از ثبت نسخهٔ قیمت ساخته شده است. برای بازبینی، نسخهٔ تازه بسازید.',
    unavailable:'این گونه فعلاً قیمت نقدیِ قابل استفاده برای طرح تازه ندارد.',
    matches:'قیمت نقدی این نسخه با قیمت امروز یکسان است.'
   }[x.priceState]??'وضعیت قیمت مشخص نیست.';
   const label=document.createElement('p');label.textContent='سررسیدهای نمونه در زمان ساخت نسخه؛ قرارداد یا پرداختی ثبت نشده است.';
   dates.setAttribute('aria-label','جدول اقساط این نسخه');
   list(dates,x.schedule,line=>'قسط '+money.format(line.sequence)+' • '+toman(line.unitsIrr)+' • '+line.jalali.replace(/[0-9]/g,n=>'۰۱۲۳۴۵۶۷۸۹'[n]).replaceAll('-','/'));
   const conditions=document.createElement('ul');conditions.setAttribute('aria-label','شروط نمونهٔ نسخه');
   list(conditions,printDraftConditions(x),value=>value);
   details.append(amounts,note,conditions,installmentConditionsChecklist(x),label,dates);
   const review=document.createElement('p');
   const reviewLabels={
    submitted:'برای بازبینی داخلی ثبت شد؛ منتشر نشده است.',
    superseded:'این نسخه برای بازبینی ثبت شده بود؛ نسخهٔ تازه‌تری وجود دارد.',
    needs_update:'این نسخه برای بازبینی ثبت شده بود؛ قیمت امروز نیاز به بررسی دوباره دارد.',
    not_submitted:x.canSubmitReview?'آمادهٔ ارسال برای بازبینی داخلی.':'فقط آخرین نسخه با قیمت فعلی قابل بازبینی است.'
   };
   review.textContent=reviewLabels[x.reviewState]??'وضعیت بازبینی نامشخص است.';details.append(review);
   if(x.canSubmitReview){
    const send=document.createElement('button');send.type='button';send.textContent='ارسال برای بازبینی داخلی';
    send.addEventListener('click',async()=>{
     if(send.disabled||!current())return;
     send.disabled=true;
     try{
      const answer=await request(path+'/'+encodeURIComponent(x.id)+'/review','POST',{});
      if(!current())return;
      if(answer.published!==false||answer.contractCreated!==false)throw new Error('نتیجهٔ معتبر نرسید.');
      message.textContent='برای بازبینی داخلی ثبت شد؛ منتشر نشده است.';
      await loadInstallmentDrafts(prefix,view,{preserveStatus:true,preferred:x.skuId});
     }catch(error){
      if(!current())return;
      message.textContent=error.message;
      if(error.status===409)await loadInstallmentDrafts(prefix,view,{preserveStatus:true,preferred:x.skuId});
      else send.disabled=false;
     }
    });
    details.append(send);
   }
   const decisionLabels={checked:'بررسی شد',changes_requested:'نیازمند اصلاح'};
   const reasonLabels={amounts:'مبلغ‌ها یا پیش‌پرداخت',schedule:'تعداد یا سررسید قسط‌ها',presentation:'شفافیت توضیحات طرح'};
   if(Object.hasOwn(decisionLabels,x.reviewDecision)){
    const result=document.createElement('p');
    result.textContent='نتیجهٔ داخلی این نسخه: '+decisionLabels[x.reviewDecision]+'؛ مجوز انتشار نیست.';
    details.append(result);
    if(x.reviewDecision==='changes_requested'){
     const reason=document.createElement('p');
     reason.textContent='علت اصلاح: '+(reasonLabels[x.reviewReason]??'برای این سابقهٔ قدیمی ثبت نشده است.');
     details.append(reason);
    }
   }
   if(x.canDecideReview){
    const actions=document.createElement('div'),checked=document.createElement('button'),revise=document.createElement('button');
    const edit=document.createElement('div'),reasonLabel=document.createElement('label'),reason=document.createElement('select');
    const confirm=document.createElement('button'),back=document.createElement('button');
    for(const button of [checked,revise,confirm,back]){button.type='button';button.className='secondary';}
    checked.textContent='بررسی شد';revise.textContent='نیازمند اصلاح';
    confirm.textContent='ثبت نیاز به اصلاح';back.textContent='بازگشت';
    reason.id='review-reason-'+x.id;reasonLabel.htmlFor=reason.id;reasonLabel.textContent='علت اصلاح';
    reason.replaceChildren(new Option('انتخاب علت',''),...Object.entries(reasonLabels).map(([k,v])=>new Option(v,k)));
    edit.hidden=true;confirm.disabled=true;
    edit.append(reasonLabel,reason,confirm,back);actions.append(checked,revise,edit);details.append(actions);
    reason.addEventListener('change',()=>{confirm.disabled=!Object.hasOwn(reasonLabels,reason.value);});
    revise.addEventListener('click',()=>{edit.hidden=false;checked.disabled=true;revise.disabled=true;reason.focus();});
    back.addEventListener('click',()=>{edit.hidden=true;checked.disabled=false;revise.disabled=false;revise.focus();});
    const save=async choice=>{
     if(!current()||(choice==='changes_requested'&&!Object.hasOwn(reasonLabels,reason.value)))return;
     for(const control of actions.querySelectorAll('button,select'))control.disabled=true;
     try{
      const payload={decision:choice,...(choice==='changes_requested'?{reason:reason.value}:{})};
      const result=await request(path+'/'+encodeURIComponent(x.id)+'/review-decision','POST',payload);
      if(!current())return;
      if(result.published!==false||result.contractCreated!==false||!Object.hasOwn(decisionLabels,result.decision))
       throw new Error('نتیجهٔ معتبر نرسید.');
      message.textContent='نتیجهٔ داخلی ثبت شد: '+decisionLabels[result.decision]+'؛ طرح منتشر نشده است.';
      await loadInstallmentDrafts(prefix,view,{preserveStatus:true,preferred:x.skuId});
     }catch(error){
      if(!current())return;
      message.textContent=error.message;
      if(error.status===409)await loadInstallmentDrafts(prefix,view,{preserveStatus:true,preferred:x.skuId});
      else{checked.disabled=!edit.hidden;revise.disabled=!edit.hidden;reason.disabled=false;back.disabled=false;confirm.disabled=!reason.value;}
     }
    };
    checked.addEventListener('click',()=>void save('checked'));
    confirm.addEventListener('click',()=>void save('changes_requested'));
   }
   if(x.canExercise){
    const exercise=document.createElement('details'),heading=document.createElement('summary');
    const notice=document.createElement('p'),label=document.createElement('label'),scenario=document.createElement('select');
    const run=document.createElement('button'),status=document.createElement('p');
    heading.textContent='تمرین درخواست اقساط';
    notice.textContent='این تمرین فقط در پنل است. هیچ درخواست، مدرک، نتیجهٔ اعتبار، قرارداد یا پرداختی ثبت نمی‌شود.';
    scenario.id='application-exercise-'+x.id;label.htmlFor=scenario.id;label.textContent='سناریوی نمونه';
    scenario.append(new Option('رسیدن به پایان مسیر نمونه','sample_pass'),new Option('توقف در بررسی شرایط نمونه','sample_stop'));
    run.type='button';run.className='secondary';run.textContent='اجرای تمرین';
    status.setAttribute('role','status');
    exercise.append(heading,notice,label,scenario,run,status);details.append(exercise);
    const balance=document.createElement('details'),balanceHeading=document.createElement('summary');
    const balanceForm=document.createElement('form'),amountLabel=document.createElement('label'),amount=document.createElement('input');
    const calculate=document.createElement('button'),balanceStatus=document.createElement('p'),balanceRows=document.createElement('ol');
    balanceHeading.textContent='پیش‌نمایش ماندهٔ اقساط';
    amount.id='balance-preview-'+x.id;amountLabel.htmlFor=amount.id;amountLabel.textContent='مبلغ فرضی (تومان)';
    amount.inputMode='decimal';amount.maxLength=28;amount.required=true;
    calculate.type='submit';calculate.className='secondary';calculate.textContent='محاسبهٔ مانده';
    balanceStatus.setAttribute('role','status');
    balanceRows.setAttribute('aria-label','ماندهٔ فرضی هر قسط');
    balanceForm.append(amountLabel,amount,calculate);
    balance.append(balanceHeading,balanceForm,balanceStatus,balanceRows);details.append(balance);
    amount.addEventListener('input',()=>{balanceStatus.textContent='';balanceRows.replaceChildren();});
    balanceForm.addEventListener('submit',async event=>{
     event.preventDefault();
     if(!current()||calculate.disabled)return;
     balanceRows.replaceChildren();
     const amountIrr=parseToman(amount.value);
     if(!amountIrr||amountIrr==='0'){balanceStatus.textContent='مبلغ فرضیِ بیشتر از صفر به تومان وارد کنید.';return;}
     calculate.disabled=true;amount.readOnly=true;balanceStatus.textContent='در حال محاسبه…';
     try{
      const answer=await request(path+'/'+encodeURIComponent(x.id)+'/balance-preview','POST',{amountIrr});
      if(!current())return;
      if(answer.draftId!==x.id||answer.version!==x.version||answer.amountIrr!==amountIrr||answer.simulation!==true||
       ['receiptCreated','contractCreated','moneyReceived'].some(name=>answer[name]!==false))throw new Error('نتیجهٔ معتبر نرسید.');
      const states={covered:'پوشش کامل',overdue:'ماندهٔ سررسیدگذشته',due_today:'سررسید امروز',upcoming:'سررسید آتی'};
      list(balanceRows,answer.items,line=>'قسط '+money.format(line.sequence)+' • '+states[line.state]+
       ' • سهم فرضی: '+toman(line.appliedIrr)+' • مانده: '+toman(line.outstandingIrr));
      balanceStatus.textContent='ماندهٔ فرضی: '+toman(answer.outstandingIrr)+' • سررسیدگذشته: '+toman(answer.overdueIrr)+
       ' • هیچ دریافتی ثبت نشد.';
     }catch(error){if(current()){balanceRows.replaceChildren();balanceStatus.textContent=error.message;}}
     finally{if(current()){calculate.disabled=false;amount.readOnly=false;}}
    });
    scenario.addEventListener('change',()=>{status.textContent='';});
    run.addEventListener('click',async()=>{
     if(!current()||run.disabled)return;
     run.disabled=true;scenario.disabled=true;status.textContent='در حال اجرای تمرین…';
     try{
      const answer=await request(path+'/'+encodeURIComponent(x.id)+'/application-exercise','POST',{scenario:scenario.value});
      if(!current())return;
      const outcomes={walkthrough_complete:'تمرین به پایان رسید. درخواست یا نتیجهٔ اعتبار ثبت نشد.',
       walkthrough_stopped:'تمرین در بررسی شرایط متوقف شد. درخواست یا نتیجهٔ اعتبار ثبت نشد.'};
      if(answer.draftId!==x.id||answer.version!==x.version||answer.simulation!==true||
       ['requestSaved','creditDecision','contractCreated','moneyReceived'].some(name=>answer[name]!==false)||
       !Object.hasOwn(outcomes,answer.outcome))throw new Error('نتیجهٔ معتبر نرسید.');
      status.textContent=outcomes[answer.outcome];
     }catch(error){if(current())status.textContent=error.message;}
     finally{if(current()){run.disabled=false;scenario.disabled=false;}}
    });
   }
   const preview=document.createElement('button');preview.type='button';preview.className='secondary';
   preview.textContent='پیش‌نمایش کارت اقساط';
   preview.addEventListener('click',()=>{if(current())showInstallmentCard(x,title,toman,money);});
   details.append(preview);
   const sku=names.get(x.skuId);
   if(sku){
    const reuse=document.createElement('button');reuse.type='button';reuse.className='secondary';
    reuse.textContent='استفاده از شرایط این نسخه';
    reuse.addEventListener('click',()=>{
     if(!current()||form.querySelector('button').disabled)return;
     const inputToman=value=>{
      const irr=BigInt(value);return String(irr/10n)+(irr%10n?'.'+String(irr%10n):'');
     };
     field.value=sku.id;updateCash();
     by('installmentDraftTotal').value=inputToman(x.totalIrr);
     by('installmentDraftDown').value=inputToman(x.downIrr);
     by('installmentDraftCount').value=String(x.count);by('installmentDraftStep').value=String(x.stepMonths);
     by('installmentEligibility').value=x.conditions?.eligibility??'unset';
     by('installmentDocuments').value=x.conditions?.documents??'unset';
     by('installmentGuarantee').value=x.conditions?.guarantee??'unset';
     const low=BigInt(x.totalIrr)<BigInt(sku.cashIrr);
     message.textContent='شرایط در فرم کپی شد؛ هنوز نسخهٔ تازه ذخیره نشده است.'+
      (low?' مبلغ کل را دست‌کم به قیمت نقدی امروز برسانید.':'');
     by('installmentDraftTotal').focus();
    });
    details.append(reuse);
   }
   item.append(details);rows.append(item);
  }
  form.hidden=!skus.length;box.hidden=false;
  if(!preserveStatus)message.textContent=skus.length?'':'هنوز کالایی با گونهٔ فعال و مبلغ نقدی مشخص برای طرح وجود ندارد.';
  else if(changedSku&&selection===changedSku)message.textContent='قیمت نقدی کالا به‌روز شد. مبلغ‌ها و شروط فرم تغییر نکرده‌اند؛ قبل از ذخیره آن‌ها را بررسی کنید.';

  let retry=null;
  form.onsubmit=async e=>{
   e.preventDefault();if(!current())return;
   const control=form.querySelector('button');if(control.disabled)return;
   const x=names.get(field.value);if(!x)return;
   const data=new FormData(form),totalIrr=parseToman(data.get('total')),downIrr=parseToman(data.get('down'));
   const number=data.get('count').trim().replace(/[۰-۹٠-٩]/g,c=>String(c.charCodeAt(0)-(c.charCodeAt(0)>=1776?1776:1632)));
   if(!totalIrr||!downIrr||!/^\d{1,2}$/.test(number)){message.textContent='مبلغ‌ها و تعداد قسط را به‌صورت عدد وارد کنید.';return;}
   const input={skuId:x.id,expectedVersion:x.version,expectedCashIrr:x.cashIrr,expectedPriceRevision:x.priceRevision,totalIrr,downIrr,count:Number(number),stepMonths:Number(data.get('step')),
    conditions:{eligibility:data.get('eligibility'),documents:data.get('documents'),guarantee:data.get('guarantee')}};
   const payload=JSON.stringify(input);if(retry?.payload!==payload)retry={payload,id:crypto.randomUUID()};
   for(const node of form.elements)node.disabled=true;message.textContent='در حال ذخیرهٔ پیش‌نویس…';
   try{
    const saved=await request(path,'POST',{...input,requestId:retry.id});
    if(!current())return;
    if(saved.status!=='draft'||saved.published!==false)throw new Error('نتیجهٔ معتبر نرسید.');
    message.textContent='نسخهٔ '+money.format(saved.version)+' ذخیره شد؛ در ویترین منتشر نشده است.';
    await loadInstallmentDrafts(prefix,view,{preserveStatus:true,preferred:x.id});
   }catch(error){
    if(!current())return;
    message.textContent=error.message;
    if(error.status===409)await loadInstallmentDrafts(prefix,view,{preserveStatus:true,preferred:x.id});
   }finally{
    if(sameStore()){
     for(const node of form.elements)node.disabled=false;
     const waiting=queuedInstallmentPrice;
     if(waiting?.view===view)refreshInstallmentsAfterPrice(waiting.prefix,waiting.view,waiting.skuId);
    }
   }
  };
 }catch(e){
  if(e.status===401||e.status===404||!current())return;
  rows.replaceChildren();form.hidden=true;box.hidden=false;queueStatus.textContent='';message.textContent='پیش‌نویس‌های اقساط فعلاً در دسترس نیستند.';
 }
}
async function loadPaymentExercises(prefix,view){
 const box=by('paymentExerciseHistory'),status=by('paymentExerciseStatus'),rows=by('paymentExerciseRows');
 const states={awaiting_verification:'در انتظار بررسی آزمایشی',needs_reconciliation:'نیازمند بررسی',
  simulated_verified:'تأیید آزمایشی، بدون دریافت وجه',simulated_declined:'رد آزمایشی'};
 const reasons={provider_unavailable:'شبیه‌ساز پاسخ نداد',provider_status_unknown:'نتیجه قطعی نبود',
  evidence_mismatch:'اطلاعات تأیید همخوان نبود',hold_expired:'مهلت رزرو تمام شده بود'};
 try{
  const data=await request(prefix+'/payment-exercises');
  if(view!==viewCounter||by('workspace').hidden)return;
  if(!Array.isArray(data)||data.some(r=>r?.simulation!==true||r.moneyReceived!==false||!Object.hasOwn(states,r.state)))throw new Error('unknown exercise');
  const date=new Intl.DateTimeFormat('fa-IR',{calendar:'persian',timeZone:'Asia/Tehran',dateStyle:'short',timeStyle:'short'});
  const amount=new Intl.NumberFormat('fa-IR');
  rows.replaceChildren();
  for(const entry of data){
   const li=document.createElement('li'), ref=document.createElement('bdi');
   const irr=BigInt(entry.amountIrr), rem=irr%10n;
   const toman=amount.format(irr/10n)+(rem?'٫'+amount.format(rem):'')+' تومان';
   ref.dir='ltr';ref.textContent=entry.orderId;
   li.append(states[entry.state]+' • '+toman+' (مبلغ سفارش، نه واریزی) • '+date.format(new Date(entry.updatedAt)));
   if(Object.hasOwn(reasons,entry.reason))li.append(' • '+reasons[entry.reason]);
   li.append(document.createElement('br'),'شمارهٔ سفارش: ',ref);rows.append(li);
  }
  status.textContent=data.length?'':'هنوز تمرین پرداختی برای این فروشگاه ثبت نشده است.';
  box.hidden=false;
 }catch(e){
  if(e.status===401||e.status===404||view!==viewCounter||by('workspace').hidden)return;
  rows.replaceChildren();status.textContent='سوابق تمرین پرداخت فعلاً در دسترس نیست.';box.hidden=false;
 }
}
async function loadPaymentRunner(prefix,view,{preserveStatus=false}={}){
 const box=by('paymentRunner'),form=by('paymentRunnerForm'),status=by('paymentRunnerState'),select=by('paymentRunnerOrder'),scenario=by('paymentRunnerScenario');
 if(!preserveStatus){status.textContent='';form.hidden=true;}
 try{
  const path=prefix+'/payment-exercise-runner',orders=await request(path);
  if(view!==viewCounter||by('workspace').hidden)return;
  if(!Array.isArray(orders))throw new Error('unknown exercise orders');
  const date=new Intl.DateTimeFormat('fa-IR',{calendar:'persian',timeZone:'Asia/Tehran',dateStyle:'short',timeStyle:'short'});
  const amount=new Intl.NumberFormat('fa-IR');
  select.replaceChildren(new Option('انتخاب سفارش',''));
  for(const x of orders){
   const irr=BigInt(x.amountIrr), rem=irr%10n;
   const preview=amount.format(irr/10n)+(rem?'٫'+amount.format(rem):'')+' تومان';
   select.add(new Option(date.format(new Date(x.createdAt))+' • '+preview+' • '+x.id.slice(0,8),x.id));
  }
  form.hidden=!orders.length;box.hidden=false;
  if(!orders.length&&!preserveStatus)status.textContent='فعلاً سفارش آزمایشیِ دارای رزرو فعال برای تمرین وجود ندارد.';
  form.onsubmit=async e=>{
   e.preventDefault();
   const button=form.querySelector('button');
   if(button.disabled||!select.value||view!==viewCounter)return;
   button.disabled=true;select.disabled=true;scenario.disabled=true;status.textContent='در حال اجرای تمرین بدون دریافت وجه…';
   try{
    const reply=await request(path,'POST',{orderId:select.value,scenario:scenario.value});
    if(view!==viewCounter||by('workspace').hidden)return;
    if(reply.simulation!==true||reply.moneyReceived!==false)throw new Error('نتیجهٔ معتبر نرسید.');
    status.textContent=reply.state==='simulated_verified'?'تمرین ثبت شد. هیچ وجهی دریافت نشد.':
     reply.state==='simulated_declined'?'رد آزمایشی ثبت شد. هیچ وجهی دریافت نشد.':
     'نتیجه قطعی نبود و برای بررسی ثبت شد. هیچ وجهی دریافت نشد.';
    await Promise.all([loadPaymentExercises(prefix,view),loadPaymentRunner(prefix,view,{preserveStatus:true})]);
   }catch(error){if(view===viewCounter)status.textContent=error.message;}
   finally{if(view===viewCounter){button.disabled=false;select.disabled=false;scenario.disabled=false;}}
  };
 }catch(e){
  if(e.status===401||e.status===404||view!==viewCounter||by('workspace').hidden)return;
  form.hidden=true;box.hidden=false;
  if(!preserveStatus)status.textContent='فهرست سفارش‌های قابل تمرین فعلاً در دسترس نیست.';
 }
}
async function loadPaymentReadiness(prefix,view){
 const box=by('paymentReadiness'),headline=by('paymentHeadline'), checks=by('paymentChecks');
 try{
  const result=await request(prefix+'/payment-readiness');
  if(view!==viewCounter||by('workspace').hidden)return;
  const {liveState,livePaymentsEnabled,local,checks:live}=result;
  if(liveState!=='not_connected'||livePaymentsEnabled!==false||
   [local?.checkoutEnabled,local?.storePublished,local?.hasPublishedVariant].some(x=>typeof x!=='boolean')||
   live?.merchant!=='not_configured'||live.domainAndCallback!=='not_verified'||
   live.sandboxPayment!=='not_tested'||live.activation!=='not_available')throw new Error('unknown payment status');
  headline.textContent='درگاه متصل نیست. هیچ پرداخت واقعی انجام نمی‌شود.';
  list(by('paymentLocalChecks'),[
   local.storePublished?'ویترین این فروشگاه منتشر شده است.':'ویترین این فروشگاه هنوز در دسترس نیست.',
   local.hasPublishedVariant?'کالای منتشرشده با گونهٔ فعال دارد.':'هنوز کالای منتشرشده با گونهٔ فعال ندارد.',
   local.checkoutEnabled?'ثبت سفارش آزمایشی بدون پرداخت فعال است.':'ثبت سفارش آزمایشی در این محیط غیرفعال است.'
  ],x=>x);
  list(by('paymentLiveChecks'),[
   'حساب پذیرندهٔ فروشگاه هنوز متصل نشده است.',
   'دامنه و نشانی بازگشت از درگاه هنوز تأیید نشده‌اند.',
   'پرداخت در محیط آزمایشی درگاه هنوز بررسی نشده است.',
   'فعال‌سازی پرداخت واقعی در این نسخه امکان‌پذیر نیست.'
  ],x=>x);
  checks.hidden=false;box.hidden=false;
  configureInstallmentPreview(prefix,view);
  await Promise.all([loadInstallmentDrafts(prefix,view),...(local.checkoutEnabled?[loadPaymentExercises(prefix,view),loadPaymentRunner(prefix,view)]:[])]);
 }catch(e){
  if(e.status===401||e.status===404||view!==viewCounter||by('workspace').hidden)return;
  headline.textContent='وضعیت درگاه فعلاً در دسترس نیست.';
  checks.hidden=true;box.hidden=false;
 }
}
function clearPaymentPreview(){
 ++previewRevision;by('installmentPreview').hidden=true;by('installmentPreview').open=false;
 const installment=by('installmentPreviewForm');installment.onsubmit=null;installment.reset();
 for(const x of installment.elements)x.disabled=false;
 by('installmentPreviewStatus').textContent='';by('installmentPreviewRows').replaceChildren();
 by('installmentDraftBox').hidden=true;by('installmentDraftBox').open=false;
 if(by('installmentCard').open)by('installmentCard').close();
 ++draftHistoryRevision;queuedInstallmentPrice=null;by('installmentDraftView').value='all';by('installmentDraftView').onchange=null;by('installmentDraftQueue').textContent='';
 by('installmentDraftStatus').textContent='';by('installmentDraftRows').replaceChildren();by('installmentDraftCash').textContent='';
 const draftForm=by('installmentDraftForm');draftForm.hidden=true;draftForm.onsubmit=null;draftForm.reset();
 for(const x of draftForm.elements)x.disabled=false;
 by('paymentReadiness').hidden=true;by('paymentReadiness').open=false;by('paymentChecks').hidden=true;
 by('paymentHeadline').textContent='';by('paymentLocalChecks').replaceChildren();by('paymentLiveChecks').replaceChildren();
 by('paymentExerciseHistory').hidden=true;by('paymentExerciseRows').replaceChildren();by('paymentExerciseStatus').textContent='';
 by('paymentRunner').hidden=true;by('paymentRunnerForm').hidden=true;by('paymentRunnerForm').onsubmit=null;
 by('paymentRunnerScenario').value='approve';by('paymentRunnerScenario').disabled=false;
 by('paymentRunnerOrder').disabled=false;by('paymentRunnerForm').querySelector('button').disabled=false;
 by('paymentRunnerOrder').replaceChildren();by('paymentRunnerState').textContent='';
}
async function loadOffers(){
 const view=++viewCounter;
 clearPaymentPreview();
 by('shippingBox').hidden=true;by('shippingBox').open=false;by('localOrders').hidden=true;by('ordersShortcut').hidden=true;by('dashboardShortcut').hidden=true;by('supportQueue').hidden=true;themeState=null;by('themeBox').hidden=true;by('themeBox').open=false;
 resetDashboard();
 const returnRevision=returnMetricsRevision;
 by('billing').hidden=true;by('billingLimits').hidden=true;by('billingLimitsRows').replaceChildren();for(const id of ['billingState','billingPlan','billingNext'])by(id).textContent='';
 const goTo=by('storeLink');goTo.replaceChildren();by('offers').replaceChildren();clearImport();
 const nextStep=by('catalogNextStep');nextStep.hidden=true;nextStep.textContent='';
 const canManage=selected?.can_manage_catalog===true;
 by('catalogShortcuts').hidden=!selected;by('catalogListTitle').hidden=!selected;by('catalogEmpty').hidden=true;
 for(const id of ['newOffer','importBox','newOfferLink','importShortcut'])by(id).hidden=!canManage;
 if(!selected){by('dashboard').hidden=true;return;}
 const chosen=selected;
 const billing=loadBilling(chosen,view);
 const theme=loadTheme(chosen,view);
 const categories=loadCategories(view);
 if(chosen.published){const a=document.createElement('a');a.textContent='دیدن ویترین';a.href='/shop/'+encodeURIComponent(chosen.slug);goTo.append(a);}
 else goTo.textContent='ویترین این فروشگاه هنوز منتشر نشده است.';
 const prefix='/api/tenants/'+chosen.tenant+'/stores/'+chosen.id;
 const shipping=loadShipping(prefix,view);
 // Catalog editors, finance and stock staff do not need management requests.
 const payment=chosen.can_view_payment_preview===true?loadPaymentReadiness(prefix,view):null;
 const localOrders=loadLocalOrders(prefix,view);
 const support=loadSupport(prefix,view);
 // The role hint avoids inapplicable reads; every endpoint still checks current membership.
 const generation=dashboardRevision;
 const report=chosen.can_view_overview===true?request(prefix+'/overview').catch(e=>{
  if(!reportAccessLost(e))throw e;
  if(view===viewCounter&&generation===dashboardRevision&&!by('workspace').hidden)hideRestrictedReports();
  return null;
 }):null;
 const [offers,stats,choices]=await Promise.all([request(prefix+'/offers'),report,categories,billing,theme,localOrders,support,shipping,payment]);
 if(view!==viewCounter||selected?.id!==chosen.id)return;
 renderOffers(offers,prefix,choices,canManage);
 by('catalogEmpty').hidden=offers.length!==0;
 if(canManage){
  const hasPublished=offers.some(o=>o.state==='published'),hasDraft=offers.some(o=>o.state==='draft');
  if(!offers.length)nextStep.textContent='برای شروع «افزودن کالا» را بزنید. کالا ابتدا به‌صورت پیش‌نویس می‌ماند.';
  else if(!hasPublished&&hasDraft&&offers.length<100)nextStep.textContent='پیش‌نویس کالا ثبت شده است. از «فهرست کالاها» مشخصاتش را تکمیل کنید. پیش‌نویس در ویترین نیست.';
  else if(hasPublished&&!chosen.published)nextStep.textContent='کالای تأییدشده در فهرست هست، اما ویترین این فروشگاه هنوز منتشر نشده است.';
  nextStep.hidden=!nextStep.textContent;
 }
 if(generation!==dashboardRevision)return;
 renderDashboard(prefix,view,stats,returnRevision);
 if(stats?.operations.returns)await loadReturns(prefix,view);
}
function renderDashboard(prefix,view,stats,returnRevision){
 if(view!==viewCounter||by('workspace').hidden)return;
 by('dashboard').hidden=!stats;by('dashboardShortcut').hidden=!stats;
 if(!stats||!stats.canExportCatalog)clearReturns();
 if(!stats)return;
 by('opsReport').href=prefix+'/overview.html';by('opsReport').hidden=false;
 by('catalogExport').hidden=!stats.canExportCatalog;
 if(stats.canExportCatalog){
  by('catalogExport').href=prefix+'/catalog-export.csv';
  by('opsReportCsv').href=prefix+'/overview.csv';by('opsReportCsv').hidden=false;
  setupStockAlerts(prefix,view,stats.operations.levels);
  setupOrderActivity(prefix,view);
 }
 const fa=new Intl.NumberFormat('fa-IR');
 const raw=BigInt(stats.inventory.catalog_valuation_irr), rem=raw%10n;
 const worth=fa.format(raw/10n)+(rem?'٫'+fa.format(rem):'')+' تومان';
 for(const [name,value] of [['موجودی فیزیکی',fa.format(BigInt(stats.inventory.on_hand))],['آزاد',fa.format(BigInt(stats.inventory.available))],['رزروشده',fa.format(BigInt(stats.inventory.reserved))],['ارزش موجودی به قیمت کاتالوگ',worth],['رزرو آزمایشی فعال',fa.format(BigInt(stats.drafts.open))]]){
  const cell=document.createElement('span');cell.textContent=name+': '+value;by('metrics').append(cell);
 }
 if(returnRevision===returnMetricsRevision)renderReturnMetrics(stats.operations.returns);
 renderTrend('draftTrend',stats.daily,'reservations');
}
async function loadCategories(view){
 const field=by('offerCategory');field.selectedIndex=0;
 try{
  const rows=await request('/api/seller/catalog-categories');
  if(view!==viewCounter||by('workspace').hidden)return;
  const labels=new Map(rows.map(x=>[x.slug,x.label]));
  field.replaceChildren(new Option('بدون دسته',''));
  for(const x of rows)field.append(new Option((labels.has(x.parent_slug)?labels.get(x.parent_slug)+' / ':'')+x.label,x.slug));
  return [...field.options].map(x=>[x.text,x.value]);
 }catch(e){if(view===viewCounter)show('فهرست دسته‌ها فعلاً در دسترس نیست.');}
}
async function loadShipping(prefix,view){
 const path=prefix+'/local-shipping', box=by('shippingBox'), rows=by('shippingRows'), message=by('shippingAdminStatus');
 try{
  const settings=await request(path);
  if(view!==viewCounter||by('workspace').hidden)return;
  rows.replaceChildren();message.textContent='';
  const names={pickup:'تحویل حضوری',seller_delivery:'ارسال توسط فروشگاه'};
  const n=new Intl.NumberFormat('fa-IR');
  const amount=value=>{
   const r=BigInt(value);
   return n.format(r/10n)+(r%10n?'٫'+n.format(r%10n):'');
  };
  for(const entry of settings){
   let current=entry;
   const form=document.createElement('form'), field=document.createElement('fieldset'), legend=document.createElement('legend');
   legend.textContent=names[entry.method];
   const toggle=document.createElement('input'), toggleLabel=document.createElement('label');
   toggle.type='checkbox';toggle.checked=entry.enabled;toggleLabel.append(toggle,' نمایش در سبد خرید');
   const fee=document.createElement('input'), feeLabel=document.createElement('label');
   const free=document.createElement('input'), freeLabel=document.createElement('label');
   fee.type='text';fee.inputMode='decimal';fee.maxLength=28;
   fee.value=entry.cashIrr===null?'':amount(entry.cashIrr);
   feeLabel.textContent='هزینهٔ ارسال (تومان)';feeLabel.append(fee);
   free.inputMode='decimal';free.maxLength=28;
   free.placeholder='خالی: بدون ارسال رایگان';
   free.value=entry.freeAboveIrr===null?'':amount(entry.freeAboveIrr);
   freeLabel.textContent='حداقل مبلغ برای ارسال رایگان (تومان)';freeLabel.append(free);
   const weight=document.createElement('input'),weightLabel=document.createElement('label');
   weight.inputMode='decimal';weight.maxLength=28;
   weight.placeholder='خالی: تعرفهٔ ثابت';
   weight.value=entry.weightPerKgIrr?amount(entry.weightPerKgIrr):'';
   weightLabel.textContent='هزینهٔ اضافه برای هر کیلوگرم یا بخشی از آن (تومان)';weightLabel.append(weight);
   const etaFields=document.createElement('fieldset'), etaLegend=document.createElement('legend'), etaHelp=document.createElement('p');
   etaLegend.textContent='زمان تخمینی تحویل';
   etaHelp.textContent='روز تقویمی پس از تکمیل خرید؛ برای عدم نمایش هر دو فیلد را خالی بگذارید.';
   const etaMin=document.createElement('input'),etaMax=document.createElement('input');
   etaFields.append(etaLegend,etaHelp);
   for(const [input,text,value] of [[etaMin,'حداقل روز',entry.eta?.minDays],[etaMax,'حداکثر روز',entry.eta?.maxDays]]){
    const l=document.createElement('label');input.type='text';input.inputMode='numeric';input.maxLength=2;
    input.value=value==null?'':new Intl.NumberFormat('fa-IR').format(value);
    l.textContent=text;l.append(input);etaFields.append(l);
   }
   const button=document.createElement('button');button.type='submit';button.textContent='ذخیرهٔ '+names[entry.method];
   const note=document.createElement('p');note.setAttribute('role','status');
   const reload=document.createElement('button');reload.type='button';reload.hidden=true;reload.textContent='بارگیری دوبارهٔ تنظیمات';
   reload.addEventListener('click',()=>void loadShipping(prefix,view));
   field.append(legend,toggleLabel);
   const limited=document.createElement('input'), limitedLabel=document.createElement('label');
   const cityList=document.createElement('fieldset'), cityLegend=document.createElement('legend'), choices=[];
   limited.type='checkbox';limited.checked=Array.isArray(entry.coverage);limitedLabel.append(limited,' ارسال فقط به شهرهای انتخاب‌شده');
   cityLegend.textContent='شهرهای تحت پوشش';cityList.append(cityLegend);cityList.hidden=!limited.checked;
   limited.addEventListener('change',()=>{cityList.hidden=!limited.checked;});
   const rates=new Map();
   for(const [code,label] of Object.entries(entry.cities??{})){
    const c=document.createElement('input'), l=document.createElement('label'), rate=document.createElement('input'), rateLabel=document.createElement('label');
    c.type='checkbox';c.value=code;c.checked=entry.coverage?.includes(code)??false;l.append(c,' '+label);
    rate.inputMode='decimal';rate.type='text';rate.maxLength=28;
    rate.placeholder='پیش‌فرض فروشگاه';
    rate.value=Object.hasOwn(entry.cityRates??{},code)?amount(entry.cityRates[code]):'';
    rateLabel.textContent='تعرفهٔ '+label+' (تومان)';rateLabel.append(rate);rateLabel.hidden=!c.checked;
    c.addEventListener('change',()=>{rateLabel.hidden=!c.checked;});
    cityList.append(l,rateLabel);choices.push(c);rates.set(code,rate);
   }
   if(entry.method==='seller_delivery')field.append(feeLabel,weightLabel,freeLabel,etaFields,limitedLabel,cityList);
   else{const free=document.createElement('p');free.textContent='تحویل حضوری رایگان است.';field.append(free);}
   field.append(button,reload,note);form.append(field);rows.append(form);
   form.addEventListener('submit',async e=>{
    e.preventDefault();note.textContent='';
    let cashIrr='0';
    if(entry.method==='seller_delivery'){
     cashIrr=!fee.value.trim()&&!toggle.checked?(current.cashIrr??'0'):parseToman(fee.value);
     if(cashIrr===null){note.textContent='هزینه را به تومان، حداکثر با یک رقم اعشار وارد کنید.';return;}
    }
    const coverage=limited.checked?choices.filter(x=>x.checked).map(x=>x.value):null;
    if(coverage?.length===0){note.textContent='دست‌کم یک شهر را انتخاب کنید.';return;}
    const cityRates={};
    for(const code of coverage??[]){
     const rate=rates.get(code);
     if(!rate.value.trim())continue;
     const parsed=parseToman(rate.value);
     if(parsed===null){note.textContent='تعرفهٔ شهر را به تومان، حداکثر با یک رقم اعشار وارد کنید.';rate.focus();return;}
     cityRates[code]=parsed;
    }
    const freeAboveIrr=free.value.trim()?parseToman(free.value):null;
    if(free.value.trim()&&(!freeAboveIrr||freeAboveIrr==='0')){note.textContent='برای ارسال رایگان، حداقل مبلغی بیشتر از صفر وارد کنید.';free.focus();return;}
    const weightPerKgIrr=weight.value.trim()?parseToman(weight.value):null;
    if(weight.value.trim()&&(!weightPerKgIrr||weightPerKgIrr==='0')){note.textContent='برای هزینهٔ وزنی مبلغی بیشتر از صفر وارد کنید، یا فیلد را خالی بگذارید.';weight.focus();return;}
    const day=value=>{
     const normalized=value.trim().replace(/[۰-۹٠-٩]/g,c=>String(c.charCodeAt(0)-(c.charCodeAt(0)>=1776?1776:1632)));
     return /^\d{1,2}$/.test(normalized)?Number(normalized):NaN;
    };
    const eta=etaMin.value.trim()||etaMax.value.trim()?{minDays:day(etaMin.value),maxDays:day(etaMax.value)}:null;
    if(eta&&!(eta.minDays>=1&&eta.maxDays>=eta.minDays&&eta.maxDays<=60)){
     note.textContent='حداقل و حداکثر را به ترتیب، بین ۱ تا ۶۰ روز وارد کنید.';etaMin.focus();return;
    }
    field.disabled=true;reload.hidden=true;
    try{
     const saved=await request(path+'/'+entry.method,'POST',{enabled:toggle.checked,cashIrr,expected:current.revision,...(entry.method==='seller_delivery'?{coverage,cityRates,freeAboveIrr,weightPerKgIrr,eta}:{})});
     current=saved;if(view!==viewCounter)return;
     fee.value=amount(saved.cashIrr);note.textContent=saved.enabled?'ذخیره شد؛ در سبد خرید دیده می‌شود.':'ذخیره شد؛ در سبد خرید دیده نمی‌شود.';
    }catch(e){if(view===viewCounter){note.textContent=e.message;reload.hidden=e.status!==409;}}
    finally{field.disabled=false;}
   });
  }
  box.hidden=false;
 }catch(e){if(e.status!==404&&view===viewCounter){box.hidden=false;rows.replaceChildren();message.textContent='تنظیمات تحویل فعلاً در دسترس نیست.';}}
}
function renderReturnMetrics(returns){
 by('returnMetrics').hidden=true;by('returnMetricCells').replaceChildren();
 const fa=new Intl.NumberFormat('fa-IR');
 if(returns){
  for(const [name,value] of [
   ['در انتظار بررسی',returns.awaiting_decision],['تأییدشده، در انتظار دریافت',returns.awaiting_receipt],
   ['دریافت آزمایشی ثبت‌شده',returns.received_simulated],['ردشده',returns.declined]
  ]){
   const cell=document.createElement('span');cell.textContent=name+': '+fa.format(BigInt(value));by('returnMetricCells').append(cell);
  }
  by('returnMetrics').hidden=false;
 }
}
function clearReturns(){
 ++returnQueueRevision;++returnMetricsRevision;
 by('returnsQueue').hidden=true;by('returnsRows').replaceChildren();
 by('returnsStatus').textContent='';
 renderReturnMetrics(null);
}
function reportAccessLost(error){
 return [401,403,404].includes(error.status);
}
function hideRestrictedReports(){
 resetDashboard();
 show('دسترسی به گزارش‌های فروشگاه تغییر کرده است. صفحه را تازه کنید.');
}
async function refreshReturnMetrics(prefix,view){
 const revision=++returnMetricsRevision, current=()=>view===viewCounter&&revision===returnMetricsRevision&&!by('workspace').hidden;
 try{
  const x=await request(prefix+'/overview');
  if(!current())return;
  if(!x.operations.returns){hideRestrictedReports();return;}
  renderReturnMetrics(x.operations.returns);
 }catch(e){
  if(!current())return;
  if(reportAccessLost(e))hideRestrictedReports();
  else renderReturnMetrics(null);
 }
}
async function loadReturns(prefix,view){
 if(view!==viewCounter||by('workspace').hidden)return;
 const path=prefix+'/local-returns',revision=++returnQueueRevision;
 const sameView=()=>view===viewCounter&&!by('workspace').hidden;
 const current=()=>sameView()&&revision===returnQueueRevision;
 // A detached control or a late response must not recreate an old store's queue.
 async function submit(id,action,payload,controls){
  if(!current()||by('returnsQueue').hidden)return;
  for(const control of controls)control.disabled=true;
  let conflict=false;
  try{await request(path+'/'+id+'/'+action,'POST',payload);}
  catch(error){
   if(!sameView()||by('returnsQueue').hidden)return;
   if(reportAccessLost(error)){hideRestrictedReports();return;}
   if(error.status!==409){
    if(current()){
     by('returnsStatus').textContent=error.message;
     for(const control of controls)control.disabled=false;
    }
    return;
   }
   conflict=true;
  }
  if(!sameView()||by('returnsQueue').hidden)return;
  await Promise.all([loadReturns(prefix,view),refreshReturnMetrics(prefix,view)]);
  if(conflict&&sameView()&&!by('returnsQueue').hidden&&revision+1===returnQueueRevision)
   by('returnsStatus').textContent='وضعیت این درخواست تغییر کرده بود. فهرست را دوباره بررسی کنید.';
 }
 try{
  const rows=await request(path);
  if(!current())return;
  const list=by('returnsRows');list.replaceChildren();
  const labels={approved:'درخواست تأیید شد؛ بدون دریافت کالا یا بازپرداخت',declined:'درخواست رد شد'};
  for(const x of rows){
   const li=document.createElement('li'), id=document.createElement('bdi');
   id.dir='ltr';id.textContent=x.order_id;
   li.append(x.received_at?'دریافت آزمایشی ثبت شد؛ بدون تغییر موجودی یا بازپرداخت':(labels[x.decision]??'در انتظار تصمیم'),' • ',id);
   if(x.decision==='approved'&&!x.received_at){
    const receive=document.createElement('button');
    receive.type='button';receive.textContent='ثبت دریافت آزمایشی';
    receive.addEventListener('click',()=>submit(x.id,'received',{},[receive]));
    li.append(receive);
   }
   if(!x.decision){
    const actions=document.createElement('div');
    for(const [choice,label] of [['approved','تأیید درخواست مرجوعی'],['declined','رد درخواست مرجوعی']]){
     const button=document.createElement('button');button.type='button';button.textContent=label;
     button.addEventListener('click',()=>submit(x.id,'decide',{decision:choice},actions.children));
     actions.append(button);
    }
    li.append(actions);
   }
   list.append(li);
  }
  by('returnsStatus').textContent=rows.length?'':'درخواست مرجوعی ثبت نشده است.';
  by('returnsQueue').hidden=false;
 }catch(e){
  if(!current())return;
  if(reportAccessLost(e)&&(e.status!==404||!by('returnsQueue').hidden)){hideRestrictedReports();return;}
  clearReturns();
  if(e.status!==404)show('فهرست مرجوعی‌ها در دسترس نیست. صفحه را تازه کنید.');
 }
}
async function loadSupport(prefix,view){
 try{
  const path=prefix+'/local-support', rows=await request(path);
  if(view!==viewCounter||by('workspace').hidden)return;
  const labels={order_question:'سؤال دربارهٔ سفارش',return_question:'استعلام مرجوعی آزمایشی',other:'سایر'};
  const list=by('supportRows');list.replaceChildren();
  for(const x of rows){
   const row=document.createElement('li'), id=document.createElement('bdi');
   id.dir='ltr';id.textContent=x.order_id;
   row.append(labels[x.reason]+' • '+(x.reviewed_at?'بررسی شد':'در انتظار بررسی')+' • ',id);
   if(!x.reviewed_at){
    const button=document.createElement('button');button.type='button';button.textContent='ثبت بررسی درخواست';
    button.addEventListener('click',async()=>{
     button.disabled=true;
     try{await request(path+'/'+x.id+'/review','POST',{});if(view===viewCounter)await loadSupport(prefix,view);}
     catch(e){if(view===viewCounter){by('supportStatus').textContent=e.message;button.disabled=false;}}
    });
    row.append(' ',button);
   }
   list.append(row);
  }
  by('supportStatus').textContent=rows.length?'':'درخواست آزمایشی ثبت نشده است.';
  by('supportQueue').hidden=false;
 }catch(e){if(e.status!==404&&view===viewCounter)show('صف پشتیبانی فعلاً در دسترس نیست.');}
}
async function loadLocalOrders(prefix,view){
 try{
  const orders=await request(prefix+'/local-orders');
  if(view!==viewCounter||by('workspace').hidden)return;
  const fa=new Intl.NumberFormat('fa-IR');
  const date=new Intl.DateTimeFormat('fa-IR',{calendar:'persian',timeZone:'Asia/Tehran',dateStyle:'short',timeStyle:'short'});
  const el=by('localOrdersRows');el.replaceChildren();
  for(const x of orders){
   const details=document.createElement('details'), summary=document.createElement('summary'), row=document.createElement('li');
   const total=BigInt(x.goods_subtotal_irr), rem=total%10n;
   summary.textContent=(x.reservation_status==='cancelled'?'لغوشده':x.reservation_status==='held'?'رزرو فعال':'رزرو منقضی')+' • '+date.format(new Date(x.created_at))+' • '+fa.format(total/10n)+(rem?'٫'+fa.format(rem):'')+' تومان';
   const orderId=document.createElement('bdi');orderId.dir='ltr';orderId.textContent=x.id;
   const content=document.createElement('ul');list(content,x.item_snapshot,p=>p.title+' • '+fa.format(p.quantity)+' عدد');
   const pickup=x.fulfillment_method==='pickup';
   const stages=pickup?['شروع نشده','آماده‌سازی','آمادهٔ تحویل حضوری','تحویل حضوری']:
    ['شروع نشده','بسته‌بندی تمرینی','ارسال شبیه‌سازی‌شده','تحویل شبیه‌سازی‌شده'];
   const actions=pickup?['ثبت آماده‌سازی','ثبت آمادگی تحویل حضوری','ثبت تحویل حضوری']:stages.slice(1).map(label=>'ثبت '+label);
   const stage=document.createElement('p');stage.textContent=(pickup?'تمرین تحویل حضوری (بدون تحویل واقعی): ':'تمرین ارسال (بدون مرسوله): ')+stages[x.simulation_step];
   details.append(summary,orderId,content,stage);
   if(!pickup&&x.reservation_status!=='cancelled'&&x.simulation_tracking_code){
    const tracking=document.createElement('p'), code=document.createElement('bdi');
    code.dir='ltr';code.textContent=x.simulation_tracking_code;
    tracking.className='simulation-tracking-code';tracking.append('شمارهٔ پیگیری آزمایشی: ',code);details.append(tracking);
   }
   if(x.can_simulate&&x.reservation_status==='held'&&x.simulation_step<3){
    const advance=document.createElement('button');advance.type='button';
    advance.textContent=actions[x.simulation_step];
    advance.addEventListener('click',async()=>{
     advance.disabled=true;
     let result='مرحلهٔ تمرینی ثبت شد.';
     try{await request(prefix+'/local-orders/'+x.id+'/simulation','POST',{expectedStep:x.simulation_step});}
     catch(e){result=e.message;}
     if(view!==viewCounter)return;
     await loadLocalOrders(prefix,view);
     if(view===viewCounter){
      const target=Array.from(by('localOrdersRows').querySelectorAll('details')).find(d=>d.querySelector('bdi')?.textContent===x.id);
      if(target){target.open=true;target.querySelector('summary')?.focus();}
      show(result);
     }
    });
    details.append(advance);
   }row.append(details);el.append(row);
  }
  by('localOrdersStatus').textContent=orders.length?'':'هنوز سفارش آزمایشی ثبت نشده است.';
  by('localOrders').hidden=false;by('ordersShortcut').hidden=false;
 }catch(e){if(e.status!==404&&view===viewCounter)show('سفارش‌های آزمایشی فعلاً در دسترس نیستند.');}
}
function renderThemeSample(){
 const box=by('themeSample'),preset=by('themePreset').value;
 box.className=themeState&&Object.hasOwn(themeState.data.presets,preset)?'theme-'+preset:'theme-general';
 by('themeSampleLabel').textContent=themeState?.shop.label??'نمونهٔ ظاهر قالب';
 by('themeSampleHeadline').textContent=by('themeHeadline').value||'کالاهای منتشرشدهٔ این فروشگاه';
}
async function loadTheme(shop,view){
 const path='/api/tenants/'+shop.tenant+'/stores/'+shop.id+'/theme';
 try{
  const data=await request(path);
  if(view!==viewCounter||selected?.id!==shop.id||by('workspace').hidden)return;
  themeState={shop,path,data,view};
  const choices=by('themePreset');choices.replaceChildren();
  for(const [key,name] of Object.entries(data.presets)){
   const option=document.createElement('option');option.value=key;option.textContent=name;choices.append(option);
  }
  choices.value=data.active.preset;by('themeHeadline').value=data.active.headline;
  const history=by('themeHistory');history.replaceChildren();
  const date=new Intl.DateTimeFormat('fa-IR',{calendar:'persian',timeZone:'Asia/Tehran',dateStyle:'short',timeStyle:'short'});
  for(const revision of data.history.filter(x=>x.id!==data.active.id)){
   const option=document.createElement('option');option.value=revision.id;
   option.textContent=data.presets[revision.preset]+' • '+date.format(new Date(revision.created_at))+(revision.headline?' • '+revision.headline:'');
   history.append(option);
  }
  history.disabled=!history.options.length;by('themeRestore').disabled=history.disabled;
  by('themeMessage').textContent='';by('themeBox').hidden=false;renderThemeSample();
 }catch(e){if(e.status!==404&&view===viewCounter)show('تنظیمات قالب فعلاً در دسترس نیست.');}
}
async function changeTheme(change){
 const state=themeState;if(!state)return;
 try{
  await request(state.path,'POST',{...change,expected:state.data.active.id});
  if(state.view!==viewCounter)return;
  await loadTheme(state.shop,state.view);
  if(state.view===viewCounter)by('themeMessage').textContent='نسخهٔ قالب ذخیره شد.';
 }catch(e){
  if(state.view!==viewCounter)return;
  if(e.status===409)await loadTheme(state.shop,state.view);
  if(state.view===viewCounter)by('themeMessage').textContent=e.message;
 }
}
by('themePreset').addEventListener('change',renderThemeSample);
by('themeHeadline').addEventListener('input',renderThemeSample);
onForm('themeForm',(_,x)=>changeTheme(x));
by('themeRestore').addEventListener('click',async e=>{
 const button=e.currentTarget,restoreFrom=by('themeHistory').value;
 if(!restoreFrom)return;
 button.disabled=true;
 try{await changeTheme({restoreFrom})}finally{button.disabled=by('themeHistory').disabled;}
});
function renderOffers(items,prefix,choices,canManage){
 const el=by('offers');el.replaceChildren();
 for(const x of items){
  const li=document.createElement('li'),details=document.createElement('details'),summary=document.createElement('summary');
  const setSummary=(row)=>{summary.textContent=row.title+' • '+(label[row.state]??row.state)+(row.category_label?' • '+row.category_label:'');};
  setSummary(x);
  details.append(summary);li.append(details);el.append(li);
  if(x.revision&&choices)addDraftEditor(details,prefix+'/offers/'+x.id,x,choices,setSummary);
  addVariantPanel(details,prefix+'/offers/'+x.id+'/variants',x,prefix);
  if(!canManage)continue;
  const api=prefix+'/offers/'+x.id+'/media';
  const display=document.createElement('ul'),form=document.createElement('form'),file=document.createElement('input'),cap=document.createElement('input'),save=document.createElement('button');
  const labelFile=document.createElement('label'),labelCaption=document.createElement('label');
  labelFile.textContent='عکس محصول (JPG، PNG یا WebP)';
  file.type='file';file.accept='image/jpeg,image/png,image/webp';file.required=true;labelFile.append(file);
  labelCaption.textContent='توضیح عکس برای دسترس‌پذیری';cap.maxLength=160;labelCaption.append(cap);
  save.textContent='افزودن عکس';form.append(labelFile,labelCaption,save);details.append(form,display);
  async function refresh(){
   const rows=await request(api);display.replaceChildren();
   for(const a of rows){
    const row=document.createElement('li'), text=document.createTextNode(a.caption||'عکس بدون توضیح'), button=document.createElement('button');
    button.type='button';button.className='secondary';button.textContent='برداشتن عکس از کالا';
    button.addEventListener('click',async()=>{if(!window.confirm('این عکس از این کالا برداشته شود؟'))return;
     try{await request(api+'/'+a.id,'DELETE');await refresh();show('عکس از این کالا برداشته شد.');}catch(e){show(e.message);}});
    row.append(text,' ',button);display.append(row);
   }
  }
  details.addEventListener('toggle',()=>{if(details.open)refresh().catch(e=>show(e.message));});
  form.addEventListener('submit',async e=>{
   e.preventDefault();const image=file.files[0];if(!image)return;
   if(image.size>2*1024*1024){show('حجم عکس باید حداکثر دو مگابایت باشد.');return;}
   save.disabled=true;
   try{
    const r=await fetch(api+'?caption='+encodeURIComponent(cap.value),{method:'POST',headers:{'Content-Type':image.type},body:image});
    const v=await r.json();if(!r.ok)throw new Error(v.message??'عکس ذخیره نشد.');
    form.reset();await refresh();show('عکس محصول ثبت شد.');
   }catch(e){show(e.message);}finally{save.disabled=false;}
  });
 }
}
function addSkuPriceHistory(parent,path,variant,onDenied){
 const details=document.createElement('details'),summary=document.createElement('summary');
 const rows=document.createElement('ul'),status=document.createElement('p');
 summary.textContent='سابقهٔ قیمت '+variant;status.setAttribute('role','status');
 details.append(summary,status,rows);parent.append(details);
 const amount=new Intl.NumberFormat('fa-IR');
 const when=new Intl.DateTimeFormat('fa-IR',{calendar:'persian',timeZone:'Asia/Tehran',dateStyle:'medium',timeStyle:'short'});
 const toToman=net=>{const n=BigInt(net);return amount.format(n/10n)+(n%10n?'٫'+amount.format(n%10n):'')+' تومان';};
 const view=viewCounter;
 let revision=0;
 const refresh=async()=>{
  const current=++revision;
  rows.replaceChildren();status.textContent='';
  if(!details.open||!details.isConnected||view!==viewCounter)return;
  status.textContent='در حال خواندن سابقهٔ قیمت…';
  try{
   const records=await request(path);
   if(view!==viewCounter||revision!==current||!details.open||!details.isConnected)return;
   list(rows,records,x=>'از '+toToman(x.previousCashIrr)+' به '+toToman(x.cashIrr)+' • '+when.format(new Date(x.createdAt)));
   status.textContent=records.length?'تا ۲۰ تغییر اخیر همان گونه':'هنوز تغییری ثبت نشده است.';
  }catch(error){
   if(view!==viewCounter||revision!==current||!details.isConnected)return;
   if(reportAccessLost(error))onDenied();
   else if(details.open)status.textContent=error.message;
  }
 };
 details.addEventListener('toggle',refresh);
 return refresh;
}

function addSkuPrice(parent,path,sku,describe,onChanged,onDenied){
 const view=viewCounter;
 const details=document.createElement('details'),summary=document.createElement('summary'),form=document.createElement('form');
 const label=document.createElement('label'),input=document.createElement('input'),save=document.createElement('button');
 const note=document.createElement('p'),feedback=document.createElement('p');
 const currentAmount=()=>{const n=BigInt(sku.cash_irr);return String(n/10n)+(n%10n?'.'+String(n%10n):'');};
 summary.textContent='ویرایش قیمت '+sku.label;
 input.id='price-'+sku.id;label.htmlFor=input.id;label.textContent='قیمت جدید به تومان';
 input.inputMode='decimal';input.maxLength=28;input.required=true;input.value=currentAmount();
 save.type='submit';save.textContent='ذخیرهٔ قیمت';
 note.textContent='قیمت جدید برای خریدهای بعدی است. رزرو و سفارش‌های قبلی تغییر نمی‌کنند.';
 feedback.setAttribute('role','status');
 form.append(label,input,save,feedback);details.append(summary,note,form);parent.append(details);
 form.addEventListener('submit',async event=>{
  event.preventDefault();
  if(save.disabled||view!==viewCounter||!details.isConnected)return;
  const amount=parseToman(input.value);
  if(amount===null){feedback.textContent='قیمت را به تومان و حداکثر با یک رقم اعشار وارد کنید.';return;}
  save.disabled=true;input.readOnly=true;
  try{
   const result=await request(path,'POST',{cashIrr:amount,expected:sku.priceRevision});
   if(view!==viewCounter||!details.isConnected)return;
   sku.cash_irr=result.cashIrr;sku.priceRevision=result.priceRevision;input.value=currentAmount();describe();
   feedback.textContent=result.changed?'قیمت جدید ذخیره شد.':'قیمت تغییری نکرد.';
   if(result.changed)onChanged();
  }catch(error){
   if(view!==viewCounter||!details.isConnected)return;
   if(reportAccessLost(error))onDenied();
   else feedback.textContent=error.message;
  }finally{
   if(view===viewCounter&&details.isConnected){save.disabled=false;input.readOnly=false;}
  }
 });
}

function addBarcodeEditor(row,path,sku,refreshLabel,access){
 const group=document.createElement('details'),title=document.createElement('summary');
 const form=document.createElement('form'),label=document.createElement('label'),input=document.createElement('input');
 const save=document.createElement('button'),feedback=document.createElement('p');
 title.textContent='ویرایش بارکد '+sku.label;
 input.id='edit-barcode-'+sku.id;label.htmlFor=input.id;label.textContent='بارکد مدل (اختیاری)';
 input.inputMode='numeric';input.dir='ltr';input.autocomplete='off';input.maxLength=24;input.value=sku.barcode??'';
 save.type='submit';save.textContent='ذخیرهٔ بارکد';feedback.setAttribute('role','status');
 form.append(label,input,save,feedback);group.append(title,form);row.append(group);
 form.addEventListener('submit',async e=>{
  e.preventDefault();if(!access.current()||save.disabled)return;
  input.readOnly=true;save.disabled=true;feedback.textContent='';
  try{
   const next=await request(path,'POST',{expected:sku.barcode??null,barcode:input.value});
   if(!access.current())return;
   sku.barcode=next.barcode;input.value=sku.barcode??'';refreshLabel();
   feedback.textContent=next.changed?'بارکد ذخیره شد.':'بارکد تغییری نکرد.';
  }catch(e){
   if(!access.current())return;
   if(reportAccessLost(e))access.deny();
   else feedback.textContent=e.message;
  }finally{
   if(access.current()){input.readOnly=false;save.disabled=false;}
  }
 });
}

function addVariantPanel(parent,api,offer,prefix){
 const panel=document.createElement('details'),heading=document.createElement('summary'),rows=document.createElement('ul'),status=document.createElement('p');
 heading.textContent='گونه‌ها و قیمت‌ها';status.setAttribute('role','status');
 panel.append(heading,rows,status);parent.append(panel);
 const fa=new Intl.NumberFormat('fa-IR');
 const view=viewCounter;
 let variants=[],pending=false,loaded=false,generation=0;
 const mounted=()=>view===viewCounter&&panel.isConnected;
 // A denial invalidates the whole offer snapshot, including any outstanding reload.
 const denyAccess=()=>{
  if(!mounted())return;
  generation++;variants=[];loaded=false;pending=false;save.disabled=true;
  // Draft authoring also depends on the original offer permissions.
  // Disabling the focused submit button may already have moved focus to the body.
  if(rows.contains(document.activeElement)||form.contains(document.activeElement)||
     (panel.open&&document.body&&document.activeElement===document.body))heading.focus();
  form.hidden=true;
  rows.replaceChildren();
  status.textContent=offer.revision
   ?'دسترسی یا وضعیت کالا تغییر کرده است. برای بررسی دوباره، فهرست کالاها را بارگیری کنید.'
   :'دسترسی یا وضعیت کالا تغییر کرده است. برای بررسی دوباره، «گونه‌ها و قیمت‌ها» را ببندید و باز کنید.';
 };
 const render=()=>{
  rows.replaceChildren();
  for(const x of variants){
   const row=document.createElement('li'),description=document.createElement('span');
   function describe(){
    const price=BigInt(x.cash_irr),remainder=price%10n;
    description.textContent=x.label+' • '+x.code+' • '+fa.format(price/10n)+(remainder?'٫'+fa.format(remainder):'')+' تومان • '+'فیزیکی '+fa.format(x.stock)+'، رزروشده '+fa.format(x.reservedStock)+'، قابل فروش '+fa.format(x.availableStock)+' • '+(x.active?'فعال':'غیرفعال در ویترین');
   }
   describe();row.append(description);
   // A reload replaces the row; a store change can precede its removal.
   const access={current:()=>mounted()&&row.isConnected,deny:denyAccess};
   if(x.barcode||x.canEditBarcode){
    const identifier=document.createElement('bdi');identifier.dir='ltr';
    const barcodeLine=document.createElement('p');barcodeLine.append('بارکد: ',identifier);row.append(barcodeLine);
    const refreshBarcode=()=>{identifier.textContent=x.barcode??'';barcodeLine.hidden=!x.barcode;};
    refreshBarcode();
    if(x.canEditBarcode)addBarcodeEditor(row,prefix+'/skus/'+x.id+'/barcode',x,refreshBarcode,access);
   }
   if(x.canAdjustStock)addStockControls(row,prefix+'/skus/'+x.id+'/adjustments',x,describe);
   if(x.canSetPackageWeight)addPackageWeight(row,prefix+'/skus/'+x.id+'/package-weight',x,refresh,access);
   let refreshPriceHistory;
   if(x.priceRevision)addSkuPrice(row,prefix+'/skus/'+x.id+'/price',x,describe,()=>{
    refreshInstallmentsAfterPrice(prefix,view,x.id);void refreshPriceHistory?.();
   },denyAccess);
   if(x.canViewPriceHistory)refreshPriceHistory=addSkuPriceHistory(row,prefix+'/skus/'+x.id+'/price',x.label,denyAccess);


   if(offer.revision&&!x.active){
    const activate=document.createElement('button');activate.type='button';activate.className='secondary';
    activate.textContent='فعال‌سازی '+x.label;row.append(' ',activate);
    activate.addEventListener('click',async()=>{
     if(!access.current()||activate.disabled)return;
     activate.disabled=true;
     try{
      await request(api+'/'+x.id,'PATCH',{active:true});if(!mounted()||!activate.isConnected)return;
      x.active=true;render();
      status.textContent='گونه فعال شد و فقط پس از انتشار کالا در ویترین نمایش داده می‌شود.';
     }catch(e){
      if(!access.current())return;
      if(reportAccessLost(e))denyAccess();
      else{status.textContent=e.message;activate.disabled=false;}
     }
    });
   }
   rows.append(row);
  }
 };
 const form=document.createElement('form'),fields=[];
 const save=document.createElement('button');save.textContent='افزودن گونهٔ غیرفعال';
 const refresh=async()=>{
  if(!panel.open||pending||!mounted())return;
  const current=generation;
  pending=true;save.disabled=true;
  try{
   const result=await request(api);
   if(!mounted()||current!==generation)return;
   variants=result;render();loaded=true;status.textContent='';
  }catch(e){
   if(!mounted()||current!==generation)return;
   if(reportAccessLost(e))denyAccess();
   else{loaded=false;status.textContent=e.message;}
  }finally{
   if(mounted()&&current===generation){pending=false;save.disabled=!loaded||variants.length>=20;}
  }
 };
 panel.addEventListener('toggle',refresh);
 if(!offer.revision)return;
 const note=document.createElement('p');note.textContent='گونهٔ تازه با موجودی صفر و بدون نمایش در ویترین ثبت می‌شود.';
 form.append(note);
 for(const [key,name,max] of [['sku','کد گونهٔ جدید',40],['variant','نام گونهٔ جدید',100],['amount','قیمت گونهٔ جدید (تومان)',24],['barcode','بارکد گونهٔ جدید (اختیاری)',24]]){
  const label=document.createElement('label'),input=document.createElement('input');
  input.id=key+'-new-'+offer.id;label.htmlFor=input.id;label.textContent=name;
  input.required=key!=='barcode';input.maxLength=max;
  if(key==='barcode'){input.inputMode='numeric';input.dir='ltr';input.autocomplete='off';}
  if(key==='amount')input.inputMode='decimal';if(key==='sku')input.dir='ltr';
  form.append(label,input);fields.push(input);
 }
 save.disabled=true;form.append(save);panel.append(form);
 form.addEventListener('submit',async e=>{
  e.preventDefault();if(!mounted()||form.hidden||!loaded||pending||save.disabled)return;
  const [sku,variant,amount,barcode]=fields.map(x=>x.value.trim());
  const normalized=amount.replace(/[۰-۹٠-٩]/g,c=>String(c.charCodeAt(0)-(c.charCodeAt(0)>=1776?1776:1632))).replace(/[٬,]/g,'');
  const match=/^(\d{1,18})(?:[٫.](\d))?$/.exec(normalized);
  if(!match){status.textContent='قیمت را به تومان و با حداکثر یک رقم اعشار وارد کن.';return;}
  const current=generation;
  pending=true;for(const x of [...fields,save])x.disabled=true;
  try{
   const saved=await request(api,'POST',{sku,variant,barcode,cashIrr:String(BigInt(match[1])*10n+BigInt(match[2]??'0'))});
   if(!mounted()||current!==generation)return;
   variants.push(saved);render();form.reset();status.textContent='گونهٔ غیرفعال ذخیره شد.';
  }catch(e){
   if(!mounted()||current!==generation)return;
   if(reportAccessLost(e))denyAccess();
   else status.textContent=e.message;
  }finally{
   if(mounted()){
    for(const x of fields)x.disabled=false;
    if(current===generation){pending=false;save.disabled=variants.length>=20;}
   }
  }
 });
}
function addPackageWeight(parent,api,sku,refresh,access){
 const panel=document.createElement('details'), summary=document.createElement('summary'), form=document.createElement('form');
 const label=document.createElement('label'), input=document.createElement('input'), save=document.createElement('button');
 const note=document.createElement('p'), status=document.createElement('p'), reload=document.createElement('button');
 const fa=new Intl.NumberFormat('fa-IR');
 const updateLabel=()=>{summary.textContent='وزن بسته‌بندی '+sku.label+' • '+(sku.packageWeightGrams==null?'ثبت نشده':fa.format(sku.packageWeightGrams)+' گرم');};
 updateLabel();status.setAttribute('role','status');
 label.textContent='وزن با بسته‌بندی (گرم)';input.inputMode='numeric';input.maxLength=9;
 input.value=sku.packageWeightGrams==null?'':fa.format(sku.packageWeightGrams);label.append(input);
 note.textContent='اگر وزن مشخص نیست، این خانه را خالی بگذارید. این تغییر قیمت و موجودی را عوض نمی‌کند.';
 save.textContent='ذخیرهٔ وزن';reload.type='button';reload.hidden=true;reload.textContent='بارگیری دوبارهٔ وزن';
 reload.addEventListener('click',()=>{if(access.current()&&!reload.hidden&&!save.disabled)void refresh();});
 form.append(label,note,save,reload,status);panel.append(summary,form);parent.append(panel);
 form.addEventListener('submit',async e=>{
  e.preventDefault();if(!access.current()||save.disabled)return;
  status.textContent='';
  const text=input.value.trim().replace(/[۰-۹٠-٩]/g,c=>String(c.charCodeAt(0)-(c.charCodeAt(0)>=1776?1776:1632))).replace(/[٬,]/g,'');
  if(text&&(!/^\d{1,6}$/.test(text)||Number(text)<1||Number(text)>100000)){
   status.textContent='وزن را به گرم و به‌صورت عدد صحیح بین ۱ تا ۱۰۰٬۰۰۰ وارد کنید.';return;
  }
  save.disabled=input.disabled=true;reload.hidden=true;
  try{
   const saved=await request(api,'POST',{expected:sku.packageWeightRevision??null,grams:text?Number(text):null});
   if(!access.current())return;
   sku.packageWeightGrams=saved.grams;sku.packageWeightRevision=saved.revision;
   input.value=saved.grams==null?'':fa.format(saved.grams);updateLabel();
   status.textContent=saved.grams==null?'وزن به‌عنوان نامشخص ذخیره شد.':'وزن بسته‌بندی ذخیره شد.';
  }catch(e){
   if(!access.current())return;
   if(reportAccessLost(e))access.deny();
   else{status.textContent=e.message;reload.hidden=e.status!==409;}
  }finally{
   if(access.current())save.disabled=input.disabled=false;
  }
 });
}
function addStockControls(parent,api,sku,describe){
 const panel=document.createElement('details'),summary=document.createElement('summary'),form=document.createElement('form');
 const direction=document.createElement('select'),amount=document.createElement('input'),reason=document.createElement('input');
 const save=document.createElement('button'),history=document.createElement('ul'),status=document.createElement('p');
 const fa=new Intl.NumberFormat('fa-IR'),date=new Intl.DateTimeFormat('fa-IR',{calendar:'persian',timeZone:'Asia/Tehran',dateStyle:'medium',timeStyle:'short'});
 const view=viewCounter;
 let busy=false,blocked=false,revision=0;
 const mounted=()=>view===viewCounter&&panel.isConnected&&!blocked;
 function lostAccess(error,confirmed=false){
  if(![401,403,404].includes(error.status))return false;
  blocked=true;++revision;
  stockIntents.delete(api);history.replaceChildren();title.hidden=true;
  form.reset();amount.value='';reason.value='';
  for(const control of [direction,amount,reason,save])control.disabled=true;
  status.textContent=(confirmed?'تغییر ثبت شد. ':'')+'دسترسی به موجودی یا وضعیت کالا تغییر کرده است. صفحه را تازه کنید و پیش از ثبت مجدد، گردش موجودی را بررسی کنید.';
  return true;
 }
 summary.textContent='مدیریت موجودی '+sku.label;
 status.setAttribute('role','status');
 direction.append(new Option('افزایش','add'),new Option('کاهش','subtract'));
 amount.inputMode='numeric';amount.required=true;amount.maxLength=7;
 reason.required=true;reason.maxLength=160;
 save.textContent='ثبت تغییر موجودی';
 for(const [key,name,field] of [['direction','نوع تغییر موجودی',direction],['quantity','تعداد تغییر موجودی',amount],['reason','دلیل تغییر موجودی',reason]]){
  const label=document.createElement('label');field.id=key+'-stock-'+sku.id;label.htmlFor=field.id;label.textContent=name;form.append(label,field);
 }
 const title=document.createElement('p');title.textContent='۲۰ تغییر اخیر این گونه';
 form.append(save);panel.append(summary,form,status,title,history);parent.append(panel);
 function sync(){
  const saved=stockIntents.get(api);
  if(saved){
   direction.value=saved.payload.delta>0?'add':'subtract';
   amount.value=String(Math.abs(saved.payload.delta));reason.value=saved.payload.reason;
  }
  for(const control of [direction,amount,reason])control.disabled=busy||Boolean(saved);
  save.disabled=busy;
  save.textContent=saved?'بررسی دوبارهٔ همین تغییر':'ثبت تغییر موجودی';
 }
 function balance(next){
  Object.assign(sku,{stock:next.stock,reservedStock:next.reservedStock,availableStock:next.availableStock});describe();
 }
 async function refresh(){
  const sent=++revision;
  let next;
  try{next=await request(api);}
  catch(err){if(mounted()&&sent===revision)throw err;return;}
  if(!mounted()||sent!==revision)return;
  balance(next);
  list(history,next.movements,x=>date.format(new Date(x.created_at))+' • '+(x.delta>0?'افزایش ':'کاهش ')+fa.format(Math.abs(x.delta))+' • '+x.reason+' • موجودی فیزیکی پس از تغییر: '+fa.format(x.resulting_on_hand));
  if(!next.movements.length){const empty=document.createElement('li');empty.textContent='هنوز تغییری ثبت نشده است.';history.append(empty);}
 }
 panel.addEventListener('toggle',()=>{if(panel.open&&!busy&&mounted())void refresh().catch(e=>{
  if(mounted()&&!lostAccess(e))status.textContent=e.message;
 });});
 sync();
 form.addEventListener('submit',async e=>{
  e.preventDefault();if(busy||!mounted())return;
  let intent=stockIntents.get(api);
  if(!intent){
   const digits=amount.value.trim().replace(/[۰-۹٠-٩]/g,c=>String(c.charCodeAt(0)-(c.charCodeAt(0)>=1776?1776:1632)));
   const quantity=Number(digits),why=reason.value.trim();
   if(!/^\d{1,7}$/.test(digits)||quantity<1||quantity>1000000||!why){status.textContent='تعداد صحیح و دلیل تغییر را وارد کن.';return;}
   intent={id:crypto.randomUUID(),payload:{delta:direction.value==='subtract'?-quantity:quantity,reason:why}};
   stockIntents.set(api,intent);
  }
  ++revision; // Do not let a read started before submission overwrite the receipt.
  busy=true;sync();
  try{
   const saved=await request(api,'POST',intent.payload,{'Idempotency-Key':intent.id});
   if(!mounted()||stockIntents.get(api)!==intent)return;
   stockIntents.delete(api);form.reset();
   status.textContent=saved.replayed?'این تغییر قبلاً ثبت شده بود. موجودی دوباره تغییر نکرد.':'تغییر موجودی ثبت شد.';
   try{await refresh();}
   catch(err){
    if(mounted()&&!lostAccess(err,true))status.textContent='تغییر ثبت شد، اما فهرست تازه نرسید. برای دیدن موجودی و گردش، بخش را دوباره باز کنید.';
   }
  }catch(err){
   if(!mounted()||stockIntents.get(api)!==intent||lostAccess(err))return;
   if([409,422].includes(err.status)){stockIntents.delete(api);status.textContent=err.message;}
   else status.textContent='نتیجه نرسید. «بررسی دوبارهٔ همین تغییر» از ثبت دوباره جلوگیری می‌کند.';
  }finally{busy=false;if(mounted())sync();}
 });
}
function addDraftEditor(details,api,row,choices,setSummary){
 const form=document.createElement('form'),heading=document.createElement('h3');
 const title=document.createElement('input'),description=document.createElement('textarea'),category=document.createElement('select');
 const save=document.createElement('button'),reload=document.createElement('button'),status=document.createElement('p');
 let revision=row.revision,stale=false;
 heading.textContent='ویرایش اطلاعات پیش‌نویس';form.append(heading);
 title.required=true;title.maxLength=160;title.value=row.title;
 description.maxLength=3000;description.value=row.description;
 for(const [text,value] of choices)category.append(new Option(text,value));
 if(row.category_slug&&!choices.some(([,value])=>value===row.category_slug))category.append(new Option(row.category_label,row.category_slug));
 category.value=row.category_slug??'';
 for(const [key,text,input] of [['title','نام پیش‌نویس',title],['description','شرح پیش‌نویس',description],['category','دستهٔ پیش‌نویس',category]]){
  const field=document.createElement('label');
  input.id='draft-'+key+'-'+row.id;field.htmlFor=input.id;field.textContent=text;form.append(field,input);
 }
 save.textContent='ثبت تغییرات پیش‌نویس';
 reload.type='button';reload.className='secondary';reload.textContent='بارگیری دوبارهٔ فهرست';reload.hidden=true;
 status.setAttribute('role','status');
 form.append(save,reload,status);details.append(form);
 reload.addEventListener('click',()=>loadOffers().catch(e=>show(e.message)));
 form.addEventListener('submit',async e=>{
  e.preventDefault();if(stale||save.disabled)return;
  const fields=[title,description,category,save];
  const payload={revision,title:title.value,description:description.value,categorySlug:category.value};
  for(const field of fields)field.disabled=true;
  try{
   const next=await request(api,'PATCH',payload);
   revision=next.revision;title.value=next.title;description.value=next.description;setSummary(next);
   status.textContent='تغییرات پیش‌نویس ذخیره شد.';
  }catch(e){
   stale=e.status===409;reload.hidden=!stale;
   status.textContent=e.message;
  }finally{
   for(const field of fields)field.disabled=false;
   save.disabled=stale;
  }
 });
}
async function load(){
 shops=await request('/api/me/stores');openWorkspace(true);
 by('onboardingPanel').open=shops.length===0;
 const target=by('stores');target.replaceChildren();by('emptyStores').hidden=shops.length!==0;target.disabled=shops.length===0;
 for(const x of shops){const o=document.createElement('option');o.value=x.id;o.textContent=x.label;target.append(o);}
 selected=shops.find(x=>x.id===selected?.id)??shops[0];target.value=selected?.id??'';
 const cases=await request('/api/seller/applications');
 list(by('applications'),cases,x=>x.business_name+' • '+(label[x.state]??x.state)+(x.review_note?' • '+x.review_note:''));
 const active=cases.find(x=>x.state==='submitted'||x.state==='approved');
 needsCorrection=!active&&cases[0]?.state==='needs_changes'?cases[0]:null;
 const hint=by('applicationHint');
 hint.textContent=active?.state==='submitted'?'درخواستت ثبت شده و منتظر بررسی است. لازم نیست دوباره ارسالش کنی.':
  active?.state==='approved'?'درخواست تأیید شد. پیش‌نویس فروشگاه را از بخش فروشگاه‌ها باز کن.':
  needsCorrection?'توضیح بازبین را بخوان و درخواست اصلاح‌شده را دوباره بفرست.':'';
 by('reviseApplication').hidden=true;by('apply').hidden=true;
 try{
  agreement=await request('/api/seller/agreement');
  by('agreementTitle').textContent=agreement.title;by('agreementContent').textContent=agreement.content;
  by('noAgreement').hidden=true;by('apply').hidden=Boolean(active||needsCorrection);by('reviseApplication').hidden=!needsCorrection;
 }catch(e){if(e.status!==404)throw e;by('noAgreement').hidden=Boolean(active);agreement=undefined;}
 await loadOffers();
}
function onForm(id,fn){
 by(id).addEventListener('submit',async e=>{
  e.preventDefault();const button=e.currentTarget.querySelector('button');const form=e.currentTarget;
  button.disabled=true;show('');
  try{await fn(form,Object.fromEntries(new FormData(form)));}catch(e){show(e.message??'درخواست انجام نشد.');}
  finally{button.disabled=false;}
 });
}
onForm('login',async(form,x)=>{
 const otp=by('sellerOtp');
 otp.removeAttribute('aria-invalid');
 if(!x.otp)delete x.otp;
 try{await request('/api/session','POST',x);}
 catch(error){
  if(error.code==='factor'||error.code==='factor_needed'){
   by('sellerSecond').open=true;
   if(error.code==='factor')otp.setAttribute('aria-invalid','true');
   by('password').focus();
  }
  throw error;
 }finally{by('password').value='';otp.value='';}
 await load();show('وارد حساب شدی.');
});
onForm('apply',async(form,x)=>{
 if(!agreement)return;
 await request('/api/seller/applications','POST',{...x,agreementVersion:agreement.version,accepted:x.accepted==='on'});
 form.reset();await load();show('درخواست برای بازبینی ثبت شد.');
});
by('reviseApplication').addEventListener('click',()=>{
 if(!needsCorrection||!agreement)return;
 const form=by('apply');form.reset();
 by('business').value=needsCorrection.business_name;by('slug').value=needsCorrection.store_slug;
 form.hidden=false;by('reviseApplication').hidden=true;by('business').focus();
});
by('offerSlug').addEventListener('invalid',()=>{by('offerWebAddress').open=true;});
onForm('newOffer',async(form,x)=>{
 const chosen=selected,view=viewCounter;if(chosen?.can_manage_catalog!==true)return;
 const digits=x.toman.trim().replace(/[۰-۹٠-٩]/g,c=>String(c.charCodeAt(0)-(c.charCodeAt(0)>=1776?1776:1632))).replace(/[٬,]/g,'');
 if(!/^\d{1,18}$/.test(digits))throw new Error('قیمت را به تومان و بدون اعشار وارد کن.');
 const {toman,...payload}=x;
 await request('/api/tenants/'+chosen.tenant+'/stores/'+chosen.id+'/offers','POST',{...payload,cashIrr:String(BigInt(digits)*10n)});
 if(view!==viewCounter||selected?.id!==chosen.id||by('workspace').hidden)return;
 form.reset();by('offerWebAddress').open=false;by('offerBarcodeDetails').open=false;await loadOffers();
 if(selected?.id===chosen.id&&!by('workspace').hidden)show('کالا به صورت پیش‌نویس ذخیره شد.');
});
function clearImport(){
 candidate=null;by('applyImport').hidden=true;by('importRows').replaceChildren();by('importResult').textContent='';
}
onForm('importForm',async()=>{
 clearImport();const source=by('importFile').files[0],shop=selected,view=viewCounter;
 if(!source||shop?.can_manage_catalog!==true)return;
 const xlsx=/\.xlsx$/i.test(source.name);
 if(!xlsx&&!/\.csv$/i.test(source.name))throw new Error('فایل باید XLSX یا CSV باشد.');
 if(source.size>(xlsx?256:128)*1024)throw new Error(xlsx?'فایل Excel حداکثر ۲۵۶ کیلوبایت است.':'فایل CSV حداکثر ۱۲۸ کیلوبایت است.');
 const base='/api/tenants/'+shop.tenant+'/stores/'+shop.id+'/catalog-imports';
 let result;
 if(xlsx){
  const r=await fetch(base,{method:'POST',headers:{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'},body:source});
  result=await r.json();if(!r.ok)throw new Error(result.message??'پیش‌نمایش انجام نشد.');
 }else result=await request(base,'POST',{csv:await source.text()});
 if(view!==viewCounter||selected?.id!==shop.id)return;
 const errors={barcode_invalid:'بارکد باید بین ۳ تا ۲۴ رقم باشد.',barcode_conflict:'بارکد در همین فروشگاه ثبت شده است.',category_invalid:'کد دستهٔ مرکزی معتبر نیست.',invalid_fields:'فیلدهای کالا معتبر نیستند.',duplicate_in_file:'کد کالا یا نشانی در فایل تکراری است.',column_count:'تعداد ستون‌های ردیف درست نیست.',formula_not_allowed:'فرمول مجاز نیست؛ مقدار ثابت وارد کن.',text_cell_required:'این سلول باید متن باشد؛ مبلغ ریالیِ عددی فقط تا ۱۵ رقم پذیرفته می‌شود.'};
 by('importResult').textContent=result.errors.length?'فایل ثبت نشد. ردیف‌های خطا را اصلاح کن.':('پیش‌نمایش '+result.total+' کالا؛ هیچ کالایی هنوز ثبت نشده است.');
 list(by('importRows'),result.errors.length?result.errors:result.items,result.errors.length?(x=>'ردیف '+x.row+': '+(errors[x.code]??x.code)):(x=>x.title+' • '+x.sku+(x.categoryLabel?' • '+x.categoryLabel:'')+(x.barcode?' • بارکد: '+x.barcode:'')));
 if(result.batch){candidate={base,batch:result.batch,shopId:shop.id};by('applyImport').hidden=false;}
});
by('applyImport').addEventListener('click',async e=>{
 const c=candidate,view=viewCounter;if(!c||selected?.id!==c.shopId||selected.can_manage_catalog!==true)return;
 const button=e.currentTarget;button.disabled=true;
 try{
  const v=await request(c.base+'/'+c.batch+'/apply','POST',{});
  if(view!==viewCounter||selected?.id!==c.shopId||by('workspace').hidden)return;
  await loadOffers();if(selected?.id===c.shopId&&!by('workspace').hidden)show(v.created+' کالا به‌صورت پیش‌نویس ثبت شد.');
 }catch(error){if(view===viewCounter)show(error.message);}finally{button.disabled=false;}
});
by('importShortcut').addEventListener('click',()=>{
 const box=by('importBox');if(box.hidden)return;
 box.open=true;box.querySelector('summary').focus();
});
// Keep the navigation scoped to sections the existing permission checks expose.
const sectionNav=by('sellerSectionNav');
const sectionLinks=[...sectionNav.querySelectorAll('[data-section]')];
const syncSectionNav=()=>{
 for(const a of sectionLinks)a.hidden=by(a.dataset.section).hidden;
 sectionNav.hidden=sectionLinks.every(a=>a.hidden);
};
const sectionObserver=new MutationObserver(syncSectionNav);
for(const a of sectionLinks){
 const target=by(a.dataset.section);
 sectionObserver.observe(target,{attributes:true,attributeFilter:['hidden']});
 a.addEventListener('click',()=>{
  if(target.hidden)return;
  if(target.tagName==='DETAILS'){target.open=true;target.querySelector('summary').focus();}
  else{target.tabIndex=-1;target.focus();}
 });
}
syncSectionNav();
let unsavedOffer=false;
const offerForm=by('newOffer');
offerForm.addEventListener('input',()=>{unsavedOffer=true;});
offerForm.addEventListener('change',()=>{unsavedOffer=true;});
offerForm.addEventListener('reset',()=>{unsavedOffer=false;});
function resetCatalogForms(){
 by('newOffer').reset();by('offerWebAddress').open=false;by('offerBarcodeDetails').open=false;by('importForm').reset();by('importBox').open=false;
}
by('stores').addEventListener('change',()=>{
 const next=shops.find(x=>x.id===by('stores').value);
 if(next?.id===selected?.id)return;
 if([by('newOffer').querySelector('button'),by('importForm').querySelector('button'),by('applyImport')].some(b=>b.disabled)){
  by('stores').value=selected?.id??'';show('لطفاً تا پایان عملیات ثبت یا ورود گروهی صبر کنید.');return;
 }
 if((unsavedOffer||by('importFile').files.length||candidate)&&!window.confirm('اطلاعات ذخیره‌نشدهٔ کالا یا فایل ورود گروهی پاک می‌شود. فروشگاه را تغییر می‌دهید؟')){
  by('stores').value=selected?.id??'';return;
 }
 selected=next;resetCatalogForms();show('');loadOffers().catch(e=>show(e.message));
});
by('logout').addEventListener('click',async()=>{
 try{await request('/api/session','DELETE');stockIntents.clear();by('offers').replaceChildren();by('applications').replaceChildren();by('stores').replaceChildren();shops=[];selected=undefined;resetCatalogForms();clearImport();agreement=undefined;themeState=null;++viewCounter;clearPaymentPreview();resetDashboard();openWorkspace(false);show('از حساب خارج شدی.');}catch(e){show(e.message);}
});
load().catch(e=>{if(e.status===401)openWorkspace(false);else show(e.message);});
