import { link,lstat,open,realpath,unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname,extname,resolve } from 'node:path';

// The operator controls the ancestors. Do not create or chmod a supplied directory.
export async function writeReviewReport(path,html){
 const target=resolve(path),dir=dirname(target);
 const info=await lstat(dir);
 if(extname(target).toLowerCase()!=='.html'||!info.isDirectory()||
    typeof process.geteuid!=='function'||info.uid!==process.geteuid()||
    (info.mode&0o077)!==0||await realpath(dir)!==dir){
  throw Object.assign(new Error('private_review_directory_required'),{code:'private_review_directory_required'});
 }
 // Publish a complete file, without replacing any existing name (including a link).
 const temp=resolve(dir,'.review-'+randomUUID()+'.tmp');
 const file=await open(temp,'wx',0o600);
 try{
  try{
   await file.writeFile(html,'utf8');
   await file.sync();
  }finally{await file.close();}
  await link(temp,target);
 }finally{await unlink(temp);}
}
