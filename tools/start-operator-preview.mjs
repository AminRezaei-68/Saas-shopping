import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {requestRecovery,rotateFactor} from '../src/operator-recovery.mjs';
import {constants} from 'node:fs';
import {open,lstat} from 'node:fs/promises';
import {userInfo} from 'node:os';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {enrollOperator,openOperatorFactor,liveOperatorFactor,versionedFactorPath} from '../src/operator-factor.mjs';
import {hashPassword,verifyPassword,token,tokenFormat,uuid} from '../src/security.mjs';
import {localOperatorServer} from '../src/operator-preview.mjs';

const folder=new URL('../.local/preview/',import.meta.url);
const args=process.argv.slice(2),command=args[0]?.startsWith('--')?args.shift():'serve';
const commands=['--show-login','--enroll','--suspend','--resume','--grant-witness','--revoke-witness','--request-recovery','--complete-recovery','serve'];
const finishing=command==='--complete-recovery',requesting=command==='--request-recovery';
const ticket=finishing?args.pop():null;
if(!process.getuid()||!commands.includes(command)||(finishing&&!uuid(ticket))||
   (command==='serve'?args.length<1||args.length>32:args.length!==(requesting?2:1))||
   new Set(args).size!==args.length||args.some(alias=>!/^[a-z][a-z0-9_]{2,29}$/.test(alias))||
   (command!=='serve'&&(!process.stdout.isTTY||!process.stdin.isTTY))||
   (command!=='--show-login'&&process.env.COMMERCE_PREVIEW_DEMO!=='1'))
 throw new Error('Local preview only. Use named accounts as described in docs/LOCAL_OPERATOR_PREVIEW.md.');
for(const dir of [folder,new URL('socket/',folder)]){
 const base=await lstat(dir);
 if(!base.isDirectory()||base.uid!==process.getuid()||(base.mode&0o077)!==0)
  throw new Error('Expected private preview directories.');
}
const identity=alias=>({
 username:alias+'@preview.test',login:'commerce_reviewer_'+alias,
 fixture:new URL('reviewer-'+alias+'-login.json',folder),
 factor:fileURLToPath(new URL('reviewer-'+alias+'-factor.json',folder))
});
const connection={host:fileURLToPath(new URL('socket/',folder)),database:'commerce_preview',
 port:5432,connectionTimeoutMillis:1500,statement_timeout:5000};
