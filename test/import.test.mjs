import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCsv,previewRows} from '../src/catalog-import.mjs';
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
