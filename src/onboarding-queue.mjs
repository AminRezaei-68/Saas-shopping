import { OnboardingError, requireOnboardingOperator } from './onboarding.mjs';
import { transaction } from './db.mjs';

export const reviewStates=['submitted','needs_changes','approved','rejected'];
const labels={submitted:'در صف بررسی',needs_changes:'نیاز به اصلاح',approved:'تأییدشده',rejected:'ردشده'};
const escape=(s)=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const fmt=new Intl.NumberFormat('fa-IR');
const date=new Intl.DateTimeFormat('fa-IR',{calendar:'persian',timeZone:'Asia/Tehran',dateStyle:'medium',timeStyle:'short'});

const reviewRow='SELECT a.id,a.store_slug,a.business_name,a.state,a.submitted_at,a.reviewed_at,a.review_note,'+
 'k.agreement_version,COALESCE(v.active,false) AS current_agreement FROM commerce.seller_applications a '+
 'LEFT JOIN commerce.seller_agreement_acceptances k ON k.application_id=a.id AND k.actor_id=a.actor_id '+
 'LEFT JOIN commerce.agreement_versions v ON v.version=k.agreement_version';

export async function operatorApplication(pool,id,session){
 return transaction(pool,null,async(c)=>{
  await requireOnboardingOperator(c,session);
  return (await c.query(reviewRow+' WHERE a.id=$1',[id])).rows[0]??null;
 });
}

export function operatorQueue(pool,state='submitted',page=1,session){
 if(!reviewStates.includes(state)||!Number.isInteger(page)||page<1||page>100)throw new OnboardingError(422,'invalid');
 return transaction(pool,null,async(c)=>{
  await requireOnboardingOperator(c,session);
  const result=await c.query(reviewRow+' WHERE a.state=$1 ORDER BY a.submitted_at ASC,a.id ASC LIMIT 26 OFFSET $2',[state,(page-1)*25]);
  return {state,page,more:result.rowCount>25,items:result.rows.slice(0,25)};
 });
}

export function queueHtml(queue,{includeNotes=true}={}){
 const cards=queue.items.map(row=>
  '<article><h2>'+escape(row.business_name)+'</h2><dl>'+
  '<dt>نشانی پیشنهادی</dt><dd><bdi>'+escape(row.store_slug)+'</bdi></dd>'+
  '<dt>شناسهٔ درخواست</dt><dd><code dir="ltr">'+escape(row.id)+'</code></dd>'+
  '<dt>ارسال</dt><dd>'+escape(date.format(new Date(row.submitted_at)))+'</dd>'+
  '<dt>نسخهٔ توافق</dt><dd>'+(row.agreement_version?'<bdi>'+escape(row.agreement_version)+'</bdi> • '+(row.current_agreement?'نسخهٔ فعال':'نسخهٔ قدیمی؛ برای تأیید کافی نیست'):'پذیرش ثبت نشده است')+'</dd>'+
  (row.reviewed_at?'<dt>بررسی</dt><dd>'+escape(date.format(new Date(row.reviewed_at)))+'</dd>':'')+
  (includeNotes&&row.review_note?'<dt>توضیح بررسی</dt><dd>'+escape(row.review_note)+'</dd>':'')+
  '</dl></article>'
 ).join('');
 return '<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'+
  '<meta name="robots" content="noindex,nofollow,noarchive">'+
  '<title>کارتابل بررسی فروشنده</title><style>*{box-sizing:border-box}body{font:16px/1.8 Tahoma,sans-serif;margin:0;background:#f7f3eb;color:#222c27}header{padding:1.1rem 6%;background:#284437;color:#fff}main{max-width:54rem;margin:auto;padding:1rem}article{border:1px solid #ccc6b9;background:#fffefb;border-radius:.65rem;padding:1rem;margin:1rem 0;break-inside:avoid}h1,h2{margin:.2em 0}dt{font-weight:bold}dd{margin:0 0 .6rem;overflow-wrap:anywhere}code{white-space:normal} @media print{body,header{background:white;color:black}}</style>'+
  '<header><h1>کارتابل بررسی فروشنده</h1><p>'+escape(labels[queue.state])+' • صفحهٔ '+fmt.format(queue.page)+'</p></header><main>'+
  '<p>این گزارش فقط‌خواندنی و محلی است. تأیید درخواست فقط پیش‌نویس فروشگاه می‌سازد؛ احراز هویت و انتشار عمومی انجام نمی‌شود.</p>'+
  (includeNotes?'':'<p>برای حفظ حریم خصوصی، متن نظر بازبین در این خروجی نمایش داده نمی‌شود.</p>')+
  (cards||'<p>در این صفحه درخواستی نیست.</p>')+
  (queue.more?'<p>درخواست‌های بیشتری در صفحهٔ بعد وجود دارد.</p>':'')+'</main></html>';
}
