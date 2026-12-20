const port=process.env.COMMERCE_PREVIEW_PORT??'8778';
if(!/^\d{4,5}$/.test(port)||Number(port)<1024||Number(port)>65535){
 console.error('Invalid loopback port');process.exit(2);
}
const origin='http://127.0.0.1:'+port,shop='/shop/demo-sarv';
const probes=[
 ['آمادگی سرویس','/health/ready',200,'"status":"ready"'],
 ['ورود فروشنده','/seller',200,'ورود به حساب فروشنده'],
 ['ویترین',shop,200,'جست‌وجوی کالا'],
 ['صفحهٔ کالای نمونه',shop+'/products/preview-two-colors',200,'افزودن به سبد خرید'],
 ['سبد خرید',shop+'/cart',200,'پرداخت'],
 ['صفحهٔ تسویه‌حساب',shop+'/checkout',200,'checkout-timer'],
 ['سابقهٔ سفارش',shop+'/orders',200,'guest-history-list'],
 ['کالای ناموجود',shop+'/products/preview-unknown-item',404,'کالا پیدا نشد'],
 ['فیلتر اشتباه',shop+'?min=300&max=200',422,'کمترین قیمت نباید بیشتر'],
 ['حساب فروشنده بدون ورود','/api/me/stores',401,'"code":"required"']
];
let passed=0;
for(const [label,path,status,marker] of probes){
 try{
  const r=await fetch(origin+path,{redirect:'error',signal:AbortSignal.timeout(2500)});
  const body=await r.text();
  const ok=r.status===status&&body.includes(marker);
  if(ok)passed++;
  console.log(`${ok?'PASS':'FAIL'} ${label}: ${r.status}`);
 }catch{
  console.log(`FAIL ${label}: دسترسی محلی برقرار نشد`);
 }
}
console.log(`${passed}/${probes.length} کنترل محلی مطابق انتظار بود. این نتیجه مجوز عرضه یا ثبت پرداخت نیست.`);
if(passed!==probes.length)process.exitCode=1;
