import { fontFaceCss,serveUiFont } from './ui-assets.mjs';
import { sellerProof } from './seller-factor.mjs';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { poolFromEnv, transaction } from './db.mjs';
import { digest, email, LoginBudget, passwordInput, token, tokenFormat, uuid, verifyPassword } from './security.mjs';

import { activeAgreement, applications, apply, OnboardingError } from './onboarding.mjs';

import { exportCatalog } from './catalog-export.mjs';
import { catalogAdmission } from './catalog-admission.mjs';
import { catalogReadWork } from './catalog-read-work.mjs';
import { css,themeCss,catalogCss,receiptCss,shoppingCss,catalogFilters,invalidCatalogFilters,catalogCategories,createOffer,editDraft,listOffers,listVariants,listSkuPriceHistory,saveSkuPrice,updateDraftBarcode,addDraftVariant,activateDraftVariant,slugOk,storefront,CatalogError } from './catalog.mjs';

import { adjust, stockHistory, InventoryError } from './inventory.mjs';

import { makeDraft, makeCart, previewCart, expirationWorker, CheckoutError } from './checkout.mjs';

import { overview,operationsHtml,operationsCsv,ReportError,stockAlerts,orderActivity } from './reporting.mjs';
import { subscriptionOverview } from './subscription.mjs';
import { paymentReadiness } from './payment-readiness.mjs';
import { sellerInstallmentPreview } from './installment-preview.mjs';
import { sellerInstallmentDrafts,saveInstallmentDraft,submitInstallmentReview,decideInstallmentReview,exerciseInstallmentApplication,previewInstallmentBalance } from './installment-drafts.mjs';
import { PaymentExerciseError } from './payment-exercise.mjs';
import { storedPaymentExercise } from './stored-payment-exercise.mjs';
import { merchantForPanelExercise,verifyPanelExerciseFixture } from './panel-payment-scenarios.mjs';
import { guestSupport,localSupportQueue } from './local-support.mjs';
import { saveLocalPackageWeight } from './local-package-weight.mjs';
import { localShippingSettings,saveLocalShipping } from './local-shipping.mjs';
import { localShippingProvider } from './shipping-provider.mjs';
import { guestLocalReturn,localReturns,receiveLocalReturn } from './local-returns.mjs';
import { registerLocalOrder,listLocalOrders,cancelLocalOrder,guestLocalOrders } from './local-orders.mjs';
import { applyTheme,readTheme,ThemeError } from './themes.mjs';

import { attachImage,listImages,removeImage,publicImage,binaryImageBody,MediaError } from './media.mjs';

import { applyBatch,stage,sample,ImportError,xlsxType,xlsxMax } from './catalog-import.mjs';

const publicHome='<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>فروشگاه‌ساز ایران</title><body><main><h1>فروشگاه‌ساز ایران</h1><p>محیط توسعهٔ محلی</p><p>در این نسخه هنوز فروشگاه عمومی یا پرداخت فعال نیست.</p></main></body></html>';
const publicUnavailable='<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8">'+
 '<meta name="viewport" content="width=device-width,initial-scale=1"><title>فروشگاه موقتاً در دسترس نیست</title>'+
 '<link rel="stylesheet" href="/assets/store.css"><main><h1>فروشگاه موقتاً در دسترس نیست</h1>'+
 '<p>چند لحظه دیگر دوباره تلاش کنید.</p><p><a href="">تلاش دوباره</a></p></main></html>';
