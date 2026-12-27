// Owner-side setup for a private, disposable preview. Never run as a web route.
import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {userInfo} from 'node:os';
import {fileURLToPath} from 'node:url';
import {lstat} from 'node:fs/promises';
import pg from 'pg';
import {email} from '../src/security.mjs';
import {enrollSeller} from '../src/seller-factor.mjs';

const directory=new URL('../.local/preview/',import.meta.url),socket=new URL('socket/',directory);
if(!process.getuid()||process.argv.length!==2||!process.stdin.isTTY||!process.stdout.isTTY||process.env.COMMERCE_PREVIEW_DEMO!=='1')
 throw Error('Private preview and interactive terminal required');
for(const path of [directory,socket]){
 const s=await lstat(path);
 if(!s.isDirectory()||s.uid!==process.getuid()||(s.mode&0o077)!==0)throw Error('Private preview required');
}
const pool=new pg.Pool({host:fileURLToPath(socket),port:5432,user:userInfo().username,database:'commerce_preview',
 connectionTimeoutMillis:1500,statement_timeout:5000,lock_timeout:3000});
const rl=createInterface({input:process.stdin,output:new Writable({write(_c,_e,cb){cb();}}),terminal:true,historySize:0});
async function ask(label){
 process.stdout.write(label+' ');
 try{return (await rl.question('',{signal:AbortSignal.timeout(90000)})).trim();}
 finally{process.stdout.write('\n');}
}
try{
 const address=(await ask('ایمیل آزمایشی مالک یا مدیر:')).toLowerCase();
 const slug=await ask('شناسهٔ متنی فروشگاه آزمایشی:');
 if(!email(address)||!address.endsWith('@preview.test')||!/^[a-z0-9-]{3,63}$/.test(slug))throw Error();
 const {rows:[record]}=await pool.query(`SELECT DISTINCT i.id,s.tenant_id FROM commerce.identities i
 JOIN commerce.memberships m ON m.actor_id=i.id JOIN commerce.stores s ON s.tenant_id=m.tenant_id
 WHERE i.email=$1 AND s.slug=$2 AND i.active AND m.active AND m.role IN ('owner','manager')
 AND (m.store_id IS NULL OR m.store_id=s.id)`,[address,slug]);
 if(!record||await ask('ورود همهٔ مالکان و مدیران این مجموعه به رمزساز نیاز خواهد داشت. برای ادامه «تأیید» را بنویسید.')!=='تأیید')throw Error();
 await enrollSeller(pool,fileURLToPath(directory),record.id,record.tenant_id,async key=>{
  process.stdout.write('در برنامهٔ رمزساز، کلید زیر را دستی ثبت کنید (۶ رقم، ۳۰ ثانیه). آن را به کسی ندهید.\n'+key+'\n');
  return ask('کد شش‌رقمی را برای تأیید وارد کنید:');
 });
 process.stdout.write('رمزساز فعال شد. با کد بعدی وارد شوید. مدیران دیگر باید جداگانه رمزساز ثبت کنند.\n');
}catch{
 process.stderr.write('فعال‌سازی تأیید نشد. وضعیت حساب و مجوز، زمان دستگاه و کد را بررسی کنید. فایل کلید را حذف نکنید.\n');
 process.exitCode=1;
}finally{rl.close();await pool.end();}
