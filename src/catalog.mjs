import { fontFamily } from './ui-assets.mjs';
import { shippingCities } from './shipping-cities.mjs';
import { uuid } from './security.mjs';
import { randomUUID } from 'node:crypto';
import { transaction } from './db.mjs';
import { isTheme } from './themes.mjs';
import { useBroadLowPrice } from './catalog-broad-range.mjs';

export const slugOk=(s)=>typeof s==='string' && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(s);
export function searchText(s){
 return s.normalize('NFKC').replaceAll('ي','ی').replaceAll('ى','ی').replaceAll('ك','ک')
  .replace(/[\p{M}\u0640]/gu,'').replace(/[\u200c\u200d]/g,' ')
  .replace(/[۰-۹٠-٩]/g,x=>String(x.charCodeAt(0)-(x.charCodeAt(0)>=1776?1776:1632)))
  .toLowerCase().replace(/\s+/gu,' ').trim();
}
export const validPrice=(x)=>typeof x==='string' && /^(?:0|[1-9][0-9]{0,18})$/.test(x) && BigInt(x)<=9000000000000000000n;
export class CatalogError extends Error{constructor(status,code){super(code);this.status=status;this.code=code;}}
function validLabel(text,max){return typeof text==='string'&&text.trim()&&[...text.trim()].length<=max;}
export function productBarcode(value){
 if(value===undefined||value===null||value==='')return null;
 if(typeof value!=='string')fail(422,'barcode_invalid');
 const digits=value.trim().replace(/[۰-۹٠-٩]/g,c=>String(c.charCodeAt(0)-(c.charCodeAt(0)>=1776?1776:1632)));
 if(!digits)return null;
 if(!/^[0-9]{3,24}$/.test(digits))fail(422,'barcode_invalid');
 return digits;
}
function catalogConflict(error){
 return error.constraint==='sku_barcode_store_unique'?'barcode_conflict':'catalog_conflict';
}
const fail=(s,c)=>{throw new CatalogError(s,c);};
export async function catalogCategories(pool){
 return (await pool.query(`
  SELECT c.slug,c.label,p.slug AS parent_slug FROM commerce.categories c
  LEFT JOIN commerce.categories p ON p.id=c.parent_id ORDER BY c.label,c.slug LIMIT 100
 `)).rows;
}
export async function listOffers(pool,scope){
 return transaction(pool,scope,async(c)=>{
  const allowed=await c.query('SELECT id FROM commerce.stores WHERE id=$1 AND tenant_id=$2',[scope.store,scope.tenant]);
  if(!allowed.rowCount)fail(404,'missing');
  return (await c.query(`
   SELECT o.id,o.slug,o.title,o.description,o.state,c.label AS category_label,c.slug AS category_slug,
    CASE WHEN o.state='draft' AND commerce.can_access(o.tenant_id,o.store_id,ARRAY['owner','manager','content']) THEN o.revision END AS revision
   FROM commerce.offers o LEFT JOIN commerce.categories c ON c.id=o.category_id
   WHERE o.tenant_id=$1 AND o.store_id=$2 ORDER BY o.created_at DESC,o.id LIMIT 100
  `,[scope.tenant,scope.store])).rows;
 });
}
export function validateOffer(v){
 if(!v||typeof v!=='object'||!slugOk(v.slug)||!validLabel(v.title,160)||typeof v.description!=='string'||[...v.description].length>3000||
   !validLabel(v.sku,40)||!validLabel(v.variant,100)||!validPrice(v.cashIrr))fail(422,'invalid');
}
export async function insertDraft(c,scope,v){
 validateOffer(v);
 const offer=randomUUID(),sku=randomUUID(),barcode=productBarcode(v.barcode);
 let category=null;
 if(v.categorySlug!==undefined&&v.categorySlug!==''){
  if(!slugOk(v.categorySlug))fail(422,'category_invalid');
  category=(await c.query('SELECT id FROM commerce.categories WHERE slug=$1',[v.categorySlug])).rows[0]?.id;
  if(!category)fail(422,'category_invalid');
 }

 try{
  await c.query('INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,description,category_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
   [offer,scope.tenant,scope.store,v.slug,v.title.trim(),searchText(v.title),v.description.trim(),category]);
  await c.query('INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr,barcode) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
   [sku,scope.tenant,scope.store,offer,v.sku.trim(),v.variant.trim(),v.cashIrr,barcode]);
  await c.query('INSERT INTO commerce.stock_balances(tenant_id,store_id,sku_id) VALUES($1,$2,$3)',[scope.tenant,scope.store,sku]);
  return {id:offer,sku,state:'draft'};
 }catch(e){if(e.code==='42501'||e.code==='23503')fail(404,'missing');if(e.code==='23505')fail(409,catalogConflict(e));throw e;}
}
export async function createOffer(pool,scope,v){
 // The single-product editor can generate a stable URL. CSV/XLSX still uses explicit template slugs.
 const draft=v&&typeof v==='object'&&(v.slug===undefined||v.slug==='')?{...v,slug:'kala-'+randomUUID()}:v;
 return transaction(pool,scope,c=>insertDraft(c,scope,draft));
}
export async function listVariants(pool,scope,id){
 return transaction(pool,scope,async(c)=>{
  const keys=[scope.tenant,scope.store,id];
  const offer=await c.query('SELECT id FROM commerce.offers WHERE tenant_id=$1 AND store_id=$2 AND id=$3',keys);
  if(!offer.rowCount)fail(404,'missing');
  return (await c.query(`
   SELECT k.id,k.code,k.label,k.cash_irr,k.active,k.barcode,b.on_hand,b.on_hand AS "stock",b.reserved AS "reservedStock",b.on_hand-b.reserved AS "availableStock",
    commerce.can_access(k.tenant_id,k.store_id,ARRAY['owner','manager','inventory']) AS "canAdjustStock",
    (o.state='draft' AND commerce.can_access(k.tenant_id,k.store_id,ARRAY['owner','manager','content'])) AS "canEditBarcode",
    commerce.can_access(k.tenant_id,k.store_id,ARRAY['owner','manager']) AS "canSetPackageWeight",
    w.weight_g AS "packageWeightGrams",w.revision AS "packageWeightRevision",
    commerce.can_access(k.tenant_id,k.store_id,ARRAY['owner','manager']) AS "canViewPriceHistory",
    CASE WHEN k.active AND o.state='published' AND commerce.can_access(k.tenant_id,k.store_id,ARRAY['owner','manager'])
     THEN k.price_revision END AS "priceRevision"
   FROM commerce.skus k JOIN commerce.offers o ON o.tenant_id=k.tenant_id AND o.store_id=k.store_id AND o.id=k.offer_id
   JOIN commerce.stock_balances b
    ON b.tenant_id=k.tenant_id AND b.store_id=k.store_id AND b.sku_id=k.id
   LEFT JOIN commerce.local_sku_package_weights w ON w.tenant_id=k.tenant_id AND w.store_id=k.store_id AND w.sku_id=k.id
   WHERE k.tenant_id=$1 AND k.store_id=$2 AND k.offer_id=$3 ORDER BY k.active DESC,k.code,k.id LIMIT 20
  `,keys)).rows;
 });
}
export function listSkuPriceHistory(pool,scope){
 return transaction(pool,scope,async(c)=>{
  const args=[scope.tenant,scope.store,scope.sku];
  const visible=await c.query(`SELECT 1 FROM commerce.skus WHERE tenant_id=$1 AND store_id=$2 AND id=$3
   AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager'])`,args);
  if(!visible.rowCount)fail(404,'missing');
  return (await c.query(`SELECT previous_cash_irr::text AS "previousCashIrr",cash_irr::text AS "cashIrr",created_at AS "createdAt"
   FROM commerce.sku_price_history WHERE tenant_id=$1 AND store_id=$2 AND sku_id=$3
   ORDER BY created_at DESC,revision DESC LIMIT 20`,args)).rows;
 });
}
export function saveSkuPrice(pool,scope,input){
 if(!input||Object.keys(input).length!==2||!uuid(input.expected)||!validPrice(input.cashIrr))fail(422,'invalid');
 return transaction(pool,scope,async(c)=>{
  const {rows:[{result}]}=await c.query('SELECT commerce.change_sku_price($1,$2,$3,$4,$5) AS result',
   [scope.tenant,scope.store,scope.sku,input.expected,input.cashIrr]);
  const {code,...saved}=result;
  if(code==='missing')fail(404,'missing');
  if(code==='price_revision_changed')fail(409,code);
  if(code!=='ok')fail(422,'invalid');
  return saved;
 });
}
export async function addDraftVariant(pool,scope,id,v){
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['sku','variant','cashIrr','barcode'].includes(k))||
    !validLabel(v.sku,40)||!validLabel(v.variant,100)||!validPrice(v.cashIrr))fail(422,'invalid');
 const barcode=productBarcode(v.barcode);
 return transaction(pool,scope,async(c)=>{
  const keys=[scope.tenant,scope.store,id];
  const visible=await c.query(`
   SELECT id FROM commerce.offers WHERE tenant_id=$1 AND store_id=$2 AND id=$3
    AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','content'])
  `,keys);
  if(!visible.rowCount)fail(404,'missing');
  // Serialize additions with other additions and moderator state changes.
  const draft=await c.query("SELECT id FROM commerce.offers WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND state='draft' FOR UPDATE",keys);
  if(!draft.rowCount)fail(409,'offer_changed');
  const count=(await c.query('SELECT count(*)::int AS n FROM commerce.skus WHERE tenant_id=$1 AND store_id=$2 AND offer_id=$3',keys)).rows[0].n;
  if(count>=20)fail(409,'variant_limit');
  const sku=randomUUID();
  try{
   const row=(await c.query(`
    INSERT INTO commerce.skus(tenant_id,store_id,offer_id,id,code,label,cash_irr,barcode,active) VALUES($1,$2,$3,$4,$5,$6,$7,$8,false)
    RETURNING id,code,label,cash_irr,barcode,active
   `,[...keys,sku,v.sku.trim(),v.variant.trim(),v.cashIrr,barcode])).rows[0];
   await c.query('INSERT INTO commerce.stock_balances(tenant_id,store_id,sku_id) VALUES($1,$2,$3)',[scope.tenant,scope.store,sku]);
   const {stock,weight}=(await c.query("SELECT commerce.can_access($1,$2,ARRAY['owner','manager','inventory']) AS stock,commerce.can_access($1,$2,ARRAY['owner','manager']) AS weight",[scope.tenant,scope.store])).rows[0];
   return {...row,on_hand:0,stock:0,reservedStock:0,availableStock:0,canEditBarcode:true,canAdjustStock:stock,canSetPackageWeight:weight,packageWeightGrams:null,packageWeightRevision:null};
  }catch(e){if(e.code==='23505')fail(409,catalogConflict(e));if(e.code==='42501'||e.code==='23503')fail(404,'missing');throw e;}
 });
}
export async function updateDraftBarcode(pool,scope,input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==2||
    !Object.hasOwn(input,'expected')||!Object.hasOwn(input,'barcode'))fail(422,'invalid');
 const expected=productBarcode(input.expected),barcode=productBarcode(input.barcode);
 return transaction(pool,scope,async(c)=>{
  try{
   const result=(await c.query('SELECT commerce.change_draft_barcode($1,$2,$3,$4,$5) AS value',
    [scope.tenant,scope.store,scope.sku,expected,barcode])).rows[0].value;
   const {code,...saved}=result;
   if(code==='missing')fail(404,code);
   if(code==='barcode_changed')fail(409,code);
   if(code!=='ok')fail(422,'barcode_invalid');
   return saved;
  }catch(error){if(error.code==='23505')fail(409,catalogConflict(error));throw error;}
 });
}
export async function activateDraftVariant(pool,scope,offer,sku){
 return transaction(pool,scope,async(c)=>{
  const keys=[scope.tenant,scope.store,offer,sku];
  const visible=await c.query(`
   SELECT k.active,o.state FROM commerce.skus k JOIN commerce.offers o
    ON o.id=k.offer_id AND o.tenant_id=k.tenant_id AND o.store_id=k.store_id
   WHERE k.tenant_id=$1 AND k.store_id=$2 AND k.offer_id=$3 AND k.id=$4
    AND commerce.can_access(k.tenant_id,k.store_id,ARRAY['owner','manager','content'])
  `,keys);
  if(!visible.rowCount)fail(404,'missing');
  const draft=await c.query("SELECT id FROM commerce.offers WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND state='draft' FOR UPDATE",keys.slice(0,3));
  if(!draft.rowCount)fail(409,'offer_changed');
  await c.query('UPDATE commerce.skus SET active=true WHERE tenant_id=$1 AND store_id=$2 AND offer_id=$3 AND id=$4 AND NOT active',keys);
  return {id:sku,active:true};
 });
}
export async function editDraft(pool,scope,id,v){
 if(!v||Object.keys(v).length!==4||!validLabel(v.title,160)||typeof v.description!=='string'||[...v.description].length>3000||
   typeof v.categorySlug!=='string'||typeof v.revision!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v.revision))fail(422,'invalid');
 return transaction(pool,scope,async(c)=>{
  const keys=[scope.tenant,scope.store,id];
  const visible=(await c.query(`
   SELECT state,revision FROM commerce.offers WHERE tenant_id=$1 AND store_id=$2 AND id=$3
    AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','content'])
  `,keys)).rows[0];
  if(!visible)fail(404,'missing');
  if(visible.state!=='draft'||visible.revision!==v.revision.toLowerCase())fail(409,'offer_changed');
  let category=null;
  if(v.categorySlug!==''){
   if(!slugOk(v.categorySlug))fail(422,'category_invalid');
   category=(await c.query('SELECT id,label FROM commerce.categories WHERE slug=$1',[v.categorySlug])).rows[0];
   if(!category)fail(422,'category_invalid');
  }
  const changed=(await c.query(`
   UPDATE commerce.offers SET title=$5,search_title=$6,description=$7,category_id=$8
   WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND revision=$4 AND state='draft'
   RETURNING id,slug,title,description,state,revision
  `,[...keys,v.revision,v.title.trim(),searchText(v.title),v.description.trim(),category?.id??null])).rows[0];
  if(!changed)fail(409,'offer_changed');
  return {...changed,category_label:category?.label??null,category_slug:v.categorySlug||null};
 });
}
const esc=(x)=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const fmt=new Intl.NumberFormat('fa-IR');
export function toman(irr){
 const amount=BigInt(irr), remainder=amount%10n;
 return fmt.format(amount/10n)+(remainder?'٫'+fmt.format(remainder):'')+' تومان';
}
function cartPanel(slug,stage,shipping,coverage){
 const base='/shop/'+esc(slug), pay=stage==='checkout', cart=stage==='cart', orders=stage==='orders';
 const names={pickup:'تحویل حضوری',seller_delivery:'ارسال توسط فروشگاه'};
 const cities=coverage?.length?`<div id="shipping-city-fields" hidden><label for="shipping-city">شهر تحویل</label><select id="shipping-city" data-covered="${esc(coverage.join(','))}"><option value="">انتخاب شهر</option>${Object.entries(shippingCities).map(([v,label])=>`<option value="${v}">${label}</option>`).join('')}<option value="other">سایر شهرها</option></select><p id="shipping-city-note" role="status"></p></div>`:'';
 const delivery=shipping.length?`<label for="shipping-method">روش تحویل</label><select id="shipping-method"><option value="">انتخاب روش تحویل</option>${shipping.map(x=>`<option value="${esc(x.method)}" data-cash="${esc(x.cash_irr)}" data-base="${esc(x.cash_irr)}" data-weighted="${x.weight_per_kg_irr?'yes':''}" data-eta-min="${esc(x.eta_min_days??'')}" data-eta-max="${esc(x.eta_max_days??'')}" data-free-above="${esc(x.free_above_irr??'')}" data-rates="${esc(JSON.stringify(x.city_rates))}">${names[x.method]}${x.coverage||x.weight_per_kg_irr?'':' • '+(x.cash_irr==='0'?'رایگان':toman(x.cash_irr))}</option>`).join('')}</select>`:'';
 return `<section class="local-cart" data-local-cart data-stage="${stage}" data-shop="${esc(slug)}"${pay||cart||orders?'':' hidden'}>
 ${pay||cart?'<h1 id="cart-heading" tabindex="-1">'+(pay?'پرداخت':'سبد خرید')+'</h1>':''}
 <section id="cart-review"${cart?'':' hidden'} aria-label="بررسی قیمت و موجودی"><p id="cart-review-status" role="status"></p><ul id="cart-review-lines"></ul></section>
 <div class="buy-layout"${pay||cart?'':' hidden'}>
  <section class="buy-card" aria-label="کالاهای سبد"><ul id="cart-lines"></ul><a href="${pay?base+'/cart':base}">${pay?'بازگشت به سبد خرید':'ادامهٔ خرید'}</a></section>
  <aside class="buy-card buy-summary"><h2>خلاصهٔ سفارش</h2><p id="cart-total" role="status" aria-atomic="true" tabindex="-1"></p>
   ${cart?delivery+cities:''}<p id="shipping-cost" role="status"></p><p id="shipping-free-note" role="status" hidden></p><p id="shipping-total"></p><p id="shipping-eta" role="status" hidden></p>
   ${cart?'<p class="preview-note">در این نسخه، دکمهٔ پرداخت فقط رزرو آزمایشی را آغاز می‌کند؛ پولی دریافت نمی‌شود.</p><div class="cart-action"><span id="cart-action-total" aria-hidden="true"></span><button id="cart-pay" type="button" aria-describedby="shipping-cost" disabled>پرداخت</button></div>':''}
   ${pay?'<p class="preview-note">پرداخت واقعی در نسخهٔ آزمایشی فعال نیست.</p>':''}
   <p id="checkout-timer" role="timer" aria-live="off" hidden></p><p id="cart-result" role="status"></p>
   <button id="cart-reserve" type="button" hidden disabled>پرداخت</button>
   <section id="cart-recovery" hidden aria-labelledby="cart-recovery-title"><h3 id="cart-recovery-title">این کالاها در دسترس نیستند</h3>
    <ul id="cart-excluded"></ul><p id="cart-recovery-note"></p><button id="cart-available" type="button" hidden>پرداخت فقط برای اقلام موجود</button></section>
   <div id="checkout-demo" hidden><button id="cart-order" type="button" hidden>ثبت سفارش آزمایشی</button><button id="cart-cancel-order" class="secondary" type="button" hidden>لغو سفارش</button></div>
   <p id="cart-order-result" role="status"></p><a id="view-orders" href="${base}/orders" hidden>مشاهدهٔ سفارش</a>
  </aside>
 </div>
 <section id="guest-order-history"${orders?'':' hidden'} aria-labelledby="orders-heading"><h1 id="orders-heading">سفارش‌های من</h1>
  <p>در این نسخه، سفارش‌هایی که در همین مرورگر ثبت کرده‌اید نمایش داده می‌شوند.</p>
  <button id="guest-history-refresh" class="secondary" type="button">به‌روزرسانی سفارش‌ها</button>
  <ul id="guest-history-list"></ul><p id="guest-history-status" role="status"></p></section>
 </section>`;
}
function shell(store,body,enabled=false,stage='browse',shipping=[],coverage=null){
 const preset=isTheme(store.preset)?store.preset:'general', base='/shop/'+esc(store.slug);
 const nav=enabled?`<nav aria-label="فروشگاه"><a href="${base}/orders"${stage==='orders'?' aria-current="page"':''}>سفارش‌های من</a><a href="${base}/cart"${stage==='cart'?' aria-current="page"':''}>سبد خرید<span id="nav-cart-count" aria-hidden="true" hidden></span></a></nav>`:'';
 return `<!doctype html><html dir="rtl" lang="fa"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(store.label)}</title><link href="/assets/store.css?v=7" rel="stylesheet">${enabled?'<script defer src="/assets/checkout.js"></script>':''}<body class="theme-${preset}"><a class="skip-link" href="#shop-main">رفتن به محتوای اصلی</a><header class="shop-header"><div><a class="shop-name" href="${base}">${esc(store.label)}</a>${nav}</div></header><main id="shop-main" tabindex="-1">${body}${enabled?cartPanel(store.slug,stage,shipping,coverage):''}</main><footer>نسخهٔ آزمایشی فروشگاه</footer></body></html>`;
}
const sorts={recent:'تازه‌ترین',low:'کمترین قیمت',high:'بیشترین قیمت'};
function filterPrice(text){
 if(!text.trim())return null;
 const n=searchText(text).replace('٫','.');
 if(!/^\d{1,18}(?:\.\d)?$/.test(n))fail(422,'filters_invalid');
 const [whole,decimal='0']=n.split('.');
 const irr=String(BigInt(whole)*10n+BigInt(decimal));
 if(!validPrice(irr))fail(422,'filters_invalid');
 return irr;
}
export function catalogFilters(params){
 const q=params.get('q')??'', sort=params.get('sort')||'recent', category=params.get('cat')||null;
 const lower=params.get('min')??'', upper=params.get('max')??'', pageText=params.get('p')??'1';
 if((category!==null&&!slugOk(category))||q.length>80||lower.length>20||upper.length>20||!Object.hasOwn(sorts,sort)||!/^\d{1,3}$/.test(pageText)||
    Number(pageText)<1||Number(pageText)>250)fail(422,'filters_invalid');
 const min=filterPrice(lower),max=filterPrice(upper);
 if(min!==null&&max!==null&&BigInt(min)>BigInt(max))fail(422,'filters_invalid');
 const after=params.get('after');
 return {q,sort,page:Number(pageText),lower,upper,min,max,category,after:slugOk(after)?after:null};
}
export function invalidCatalogFilters(params){
 const raw=(name,max)=>(params.get(name)??'').slice(0,max);
 const sort=raw('sort',16),category=raw('cat',62);
 const lower=raw('min',20),upper=raw('max',20);
 let validationError='فیلترهای جست‌وجو را بررسی کنید و دوباره جست‌وجو کنید.';
 try{
  const min=filterPrice(lower),max=filterPrice(upper);
  if(min!==null&&max!==null&&BigInt(min)>BigInt(max))
   validationError='کمترین قیمت نباید بیشتر از بیشترین قیمت باشد.';
 }catch(e){
  if(!(e instanceof CatalogError))throw e;
  validationError='قیمت را به تومان و حداکثر با یک رقم اعشار وارد کنید.';
 }
 return {q:raw('q',80),sort:Object.hasOwn(sorts,sort)?sort:'recent',category:slugOk(category)?category:null,
  lower,upper,min:null,max:null,page:1,validationError};
}
const recentAnchorFromPage=25;
function catalogNav(key,f,more,nextAnchor=null){
 const base='/shop/'+encodeURIComponent(key);
 const href=(page,anchor=null)=>{
  const params=new URLSearchParams({q:f.q,sort:f.sort,min:f.lower,max:f.upper,cat:f.category??'',p:String(page)});
  if(anchor&&page>=recentAnchorFromPage)params.set('after',anchor);
  return esc(base+'?'+params.toString());
 };
 return '<nav class="catalog-pages" aria-label="صفحه‌های کالاها">'+
  (f.page>1?'<a rel="prev" href="'+href(f.page-1)+'">صفحهٔ قبل</a>':'')+
  '<span>صفحهٔ '+fmt.format(f.page)+'</span>'+
  (more&&f.page<250?'<a rel="next" href="'+href(f.page+1,nextAnchor)+'">صفحهٔ بعد</a>':'')+'</nav>';
}
export async function storefront(pool,key,product,filters=catalogFilters(new URLSearchParams()),localCheckout=false,media=false,stage=null,broadPricePreview=false,narrowPricePreview=false,recentAnchorPreview=false){
 const store=(await pool.query(`SELECT s.slug,s.label,t.preset,t.headline
  FROM commerce.public_store($1) s
  LEFT JOIN LATERAL commerce.public_store_theme(s.slug) t ON true`,[key])).rows[0];
 if(!store)return null;
 if(stage){
  if(!localCheckout)return null;
  if(stage!=='cart')return shell(store,'',true,stage);
  const {rows:shipping}=await pool.query('SELECT * FROM commerce.public_local_shipping_quote($1)',[key]);
  return shell(store,'',true,stage,shipping,shipping.find(x=>x.method==='seller_delivery')?.coverage??null);
 }
 if(product){
  const item=(await pool.query('SELECT * FROM commerce.public_offer($1,$2)',[key,product])).rows[0];
  const images=item&&media?(await pool.query('SELECT * FROM commerce.public_images($1,$2)',[key,product])).rows:[];
  const gallery=images.length?'<div class="gallery">'+images.map(x=>'<img loading="lazy" alt="'+esc(x.caption||item.title)+'" src="/shop/'+esc(key)+'/products/'+esc(item.slug)+'/media/'+esc(x.id)+'">').join('')+'</div>':'';
  const variants=item?(await pool.query('SELECT * FROM commerce.public_variants($1,$2)',[key,product])).rows:[];
  const picker=variants.length>1?'<label for="choice-sku">انتخاب رنگ یا مدل</label><select id="choice-sku" name="variant" aria-describedby="variant-availability" disabled>'+variants.map(x=>
   '<option value="'+esc(x.id)+'" data-label="'+esc(x.label)+'" data-cash="'+esc(x.cash_irr)+'" data-available="'+x.available+'">'+esc(x.label)+' • '+toman(x.cash_irr)+(x.available?'':' • ناموجود')+'</option>').join('')+
   '</select>':'';
  const single=variants.length===1?variants[0]:null,first=variants[0];
  const shownPrice=localCheckout&&first?first.cash_irr:item?.cash_irr;
  const initialStock=first?.available?'موجود':variants.length>1?'این گزینه فعلاً ناموجود است.':'این کالا فعلاً ناموجود است.';
  const availability='<p id="variant-availability" role="status">'+initialStock+'</p><div id="variant-alternatives" hidden></div>';
  const local=item&&localCheckout?'<form class="product-buy" data-local-checkout data-shop="'+esc(key)+'" data-product="'+esc(item.slug)+'" data-cash="'+esc(shownPrice)+'" data-title="'+esc(item.title)+'" data-stock="'+Boolean(first?.available)+'"'+
   (single?' data-sku="'+esc(single.id)+'"':'')+'>'+picker+availability+'<label for="draft-qty">تعداد</label><div><input id="draft-qty" name="qty" type="number" min="1" max="10" value="1" required><button id="cart-add" type="submit" disabled>افزودن به سبد خرید</button></div><noscript><p>برای افزودن به سبد خرید، جاوااسکریپت مرورگر باید فعال باشد.</p></noscript><p id="local-result" role="status"></p><a id="product-cart-link" href="/shop/'+esc(key)+'/cart" hidden>مشاهدهٔ سبد خرید</a></form>':'';
  const publicChoices=variants.length>1&&!localCheckout?'<ul aria-label="گونه‌های کالا">'+variants.map(x=>'<li>'+esc(x.label)+' • '+toman(x.cash_irr)+'</li>').join('')+'</ul>':'';
  return item?shell(store,'<nav class="shop-breadcrumb"><a href="/shop/'+esc(key)+'">فروشگاه</a> / کالا</nav><article class="product-detail"><h1>'+esc(item.title)+'</h1><p class="price" id="product-price">'+toman(shownPrice)+'</p><p>'+esc(item.description)+'</p>'+gallery+publicChoices+local+'</article>',localCheckout):null;
 }
 const f=filters;
 const recentUnfiltered=!f.q&&f.sort==='recent'&&f.min===null&&f.max===null&&f.category===null;
 const [categoryResult,pageResult]=await Promise.all([
  pool.query('SELECT * FROM commerce.public_shop_categories($1)',[key]),
  f.validationError?{rows:[]}:recentUnfiltered?(f.page===1
   ?pool.query('SELECT * FROM commerce.public_catalog_first_page($1)',[key])
   :recentAnchorPreview&&f.page>=recentAnchorFromPage&&f.after
    ?pool.query('SELECT * FROM commerce.public_catalog_recent_after($1,$2,$3)',[key,f.page,f.after])
    :pool.query('SELECT * FROM commerce.public_catalog_recent_page($1,$2)',[key,f.page]))
   :f.min!==null&&f.min===f.max?pool.query('SELECT * FROM commerce.public_catalog_exact_price($1,$2,$3,$4,$5)',[key,searchText(f.q),f.min,f.page,f.category])
   :pool.query(f.min!==null&&f.max!==null
    ?((broadPricePreview||narrowPricePreview)&&useBroadLowPrice(f.sort,f.min,f.max,f.page)
     ?(broadPricePreview?'SELECT * FROM commerce.public_catalog_broad_low_price($1,$2,$3,$4,$5,$6,$7)'
      :'SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)')
     :narrowPricePreview&&f.sort==='low'&&f.page<=2&&f.q
      ?'SELECT * FROM commerce.public_catalog_narrow_low_price($1,$2,$3,$4,$5,$6,$7)'
      :'SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)')
    :'SELECT * FROM commerce.public_catalog_page($1,$2,$3,$4,$5,$6,$7)',[key,searchText(f.q),f.sort,f.min,f.max,f.page,f.category])
 ]);
 const cats=categoryResult.rows;
 const categoryLabels=new Map(cats.map(x=>[x.slug,x.label]));
 const results=pageResult.rows;
 const list=results.slice(0,24);
 // Fetch at most one public image per visible item, in one bounded query.
 // public_images applies existing published-store/offer RLS; no private media is read.
 const coverRows=media&&list.length?(await pool.query(
  'SELECT p.slug,i.id FROM unnest($2::text[]) AS p(slug) CROSS JOIN LATERAL (SELECT id FROM commerce.public_images($1,p.slug) LIMIT 1) i',
  [key,list.map(x=>x.slug)])).rows:[];
 const covers=new Map(coverRows.map(x=>[x.slug,x.id]));
 const detailsOpen=Boolean(f.validationError||f.lower||f.upper||f.category||f.sort!=='recent');
 const form=(f.validationError?'<p role="alert" id="catalog-filter-error">'+esc(f.validationError)+'</p>':'')+
  '<form method="get" class="catalog-filters"'+(f.validationError?' aria-describedby="catalog-filter-error"':'')+'>'+
  '<label for="q">جست‌وجوی کالا<input id="q" name="q" maxlength="80" value="'+esc(f.q)+'"></label>'+
  '<button>جست‌وجو</button><details class="catalog-options"'+(detailsOpen?' open':'')+'><summary>فیلترها و مرتب‌سازی</summary><div>'+
  '<label for="price-min">کمترین قیمت (تومان)<input id="price-min" name="min" inputmode="decimal" maxlength="20" value="'+esc(f.lower)+'"></label>'+
  '<label for="price-max">بیشترین قیمت (تومان)<input id="price-max" name="max" inputmode="decimal" maxlength="20" value="'+esc(f.upper)+'"></label>'+
  (cats.length||f.category?'<label for="catalog-category">دسته<select id="catalog-category" name="cat"><option value="">همهٔ دسته‌ها</option>'+
   (f.category&&!categoryLabels.has(f.category)?'<option value="'+esc(f.category)+'" selected>دستهٔ در دسترس نیست</option>':'')+
   cats.map(x=>'<option value="'+esc(x.slug)+'"'+(x.slug===f.category?' selected':'')+'>'+esc((categoryLabels.has(x.parent_slug)?categoryLabels.get(x.parent_slug)+' / ':'')+x.label)+'</option>').join('')+'</select></label>':'')+
  '<label for="catalog-sort">مرتب‌سازی<select id="catalog-sort" name="sort">'+Object.entries(sorts).map(([k,v])=>'<option value="'+k+'"'+(k===f.sort?' selected':'')+'>'+v+'</option>').join('')+'</select></label>'+
  '<a href="/shop/'+esc(key)+'">پاک‌کردن فیلترها</a></div></details></form>';
 return shell(store,'<section class="intro"><h1>'+esc(store.label)+'</h1><p>'+esc(store.headline||'کالاهای فروشگاه')+'</p>'+form+'</section>'+
  (f.validationError?'':list.length?'<section class="grid" aria-label="کالاها">'+list.map(x=>{
   const href='/shop/'+esc(key)+'/products/'+esc(x.slug),cover=covers.get(x.slug);
   const image=cover?'<img class="product-cover" loading="lazy" decoding="async" alt="" width="320" height="240" src="'+href+'/media/'+esc(cover)+'">':'<span class="product-cover-empty">تصویر ثبت نشده</span>';
   return '<article class="product-card"><h2><a href="'+href+'">'+image+'<span>'+esc(x.title)+'</span></a></h2><p class="price">'+toman(x.cash_irr)+'</p><p class="product-description">'+esc([...x.description].slice(0,200).join(''))+'</p></article>';
  }).join('')+'</section>':'<p role="status">کالایی برای نمایش پیدا نشد.</p>')+
  (f.validationError?'':catalogNav(key,f,results.length>24,recentAnchorPreview&&recentUnfiltered?list.at(-1)?.slug:null)),localCheckout);

}
export const css='*{box-sizing:border-box}body{margin:0;background:#f8f2e9;color:#292b26;font:16px/1.8 Tahoma,sans-serif}header,footer{padding:1rem clamp(1rem,6vw,5rem);background:#253b34;color:#fff}header a{color:inherit;font-weight:bold;text-decoration:none}main{max-width:70rem;margin:auto;padding:clamp(1rem,5vw,3rem);min-height:70vh}.intro{background:#e8e4d7;border-radius:1rem;padding:clamp(1rem,4vw,2rem);margin-bottom:1.5rem}h1{font-size:clamp(1.7rem,5vw,3rem);line-height:1.3;margin:0 0 .4rem}form div{display:flex;gap:.5rem}input,button{font:inherit;border:1px solid #6b7165;border-radius:.5rem;padding:.45rem .7rem}input{width:min(25rem,100%);min-width:0}button{background:#8c402c;color:white;text-wrap:nowrap}a{color:#67331c}a:focus-visible,button:focus-visible,input:focus-visible{outline:3px solid #295143;outline-offset:3px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr));gap:1rem}article{padding:1.2rem;border-radius:.8rem;background:#fffefa;border:1px solid #d6cec0;overflow-wrap:anywhere}article h2{margin:0;font-size:1.2rem}.price{color:#315747;font-weight:bold}nav{margin-bottom:1rem}.gallery{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr));gap:.75rem}.gallery img{display:block;width:100%;height:auto;border-radius:.6rem}';

