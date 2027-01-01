// One statement: the guard and the sweep run on the same pooled connection.
// Only for the local checkout worker, not a replacement for database privileges.
const sweep=`SELECT CASE WHEN current_user = session_user
 AND session_user = 'commerce_expiry_worker'
 AND coalesce(current_setting('commerce.actor',true),'') = ''
 AND coalesce(current_setting('commerce.tenant',true),'') = ''
 AND coalesce(current_setting('commerce.store',true),'') = ''
 THEN commerce.expire_local_checkout(100) END AS released`;

export async function expireLocalBatch(pool){
 const result=await pool.query(sweep);
 const count=result.rows[0]?.released;
 if(count==null||!Number.isSafeInteger(Number(count))||Number(count)<0)throw new Error('invalid_expiry_context');
 return Number(count);
}

export function expirationWorker(pool,warn=console.error){
 let active=null,stopped=false;
 function run(){
  if(stopped||active)return;
  active=expireLocalBatch(pool)
   .catch(()=>warn(JSON.stringify({event:'checkout_expiry_failed'})))
   .finally(()=>{active=null;});
 }
 const timer=setInterval(run,10_000);
 timer.unref();
 run();
 return ()=>{
  stopped=true;
  clearInterval(timer);
  return active??Promise.resolve();
 };
}
