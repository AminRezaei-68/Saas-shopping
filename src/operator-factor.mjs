// Named loopback-only preview operators. No credential material in cookie or log.
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {uuid} from './security.mjs';
import {constants,closeSync,fstatSync,fsyncSync,openSync,readFileSync,renameSync,writeFileSync} from 'node:fs';

const digits='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function enrollmentKey(key){
 if(!Buffer.isBuffer(key)||key.length!==20)throw new Error('Invalid operator key');
 const bits=Array.from(key,n=>n.toString(2).padStart(8,'0')).join('');
 return bits.match(/.{5}/g).map(group=>digits[parseInt(group,2)]).join('');
}

// RFC 6238 / 4226, six digits, 30 s. The current and previous steps only.
function matches(key,step,provided){
 const counter=Buffer.alloc(8);
 counter.writeBigUInt64BE(BigInt(step));
 const mac=createHmac('sha1',key).update(counter).digest();
 const value=(mac.readUInt32BE(mac.at(-1)&15)&0x7fffffff)%1_000_000;
 return timingSafeEqual(Buffer.from(String(value).padStart(6,'0')),provided);
}
export function operatorFactor(key,consumed=-1,save=()=>{}){
 if(!Buffer.isBuffer(key)||key.length!==20||!Number.isSafeInteger(consumed)||consumed< -1)
  throw new Error('Invalid local operator factor');
 return (input,now)=>{
  if(typeof input!=='string'||!Number.isSafeInteger(now)||now<0)return false;
  const code=input.trim().replace(/[۰-۹٠-٩]/g,d=>String(d.charCodeAt(0)&15));
  if(!/^[0-9]{6}$/.test(code))return false;
  const current=Math.floor(now/30000),provided=Buffer.from(code);
  for(const step of [current,current-1]){
   if(step<=consumed)break;
   if(!matches(key,step,provided))continue;
   // Synchronous claim before session creation, also for simultaneous requests.
   consumed=step;
   save(step);
   return true;
  }
  return false;
 };
}

function privateFile(path){
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const s=fstatSync(fd);
  if(!s.isFile()||s.uid!==process.getuid()||(s.mode&0o077)!==0||s.size>256)
   throw new Error('Expected a private operator fixture');
  return readFileSync(fd,'utf8');
 }finally{closeSync(fd);}
}
function persist(file,key,last,create){
 const dest=create?file:file+'.next';
 const fd=openSync(dest,'wx',0o600);
 try{
  writeFileSync(fd,JSON.stringify({key:key.toString('hex'),last})+'\n');
  fsyncSync(fd);
 }finally{closeSync(fd);}
 if(!create)renameSync(dest,file);
}
// Offline enrollment is explicit. Normal startup never creates a new factor.
export function enrollOperator(file){
 const key=randomBytes(20);
 persist(file,key,-1,true);
 return enrollmentKey(key);
}
export function readPrivateFactor(file){
 const {key,last}=JSON.parse(privateFile(file));
 if(typeof key!=='string'||!/^[a-f0-9]{40}$/.test(key)||!Number.isSafeInteger(last))
  throw new Error('Invalid operator enrollment');
 return {secret:Buffer.from(key,'hex'),last};
}
export function openOperatorFactor(file){
 const {secret,last}=readPrivateFactor(file);
 return operatorFactor(secret,last,step=>persist(file,secret,step,false));
}

// Resolve the active version from the freshly verified DB identity on each use.
// No fallback to a previous key if the selected file is missing or damaged.
export function versionedFactorPath(file,version){
 if(version===null)return file;
 if(!uuid(version))throw Error('Unexpected factor version');
 return file+'.'+version;
}
export function liveOperatorFactor(file){
 return (code,now,actor)=>openOperatorFactor(versionedFactorPath(file,actor.factorVersion))(code,now);
}
