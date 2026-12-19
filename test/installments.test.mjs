import test from 'node:test';
import assert from 'node:assert/strict';
import {createSchedule,allocateOldest,localDueDate} from '../src/installments.mjs';
const plan={cashIrr:'8000',totalIrr:'10000',downIrr:'2000',count:3,approvedAt:'2026-03-21T11:00:00Z'};
test('exact installment rounding conserves rial receipts and supports an explicit Toman quantum',()=>{
 const one=createSchedule(plan), ten=createSchedule({...plan,providerUnit:'IRT'});
 assert.deepEqual(one.lines.map(x=>x.unitsIrr),['2666','2666','2668']);
 assert.deepEqual(ten.lines.map(x=>x.unitsIrr),['2660','2660','2680']);
 for(const x of [one,ten])assert.equal(x.lines.reduce((a,b)=>a+BigInt(b.unitsIrr),BigInt(x.downIrr)),BigInt(x.totalIrr));
 assert.equal(ten.financingDifferenceIrr,'2000');
 assert.throws(()=>createSchedule({...plan,downIrr:'2003',providerUnit:'IRT'}),RangeError);
 assert.throws(()=>createSchedule({...plan,count:0}),RangeError);
});
test('Jalali dates stay anchored at month boundaries and use the local day of approval',()=>{
 assert.equal(localDueDate('2026-09-22T11:00:00Z',1).jalali,'1405-07-30');
 const below=localDueDate('2026-03-20T20:29:59Z',1);
 const above=localDueDate('2026-03-20T20:30:00Z',1);
 assert.notEqual(below.jalali,above.jalali);
 assert.equal(above.jalali,'1405-02-01');
 assert.throws(()=>localDueDate('2026-02-30T12:00:00Z',1),RangeError);
});
test('partial receipts allocate oldest first, and overpayments fail closed',()=>{
 const open=[{sequence:1,outstandingIrr:'400'},{sequence:2,outstandingIrr:'1000'}];
 assert.deepEqual(allocateOldest(open,'600'),[
  {sequence:1,appliedIrr:'400',outstandingIrr:'0'},{sequence:2,appliedIrr:'200',outstandingIrr:'800'}
 ]);
 assert.throws(()=>allocateOldest(open,'1500'),RangeError);
});