async function config({fixture,username}){
 const f=await open(fixture,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const s=await f.stat();
  if(!s.isFile()||s.uid!==process.getuid()||(s.mode&0o077)!==0||s.size>512)
   throw new Error('Insecure demo login file');
  const data=JSON.parse(await f.readFile('utf8'));
  if(data.username!==username||!tokenFormat(data.password))throw new Error('Bad reviewer config');
  return data;
 }finally{await f.close();}
}
// Private terminal only. Neither the password nor a code belongs in process
// arguments, environment variables, command history, request logs or a URL.
async function promptPrivate(label){
 const silent=new Writable({write(_chunk,_encoding,done){done();}});
 const input=createInterface({input:process.stdin,output:silent,terminal:true,historySize:0});
 try{
  process.stdout.write(label+' ');
  return await input.question('',{signal:AbortSignal.timeout(90_000)});
 }finally{input.close();silent.end();process.stdout.write('\n');}
}
async function complete(db,account){
 await rotateFactor(db,account.login,ticket,async version=>{
  const {password}=await config(account);
  const supplied=await promptPrivate('گذرواژهٔ فعلی حساب مقصد را وارد کنید:');
  if(!(await verifyPassword(supplied,await hashPassword(password))))return false;
  const file=versionedFactorPath(account.factor,version);
  const setup=enrollOperator(file);
  console.log('فقط برای صاحب حساب، در ترمینال خصوصی. کلید رمزساز قبلی را جایگزین کنید؛ این کلید را به شاهد ندهید.');
  console.log('Commerce preview / '+account.username+' | TOTP, SHA1, 6 digits, 30 seconds');
  console.log(setup);
  const proof=await promptPrivate('کد شش‌رقمی رمزساز جدید را وارد کنید:');
  return openOperatorFactor(file)(proof,Date.now());
 });
 console.log('رمزساز جدید ثبت شد. برای ورود از کد تازه استفاده کنید. نشست‌های قبلی اعتبار ندارند.');
}
// Offline provisioning uses the owner of the isolated socket. Never pass this
// connection to the HTTP server or derive identifiers from a web request.
async function maintain(account){
 const {username,login,factor,fixture}=account;
 const db=new pg.Pool({...connection,user:userInfo().username,max:1});
 db.on('error',()=>console.error('maintenance_connection_unavailable'));
 try{
  if(requesting){
   const row=await requestRecovery(db,login,identity(args[1]).login);
   console.log('ورود حساب معلق شد. پس از احراز هویت مستقل، فقط این شناسه را با شاهد تعیین‌شده مقایسه کنید.');
   console.log('درخواست: '+row.id+' | مهلت: '+row.expires_at.toISOString());
   return;
  }
  if(finishing)return await complete(db,account);
  if(command==='--grant-witness'||command==='--revoke-witness'){
   const grant=command==='--grant-witness';
   const result=await db.query(`UPDATE commerce.onboarding_reviewers SET can_witness=$2 WHERE db_login=$1
    AND (NOT $2 OR enabled AND can_review AND valid_until>now()) RETURNING id`,[login,grant]);
   if(!result.rowCount)throw new Error('Reviewer unavailable');
   console.log(username+(grant?' — مجوز شاهد داده شد. ورود دوباره لازم است.':' — مجوز شاهد لغو شد.'));
   return;
  }
  const client=await db.connect();
  try{
   await client.query('BEGIN');
   if(command==='--enroll'){
    // Only a strict lowercase ASCII identifier is possible here. No external or
    // existing role may be claimed. Neither factor is provisioned automatically.
    await client.query('CREATE ROLE '+login+' LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS IN ROLE commerce_onboarding_operator');
    await client.query(`INSERT INTO commerce.onboarding_reviewers(db_login,enabled,can_review,valid_until)
     VALUES($1,true,true,now()+interval '30 days')`,[login]);
    const out=await open(fixture,'wx',0o600);
    try{await out.writeFile(JSON.stringify({username,password:token()})+'\n');}finally{await out.close();}
    const setup=enrollOperator(factor);
    await client.query('COMMIT');
    console.log('فقط نمونهٔ محلی؛ این کلید تنها یک بار نمایش داده می‌شود. آن را در برنامهٔ رمزساز ثبت کنید.');
    console.log('Commerce preview / '+username+' | TOTP, SHA1, 6 digits, 30 seconds');
    console.log(setup);
   }else{
    const enable=command==='--resume';
    const result=await client.query(`UPDATE commerce.onboarding_reviewers SET enabled=$2
     WHERE db_login=$1 AND (NOT $2 OR (NOT recovery_hold AND valid_until>now())) RETURNING id`,[login,enable]);
    if(!result.rowCount)throw new Error('Unknown or expired account');
    await client.query('COMMIT');
    console.log(username+(enable?' — رفع تعلیق؛ ورود تازه لازم است.':' — دسترسی معلق شد.'));
   }
  }catch(e){await client.query('ROLLBACK');throw e;}
  finally{client.release();}
 } finally{await db.end();}
}
async function serve(){
 const pools=[],accounts=[];
 const close=()=>Promise.all(pools.map(p=>p.end()));
 try{
  for(const alias of args){
   const account=identity(alias);
   const {password}=await config(account);
   const consumeCode=liveOperatorFactor(account.factor);
   const pool=new pg.Pool({...connection,user:account.login,max:2,idle_in_transaction_session_timeout:5000});
   pools.push(pool);pool.on('error',()=>console.error('operator_preview_database_unavailable'));
   const {rows:[row]}=await pool.query('SELECT session_user AS login');
   if(row.login!==account.login)throw new Error('Reviewer mismatch');
   accounts.push({pool,username:account.username,passwordHash:await hashPassword(password),consumeCode});
  }
  const server=localOperatorServer(accounts,{warn:console.error,audit:event=>console.info(JSON.stringify(event))});
  server.on('error',async()=>{console.error('operator_preview_bind_failed');await close();process.exitCode=1;});
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close(()=>void close()));
  server.listen(8781,'127.0.0.1',()=>console.log('پنل مدیریت آزمایشی: http://127.0.0.1:8781/admin'));
 }catch(e){await close();throw e;}
}

try{
 if(command==='serve')await serve();
 else if(command==='--show-login'){
  const {username,password}=await config(identity(args[0]));
  console.log('ایمیل: '+username+'\nرمز حساب نمونه: '+password);
 }else await maintain(identity(args[0]));
}catch{
 console.error('عملیات محلی انجام نشد. نام، ثبت اولیه، اعتبار حساب و راه‌اندازی آزمایشی را طبق docs/LOCAL_OPERATOR_PREVIEW.md بررسی کنید.');
 process.exitCode=1;
}
