import { createHash,randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link,lstat,mkdir,open,realpath,unlink } from 'node:fs/promises';
import { dirname,isAbsolute,join,resolve,sep } from 'node:path';

export const imageLimit=4_194_304;
export class InvalidMediaFile extends Error{}
const unsafe=()=>{throw new InvalidMediaFile('Invalid private product media');};

// Validate the nearest existing ancestor before creating anything. The
// operator must still control the parents throughout the operation.
async function ensureDirectory(path,create){
 let entry;
 try{entry=await lstat(path);}
 catch(e){
  if(!create||e.code!=='ENOENT'||dirname(path)===path)throw e;
  await ensureDirectory(dirname(path),true);
  await mkdir(path,{mode:0o700}).catch(err=>{if(err.code!=='EEXIST')throw err;});
  entry=await lstat(path);
 }
 if(!entry.isDirectory()||await realpath(path)!==path)unsafe();
 return entry;
}

async function location(root,digest,create){
 if(!isAbsolute(root)||root.split(sep).includes('..')||typeof digest!=='string'||!/^[0-9a-f]{64}$/.test(digest))unsafe();
 root=resolve(root);
 const dir=join(root,digest.slice(0,2));
 for(const path of [root,dir]){
  const entry=await ensureDirectory(path,create);
  if(entry.uid!==process.getuid()||(entry.mode&0o077)!==0)unsafe();
 }
 return join(dir,digest+'.webp');
}

async function checkedBytes(path,digest){
 const entity=await lstat(path);
 if(!entity.isFile())unsafe();
 const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const info=await file.stat();
  if(!info.isFile()||info.uid!==process.getuid()||info.dev!==entity.dev||info.ino!==entity.ino||(info.mode&0o077)!==0||info.size<1||info.size>imageLimit)unsafe();
  const bytes=Buffer.alloc(info.size);
  let offset=0;
  while(offset<bytes.length){
   const {bytesRead}=await file.read(bytes,offset,bytes.length-offset,offset);
   if(!bytesRead)unsafe();
   offset+=bytesRead;
  }
  if(createHash('sha256').update(bytes).digest('hex')!==digest)unsafe();
  return bytes;
 }finally{await file.close();}
}

export async function readProductFile(root,digest){
 return checkedBytes(await location(root,digest,false),digest);
}

export async function storeProductFile(root,bytes){
 if(!bytes.length||bytes.length>imageLimit)unsafe();
 const digest=createHash('sha256').update(bytes).digest('hex');
 const path=await location(root,digest,true);
 const temp=join(dirname(path),randomUUID()+'.tmp');
 const handle=await open(temp,'wx',0o600);
 try{
  try{await handle.writeFile(bytes);}finally{await handle.close();}
  try{await link(temp,path);}
  catch(e){
   if(e.code!=='EEXIST')throw e;
   // A collision on disk is not evidence that the referenced bytes are safe to serve.
   await checkedBytes(path,digest);
  }
 }finally{await unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
 return digest;
}
