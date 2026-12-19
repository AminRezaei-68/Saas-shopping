import { poolFromEnv } from '../src/db.mjs';
import { review } from '../src/onboarding.mjs';
const [, , id, decision, reason]=process.argv;
if(!id||!decision||!reason||process.env.PGUSER!=='commerce_onboarding_operator'){
 console.error('Use a separately authorized PostgreSQL operator session: node tools/review-seller.mjs ID approved|rejected|needs_changes REASON');process.exit(2);
}
const pool=poolFromEnv();
try{console.log(JSON.stringify(await review(pool,id,decision,reason)));}
catch(e){console.error(e.code??'review_failed');process.exitCode=1;}
finally{await pool.end();}
