import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {insertDraft,validateOffer,slugOk,productBarcode} from './catalog.mjs';
import {transaction} from './db.mjs';

const legacy=['slug','title','description','sku','variant','cash_irr'];
const withCategory=[...legacy,'category_slug'];
export const columns=[...withCategory,'barcode'];
export const sample='\ufeff'+columns.join(',')+'\r\nexample-sensor,کالای نمونه,فقط برای نمایش ساختار,EX-001,استاندارد,12500000,digital-accessories,00001796\r\n';
export class ImportError extends Error{constructor(status,code){super(code);this.code=code;this.status=status;}}
const stop=(s,c)=>{throw new ImportError(s,c);};
function parseDetailed(value){
 if(typeof value!=='string'||Buffer.byteLength(value)>128*1024)stop(413,'size');
 const text=value.replace(/^\ufeff/,'');
 let row=[],field='',phase='start',line=1,rowStart=1;const rows=[];
 const cell=()=>{row.push(field);field='';phase='start';if(row.length>columns.length)stop(422,'import_invalid');};
 const newline=()=>{cell();if(row.some(x=>x!==''))rows.push({cells:row,line:rowStart});row=[];rowStart=++line;if(rows.length>101)stop(422,'import_limit');};
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(c==='\0')stop(422,'import_invalid');
  if(phase==='quoted'){
   if(c==='"'&&text[i+1]==='"'){field+='"';i++;}
   else if(c==='"')phase='closing';
   else{field+=c;if(c==='\n'||(c==='\r'&&text[i+1]!=='\n'))line++;}
  }else if(c===',')cell();
  else if(c==='\r'||c==='\n'){if(c==='\r'&&text[i+1]==='\n')i++;newline();}
  else if(c==='"'&&phase==='start')phase='quoted';
  else if(c==='"'||phase==='closing')stop(422,'import_invalid');
  else{field+=c;phase='plain';}
  if(field.length>4096)stop(422,'import_invalid');
 }
 if(phase==='quoted')stop(422,'import_invalid');
 if(field||row.length||phase==='closing')newline();
 const first=rows[0]?.cells.join(',');
 if(rows.length<2||![columns,withCategory,legacy].some(fields=>fields.join(',')===first))stop(422,'import_header');
 return {rows:rows.slice(1),arity:rows[0].cells.length};
}
export function parseCsv(value){return parseDetailed(value).rows.map(x=>x.cells);

}
export function previewRows(value){return previewDetailed(parseDetailed(value));}
function previewDetailed({rows,arity}){
 const errors=[], valid=[], rowNumbers=[], slugs=new Set(), skus=new Set(), barcodes=new Set();
 for(const {cells,line,error} of rows){
  if(error){errors.push({row:line,code:error});continue;}
  if(cells.length!==arity){errors.push({row:line,code:'column_count'});continue;}
  const [slug,title,description,sku,variant,cashIrr,categorySlug,barcodeText]=cells.map(x=>x.trim());
  const item={slug,title,description,sku,variant,cashIrr,...(categorySlug?{categorySlug}:{})};
  try{validateOffer(item);}catch{errors.push({row:line,code:'invalid_fields'});continue;}
  if(categorySlug&&!slugOk(categorySlug)){errors.push({row:line,code:'category_invalid'});continue;}
  let barcode;
  try{barcode=productBarcode(barcodeText);}catch{errors.push({row:line,code:'barcode_invalid'});continue;}
  if(slugs.has(slug)||skus.has(sku)||(barcode&&barcodes.has(barcode))){errors.push({row:line,code:'duplicate_in_file'});continue;}
  slugs.add(slug);skus.add(sku);
  if(barcode){barcodes.add(barcode);item.barcode=barcode;}
  valid.push(item);rowNumbers.push(line);
 }
 return {valid,errors,total:rows.length,rowNumbers};
}
export const xlsxType='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const xlsxMax=256*1024;
let parsing=0;
const parser=fileURLToPath(new URL('./catalog_xlsx.py',import.meta.url));
async function previewWorkbook(value){
 if(!Buffer.isBuffer(value)||value.length>xlsxMax)stop(413,'size');
 if(parsing>=2)stop(429,'busy');
 parsing++;
 try{
  const data=await new Promise((resolve,reject)=>{
   const child=spawn('/usr/bin/python3',['-I','-B',parser],{stdio:['pipe','pipe','ignore'],env:{LANG:'C.UTF-8'}});
   const chunks=[];let count=0, capped=false;
   const timer=setTimeout(()=>{capped=true;child.kill('SIGKILL');},3500);
   child.stdout.on('data',chunk=>{
    count+=chunk.length;
    if(count>1024*1024){capped=true;child.kill('SIGKILL');}
    else if(!capped)chunks.push(chunk);
   });
   child.stdin.on('error',()=>{});
   child.on('error',()=>{clearTimeout(timer);reject(new ImportError(503,'unavailable'));});
   child.on('close',code=>{
    clearTimeout(timer);
    if(capped||code!==0){reject(new ImportError(422,'xlsx_invalid'));return;}
    try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));}
    catch{reject(new ImportError(422,'xlsx_invalid'));}
   });
   child.stdin.end(value);
  });
  if(data.error)stop(422,data.error);
  return previewDetailed(data);
 }finally{parsing--;}
}
export function stage(pool,scope,value,workbook=false){
 return transaction(pool,scope,async(c)=>{
  const allowed=(await c.query("SELECT commerce.can_access($1,$2,ARRAY['owner','manager','content']) AS value",[scope.tenant,scope.store])).rows[0].value;
  if(!allowed)stop(404,'missing');
  const p=workbook?await previewWorkbook(value):previewRows(value);
  const slugs=[...new Set(p.valid.map(x=>x.categorySlug).filter(Boolean))];
  const known=slugs.length?new Map((await c.query('SELECT slug,label FROM commerce.categories WHERE slug=ANY($1::text[])',[slugs])).rows.map(x=>[x.slug,x.label])):new Map();
  const codes=p.valid.map(x=>x.barcode).filter(Boolean);
  const registered=codes.length?new Set((await c.query(
   'SELECT barcode FROM commerce.skus WHERE tenant_id=$1 AND store_id=$2 AND barcode=ANY($3::text[])',
   [scope.tenant,scope.store,codes])).rows.map(x=>x.barcode)):new Set();
  const errors=[...p.errors];
  p.valid.forEach((x,i)=>{
   if(x.categorySlug&&!known.has(x.categorySlug))errors.push({row:p.rowNumbers[i],code:'category_invalid'});
   if(x.barcode&&registered.has(x.barcode))errors.push({row:p.rowNumbers[i],code:'barcode_conflict'});
  });
  errors.sort((a,b)=>a.row-b.row);
  const items=p.valid.slice(0,20).map(x=>({...x,categoryLabel:known.get(x.categorySlug)??null}));
  if(errors.length)return {total:p.total,errors,batch:null,items};
  const id=randomUUID();
  await c.query('INSERT INTO commerce.catalog_imports(id,tenant_id,store_id,actor_id,draft_rows) VALUES($1,$2,$3,$4,$5::jsonb)',[id,scope.tenant,scope.store,scope.actor,JSON.stringify(p.valid)]);
  return {total:p.total,errors:[],batch:id,items};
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
