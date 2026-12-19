import { transaction } from './db.mjs';
export class ReportError extends Error{constructor(status,code){super(code);this.code=code;this.status=status;}}
export async function overview(pool,{actor,tenant,store}){
 return transaction(pool,{actor,tenant,store},async(c)=>{
  const allowed=(await c.query("SELECT commerce.can_access($1,$2,ARRAY['owner','manager','sales','finance']) AS allowed",[tenant,store])).rows[0].allowed;
  if(!allowed)throw new ReportError(404,'missing');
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
  return {inventory,drafts,daily,sales:{status:'not_connected',grossIrr:null,netIrr:null,collectedIrr:null},timezone:'Asia/Tehran'};
 });
}
