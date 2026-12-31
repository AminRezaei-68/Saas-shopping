import { randomUUID } from 'node:crypto';
import { readProductFile,storeProductFile,InvalidMediaFile,imageLimit } from './media-files.mjs';
import sharp from 'sharp';
import { transaction } from './db.mjs';

export class MediaError extends Error{constructor(status,code){super(code);this.code=code;this.status=status;}}
const stop=(s,c)=>{throw new MediaError(s,c);};
const max=2*1024*1024;
const signature=b=>{
 if(b.length>=3&&b[0]===255&&b[1]===216&&b[2]===255)return 'jpeg';
 if(b.length>=8&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'png';
 if(b.length>=12&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return 'webp';
 return null;
};
let processing=0;
export async function encodeProductImage(input,declared){
 if(!Buffer.isBuffer(input)||input.length>max)stop(413,'size');
 const kind=signature(input);
 if(!kind||declared!=='image/'+kind)stop(415,'image_invalid');
 if(processing>=2)stop(429,'busy');
 processing++;
 try{
  const parser=sharp(input,{failOn:'warning',limitInputPixels:8_000_000,limitInputChannels:4});
  const m=await parser.metadata();
  if(m.format!==kind||!m.width||!m.height||m.width>4096||m.height>4096||m.width*m.height>8_000_000||(m.pages??1)>1)stop(415,'image_invalid');
  const bytes=await parser.autoOrient().resize({width:1600,height:1600,fit:'inside',withoutEnlargement:true})
   .webp({quality:82,effort:3}).timeout({seconds:4}).toBuffer();
  if(bytes.length>imageLimit)stop(413,'size');
  return bytes;
 }catch(e){if(e instanceof MediaError)throw e;stop(415,'image_invalid');}
 finally{processing--;}
}
async function requireCatalogAccess(c,tenant,store){
  const allowed=(await c.query("SELECT commerce.can_access($1,$2,ARRAY['owner','manager','content']) AS value",[tenant,store])).rows[0].value;
  if(!allowed)stop(404,'missing');
}
export async function attachImage(pool,root,scope,input,kind,caption=''){
 if(typeof caption!=='string'||[...caption].length>160)stop(422,'invalid');
 const {actor,tenant,store,offer}=scope;
 return transaction(pool,{actor,tenant,store},async(c)=>{
  await requireCatalogAccess(c,tenant,store);
  const found=(await c.query('SELECT id FROM commerce.offers WHERE tenant_id=$1 AND store_id=$2 AND id=$3',[tenant,store,offer])).rowCount;
  if(!found)stop(404,'missing');
  // Concurrency cap + per-offer quota serializes reference writes independently of global dedup.
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,1))',[offer]);
  const count=(await c.query('SELECT count(*)::int AS value FROM commerce.product_media WHERE tenant_id=$1 AND store_id=$2 AND offer_id=$3',[tenant,store,offer])).rows[0].value;
  if(count>=20)stop(409,'image_limit');
  const bytes=await encodeProductImage(input,kind);
  const digest=await storeProductFile(root,bytes);
  await c.query('INSERT INTO commerce.product_blobs(digest,bytes) VALUES($1,$2) ON CONFLICT DO NOTHING',[digest,bytes.length]);
  const id=randomUUID();
  await c.query('INSERT INTO commerce.product_media(id,tenant_id,store_id,offer_id,blob_digest,caption) VALUES($1,$2,$3,$4,$5,$6)',[id,tenant,store,offer,digest,caption.trim()]);
  return {id,caption:caption.trim()};
 });
}
export async function listImages(pool,{actor,tenant,store,offer}){
 return transaction(pool,{actor,tenant,store},async(c)=>{
  await requireCatalogAccess(c,tenant,store);
  const found=(await c.query('SELECT id FROM commerce.offers WHERE tenant_id=$1 AND store_id=$2 AND id=$3',[tenant,store,offer])).rowCount;
  if(!found)stop(404,'missing');
  return (await c.query('SELECT id,caption,created_at FROM commerce.product_media WHERE tenant_id=$1 AND store_id=$2 AND offer_id=$3 ORDER BY created_at,id LIMIT 20',[tenant,store,offer])).rows;
 });
}
export async function removeImage(pool,{actor,tenant,store,offer,id}){
 return transaction(pool,{actor,tenant,store},async(c)=>{
  await requireCatalogAccess(c,tenant,store);
  const r=await c.query('DELETE FROM commerce.product_media WHERE tenant_id=$1 AND store_id=$2 AND offer_id=$3 AND id=$4',[tenant,store,offer,id]);
  if(!r.rowCount)stop(404,'missing');
 });
}
export async function publicImage(pool,root,key,product,id){
 const digest=(await pool.query('SELECT commerce.public_image($1,$2,$3) AS digest',[key,product,id])).rows[0].digest;
 if(!digest)stop(404,'missing');
 try{return await readProductFile(root,digest);}
 catch(e){
  if(e instanceof InvalidMediaFile||['ENOENT','ENOTDIR','ELOOP','EACCES'].includes(e.code))stop(404,'missing');
  throw e;
 }
}
export async function binaryImageBody(req){
 const kind=req.headers['content-type']?.split(';')[0];
 if(!['image/jpeg','image/webp','image/png'].includes(kind))stop(415,'image_invalid');
 if(Number(req.headers['content-length'])>max)stop(413,'size');
 let size=0;const chunks=[];
 for await(const part of req){size+=part.length;if(size>max)stop(413,'size');chunks.push(part);}
 return {bytes:Buffer.concat(chunks),kind};
}
