import assert from 'node:assert/strict';
import test from 'node:test';
import { ceilingRouteCache } from './ceiling-route-cache.mjs';

test('route hints coalesce requests and separate store and ceiling',async()=>{
 let time=0,count=0;
 const cache=ceilingRouteCache({ttlMs:100,capacity:4,now:()=>time});
 let finish;
 const live=()=>{count++;return new Promise(resolve=>{finish=resolve;});};
 const a=cache.many('shop-a','1',live),b=cache.many('shop-a','1',live);
 await Promise.resolve();
 assert.equal(count,1);
 finish(false);
 assert.deepEqual(await Promise.all([a,b]),[false,false]);
 assert.equal(await cache.many('shop-b','1',async()=>true),true);
 assert.equal(await cache.many('shop-a','2',async()=>true),true);
 assert.equal(await cache.many('shop-a','1',async()=>true),false);
 time=101;
 assert.equal(await cache.many('shop-a','1',async()=>true),true);
 assert.equal(cache.stats().probes,4);
 assert.equal(cache.stats().coalesced,1);
});

test('overload and failed probes use the ordinary route and do not cache failures',async()=>{
 const cache=ceilingRouteCache({capacity:1});
 let finish;
 const pending=cache.many('shop-a','1',()=>new Promise(resolve=>{finish=resolve;}));
 assert.equal(await cache.many('shop-b','1',()=>{throw new Error('must not probe');}),true);
 finish(false);assert.equal(await pending,false);
 assert.equal(await cache.many('shop-b','1',async()=>{throw new Error('temporary');}),true);
 assert.equal(await cache.many('shop-b','1',async()=>false),false);
 assert.equal(cache.stats().fallbacks,2);
});
