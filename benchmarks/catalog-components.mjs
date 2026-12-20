import assert from 'node:assert/strict';

export async function inspectCatalogComponents(admin){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 const shapes=[
  {name:'category_options',signature:'commerce.public_shop_categories(text)',args:{key:['text','benchmark-shop']}},
  {name:'priced_category',signature:'commerce.public_catalog_page(text,text,text,bigint,bigint,integer,text)',
   args:{key:['text','benchmark-shop'],needle:['text','کتری'],ordering:['text','low'],minimum:['bigint',1000000],
    maximum:['bigint',3000000],page:['int',1],category:['text','home']}},
  {name:'priced_general',signature:'commerce.public_catalog_page(text,text,text,bigint,bigint,integer,text)',
   args:{key:['text','benchmark-shop'],needle:['text','کتری'],ordering:['text','low'],minimum:['bigint',1000000],
    maximum:['bigint',3000000],page:['int',1],category:['text',null]}}
 ];
 const report=[];
 const component=await admin.connect();
 try{
  await component.query('BEGIN READ ONLY');
  await component.query('SET LOCAL ROLE commerce_public_reader');
  await component.query("SET LOCAL statement_timeout='5s'");
  await component.query('SET LOCAL search_path=pg_catalog');
  for(const {name,signature,args} of shapes){
   const {rows:[source]}=await component.query(`SELECT prosrc,prosecdef,pg_get_userbyid(proowner) AS owner
    FROM pg_catalog.pg_proc WHERE oid=$1::regprocedure`,[signature]);
   assert.equal(source.owner,'commerce_public_reader');
   assert.equal(source.prosecdef,true);
   const fields=Object.keys(args);
   const inner=source.prosrc.replace(new RegExp('\\b('+fields.join('|')+')\\b','g'),
    field=>'$'+(fields.indexOf(field)+1)+'::'+args[field][0]);
   const values=fields.map(field=>args[field][1]);
   const p=[],planNodes=new Map();
   for(let iteration=0;iteration<10;iteration++){
    const {rows:[row]}=await component.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+inner,values);
    const plan=row['QUERY PLAN'][0];
    assert.equal(plan.Plan['Actual Rows'],name==='category_options'?4:25);
    if(iteration===0)continue;
    p.push(plan['Execution Time']);
    if(iteration===9){
     function walk(node){
      const label=[node['Node Type'],node['Relation Name'],node['Index Name'],node['Subplan Name']].filter(Boolean).join(':');
      const existing=planNodes.get(label)??{calls:0,rows:0,ms:0};
      const calls=node['Actual Loops']??0;
      existing.calls+=calls;
      existing.rows+=calls*(node['Actual Rows']??0);
      existing.ms+=calls*(node['Actual Total Time']??0);
      planNodes.set(label,existing);
      for(const child of node.Plans??[])walk(child);
     }
     walk(plan.Plan);
    }
   }
   p.sort((a,b)=>a-b);
   const nodes=[...planNodes.entries()].sort((a,b)=>b[1].ms-a[1].ms).slice(0,12)
    .map(([node,n])=>({node,calls:n.calls,rows:n.rows,inclusiveMs:Number(n.ms.toFixed(2))}));
   report.push({name,rows:name==='category_options'?4:25,medianSqlMs:p[4],maxSqlMs:p.at(-1),nodes});
  }
  await component.query('ROLLBACK');
 }finally{component.release(true);}
 return report;
}
