// Fixed to the same loopback demo as the buyer/seller browser check.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const port=process.env.COMMERCE_PREVIEW_PORT??'8778';
if(port!=='8778'){
 console.error('این بررسی فقط برای نمونهٔ محلی روی پورت ۸۷۷۸ است.');
 process.exit(2);
}
for(const [file,label] of [
 ['check-local-preview.mjs','سلامت مسیرهای محلی'],
 ['check-preview-layout.mjs','چیدمان موبایل و دسکتاپ'],
 ['check-demo-journey.mjs','مسیر خریدار و فروشندهٔ نمونه']
]){
 console.log(label);
 const path=fileURLToPath(new URL(file,import.meta.url));
 const result=spawnSync(process.execPath,[path],{stdio:'inherit',timeout:90_000});
 if(result.status!==0){
  console.error('پذیرش محلی در این مرحله متوقف شد: '+label);
  process.exit(result.status??1);
 }
}
console.log('همهٔ بررسی‌های نمونهٔ محلی گذشتند؛ این نتیجه مجوز عرضه یا پرداخت نیست.');
