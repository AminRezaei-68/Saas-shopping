import { writeReviewReport } from '../src/review-export.mjs';
import { poolFromEnv } from '../src/db.mjs';
import { review } from '../src/onboarding.mjs';
import { operatorQueue,queueHtml } from '../src/onboarding-queue.mjs';

const args=process.argv.slice(2);
const usage=()=>{
 console.error('Use a separately authorized PostgreSQL operator session.');
 console.error('  node tools/review-seller.mjs list STATE PAGE NEW_HTML_FILE');
 console.error('  node tools/review-seller.mjs ID approved|rejected|needs_changes REASON');
 process.exit(2);
};
if(!/^commerce_reviewer_[a-z][a-z0-9_]{2,29}$/.test(process.env.PGUSER??''))usage();
const [id,decision,reason,out]=args;
if(id==='list'?(args.length!==4||!/^[1-9][0-9]{0,2}$/.test(reason??'')||!out):args.length!==3)usage();
const pool=poolFromEnv();
try{
 if(id==='list'){
  const queue=await operatorQueue(pool,decision,Number(reason));
  await writeReviewReport(out,queueHtml(queue,{includeNotes:false}));
  console.log('گزارش خواندنی ساخته شد.');
 }else console.log(JSON.stringify(await review(pool,id,decision,reason)));
}catch(e){
 if(e.code==='private_review_directory_required')console.error('یک پوشهٔ خصوصی با مجوز ۰۷۰۰ و نام فایل با پسوند .html انتخاب کنید.');
 else if(e.code==='EEXIST')console.error('این فایل از قبل وجود دارد. نام دیگری انتخاب کنید.');
 else console.error(e.code??'review_failed');
 process.exitCode=1;}
finally{await pool.end();}
