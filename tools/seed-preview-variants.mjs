import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { poolFromEnv,transaction } from '../src/db.mjs';
import { searchText } from '../src/catalog.mjs';
if(process.env.COMMERCE_PREVIEW_DEMO!=='1'||process.env.PGDATABASE!=='commerce_preview'||
 process.env.PGHOST!==resolve('.local/preview/socket'))throw new Error('Variant seed is only for the isolated demo preview');
const pool=poolFromEnv();
try{
 await transaction(pool,null,async c=>{
  const shop=(await c.query("SELECT id,tenant_id FROM commerce.stores WHERE slug='demo-sarv'")).rows[0];
  if(!shop)return;
  // Do not touch a tenant that already has any scheduled or historical subscription.
  await c.query(`WITH demo_plan AS (
    INSERT INTO commerce.subscription_plan_versions(id,code,version,title,cadence,price_irr,product_limit,storage_limit_bytes,staff_limit,store_limit)
    SELECT gen_random_uuid(),'local_preview',1,'پلن رایگان نمونه','month',0,50,52428800,5,2
    WHERE NOT EXISTS(SELECT 1 FROM commerce.subscription_periods WHERE tenant_id=$1)
    ON CONFLICT(code,version) DO NOTHING RETURNING id
   )
   INSERT INTO commerce.subscription_periods(id,tenant_id,plan_id,kind,starts_at,ends_at,grace_ends_at)
   SELECT gen_random_uuid(),$1,p.id,'trial',now(),now()+interval '30 days',now()+interval '30 days'
   FROM demo_plan p`,[shop.tenant_id]);
  await c.query(`INSERT INTO commerce.local_shipping_methods(tenant_id,store_id,method,cash_irr,coverage)
   VALUES($1,$2,'pickup',0,NULL),($1,$2,'seller_delivery',450000,ARRAY['tehran','karaj']) ON CONFLICT DO NOTHING`,[shop.tenant_id,shop.id]);

  await c.query(`UPDATE commerce.local_shipping_methods m SET coverage=ARRAY['tehran','karaj'],revision=gen_random_uuid()
   WHERE m.tenant_id=$1 AND m.store_id=$2 AND m.method='seller_delivery' AND m.enabled
    AND m.cash_irr=450000 AND m.coverage IS NULL
    AND NOT EXISTS(SELECT 1 FROM commerce.audit_events a WHERE a.tenant_id=m.tenant_id AND a.store_id=m.store_id AND a.kind='shipping.seller_delivery.updated')`,[shop.tenant_id,shop.id]);
  await c.query(`UPDATE commerce.local_shipping_methods m SET city_rates='{"karaj":"650000"}',revision=gen_random_uuid()
   WHERE m.tenant_id=$1 AND m.store_id=$2 AND m.method='seller_delivery' AND m.enabled
    AND m.cash_irr=450000 AND m.coverage=ARRAY['tehran','karaj'] AND m.city_rates='{}'::jsonb
    AND NOT EXISTS(SELECT 1 FROM commerce.audit_events a WHERE a.tenant_id=m.tenant_id AND a.store_id=m.store_id AND a.kind='shipping.seller_delivery.updated')`,[shop.tenant_id,shop.id]);
  await c.query(`UPDATE commerce.local_shipping_methods m SET free_above_irr=25000000,revision=gen_random_uuid()
   WHERE m.tenant_id=$1 AND m.store_id=$2 AND m.method='seller_delivery' AND m.enabled
    AND m.cash_irr=450000 AND m.coverage=ARRAY['tehran','karaj'] AND m.city_rates='{"karaj":"650000"}'::jsonb
    AND m.free_above_irr IS NULL
    AND NOT EXISTS(SELECT 1 FROM commerce.audit_events a WHERE a.tenant_id=m.tenant_id AND a.store_id=m.store_id AND a.kind='shipping.seller_delivery.updated')`,[shop.tenant_id,shop.id]);
  await c.query(`UPDATE commerce.local_shipping_methods m SET weight_per_kg_irr=20000,revision=gen_random_uuid()
   WHERE m.tenant_id=$1 AND m.store_id=$2 AND m.method='seller_delivery' AND m.enabled
    AND m.cash_irr=450000 AND m.coverage=ARRAY['tehran','karaj'] AND m.city_rates='{"karaj":"650000"}'::jsonb
    AND m.free_above_irr=25000000 AND m.weight_per_kg_irr IS NULL
    AND NOT EXISTS(SELECT 1 FROM commerce.audit_events a WHERE a.tenant_id=m.tenant_id AND a.store_id=m.store_id AND a.kind='shipping.seller_delivery.updated')`,[shop.tenant_id,shop.id]);
  await c.query(`UPDATE commerce.local_shipping_methods m SET eta_min_days=2,eta_max_days=4,revision=gen_random_uuid()
   WHERE m.tenant_id=$1 AND m.store_id=$2 AND m.method='seller_delivery' AND m.enabled
    AND m.cash_irr=450000 AND m.coverage=ARRAY['tehran','karaj'] AND m.weight_per_kg_irr=20000
    AND m.eta_min_days IS NULL
    AND NOT EXISTS(SELECT 1 FROM commerce.audit_events a WHERE a.tenant_id=m.tenant_id AND a.store_id=m.store_id AND a.kind='shipping.seller_delivery.updated')`,[shop.tenant_id,shop.id]);
  const offer=randomUUID(),title='کتری آزمایشی دورنگ';
  const result=await c.query("INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,description,state) VALUES($1,$2,$3,'preview-two-colors',$4,$5,'نمونهٔ محلی برای آزمون سبد. قیمت و موجودی واقعی نیست.','published') ON CONFLICT(tenant_id,store_id,slug) DO NOTHING",[offer,shop.tenant_id,shop.id,title,searchText(title)]);
  if(!result.rowCount){
   await c.query(`INSERT INTO commerce.local_sku_package_weights(tenant_id,store_id,sku_id,weight_g,revision)
    SELECT k.tenant_id,k.store_id,k.id,CASE WHEN k.code='PREVIEW-COLOR-CREAM' THEN 1250 ELSE 1400 END,gen_random_uuid()
    FROM commerce.skus k JOIN commerce.offers o ON o.id=k.offer_id AND o.tenant_id=k.tenant_id AND o.store_id=k.store_id
    WHERE k.tenant_id=$1 AND k.store_id=$2 AND o.slug='preview-two-colors' AND k.code IN ('PREVIEW-COLOR-CREAM','PREVIEW-COLOR-BLUE')
    ON CONFLICT DO NOTHING`,[shop.tenant_id,shop.id]);
   return;
  }
  for(const [code,label,price] of [['PREVIEW-COLOR-CREAM','کرم','12500000'],['PREVIEW-COLOR-BLUE','آبی','13600005']]){
   const sku=randomUUID();
   await c.query('INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr) VALUES($1,$2,$3,$4,$5,$6,$7)',[sku,shop.tenant_id,shop.id,offer,code,label,price]);
   await c.query('INSERT INTO commerce.stock_balances(tenant_id,store_id,sku_id,on_hand) VALUES($1,$2,$3,30)',[shop.tenant_id,shop.id,sku]);
   await c.query('INSERT INTO commerce.local_sku_package_weights(tenant_id,store_id,sku_id,weight_g,revision) VALUES($1,$2,$3,$4,gen_random_uuid())',
    [shop.tenant_id,shop.id,sku,code==='PREVIEW-COLOR-CREAM'?1250:1400]);
  }
 });
}finally{await pool.end();}
