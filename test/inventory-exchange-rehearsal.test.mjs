import test from 'node:test';
import assert from 'node:assert/strict';
import {compareInventory} from '../tools/inventory-exchange-rehearsal.mjs';

const shop='demo-sarv';
const snapshot=(rows,override={})=>({version:'inventory-rehearsal.v1',shop,rows,...override});
const localRow=(sku,stock,reservedStock=0)=>({sku,stock,reservedStock,availableStock:stock-reservedStock});
const row=(sku,stock)=>({sku,stock});

test('compare physical stock without treating reserved or missing stock as zero',()=>{
 const local=snapshot([localRow('B',0),localRow('00017',8,3),localRow('A',2)]);
 const external=snapshot([row('C',0),row('00017',8),row('A',4)]);
 const before=structuredClone({local,external});
 const compared=compareInventory({shop,local,external});
 assert.deepEqual(compared.rows,[
  {sku:'00017',status:'equal',localStock:8,externalStock:8},
  {sku:'A',status:'different',localStock:2,externalStock:4},
  {sku:'B',status:'missing-external',localStock:0,externalStock:null},
  {sku:'C',status:'missing-local',localStock:null,externalStock:0}
 ]);
 assert.equal(compared.mode,'comparison-only');
 assert.deepEqual({local,external},before);
 assert.deepEqual(compareInventory({shop,local:snapshot([...local.rows].reverse()),external}),compared);
});

test('reject other stores, unknown version, and fields that may expose customer data',()=>{
 const local=snapshot([localRow('A',1)]);
 for(const external of [snapshot([row('A',1)],{shop:'other-shop'}),snapshot([],{version:'future'}),
    snapshot([{...row('A',1),email:'test@example.invalid'}])]){
  assert.throws(()=>compareInventory({shop,local,external}),/invalid/);
 }
});

test('reject duplicates, coerced numbers, invalid arithmetic and oversized exchanges',()=>{
 const external=snapshot([row('A',1)]);
 const local=snapshot([localRow('A',1)]);
 assert.throws(()=>compareInventory({shop,local,external:snapshot([row('A',1),row('A',1)])}),/duplicate/);
 for(const stock of [-1,1.2,'1',Number.MAX_SAFE_INTEGER+1]){
  assert.throws(()=>compareInventory({shop,local,external:snapshot([row('A',stock)])}),/invalid stock/);
 }
 assert.throws(()=>compareInventory({shop,local:snapshot([{...localRow('A',1,1),availableStock:1}]),external}),/balance/);
 assert.throws(()=>compareInventory({shop,local,external:snapshot(Array.from({length:2001},(_,i)=>row('A'+i,0)))}),/snapshot/);
});