export const themeCss='.local-cart{margin-top:2rem;padding:1rem;border:1px solid #6f766a;border-radius:.75rem}.local-cart li{margin-block:.5rem}.local-cart li button,#cart-add{margin-inline-start:.5rem;margin-block-start:.5rem}.local-cart button:disabled{opacity:.55} .theme-electronics{background:#edf4fa;color:#17283d}.theme-electronics .intro{background:#dbeafe;border-inline-start:5px solid #1d4ed8}.theme-electronics header,.theme-electronics footer{background:#142d4d;color:#fff}.theme-electronics button{background:#174399}.theme-electronics a:not(header a),.theme-electronics .price{color:#143f77}.theme-electronics article{border-color:#a8bed5;border-radius:.35rem}.theme-minimal{background:#faf9f6;color:#262324}.theme-minimal .intro{background:#f2eee9;border-radius:0;border-bottom:1px solid #65575a}.theme-minimal .grid{gap:1.75rem}.theme-minimal header,.theme-minimal footer{background:#392e31;color:#fff}.theme-minimal button{background:#5b3444}.theme-minimal a:not(header a),.theme-minimal .price{color:#652f48}.theme-minimal article{border-color:#cfc2bc;border-radius:.1rem}';

export const catalogCss='#variant-alternatives ul{display:flex;flex-wrap:wrap;gap:.5rem;list-style:none;padding:0}#variant-alternatives button{white-space:normal;text-wrap:wrap;text-align:start} .catalog-filters{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,11rem),1fr));gap:.65rem;align-items:end}.catalog-filters input,.catalog-filters select{display:block;width:100%;font:inherit;border:1px solid #6b7165;border-radius:.5rem;padding:.45rem;background:#fff}.catalog-pages{display:flex;gap:1rem;flex-wrap:wrap;margin-block:1.5rem}.catalog-options{grid-column:1/-1}.catalog-options summary{display:list-item;padding:.4rem 0;cursor:pointer}.catalog-options>div{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,11rem),1fr));gap:.5rem}.catalog-options>div>a{align-self:end}';

