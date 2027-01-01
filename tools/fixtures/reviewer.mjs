// Disposable database integration fixtures only.
import pg from 'pg';
export async function provisionReviewer(admin,alias){
 if(!/^[a-z][a-z0-9_]{2,29}$/.test(alias))throw Error('Invalid fixture alias');
 const login='commerce_reviewer_'+alias;
 await admin.query('CREATE ROLE '+login+' LOGIN IN ROLE commerce_onboarding_operator');
 const {rows:[row]}=await admin.query(`INSERT INTO commerce.onboarding_reviewers(db_login,enabled,can_review,valid_until)
  VALUES($1,true,true,now()+interval '1 day') RETURNING id`,[login]);
 return {login,pool:new pg.Pool({user:login}),reviewerId:row.id};
}
