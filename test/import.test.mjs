import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCsv,previewRows} from '../src/catalog-import.mjs';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
const header='slug,title,description,sku,variant,cash_irr';
test('CSV parser handles BOM, quotes, Persian UTF-8, and newlines',()=>{
 assert.deepEqual(parseCsv('\ufeff'+header+'\r\nnew-one,"عنوان, نمونه","متن\n""نقل قول""",A-1,مدل,2000\r\n'),[
  ['new-one','عنوان, نمونه','متن\n"نقل قول"','A-1','مدل','2000']
 ]);
 assert.throws(()=>parseCsv(header+'\nnew-one,"unfinished'),{code:'import_invalid'});
 assert.throws(()=>parseCsv(header+'\n'+('new-one,نمونه,,A-1,عادی,1000\n').repeat(101)),{code:'import_limit'});
});
test('CSV preview detects row validation and duplicates before any write',()=>{
 const x=previewRows(header+'\nnew-one,نمونه,,A-1,عادی,1000\nnew-two,نمونه,,A-1,عادی,2000\nnew-three,نمونه,,A-3,عادی,1.2');
 assert.equal(x.total,3);assert.equal(x.valid.length,1);
 assert.deepEqual(x.errors,[{row:3,code:'duplicate_in_file'},{row:4,code:'invalid_fields'}]);
});
test('category CSV accepts seven columns and preserves physical line numbers',()=>{
 const value=header+',category_slug\r\nnew-one,"عنوان\r\nنمونه",,A-1,عادی,1000,kitchen-appliances\r\n\r\nnew-two,نمونه,,A-2,عادی,1000,invalid category';
 const p=previewRows(value);
 assert.equal(p.valid[0].categorySlug,'kitchen-appliances');
 assert.deepEqual(p.rowNumbers,[2]);
 assert.deepEqual(p.errors,[{row:5,code:'category_invalid'}]);
});

test('optional barcode CSV keeps zeroes and detects normalized duplicates',()=>{
 const p=previewRows(header+',category_slug,barcode\nnew-one,نمونه,,A-1,عادی,1000,,۰۰۰۹۸\nnew-two,نمونه,,A-2,عادی,2000,,00098\nnew-three,نمونه,,A-3,عادی,3000,,invalid');
 assert.equal(p.valid[0].barcode,'00098');
 assert.deepEqual(p.errors,[{row:3,code:'duplicate_in_file'},{row:4,code:'barcode_invalid'}]);
});
test('XLSX barcode template preserves text and rejects numeric coercion',async()=>{
 const sample=await readFile(new URL('../src/assets/catalog-template.xlsx',import.meta.url));
 const parseFile=input=>{
  const result=spawnSync('/usr/bin/python3',['-I','-B','src/catalog_xlsx.py'],{input,maxBuffer:256*1024});
  assert.equal(result.status,0);return JSON.parse(result.stdout.toString('utf8'));
 };
 const preview=parseFile(sample);
 assert.equal(preview.arity,8);assert.equal(preview.rows[0].cells[7],'00001796');
 assert.equal(preview.rows[0].error,null);
 const rewrite=spawnSync('/usr/bin/python3',['-I','-B','-c',`
import io,sys
from zipfile import ZipFile
from xml.etree import ElementTree as E
n='{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
out=io.BytesIO()
with ZipFile(io.BytesIO(sys.stdin.buffer.read())) as source, ZipFile(out,'w') as dest:
 for member in source.infolist():
  data=source.read(member)
  if member.filename=='xl/worksheets/sheet1.xml':
   root=E.fromstring(data)
   cell=next(c for c in root.iter(n+'c') if c.attrib.get('r')=='H2')
   cell.attrib.pop('t',None);cell.find(n+'v').text='1796'
   data=E.tostring(root,encoding='utf-8')
  dest.writestr(member,data)
sys.stdout.buffer.write(out.getvalue())
`],{input:sample,maxBuffer:512*1024});
 assert.equal(rewrite.status,0);
 assert.equal(parseFile(rewrite.stdout).rows[0].error,'text_cell_required');
});
