import {constants} from 'node:fs';
import {open,lstat} from 'node:fs/promises';
import {userInfo} from 'node:os';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {enrollOperator,openOperatorFactor} from '../src/operator-factor.mjs';
import {hashPassword,token,tokenFormat} from '../src/security.mjs';
import {localOperatorServer} from '../src/operator-preview.mjs';

const folder=new URL('../.local/preview/',import.meta.url);
const args=process.argv.slice(2),command=args[0]?.startsWith('--')?args.shift():'serve';
const commands=['--show-login','--enroll','--suspend','--resume','serve'];
if(!process.getuid()||!commands.includes(command)||args.length<1||args.length>(command==='serve'?32:1)||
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
// Offline provisioning uses the owner of the isolated socket. Never pass this
// connection to the HTTP server or derive identifiers from a web request.
async function maintain(account){
 const {username,login,factor,fixture}=account;
 const db=new pg.Client({...connection,user:userInfo().username});
 await db.connect();
 try{
  await db.query('BEGIN');
  if(command==='--enroll'){
   // Only a strict lowercase ASCII identifier is possible here. No external or
   // existing role may be claimed. Neither factor is provisioned automatically.
   await db.query('CREATE ROLE '+login+' LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS IN ROLE commerce_onboarding_operator');
   await db.query(`INSERT INTO commerce.onboarding_reviewers(db_login,enabled,can_review,valid_until)
    VALUES($1,true,true,now()+interval '30 days')`,[login]);
   const out=await open(fixture,'wx',0o600);
   try{await out.writeFile(JSON.stringify({username,password:token()})+'\n');}finally{await out.close();}
   const setup=enrollOperator(factor);
   await db.query('COMMIT');
   console.log('فقط نمونهٔ محلی؛ این کلید تنها یک بار نمایش داده می‌شود. آن را در برنامهٔ رمزساز ثبت کنید.');
   console.log('Commerce preview / '+username+' | TOTP, SHA1, 6 digits, 30 seconds');
   console.log(setup);
  }else{
   const enable=command==='--resume';
   const result=await db.query(`UPDATE commerce.onboarding_reviewers SET enabled=$2
    WHERE db_login=$1 AND (NOT $2 OR valid_until>now()) RETURNING id`,[login,enable]);
   if(!result.rowCount)throw new Error('Unknown or expired account');
   await db.query('COMMIT');
   console.log(username+(enable?' — رفع تعلیق؛ ورود تازه لازم است.':' — دسترسی معلق شد.'));
  }
 }catch(e){await db.query('ROLLBACK');throw e;}
 finally{await db.end();}
}
async function serve(){
 const pools=[],accounts=[];
 const close=()=>Promise.all(pools.map(p=>p.end()));
 try{
  for(const alias of args){
   const account=identity(alias);
   const {password}=await config(account);
   const consumeCode=openOperatorFactor(account.factor);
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
