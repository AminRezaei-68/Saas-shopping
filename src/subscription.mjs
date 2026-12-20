import { transaction } from './db.mjs';

export async function subscriptionOverview(pool,{actor,tenant}){
 return transaction(pool,{actor,tenant},async(c)=>{
  const allowed=(await c.query("SELECT commerce.can_access($1,NULL,ARRAY['owner','manager']) AS allowed",[tenant])).rows[0].allowed;
  if(!allowed)return null;
  const {rows:[current]}=await c.query(`
   SELECT CASE WHEN p.ends_at>now() THEN CASE WHEN p.kind='trial' THEN 'trial' ELSE 'active' END
               WHEN x.period_id IS NOT NULL THEN 'cancelled'
               WHEN p.grace_ends_at>now() THEN 'grace'
               ELSE 'expired' END AS status,
     p.kind,p.starts_at,p.ends_at,p.grace_ends_at,(x.period_id IS NOT NULL) AS ends_without_grace,
     v.code,v.version,v.title,v.cadence,v.price_irr,
     v.product_limit,v.storage_limit_bytes,v.staff_limit,v.store_limit,v.entitlements
   FROM commerce.subscription_periods p
   JOIN commerce.subscription_plan_versions v ON v.id=p.plan_id
   LEFT JOIN commerce.subscription_cancellations x ON x.period_id=p.id
   WHERE p.tenant_id=$1 AND p.starts_at<=now()
   ORDER BY p.starts_at DESC LIMIT 1`,[tenant]);
  const {rows:[next]}=await c.query(`
   SELECT p.starts_at,v.title,v.code,v.version
   FROM commerce.subscription_periods p JOIN commerce.subscription_plan_versions v ON v.id=p.plan_id
   WHERE p.tenant_id=$1 AND p.starts_at>now()
   ORDER BY p.starts_at LIMIT 1`,[tenant]);
  const usage=current?(await c.query(`SELECT
   (SELECT count(*)::text FROM commerce.offers WHERE tenant_id=$1 AND state IN ('draft','published')) AS products,
   (SELECT count(*)::text FROM commerce.stores WHERE tenant_id=$1) AS stores, staff, storage_bytes
   FROM commerce.subscription_capacity($1)`,[tenant])).rows[0]:null;
  return {state:current?.status??(next?'scheduled':'not_configured'), current:current??null,next:next??null,usage,
   billing:'not_connected',limitsEnforced:false};
 });
}
