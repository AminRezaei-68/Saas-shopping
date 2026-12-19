'use strict';
const form=document.querySelector('[data-local-checkout]'), msg=document.querySelector('#local-result');
let key=null, lastQuantity=null, guest=null;
function buyer(){
 if(guest)return guest;
 const storage='commerce-local-guest';
 try{guest=sessionStorage.getItem(storage);}catch{}
 if(!/^[A-Za-z0-9_-]{43}$/.test(guest??'')){
  const bytes=crypto.getRandomValues(new Uint8Array(32));
  guest=btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
  try{sessionStorage.setItem(storage,guest);}catch{}
 }
 return guest;
}
const fmt=new Intl.NumberFormat('fa-IR');
function price(irr){const v=BigInt(irr),rem=v%10n;return fmt.format(v/10n)+(rem?'٫'+fmt.format(rem):'')+' تومان';}
form?.addEventListener('submit',async e=>{
 e.preventDefault();
 const qty=Number(new FormData(form).get('qty')), button=form.querySelector('button');
 if(!Number.isInteger(qty)||qty<1||qty>10)return;
 if(qty!==lastQuantity){key=null;lastQuantity=qty;}
 key??=crypto.randomUUID();button.disabled=true;msg.textContent='در حال بررسی موجودی…';
 try{
  const path='/api/local-checkout/'+encodeURIComponent(form.dataset.shop)+'/products/'+encodeURIComponent(form.dataset.product);
  const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key,'X-Guest-Token':buyer()},
   body:JSON.stringify({quantity:qty,expectedCashIrr:form.dataset.cash})});
  const result=await r.json();
  if(!r.ok){msg.textContent=result.message??'رزرو انجام نشد.';return;}
  if(result.status==='expired'){msg.textContent='مهلت این رزرو آزمایشی به پایان رسیده است.';key=null;return;}
  const time=new Intl.DateTimeFormat('fa-IR',{timeZone:'Asia/Tehran',hour:'2-digit',minute:'2-digit'}).format(new Date(result.expiresAt));
  msg.textContent='رزرو آزمایشی ثبت شد. مبلغ: '+price(result.totalIrr)+' • تا '+time+' به وقت تهران. هیچ مبلغی پرداخت نشده است.';
 }catch{msg.textContent='ارتباط برقرار نشد. برای دیدن نتیجهٔ همان درخواست، دوباره بزن.';}
 finally{button.disabled=false;}
});
