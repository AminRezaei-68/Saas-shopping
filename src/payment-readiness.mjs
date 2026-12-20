import { transaction } from './db.mjs';

export function paymentReadiness(pool,{actor,tenant,store},{localCheckout=false}={}){
 return transaction(pool,{actor,tenant,store},async(c)=>{
  const {rows:[row]}=await c.query(`
   SELECT t.state='active' AS tenant_active,s.published,
    EXISTS(SELECT 1 FROM commerce.offers o JOIN commerce.skus k
     ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
     WHERE o.tenant_id=s.tenant_id AND o.store_id=s.id AND o.state='published' AND k.active) AS has_public_variant
   FROM commerce.stores s JOIN commerce.tenants t ON t.id=s.tenant_id
   WHERE s.tenant_id=$1 AND s.id=$2 AND commerce.can_access(s.tenant_id,s.id,ARRAY['owner','manager'])`,[tenant,store]);
  if(!row)return null;
  // This build has no payment credentials, live provider, or activation route.
  // Local catalog and checkout checks must never imply payment readiness.
  return {
   livePaymentsEnabled:false,liveState:'not_connected',
   local:{
    checkoutEnabled:localCheckout===true,
    storePublished:row.published&&row.tenant_active,
    hasPublishedVariant:row.has_public_variant
   },
   checks:{
    merchant:'not_configured',
    domainAndCallback:'not_verified',
    sandboxPayment:'not_tested',
    activation:'not_available'
   }
  };
 });
}
