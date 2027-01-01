// Owner-side setup for a private, disposable preview. Never run as a web route.
import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {userInfo} from 'node:os';
import {fileURLToPath} from 'node:url';
import {lstat} from 'node:fs/promises';
import pg from 'pg';
import {requireFactorDirectory} from '../src/operator-factor.mjs';

const directory=new URL('../.local/preview/',import.meta.url),socket=new URL('socket/',directory);
if(!process.getuid()||process.argv.length!==2||!process.stdin.isTTY||!process.stdout.isTTY||process.env.COMMERCE_PREVIEW_DEMO!=='1')
 throw Error('Private preview and interactive terminal required');
requireFactorDirectory(fileURLToPath(directory));
for(const path of [directory,socket]){
 const s=await lstat(path);
 if(!s.isDirectory()||s.uid!==process.getuid()||(s.mode&0o077)!==0)throw Error('Private preview required');
}
const pool=new pg.Pool({host:fileURLToPath(socket),port:5432,user:userInfo().username,database:'commerce_preview',
 connectionTimeoutMillis:1500,statement_timeout:5000,lock_timeout:3000});
const rl=createInterface({input:process.stdin,output:new Writable({write(_c,_e,cb){cb();}}),terminal:true,historySize:0});
async function ask(label,trim=true){
 process.stdout.write(label+' ');
 try{
  const value=await rl.question('',{signal:AbortSignal.timeout(90000)});
  return trim?value.trim():value;
 }
 finally{process.stdout.write('\n');}
}

export {directory,pool,ask};
export async function closeTerminal(){rl.close();await pool.end();}
