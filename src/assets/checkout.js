'use strict';
const form=document.querySelector('[data-local-checkout]');
let guest=null;
function buyer(){
 const storage='commerce-local-guest';
 const stored=sessionStorage.getItem(storage);
 if(guest&&guest!==stored)throw new Error('Guest session changed');
 if(/^[A-Za-z0-9_-]{43}$/.test(stored??'')){guest=stored;return guest;}
 const bytes=crypto.getRandomValues(new Uint8Array(32));
 const fresh=btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
 sessionStorage.setItem(storage,fresh);
 if(sessionStorage.getItem(storage)!==fresh)throw new Error('Guest session not saved');
 guest=fresh;
 return guest;
}
const fmt=new Intl.NumberFormat('fa-IR');
function price(irr){const v=BigInt(irr),rem=v%10n;return fmt.format(v/10n)+(rem?'٫'+fmt.format(rem):'')+' تومان';}
const choice=form?.querySelector('#choice-sku'),stockNote=form?.querySelector('#variant-availability');
const alternatives=form?.querySelector('#variant-alternatives');
const currentChoice=()=>choice?.selectedOptions[0];
const hasStock=()=>choice?currentChoice()?.dataset.available==='true':form?.dataset.stock==='true';
const variantId=/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const lineKey=x=>x.product+':'+(x.skuId??'');
function selection(){
 const option=currentChoice();
 return option?{skuId:option.value,title:form.dataset.title+' • '+option.dataset.label,expectedCashIrr:option.dataset.cash}:
  {title:form.dataset.title,expectedCashIrr:form.dataset.cash,...(form.dataset.sku?{skuId:form.dataset.sku}:{})};
}
function renderChoice(){
 if(!form)return;
 if(choice)choice.disabled=false;
 document.querySelector('#product-price').textContent=price(selection().expectedCashIrr);
 stockNote.textContent=hasStock()?'موجود':choice?'این گزینه فعلاً ناموجود است.':'این کالا فعلاً ناموجود است.';
 alternatives.replaceChildren();
 const available=choice&&!hasStock()?[...choice.options].filter(x=>x.dataset.available==='true'):[];
 alternatives.hidden=!available.length;
 if(!available.length)return;
 const hint=document.createElement('p'), list=document.createElement('ul');
 hint.textContent='گزینه‌های موجود این کالا:';
 list.setAttribute('aria-label','گزینه‌های موجود');
 for(const option of available){
  const row=document.createElement('li'), button=document.createElement('button');
  button.type='button';button.className='secondary';
  button.textContent='انتخاب '+option.dataset.label+' • '+price(option.dataset.cash);
  button.addEventListener('click',()=>{
   choice.value=option.value;
   choice.dispatchEvent(new Event('change',{bubbles:true}));
   choice.focus();
  });
  row.append(button);list.append(row);
 }
 alternatives.append(hint,list);
}
choice?.addEventListener('change',renderChoice);
renderChoice();

