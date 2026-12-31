import pg from 'pg';
export function poolFromEnv({user=process.env.PGUSER??'commerce_runtime',warn=console.error,max=5,statementTimeoutMs=5000}={}){
 const pool=new pg.Pool({
  host:process.env.PGHOST, port:process.env.PGPORT?Number(process.env.PGPORT):undefined,
  user,database:process.env.PGDATABASE??'commerce',
  max,connectionTimeoutMillis:1500,statement_timeout:statementTimeoutMs,idle_in_transaction_session_timeout:5000
 });
 // pg removes a broken idle client; let the next request open a fresh connection.
 // Never log the client's connection metadata or the raw error.
 pool.on('error',()=>warn(JSON.stringify({event:'db_idle_connection_lost'})));
 return pool;
}
export async function transaction(pool, scope, task){
 const c=await pool.connect();let destroy=false;
 try{
  await c.query('BEGIN');
  if(scope)await c.query("SELECT set_config('commerce.actor',$1,true),set_config('commerce.tenant',$2,true),set_config('commerce.store',$3,true)",[scope.actor,scope.tenant??'',scope.store??'']);
  const result=await task(c);
  await c.query('COMMIT');
  return result;
 }catch(error){
  try{await c.query('ROLLBACK');}catch{destroy=true;}
  throw error;
 }finally{c.release(destroy);}
}
