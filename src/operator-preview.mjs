import { fontFaceCss,fontFamily,serveUiFont } from './ui-assets.mjs';
import {pendingRecoveries,approveRecovery} from './operator-recovery.mjs';
import {createServer} from 'node:http';
import {digest,email,LoginBudget,token,tokenFormat,uuid,verifyPassword} from './security.mjs';
import {OnboardingError,review,requireOnboardingOperator} from './onboarding.mjs';
import {operatorApplication,operatorQueue,reviewStates} from './onboarding-queue.mjs';

const root='/admin',cookie='commerce_preview_operator',ttl=30*60;
const labels={submitted:'در انتظار بررسی',needs_changes:'نیاز به اصلاح',approved:'تأییدشده',rejected:'ردشده'};
const actions={approved:'تأیید درخواست',needs_changes:'درخواست اصلاح',rejected:'رد درخواست'};
const fmt=new Intl.NumberFormat('fa-IR');
const date=new Intl.DateTimeFormat('fa-IR',{calendar:'persian',timeZone:'Asia/Tehran',dateStyle:'medium',timeStyle:'short'});
const h=x=>String(x??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[x]);
const path=(state='submitted',page=1)=>root+'/reviews?state='+state+'&page='+page;
const pagePattern=/^([1-9][0-9]?|100)$/;
function queueSource(params){
 const state=params.get('fromState'),page=params.get('fromPage');
 return params.getAll('fromState').length===1&&params.getAll('fromPage').length===1&&
  reviewStates.includes(state)&&pagePattern.test(page)?{state,page:Number(page)}:null;
}
const sourceQuery=source=>source?'?fromState='+source.state+'&fromPage='+source.page:'';

