// Owner-side setup for a private, disposable preview. Never run as a web route.
import {fileURLToPath} from 'node:url';
import {email} from '../src/security.mjs';
import {enrollSeller} from '../src/seller-factor.mjs';
import {directory,pool,ask,closeTerminal} from './seller-terminal.mjs';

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
}finally{await closeTerminal();}
