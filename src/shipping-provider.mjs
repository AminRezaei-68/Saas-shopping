import { quoteWeightedShipping } from './checkout.mjs';
import { guestLocalTracking, simulateLocalFulfillment } from './local-orders.mjs';

export const shippingProviderVersion=1;

/**
 * Application port for delivery estimates, fulfillment updates and tracking.
 * V1 is restricted to local simulation: the old checkout DTOs remain unchanged.
 * The order ID is not a credential. Supply server-derived staff scope or the
 * checkout guest token as appropriate; the underlying PostgreSQL scopes enforce it.
 */
export function localShippingProvider(pool,{enabled=false}={}){
 if(enabled!==true)return null;
 return Object.freeze({
  id:'local-simulation',
  version:shippingProviderVersion,
  mode:'simulation',
  capabilities:Object.freeze({weightedQuote:true,recordFulfillment:true,readTracking:true,realShipment:false}),
  quote({shop,items,city}){
   return quoteWeightedShipping(pool,shop,{items,city});
  },
  recordFulfillment({scope,orderId,expectedStep}){
   return simulateLocalFulfillment(pool,scope,orderId,expectedStep);
  },
  track({shop,guest,orderId}){
   return guestLocalTracking(pool,shop,guest,orderId);
  }
 });
}
