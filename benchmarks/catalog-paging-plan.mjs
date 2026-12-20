import assert from 'node:assert/strict';

export async function inspectCatalogPaging(admin){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 const client=await admin.connect();
 try{
  await client.query('BEGIN READ ONLY');
  await client.query('SET LOCAL ROLE commerce_public_reader');
  await client.query("SET LOCAL statement_timeout='5s'");
  await client.query('SET LOCAL search_path=pg_catalog');
  const args=['key','needle','ordering','minimum','maximum','page','category'];
  const types=['text','text','text','bigint','bigint','int','text'];
  const expand=source=>source.replace(/\b(key|needle|ordering|minimum|maximum|page|category)\b/g,
   field=>'$'+(args.indexOf(field)+1)+'::'+types[args.indexOf(field)]);
  async function source(signature){
   const {rows:[row]}=await client.query(`SELECT prosrc,prosecdef,pg_get_userbyid(proowner) AS owner
    FROM pg_catalog.pg_proc WHERE oid=$1::regprocedure`,[signature]);
   assert.equal(row.owner,'commerce_public_reader');
   assert.equal(row.prosecdef,true);
   return row.prosrc;
  }
  const signature='(text,text,text,bigint,bigint,integer,text)';
  const generic=expand(await source('commerce.public_catalog_page'+signature));
  const bounded=expand(await source('commerce.public_catalog_bounded_price'+signature));
  const first=await source('commerce.public_catalog_first_page(text)');
  assert.equal(first.match(/LIMIT 25/g)?.length,1);
  // Prototype only: page the eligible offers in index order before reading their prices.
  const recent=first.replace(/\bkey\b/g,'$1::text')
   .replace('LIMIT 25','LIMIT 25 OFFSET greatest(0,least(coalesce($2::int,1),250)-1)*24');
  const sql={generic,bounded,recentPrototype:recent};
  const scenarios=[
   ...[1,50,195,198,199].map(page=>({name:'recent-'+page,shape:'recentPrototype',page,rows:Math.max(0,Math.min(25,4750-24*(page-1)))})),
   ...[1,20,41].map(page=>({name:'matching-price-'+page,shape:'bounded',needle:'کتری',page,rows:Math.min(25,1000-24*(page-1))})),
   ...[1,50,195].map(page=>({name:'broad-price-'+page,shape:'bounded',needle:'',page,rows:25})),
  ];
  const report=[];
  for(const {name,shape,needle='',page,rows:expected} of scenarios){
   const priced=shape==='bounded';
   const inputs=['benchmark-shop',needle,priced?'low':'recent',priced?1000000:null,priced?3000000:null,page,null];
   const params={generic:inputs,bounded:inputs,recentPrototype:[inputs[0],page]};
   const baseline=(await client.query(sql.generic,params.generic)).rows;
   assert.equal(baseline.length,expected);
   for(const row of baseline){
    assert.match(row.slug,/^own-\d+$/,name);
    assert.equal(String(row.price),'2000000',name+': '+row.slug);
   }
   assert.deepEqual((await client.query(sql[shape],params[shape])).rows,baseline,`${name} rows, ordering and visible price`);
   const samples={generic:[],[shape]:[]};
   for(let iteration=0;iteration<10;iteration++){
    const order=iteration%2===0?['generic',shape]:[shape,'generic'];
    for(const variant of order){
     const {rows:[row]}=await client.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+sql[variant],params[variant]);
     const plan=row['QUERY PLAN'][0];
     assert.equal(plan.Plan['Actual Rows'],expected);
     if(iteration>0)samples[variant].push(plan);
    }
   }
   const stats=Object.fromEntries(Object.entries(samples).map(([variant,plans])=>{
    plans.sort((a,b)=>a['Execution Time']-b['Execution Time']);
    const median=plans[4], root=median.Plan;
    return [variant,{medianSqlMs:median['Execution Time'],maxSqlMs:plans.at(-1)['Execution Time'],
     sharedBlockHits:root['Shared Hit Blocks'],sharedBlockReads:root['Shared Read Blocks']}];
   }));
   report.push({name,rows:expected,...stats});
  }
  await client.query('ROLLBACK');
  return report;
 }finally{client.release(true);}
}
