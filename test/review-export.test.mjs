import assert from 'node:assert/strict';
import test from 'node:test';
import { chmod,mkdtemp,readFile,readdir,realpath,rm,stat,symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeReviewReport } from '../src/review-export.mjs';

async function folder(t){
 const dir=await mkdtemp(join(await realpath(tmpdir()),'private-queue-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 return dir;
}

test('review export refuses shared folders, directory aliases and non-HTML paths',async t=>{
 const dir=await folder(t),parent=await folder(t),alias=join(parent,'alias');
 await symlink(dir,alias);
 const reject=path=>assert.rejects(writeReviewReport(path,'private'),{code:'private_review_directory_required'});
 await reject(join(dir,'report.txt'));
 await reject(join(alias,'report.html'));
 await chmod(dir,0o750);
 await reject(join(dir,'report.html'));
 assert.deepEqual(await readdir(dir),[]);
});

test('concurrent reports have one complete winner, with no replacement or leftovers',async t=>{
 const dir=await folder(t),file=join(dir,'report.html');
 const bodies=['گزارش یک','گزارش دو'];
 const results=await Promise.allSettled(bodies.map(html=>writeReviewReport(file,html)));
 const winner=results.findIndex(x=>x.status==='fulfilled');
 assert.notEqual(winner,-1);
 assert.equal(results[1-winner].reason.code,'EEXIST');
 assert.equal((await stat(file)).mode&0o777,0o600);
 assert.equal(await readFile(file,'utf8'),bodies[winner]);
 const alias=join(dir,'link.html');
 await symlink(file,alias);
 await assert.rejects(writeReviewReport(alias,'overwrite'),{code:'EEXIST'});
 assert.equal(await readFile(file,'utf8'),bodies[winner]);
 await assert.rejects(writeReviewReport(join(dir,'invalid.html'),{}),{code:'ERR_INVALID_ARG_TYPE'});
 assert.deepEqual((await readdir(dir)).sort(),['link.html','report.html']);
});
