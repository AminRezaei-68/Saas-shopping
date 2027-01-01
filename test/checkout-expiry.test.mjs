import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import test from 'node:test';
import { expirationWorker,expireLocalBatch } from '../src/checkout-expiry.mjs';

test('expiry waits for its only in-flight batch before shutdown and skips overlapping ticks',async t=>{
 t.mock.timers.enable({apis:['setInterval']});
 let calls=0;
 const batch=Promise.withResolvers();
 const stop=expirationWorker({query:()=>{calls++;return batch.promise;}});
 assert.equal(calls,1);
 t.mock.timers.tick(20_000);
 assert.equal(calls,1);
 let stopped=false;
 const drained=stop().then(()=>{stopped=true;});
 await flush();
 assert.equal(stopped,false);
 batch.resolve({rows:[{released:1}]});
 await drained;
 assert.equal(stopped,true);
 t.mock.timers.tick(30_000);
 assert.equal(calls,1);
 await stop();
});

test('expiry failure logs no query detail and the next interval still runs',async t=>{
 t.mock.timers.enable({apis:['setInterval']});
 let calls=0;
 const events=[];
 const stop=expirationWorker({query:async()=>{
  calls++;
  if(calls===1)throw new Error('private fixture');
  return {rows:[{released:0}]};
 }},line=>events.push(line));
 await flush();
 t.mock.timers.tick(10_000);
 await stop();
 assert.equal(calls,2);
 assert.deepEqual(events,[JSON.stringify({event:'checkout_expiry_failed'})]);
});

test('a refused context is distinct from zero due checkouts',async()=>{
 const session=released=>({query:async()=>({rows:[{released}]})});
 for(const count of [null,undefined,-1])await assert.rejects(expireLocalBatch(session(count)),/invalid_expiry_context/);
 for(const count of [0,1,'100'])assert.equal(await expireLocalBatch(session(count)),Number(count));
});
