import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

export async function compareTextCandidate({admin,runtime,url,search,concurrency,rounds}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 const raw=await readFile(new URL('../db/048_public_catalog_category_index.sql',import.meta.url),'utf8');
 const original=raw.slice(raw.indexOf('CREATE OR REPLACE FUNCTION'),raw.indexOf('COMMIT;'));
 const occurrence='strpos(o.search_title,needle)>0';
 assert.equal(original.split(occurrence).length,3);
 const trigram=original.replaceAll(occurrence,`(length(needle)<3 OR o.search_title LIKE
  '%'||replace(replace(replace(needle,'!','!!'),'%','!%'),'_','!_')||'%' ESCAPE '!')
  AND strpos(o.search_title,needle)>0`);
 const enable="CREATE INDEX benchmark_persian_text ON commerce.offers USING gin(search_title public.gin_trgm_ops) WHERE state='published';";
 const disable="DROP INDEX IF EXISTS commerce.benchmark_persian_text;";
 await admin.query('CREATE EXTENSION pg_trgm WITH SCHEMA public');
 await admin.query(`UPDATE commerce.offers SET title=CASE slug WHEN 'own-2' THEN 'نمونه %_! واقعی' ELSE 'نمونه abc معمولی' END,
   search_title=CASE slug WHEN 'own-2' THEN 'نمونه %_! واقعی' ELSE 'نمونه abc معمولی' END
   WHERE slug IN ('own-2','own-3')`);
 const cases=[
  ['benchmark-shop','کتری','low',1000000,3000000,1,'home'],['benchmark-shop','کتری آزمون 1','low',null,null,1,'home'],
  ['benchmark-shop','کت','recent',null,null,2,null],['benchmark-shop','','high',null,null,1,null],
  ['benchmark-shop','%_!','recent',null,null,1,null],['benchmark-shop','%','recent',null,null,1,null],
  ['benchmark-shop','نمونه abc','recent',null,null,1,null],['benchmark-shop','پیدا نمی‌شود','recent',null,null,1,null],
  ['benchmark-other','کتری','high',null,null,3,null],['missing-shop','کتری','recent',null,null,1,null]
 ];
 const listSql='SELECT * FROM commerce.public_catalog_page($1,$2,$3,$4,$5,$6,$7)';
 const getRows=()=>Promise.all(cases.map(args=>runtime.query(listSql,args).then(x=>x.rows)));
 const expected=await getRows();
 assert.equal(expected[0].length,25);
 assert.equal(expected[1].length,25);
 assert.deepEqual(expected[4].map(x=>x.slug),['own-2']);
 assert.deepEqual(expected[5].map(x=>x.slug),['own-2']);
 assert.deepEqual(expected[9],[]);
 const getRole=async()=> (await admin.query(`SELECT proowner,prosecdef,proacl::text,proconfig FROM pg_catalog.pg_proc
   WHERE oid='commerce.public_catalog_page(text,text,text,bigint,bigint,integer,text)'::regprocedure`)).rows[0];
 const auth=await getRole(),result=[];
 const destinations=[['broad',url],['selective',new URL(url)]];
 destinations[1][1].searchParams.set('q','کتری آزمون 1');
 for(const [name,sql] of [['baseline',disable+original],['text_index',enable+trigram],['text_index',trigram],['baseline',disable+original]]){
  await admin.query(sql);
  assert.deepEqual(await getRole(),auth);
  assert.deepEqual(await getRows(),expected);
  for(const [queryShape,target] of destinations){
   await search(target);
   const times=[];
   for(let i=0;i<rounds;i++)times.push(...await Promise.all(Array.from({length:concurrency},()=>search(target))));
   times.sort((a,b)=>a-b);
   const p=q=>Number(times[Math.ceil(times.length*q)-1].toFixed(1));
   result.push({name,queryShape,requests:times.length,p50Ms:p(.5),p95Ms:p(.95)});
  }
 }
 return {textIndexComparison:result,matchingSqlCases:cases.length,concurrency};
}
