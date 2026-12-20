import assert from 'node:assert/strict';
import test from 'node:test';
import {csvCell} from '../src/catalog-export.mjs';

test('catalog export serializes line breaks and keeps spreadsheet-like text literal',()=>{
 assert.equal(csvCell('نام، "نمونه"\nدوم'),'"نام، ""نمونه""\nدوم"');
 assert.equal(csvCell('  =1+1'),'"\'  =1+1"');
 assert.equal(csvCell('\u200e+123'),'"\'\u200e+123"');
 assert.equal(csvCell('\t123'),'"\'\t123"');
 assert.equal(csvCell('0012'),'"0012"');
 assert.equal(csvCell(null),'""');
});