const style=fontFaceCss('/admin/assets/')+`*{box-sizing:border-box}body{margin:0;font:16px/1.75 ${fontFamily};background:#f7f3eb;color:#21312a}header{background:#213b32;color:white;padding:.9rem max(1rem,calc((100vw - 56rem)/2));display:flex;justify-content:space-between;align-items:center;gap:.8rem}header a{color:white;font-weight:700;text-decoration:none}header form{margin:0}main{max-width:56rem;margin:auto;padding:1.2rem 1rem 2rem}h1{line-height:1.25;margin:.6rem 0}article,.card{background:#fffdf9;border:1px solid #d5ccbf;border-radius:.9rem;padding:1.05rem;margin:.9rem 0}article h2{margin:.25rem 0;font-size:1.2rem}nav{display:flex;flex-wrap:wrap;gap:.45rem;margin:1rem 0}nav a,.button,button{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:.32rem .8rem;border:1px solid #756b5e;border-radius:.55rem;text-decoration:none;background:white;color:#23372e;font:inherit;cursor:pointer}nav a[aria-current],.primary{background:#843c25;color:#fff;border-color:#843c25}a{color:#78351f}small,dt{color:#42554a}dd{margin:0 0 .45rem;overflow-wrap:anywhere}label{display:block;font-weight:650;margin-top:.85rem}input:not([type=checkbox]),select,textarea{width:100%;min-height:44px;border:1px solid #74695e;border-radius:.5rem;font:inherit;padding:.45rem;background:white}textarea{min-height:6rem}fieldset{margin:1rem 0;border:1px solid #ccbeaf;border-radius:.5rem}fieldset label{margin:.45rem 0}button.primary{margin-top:1rem}.login{max-width:29rem;margin:1rem auto}.notice{padding:.75rem;border-radius:.55rem;background:#e4eee6}.error{background:#fae3db;color:#682712}.skip{position:absolute;inset-block-start:.5rem;inset-inline-start:1rem;z-index:2;background:white;padding:.35rem .7rem;border-radius:.4rem}.skip:not(:focus){clip-path:inset(50%);width:1px;height:1px;overflow:hidden;padding:0}a:focus-visible,button:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible{outline:3px solid #224e75;outline-offset:3px}@media (max-width:425px){header small{display:none}}
.identity{overflow-wrap:anywhere;color:#374e43}body{background:#f4f6f5;color:#1f3028}header{background:#1e4035}article,.card{background:#fff;border-color:#c6d3cb;box-shadow:0 2px 8px #18342a0b}nav a[aria-current],.primary{background:#1e4035;color:white;border-color:#1e4035}button{font-weight:700;white-space:normal}a{color:#1e4035;text-underline-offset:.2em}input[type=checkbox]{accent-color:#1e4035;inline-size:1.2rem;block-size:1.2rem;vertical-align:middle}fieldset label{display:flex;gap:.6rem;align-items:center;min-height:44px}fieldset{min-width:0}textarea{resize:vertical}[aria-invalid=true]{border:2px solid #b42318!important}dl{display:grid;grid-template-columns:minmax(0,10rem) minmax(0,1fr);gap:.5rem}dd{margin:0}h1{overflow-wrap:anywhere}@media(max-width:500px){dl{grid-template-columns:1fr;gap:.25rem}dd{margin-bottom:.55rem}.primary{width:100%}}
`;
function layout(title,content,signed=false){
 return '<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+h(title)+' | مدیریت فروشگاه‌ساز</title><link rel="stylesheet" href="/admin/assets/operator.css"><a class="skip" href="#operator-main">رفتن به محتوای اصلی</a><header><a href="/admin">پنل مدیریت</a><small>پیش‌نمایش خصوصی</small>'+
  (signed?'<form action="/admin/logout" method="post"><button>خروج</button></form>':'')+'</header><main id="operator-main" tabindex="-1">'+content+'</main></html>';
}
function note(message,error=false){
 return message?'<p role="'+(error?'alert':'status')+'" class="notice'+(error?' error':'')+'"'+(error?' id="review-error"':'')+'>'+h(message)+'</p>':'';
}
function recoveryPage(items,username,message='',error=false){
 const cards=items.map(({ticket,login,expires_at})=>
  '<article><h2 class="identity"><bdi dir="ltr">'+h(login.slice('commerce_reviewer_'.length))+'@preview.test</bdi></h2>'+
  '<p>مهلت تأیید به وقت تهران: '+h(date.format(expires_at))+'</p><p class="identity">شناسه: <bdi dir="ltr">'+h(ticket)+'</bdi></p>'+
  '<form method="post" action="/admin/recovery/'+h(ticket)+'"><label for="code-'+h(ticket)+'">کد تازهٔ رمزساز خودتان</label>'+
  '<input id="code-'+h(ticket)+'" dir="ltr" name="otp" autocomplete="one-time-code" inputmode="numeric" type="text" pattern="[0-9۰-۹٠-٩]{6}" maxlength="6" required>'+
  '<label><input type="checkbox" name="confirm" value="yes" required> هویت این فرد و شناسهٔ درخواست را از مسیر دیگری بررسی کردم.</label>'+
  '<button class="primary">تأیید بازیابی رمزساز</button></form></article>').join('');
 return layout('بازیابی رمزساز','<a href="/admin/reviews">بازگشت به درخواست‌های فروشندگان</a><h1>تأیید بازیابی رمزساز</h1>'+
  '<p class="identity">شاهد: <bdi dir="ltr">'+h(username)+'</bdi></p>'+note(message,error)+'<p>فقط درخواست‌های ارجاع‌شده به شما نمایش داده می‌شوند. قبل از تأیید، با خود فرد از راهی که قبلاً می‌شناختید تماس بگیرید. هرگز کلید او را نخواهید. کدی متفاوت از کد ورودتان لازم است.</p>'+
  (cards||'<p class="notice">درخواست فعالی برای تأیید شما وجود ندارد.</p>'),true);
}
function signin(message=''){
 return layout('ورود ادمین','<section class="card login"><h1>ورود ادمین</h1><p>این حساب با حساب فروشنده فرق دارد. فقط برای آزمون محلی است.</p>'+note(message,true)+
  '<form action="/admin/login" method="post"><label for="username">ایمیل ادمین</label><input id="username" name="username" type="email" autocomplete="username" maxlength="254" required dir="ltr"><label for="password">رمز عبور</label><input id="password" name="password" type="password" autocomplete="current-password" maxlength="256" required dir="ltr">'+
  '<label for="otp">کد یک‌بارمصرف</label><input id="otp" name="otp" type="text" dir="ltr" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9۰-۹٠-٩]{6}" aria-describedby="otp-hint" required>'+
  '<p id="otp-hint">کد ۶ رقمی برنامهٔ رمزساز را وارد کنید. برای ورود دوباره منتظر کد تازه بمانید.</p><button class="primary">ورود</button></form></section>');
}
function linkDetail(row,source){
 return '<article><h2>'+h(row.business_name)+'</h2><p>نشانی پیشنهادی: <bdi>'+h(row.store_slug)+'</bdi> · '+h(date.format(row.submitted_at))+'</p>'+
 '<a class="button" href="/admin/reviews/'+h(row.id)+h(sourceQuery(source))+'" aria-label="بررسی درخواست '+h(row.business_name)+'">مشاهدهٔ درخواست</a></article>';
}
function queue(data,username,canWitness){
 const tabs=reviewStates.map(state=>'<a '+(data.state===state?'aria-current="page" ':'')+'href="'+path(state)+'">'+labels[state]+'</a>').join('');
 const pages=[data.page>1?'<a rel="prev" href="'+path(data.state,data.page-1)+'">صفحهٔ قبل</a>':'',
  data.more&&data.page<100?'<a rel="next" href="'+path(data.state,data.page+1)+'">صفحهٔ بعد</a>':''].join('');
 return layout('درخواست فروشندگان','<h1>درخواست فروشندگان</h1><p class="identity">بررسی‌کننده: <bdi dir="ltr">'+h(username)+'</bdi></p><p>صف درخواست‌ها را بررسی کنید. تأیید فقط یک فروشگاه پیش‌نویس می‌سازد.</p>'+
  (canWitness?'<a href="/admin/recovery">تأیید بازیابی رمزساز</a>':'')+'<nav aria-label="وضعیت درخواست">'+tabs+'</nav><h2>'+labels[data.state]+'</h2><p>صفحهٔ '+fmt.format(data.page)+'</p>'+
  (data.items.map(row=>linkDetail(row,data)).join('')||'<p class="notice">در این صفحه درخواستی نیست.</p>')+
  (pages?'<nav aria-label="صفحه‌بندی">'+pages+'</nav>':''),true);
}
function details(row,{username,message='',error=false,source=null,draft=null,errorField=null}={}){
 const matchingSource=source?.state===row.state?source:null;
 const back=path(row.state,matchingSource?.page??1);
 const invalid=field=>error&&errorField===field?' aria-invalid="true" aria-describedby="review-error"':'';
 const reviewForm=row.state==='submitted'?'<form method="post" action="/admin/reviews/'+h(row.id)+h(sourceQuery(matchingSource))+'">'+
  '<label for="decision">تصمیم</label><select id="decision" name="decision" required'+invalid('decision')+'><option value="">انتخاب تصمیم</option>'+
  Object.entries(actions).map(([v,label])=>{
   const disabled=v==='approved'&&!row.current_agreement;
   return '<option value="'+v+'"'+(disabled?' disabled':draft?.decision===v?' selected':'')+'>'+label+'</option>';
  }).join('')+
  '</select><label for="reason">دلیل تصمیم</label><textarea id="reason" name="reason" maxlength="500" required'+invalid('reason')+'>'+h(draft?.reason)+'</textarea>'+
  '<fieldset><legend>تأیید نهایی</legend><p>تصمیم ثبت‌شده از این صفحه قابل تغییر نیست. تأیید، انتشار یا اتصال درگاه انجام نمی‌دهد.</p><label><input type="checkbox" name="confirm" value="yes" required'+invalid('confirm')+'> تصمیم و دلیل را بررسی کردم.</label></fieldset>'+
  '<button class="primary">ثبت تصمیم</button></form>':'';
 return layout('جزئیات درخواست','<p><a href="'+h(back)+'">بازگشت به فهرست '+labels[row.state]+'</a></p><article><h1>'+h(row.business_name)+'</h1>'+
  '<p class="identity">بررسی‌کننده: <bdi dir="ltr">'+h(username)+'</bdi></p>'+note(message,error)+'<dl><dt>وضعیت</dt><dd>'+labels[row.state]+'</dd><dt>نشانی پیشنهادی</dt><dd><bdi>'+h(row.store_slug)+'</bdi></dd>'+
  '<dt>زمان ارسال</dt><dd>'+h(date.format(row.submitted_at))+'</dd><dt>توافق‌نامه</dt><dd>'+h(row.agreement_version??'ثبت نشده')+' · '+(row.current_agreement?'نسخهٔ معتبر':'برای تأیید معتبر نیست')+'</dd>'+
  (row.review_note?'<dt>دلیل ثبت‌شده</dt><dd>'+h(row.review_note)+'</dd>':'')+'</dl>'+reviewForm+'</article>',true);
}
function fail(status,code){throw new OnboardingError(status,code);}
async function form(req,keys,optional=[]){
 if((req.headers['content-type']??'').split(';')[0]!=='application/x-www-form-urlencoded')fail(415,'invalid');
 const chunks=[];let total=0;
 for await(const chunk of req){total+=chunk.length;if(total>8192)fail(413,'invalid');chunks.push(chunk);}
 const data=new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
 if(keys.some(k=>data.getAll(k).length!==1)||optional.some(k=>data.getAll(k).length>1)||
    [...data.keys()].some(k=>!keys.includes(k)&&!optional.includes(k)))fail(422,'invalid');
 return Object.fromEntries(data);
}
function readCookie(req){
 const cookies=(req.headers.cookie??'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(cookie+'='));
 const raw=cookies.length===1?cookies[0].slice(cookie.length+1):null;
 return tokenFormat(raw)?digest(raw):null;
}
function setCookie(res,raw,max){
 res.setHeader('Set-Cookie',cookie+'='+raw+'; Path=/admin; HttpOnly; SameSite=Strict; Max-Age='+max);
}
export function localOperatorServer(accounts,{clock=Date.now,warn=()=>{},audit=()=>{}}={}){
 if(!Array.isArray(accounts)||!accounts.length||accounts.length>32)throw new Error('Expected named local reviewers');
 const directory=new Map();
 for(const {username,passwordHash,consumeCode,pool} of accounts){
  if(typeof consumeCode!=='function'||!email(username)||!/^([a-z][a-z0-9_]{2,29})@preview[.]test$/.test(username)||
     !/^[a-f0-9]{32}\.[a-f0-9]{128}$/.test(passwordHash??'')||!pool||directory.has(username))
   throw new Error('Invalid local operator fixture');
  directory.set(username,{username,passwordHash,consumeCode,pool,login:'commerce_reviewer_'+username.split('@')[0]});
 }
 const record=event=>audit({event,at:clock()});
 const sessions=new Map(),budget=new LoginBudget({limit:8,cap:directory.size+1});
 const globalBudget=new LoginBudget({limit:Math.min(32,8*directory.size),cap:1});
 return createServer({requestTimeout:12_000,headersTimeout:6_000},async(req,res)=>{
  res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','same-origin');res.setHeader('X-Frame-Options','DENY');
  const html=(status,value)=>{res.writeHead(status,{'Content-Type':'text/html; charset=utf-8'});res.end(value);};
  const move=(target)=>{res.writeHead(303,{Location:target});res.end();};
  let url,detailId,draft,problem,errorField,sid,session,pool,username,recovery=false,signed=false;
  try{
   const expected='127.0.0.1:'+req.socket.localPort;
   if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==expected||req.headers['sec-fetch-site']==='cross-site')fail(403,'origin');
   const origin='http://'+expected;
   if(req.method!=='GET'&&(req.method!=='POST'||req.headers.origin!==origin))fail(403,'origin');
   url=new URL(req.url,origin);
   if(url.origin!==origin||!url.pathname.startsWith(root))fail(404,'missing');
   if(req.method==='GET'&&serveUiFont(res,url.pathname,'/admin/assets/'))return;
   if(req.method==='GET'&&url.pathname==='/admin/assets/operator.css'){
    res.writeHead(200,{'Content-Type':'text/css; charset=utf-8'});return res.end(style);
   }
   const now=clock();sid=readCookie(req);
   for(const [key,entry] of sessions)if(entry.until<=now){sessions.delete(key);record('operator_session_expired');}
   session=sessions.get(sid);signed=Boolean(session);
   if(signed){
    ({pool,username}=session.account);
    if(req.method==='GET'&&(url.pathname===root||url.pathname===root+'/'))await requireOnboardingOperator(pool,session);
   }
   if(req.method==='GET'&&(url.pathname===root||url.pathname===root+'/')){
    return signed?move(path()):html(200,signin());
   }
   if(req.method==='POST'&&url.pathname===root+'/login'){
    if(!globalBudget.take('loopback',now)){
     record('operator_login_limited');
     return html(429,signin('تعداد تلاش‌ها زیاد است. ۱۵ دقیقه دیگر دوباره امتحان کنید.'));
    }
    const fields=await form(req,['username','password'],['otp']);
    const account=directory.get(fields.username.trim().toLowerCase());
    if(!budget.take(account?.username??'unknown',now)){
     record('operator_login_limited');
     return html(429,signin('تعداد تلاش‌ها زیاد است. ۱۵ دقیقه دیگر دوباره امتحان کنید.'));
    }
    const correct=await verifyPassword(fields.password,account?.passwordHash);
    const denied=()=>{
     record('operator_login_denied');
     return html(401,signin('ایمیل، رمز عبور یا کد یک‌بارمصرف درست نیست. اگر دوباره وارد می‌شوید، از کد تازه استفاده کنید.'));
    };
    if(!correct||!account)return denied();
    let actor;
    try{actor=await requireOnboardingOperator(account.pool);}
    catch(e){if(e instanceof OnboardingError)return denied();throw e;}
    if(actor.login!==account.login)return denied();
    const verifiedAt=clock();
    if(account.consumeCode(fields.otp,verifiedAt,actor)!==true)return denied();
    // Rotate only this person's session. Never accept an identity from a decision form.
    for(const [key,entry] of sessions)if(entry.id===actor.id||key===sid)sessions.delete(key);
    const raw=token(),key=digest(raw),until=verifiedAt+ttl*1000;
    const entry={...actor,account,until,live:()=>sessions.get(key)===entry&&clock()<until};
    sessions.set(key,entry);
    record('operator_login_accepted');
    setCookie(res,raw,ttl);return move(path());
   }
   if(!signed)return req.method==='GET'?move(root):html(401,signin('ابتدا وارد حساب ادمین شوید.'));
   if(req.method==='POST'&&url.pathname===root+'/logout'){
    await form(req,[]);sessions.delete(sid);record('operator_logout');setCookie(res,'',0);return move(root);
   }
   if(!session.canWitness&&url.pathname.startsWith(root+'/recovery'))fail(404,'missing');
   if(req.method==='GET'&&url.pathname===root+'/recovery'){
    recovery=true;
    const rows=await pendingRecoveries(pool,session);
    const success=session.approved;session.approved=false;
    return html(200,recoveryPage(rows,username,success?'تأیید شما ثبت شد. برای ثبت رمزساز تازه، مسئول راه‌اندازی باید مرحلهٔ آخر را انجام دهد.':''));
   }
   const recoveryPath=/^\/admin\/recovery\/([^/]+)$/.exec(url.pathname);
   if(req.method==='POST'&&recoveryPath&&uuid(recoveryPath[1])){
    recovery=true;
    const fields=await form(req,['otp'],['confirm']);
    if(!session.live())fail(401,'reviewer_inactive');
    if(fields.confirm!=='yes'){problem='ابتدا هویت فرد و شناسهٔ درخواست را بررسی و تأیید کنید.';fail(422,'invalid');}
    if(!globalBudget.take('loopback',now)||!budget.take(username,now)){
     problem='تعداد تلاش‌ها زیاد است. ۱۵ دقیقه دیگر دوباره امتحان کنید.';fail(429,'limited');
    }
    await approveRecovery(pool,session,recoveryPath[1],actor=>session.account.consumeCode(fields.otp,clock(),actor));
    session.approved=true;return move(root+'/recovery');
   }
   if(req.method==='GET'&&url.pathname===root+'/reviews'){
    const state=url.searchParams.get('state')??'submitted',page=url.searchParams.get('page')??'1';
    if([...url.searchParams].some(([k])=>!['state','page'].includes(k))||
       ['state','page'].some(k=>url.searchParams.getAll(k).length>1)||!reviewStates.includes(state)||!pagePattern.test(page))fail(422,'invalid');
    return html(200,queue(await operatorQueue(pool,state,Number(page),session),username,session.canWitness));
   }
   const match=/^\/admin\/reviews\/([^/]+)$/.exec(url.pathname);
   if(!match||!uuid(match[1]))fail(404,'missing');
   detailId=match[1];
   if(req.method==='POST'){
    const {decision,reason,confirm}=await form(req,['decision','reason'],['confirm']);
    // A slow form body must not extend a logged-out or expired session.
    if(!session.live())fail(401,'reviewer_inactive');
    const validDecision=Object.hasOwn(actions,decision);
    draft={decision:validDecision?decision:'',reason:reason.length<=500?reason:''};
    if(!validDecision){errorField='decision';problem='یک تصمیم انتخاب کنید.';}
    else if(!reason.trim()||[...reason.trim()].length>500){errorField='reason';problem='دلیل تصمیم را در حداکثر ۵۰۰ نویسه بنویسید.';}
    else if(confirm!=='yes'){errorField='confirm';problem='برای ثبت، تأیید نهایی را علامت بزنید.';}
    if(problem)fail(422,'invalid');
    await review(pool,detailId,decision,reason,session);
    return move(root+'/reviews/'+detailId+'?saved=1');
   }
   const row=await operatorApplication(pool,detailId,session);
   if(!row)fail(404,'missing');
   return html(200,details(row,{username,source:queueSource(url.searchParams),message:url.searchParams.get('saved')==='1'&&row.state!=='submitted'?'تصمیم ثبت شد.':''}));
  }catch(e){
   if(e instanceof OnboardingError&&e.code==='reviewer_inactive'){
    sessions.delete(sid);setCookie(res,'',0);record('operator_session_revoked');
    return html(401,signin('نشست یا دسترسی بررسی پایان یافته است. دوباره وارد شوید یا با مسئول پنل تماس بگیرید.'));
   }
   if(!(e instanceof OnboardingError)){warn('operator_preview_unavailable');return html(503,layout('دسترسی موقتاً قطع است',note('کارتابل موقتاً در دسترس نیست. دوباره تلاش کنید.',true),signed));}
   if(recovery&&signed&&[409,422,429].includes(e.status)){
    const hint=problem??(e.code==='recovery_code'?'کد پذیرفته نشد. کد تازهٔ برنامهٔ رمزساز خودتان را وارد کنید.':
     'درخواست معتبر نیست یا مهلتش تمام شده است. فهرست را دوباره بررسی کنید.');
    // Never echo a submitted code, or leave a confirmation ticked after an error.
    try{return html(e.status,recoveryPage(await pendingRecoveries(pool,session),username,hint,true));}
    catch{return html(401,signin('نشست معتبر نیست. دوباره وارد شوید.'));}
   }
   const message=e.status===409?'درخواست یا نسخهٔ توافق تغییر کرده است. وضعیت فعلی را دوباره بررسی کنید.':
    e.status===422?(problem??'فیلدهای فرم و تأیید نهایی را بررسی کنید.'):'این درخواست در دسترس نیست.';
   if(signed&&detailId&&[409,422].includes(e.status)){
    try{const row=await operatorApplication(pool,detailId,session);if(row)return html(e.status,details(row,{username,message,error:true,source:queueSource(url.searchParams),draft:e.status===422?draft:null,errorField}));}catch(err){
     if(err instanceof OnboardingError&&err.code==='reviewer_inactive'){
      sessions.delete(sid);setCookie(res,'',0);return html(401,signin('دسترسی بررسی پایان یافته است.'));
     }
     warn('operator_preview_unavailable');
    }
   }
   return html(e.status,layout('درخواست انجام نشد',note(message,true)+(signed?'<p><a href="/admin/reviews">بازگشت به کارتابل</a></p>':''),signed));
  }
 });
}
