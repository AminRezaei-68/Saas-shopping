'use strict';
const by=(id)=>document.getElementById(id);
const show=(message)=>{by('status').textContent=message??'';};
let selected=undefined, agreement=undefined, shops=[];
const label={draft:'پیش‌نویس',published:'منتشرشده',archived:'بایگانی',submitted:'در صف بازبینی',needs_changes:'نیاز به اصلاح',approved:'تأییدشده',rejected:'ردشده'};
async function request(path,method='GET',value){
 const r=await fetch(path,{method,headers:value?{'Content-Type':'application/json'}:{},body:value?JSON.stringify(value):undefined});
 const x=await r.json();if(!r.ok)throw Object.assign(new Error(x.message??'درخواست انجام نشد.'),{status:r.status});return x;
}
function list(el,items,render){
 el.replaceChildren();
 for(const x of items){const li=document.createElement('li');li.textContent=render(x);el.append(li);}
}
function openWorkspace(signedIn){by('sign-in').hidden=signedIn;by('workspace').hidden=!signedIn;}
async function loadOffers(){
 const goTo=by('storeLink');goTo.replaceChildren();by('offers').replaceChildren();by('newOffer').hidden=!selected;
 if(!selected){by('dashboard').hidden=true;return;}
 const chosen=selected;
 if(chosen.published){const a=document.createElement('a');a.textContent='مشاهدهٔ ویترین عمومی فروشگاه';a.href='/shop/'+encodeURIComponent(chosen.slug);goTo.append(a);}
 else goTo.textContent='ویترین این فروشگاه هنوز منتشر نشده است.';
 const prefix='/api/tenants/'+chosen.tenant+'/stores/'+chosen.id;
 const report=request(prefix+'/overview').catch(e=>{if(e.status===404)return null;throw e;});
 const [offers,stats]=await Promise.all([request(prefix+'/offers'),report]);
 if(selected?.id!==chosen.id)return;
 list(by('offers'),offers,x=>x.title+' • '+(label[x.state]??x.state));
 by('dashboard').hidden=!stats;
 if(!stats)return;
 const fa=new Intl.NumberFormat('fa-IR');
 const raw=BigInt(stats.inventory.catalog_valuation_irr), rem=raw%10n;
 const worth=fa.format(raw/10n)+(rem?'٫'+fa.format(rem):'')+' تومان';
 by('metrics').replaceChildren();
 for(const [name,value] of [['موجودی فیزیکی',fa.format(BigInt(stats.inventory.on_hand))],['آزاد',fa.format(BigInt(stats.inventory.available))],['رزروشده',fa.format(BigInt(stats.inventory.reserved))],['ارزش موجودی به قیمت کاتالوگ',worth],['رزرو آزمایشی فعال',fa.format(BigInt(stats.drafts.open))]]){
  const cell=document.createElement('span');cell.textContent=name+': '+value;by('metrics').append(cell);
 }
 const max=Math.max(1,...stats.daily.map(x=>Number(x.reservations)));
 const localDay=new Intl.DateTimeFormat('fa-IR',{calendar:'persian',timeZone:'Asia/Tehran',month:'short',day:'numeric'});
 by('draftTrend').replaceChildren();
 for(const x of stats.daily){
  const li=document.createElement('li'),m=document.createElement('meter'),title=document.createElement('span');
  title.textContent=localDay.format(new Date(x.day+'T12:00:00Z'))+': '+fa.format(BigInt(x.reservations));
  m.min=0;m.max=max;m.value=Number(x.reservations);m.setAttribute('aria-label',title.textContent);li.append(title,m);by('draftTrend').append(li);
 }
}
async function load(){
 shops=await request('/api/me/stores');openWorkspace(true);
 const target=by('stores');target.replaceChildren();by('emptyStores').hidden=shops.length!==0;target.disabled=shops.length===0;
 for(const x of shops){const o=document.createElement('option');o.value=x.id;o.textContent=x.label;target.append(o);}
 selected=shops.find(x=>x.id===selected?.id)??shops[0];target.value=selected?.id??'';
 const cases=await request('/api/seller/applications');
 list(by('applications'),cases,x=>x.business_name+' • '+(label[x.state]??x.state)+(x.review_note?' • '+x.review_note:''));
 try{
  agreement=await request('/api/seller/agreement');
  by('agreementTitle').textContent=agreement.title;by('agreementContent').textContent=agreement.content;
  by('noAgreement').hidden=true;by('apply').hidden=false;
 }catch(e){if(e.status!==404)throw e;by('apply').hidden=true;by('noAgreement').hidden=false;agreement=undefined;}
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
 try{await request('/api/session','POST',x);}finally{by('password').value='';}
 await load();show('وارد حساب شدی.');
});
onForm('apply',async(form,x)=>{
 if(!agreement)return;
 await request('/api/seller/applications','POST',{...x,agreementVersion:agreement.version,accepted:x.accepted==='on'});
 form.reset();await load();show('درخواست برای بازبینی ثبت شد.');
});
onForm('newOffer',async(form,x)=>{
 const chosen=selected;if(!chosen)return;
 const digits=x.toman.trim().replace(/[۰-۹٠-٩]/g,c=>String(c.charCodeAt(0)-(c.charCodeAt(0)>=1776?1776:1632))).replace(/[٬,]/g,'');
 if(!/^\d{1,18}$/.test(digits))throw new Error('قیمت را به تومان و بدون اعشار وارد کن.');
 const {toman,...payload}=x;
 await request('/api/tenants/'+chosen.tenant+'/stores/'+chosen.id+'/offers','POST',{...payload,cashIrr:String(BigInt(digits)*10n)});
 form.reset();await loadOffers();show('کالا به صورت پیش‌نویس ذخیره شد.');
});
by('stores').addEventListener('change',()=>{selected=shops.find(x=>x.id===by('stores').value);loadOffers().catch(e=>show(e.message));});
by('logout').addEventListener('click',async()=>{
 try{await request('/api/session','DELETE');by('offers').replaceChildren();by('applications').replaceChildren();by('stores').replaceChildren();shops=[];selected=undefined;agreement=undefined;openWorkspace(false);show('از حساب خارج شدی.');}catch(e){show(e.message);}
});
load().catch(e=>{if(e.status===401)openWorkspace(false);else show(e.message);});
