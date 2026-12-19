import { randomBytes, scrypt as cb, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
const scrypt=promisify(cb);
const options={N:2**15,r:8,p:3,maxmem:64*1024*1024};
const fallback='0123456789abcdef0123456789abcdef.'+'0'.repeat(128);
export const uuid=(x)=>typeof x==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
export const email=(x)=>typeof x==='string' && x.length<=254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x);
export const digest=(x)=>createHash('sha256').update(x).digest('hex');
export const token=()=>randomBytes(32).toString('base64url');
export const tokenFormat=(x)=>typeof x==='string' && /^[A-Za-z0-9_-]{43}$/.test(x);
export const passwordInput=(x)=>typeof x==='string' && x.length>=12 && Buffer.byteLength(x)<=256;
export async function hashPassword(p){
 if(!passwordInput(p)) throw new Error('Password length must be 12-256 bytes/characters.');
 const salt=randomBytes(16);
 return salt.toString('hex')+'.'+(await scrypt(p,salt,64,options)).toString('hex');
}
export async function verifyPassword(p, stored){
 if(!passwordInput(p)) return false;
 const valid=typeof stored==='string' && /^[a-f0-9]{32}\.[a-f0-9]{128}$/.test(stored);
 const [salt,value]=(valid?stored:fallback).split('.');
 const actual=await scrypt(p,Buffer.from(salt,'hex'),64,options);
 return timingSafeEqual(actual,Buffer.from(value,'hex')) && valid;
}
export class LoginBudget {
 #events=new Map(); #window; #limit; #cap;
 constructor({window=15*60_000, limit=8, cap=4096}={}){this.#window=window;this.#limit=limit;this.#cap=cap;}
 take(key,now=Date.now()){
  const old=this.#events.get(key);
  if(old && old.until>now){if(old.count>=this.#limit)return false;old.count++;return true;}
  if(this.#events.size>=this.#cap){
   for(const [k,v] of this.#events)if(v.until<=now)this.#events.delete(k);
   if(this.#events.size>=this.#cap)return false;
  }
  this.#events.set(key,{count:1,until:now+this.#window});return true;
 }
}
