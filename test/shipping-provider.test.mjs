import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { application } from '../src/server.mjs';
import { localShippingProvider, shippingProviderVersion } from '../src/shipping-provider.mjs';
import { digest, token } from '../src/security.mjs';

test('shipment port is disabled by default and exposes only the local simulation',async()=>{
 const orderId=randomUUID(), scope={tenant:randomUUID(),store:randomUUID(),actor:randomUUID()};
 const guest=token(), shop='fixture-shop';
 const items=[{product:'test-item',quantity:1,expectedCashIrr:'123450'}];
 const quoted={method:'seller_delivery',cashIrr:'490000',city:'tehran'};
 const tracking={status:'ready_pickup',simulation:true,fulfillmentMethod:'pickup'};
 const calls=[];
 const pool={
  async query(sql,args){
   calls.push({sql,args});
   if(sql.includes('public_weighted_shipping'))return {rows:[{result:quoted}]};
   if(sql.includes('guest_local_tracking'))return {rows:[{data:tracking}]};
   assert.fail('Unexpected database query');
  }
 };
 assert.equal(localShippingProvider(pool),null);
 assert.equal(localShippingProvider(pool,{enabled:'1'}),null);
 const provider=localShippingProvider(pool,{enabled:true});
 assert.equal(provider.mode,'simulation');
 assert.equal(provider.id,'local-simulation');
 assert.equal(provider.version,shippingProviderVersion);
 assert.equal(provider.capabilities.realShipment,false);
 assert.equal(Object.isFrozen(provider.capabilities),true);
 assert.deepEqual(await provider.quote({shop,items,city:'tehran'}),quoted);
 assert.deepEqual(await provider.track({shop,guest,orderId}),tracking);
 assert.deepEqual(calls.map(x=>x.args),[[shop,'tehran',JSON.stringify(items)],[shop,digest(guest),orderId]]);
 await assert.rejects(provider.recordFulfillment({scope,orderId,expectedStep:3}),{status:422});
 assert.equal(calls.length,2);

 const forbidden=()=>{assert.fail('Disabled shipping must not visit the database');};
 const server=application({query:forbidden,connect:forbidden});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 try{
  const addr='http://127.0.0.1:'+server.address().port;
  const quote=await fetch(addr+'/api/local-checkout/'+shop+'/shipping-quote',{method:'POST',
   headers:{Origin:addr,'Content-Type':'application/json'},body:JSON.stringify({items,city:'tehran'})});
  assert.equal(quote.status,404);
  const read=await fetch(addr+'/api/local-checkout/'+shop+'/orders/'+orderId+'/tracking',{headers:{'X-Guest-Token':guest}});
  assert.equal(read.status,404);
  const record=await fetch(addr+'/api/tenants/'+scope.tenant+'/stores/'+scope.store+'/local-orders/'+orderId+'/simulation',{
   method:'POST',headers:{Origin:addr,'Content-Type':'application/json'},body:JSON.stringify({expectedStep:1})});
  assert.equal(record.status,404);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