function publicNotFound(res,shop,child,product){
 const heading=product?'کالا پیدا نشد':'این صفحه پیدا نشد';
 const href=child?'/shop/'+encodeURIComponent(shop):'/';
 const link=child?'بازگشت به فروشگاه':'بازگشت به صفحهٔ اصلی';
 res.writeHead(404,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
  'Content-Security-Policy':"default-src 'none'; style-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options':'nosniff'});
 return res.end('<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8">'+
  '<meta name="viewport" content="width=device-width,initial-scale=1"><title>'+heading+'</title>'+
  '<link rel="stylesheet" href="/assets/store.css"><main><h1>'+heading+'</h1>'+
  '<p>ممکن است نشانی تغییر کرده باشد یا صفحه دیگر در دسترس نباشد.</p>'+
  '<p><a href="'+href+'">'+link+'</a></p></main></html>');
}
const sellerAssets=new Map([
 ['/seller',['text/html','seller.html']],
 ['/assets/seller.css',['text/css','seller.css']],
 ['/assets/seller.js',['text/javascript','seller.js']],
 ['/assets/checkout.js',['text/javascript','checkout.js']]
].map(([path,[type,file]])=>[path,[type,readFileSync(new URL('./assets/'+file,import.meta.url))]]));
const cookieName='commerce_sid';
const templateWorkbook=new URL('./assets/catalog-template.xlsx',import.meta.url);
const messages={factor_needed:'ورود دومرحله‌ای فعال است. رمز عبور و کد شش‌رقمی برنامهٔ رمزساز را با هم وارد کنید.',factor:'کد رمزساز درست نیست یا قبلاً استفاده شده است. رمز عبور و کد تازه را وارد کنید.',factor_hold:'ورود به این حساب تا پایان بازیابی رمزساز متوقف است. با مسئول راه‌اندازی فروشگاه تماس بگیرید.',factor_setup:'برای این حساب مدیریتی ابتدا باید رمزساز فعال شود. با مسئول راه‌اندازی تماس بگیرید.',factor_unavailable:'بررسی رمزساز ممکن نیست. با مسئول راه‌اندازی تماس بگیرید.',barcode_changed:'بارکد در همین فاصله تغییر کرد. فهرست مدل‌ها را دوباره باز کنید.',barcode_invalid:'بارکد باید بین ۳ تا ۲۴ رقم باشد.',barcode_conflict:'این بارکد در همین فروشگاه برای مدل دیگری ثبت شده است.',application_fields:'این فرم فقط اطلاعات راه‌اندازی را می‌پذیرد و مدرک هویتی دریافت نمی‌کند.',price_revision_changed:'قیمت کالا در همین فاصله تغییر کرد. فهرست گونه‌ها را دوباره باز کنید.',installment_balance_amount:'مبلغ فرضی باید بیشتر از صفر و حداکثر برابر جمع قسط‌های نسخه باشد.',installment_exercise_unavailable:'تمرین فقط برای آخرین نسخه با قیمت فعلی، بازبینی انجام‌شده و شروط نمونهٔ کامل در دسترس است.',installment_conditions_invalid:'برای شروط نمونه فقط گزینه‌های مشخص‌شده را انتخاب کنید.',installment_review_reason_required:'برای ثبت نیاز به اصلاح، یکی از علت‌ها را انتخاب کنید.',installment_review_decided:'نتیجهٔ بازبینی این نسخه قبلاً ثبت شده و قابل تغییر نیست.',installment_review_stale:'فقط آخرین نسخه با قیمت فعلی کالا را می‌توان برای بازبینی فرستاد.',installment_draft_changed:'قیمت کالا یا نسخهٔ طرح عوض شده است. فهرست را دوباره بررسی کنید.',installment_preview_invalid:'مبلغ نقدی، مبلغ کل و پیش‌پرداخت را بررسی کنید. مبلغ کل نباید کمتر از مبلغ نقدی باشد؛ تعداد بین ۱ تا ۳۶ و مجموع مدت حداکثر ۷۲ ماه است.',return_receipt_ineligible:'دریافت آزمایشی فقط پس از تأیید درخواست مرجوعی ثبت می‌شود.',hold_invalid:'این سفارش مهلت رزرو فعال ندارد. سفارش آزمایشی تازه‌ای انتخاب کنید.',total_unknown:'جمع سفارش مشخص نیست و برای تمرین قابل استفاده نیست.',order_already_attempted:'برای این سفارش قبلاً تمرین ثبت شده است.',idempotency_conflict:'این تمرین از قبل با تنظیمات دیگری ثبت شده است.',shipping_weight_unavailable:'هزینهٔ ارسال این سبد مشخص نیست. در صورت امکان، تحویل حضوری را انتخاب کنید.',package_weight_changed:'وزن بسته‌بندی تغییر کرده است. فهرست را دوباره بارگیری و بررسی کنید.',shipping_settings_changed:'تنظیمات تحویل تغییر کرده است. قبل از ذخیره دوباره بارگیری کنید.',shipping_required:'یک روش تحویل انتخاب کنید.',shipping_changed:'روش یا هزینهٔ تحویل تغییر کرده است. به سبد خرید برگردید و دوباره بررسی کنید.',return_ineligible:'درخواست فقط پس از تحویل آزمایشی قابل ثبت است.',return_delivered:'سفارش تحویل‌شده را نمی‌توان لغو کرد. از سوابق سفارش درخواست مرجوعی ثبت کن.',return_decided:'برای این درخواست قبلاً تصمیم دیگری ثبت شده است.',xlsx_invalid:'فایل Excel خوانده نشد. از فایل XLSX معمولی، بدون پیوند بیرونی یا ماکرو استفاده کن.',variant_limit:'برای هر کالا حداکثر ۲۰ گونه می‌توان ثبت کرد.',offer_changed:'پیش‌نویس تغییر کرده یا دیگر قابل ویرایش نیست. نسخهٔ تازه را دوباره بررسی کن.',export_limit:'این فروشگاه بیش از ۲۰۰۰ گونه دارد؛ خروجی ناقص ساخته نشد.',category_invalid:"این دسته در دسترس نیست. از فهرست دسته‌ها انتخاب کن.",filters_invalid:"فیلتر معتبر نیست. قیمت را به تومان، بدون جداکننده و تا یک رقم اعشار وارد کن.",support_exists:'برای این سفارش قبلاً یک درخواست ثبت شده است.',simulation_conflict:'رزرو بسته شده یا مرحله تغییر کرده است. فهرست را دوباره بررسی کن.',checkout_expired:'مهلت رزرو تمام شده است. ابتدا سبد را دوباره رزرو کن.',theme_changed:'قالب را شخص دیگری تغییر داده است. نسخهٔ تازه را دوباره بررسی کن.',invalid:'ورودی معتبر نیست.',required:'ابتدا وارد حساب شوید.',auth:'ایمیل یا رمز درست نیست.',missing:'این مورد در دسترس نیست.',origin:'درخواست از مبدا مجاز نیست.',busy:'درخواست زیاد است. چند دقیقه دیگر دوباره تلاش کنید.',unavailable:'سرویس فعلاً در دسترس نیست.',size:'حجم درخواست مجاز نیست.',type:'نوع داده پشتیبانی نمی‌شود.',agreement_changed:'نسخهٔ توافق‌نامه تغییر کرده است. نسخهٔ جدید را بررسی کنید.',application_conflict:'درخواست فعال یا مسیر فروشگاه قبلاً وجود دارد.',catalog_conflict:'کد کالا یا نشانی تکراری است.',inventory_conflict:'این شناسه قبلاً برای تغییر دیگری استفاده شده است.',inventory_unavailable:'موجودی آزاد برای این تغییر کافی نیست.',checkout_unavailable:'موجودی قابل رزرو نیست.',checkout_conflict:'این شناسه برای درخواست متفاوتی ثبت شده است.',checkout_price_changed:'قیمت کالا تغییر کرده است. قیمت جدید را بررسی کنید.',image_invalid:'عکس سالمِ JPG، PNG یا WebP انتخاب کن.',image_limit:'سقف عکس برای این کالا پر شده است.',import_invalid:'ساختار CSV معتبر نیست.',import_header:'عنوان ستون‌ها را با فایل نمونه یکسان کن.',import_limit:'بیشتر از ۱۰۰ ردیف مجاز نیست.',import_expired:'مهلت پیش‌نمایش گذشته است. فایل را دوباره بررسی کن.'};
class HttpError extends Error{constructor(status,code){super(code);this.code=code;this.status=status;}}
const stop=(status,code)=>{throw new HttpError(status,code);};
function reply(res,status,data){
 res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"});
 res.end(JSON.stringify(data));
}
async function body(req,limit=8192){
 if(req.headers['content-type']?.split(';')[0]!=='application/json')stop(415,'type');
 let x;try{x=JSON.parse((await rawBody(req,limit)).toString('utf8'));}catch(e){if(e instanceof HttpError)throw e;stop(400,'invalid');}
 if(!x||typeof x!=='object'||Array.isArray(x))stop(400,'invalid');return x;
}
async function rawBody(req,limit){
 if(Number(req.headers['content-length'])>limit)stop(413,'size');
 const chunks=[];let n=0;
 for await(const b of req){n+=b.length;if(n>limit)stop(413,'size');chunks.push(b);}
 return Buffer.concat(chunks);
}
function sessionCookie(req){
 const parts=(req.headers.cookie??'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(cookieName+'='));
 if(parts.length!==1)return null;
 const value=parts[0].slice(cookieName.length+1);return tokenFormat(value)?digest(value):null;
}
function setSession(res,raw,max,secure){
 res.setHeader('Set-Cookie',cookieName+'='+raw+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+max+(secure?'; Secure':''));
}
function scopedPath(path){
 const m=/^\/api\/tenants\/([^/]+)(?:\/stores(?:\/([^/]+))?|\/audit)?$/.exec(path);
 if(!m)return null;if(!uuid(m[1])||(m[2]&&!uuid(m[2])))stop(404,'missing');
 return {tenant:m[1],store:m[2]??null};
}
function retryPublic(res){
 res.writeHead(503,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Retry-After':'15',
  'Content-Security-Policy':"default-src 'none'; style-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options':'nosniff'});
 return res.end(publicUnavailable);
}
export function application(pool,{origin,sellerFactorDir=null, warn=console.error,localCheckout=false,mediaRoot=null,paymentExerciseEnabled=false,installmentExerciseEnabled=false,listingAdmission=null,cancelListingQuery=null,reuseListingClient=false,broadPricePreview=false,narrowPricePreview=false,recentAnchorPreview=false}={}){
 const configured=origin?new URL(origin):null;
 const shippingProvider=localShippingProvider(pool,{enabled:localCheckout});
 const paymentExercises=localCheckout===true?storedPaymentExercise(pool):null;
 const paymentExerciseRunner=localCheckout===true&&paymentExerciseEnabled===true?storedPaymentExercise(pool,{
  verifyFixture:verifyPanelExerciseFixture
 }):null;
 const byEmail=new LoginBudget(), byAddress=new LoginBudget({limit:40});
 const quoteBudget=new LoginBudget({limit:90,window:10*60_000});
 const cartPreviewBudget=new LoginBudget({limit:120,window:10*60_000});
 const buyerBudget=new LoginBudget({limit:30,window:10*60_000});
 const supportBudget=new LoginBudget({limit:20,window:10*60_000});
 const historyBudget=new LoginBudget({limit:60,window:10*60_000});
 let loginSlots=0;
 return createServer(async(req,res)=>{
  const requestId=randomUUID();res.setHeader('X-Request-Id',requestId);
  let publicDocument=false;
  try{
   const expected=configured??new URL('http://127.0.0.1:'+req.socket.localPort);
   if(req.headers.host!==expected.host)stop(421,'origin');
   const url=new URL(req.url,expected); const path=url.pathname;
   if(!['GET','HEAD'].includes(req.method) && req.headers.origin!==expected.origin)stop(403,'origin');
   if(req.method==='GET' && path==='/'){
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'",'X-Content-Type-Options':'nosniff'});
    return res.end(publicHome);
   }
   if(req.method==='GET' && serveUiFont(res,path))return;
   if(req.method==='GET' && sellerAssets.has(path)){
    const [type,raw]=sellerAssets.get(path);
    res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",'X-Content-Type-Options':'nosniff'});
    return res.end(raw);
   }
   if(req.method==='GET' && path==='/assets/store.css'){
    res.writeHead(200,{'Content-Type':'text/css; charset=utf-8','Cache-Control':'public,max-age=300','X-Content-Type-Options':'nosniff'});return res.end(fontFaceCss()+css+themeCss+catalogCss+receiptCss+shoppingCss);
   }
   const picture=/^\/shop\/([^/]+)\/products\/([^/]+)\/media\/([^/]+)$/.exec(path);
   if(req.method==='GET' && picture && mediaRoot){
    if(!slugOk(picture[1])||!slugOk(picture[2])||!uuid(picture[3]))stop(404,'missing');
    const raw=await publicImage(pool,mediaRoot,picture[1],picture[2],picture[3]);
    res.writeHead(200,{'Content-Type':'image/webp','Content-Length':raw.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    return res.end(raw);
   }
   const shop=/^\/shop\/([^/]+)(?:\/products\/([^/]+)|\/(cart|checkout|orders))?$/.exec(path);
   if(req.method==='GET' && shop){
    if(!slugOk(shop[1])||(shop[2]&&!slugOk(shop[2])))stop(404,'missing');
    let filters;
    if(!shop[2]&&!shop[3]){
     try{filters=catalogFilters(url.searchParams);}
     catch(e){
      if(!(e instanceof CatalogError)||e.code!=='filters_invalid')throw e;
      filters=invalidCatalogFilters(url.searchParams);
     }
    }
    publicDocument=true;
    let release,page;
    if(listingAdmission&&!shop[2]&&!shop[3]){
     release=await listingAdmission(res);
     if(res.destroyed){release?.();return;}
     if(!release)return retryPublic(res);
    }
    const reads=cancelListingQuery&&!shop[2]&&!shop[3]?catalogReadWork(pool,res,cancelListingQuery,{reuseAfterCancel:reuseListingClient}):null;
    try{page=await storefront(reads?.pool??pool,shop[1],shop[2],filters,localCheckout,Boolean(mediaRoot),shop[3]??null,broadPricePreview,narrowPricePreview,recentAnchorPreview);}
    finally{
     if(reads)await reads.drain();
     release?.();
    }
    if(res.destroyed)return;
    if(!page)return publicNotFound(res,shop[1],Boolean(shop[2]||shop[3]),Boolean(shop[2]));
    res.writeHead(filters?.validationError?422:200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self'; style-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",'X-Content-Type-Options':'nosniff'});
    return res.end(page);
   }
   if(req.method==='GET' && path==='/health/live')return reply(res,200,{status:'ok'});
   if(req.method==='GET' && path==='/health/ready'){await pool.query('SELECT 1 FROM commerce.stores LIMIT 1');return reply(res,200,{status:'ready'});}
   if(req.method==='POST' && path==='/api/session'){
    const input=await body(req);
    if(!email(input.email)||!passwordInput(input.password))stop(401,'auth');
    const address=input.email.toLowerCase(), ip=req.socket.remoteAddress??'local';
    if(loginSlots>=2||!byAddress.take(ip)||!byEmail.take(digest(address)))stop(429,'busy');
    loginSlots++;
    try{
     const user=(await pool.query('SELECT * FROM commerce.lookup_login($1)',[address])).rows[0];
     // Commit before checking credentials, independently of session rollback.
     const permitted=user&&(await pool.query('SELECT commerce.claim_seller_login($1) AS ok',[user.id])).rows[0].ok;
     const matched=await verifyPassword(input.password,permitted?user.password_hash:undefined);
     if(!matched||!permitted)stop(401,'auth');
     const proof=await sellerProof(pool,sellerFactorDir,user.id,input.otp,stop);
     const previous=sessionCookie(req), raw=token(), key=digest(raw);
     await transaction(pool,null,async(c)=>{
      if(proof)await c.query('SELECT commerce.open_seller_session($1,$2,$3,$4)',[user.id,key,proof.version,proof.step]);
      else await c.query('SELECT commerce.open_session($1,$2)',[user.id,key]);
      const {rows:[created]}=await c.query('SELECT commerce.session_actor($1) AS actor',[key]);
      if(created.actor!==user.id)stop(401,proof?'factor':'auth');
      if(previous)await c.query('SELECT commerce.revoke_session($1)',[previous]);
     });
     setSession(res,raw,8*3600,expected.protocol==='https:');return reply(res,201,{status:'signed-in'});
    }finally{loginSlots--;}
   }
   const cancelOrder=/^\/api\/local-checkout\/([^/]+)\/orders\/([^/]+)\/cancel$/.exec(path);
   if(req.method==='POST' && cancelOrder && localCheckout){
    if(!slugOk(cancelOrder[1])||!uuid(cancelOrder[2]))stop(404,'missing');
    if(!buyerBudget.take(req.socket.remoteAddress??'local'))stop(429,'busy');
    return reply(res,200,await cancelLocalOrder(pool,cancelOrder[1],req.headers['x-guest-token'],cancelOrder[2]));
   }
   const guestTracking=/^\/api\/local-checkout\/([^/]+)\/orders\/([^/]+)\/tracking$/.exec(path);
   if(req.method==='GET' && guestTracking && shippingProvider){
    if(!slugOk(guestTracking[1])||!uuid(guestTracking[2]))stop(404,'missing');
    if(!historyBudget.take(req.socket.remoteAddress??'local'))stop(429,'busy');
    return reply(res,200,await shippingProvider.track({shop:guestTracking[1],guest:req.headers['x-guest-token'],orderId:guestTracking[2]}));
   }
   const guestReturn=/^\/api\/local-checkout\/([^/]+)\/orders\/([^/]+)\/return$/.exec(path);
   if(guestReturn && localCheckout && ['GET','POST'].includes(req.method)){
    if(!slugOk(guestReturn[1])||!uuid(guestReturn[2]))stop(404,'missing');
    const write=req.method==='POST';
    if(!(write?supportBudget:historyBudget).take(req.socket.remoteAddress??'local'))stop(429,'busy');
    const x=await guestLocalReturn(pool,guestReturn[1],req.headers['x-guest-token'],guestReturn[2],write);
    return reply(res,x.created?201:200,x.data);
   }
   const guestTicket=/^\/api\/local-checkout\/([^/]+)\/orders\/([^/]+)\/support$/.exec(path);
   if(guestTicket && localCheckout && ['GET','POST'].includes(req.method)){
    if(!slugOk(guestTicket[1])||!uuid(guestTicket[2]))stop(404,'missing');
    const budget=req.method==='GET'?historyBudget:supportBudget;
    if(!budget.take(req.socket.remoteAddress??'local'))stop(429,'busy');
    const reason=req.method==='GET'?null:(await body(req)).reason;
    if(req.method==='POST'&&typeof reason!=='string')stop(422,'invalid');
    const x=await guestSupport(pool,guestTicket[1],req.headers['x-guest-token'],guestTicket[2],reason);
    return reply(res,x.created?201:200,x.request);
   }
   const orderWrite=/^\/api\/local-checkout\/([^/]+)\/orders$/.exec(path);
   if(req.method==='GET' && orderWrite && localCheckout){
    if(!slugOk(orderWrite[1]))stop(404,'missing');
    if(!historyBudget.take(req.socket.remoteAddress??'local'))stop(429,'busy');
    return reply(res,200,await guestLocalOrders(pool,orderWrite[1],req.headers['x-guest-token']));
   }
   if(req.method==='POST' && orderWrite && localCheckout){
    if(!slugOk(orderWrite[1]))stop(404,'missing');
    if(!buyerBudget.take(req.socket.remoteAddress??'local'))stop(429,'busy');
    const order=await registerLocalOrder(pool,orderWrite[1],req.headers['x-guest-token'],(await body(req)).cartId);
    return reply(res,order.replayed?200:201,order);
   }
   const weightQuote=/^\/api\/local-checkout\/([^/]+)\/shipping-quote$/.exec(path);
   if(req.method==='POST' && weightQuote && shippingProvider){
    if(!slugOk(weightQuote[1]))stop(404,'missing');
    if(!quoteBudget.take(req.socket.remoteAddress??'local'))stop(429,'busy');
    const {items,city}=await body(req);
    return reply(res,200,await shippingProvider.quote({shop:weightQuote[1],items,city}));
   }
   const cartPreview=/^\/api\/local-checkout\/([^/]+)\/cart-preview$/.exec(path);
   if(req.method==='POST'&&cartPreview&&localCheckout){
    if(!slugOk(cartPreview[1]))stop(404,'missing');
    if(!cartPreviewBudget.take(req.socket.remoteAddress??'local'))stop(429,'busy');
    return reply(res,200,await previewCart(pool,cartPreview[1],await body(req)));
   }
   const cart=/^\/api\/local-checkout\/([^/]+)\/cart$/.exec(path);
   if(req.method==='POST' && cart && localCheckout){
    if(!slugOk(cart[1]))stop(404,'missing');
    if(!buyerBudget.take(req.socket.remoteAddress??'local'))stop(429,'busy');
    const result=await makeCart(pool,cart[1],req.headers['x-guest-token'],req.headers['idempotency-key'],await body(req));
    return reply(res,result.replayed?200:201,{...result,serverTime:new Date().toISOString()});
   }
   const draft=/^\/api\/local-checkout\/([^/]+)\/products\/([^/]+)$/.exec(path);
   if(req.method==='POST' && draft && localCheckout){
    if(!slugOk(draft[1])||!slugOk(draft[2]))stop(404,'missing');
    if(!buyerBudget.take(req.socket.remoteAddress??'local'))stop(429,'busy');
    const x=await makeDraft(pool,draft[1],draft[2],req.headers['x-guest-token'],req.headers['idempotency-key'],await body(req));
    return reply(res,x.replayed?200:201,x);
   }
   const session=sessionCookie(req);
   if(req.method==='DELETE' && path==='/api/session'){
    if(session)await pool.query('SELECT commerce.revoke_session($1)',[session]);
    setSession(res,'',0,expected.protocol==='https:');return reply(res,200,{status:'signed-out'});
   }
   if(req.method==='GET' && path==='/api/seller/agreement'){
    const a=await activeAgreement(pool);if(!a)stop(404,'missing');return reply(res,200,a);
   }
   if(path==='/api/seller/applications' && ['GET','POST'].includes(req.method)){
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    if(req.method==='GET')return reply(res,200,await applications(pool,actor));
    return reply(res,201,await apply(pool,actor,await body(req)));
   }
   if(req.method==='GET' && path==='/api/me/stores'){
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const scopes=await transaction(pool,{actor},async(c)=>(await c.query('SELECT DISTINCT tenant_id FROM commerce.memberships ORDER BY tenant_id LIMIT 50')).rows);
    const stores=[];
    for(const {tenant_id:tenant} of scopes){
     const rows=await transaction(pool,{actor,tenant},async(c)=>(await c.query(`
      SELECT id,slug,label,published,
       commerce.can_access(tenant_id,id,ARRAY['owner','manager','content']) AS can_manage_catalog,
       commerce.can_access(tenant_id,id,ARRAY['owner','manager']) AS can_view_payment_preview,
       commerce.can_access(tenant_id,id,ARRAY['owner','manager','sales','finance']) AS can_view_overview
      FROM commerce.stores WHERE tenant_id=$1 ORDER BY slug LIMIT 50`,[tenant])).rows);
     for(const row of rows)stores.push({...row,tenant});
     if(stores.length>=50)break;
    }
    return reply(res,200,stores.slice(0,50));
   }
   const media=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/offers\/([^/]+)\/media(?:\/([^/]+))?$/.exec(path);
   if(mediaRoot && media && ((['POST','GET'].includes(req.method)&&!media[4])||(req.method==='DELETE'&&media[4]))){
    if(!media.slice(1).filter(Boolean).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const s={actor,tenant:media[1],store:media[2],offer:media[3],id:media[4]};
    if(req.method==='GET')return reply(res,200,await listImages(pool,s));
    if(req.method==='POST'){
     const b=await binaryImageBody(req);
     return reply(res,201,await attachImage(pool,mediaRoot,s,b.bytes,b.kind,url.searchParams.get('caption')??''));
    }
    await removeImage(pool,s);return reply(res,200,{status:'removed'});
   }
   const billing=/^\/api\/tenants\/([^/]+)\/subscription$/.exec(path);
   if(req.method==='GET' && billing){
    if(!uuid(billing[1]))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const result=await subscriptionOverview(pool,{actor,tenant:billing[1]});
    if(!result)stop(404,'missing');
    return reply(res,200,result);
   }
   const theme=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/theme$/.exec(path);
   if(theme && ['GET','POST'].includes(req.method)){
    if(!theme.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const scope={actor,tenant:theme[1],store:theme[2]};
    if(req.method==='GET')return reply(res,200,await readTheme(pool,scope));
    return reply(res,201,await applyTheme(pool,scope,await body(req)));
   }
   const payments=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/payment-readiness$/.exec(path);
   if(req.method==='GET' && payments){
    if(!payments.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const status=await paymentReadiness(pool,{actor,tenant:payments[1],store:payments[2]},{localCheckout});
    if(!status)stop(404,'missing');
    return reply(res,200,status);
   }
   const installment=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/installment-preview$/.exec(path);
   if(req.method==='POST' && installment){
    if(!installment.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    if(!quoteBudget.take(req.socket.remoteAddress??'local'))stop(429,'busy');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    return reply(res,200,await sellerInstallmentPreview(pool,{actor,tenant:installment[1],store:installment[2]},await body(req)));
   }
   const installmentReview=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/installment-drafts\/([^/]+)\/review$/.exec(path);
   if(req.method==='POST'&&installmentReview){
    if(!installmentReview.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    if(!quoteBudget.take(req.socket.remoteAddress??'local'))stop(429,'busy');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const result=await submitInstallmentReview(pool,{actor,tenant:installmentReview[1],store:installmentReview[2]},installmentReview[3]);
    return reply(res,result.replayed?200:201,result);
   }
   const reviewDecision=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/installment-drafts\/([^/]+)\/review-decision$/.exec(path);
   if(req.method==='POST'&&reviewDecision){
    if(!reviewDecision.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    if(!quoteBudget.take(req.socket.remoteAddress??'local'))stop(429,'busy');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const answer=await decideInstallmentReview(pool,{actor,tenant:reviewDecision[1],store:reviewDecision[2]},reviewDecision[3],await body(req));
    return reply(res,answer.replayed?200:201,answer);
   }
   const applicationExercise=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/installment-drafts\/([^/]+)\/(application-exercise|balance-preview)$/.exec(path);
   if(req.method==='POST'&&applicationExercise){
    if(installmentExerciseEnabled!==true||!applicationExercise.slice(1,4).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    if(!quoteBudget.take(req.socket.remoteAddress??'local'))stop(429,'busy');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const [,tenant,store,version,kind]=applicationExercise;
    const run=kind==='application-exercise'?exerciseInstallmentApplication:previewInstallmentBalance;
    return reply(res,200,await run(pool,{actor,tenant,store},version,await body(req,512)));
   }
   const installmentDrafts=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/installment-drafts$/.exec(path);
   if(installmentDrafts&&['GET','POST'].includes(req.method)){
    if(!installmentDrafts.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    if(req.method==='POST'&&!quoteBudget.take(req.socket.remoteAddress??'local'))stop(429,'busy');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const scope={actor,tenant:installmentDrafts[1],store:installmentDrafts[2]};
    if(req.method==='GET'){
     const view=url.searchParams.get('view')??'all';
     if(!['all','waiting'].includes(view))stop(422,'invalid');
     return reply(res,200,await sellerInstallmentDrafts(pool,scope,view==='waiting',installmentExerciseEnabled===true));
    }
    const {item,replayed}=await saveInstallmentDraft(pool,scope,await body(req));
    return reply(res,replayed?200:201,item);
   }
   const exercises=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/payment-exercises$/.exec(path);
   if(req.method==='GET' && exercises && paymentExercises){
    if(!exercises.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    try{
     return reply(res,200,await paymentExercises.list({actor,tenant:exercises[1],store:exercises[2]}));
    }catch(error){
     if(error instanceof PaymentExerciseError&&error.code==='missing')stop(404,'missing');
     throw error;
    }
   }
   const runExercise=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/payment-exercise-runner$/.exec(path);
   if(runExercise&&paymentExerciseRunner&&['GET','POST'].includes(req.method)){
    if(!runExercise.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    if(req.method==='POST'&&!supportBudget.take(req.socket.remoteAddress??'local'))stop(429,'busy');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const scope={actor,tenant:runExercise[1],store:runExercise[2]};
    try{
     if(req.method==='GET')return reply(res,200,await paymentExerciseRunner.eligibleOrders(scope));
     const input=await body(req);
     if(!Object.keys(input).every(k=>k==='orderId'||k==='scenario')||!uuid(input.orderId))stop(422,'invalid');
     const fixtureMerchant=merchantForPanelExercise(Object.hasOwn(input,'scenario')?input.scenario:'approve');
     if(!fixtureMerchant)stop(422,'invalid');
     const attempt=await paymentExerciseRunner.start(scope,{
      orderId:input.orderId,requestId:input.orderId,unit:'IRR',fixtureMerchant
     });
     return reply(res,200,await paymentExerciseRunner.verify(scope,attempt.id));
    }catch(error){
     if(error instanceof PaymentExerciseError){
      if(error.code==='missing')stop(404,'missing');
      if(['hold_invalid','total_unknown','order_already_attempted','idempotency_conflict'].includes(error.code))stop(409,error.code);
      if(['invalid','invalid_amount','amount_not_exact'].includes(error.code))stop(422,'invalid');
     }
     throw error;
    }
   }
   const shippingSettings=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/local-shipping(?:\/(pickup|seller_delivery))?$/.exec(path);
   if(shippingSettings && localCheckout && ((req.method==='GET'&&!shippingSettings[3])||(req.method==='POST'&&shippingSettings[3]))){
    if(!shippingSettings.slice(1,3).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const scope={actor,tenant:shippingSettings[1],store:shippingSettings[2]};
    if(req.method==='GET')return reply(res,200,await localShippingSettings(pool,scope));
    return reply(res,200,await saveLocalShipping(pool,scope,shippingSettings[3],await body(req)));
   }
   const returns=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/local-returns(?:\/([^/]+)\/(decide|received))?$/.exec(path);
   if(returns && localCheckout && ((req.method==='GET'&&!returns[3])||(req.method==='POST'&&returns[3]))){
    if(!returns.slice(1,4).filter(Boolean).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    if(returns[4]==='received'){
     const receipt=await receiveLocalReturn(pool,{actor,tenant:returns[1],store:returns[2]},returns[3]);
     return reply(res,receipt.replayed?200:201,receipt);
    }
    const decision=returns[3]?(await body(req)).decision:null;
    return reply(res,200,await localReturns(pool,{actor,tenant:returns[1],store:returns[2]},returns[3]??null,decision));
   }
   const support=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/local-support(?:\/([^/]+)\/review)?$/.exec(path);
   if(support && localCheckout && ((req.method==='GET'&&!support[3])||(req.method==='POST'&&support[3]))){
    if(!support.slice(1).filter(Boolean).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    return reply(res,200,await localSupportQueue(pool,{actor,tenant:support[1],store:support[2]},support[3]??null));
   }
   const simulate=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/local-orders\/([^/]+)\/simulation$/.exec(path);
   if(req.method==='POST' && simulate && shippingProvider){
    if(!simulate.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const scope={actor,tenant:simulate[1],store:simulate[2]};
    const {expectedStep}=await body(req);
    const x=await shippingProvider.recordFulfillment({scope,orderId:simulate[3],expectedStep});
    return reply(res,x.replayed?200:201,x);
   }
   const orders=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/local-orders$/.exec(path);
   if(req.method==='GET' && orders && localCheckout){
    if(!orders.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    return reply(res,200,await listLocalOrders(pool,{actor,tenant:orders[1],store:orders[2]}));
   }
   const activity=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/order-activity$/.exec(path);
   if(req.method==='GET'&&activity){
    if(!activity.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const periods=url.searchParams.getAll('days');
    const days=periods.length>1?'':periods[0]??'7';
    return reply(res,200,await orderActivity(pool,{actor,tenant:activity[1],store:activity[2]},days));
   }
   const alerts=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/stock-alerts(\.csv)?$/.exec(path);
   if(req.method==='GET'&&alerts){
    if(!alerts.slice(1,3).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const file=Boolean(alerts[3]);
    const result=await stockAlerts(pool,{actor,tenant:alerts[1],store:alerts[2]},
     url.searchParams.get('filter')??'all',file?'1':url.searchParams.get('page')??'1',file);
    if(!file)return reply(res,200,result);
    res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename=stock-alerts.csv',
     'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});
    return res.end(result);
   }
   const report=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/overview(\.html|\.csv)?$/.exec(path);
   if(req.method==='GET' && report){
    if(!report.slice(1,3).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const snapshot=await overview(pool,{actor,tenant:report[1],store:report[2]});
    if(!report[3])return reply(res,200,snapshot);
    if(report[3]==='.csv'){
     const file=operationsCsv(snapshot);
     res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename=store-operations.csv',
      'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});
     return res.end(file);
    }
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
     'Content-Security-Policy':"default-src 'none'; style-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'"});
    return res.end(operationsHtml(snapshot));
   }
   const packageWeight=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/skus\/([^/]+)\/package-weight$/.exec(path);
   if(req.method==='POST' && packageWeight){
    if(!packageWeight.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    return reply(res,200,await saveLocalPackageWeight(pool,{actor,tenant:packageWeight[1],store:packageWeight[2],sku:packageWeight[3]},await body(req)));
   }
   const skuBarcode=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/skus\/([^/]+)\/barcode$/.exec(path);
   if(req.method==='POST'&&skuBarcode){
    if(!skuBarcode.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    return reply(res,200,await updateDraftBarcode(pool,{actor,tenant:skuBarcode[1],store:skuBarcode[2],sku:skuBarcode[3]},await body(req)));
   }
   const skuPrice=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/skus\/([^/]+)\/price$/.exec(path);
   if(skuPrice&&['GET','POST'].includes(req.method)){
    if(!skuPrice.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    if(!quoteBudget.take(req.socket.remoteAddress??'local'))stop(429,'busy');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const scope={actor,tenant:skuPrice[1],store:skuPrice[2],sku:skuPrice[3]};
    if(req.method==='GET')return reply(res,200,await listSkuPriceHistory(pool,scope));
    return reply(res,200,await saveSkuPrice(pool,scope,await body(req)));
   }
   const stock=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/skus\/([^/]+)\/adjustments$/.exec(path);
   if(stock && ['GET','POST'].includes(req.method)){
    if(!stock.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const scope={actor,tenant:stock[1],store:stock[2],sku:stock[3]};
    if(req.method==='GET')return reply(res,200,await stockHistory(pool,scope));
    const result=await adjust(pool,scope,await body(req),req.headers['idempotency-key']);
    return reply(res,result.replayed?200:201,result);
   }
   if(req.method==='GET' && path==='/assets/catalog-template.csv'){
    res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename=catalog-template.csv','X-Content-Type-Options':'nosniff'});return res.end(sample);
   }
   if(req.method==='GET' && path==='/assets/catalog-template.xlsx'){
    const file=readFileSync(templateWorkbook);
    res.writeHead(200,{'Content-Type':xlsxType,'Content-Disposition':'attachment; filename=catalog-template.xlsx','X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});
    return res.end(file);
   }
   const importer=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/catalog-imports(?:\/([^/]+)\/apply)?$/.exec(path);
   if(req.method==='POST' && importer){
    if(!importer.slice(1).filter(Boolean).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const scope={actor,tenant:importer[1],store:importer[2]};
    if(importer[3]){
     const x=await applyBatch(pool,scope,importer[3]);return reply(res,x.replayed?200:201,x);
    }
    const workbook=req.headers['content-type']?.split(';')[0]===xlsxType;
    const value=workbook?await rawBody(req,xlsxMax):(await body(req,160*1024)).csv;
    const x=await stage(pool,scope,value,workbook);return reply(res,x.batch?201:200,x);
   }
   if(req.method==='GET' && path==='/api/seller/catalog-categories'){
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    return reply(res,200,await catalogCategories(pool));
   }
   const catalogExport=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/catalog-export[.]csv$/.exec(path);
   if(req.method==='GET' && catalogExport){
    if(!catalogExport.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const file=await exportCatalog(pool,{actor,tenant:catalogExport[1],store:catalogExport[2]});
    res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename=catalog-report.csv',
     'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"});
    return res.end(file);
   }
   const activateVariant=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/offers\/([^/]+)\/variants\/([^/]+)$/.exec(path);
   if(activateVariant && req.method==='PATCH'){
    if(!activateVariant.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const patch=await body(req);if(Object.keys(patch).length!==1||patch.active!==true)stop(422,'invalid');
    return reply(res,200,await activateDraftVariant(pool,{actor,tenant:activateVariant[1],store:activateVariant[2]},activateVariant[3],activateVariant[4]));
   }
   const variants=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/offers\/([^/]+)\/variants$/.exec(path);
   if(variants && ['GET','POST'].includes(req.method)){
    if(!variants.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const scope={actor,tenant:variants[1],store:variants[2]};
    if(req.method==='GET')return reply(res,200,await listVariants(pool,scope,variants[3]));
    return reply(res,201,await addDraftVariant(pool,scope,variants[3],await body(req)));
   }
   const draftEdit=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/offers\/([^/]+)$/.exec(path);
   if(req.method==='PATCH' && draftEdit){
    if(!draftEdit.slice(1).every(uuid))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    return reply(res,200,await editDraft(pool,{actor,tenant:draftEdit[1],store:draftEdit[2]},draftEdit[3],await body(req)));
   }
   const catalog=/^\/api\/tenants\/([^/]+)\/stores\/([^/]+)\/offers$/.exec(path);
   if(catalog && ['GET','POST'].includes(req.method)){
    if(!uuid(catalog[1])||!uuid(catalog[2]))stop(404,'missing');
    if(!session)stop(401,'required');
    const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
    if(!actor)stop(401,'required');
    const s={actor,tenant:catalog[1],store:catalog[2]};
    if(req.method==='GET')return reply(res,200,await listOffers(pool,s));
    return reply(res,201,await createOffer(pool,s,await body(req)));
   }
   const scope=scopedPath(path);
   if(!scope||!['GET','PATCH'].includes(req.method)||(req.method==='PATCH'&&!scope.store))stop(404,'missing');
   if(!session)stop(401,'required');
   const actor=(await pool.query('SELECT commerce.session_actor($1) AS actor',[session])).rows[0].actor;
   if(!actor)stop(401,'required');
   let patch;
   if(req.method==='PATCH'){
    patch=await body(req);
    if(Object.keys(patch).length!==1||typeof patch.label!=='string'||!patch.label.trim()||[...patch.label.trim()].length>120)stop(422,'invalid');
   }
   const data=await transaction(pool,{actor,...scope},async(c)=>{
    if(path.endsWith('/audit')){
     const t=await c.query("SELECT id FROM commerce.tenants WHERE id=$1",[scope.tenant]);
     if(!t.rowCount)stop(404,'missing');
     return (await c.query('SELECT id,kind,target_id,created_at FROM commerce.audit_events WHERE tenant_id=$1 ORDER BY created_at DESC,id LIMIT 100',[scope.tenant])).rows;
    }
    if(req.method==='PATCH'){
     const changed=await c.query('UPDATE commerce.stores SET label=$1 WHERE tenant_id=$2 AND id=$3 RETURNING id,slug,label,published',[patch.label.trim(),scope.tenant,scope.store]);
     if(!changed.rowCount)stop(404,'missing');
     await c.query('INSERT INTO commerce.audit_events(id,tenant_id,store_id,actor_id,kind,target_id) VALUES($1,$2,$3,$4,$5,$3)',[randomUUID(),scope.tenant,scope.store,actor,'store.updated']);
     return changed.rows[0];
    }
    if(scope.store){
     const result=await c.query('SELECT id,slug,label,published FROM commerce.stores WHERE tenant_id=$1 AND id=$2',[scope.tenant,scope.store]);
     if(!result.rowCount)stop(404,'missing');return result.rows[0];
    }
    const result=await c.query('SELECT id,label,state FROM commerce.tenants WHERE id=$1',[scope.tenant]);
    if(!result.rowCount)stop(404,'missing');
    if(!path.endsWith('/stores'))return result.rows[0];
    return (await c.query('SELECT id,slug,label,published FROM commerce.stores WHERE tenant_id=$1 ORDER BY slug LIMIT 100',[scope.tenant])).rows;
   });
   return reply(res,200,data);
  }catch(e){
   if(res.destroyed)return;
   if(e instanceof HttpError || e instanceof OnboardingError || e instanceof CatalogError || e instanceof InventoryError || e instanceof CheckoutError || e instanceof ReportError || e instanceof MediaError || e instanceof ImportError || e instanceof ThemeError)return reply(res,e.status,{code:e.code,message:messages[e.code],requestId,...(e instanceof CheckoutError&&Array.isArray(e.recovery)?{recovery:e.recovery}:{})});
   warn(JSON.stringify({event:'request_failed',requestId}));
   if(!res.headersSent&&publicDocument)return retryPublic(res);
   if(!res.headersSent)reply(res,503,{code:'unavailable',message:messages.unavailable,requestId});
   else res.end();
  }
 });
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
 const port=Number(process.env.PORT??8778);
 if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('Invalid local port');
 const localCheckout=process.env.COMMERCE_ENABLE_LOCAL_CHECKOUT==='1';
 const paymentExerciseEnabled=process.env.COMMERCE_ENABLE_LOCAL_PAYMENT_EXERCISE==='1'&&process.env.PGDATABASE==='commerce_preview';
 const installmentExerciseEnabled=process.env.COMMERCE_ENABLE_LOCAL_INSTALLMENT_EXERCISE==='1'&&process.env.PGDATABASE==='commerce_preview';
 const listingAdmission=process.env.COMMERCE_ENABLE_LOCAL_LISTING_ADMISSION==='1'&&process.env.PGDATABASE==='commerce_preview'
  // Preserve 33 admitted requests while leaving more room for checkout on the shared pool.
  ?catalogAdmission({activeLimit:5,waitingLimit:28,waitMs:1000}):null;
 const pool=poolFromEnv();
 // A single on-demand control connection avoids waiting behind the read it must cancel.
 const cancelPool=listingAdmission&&process.env.COMMERCE_ENABLE_LOCAL_LISTING_CANCEL==='1'
  ?poolFromEnv({max:1,statementTimeoutMs:1000}):null;
 const cancelListingQuery=cancelPool?pid=>cancelPool.query('SELECT pg_catalog.pg_cancel_backend($1)',[pid]):null;
 const server=application(pool,{paymentExerciseEnabled,installmentExerciseEnabled,origin:'http://127.0.0.1:'+port,
  sellerFactorDir:process.env.PGDATABASE==='commerce_preview'?fileURLToPath(new URL('../.local/preview/',import.meta.url)):null,
  localCheckout,listingAdmission,cancelListingQuery,reuseListingClient:Boolean(cancelPool),
  broadPricePreview:process.env.COMMERCE_ENABLE_LOCAL_BROAD_RANGE==='1'&&process.env.PGDATABASE==='commerce_preview',
  narrowPricePreview:process.env.COMMERCE_ENABLE_LOCAL_NARROW_RANGE==='1'&&process.env.PGDATABASE==='commerce_preview',
  recentAnchorPreview:process.env.COMMERCE_ENABLE_LOCAL_RECENT_ANCHOR==='1'&&process.env.PGDATABASE==='commerce_preview',mediaRoot:process.env.COMMERCE_MEDIA_ROOT??null});
 // Never share a checkout expiry connection with a web request.
 const expiryPool=localCheckout?poolFromEnv({user:'commerce_expiry_worker',max:1}):null;
 const stopWorker=expiryPool?expirationWorker(expiryPool):()=>{};
 server.requestTimeout=10000;
 server.headersTimeout=5000;
 server.listen(port,'127.0.0.1',()=>console.log('Listening on http://127.0.0.1:'+port));
 for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>{
  const drained=stopWorker();
  server.close(async()=>{await drained;await Promise.all([pool.end(),cancelPool?.end(),expiryPool?.end()]);});
 });
}
