import { transaction } from './db.mjs';
import { csvCell } from './catalog-export.mjs';
export class ReportError extends Error{constructor(status,code){super(code);this.code=code;this.status=status;}}
export async function overview(pool,{actor,tenant,store}){
 return transaction(pool,{actor,tenant,store},async(c)=>{
  const {rows:[access]}=await c.query(`
   SELECT commerce.can_access(tenant_id,id,ARRAY['owner','manager']) AS can_export_catalog
   FROM commerce.stores WHERE tenant_id=$1 AND id=$2
     AND commerce.can_access(tenant_id,id,ARRAY['owner','manager','sales','finance'])
  `,[tenant,store]);
  if(!access)throw new ReportError(404,'missing');
  const {can_export_catalog}=access;
  const inventory=(await c.query(`
   SELECT count(*)::text sku_count,COALESCE(sum(b.on_hand),0)::text on_hand,COALESCE(sum(b.reserved),0)::text reserved,
          COALESCE(sum(b.on_hand-b.reserved),0)::text available,
          COALESCE(sum(b.on_hand::numeric*k.cash_irr),0)::text catalog_valuation_irr
   FROM commerce.stock_balances b JOIN commerce.skus k ON k.tenant_id=b.tenant_id AND k.store_id=b.store_id AND k.id=b.sku_id
   WHERE b.tenant_id=$1 AND b.store_id=$2`,[tenant,store])).rows[0];
  const drafts=(await c.query(`
   SELECT count(*)::text created,
      count(*) FILTER(WHERE state='held' AND expires_at>now())::text open,
      count(*) FILTER(WHERE state='expired' OR expires_at<=now())::text expired
   FROM commerce.checkout_drafts WHERE tenant_id=$1 AND store_id=$2`,[tenant,store])).rows[0];
  const daily=(await c.query(`
   WITH days AS (
    SELECT (now() AT TIME ZONE 'Asia/Tehran')::date - n AS date FROM generate_series(0,6) n
   ), counts AS (
    SELECT (created_at AT TIME ZONE 'Asia/Tehran')::date AS date,count(*) AS reservations
    FROM commerce.checkout_drafts WHERE tenant_id=$1 AND store_id=$2
      AND created_at>=(((now() AT TIME ZONE 'Asia/Tehran')::date-6)::timestamp AT TIME ZONE 'Asia/Tehran')
    GROUP BY 1
   ) SELECT to_char(days.date,'YYYY-MM-DD') AS day,COALESCE(counts.reservations,0)::text reservations
   FROM days LEFT JOIN counts USING(date) ORDER BY days.date`,[tenant,store])).rows;
  const orders=(await c.query(`
   SELECT count(*)::text total,
    (count(*) FILTER(WHERE cancelled_at IS NOT NULL))::text cancelled,
    (count(*) FILTER(WHERE cancelled_at IS NULL AND hold_expires_at<=now()))::text expired,
    (count(*) FILTER(WHERE cancelled_at IS NULL AND hold_expires_at>now()))::text open
   FROM commerce.local_orders WHERE tenant_id=$1 AND store_id=$2`,[tenant,store])).rows[0];
  const simulation=(await c.query(`
   WITH steps AS (SELECT max(e.step) AS step,o.fulfillment_method FROM commerce.local_fulfillment_events e
    JOIN commerce.local_orders o ON o.tenant_id=e.tenant_id AND o.store_id=e.store_id AND o.id=e.order_id
    WHERE e.tenant_id=$1 AND e.store_id=$2 GROUP BY e.order_id,o.fulfillment_method)
   SELECT (count(*) FILTER(WHERE step=1))::text packed,
    (count(*) FILTER(WHERE step=2 AND fulfillment_method IS DISTINCT FROM 'pickup'))::text shipped,
    (count(*) FILTER(WHERE step=3 AND fulfillment_method IS DISTINCT FROM 'pickup'))::text delivered,
    (count(*) FILTER(WHERE step=2 AND fulfillment_method='pickup'))::text pickup_ready,
    (count(*) FILTER(WHERE step=3 AND fulfillment_method='pickup'))::text picked_up FROM steps`,[tenant,store])).rows[0];
  const levels=(await c.query(`
   SELECT (count(*) FILTER(WHERE b.on_hand-b.reserved=0))::text empty,
    (count(*) FILTER(WHERE b.on_hand-b.reserved>0))::text low
   ${alertSource}`,[tenant,store])).rows[0];
  // The return queue is visible to the same owner/manager roles as catalog export.
  // Never infer zero from rows hidden by RLS for a sales or finance user.
  const returns=can_export_catalog?(await c.query(`
   SELECT (count(*) FILTER(WHERE r.decision IS NULL))::text awaiting_decision,
    (count(*) FILTER(WHERE r.decision='approved' AND e.return_id IS NULL))::text awaiting_receipt,
    (count(*) FILTER(WHERE e.return_id IS NOT NULL))::text received_simulated,
    (count(*) FILTER(WHERE r.decision='declined'))::text declined
   FROM commerce.local_returns r LEFT JOIN commerce.local_return_receipts e
    ON e.tenant_id=r.tenant_id AND e.store_id=r.store_id AND e.return_id=r.id
   WHERE r.tenant_id=$1 AND r.store_id=$2`,[tenant,store])).rows[0]:null;
  return {inventory,drafts,daily,operations:{orders,simulation,levels,returns,lowStockThreshold:3},canExportCatalog:can_export_catalog,sales:{status:'not_connected',grossIrr:null,netIrr:null,collectedIrr:null},timezone:'Asia/Tehran'};
 });
}

