import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

export const customPriceQuery='SELECT * FROM commerce.benchmark_price_custom_plan($1,$2,$3,$4,$5,$6,$7)';
export async function installCustomPricePlan(admin){
 assert.equal(process.env.COMMERCE_PG_TEST,'1');
 assert.match(process.env.PGHOST??'',/^\/tmp\/commerce-pg\.[^/]+\/socket$/);
 const raw=await readFile(new URL('../db/053_public_catalog_bounded_price.sql',import.meta.url),'utf8');
 const argumentsList=['key','needle','ordering','minimum','maximum','page','category'];
 const [header,body,footer]=raw.split('$$');
 assert.ok(header&&body&&footer&&!footer.includes('$$'));
 assert.match(header,/LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $/);
 const positioned=body.replace(/\b(key|needle|ordering|minimum|maximum|page|category)\b/g,k=>'$'+(argumentsList.indexOf(k)+1));
 // Only the versioned checked-in SELECT is executed. Request data never enters SQL text.
 const definition=(header.replace('LANGUAGE sql STABLE','LANGUAGE plpgsql STABLE')
  .replace('SET search_path=pg_catalog AS','SET search_path=pg_catalog SET jit TO off AS')+
  '$$ BEGIN RETURN QUERY EXECUTE $select$'+positioned+'$select$ USING '+argumentsList.join(',')+'; END $$'+footer)
  .replaceAll('public_catalog_bounded_price','benchmark_price_custom_plan');
 await admin.query(definition);
}