const cart=document.querySelector('[data-local-cart]');
if(cart){
 const shop=cart.dataset.shop, stage=cart.dataset.stage, inCheckout=stage==='checkout',storage='commerce-local-cart:'+shop;
 const intentKey=storage+':pay',pay=document.querySelector('#cart-pay'),demo=document.querySelector('#checkout-demo');
 const lines=document.querySelector('#cart-lines'), total=document.querySelector('#cart-total');
 const reserve=document.querySelector('#cart-reserve'), status=document.querySelector('#cart-result'),timer=document.querySelector('#checkout-timer');
 const expiredMessage='مهلت ۱۵ دقیقه‌ای پرداخت تمام شد. برای ادامه دوباره «پرداخت» را بزنید.';
 const recoveryBox=document.querySelector('#cart-recovery'), excluded=document.querySelector('#cart-excluded');
 const recoveryNote=document.querySelector('#cart-recovery-note'), reserveAvailable=document.querySelector('#cart-available');
 const place=document.querySelector('#cart-order'), cancel=document.querySelector('#cart-cancel-order'), orderResult=document.querySelector('#cart-order-result');
 const add=document.querySelector('#cart-add'), productNote=document.querySelector('#local-result'), productCart=document.querySelector('#product-cart-link');
 const delivery=document.querySelector('#shipping-method'), shipCost=document.querySelector('#shipping-cost'), shipTotal=document.querySelector('#shipping-total');
 const freeNote=document.querySelector('#shipping-free-note'), etaNote=document.querySelector('#shipping-eta');
 let quote=null, quoteTimeout;
 const reviewStatus=document.querySelector('#cart-review-status'),reviewLines=document.querySelector('#cart-review-lines');
 let review=null, reviewTimer=null;
 const reviewBlocking=()=>Boolean(review?.pending||review?.lines?.some(x=>x.status==='price_changed'));
 function variantPageLink(item){
  const link=document.createElement('a');
  link.href='/shop/'+encodeURIComponent(shop)+'/products/'+encodeURIComponent(item.product);
  link.textContent='دیدن رنگ‌ها و مدل‌ها';
  link.setAttribute('aria-label','دیدن رنگ‌ها و مدل‌های '+item.title);
  link.className='cart-variant-link';
  return link;
 }
 function updateReview(){
  if(stage!=='cart')return;
  const items=requestItems(), payload=JSON.stringify({items});
  if(!items.length||state.hold){
   review?.controller?.abort();clearTimeout(reviewTimer);review=null;
   reviewStatus.textContent='';reviewLines.replaceChildren();return;
  }
  if(review?.payload===payload)return;
  review?.controller?.abort();clearTimeout(reviewTimer);
  const check={payload,controller:new AbortController(),pending:true};
  review=check;reviewLines.replaceChildren();
  reviewStatus.textContent='در حال بررسی قیمت و موجودی سبد…';
  reviewTimer=setTimeout(async()=>{
   try{
    const response=await fetch('/api/local-checkout/'+encodeURIComponent(shop)+'/cart-preview',{
     method:'POST',headers:{'Content-Type':'application/json'},body:payload,
     signal:AbortSignal.any([check.controller.signal,AbortSignal.timeout(6000)])});
    const result=await response.json();
    if(review!==check)return;
    const valid=response.ok&&Array.isArray(result.lines)&&result.lines.length===items.length&&result.lines.every((row,i)=>
     row&&lineKey(row)===lineKey(items[i])&&['missing','price_changed','unavailable','available'].includes(row.status)&&
     (row.status!=='price_changed'||amountPattern.test(row.currentCashIrr??'')));
    if(!valid)throw new Error('Review unavailable');
    check.lines=result.lines;
    const problems=check.lines.filter(x=>x.status!=='available');
    reviewStatus.textContent=problems.length?'قبل از پرداخت، تغییرات این اقلام را بررسی کنید.':'';
    for(const row of problems){
     const item=state.items.find(x=>lineKey(x)===lineKey(row));
     const li=document.createElement('li');
     if(row.status==='price_changed'){
      li.textContent=item.title+' • قیمت قبلی: '+price(item.expectedCashIrr)+' • قیمت جدید: '+price(row.currentCashIrr);
      if(item.skuId){
       const accept=document.createElement('button');
       accept.type='button';accept.className='secondary';accept.textContent='پذیرش قیمت جدید';
       accept.setAttribute('aria-label','پذیرش قیمت جدید '+item.title);
       accept.addEventListener('click',()=>{
        if(review!==check||busy||state.hold||!state.items.includes(item))return;
        item.expectedCashIrr=row.currentCashIrr;state.key=null;resetOrder();clearRecovery();
        status.textContent='قیمت جدید پذیرفته شد؛ هنوز رزروی انجام نشده است.';
        render();persist();total.focus();
       });
       li.append(accept);
      }else li.append(' • برای انتخاب دوباره، صفحهٔ کالا را باز کنید.');
     }else{
      const note=document.createElement('span');
      note.textContent=item.title+' • '+(row.status==='missing'?'دیگر قابل خرید نیست.':'برای تعداد انتخاب‌شده موجود نیست.');
      li.append(note);
      if(row.status==='unavailable')li.append(variantPageLink(item));
     }
     reviewLines.append(li);
    }
   }catch{
    if(review===check)reviewStatus.textContent='بررسی اولیه ممکن نبود؛ قیمت و موجودی هنگام پرداخت دوباره بررسی می‌شود.';
   }finally{
    if(review===check){check.pending=false;render();}
   }
  },120);
 }

 const requestItems=()=>state.items.map(({product,quantity,expectedCashIrr,skuId})=>({product,quantity,expectedCashIrr,skuId}));
 const subtotal=items=>items.reduce((sum,x)=>sum+BigInt(x.expectedCashIrr)*BigInt(x.quantity),0n);
 const amountPattern=/^(?:0|[1-9][0-9]{0,17})$/;
 const citySelect=document.querySelector('#shipping-city'), cityNote=document.querySelector('#shipping-city-note');
 const cityFields=document.querySelector('#shipping-city-fields');
 const eligibleCities=new Set(citySelect?.dataset.covered.split(',')??[]);
 const cityNames={tehran:'تهران',karaj:'کرج',isfahan:'اصفهان',shiraz:'شیراز',mashhad:'مشهد',tabriz:'تبریز',qom:'قم'};
 const shipNames={pickup:'تحویل حضوری',seller_delivery:'ارسال توسط فروشگاه'};
 const validEta=eta=>eta&&Object.keys(eta).length===2&&Number.isInteger(eta.minDays)&&
  Number.isInteger(eta.maxDays)&&eta.minDays>=1&&eta.maxDays>=eta.minDays&&eta.maxDays<=60;
 const etaText=({minDays,maxDays})=>'تحویل تخمینی: '+fmt.format(minDays)+(minDays===maxDays?'':' تا '+fmt.format(maxDays))+' روز پس از تکمیل خرید';
 const validShipping=x=>x&&Object.hasOwn(shipNames,x.method)&&typeof x.cashIrr==='string'&&/^(?:0|[1-9][0-9]{0,17})$/.test(x.cashIrr)&&(!Object.hasOwn(x,'city')||(x.method==='seller_delivery'&&Object.hasOwn(cityNames,x.city)))&&(!Object.hasOwn(x,'eta')||(x.method==='seller_delivery'&&validEta(x.eta)));
 const shipText=x=>x.cashIrr==='0'?'رایگان':price(x.cashIrr);
 const cartCount=document.querySelector('#nav-cart-count'), viewOrders=document.querySelector('#view-orders'), slug=/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
 let busy=false, receipt=null, orderId=null, state={items:[],key:null,hold:null,pending:false}, saved, subset=null,retryCheckout=false;
 try{saved=JSON.parse(sessionStorage.getItem(storage)??'null');}catch{}
 if(saved&&Array.isArray(saved.items)&&saved.items.length<=8&&
    saved.items.every(x=>x&&slug.test(x.product)&&typeof x.title==='string'&&(x.skuId===undefined||variantId.test(x.skuId))&&
      Number.isInteger(x.quantity)&&x.quantity>=1&&x.quantity<=10&&/^(0|[1-9][0-9]{0,18})$/.test(x.expectedCashIrr))&&
    new Set(saved.items.map(lineKey)).size===saved.items.length&&
    !saved.items.some(x=>!x.skuId&&saved.items.filter(y=>y.product===x.product).length>1)){
  state.items=saved.items;
  if(validShipping(saved.shipping))state.shipping=saved.shipping;
  state.weightedDelivery=saved.weightedDelivery===true;
  if(typeof saved.deliveryRule?.base==='string'&&amountPattern.test(saved.deliveryRule.base)&&
   typeof saved.deliveryRule.threshold==='string'&&/^[1-9][0-9]{0,17}$/.test(saved.deliveryRule.threshold))state.deliveryRule=saved.deliveryRule;
  if(Object.hasOwn(cityNames,saved.city)||saved.city==='other')state.city=saved.city;
  if(variantId.test(saved.key??''))state.key=saved.key;
  state.pending=Boolean(state.key&&saved.pending===true);
  retryCheckout=inCheckout&&state.pending;
  if(state.key&&variantId.test(saved.hold?.id??'')&&Number.isFinite(saved.hold.until)&&saved.hold.until>Date.now()&&saved.hold.until<=Date.now()+900000){
   state.hold={id:saved.hold.id,until:saved.hold.until,shipping:validShipping(saved.hold.shipping)?saved.hold.shipping:null};receipt=state.hold.id;
   if(variantId.test(saved.hold.orderId??'')){orderId=saved.hold.orderId;state.hold.orderId=orderId;place.textContent='نمایش سفارش';}
  }else if(saved.hold){
   state.key=null;
   retryCheckout=inCheckout;
   if(inCheckout)status.textContent=expiredMessage;
  }
 }
 function availability(){
  if(!delivery)return;
  const option=[...delivery.options].find(x=>x.value==='seller_delivery');
  if(!option)return;
  const cityAllowed=!citySelect||eligibleCities.has(citySelect.value);
  const rates=JSON.parse(option.dataset.rates), city=citySelect?.value??'';
  const base=Object.hasOwn(rates,city)?rates[city]:option.dataset.base, threshold=option.dataset.freeAbove;
  option.dataset.cityBase=base;
  option.dataset.cash=threshold&&subtotal(state.items)>=BigInt(threshold)?'0':base;
  option.textContent=shipNames.seller_delivery+(!cityAllowed?'':option.dataset.weighted?' • بر اساس وزن':' • '+shipText({cashIrr:option.dataset.cash}));
  if(cityNote)cityNote.textContent=!city?'برای بررسی امکان ارسال و هزینه، شهر را انتخاب کنید.':
   !cityAllowed?'ارسال فروشگاه به این شهر فعال نیست.':'ارسال فروشگاه به این شهر در دسترس است.';
 }
 function refreshSelectedQuote(){
  const option=delivery?.selectedOptions[0];
  const sellerSelected=option?.value==='seller_delivery';
  const seller=sellerSelected&&(!citySelect||eligibleCities.has(citySelect.value));
  if(cityFields)cityFields.hidden=!sellerSelected;
  const city=seller?citySelect?.value:undefined;
  state.weightedDelivery=Boolean(seller&&option.dataset.weighted);
  if(state.weightedDelivery&&state.items.length){
   const payload={items:requestItems(),city},key=JSON.stringify(payload);
   if(quote?.key!==key){
    const current={key};quote=current;
    clearTimeout(quoteTimeout);
    quoteTimeout=setTimeout(async()=>{
     try{
      const response=await fetch('/api/local-checkout/'+encodeURIComponent(shop)+'/shipping-quote',{
       method:'POST',headers:{'Content-Type':'application/json'},body:key});
      const result=await response.json();
      if(response.ok&&validShipping(result)&&result.method==='seller_delivery'&&result.city===city)current.shipping=result;
      else current.message=result.message??'هزینهٔ ارسال فعلاً مشخص نیست.';
     }catch{current.message='هزینهٔ ارسال خوانده نشد. دوباره این روش را انتخاب کنید.';}
     if(quote===current){render();persist();}
    },160);
   }
   state.shipping=quote.shipping??null;
  }else{
   clearTimeout(quoteTimeout);quote=null;
   const eta=seller?{minDays:Number(option.dataset.etaMin),maxDays:Number(option.dataset.etaMax)}:null;
   const next=option&&!option.disabled&&(!sellerSelected||seller)?{method:option.value,cashIrr:option.dataset.cash,...(city?{city}:{}),...(validEta(eta)?{eta}:{})}:null;
   state.shipping=validShipping(next)?next:null;
  }
  state.deliveryRule=state.shipping?.method==='seller_delivery'&&option.dataset.freeAbove?
   {base:option.dataset.cityBase,threshold:option.dataset.freeAbove}:null;
 }
 if(citySelect)citySelect.value=state.city??'';
 availability();
 if(delivery&&state.shipping&&!state.hold){
  const option=[...delivery.options].find(x=>x.value===state.shipping.method&&(x.dataset.weighted||x.dataset.cash===state.shipping.cashIrr)&&!x.disabled&&(x.value!=='seller_delivery'||state.shipping.city===(citySelect?citySelect.value:undefined)));
  if(option)delivery.value=option.value;
  else{state.shipping=null;state.key=null;state.pending=false;}
 }
 if(stage==='cart'&&!state.hold)refreshSelectedQuote();
 citySelect?.addEventListener('change',()=>{
  if(state.hold||busy)return;
  state.city=citySelect.value;
  if(delivery?.value==='seller_delivery'){state.key=null;resetOrder();}
  render();persist();
 });
 delivery?.addEventListener('change',()=>{
  if(state.hold||busy)return;
  if(quote?.message)quote=null;
  state.key=null;resetOrder();status.textContent='';render();persist();
 });
 function persist(){
  try{sessionStorage.setItem(storage,JSON.stringify(state));return true;}
  catch{(productNote??status).textContent='ذخیرهٔ سبد خرید در مرورگر ممکن نیست.';return false;}
 }
 const history=document.querySelector('#guest-order-history'), refresh=document.querySelector('#guest-history-refresh');
 const historyRows=document.querySelector('#guest-history-list'), historyStatus=document.querySelector('#guest-history-status');
 const supportReasons={order_question:'سؤال دربارهٔ سفارش',return_question:'سؤال دربارهٔ مرجوعی',other:'سایر'};
 function orderSupport(orderId){
  const area=document.createElement('section'), heading=document.createElement('strong'), caption=document.createElement('label');
  heading.textContent='پشتیبانی سفارش';caption.textContent='موضوع درخواست';
  const select=document.createElement('select'), send=document.createElement('button'), result=document.createElement('p');
  result.setAttribute('role','status');send.type='button';send.textContent='ارسال درخواست';send.disabled=true;
  const path='/api/local-checkout/'+encodeURIComponent(shop)+'/orders/'+encodeURIComponent(orderId)+'/support';
  for(const [key,value] of Object.entries(supportReasons)){
   const option=document.createElement('option');option.value=key;option.textContent=value;select.append(option);
  }
  caption.append(select);
  async function check(write){
   send.disabled=true;
   try{
    const headers={'X-Guest-Token':buyer()};if(write)headers['Content-Type']='application/json';
    const response=await fetch(path,{method:write?'POST':'GET',headers,body:write?JSON.stringify({reason:select.value}):undefined});
    const ticket=await response.json();
    if(response.status===409){await check(false);return;}
    if(!response.ok)throw new Error('request not available');
    if(ticket){
     result.textContent=(ticket.status==='reviewed'?'بررسی شد':'در انتظار بررسی')+' • '+supportReasons[ticket.reason]+' • بدون بازپرداخت';
     caption.hidden=true;send.hidden=true;
    }else{
     result.textContent='ثبت درخواست، مرجوعی یا بازپرداخت را انجام نمی‌دهد.';
     send.disabled=false;
    }
   }catch{result.textContent='وضعیت درخواست فعلاً در دسترس نیست.';send.disabled=!write;}
  }
  send.addEventListener('click',()=>void check(true));
  area.append(heading,caption,send,result);
  return {area,check};
 }
 function orderReturn(orderId){
  const area=document.createElement('section'), title=document.createElement('strong'), send=document.createElement('button'), status=document.createElement('p');
  const path='/api/local-checkout/'+encodeURIComponent(shop)+'/orders/'+encodeURIComponent(orderId)+'/return';
  area.hidden=true;title.textContent='مرجوعی';send.textContent='درخواست مرجوعی';send.type='button';send.hidden=true;
  status.setAttribute('role','status');area.append(title,send,status);
  const labels={pending:'درخواست مرجوعی در انتظار تصمیم است.',approved:'درخواست تأیید شد؛ کالا دریافت نشده و وجهی برنگشته است.',declined:'درخواست مرجوعی رد شد.'};
  async function check(write){
   send.disabled=true;
   try{
    const r=await fetch(path,{method:write?'POST':'GET',headers:{'X-Guest-Token':buyer()}});
    if(write&&r.status===409){await check(false);return;}
    if(!r.ok)throw new Error('return unavailable');
    const result=await r.json();
    area.hidden=!result.eligible;send.hidden=!result.eligible||!!result.request;
    if(result.eligible)status.textContent=result.request?.receivedAt?'دریافت آزمایشی مرجوعی ثبت شد؛ موجودی تغییر نکرده و وجهی برنگشته است.':
     result.request?labels[result.request.status]:'ثبت درخواست به‌تنهایی کالا یا وجهی برنمی‌گرداند.';
   }catch{area.hidden=false;status.textContent='وضعیت مرجوعی فعلاً در دسترس نیست.';}
   finally{send.disabled=false;}
  }
  send.addEventListener('click',()=>void check(true));
  return {area,check};
 }
 function orderTracking(orderId){
  const area=document.createElement('section'), heading=document.createElement('strong'), progress=document.createElement('p'), list=document.createElement('ol');
  const deliveryStages=[['registered','ثبت سفارش'],['preparing','آماده‌سازی'],['shipped','ارسال'],['delivered','تحویل']];
  const pickupStages=[['registered','ثبت سفارش'],['preparing','آماده‌سازی'],['ready_pickup','آمادهٔ تحویل حضوری'],['picked_up','تحویل حضوری']];
  const path='/api/local-checkout/'+encodeURIComponent(shop)+'/orders/'+encodeURIComponent(orderId)+'/tracking';
  const tracking=document.createElement('p'), code=document.createElement('bdi');
  tracking.append('شمارهٔ پیگیری آزمایشی: ',code);tracking.className='simulation-tracking-code';
  code.dir='ltr';tracking.hidden=true;
  let request=0;
  heading.textContent='پیگیری سفارش';progress.setAttribute('role','status');list.className='order-tracking';
  area.append(heading,progress,tracking,list);
  async function check(){
   const current=++request;
   progress.textContent='در حال دریافت وضعیت سفارش…';list.replaceChildren();tracking.hidden=true;code.textContent='';
   try{
    const response=await fetch(path,{headers:{'X-Guest-Token':buyer()}}), result=await response.json();
    if(current!==request)return;
    const pickup=result.fulfillmentMethod==='pickup', stages=pickup?pickupStages:deliveryStages;
    const index=stages.findIndex(([key])=>key===result.status);
    if(!response.ok||result.simulation!==true||(index<0&&result.status!=='cancelled'))throw new Error('tracking unavailable');
    if(result.status==='cancelled'){progress.textContent='سفارش لغو شده است.';return;}
    progress.textContent='وضعیت آزمایشی: '+stages[index][1]+(pickup?' (بدون تحویل واقعی)':' (بدون ارسال واقعی)');
    if(!pickup&&index>=2&&/^DEMO-[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/.test(result.trackingCode??'')){
     code.textContent=result.trackingCode;tracking.hidden=false;
    }
    stages.forEach(([,label],i)=>{
     const item=document.createElement('li');item.textContent=label;
     if(i===index)item.setAttribute('aria-current','step');
     if(i<index)item.dataset.done='true';
     list.append(item);
    });
   }catch{if(current===request)progress.textContent='وضعیت سفارش فعلاً در دسترس نیست.';}
  }
  return {area,check};
 }
 const historyDate=new Intl.DateTimeFormat('fa-IR',{calendar:'persian',timeZone:'Asia/Tehran',dateStyle:'short',timeStyle:'short'});
 const reservationStates={held:'در انتظار پرداخت',expired:'مهلت پرداخت تمام شد',cancelled:'لغوشده'};
 const shopLabel=document.querySelector('body > header a')?.textContent?.trim()||shop;
 const receiptDialog=document.createElement('dialog'), receiptBody=document.createElement('article'), receiptHeading=document.createElement('h2');
 const receiptActions=document.createElement('div'), closeReceipt=document.createElement('button'), printReceipt=document.createElement('button');
 receiptDialog.id='local-order-receipt';receiptDialog.setAttribute('aria-labelledby','local-order-receipt-title');
 receiptHeading.id='local-order-receipt-title';receiptHeading.textContent='پیش‌فاکتور سفارش';
 closeReceipt.type=printReceipt.type='button';closeReceipt.autofocus=true;closeReceipt.textContent='بستن';printReceipt.textContent='چاپ پیش‌فاکتور';
 receiptActions.className='receipt-actions';receiptActions.append(printReceipt,closeReceipt);
 receiptDialog.append(receiptHeading,receiptBody,receiptActions);document.body.append(receiptDialog);
 let receiptTrigger=null;
 function clearReceipt(){
  receiptBody.replaceChildren();
  const target=receiptTrigger?.isConnected?receiptTrigger:refresh;
  receiptTrigger=null;
  return target;
 }
 function dismissReceipt(){
  const target=clearReceipt(); // Clear sensitive receipt text before hiding the modal.
  receiptDialog.close();
  if(target&&!target.disabled)target.focus();
 }
 closeReceipt.addEventListener('click',dismissReceipt);
 receiptDialog.addEventListener('cancel',e=>{e.preventDefault();dismissReceipt();});
 receiptDialog.addEventListener('close',()=>{
  if(receiptDialog.open||!receiptTrigger)return;
  const target=clearReceipt();
  if(target&&!target.disabled)target.focus();
 });
 printReceipt.addEventListener('click',()=>{if(receiptDialog.open)window.print();});
 const ordersUrl='/api/local-checkout/'+encodeURIComponent(shop)+'/orders';
 async function readHistory(){
  const response=await fetch(ordersUrl,{headers:{'X-Guest-Token':buyer()}});
  const rows=await response.json();
  if(!response.ok||!Array.isArray(rows))throw new Error('history unavailable');
  return rows;
 }
 function buildReceipt(row){
  function element(tag,text){const node=document.createElement(tag);node.textContent=text;return node;}
  const id=element('bdi',row.id);id.dir='ltr';
  const reference=element('p','شمارهٔ سفارش: ');reference.append(id);
  const scope=element('p','فروشگاه: '+shopLabel);
  const date=element('p','ثبت سفارش: '+historyDate.format(new Date(row.created_at))+' (وقت تهران)');
  const reservation=element('p','وضعیت رزرو: '+reservationStates[row.reservation_status]);
  const warning=element('p','هیچ مبلغی پرداخت نشده است. این رسید فاکتور رسمی یا تأیید پرداخت نیست.');
  const table=document.createElement('table'), header=table.createTHead().insertRow(), rows=table.createTBody();
  table.createCaption().textContent='اقلام ثبت‌شدهٔ سفارش';
  for(const label of ['کالا','تعداد','قیمت واحد','جمع ردیف']){
   const th=element('th',label);th.scope='col';header.append(th);
  }
  for(const x of row.items){
   const tr=rows.insertRow();
   for(const text of [x.title,fmt.format(x.quantity),price(x.cashIrr),price(BigInt(x.cashIrr)*BigInt(x.quantity))])tr.append(element('td',text));
  }
  const total=element('p','جمع کالاها: '+price(row.goods_subtotal_irr));
  const shipping=validShipping(row.shipping)?row.shipping:null;
  const costs=shipping?[
   element('p','روش تحویل: '+shipNames[shipping.method]+(shipping.city?' • '+cityNames[shipping.city]:'')),
   element('p','هزینهٔ تحویل: '+shipText(shipping)),
   ...(shipping.eta?[element('p',etaText(shipping.eta))]:[]),
   element('p','جمع کالاها و تحویل: '+price(BigInt(row.goods_subtotal_irr)+BigInt(shipping.cashIrr)))
  ]:[element('p','هزینهٔ ارسال در این پیش‌فاکتور مشخص نیست.')];
  return [warning,scope,reference,date,reservation,table,total,...costs];
 }
 async function openReceipt(button,id,feedback){
  if(button.disabled||receiptDialog.open)return;
  button.disabled=true;feedback.textContent='';
  try{
   const row=(await readHistory()).find(x=>x.id===id);
   if(!button.isConnected||receiptDialog.open)return;
   if(!row)throw new Error('receipt unavailable');
   receiptBody.replaceChildren(...buildReceipt(row));receiptTrigger=button;receiptDialog.showModal();
  }catch{feedback.textContent='رسید فعلاً در دسترس نیست. دوباره تلاش کن.';}
  finally{button.disabled=false;}
 }
 async function loadHistory(){
  if(refresh.disabled)return;
  refresh.disabled=true;historyStatus.textContent='در حال خواندن سوابق…';
  try{
   const data=await readHistory();
   historyRows.replaceChildren();
   for(const row of data){
    const li=document.createElement('li'), group=document.createElement('details'), label=document.createElement('summary');
    label.textContent=reservationStates[row.reservation_status]+' • '+historyDate.format(new Date(row.created_at))+' • '+price(row.goods_subtotal_irr);
    const id=document.createElement('bdi');id.dir='ltr';id.textContent=row.id;
    const items=document.createElement('ul');
    for(const x of row.items){const line=document.createElement('li');line.textContent=x.title+' • '+fmt.format(x.quantity)+' عدد';items.append(line);}
    const showReceipt=document.createElement('button'), feedback=document.createElement('p');
    showReceipt.textContent='مشاهدهٔ پیش‌فاکتور';showReceipt.type='button';feedback.setAttribute('role','status');
    showReceipt.addEventListener('click',()=>void openReceipt(showReceipt,row.id,feedback));
    const support=orderSupport(row.id), returns=orderReturn(row.id), tracking=orderTracking(row.id);
    group.addEventListener('toggle',()=>{if(group.open){void tracking.check();void support.check(false);void returns.check(false);}});
    group.append(label,id,items,showReceipt,feedback,tracking.area,returns.area,support.area);li.append(group);historyRows.append(li);
   }
   historyStatus.textContent=data.length?'':'هنوز سفارشی ثبت نکرده‌اید.';
  }catch{historyRows.replaceChildren();historyStatus.textContent='سوابق فعلاً در دسترس نیستند.';}
  finally{refresh.disabled=false;}
 }
 if(stage==='orders')void loadHistory();
 refresh.addEventListener('click',loadHistory);
 function resetOrder(){state.hold=null;state.pending=false;receipt=null;orderId=null;orderResult.textContent='';viewOrders.hidden=true;place.textContent='ثبت سفارش آزمایشی';}
 function updateTimer(){
  timer.hidden=!inCheckout||!state.hold;
  if(!state.hold)return;
  const seconds=Math.max(0,Math.ceil((state.hold.until-Date.now())/1000));
  if(!seconds){
   state.key=null;resetOrder();retryCheckout=inCheckout;persist();render();
   status.textContent=expiredMessage;
   return;
  }
  if(inCheckout)timer.textContent='زمان باقی‌مانده برای پرداخت: '+fmt.format(Math.floor(seconds/60))+':'+new Intl.NumberFormat('fa-IR',{minimumIntegerDigits:2}).format(seconds%60);
 }
 function clearRecovery(){
  subset=null;recoveryBox.hidden=true;reserveAvailable.hidden=true;excluded.replaceChildren();recoveryNote.textContent='';
 }
 function showRecovery(rows){
  clearRecovery();
  if(!Array.isArray(rows)||rows.length!==state.items.length)return;
  const reasons={missing:'دیگر قابل رزرو نیست',unavailable:'برای تعداد انتخاب‌شده موجود نیست',price_changed:'قیمت تغییر کرده است'};
  const byLine=new Map(rows.map(x=>[lineKey(x),x.status]));
  if(byLine.size!==rows.length||!state.items.every(x=>['available',...Object.keys(reasons)].includes(byLine.get(lineKey(x)))))return;
  const blocked=state.items.filter(x=>byLine.get(lineKey(x))!=='available');
  if(!blocked.length)return;
  for(const x of blocked){
   const row=document.createElement('li'),note=document.createElement('span'),reason=byLine.get(lineKey(x));
   note.textContent=x.title+' — '+reasons[reason];row.append(note);
   if(reason==='unavailable')row.append(variantPageLink(x));
   excluded.append(row);
  }
  const ready=state.items.filter(x=>byLine.get(lineKey(x))==='available');
  recoveryBox.hidden=false;
  if(ready.length){
   subset=ready;reserveAvailable.hidden=false;
   recoveryNote.textContent='با انتخاب این گزینه، فقط اقلامی که با همین قیمت و تعداد قابل رزرو هستند در سبد می‌مانند. هیچ رنگی جایگزین نمی‌شود.';
  }
 }
 function render(){
  if(stage==='cart'&&!state.hold){availability();refreshSelectedQuote();}
  updateReview();
  const focused=document.activeElement;
  const previousAction=lines.contains(focused)?focused?.dataset.cartAction:null;
  const previousLine=previousAction?focused.closest('li')?.dataset.cartLine:null;
  lines.replaceChildren();
  let sum=0n;
  for(const item of state.items){
   const li=document.createElement('li'), remove=document.createElement('button');
   li.className='cart-item';li.dataset.cartLine=lineKey(item);
   const title=document.createElement('strong'), linePrice=document.createElement('span'), controls=document.createElement('div');
   title.textContent=item.title;linePrice.textContent='قیمت واحد: '+price(item.expectedCashIrr)+' • جمع: '+price(BigInt(item.expectedCashIrr)*BigInt(item.quantity));
   li.append(title,linePrice);controls.className='cart-quantity';
   const count=document.createElement('span');count.textContent=fmt.format(item.quantity);count.setAttribute('aria-label','تعداد: '+count.textContent);
   if(stage==='cart')for(const [delta,sign,label] of [[-1,'−','کاهش تعداد'],[1,'+','افزایش تعداد']]){
    const step=document.createElement('button');step.type='button';step.className='secondary';step.textContent=sign;
    step.dataset.cartAction=delta===-1?'decrease':'increase';step.setAttribute('aria-label',label+' '+item.title);step.disabled=busy||!!state.hold||item.quantity+delta<1||item.quantity+delta>10;
    step.addEventListener('click',()=>{
     if(step.disabled)return;
     item.quantity+=delta;state.key=null;resetOrder();clearRecovery();status.textContent='';render();persist();
    });
    if(delta===-1)controls.append(step,count);else controls.append(step);
   }
   if(stage==='cart')li.append(controls);else li.append('تعداد: '+fmt.format(item.quantity));
   remove.type='button';remove.dataset.cartAction='remove';remove.textContent='حذف';remove.setAttribute('aria-label','حذف '+item.title+' از سبد');remove.disabled=busy||Boolean(state.hold);
   remove.addEventListener('click',()=>{
    if(busy||state.hold)return;
    const at=state.items.indexOf(item);
    state.items=state.items.filter(x=>lineKey(x)!==lineKey(item));state.key=null;resetOrder();clearRecovery();
    status.textContent=item.title+' از سبد خرید حذف شد.';render();persist();
    const next=lines.children[Math.min(at,lines.children.length-1)]?.querySelector('button[data-cart-action="remove"]')??lines.parentElement.querySelector('a');
    next?.focus();
   });
   if(stage==='cart'){remove.className='secondary';controls.append(remove);}lines.append(li);sum+=BigInt(item.expectedCashIrr)*BigInt(item.quantity);
  }
  const units=state.items.reduce((n,x)=>n+x.quantity,0);
  cartCount.hidden=!units;cartCount.textContent=fmt.format(units);
  const totalText=state.items.length?'جمع کالاها: '+price(sum):'سبد خرید خالی است.';
  if(total.textContent!==totalText)total.textContent=totalText;
  if(previousLine&&previousAction){
   const row=[...lines.children].find(x=>x.dataset.cartLine===previousLine);
   const actions=[...(row?.querySelectorAll('button:not(:disabled)')??[])];
   (actions.find(x=>x.dataset.cartAction===previousAction)??actions[0])?.focus({preventScroll:true});
  }
  reserve.hidden=!inCheckout||!retryCheckout||Boolean(state.hold)||Boolean(subset);
  reserve.disabled=reserve.hidden||busy||!state.items.length;
  const shipping=state.hold?state.hold.shipping:state.shipping;
  shipCost.hidden=!units;shipTotal.hidden=!units||!shipping;
  etaNote.hidden=!units||!shipping?.eta;
  etaNote.textContent=etaNote.hidden?'':etaText(shipping.eta);
  const rule=state.deliveryRule;
  const freeHint=Boolean(stage==='cart'&&units&&shipping?.method==='seller_delivery'&&rule&&(state.weightedDelivery||rule.base!=='0'));
  freeNote.hidden=!freeHint;
  freeNote.textContent=!freeHint?'':sum>=BigInt(rule.threshold)?'این سفارش مشمول ارسال رایگان است.':
   price(BigInt(rule.threshold)-sum)+' تا ارسال رایگان';

  shipCost.textContent=shipping?'هزینهٔ تحویل: '+shipText(shipping)+(inCheckout?' • '+shipNames[shipping.method]:''):
   stage==='cart'&&state.weightedDelivery?(quote?.message??'در حال محاسبهٔ هزینهٔ ارسال…'):
   delivery?.value==='seller_delivery'&&citySelect?(citySelect.value?'ارسال به این شهر در دسترس نیست. روش دیگری انتخاب کنید.':'برای ادامه، شهر تحویل را انتخاب کنید.'):
   delivery?'یک روش تحویل انتخاب کنید.':'هزینهٔ ارسال هنوز مشخص نیست.';
  shipTotal.textContent=shipping?'جمع کالاها و تحویل: '+price(sum+BigInt(shipping.cashIrr)):'';
  if(delivery)delivery.disabled=busy||!!state.hold;
  if(citySelect)citySelect.disabled=busy||!!state.hold;
  if(pay){
   pay.disabled=busy||reviewBlocking()||!state.items.length||!!(delivery&&!shipping);
   pay.parentElement.hidden=!units;
   pay.previousElementSibling.textContent=units?(shipping?'جمع سفارش: '+price(sum+BigInt(shipping.cashIrr)):totalText):'';
  }
  if(add)add.disabled=busy||!hasStock()||Boolean(state.hold);
  reserveAvailable.disabled=busy||!subset;
  place.hidden=!inCheckout||!receipt||!!orderId;place.disabled=!inCheckout||busy||!receipt;cancel.hidden=!inCheckout||!orderId;cancel.disabled=!inCheckout||busy||!orderId;
  demo.hidden=!inCheckout||!receipt;
  if(inCheckout&&orderId)viewOrders.hidden=false;
  updateTimer();
 }
 choice?.addEventListener('change',render);
 form?.addEventListener('submit',e=>{
  e.preventDefault();
  if(busy||state.hold||!hasStock())return;
  const quantity=Number(new FormData(form).get('qty'));
  if(!Number.isInteger(quantity)||quantity<1||quantity>10){form.reportValidity();return;}
  const item={product:form.dataset.product,quantity,...selection()};
  const old=state.items.find(x=>lineKey(x)===lineKey(item));
  const keep=state.items.filter(x=>lineKey(x)!==lineKey(item)&&(x.product!==item.product||x.skuId&&item.skuId));
  if(keep.length>=8){productNote.textContent='سبد خرید حداکثر ۸ نوع کالا می‌پذیرد.';return;}
  if(old&&old.expectedCashIrr!==item.expectedCashIrr){
   productNote.textContent='قیمت این کالا تغییر کرده است. قیمت جدید را ابتدا در سبد خرید بررسی و تأیید کنید.';
   productCart.hidden=false;return;
  }
  const combined=(old?.quantity??0)+quantity;
  if(combined>10){
   productNote.textContent='حداکثر ۱۰ عدد از هر مدل کالا در سبد مجاز است. تعداد فعلی را در سبد خرید بررسی کنید.';
   productCart.hidden=false;return;
  }
  // Repeated Add means add to the existing quantity, not overwrite it.
  // Stock remains a server-side reservation check; adding does not hold inventory.
  item.quantity=combined;
  state.items=old?state.items.map(x=>lineKey(x)===lineKey(item)?item:x):keep.concat(item);
  state.key=null;resetOrder();clearRecovery();
  if(persist())productNote.textContent=old?'تعداد این مدل در سبد خرید: '+fmt.format(combined):'کالا به سبد خرید اضافه شد.';
  render();productCart.hidden=false;
 });
 async function reserveCart(){
  if(!inCheckout||busy||state.hold||!state.items.length)return;
  // Save guest identity and retry key before holding stock.
  let token;
  try{token=buyer();}
  catch{
   retryCheckout=true;render();
   status.textContent='اطلاعات پیگیری خرید در این برگه ذخیره نشد. درخواست رزرو ارسال نشد. تنظیمات ذخیره‌سازی مرورگر را بررسی کنید و دوباره تلاش کنید.';
   return;
  }
  const previous=state.pending;
  state.key??=crypto.randomUUID();state.pending=true;
  if(!persist()){
   state.pending=previous;retryCheckout=true;render();
   status.textContent='سبد خرید ذخیره نشد. درخواست رزرو ارسال نشد. فضای ذخیره‌سازی مرورگر را بررسی کنید و دوباره تلاش کنید.';
   return;
  }
  retryCheckout=false;busy=true;render();
  status.textContent='در حال بررسی موجودی کالاها…';
  try{
   const r=await fetch('/api/local-checkout/'+encodeURIComponent(shop)+'/cart',{method:'POST',
    headers:{'Content-Type':'application/json','Idempotency-Key':state.key,'X-Guest-Token':token},
    body:JSON.stringify({items:requestItems(),...(state.shipping?{shipping:state.shipping}:{})})});
   const result=await r.json();
   state.pending=false;
   if(!r.ok){
    persist();
    if(result.code==='checkout_price_changed')status.textContent='قیمت تغییر کرد و هیچ قلمی رزرو نشد. برای دیدن و پذیرش قیمت جدید به سبد خرید برگردید.';
    else if(result.code==='checkout_unavailable'||result.code==='missing')status.textContent='یکی از کالاها موجود یا قابل فروش نیست. هیچ قلمی از این درخواست رزرو نشد.';
    else status.textContent=result.message??'رزرو سبد انجام نشد.';
    retryCheckout=!['shipping_changed','shipping_required','shipping_weight_unavailable'].includes(result.code);
    showRecovery(result.recovery);
    return;
   }
   if(['expired','cancelled'].includes(result.status)){state.key=null;resetOrder();retryCheckout=true;persist();status.textContent=result.status==='cancelled'?'این رزرو لغو شده است.':expiredMessage;return;}
   if(receipt!==result.id)resetOrder();
   const remaining=Date.parse(result.expiresAt)-Date.parse(result.serverTime);
   if(!variantId.test(result.id??'')||!Number.isFinite(remaining)||remaining<=0){state.key=null;resetOrder();retryCheckout=true;persist();status.textContent=expiredMessage;return;}
   receipt=result.id;state.hold={id:receipt,until:Date.now()+Math.min(900000,remaining),shipping:validShipping(result.shipping)?result.shipping:null};
   const savedHold=persist();
   const end=new Intl.DateTimeFormat('fa-IR',{timeZone:'Asia/Tehran',hour:'2-digit',minute:'2-digit'}).format(new Date(result.expiresAt));
   status.textContent='کالاها تا ساعت '+end+' برای شما کنار گذاشته شدند. هیچ پرداختی انجام نشده است.'+
    (savedHold?'':' رسید در مرورگر ذخیره نشد. این برگه را نبندید.');
  }catch{retryCheckout=true;status.textContent='نتیجهٔ درخواست نرسید. دوباره تلاش کن.';}
  finally{busy=false;render();}
 }
 reserve.addEventListener('click',()=>{
  if(busy)return;
  clearRecovery();void reserveCart();
 });
 pay?.addEventListener('click',()=>{
  if(busy||reviewBlocking()||!state.items.length||(delivery&&!state.shipping&&!state.hold))return;
  state.key??=crypto.randomUUID();
  if(!persist())return;
  try{
   sessionStorage.setItem(intentKey,JSON.stringify({key:state.key,until:Date.now()+30000}));
  }catch{status.textContent='تسویه‌حساب در این تب در دسترس نیست.';return;}
  pay.disabled=true;
  location.assign('/shop/'+encodeURIComponent(shop)+'/checkout');
 });
 reserveAvailable.addEventListener('click',()=>{
  if(!inCheckout||busy||state.hold||!subset)return;
  state.items=subset;subset=null;state.key=null;resetOrder();
  reserveAvailable.hidden=true;
  recoveryNote.textContent='اقلام بالا از این رزرو کنار گذاشته شدند.';
  if(state.weightedDelivery){
   state.shipping=null;state.deliveryRule=null;state.pending=false;retryCheckout=false;persist();render();
   status.textContent='کالاهای سبد تغییر کردند. برای دیدن و تأیید هزینهٔ جدید به سبد خرید برگردید.';
   return;
  }
  if(state.shipping?.method==='seller_delivery'&&state.deliveryRule?.base!=='0'&&state.deliveryRule?.threshold&&
     state.shipping.cashIrr==='0'&&subtotal(state.items)<BigInt(state.deliveryRule.threshold)){
   state.shipping=null;state.deliveryRule=null;state.pending=false;retryCheckout=false;persist();render();
   status.textContent='با حذف کالاهای ناموجود، ارسال دیگر رایگان نیست. برای دیدن و تأیید هزینه به سبد خرید برگردید.';
   return;
  }
  void reserveCart();
 });
 place.addEventListener('click',async()=>{
  if(!inCheckout||!receipt||busy)return;
  busy=true;render();orderResult.textContent='در حال ثبت سفارش آزمایشی…';
  try{
   const r=await fetch('/api/local-checkout/'+encodeURIComponent(shop)+'/orders',{method:'POST',
    headers:{'Content-Type':'application/json','X-Guest-Token':buyer()},body:JSON.stringify({cartId:receipt})});
   const result=await r.json();
   if(!r.ok){
    if(result.code==='checkout_expired'){state.key=null;resetOrder();retryCheckout=true;persist();}
    orderResult.textContent=result.message??'سفارش آزمایشی ثبت نشد.';return;
   }
   if(result.reservationStatus!=='held'){state.key=null;resetOrder();retryCheckout=true;persist();}
   else if(state.hold){orderId=result.id;state.hold.orderId=orderId;persist();place.textContent='نمایش سفارش';}
   orderResult.textContent='شمارهٔ سفارش: '+result.id+' • جمع کالاها: '+price(result.goodsSubtotalIrr)+
    (result.reservationStatus==='cancelled'?' • لغو شده است.':result.reservationStatus==='expired'?' • مهلت نگه‌داری گذشته است.':'')+' • پرداخت و ارسال غیرفعال است.';
   viewOrders.hidden=false;
  }catch{orderResult.textContent='نتیجهٔ ثبت نرسید. برای دریافت همان رسید دوباره بزن.';}
  finally{busy=false;render();}
 });
 cancel.addEventListener('click',async()=>{
  if(!inCheckout||!orderId||busy||!window.confirm('سفارش آزمایشی لغو و موجودی رزروشده آزاد شود؟'))return;
  busy=true;render();
  try{
   const r=await fetch('/api/local-checkout/'+encodeURIComponent(shop)+'/orders/'+encodeURIComponent(orderId)+'/cancel',{
    method:'POST',headers:{'X-Guest-Token':buyer()}});
   const result=await r.json();
   if(!r.ok){
    if(result.code==='checkout_expired'){state.key=null;resetOrder();retryCheckout=true;persist();status.textContent='مهلت رزرو پیش از لغو تمام شد.';}
    orderResult.textContent=result.message??'لغو انجام نشد.';return;
   }
   state.key=null;resetOrder();retryCheckout=true;persist();status.textContent='رزرو آزاد شد.';
   orderResult.textContent='سفارش آزمایشی لغو شد؛ وجهی پرداخت یا بازپرداخت نشده است.';
   if(stage==='orders')void loadHistory();
  }catch{orderResult.textContent='نتیجهٔ لغو نرسید. برای بررسی همان درخواست دوباره بزن.';}
  finally{busy=false;render();}
 });
 render();
 window.setInterval(updateTimer,1000);
 if(inCheckout){
  let intent;
  try{intent=JSON.parse(sessionStorage.getItem(intentKey)??'null');sessionStorage.removeItem(intentKey);}catch{}
  if(intent&&state.key&&intent.key===state.key&&intent.until>Date.now()){
   document.querySelector('#cart-heading')?.focus();void reserveCart();
  }
 }
}
