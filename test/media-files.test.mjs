import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir,mkdtemp,rm,chmod,symlink,rename,readdir,truncate,writeFile,readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { imageLimit,readProductFile,storeProductFile,InvalidMediaFile } from '../src/media-files.mjs';

async function sample(t){
 const root=await mkdtemp(join(tmpdir(),'commerce-image-check-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const bytes=Buffer.from('synthetic bytes at the storage boundary');
 const digest=await storeProductFile(root,bytes),dir=join(root,digest.slice(0,2));
 return {root,bytes,digest,dir,path:join(dir,digest+'.webp')};
}

test('private media: concurrent writers share immutable content and leave no temp files',async t=>{
 const {root,bytes,digest,dir}=await sample(t);
 const ids=await Promise.all(Array.from({length:8},()=>storeProductFile(root,bytes)));
 assert.deepEqual([...new Set(ids)],[digest]);
 assert.deepEqual(await readdir(dir),[digest+'.webp']);
 assert.deepEqual(await readProductFile(root,digest),bytes);
 await assert.rejects(readProductFile(root,'invalid'),InvalidMediaFile);
 await assert.rejects(readProductFile('relative',digest),InvalidMediaFile);
});

test('private media: a bad existing file is neither served nor reused nor overwritten',async t=>{
 const {root,bytes,digest,dir,path}=await sample(t);
 const reject=async()=>{
  await assert.rejects(readProductFile(root,digest),InvalidMediaFile);
  await assert.rejects(storeProductFile(root,bytes),InvalidMediaFile);
  assert.deepEqual(await readdir(dir),[digest+'.webp']);
 };
 for(const item of [root,dir,path]){
  await chmod(item,item===path?0o644:0o755);
  await reject();
  await chmod(item,item===path?0o600:0o700);
 }
 const changed=Buffer.from(bytes);changed[0]^=1;
 await writeFile(path,changed);await reject();
 assert.deepEqual(await readFile(path),changed);
 await truncate(path,imageLimit+1);await reject();
 await truncate(path,0);await reject();
});

test('private media: reject links at root, shard and file even when contents match',async t=>{
 for(const name of ['root','dir','path']){
  const fixture=await sample(t),{root,digest,bytes}=fixture;
  const original=fixture[name],moved=original+'.saved';
  await rename(original,moved);
  if(name==='root')t.after(()=>rm(moved,{recursive:true,force:true}));
  await symlink(moved,original);
  await assert.rejects(readProductFile(root,digest),InvalidMediaFile);
  await assert.rejects(storeProductFile(root,bytes),InvalidMediaFile);
 }
});

test('private media: reject intermediate links before creating a missing root or using an existing one',async t=>{
 const base=await mkdtemp(join(tmpdir(),'private-path-'));
 t.after(()=>rm(base,{recursive:true,force:true}));
 const actual=join(base,'actual'),alias=join(base,'alias');
 await mkdir(actual,{mode:0o700});
 await symlink(actual,alias,'dir');
 const bytes=Buffer.from('local fixture'),root=join(alias,'nested','images');
 await assert.rejects(storeProductFile(root,bytes),InvalidMediaFile);
 assert.deepEqual(await readdir(actual),[]);
 const direct=join(actual,'nested','images');
 const digest=await storeProductFile(direct,bytes);
 await assert.rejects(readProductFile(root,digest),InvalidMediaFile);
 await assert.rejects(storeProductFile(root,bytes),InvalidMediaFile);
 assert.deepEqual(await readProductFile(direct,digest),bytes);
});
