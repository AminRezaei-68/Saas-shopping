// Offline rehearsal only. Never called by the storefront or linked to an ERP.
const VERSION='inventory-rehearsal.v1';
const skuPattern=/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const shopPattern=/^[a-z0-9][a-z0-9-]{0,62}$/;
const MAX_ROWS=2000;
function exact(value,keys){
 return value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
}
function quantity(value){
 return Number.isSafeInteger(value)&&value>=0;
}
function index(snapshot,shop,kind){
 if(!exact(snapshot,['version','shop','rows'])||snapshot.version!==VERSION||snapshot.shop!==shop
    ||!Array.isArray(snapshot.rows)||snapshot.rows.length>MAX_ROWS)throw new TypeError('invalid snapshot');
 const fields=kind==='local'?['sku','stock','reservedStock','availableStock']:['sku','stock'];
 const result=new Map();
 for(const row of snapshot.rows){
  if(!exact(row,fields)||typeof row.sku!=='string'||!skuPattern.test(row.sku)
    ||!fields.slice(1).every(key=>quantity(row[key])))throw new TypeError('invalid stock row');
  if(kind==='local'&&(row.reservedStock>row.stock||row.availableStock!==row.stock-row.reservedStock))
   throw new TypeError('invalid local stock balance');
  if(result.has(row.sku))throw new TypeError('duplicate SKU');
  result.set(row.sku,row.stock);
 }
 return result;
}
export function compareInventory({shop,local,external}){
 if(typeof shop!=='string'||!shopPattern.test(shop))throw new TypeError('invalid shop');
 const present=index(local,shop,'local'),counterpart=index(external,shop,'external');
 const codes=[...new Set([...present.keys(),...counterpart.keys()])].sort();
 return {version:VERSION,shop,mode:'comparison-only',rows:codes.map(sku=>{
  const localStock=present.get(sku)??null,externalStock=counterpart.get(sku)??null;
  const status=localStock===null?'missing-local':externalStock===null?'missing-external'
   :localStock===externalStock?'equal':'different';
  return {sku,status,localStock,externalStock};
 })};
}
