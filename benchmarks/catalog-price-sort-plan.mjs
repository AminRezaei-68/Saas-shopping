import assert from 'node:assert/strict';
import { loadavg } from 'node:os';

const args=['key','needle','ordering','minimum','maximum','page','category'];
const types=['text','text','text','bigint','bigint','int','text'];
const parameterize=source=>source.replace(/\b(key|needle|ordering|minimum|maximum|page|category)\b/g,
 field=>'$'+(args.indexOf(field)+1)+'::'+types[args.indexOf(field)]);
const rounds=7;
const cases=[
 {name:'high-with-text',sort:'high',q:'کتری',p:1,min:'800000',max:'3000000'},
 {name:'high-without-text',sort:'high',q:'',p:1,min:'800000',max:'3000000'},
 {name:'high-without-text-narrow',sort:'high',q:'',p:1,min:'1800000',max:'2100000'},
 {name:'low-deep-without-text',sort:'low',q:'',p:150,min:'800000',max:'3000000'},
];
const ms=x=>Number(x.toFixed(3));
function costNodes(node){
 const children=(node.Plans??[]);
 const time=n=>n['Actual Total Time']*n['Actual Loops'];
 const exclusive=Math.max(0,time(node)-children.reduce((sum,n)=>sum+time(n),0));
 return [{
  type:node['Node Type'],relation:node['Relation Name']??null,index:node['Index Name']??null,
  stage:node['Subplan Name']??node['CTE Name']??null,
  approxSelfMs:ms(exclusive),totalMs:ms(time(node)),
  rows:node['Actual Rows'],loops:node['Actual Loops'],
  hits:node['Shared Hit Blocks']??0,reads:node['Shared Read Blocks']??0,
  tempWrites:node['Temp Written Blocks']??0,sort:node['Sort Method']??null,
 },...children.flatMap(costNodes)];
}

export async function inspectPriceSort({admin,runtime,variant='existing-policy',diagnoseJit=false,jitOff=false}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 const signature='commerce.public_catalog_bounded_price(text,text,text,bigint,bigint,integer,text)';
 const c=await admin.connect();
 try{
  await c.query('BEGIN READ ONLY');
  await c.query('SET LOCAL ROLE commerce_public_reader');
  await c.query("SET LOCAL statement_timeout='5s'");
  await c.query('SET LOCAL search_path=pg_catalog');
  if(jitOff)await c.query('SET LOCAL jit=off');
  const {rows:[setting]}=await c.query('SHOW jit');
  const source=(await c.query('SELECT prosrc,prosecdef,pg_get_userbyid(proowner) AS owner FROM pg_proc WHERE oid=$1::regprocedure',[signature])).rows[0];
  assert.equal(source.owner,'commerce_public_reader');
  assert.equal(source.prosecdef,true);
  const statement=parameterize(source.prosrc);
  for(const {name,sort,q,p,min,max} of diagnoseJit?cases.filter(x=>['high-with-text','low-deep-without-text'].includes(x.name)):cases){
   const inputs=['benchmark-shop',q,sort,min,max,p,null],start=loadavg()[0];
   const expected=(await runtime.query('SELECT * FROM commerce.public_catalog_page($1,$2,$3,$4,$5,$6,$7)',inputs)).rows;
   assert.equal(expected.length,25);
   // The SQL function declares cash_irr as an output column; its inline body calls it price.
   const scoped=(await c.query(statement,inputs)).rows.map(({price,...row})=>({...row,cash_irr:price}));
   assert.deepEqual(scoped,expected);
   assert.ok(scoped.every(row=>/^own-\d+$/.test(row.slug)));
   const plans=[];
   for(let iteration=0;iteration<rounds+1;iteration++){
    const {rows:[row]}=await c.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+statement,inputs);
    const plan=row['QUERY PLAN'][0];
    assert.equal(plan.Plan['Actual Rows'],expected.length);
    if(iteration)plans.push(plan);
   }
   plans.sort((a,b)=>a['Execution Time']-b['Execution Time']);
   const median=plans[Math.floor(plans.length/2)];
   const root=median.Plan, hitters=costNodes(root);
   const expensive=hitters.toSorted((a,b)=>b.approxSelfMs-a.approxSelfMs).slice(0,6);
   const repeated=hitters.toSorted((a,b)=>b.loops-a.loops).slice(0,3);
   console.log(JSON.stringify({variant,name,rounds,rows:expected.length,minimumSqlMs:ms(plans[0]['Execution Time']),
    medianSqlMs:ms(median['Execution Time']),maximumSqlMs:ms(plans.at(-1)['Execution Time']),
    planningMs:ms(median['Planning Time']),jit:setting.jit,jitMs:median.JIT?.Timing?.Total??null,hits:root['Shared Hit Blocks'],reads:root['Shared Read Blocks'],
    tempWrites:root['Temp Written Blocks']??0,loadStart:start,loadEnd:loadavg()[0],expensive,repeated}));
  }
  await c.query('ROLLBACK');
 }finally{c.release(true);}
}
