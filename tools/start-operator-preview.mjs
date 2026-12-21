import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {hashPassword,token,tokenFormat} from '../src/security.mjs';
import {requireOnboardingOperator} from '../src/onboarding.mjs';
import {localOperatorServer} from '../src/operator-preview.mjs';

const printLogin=process.argv.length===3&&process.argv[2]==='--show-login';
if((process.argv.length!==2&&!printLogin)||(printLogin&&!process.stdout.isTTY))throw new Error('Use an interactive local terminal to show the demo login.');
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
if(printLogin){
 const {password}=await config();
 console.log('ایمیل: '+username+'\nرمز حساب نمونه: '+password);
}else{
 if(!process.getuid()||process.env.COMMERCE_PREVIEW_DEMO!=='1')throw new Error('This process is allowed only for a local sample preview.');
 const db=new pg.Pool({host:fileURLToPath(new URL('../.local/preview/socket/',import.meta.url)),
  database:'commerce_preview',user:'commerce_onboarding_operator',port:5432,max:2,connectionTimeoutMillis:1500,statement_timeout:5000});
 db.on('error',()=>console.error('operator_preview_database_unavailable'));
 try{
  await requireOnboardingOperator(db);
  const {password}=await config();
  const server=localOperatorServer(db,{username,passwordHash:await hashPassword(password),warn:console.error});
  server.on('error',async()=>{console.error('operator_preview_bind_failed');await db.end();process.exitCode=1;});
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close(()=>void db.end()));
  server.listen(8781,'127.0.0.1',()=>console.log('پنل مدیریت آزمایشی: http://127.0.0.1:8781/admin'));
 }catch{await db.end();console.error('پیش‌نمایش فروشگاه را اول راه‌اندازی کنید. دسترسی ادمین محلی برقرار نشد.');process.exitCode=1;}
}
