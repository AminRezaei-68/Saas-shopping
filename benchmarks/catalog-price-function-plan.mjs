import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

const query='SELECT * FROM commerce.public_catalog_bounded_price($1,$2,$3,$4,$5,$6,$7)';
const args=['benchmark-shop','کتری','high','800000','3000000',1,null];
function nodes(n){
 return [n,...(n.Plans??[]).flatMap(nodes)];
}
function extract(m){
 const pos=m.indexOf('plan:\n');
 if(pos<0)return null;
 try{
  const decoded=JSON.parse(m.slice(pos+6));
  return Array.isArray(decoded)?decoded[0]:decoded;
 }catch{return null;}
}
export async function inspectPriceFunction({admin,selectVisibilityPlan}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 let expected;
 for(const variant of ['existing','scoped-jit-off','outside-jit-off']){
  await selectVisibilityPlan(variant!=='existing');
  if(variant==='outside-jit-off')await admin.query('ALTER FUNCTION commerce.public_catalog_bounded_price(text,text,text,bigint,bigint,integer,text) RESET jit');
  const c=await admin.connect(),plans=[];
  const notice=entry=>{const value=extract(entry.message);if(value?.Plan)plans.push(value);};
  c.on('notice',notice);
  try{
   await c.query("LOAD 'auto_explain'");
   await c.query('BEGIN READ ONLY');
   await c.query("SET LOCAL auto_explain.log_min_duration=0; SET LOCAL auto_explain.log_analyze=on; SET LOCAL auto_explain.log_buffers=on; SET LOCAL auto_explain.log_nested_statements=on; SET LOCAL auto_explain.log_format=json; SET LOCAL client_min_messages=log; SET LOCAL statement_timeout='8500ms'");
   if(variant==='outside-jit-off')await c.query('SET LOCAL jit=off');
   await c.query('SET LOCAL ROLE commerce_runtime');
   const started=performance.now();
   let status='ok';
   try{
    const result=await c.query(query,args);
    if(variant==='existing'){assert.equal(result.rowCount,25);expected=result.rows;}
    else assert.deepEqual(result.rows,expected);
   }catch(error){
    if(error.code!=='57014'||variant==='existing')throw error;
    status='statement-timeout';
   }
   const elapsed=Math.round(performance.now()-started);
   const nested=plans.filter(p=>p.Plan['Node Type']!=='Function Scan').map(p=>({
    root:p.Plan['Node Type'],rows:p.Plan['Actual Rows'],sharedHits:p.Plan['Shared Hit Blocks']??0,
    highestLoops:nodes(p.Plan).toSorted((a,b)=>b['Actual Loops']-a['Actual Loops']).slice(0,4)
     .map(n=>({type:n['Node Type'],relation:n['Relation Name']??null,loops:n['Actual Loops']})),
   }));
   if(variant==='existing')assert.ok(nested.length,'Expected at least one nested plan from the baseline call');
   console.log(JSON.stringify({variant,status,elapsed,notices:plans.length,nested}));
  }finally{
   c.removeListener('notice',notice);
   try{await c.query('ROLLBACK');}finally{c.release(true);}
  }
 }
 await selectVisibilityPlan(false);
}

export async function inspectOrderedPriceFunction({admin,snapshotQueries}){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 const c=await admin.connect(), plans=[];
 const notice=entry=>{const value=extract(entry.message);if(value?.Plan)plans.push(value);};
 c.on('notice',notice);
 try{
  await c.query("LOAD 'auto_explain'");
  await c.query('BEGIN READ ONLY');
  await c.query("SET LOCAL auto_explain.log_min_duration=0; SET LOCAL auto_explain.log_analyze=on; SET LOCAL auto_explain.log_buffers=on; SET LOCAL auto_explain.log_nested_statements=on; SET LOCAL auto_explain.log_format=json; SET LOCAL client_min_messages=log; SET LOCAL statement_timeout='3500ms'");
  await c.query('SET LOCAL ROLE commerce_runtime');
  for(const [sort,text,page] of [['high','کتری',1],['low','',150]]){
   const values=['benchmark-shop',text,sort,'800000','3000000',page,null];
   let baseline;
   for(const [variant,sql] of [['existing',query],['ordered-fixture',snapshotQueries[sort]]]){
    const runs=[];
    for(let i=0;i<4;i++){
     plans.length=0;
     const started=performance.now(),result=await c.query(sql,values);
     if(!baseline){baseline=result.rows;assert.equal(baseline.length,25);}
     else assert.deepEqual(result.rows,baseline);
     const nested=plans.find(x=>x.Plan['Node Type']!=='Function Scan');
     assert.ok(nested,'Missing actual nested SQL plan');
     const nodesFlat=nodes(nested.Plan);
     if(i)runs.push({elapsed:Math.round(performance.now()-started),
      hits:nested.Plan['Shared Hit Blocks']??0,
      mostLoops:nodesFlat.toSorted((a,b)=>b['Actual Loops']-a['Actual Loops']).slice(0,4)
       .map(n=>({type:n['Node Type'],relation:n['Relation Name']??null,index:n['Index Name']??null,loops:n['Actual Loops'],rows:n['Actual Rows']})),
      projection:nodesFlat.filter(n=>n['Relation Name']==='benchmark_ordered_prices')
       .map(n=>({type:n['Node Type'],index:n['Index Name']??null,rows:n['Actual Rows'],loops:n['Actual Loops']})),
     });
    }
    const median=runs.toSorted((a,b)=>a.elapsed-b.elapsed)[1];
    console.log(JSON.stringify({variant,sort,page,argumentsMatched:true,...median}));
   }
  }
 }finally{
  c.removeListener('notice',notice);
  try{await c.query('ROLLBACK');}finally{c.release(true);}
 }
}