// Summary, printable report, alert list and export share the same eligibility rule.
// Do not filter the warehouse totals: archived products can still have physical stock.
const alertSource=`
    FROM commerce.stock_balances b
    JOIN commerce.skus k ON k.tenant_id=b.tenant_id AND k.store_id=b.store_id AND k.id=b.sku_id
    JOIN commerce.offers o ON o.tenant_id=k.tenant_id AND o.store_id=k.store_id AND o.id=k.offer_id
    WHERE b.tenant_id=$1 AND b.store_id=$2 AND k.active AND o.state<>'archived'
      AND b.on_hand-b.reserved BETWEEN 0 AND 3`;

async function requireManager(c,args){
 const {rows:[store]}=await c.query(`SELECT 1 FROM commerce.stores WHERE tenant_id=$1 AND id=$2
  AND commerce.can_access(tenant_id,id,ARRAY['owner','manager'])`,args);
 if(!store)throw new ReportError(404,'missing');
}

// One statement = one snapshot. A cart hold is not an order and an order is not a payment.
// Count past registrations even if the hold subsequently expired; remove cancelled orders.
export async function orderActivity(pool,scope,days){
 return transaction(pool,scope,async(c)=>{
  const args=[scope.tenant,scope.store];
  await requireManager(c,args);
  if(!['1','7','30'].includes(days))throw new ReportError(422,'invalid');
  const {rows:[result]}=await c.query(`
   WITH period AS (
    SELECT (now() AT TIME ZONE 'Asia/Tehran')::date AS today,now() AS as_of
   ), placed AS MATERIALIZED (
    SELECT (o.created_at AT TIME ZONE 'Asia/Tehran')::date AS day,o.item_snapshot,o.cancelled_at
    FROM commerce.local_orders o CROSS JOIN period p
    WHERE o.tenant_id=$1 AND o.store_id=$2
     AND o.created_at>=((p.today-($3::int-1))::timestamp AT TIME ZONE 'Asia/Tehran')
     AND o.created_at<p.as_of
   ), counts AS (
    SELECT day,count(*) FILTER(WHERE cancelled_at IS NULL) AS orders FROM placed GROUP BY day
   ), calendar AS (
    SELECT today-n AS day FROM period CROSS JOIN generate_series(0,$3::int-1) n
   ), demand AS (
    SELECT line->>'product' AS slug,sum((line->>'quantity')::int) AS units
    FROM placed CROSS JOIN LATERAL jsonb_array_elements(item_snapshot) AS items(line)
    WHERE cancelled_at IS NULL GROUP BY 1
   ), products AS (
    SELECT o.title,o.slug,COALESCE(d.units,0) AS units
    FROM commerce.offers o LEFT JOIN demand d ON d.slug=o.slug
    WHERE o.tenant_id=$1 AND o.store_id=$2 AND o.state='published'
     AND EXISTS (SELECT 1 FROM commerce.skus k WHERE k.tenant_id=o.tenant_id AND k.store_id=o.store_id
      AND k.offer_id=o.id AND k.active)
   ), leaders AS (
    SELECT title,slug,units FROM products WHERE units>0 ORDER BY units DESC,slug LIMIT 5
   ), quiet AS (
    SELECT title,slug,units FROM products WHERE units>0 ORDER BY units,slug LIMIT 5
   )
   SELECT (SELECT count(*)::text FROM placed WHERE cancelled_at IS NULL) AS orders,
    (SELECT count(*)::text FROM placed WHERE cancelled_at IS NOT NULL) AS cancelled,
    (SELECT COALESCE(sum(units),0)::text FROM demand) AS units,
    (SELECT count(*)::text FROM products WHERE units=0) AS "withoutOrders",
    (SELECT jsonb_agg(jsonb_build_object('day',to_char(day,'YYYY-MM-DD'),'orders',COALESCE(orders,0)::text)
      ORDER BY day) FROM calendar LEFT JOIN counts USING(day)) AS daily,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('title',title,'slug',slug,'units',units::text)
      ORDER BY units DESC,slug) FROM leaders),'[]'::jsonb) AS most,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('title',title,'slug',slug,'units',units::text)
      ORDER BY units,slug) FROM quiet),'[]'::jsonb) AS least
  `,[...args,Number(days)]);
  return {days:Number(days),timezone:'Asia/Tehran',source:'local_unpaid_orders',...result};
 });
}

