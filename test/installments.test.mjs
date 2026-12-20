import test from 'node:test';
import assert from 'node:assert/strict';
import {createSchedule,allocateOldest,localDueDate,installmentBalancePreview} from '../src/installments.mjs';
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

test('hypothetical balance conserves money and distinguishes due day from overdue at Tehran midnight',()=>{
 const {lines}=createSchedule(plan);
 const before=installmentBalancePreview(lines,'123','2026-04-21T20:29:59Z');
 const after=installmentBalancePreview(lines,'123','2026-04-21T20:30:00Z');
 assert.equal(before.items[0].state,'due_today');
 assert.equal(after.items[0].state,'overdue');
 assert.equal(after.overdueIrr,'2543');
 assert.equal(after.outstandingIrr,'7877');
 assert.equal(after.items[1].state,'upcoming');
 assert.equal(after.receiptCreated,false);
 const exact=installmentBalancePreview(lines,'8000','2026-04-21T20:30:00Z');
 assert.ok(exact.items.every(x=>x.state==='covered'));
 assert.equal(exact.overdueIrr,'0');
 assert.equal(exact.outstandingIrr,'0');
 assert.throws(()=>installmentBalancePreview(lines,'8001','2026-04-21T20:30:00Z'),RangeError);
});
