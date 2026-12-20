import { transaction } from './db.mjs';
import { CatalogError } from './catalog.mjs';

const header=['product_slug','title','description','sku','variant','category_slug','price_irr','offer_status','variant_active'];
export function csvCell(value){
 let text=String(value??'');
 // Spreadsheet applications can interpret user-entered leading formula characters.
 if(/^(?:[\t\r\n]|[\p{White_Space}\p{Cf}]*[=+@-])/u.test(text))text="'"+text;
 return '"'+text.replaceAll('"','""')+'"';
}
export async function exportCatalog(pool,scope){
 return transaction(pool,scope,async(c)=>{
  const {rows:[{allowed}]}=await c.query(`SELECT commerce.can_access($1,$2,ARRAY['owner','manager']) AND EXISTS(
   SELECT 1 FROM commerce.stores WHERE tenant_id=$1 AND id=$2) AS allowed`,[scope.tenant,scope.store]);
  if(!allowed)throw new CatalogError(404,'missing');
  const {rows}=await c.query(`SELECT o.slug,o.title,o.description,k.code,k.label,c.slug AS category_slug,k.cash_irr,o.state,k.active
   FROM commerce.offers o JOIN commerce.skus k ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
   LEFT JOIN commerce.categories c ON c.id=o.category_id
   WHERE o.tenant_id=$1 AND o.store_id=$2 ORDER BY o.slug,k.code,k.id LIMIT 2001`,[scope.tenant,scope.store]);
  if(rows.length>2000)throw new CatalogError(409,'export_limit');
  return '\ufeff'+header.join(',')+'\r\n'+rows.map(x=>[x.slug,x.title,x.description,x.code,x.label,x.category_slug,x.cash_irr,x.state,x.active].map(csvCell).join(',')).join('\r\n')+(rows.length?'\r\n':'');
 });
}