export async function stockAlerts(pool,scope,filter,page,exportCsv=false){
 return transaction(pool,scope,async(c)=>{
  const args=[scope.tenant,scope.store];
  await requireManager(c,args);
  if(!['all','empty','low'].includes(filter)||!/^[1-9][0-9]{0,4}$/.test(page))throw new ReportError(422,'invalid');
  const size=exportCsv?2001:25;
  const {rows:[result]}=await c.query(`
   WITH stock AS MATERIALIZED (
    SELECT o.title,k.label,k.code,b.on_hand::text AS stock,b.reserved::text AS "reservedStock",
     (b.on_hand-b.reserved)::text AS "availableStock",b.on_hand-b.reserved AS free,k.id
    ${alertSource}
   ), matches AS (
    SELECT * FROM stock WHERE CASE $3 WHEN 'empty' THEN free=0 WHEN 'low' THEN free>0 ELSE true END
   ), shown AS (
    SELECT * FROM matches ORDER BY free,title,label,id LIMIT $4 OFFSET $5
   )
   SELECT (SELECT count(*)::text FROM matches) AS total,
    COALESCE((SELECT jsonb_agg(to_jsonb(shown)-'id'-'free' ORDER BY free,title,label,id) FROM shown),'[]'::jsonb) AS items
  `,[...args,filter,size,(Number(page)-1)*size]);
  if(exportCsv){
   if(BigInt(result.total)>2000n)throw new ReportError(409,'export_limit');
   const keys=['title','label','code','stock','reservedStock','availableStock'];
   const header=['title','variant','sku','stock','reserved_stock','available_stock'];
   return '\ufeff'+[header.join(','),...result.items.map(row=>keys.map(key=>csvCell(row[key])).join(','))].join('\r\n')+'\r\n';
  }
  return {filter,page:Number(page),pageSize:size,...result};
 });
}

const fa=new Intl.NumberFormat('fa-IR');
function operationSections(x){
 const r=x.operations.returns;
 return [
  ['سفارش‌های آزمایشی بدون پرداخت',[['همه',x.operations.orders.total],['رزرو فعال',x.operations.orders.open],['منقضی',x.operations.orders.expired],['لغوشده',x.operations.orders.cancelled]]],
  ['آخرین مرحلهٔ ثبت‌شدهٔ تمرین',[['آماده‌سازی',x.operations.simulation.packed],['ارسال شبیه‌سازی‌شده',x.operations.simulation.shipped],['تحویل مرسولهٔ شبیه‌سازی‌شده',x.operations.simulation.delivered],['آمادهٔ تحویل حضوری',x.operations.simulation.pickup_ready],['تحویل حضوری شبیه‌سازی‌شده',x.operations.simulation.picked_up]]],
  ...(r?[['مرجوعی آزمایشی، بدون تغییر موجودی یا بازپرداخت',[
   ['در انتظار بررسی',r.awaiting_decision],['تأییدشده، در انتظار دریافت',r.awaiting_receipt],
   ['دریافت آزمایشی ثبت‌شده',r.received_simulated],['ردشده',r.declined]
  ]]]:[]),
  ['موجودی آزاد',[['گونه با موجودی آزاد صفر',x.operations.levels.empty],['گونه با موجودی آزاد ۱ تا ۳ واحد',x.operations.levels.low]]],
 ];
}
export function operationsCsv(snapshot){
 if(!snapshot.canExportCatalog)throw new ReportError(404,'missing');
 const sections=operationSections(snapshot);
 const rows=[
  ['بخش','شاخص','تاریخ میلادی تهران','مقدار','واحد','وضعیت'],
  ...sections.flatMap(([group,items],index)=>items.map(([label,count])=>
   [group,label,'',count,'تعداد',index===sections.length-1?'ثبت‌شده':'آزمایشی'])),
  ...snapshot.daily.map(({day,reservations})=>['رزروهای آزمایشی هفت روز اخیر','رزرو',day,reservations,'تعداد','آزمایشی']),
  ...[['فروش ناخالص',snapshot.sales.grossIrr],['فروش خالص',snapshot.sales.netIrr],['وجه وصولی',snapshot.sales.collectedIrr]]
   .map(([label,amount])=>['فروش و وجه وصولی',label,'',amount,'ریال',amount===null?'به منبع واقعی متصل نیست':'ثبت‌شده']),
 ];
 return '\ufeff'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';
}
export function operationsHtml(x){
 const rows=operationSections(x);
 return '<!doctype html><html dir="rtl" lang="fa"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
 '<title>گزارش عملیات فروشگاه</title><link rel="stylesheet" href="/assets/store.css"><main><h1>گزارش عملیات همین فروشگاه</h1><p>نسخهٔ قابل چاپ • بدون اطلاعات شخصی</p><div class="grid">'+
 rows.map(([title,values])=>'<article><h2>'+title+'</h2><dl>'+values.map(([k,v])=>'<dt>'+k+'</dt><dd>'+fa.format(BigInt(v))+'</dd>').join('')+'</dl></article>').join('')+
 '</div><p>فروش و وجه وصولی: به منبع واقعی متصل نیست. هیچ سفارش آزمایشی فروش نهایی محسوب نمی‌شود.</p></main></html>';
}
