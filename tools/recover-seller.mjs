// Two people, trusted terminal, disposable preview only. Never accept secrets in argv.
import {fileURLToPath} from 'node:url';
import {email} from '../src/security.mjs';
import {recoverSeller} from '../src/seller-recovery.mjs';
import {directory,pool,ask,closeTerminal} from './seller-terminal.mjs';

try{
 process.stdout.write('فقط برای حساب‌های ساختگی. بازیابی روی همهٔ فروشگاه‌های این حساب اثر دارد.\n');
 const address=(await ask('ایمیل آزمایشی مالک یا مدیر:')).toLowerCase();
 const slug=await ask('شناسهٔ متنی فروشگاه آزمایشی:');
 if(!email(address)||!address.endsWith('@preview.test')||!/^[a-z0-9-]{3,63}$/.test(slug))throw Error();
 const {rows:[record]}=await pool.query(`SELECT DISTINCT i.id,s.tenant_id FROM commerce.identities i
 JOIN commerce.memberships m ON m.actor_id=i.id JOIN commerce.stores s ON s.tenant_id=m.tenant_id
 WHERE i.email=$1 AND s.slug=$2 AND i.active AND m.active AND m.role IN ('owner','manager')
 AND (m.store_id IS NULL OR m.store_id=s.id)`,[address,slug]);
 const witnessEmail=(await ask('ایمیل مالک دیگری که شاهد است:')).toLowerCase();
 if(!record||!email(witnessEmail)||!witnessEmail.endsWith('@preview.test')||witnessEmail===address)throw Error();
 const {rows:[other]}=await pool.query('SELECT id FROM commerce.identities WHERE email=$1 AND active',[witnessEmail]);
 if(!other)throw Error();
 process.stdout.write('پس از تأیید، همهٔ نشست‌های حساب فروشنده بسته می‌شود و کلید قبلی حتی در صورت خطا کار نمی‌کند.\n');
 if(await ask('فروشنده: برای شروع «بازیابی» را بنویسید.')!=='بازیابی')throw Error();
 const password=await ask('فروشنده: گذرواژهٔ خودتان را وارد کنید.',false);
 process.stdout.write('مالک شاهد: هویت فروشنده و محدودهٔ دسترسی او را حضوری بررسی کنید.\n');
 if(await ask('برای تأیید، ایمیل فروشنده را دوباره وارد کنید.')!==address)throw Error();
 const witnessPassword=await ask('مالک شاهد: گذرواژهٔ خودتان را وارد کنید.',false);
 const otp=await ask('مالک شاهد: کد تازهٔ رمزساز خودتان را وارد کنید.');
 const ticket=await recoverSeller(pool,fileURLToPath(directory),{
  subject:record.id,tenant:record.tenant_id,witness:other.id,password,witnessPassword,otp,
  subjectEmail:address,witnessEmail
 },async key=>{
  process.stdout.write('ورود فروشنده متوقف شد. شاهد کنار برود. فقط فروشنده کلید جدید را در رمزساز ثبت کند (۶ رقم، ۳۰ ثانیه).\n'+key+'\n');
  return ask('فروشنده: کد رمزساز جدید را وارد کنید.');
 });
 process.stdout.write('بازیابی کامل شد. با گذرواژه و کد بعدی وارد شوید. شناسهٔ پیگیری: '+ticket+'\n');
}catch{
 process.stderr.write('بازیابی تأیید نشد. وضعیت تعلیق و سابقهٔ درخواست را بررسی کنید. هیچ فایلی را حذف نکنید.\n');
 process.exitCode=1;
}finally{await closeTerminal();}
