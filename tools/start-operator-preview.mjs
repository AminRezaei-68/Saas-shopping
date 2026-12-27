import {constants} from 'node:fs';
import {open,lstat} from 'node:fs/promises';
import {enrollOperator,openOperatorFactor} from '../src/operator-factor.mjs';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {hashPassword,token,tokenFormat} from '../src/security.mjs';
import {requireOnboardingOperator} from '../src/onboarding.mjs';
import {localOperatorServer} from '../src/operator-preview.mjs';

const printLogin=process.argv.length===3&&process.argv[2]==='--show-login';
const enroll=process.argv.length===3&&process.argv[2]==='--enroll';
const folder=new URL('../.local/preview/',import.meta.url);
const factorFile=fileURLToPath(new URL('operator-factor.json',folder));
if(!process.getuid()||!(process.argv.length===2||printLogin||enroll)||
   ((printLogin||enroll)&&(!process.stdout.isTTY||!process.stdin.isTTY))||
   (!printLogin&&process.env.COMMERCE_PREVIEW_DEMO!=='1'))
 throw new Error('Local interactive preview only.');
const base=await lstat(folder);
if(!base.isDirectory()||base.uid!==process.getuid()||(base.mode&0o077)!==0)
 throw new Error('Expected a private preview directory.');
const fixture=new URL('../.local/preview/operator-login.json',import.meta.url);
const username='admin@preview.test';
async function config(){
 let f;
 try{
  f=await open(fixture,constants.O_RDONLY|constants.O_NOFOLLOW);
 }catch(e){
  if(e.code!=='ENOENT'||printLogin)throw e;
  const output=await open(fixture,'wx',0o600);
  try{await output.writeFile(JSON.stringify({username,password:token()})+'\n');}finally{await output.close();}
  f=await open(fixture,constants.O_RDONLY|constants.O_NOFOLLOW);
 }
 try{
  const s=await f.stat();
  if(!s.isFile()||s.uid!==process.getuid()||(s.mode&0o077)!==0||s.size>512)throw new Error('Insecure demo login file');
  const data=JSON.parse(await f.readFile('utf8'));
  if(data.username!==username||!tokenFormat(data.password))throw new Error('Invalid demo login');
  return data;
 }finally{await f.close();}
}
if(enroll){
 const setup=enrollOperator(factorFile);
 console.log('فقط نمونهٔ محلی؛ این کلید تنها یک بار نمایش داده می‌شود. آن را در برنامهٔ رمزساز ثبت کنید.');
 console.log('Commerce preview / '+username+' | TOTP, SHA1, 6 digits, 30 seconds');
 console.log(setup);
}else if(printLogin){
 const {password}=await config();
 console.log('ایمیل: '+username+'\nرمز حساب نمونه: '+password);
}else{
 let consumeCode;
 try{consumeCode=openOperatorFactor(factorFile);}
 catch{
  console.error('عامل دوم در دسترس نیست. راهنمای ثبت و بازیابی محلی را در docs/LOCAL_OPERATOR_PREVIEW.md ببینید.');
  process.exit(1);
 }
 const db=new pg.Pool({host:fileURLToPath(new URL('../.local/preview/socket/',import.meta.url)),
  database:'commerce_preview',user:'commerce_onboarding_operator',port:5432,max:2,connectionTimeoutMillis:1500,statement_timeout:5000});
 db.on('error',()=>console.error('operator_preview_database_unavailable'));
 try{
  await requireOnboardingOperator(db);
  const {password}=await config();
  const server=localOperatorServer(db,{username,passwordHash:await hashPassword(password),consumeCode,warn:console.error,
   audit:event=>console.info(JSON.stringify(event))});
  server.on('error',async()=>{console.error('operator_preview_bind_failed');await db.end();process.exitCode=1;});
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close(()=>void db.end()));
  server.listen(8781,'127.0.0.1',()=>console.log('پنل مدیریت آزمایشی: http://127.0.0.1:8781/admin'));
 }catch{await db.end();console.error('پیش‌نمایش فروشگاه را اول راه‌اندازی کنید. دسترسی ادمین محلی برقرار نشد.');process.exitCode=1;}
}
