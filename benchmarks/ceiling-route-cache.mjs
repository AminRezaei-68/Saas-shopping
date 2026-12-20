import { performance } from 'node:perf_hooks';

export function ceilingRouteCache({ttlMs=4000,capacity=128,now=()=>performance.now()}={}){
 if(!Number.isSafeInteger(capacity)||capacity<1||!Number.isSafeInteger(ttlMs)||ttlMs<1)
  throw new TypeError('Invalid route cache bounds');
 const entries=new Map();
 let probes=0,hits=0,coalesced=0,fallbacks=0;
 return {
  async many(store,ceiling,probe){
   const key=JSON.stringify([store,String(ceiling)]),old=entries.get(key);
   if(old?.pending){coalesced++;return old.pending;}
   if(old&&old.expires>now()){hits++;return old.value;}
   if(old)entries.delete(key);
   if(entries.size>=capacity){
    const evict=[...entries].find(([,candidate])=>!candidate.pending);
    if(!evict){fallbacks++;return true;}
    entries.delete(evict[0]);
   }
   probes++;
   const entry={pending:null};
   entry.pending=Promise.resolve().then(probe).then(value=>{
    if(typeof value!=='boolean')throw new Error('Unsupported route decision');
    entry.value=value;
    entry.expires=now()+ttlMs;
    entry.pending=null;
    return value;
   }).catch(()=>{
    if(entries.get(key)===entry)entries.delete(key);
    fallbacks++;
    return true;
   });
   entries.set(key,entry);
   return entry.pending;
  },
  clear(){entries.clear();},
  stats(){return {probes,hits,coalesced,fallbacks,entries:entries.size};}
 };
}
