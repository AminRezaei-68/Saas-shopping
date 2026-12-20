import {randomUUID} from 'node:crypto';
import {insertDraft,validateOffer} from './catalog.mjs';
import {transaction} from './db.mjs';

export const columns=['slug','title','description','sku','variant','cash_irr'];
export const sample='\ufeff'+columns.join(',')+'\r\nexample-sensor,کالای نمونه,فقط برای نمایش ساختار,EX-001,استاندارد,12500000\r\n';
export class ImportError extends Error{constructor(status,code){super(code);this.code=code;this.status=status;}}
const stop=(s,c)=>{throw new ImportError(s,c);};
export function parseCsv(value){
 if(typeof value!=='string'||Buffer.byteLength(value)>128*1024)stop(413,'size');
 const text=value.replace(/^\ufeff/,'');
 let row=[],field='',phase='start';const rows=[];
 const cell=()=>{row.push(field);field='';phase='start';if(row.length>columns.length)stop(422,'import_invalid');};
 const newline=()=>{cell();if(row.some(x=>x!==''))rows.push(row);row=[];if(rows.length>101)stop(422,'import_limit');};
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(c==='\0')stop(422,'import_invalid');
  if(phase==='quoted'){
   if(c==='"'&&text[i+1]==='"'){field+='"';i++;}
   else if(c==='"')phase='closing';
   else field+=c;
  }else if(c===',')cell();
  else if(c==='\r'||c==='\n'){if(c==='\r'&&text[i+1]==='\n')i++;newline();}
  else if(c==='"'&&phase==='start')phase='quoted';
  else if(c==='"'||phase==='closing')stop(422,'import_invalid');
  else{field+=c;phase='plain';}
  if(field.length>4096)stop(422,'import_invalid');
 }
 if(phase==='quoted')stop(422,'import_invalid');
 if(field||row.length||phase==='closing')newline();
 if(rows.length<2||rows[0].join(',')!==columns.join(','))stop(422,'import_header');
 return rows.slice(1);
}
export function previewRows(value){
 const rows=parseCsv(value), errors=[], valid=[], slugs=new Set(), skus=new Set();
 rows.forEach((v,i)=>{
  if(v.length!==columns.length){errors.push({row:i+2,code:'column_count'});return;}
  const [slug,title,description,sku,variant,cashIrr]=v.map(x=>x.trim());
  const item={slug,title,description,sku,variant,cashIrr};
  try{validateOffer(item);}catch{errors.push({row:i+2,code:'invalid_fields'});return;}
  if(slugs.has(slug)||skus.has(sku)){errors.push({row:i+2,code:'duplicate_in_file'});return;}
  slugs.add(slug);skus.add(sku);valid.push(item);
 });
 return {valid,errors,total:rows.length};
}
export function stage(pool,scope,value){
 const p=previewRows(value);
 return transaction(pool,scope,async(c)=>{
  const allowed=(await c.query("SELECT commerce.can_access($1,$2,ARRAY['owner','manager','content']) AS value",[scope.tenant,scope.store])).rows[0].value;
  if(!allowed)stop(404,'missing');
  if(p.errors.length)return {total:p.total,errors:p.errors,batch:null,items:p.valid.slice(0,20)};
  const id=randomUUID();
  await c.query('INSERT INTO commerce.catalog_imports(id,tenant_id,store_id,actor_id,draft_rows) VALUES($1,$2,$3,$4,$5::jsonb)',[id,scope.tenant,scope.store,scope.actor,JSON.stringify(p.valid)]);
  return {total:p.total,errors:[],batch:id,items:p.valid.slice(0,20)};
 });
}
export function applyBatch(pool,scope,id){
 return transaction(pool,scope,async(c)=>{
  const existing=(await c.query('SELECT state,draft_rows,result,expires_at<=now() AS expired FROM commerce.catalog_imports WHERE id=$1 AND tenant_id=$2 AND store_id=$3 FOR UPDATE',[id,scope.tenant,scope.store])).rows[0];
  if(!existing)stop(404,'missing');
  if(existing.state==='applied')return {created:existing.result.length,replayed:true};
  if(existing.expired)stop(409,'import_expired');
  const created=[];
  for(const item of existing.draft_rows)created.push(await insertDraft(c,scope,item));
  await c.query("UPDATE commerce.catalog_imports SET state='applied',result=$2::jsonb WHERE id=$1",[id,JSON.stringify(created)]);
  return {created:created.length,replayed:false};
 });
}