export const receiptCss=`
#local-order-receipt{max-width:min(45rem,calc(100% - 1rem));max-height:90vh;padding:1rem;border:1px solid #777;border-radius:.6rem;background:#fff;color:#171717;overflow:auto}
#local-order-receipt::backdrop{background:#0006}
#local-order-receipt table{border-collapse:collapse;width:100%;table-layout:fixed;font-size:.9em}
#local-order-receipt caption{text-align:start;font-weight:bold;margin:.5rem 0}
#local-order-receipt th,#local-order-receipt td{border:1px solid #888;padding:.3rem;overflow-wrap:anywhere;text-align:start;vertical-align:top}
#local-order-receipt th:first-child{width:37%}
#local-order-receipt bdi{overflow-wrap:anywhere}
.receipt-actions{display:flex;flex-wrap:wrap;gap:.5rem;margin-block-start:1rem}
@media print{
 body:has(>#local-order-receipt[open])>:not(#local-order-receipt){display:none!important}
 #local-order-receipt[open]{position:static;inset:auto;margin:0;max-width:none;width:auto;max-height:none;overflow:visible;border:0;padding:0}
 #local-order-receipt::backdrop,.receipt-actions{display:none!important}
 #local-order-receipt tr{break-inside:avoid}
}
`;

export const shoppingCss=`
[hidden]{display:none!important}
body{font-family:${fontFamily}}
.shop-header>div{max-width:70rem;margin:auto;display:flex;align-items:center;justify-content:space-between;gap:.7rem;flex-wrap:wrap}
.shop-header nav{margin:0;display:flex;align-items:center;gap:.7rem;flex-wrap:wrap}
.shop-header nav a{padding:.4rem .65rem;border:1px solid #ffffff66;border-radius:.55rem;font-size:.93rem}
.shop-header a[aria-current]{background:#fff;color:#202923}
#nav-cart-count{display:inline-block;margin-inline-start:.45rem;min-width:1.55rem;padding:0 .25rem;text-align:center;border-radius:1rem;background:#fff;color:#202923}
.shop-name{font-size:1.15rem}
.product-detail{max-width:58rem;padding:clamp(1rem,3vw,2rem)}
.product-buy{display:grid;gap:.55rem;max-width:28rem;margin-block-start:1.2rem}
.product-buy select{font:inherit;border:1px solid #71786d;border-radius:.55rem;background:#fff;padding:.55rem;max-width:100%}
.product-buy div{display:grid;grid-template-columns:5.5rem minmax(0,1fr);gap:.6rem}
#cart-add{margin:0;width:100%}
button{min-height:44px;cursor:pointer}button:disabled{cursor:default}button.secondary{background:#fff;color:#292b26}
.local-cart{padding:0;margin:0;border:0}
.buy-layout{display:grid;grid-template-columns:minmax(0,1.8fr) minmax(15rem,1fr);align-items:start;gap:1rem;margin-block:1.2rem}
.buy-card{background:#fff;border:1px solid #d9d8d2;border-radius:1rem;padding:1rem;min-width:0}
.buy-summary h2{margin-top:0;font-size:1.1rem}
.buy-summary button:not(.secondary){width:100%}
.buy-summary #cart-total,#shipping-total{font-size:1.12rem;font-weight:bold}
#shipping-method,#shipping-city{display:block;width:100%;margin-block:.35rem .7rem;font:inherit;padding:.45rem;border:1px solid #6b7165;border-radius:.5rem;background:#fff}
#cart-lines,#guest-history-list{list-style:none;padding:0;margin:0 0 .85rem}
.cart-variant-link{display:inline-block;margin-inline-start:.55rem;text-underline-offset:.16em}
.cart-item{padding:.75rem 0;display:grid;gap:.35rem;overflow-wrap:anywhere}
.cart-item+.cart-item{border-block-start:1px solid #d9d8d2}
.cart-quantity{display:flex;align-items:center;gap:.45rem;flex-wrap:wrap}
.cart-quantity button{margin:0;min-width:44px}
#guest-history-list details{padding:.9rem;background:#fff;border:1px solid #d9d8d2;border-radius:.8rem}
#guest-history-list summary{cursor:pointer;font-weight:bold}
#guest-history-list bdi{overflow-wrap:anywhere}
.order-tracking{display:grid;grid-template-columns:repeat(auto-fit,minmax(7rem,1fr));gap:.45rem;padding:0;list-style:none}
.order-tracking li{border:1px solid #d5dad5;border-radius:.5rem;padding:.4rem .55rem}
.order-tracking li[aria-current]{background:#e5eee7;font-weight:bold;border-color:#567462}
.order-tracking li[data-done]::before{content:"✓ ";color:#25603c}
.preview-note{color:#535853;font-size:.9rem;border-block-start:1px solid #ddd;padding-block-start:.55rem}
@media(max-width:700px){.buy-layout{grid-template-columns:minmax(0,1fr)}.shop-header{padding:.7rem}.shop-header nav{gap:.4rem}}
#cart-action-total{display:none}
@media(max-width:540px){
  [data-stage="cart"] .buy-layout{padding-bottom:5.2rem}
  [data-stage="cart"] .cart-action{position:fixed;inset:auto 0 0;z-index:5;display:flex;align-items:center;justify-content:space-between;gap:.45rem;background:#fffefa;border-top:1px solid #d6cec0;padding:.6rem 1rem calc(.5rem + env(safe-area-inset-bottom))}
  #cart-action-total{display:block;color:#23372e;font-weight:650;font-size:.88rem;min-width:0;overflow-wrap:anywhere}
  .buy-summary #cart-pay{width:auto;min-width:6.25rem;margin:0}
}

/* Shared UI primitives; retain theme-specific presentation and the existing purchase flow. */
:root{color-scheme:light;--surface:#fffefa;--focus:#2563eb;--border:#b8c2bd;--muted:#4b5a53}
body{line-height:1.75}button,input,select,textarea{font:inherit}
button,select,input:not([type="checkbox"]):not([type="radio"]){min-block-size:44px}
button{white-space:normal;text-wrap:wrap;font-weight:700}
button:disabled{opacity:.62;cursor:not-allowed}
a{text-underline-offset:.2em}
:where(a,button,input,select,textarea,summary):focus-visible{outline:3px solid var(--focus);outline-offset:3px}
summary{cursor:pointer;min-block-size:44px;align-content:center}
.skip-link{position:absolute;inset-block-start:.5rem;inset-inline-start:1rem;padding:.5rem 1rem;background:#fff;color:#203e31!important;border-radius:.5rem;z-index:10}
.skip-link:not(:focus){clip-path:inset(50%);width:1px;height:1px;overflow:hidden;padding:0}
.shop-header nav a,.catalog-pages a{min-block-size:44px;display:inline-flex;align-items:center}
.catalog-pages a{border:1px solid currentColor;border-radius:.55rem;padding:.35rem .8rem}
.catalog-pages{align-items:center}
.product-card{padding:0 0 1rem;overflow:hidden;min-width:0;display:flex;flex-direction:column;gap:.45rem}
.product-card h2 a{display:grid;gap:.65rem;text-decoration:none}
.product-card h2 a:hover span:last-child{text-decoration:underline}
.product-card h2 a>span:last-child,.product-card>p{margin:0;padding-inline:1rem}
.product-cover,.product-cover-empty{inline-size:100%;aspect-ratio:4/3;display:block;object-fit:contain;background:#f1f3f2}
.product-cover-empty{display:grid;place-items:center;color:#4b5a53;font-size:.88rem;font-weight:400}
.product-card .price{font-size:1.15rem}
.product-description{white-space:pre-wrap;overflow-wrap:anywhere}
.product-card .product-description{font-size:.92rem;color:var(--muted);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.product-detail{margin-inline:auto}
.product-detail .gallery{margin-block:1.2rem}
.product-detail .gallery img{max-block-size:26rem;object-fit:contain;background:#f1f3f2}
#checkout-timer{font-weight:700;background:#fff0d9;color:#75450c;padding:.6rem .8rem;border-radius:.6rem;font-variant-numeric:tabular-nums}
[role="alert"]{background:#ffebe7;color:#842619;border:1px solid #dca69e;padding:.6rem .8rem;border-radius:.5rem}
@media(min-width:701px){.buy-summary{position:sticky;top:1rem}}
@media(max-width:540px){main{padding:1rem}.grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:.65rem}.product-card h2{font-size:1rem}.product-card .price{font-size:1rem}.product-card h2 a>span:last-child,.product-card>p{padding-inline:.65rem}.shop-header nav a{padding:.35rem .6rem}}
@media(min-width:800px){
 .theme-electronics .grid{grid-template-columns:repeat(3,minmax(0,1fr))}
 .theme-minimal .grid{grid-template-columns:repeat(2,minmax(0,1fr));max-width:56rem;margin-inline:auto}
 .theme-minimal .product-cover,.theme-minimal .product-cover-empty{aspect-ratio:3/2}
}
@media(max-width:320px){.grid{grid-template-columns:1fr}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{scroll-behavior:auto!important;transition:none!important}}
`;
