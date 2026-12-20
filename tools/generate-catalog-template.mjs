import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { FileBlob, SpreadsheetFile, Workbook } from '@oai/artifact-tool';

const output=process.argv[2];
if(!output)throw new Error('Supply an output directory');
await fs.mkdir(output,{recursive:true});
const workbook=Workbook.create({defaultFont:'Tahoma'});
const sheet=workbook.worksheets.add('Catalog');
const rows=[
 ['slug','title','description','sku','variant','cash_irr','category_slug','barcode'],
 ['sample-kettle','کتری نمونه','این ردیف را با کالای خودت جایگزین کن.','000017','کرم','12500000','kitchen-appliances','00001796']
];
sheet.getRange('A1:H101').format.numberFormat='@';
sheet.getRange('A1:H2').values=rows;
sheet.getRange('A1:H1').format={fill:'#25493A',font:{name:'Tahoma',bold:true,color:'#FFFFFF'},rowHeight:23};
sheet.getRange('A2:H2').format.fill='#E7F2EC';
sheet.getRange('A2:H2').format.rowHeight=26;
for(const [letter,width] of Object.entries({A:145,B:155,C:300,D:100,E:120,F:145,G:180,H:155}))sheet.getRange(letter+'1:'+letter+'101').format.columnWidthPx=width;
sheet.freezePanes.freezeRows(1);
const xlsx=await SpreadsheetFile.exportXlsx(workbook);
await xlsx.save(output+'/catalog-template.xlsx');
const imported=await SpreadsheetFile.importXlsx(await FileBlob.load(output+'/catalog-template.xlsx'));
assert.deepEqual(imported.worksheets.getItem('Catalog').getRange('A1:H2').values,rows);
const preview=await workbook.render({sheetName:'Catalog',range:'A1:H5',scale:1,format:'png'});
await fs.writeFile(output+'/catalog-template.png',new Uint8Array(await preview.arrayBuffer()));
