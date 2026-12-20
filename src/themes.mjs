import { randomUUID } from 'node:crypto';
import { transaction } from './db.mjs';
import { uuid } from './security.mjs';

export const themeNames=Object.freeze({general:'فروشگاه عمومی',electronics:'کالای دیجیتال',minimal:'مینیمال'});
export const isTheme=x=>typeof x==='string'&&Object.hasOwn(themeNames,x);
export class ThemeError extends Error{constructor(status,code){super(code);this.code=code;this.status=status;}}
const stop=(s,c)=>{throw new ThemeError(s,c)};
async function themeScope(c,s){
 const {rows:[store]}=await c.query(`
  SELECT active_theme_id FROM commerce.stores WHERE tenant_id=$1 AND id=$2
  AND commerce.can_access(tenant_id,id,ARRAY['owner','manager'])
 `,[s.tenant,s.store]);
 if(!store)stop(404,'missing');
 return store;
}
export function readTheme(pool,scope){
 return transaction(pool,scope,async(c)=>{
  const {active_theme_id}=await themeScope(c,scope);
  const {rows}=await c.query(`
   SELECT id,preset,headline,restored_from,created_at FROM commerce.store_theme_revisions
   WHERE tenant_id=$1 AND store_id=$2 ORDER BY created_at DESC,id DESC LIMIT 20
  `,[scope.tenant,scope.store]);
  const active=rows.find(x=>x.id===active_theme_id);
  return {active:active??{id:null,preset:'general',headline:''},history:rows,presets:themeNames};
 });
}
export function applyTheme(pool,scope,input){
 const restore=Object.hasOwn(input,'restoreFrom');
 if((input.expected!==null&&!uuid(input.expected))||
    (restore?Object.keys(input).length!==2||!uuid(input.restoreFrom):
     Object.keys(input).length!==3||!isTheme(input.preset)||typeof input.headline!=='string'||
     [...input.headline].length>100||/[\u0000-\u001f\u007f]/u.test(input.headline)))stop(422,'invalid');
 return transaction(pool,scope,async(c)=>{
  const {active_theme_id}=await themeScope(c,scope);
  if(active_theme_id!==input.expected)stop(409,'theme_changed');
  let config=input;
  if(restore){
   config=(await c.query(`SELECT preset,headline FROM commerce.store_theme_revisions
    WHERE tenant_id=$1 AND store_id=$2 AND id=$3`,[scope.tenant,scope.store,input.restoreFrom])).rows[0];
   if(!config)stop(404,'missing');
  }
  const id=randomUUID(), headline=config.headline.trim();
  await c.query(`INSERT INTO commerce.store_theme_revisions(id,tenant_id,store_id,actor_id,preset,headline,restored_from)
   VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,scope.tenant,scope.store,scope.actor,config.preset,headline,input.restoreFrom??null]);
  const updated=await c.query(`UPDATE commerce.stores SET active_theme_id=$1 WHERE tenant_id=$2 AND id=$3
   AND active_theme_id IS NOT DISTINCT FROM $4::uuid`,[id,scope.tenant,scope.store,input.expected]);
  if(!updated.rowCount)stop(409,'theme_changed');
  await c.query(`INSERT INTO commerce.audit_events(id,tenant_id,store_id,actor_id,kind,target_id)
   VALUES($1,$2,$3,$4,$5,$6)`,[randomUUID(),scope.tenant,scope.store,scope.actor,restore?'theme.restored':'theme.published',id]);
  return {id,preset:config.preset,headline};
 });
}
