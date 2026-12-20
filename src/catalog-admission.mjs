// Optional process-local admission for listing reads. Checkout and health never enter this queue.
export function catalogAdmission({activeLimit,waitingLimit,waitMs}){
 if(![activeLimit,waitingLimit,waitMs].every(Number.isSafeInteger)||activeLimit<1||waitingLimit<0||waitMs<1)
  throw new TypeError('Invalid catalog admission limits');
 let active=0;
 const queue=[];
 function acquired(){
  active++;
  let released=false;
  return ()=>{
   if(released)return;
   released=true;active--;
   const next=queue.shift();
   if(next)next.enter();
  };
 }
 return function take(response){
  if(response.destroyed)return Promise.resolve(null);
  if(active<activeLimit)return Promise.resolve(acquired());
  if(queue.length>=waitingLimit)return Promise.resolve(null);
  return new Promise(resolve=>{
   const waiter={enter:()=>done(acquired())};
   const cancel=()=>{
    const index=queue.indexOf(waiter);
    if(index!==-1)queue.splice(index,1);
    done(null);
   };
   const timer=setTimeout(cancel,waitMs);
   timer.unref();
   function done(release){
    clearTimeout(timer);
    response.off('close',cancel);
    resolve(release);
   }
   queue.push(waiter);
   response.once('close',cancel);
  });
 };
}
