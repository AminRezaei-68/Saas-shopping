import { open } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { poolFromEnv, transaction } from '../src/db.mjs';
import { hashPassword, token } from '../src/security.mjs';
import { searchText } from '../src/catalog.mjs';
if(process.env.COMMERCE_PREVIEW_DEMO!=='1'||process.env.PGDATABASE!=='commerce_preview')throw new Error('Demo seeding only in the isolated local preview database');
const pool=poolFromEnv(),file=process.argv[2],password=token(),actor=randomUUID(),tenant=randomUUID(),store=randomUUID(),offer=randomUUID(),sku=randomUUID();
if(!file)throw new Error('A private output path is required');
const fd=await open(file,'wx',0o600);
try{
 const hash=await hashPassword(password);
 await transaction(pool,null,async c=>{
  await c.query("INSERT INTO commerce.tenants(id,label,state) VALUES($1,'فروشگاه آزمایشی سرو','active')",[tenant]);
  await c.query("INSERT INTO commerce.stores(id,tenant_id,slug,label,published) VALUES($1,$2,'demo-sarv','فروشگاه آزمایشی سرو',true)",[store,tenant]);
  await c.query("INSERT INTO commerce.identities(id,email,password_hash) VALUES($1,'seller@preview.test',$2)",[actor,hash]);
  await c.query("INSERT INTO commerce.memberships(id,actor_id,tenant_id,role) VALUES($1,$2,$3,'owner')",[randomUUID(),actor,tenant]);
  await c.query("INSERT INTO commerce.agreement_versions(version,title,content,active) VALUES('preview-1','توافق‌نامهٔ نمایشی','این متن دادهٔ آزمایشی است و برای خرید و تجارت واقعی قابل استفاده نیست.',true)");
  await c.query("INSERT INTO commerce.offers(id,tenant_id,store_id,slug,title,search_title,description,state) VALUES($1,$2,$3,'preview-kettle',$4,$5,'این کالا، قیمت و موجودی صرفاً برای تست هستند.','published')",[offer,tenant,store,'کتری نمونهٔ آزمایشی',searchText('کتری نمونهٔ آزمایشی')]);
  await c.query("INSERT INTO commerce.skus(id,tenant_id,store_id,offer_id,code,label,cash_irr) VALUES($1,$2,$3,$4,'PREVIEW-001','نمونه',12500000)",[sku,tenant,store,offer]);
  await c.query("INSERT INTO commerce.stock_balances(tenant_id,store_id,sku_id,on_hand) VALUES($1,$2,$3,30)",[tenant,store,sku]);
 });
 await fd.writeFile(JSON.stringify({username:'seller@preview.test',password},null,2)+'\n');
}finally{await fd.close();await pool.end();}
