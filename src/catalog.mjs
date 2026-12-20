import { randomUUID } from 'node:crypto';
import { transaction } from './db.mjs';
import { isTheme } from './themes.mjs';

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
const fail=(s,c)=>{throw new CatalogError(s,c);};
export async function listOffers(pool,scope){
 return transaction(pool,scope,async(c)=>{
  const allowed=await c.query('SELECT id FROM commerce.stores WHERE id=$1 AND tenant_id=$2',[scope.store,scope.tenant]);
  if(!allowed.rowCount)fail(404,'missing');
  return (await c.query('SELECT id,slug,title,description,state FROM commerce.offers WHERE tenant_id=$1 AND store_id=$2 ORDER BY created_at DESC,id LIMIT 100',[scope.tenant,scope.store])).rows;
 });
}
export function validateOffer(v){
 if(!v||typeof v!=='object'||!slugOk(v.slug)||!validLabel(v.title,160)||typeof v.description!=='string'||[...v.description].length>3000||
   !validLabel(v.sku,40)||!validLabel(v.variant,100)||!validPrice(v.cashIrr))fail(422,'invalid');
}
export async function insertDraft(c,scope,v){
 validateOffer(v);
 const offer=randomUUID(), sku=randomUUID();
 try{
  await c.query('INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,description) VALUES($1,$2,$3,$4,$5,$6,$7)',
   [offer,scope.tenant,scope.store,v.slug,v.title.trim(),searchText(v.title),v.description.trim()]);
  await c.query('INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr) VALUES($1,$2,$3,$4,$5,$6,$7)',
   [sku,scope.tenant,scope.store,offer,v.sku.trim(),v.variant.trim(),v.cashIrr]);
  await c.query('INSERT INTO commerce.stock_balances(tenant_id,store_id,sku_id) VALUES($1,$2,$3)',[scope.tenant,scope.store,sku]);
  return {id:offer,sku,state:'draft'};
 }catch(e){if(e.code==='42501'||e.code==='23503')fail(404,'missing');if(e.code==='23505')fail(409,'catalog_conflict');throw e;}
}
export async function createOffer(pool,scope,v){return transaction(pool,scope,c=>insertDraft(c,scope,v));}
const esc=(x)=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const fmt=new Intl.NumberFormat('fa-IR');
export function toman(irr){
 const amount=BigInt(irr), remainder=amount%10n;
 return fmt.format(amount/10n)+(remainder?'٫'+fmt.format(remainder):'')+' تومان';
}
function cartPanel(slug){
 return '<section class="local-cart" data-local-cart data-shop="'+esc(slug)+'" aria-labelledby="cart-heading"><h2 id="cart-heading">سبد آزمایشی همین فروشگاه</h2><p>رزرو سبد فقط کالاها را موقت نگه می‌دارد. پس از رزرو می‌توانی یک سفارش آزمایشی بدون پرداخت یا ارسال ثبت کنی.</p><ul id="cart-lines"></ul><p id="cart-total"></p><button id="cart-reserve" type="button" disabled>رزرو یک‌جای سبد</button><p id="cart-result" role="status" aria-live="polite"></p><button id="cart-order" type="button" hidden>ثبت سفارش آزمایشی</button><button id="cart-cancel-order" type="button" hidden>لغو سفارش آزمایشی</button><p id="cart-order-result" role="status" aria-live="polite"></p><details id="guest-order-history"><summary>سوابق سفارش آزمایشی همین نشست</summary><p>فقط سفارش‌های همین نشست مرورگر و همین فروشگاه دیده می‌شوند.</p><button id="guest-history-refresh" type="button">به‌روزرسانی سوابق</button><ul id="guest-history-list"></ul><p id="guest-history-status" role="status"></p></details></section>';
}
function shell(store,body,checkout=false){
 const preset=isTheme(store.preset)?store.preset:'general';
 return '<!doctype html><html dir="rtl" lang="fa"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+esc(store.label)+'</title><link href="/assets/store.css" rel="stylesheet">'+(checkout?'<script defer src="/assets/checkout.js"></script>':'')+'<body class="theme-'+preset+'"><header><a href="/shop/'+esc(store.slug)+'">'+esc(store.label)+'</a></header><main>'+body+(checkout?cartPanel(store.slug):'')+'</main><footer>نسخهٔ محلی فروشگاه‌ساز • خرید و پرداخت فعال نیست</footer></body></html>';
}
export async function storefront(pool,key,product,q='',localCheckout=false,media=false){
 const store=(await pool.query('SELECT * FROM commerce.public_store($1)',[key])).rows[0];
 if(!store)return null;
 Object.assign(store,(await pool.query('SELECT * FROM commerce.public_store_theme($1)',[key])).rows[0]??{});
 if(product){
  const item=(await pool.query('SELECT * FROM commerce.public_offer($1,$2)',[key,product])).rows[0];
  const images=item&&media?(await pool.query('SELECT * FROM commerce.public_images($1,$2)',[key,product])).rows:[];
  const gallery=images.length?'<div class="gallery">'+images.map(x=>'<img loading="lazy" alt="'+esc(x.caption||item.title)+'" src="/shop/'+esc(key)+'/products/'+esc(item.slug)+'/media/'+esc(x.id)+'">').join('')+'</div>':'';
  const local=item&&localCheckout?'<form data-local-checkout data-shop="'+esc(key)+'" data-product="'+esc(item.slug)+'" data-cash="'+esc(item.cash_irr)+'" data-title="'+esc(item.title)+'"><label for="draft-qty">تعداد</label><div><input id="draft-qty" name="qty" type="number" min="1" max="10" value="1" required><button>رزرو آزمایشی</button></div><button id="cart-add" type="button">افزودن / تغییر تعداد در سبد</button><p id="local-result" role="status" aria-live="polite"></p></form>':'';
  return item?shell(store,'<nav><a href="/shop/'+esc(key)+'">همه کالاها</a></nav><article><h1>'+esc(item.title)+'</h1><p class="price">'+toman(item.cash_irr)+'</p><p>'+esc(item.description)+'</p>'+gallery+local+'</article>',localCheckout):null;
 }
 const list=(await pool.query('SELECT * FROM commerce.public_list($1,$2)',[key,searchText(q)])).rows;
 return shell(store,'<section class="intro"><h1>'+esc(store.label)+'</h1><p>'+esc(store.headline||'کالاهای منتشرشدهٔ این فروشگاه')+'</p><form method="get"><label for="q">جست‌وجوی کالا</label><div><input id="q" name="q" maxlength="80" value="'+esc(q)+'"><button>جست‌وجو</button></div></form></section>'+
 (list.length?'<section class="grid" aria-label="کالاها">'+list.map(x=>'<article><h2><a href="/shop/'+esc(key)+'/products/'+esc(x.slug)+'">'+esc(x.title)+'</a></h2><p class="price">'+toman(x.cash_irr)+'</p><p>'+esc(x.description).slice(0,200).replace(/&[^;]*$/,'')+'</p></article>').join('')+'</section>':'<p role="status">کالایی برای نمایش پیدا نشد.</p>'),localCheckout);
}
export const css='*{box-sizing:border-box}body{margin:0;background:#f8f2e9;color:#292b26;font:16px/1.8 Tahoma,sans-serif}header,footer{padding:1rem clamp(1rem,6vw,5rem);background:#253b34;color:#fff}header a{color:inherit;font-weight:bold;text-decoration:none}main{max-width:70rem;margin:auto;padding:clamp(1rem,5vw,3rem);min-height:70vh}.intro{background:#e8e4d7;border-radius:1rem;padding:clamp(1rem,4vw,2rem);margin-bottom:1.5rem}h1{font-size:clamp(1.7rem,5vw,3rem);line-height:1.3;margin:0 0 .4rem}form div{display:flex;gap:.5rem}input,button{font:inherit;border:1px solid #6b7165;border-radius:.5rem;padding:.45rem .7rem}input{width:min(25rem,100%);min-width:0}button{background:#8c402c;color:white;text-wrap:nowrap}a{color:#67331c}a:focus-visible,button:focus-visible,input:focus-visible{outline:3px solid #295143;outline-offset:3px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr));gap:1rem}article{padding:1.2rem;border-radius:.8rem;background:#fffefa;border:1px solid #d6cec0;overflow-wrap:anywhere}article h2{margin:0;font-size:1.2rem}.price{color:#315747;font-weight:bold}nav{margin-bottom:1rem}.gallery{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr));gap:.75rem}.gallery img{display:block;width:100%;height:auto;border-radius:.6rem}';

export const themeCss='.local-cart{margin-top:2rem;padding:1rem;border:1px solid #6f766a;border-radius:.75rem}.local-cart li{margin-block:.5rem}.local-cart li button,#cart-add{margin-inline-start:.5rem;margin-block-start:.5rem}.local-cart button:disabled{opacity:.55} .theme-electronics{background:#edf4fa;color:#17283d}.theme-electronics .intro{background:#dbeafe;border-inline-start:5px solid #1d4ed8}.theme-electronics header,.theme-electronics footer{background:#142d4d;color:#fff}.theme-electronics button{background:#174399}.theme-electronics a:not(header a),.theme-electronics .price{color:#143f77}.theme-electronics article{border-color:#a8bed5;border-radius:.35rem}.theme-minimal{background:#faf9f6;color:#262324}.theme-minimal .intro{background:#f2eee9;border-radius:0;border-bottom:1px solid #65575a}.theme-minimal .grid{gap:1.75rem}.theme-minimal header,.theme-minimal footer{background:#392e31;color:#fff}.theme-minimal button{background:#5b3444}.theme-minimal a:not(header a),.theme-minimal .price{color:#652f48}.theme-minimal article{border-color:#cfc2bc;border-radius:.1rem}';
