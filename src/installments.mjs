import { validPrice } from './catalog.mjs';
const DAY=86_400_000;
const fmt=new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'});
const gregorian=new Intl.DateTimeFormat('en-CA-u-ca-iso8601-nu-latn',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'});
const code=({year,month,day})=>year*10000+month*100+day;
function dm(formatter,t){
 const parts=Object.fromEntries(formatter.formatToParts(t).map(x=>[x.type,x.value]));
 return {year:Number(parts.year),month:Number(parts.month),day:Number(parts.day)};
}
function iranParts(instant){
 if(typeof instant!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(instant))throw new RangeError('Provide a UTC timestamp');
 const t=Date.parse(instant);
 if(!Number.isFinite(t)||new Date(t).getUTCFullYear()<2020||new Date(t).getUTCFullYear()>2070||
    new Date(t).toISOString().slice(0,19)!==instant.slice(0,19))throw new RangeError('Invalid or unsupported UTC timestamp');
 return dm(fmt,t);
}
function firstDay(year,month){
 const goal=code({year,month,day:1});
 let a=Math.floor(Date.UTC(year+621,0,1)/DAY), b=Math.floor(Date.UTC(year+623,0,1)/DAY);
 while(a<b){
  const mid=(a+b)>>1;
  if(code(dm(fmt,mid*DAY+DAY/2))<goal)a=mid+1; else b=mid;
 }
 if(code(dm(fmt,a*DAY+DAY/2))!==goal)throw new RangeError('Unresolvable Jalali calendar day');
 return a;
}
export function localDueDate(instant,offsetMonths){
 if(!Number.isInteger(offsetMonths)||offsetMonths<1||offsetMonths>72)throw new RangeError('Invalid period');
 const original=iranParts(instant), n=original.year*12+original.month-1+offsetMonths;
 const year=Math.floor(n/12), month=n%12+1;
 const start=firstDay(year,month), end=firstDay(month===12?year+1:year,month===12?1:month+1);
 const day=Math.min(original.day,end-start);
 const local=dm(gregorian,(start+day-1)*DAY+DAY/2);
 const next=dm(gregorian,(start+day)*DAY+DAY/2);
 const iso=({year,month,day})=>[year,String(month).padStart(2,'0'),String(day).padStart(2,'0')].join('-');
 return {jalali:iso({year,month,day}),localDate:iso(local),lateFromLocalDate:iso(next),timeZone:'Asia/Tehran'};
}
export const validSellerInterval=months=>[1,2,3,6].includes(months);
function money(x){if(!validPrice(x))throw new RangeError('Invalid integer IRR amount');return BigInt(x);}
export function createSchedule({cashIrr,totalIrr,downIrr,count,stepMonths=1,approvedAt,providerUnit='IRR'}){
 const cash=money(cashIrr),total=money(totalIrr),down=money(downIrr);
 if(!['IRR','IRT'].includes(providerUnit)||cash>total||down>=total||
    !Number.isInteger(count)||count<1||count>36||!Number.isInteger(stepMonths)||stepMonths<1||stepMonths*count>72)
  throw new RangeError('Invalid fixed amount installment plan');
 const quantum=providerUnit==='IRT'?10n:1n, open=total-down, n=BigInt(count);
 if(total%quantum||down%quantum||open/quantum<n)throw new RangeError('Amounts do not qualify for the configured payment unit');
 const usual=(open/quantum/n)*quantum;
 const lines=Array.from({length:count},(_,index)=>({
   sequence:index+1,unitsIrr:String(index===count-1?open-usual*(n-1n):usual),...localDueDate(approvedAt,(index+1)*stepMonths)
 }));
 return {currency:'IRR',providerUnit,cashIrr:String(cash),totalIrr:String(total),downIrr:String(down),financingDifferenceIrr:String(total-cash),stepMonths,lines,version:'fixed-seller-v1'};
}
export function allocateOldest(lines,receivedIrr){
 let amount=money(receivedIrr);
 if(!Array.isArray(lines)||lines.length>36||amount<=0n)throw new RangeError('Invalid receipt');
 const open=lines.map((l,i)=>{
  if(l.sequence!==i+1)throw new RangeError('Invalid allocation order');
  return money(l.outstandingIrr);
 });
 if(open.reduce((a,b)=>a+b,0n)<amount)throw new RangeError('Excess payment needs separate reconciliation');
 return lines.map((l,i)=>{
  const applied=amount>open[i]?open[i]:amount;amount-=applied;
  return {sequence:l.sequence,appliedIrr:String(applied),outstandingIrr:String(open[i]-applied)};
 });
}

export function installmentBalancePreview(schedule,amountIrr,referenceAt){
 iranParts(referenceAt); // Validate the UTC instant before deriving its Tehran date.
 const day=dm(gregorian,Date.parse(referenceAt));
 const localDate=[day.year,String(day.month).padStart(2,'0'),String(day.day).padStart(2,'0')].join('-');
 if(!Array.isArray(schedule)||!schedule.length)throw new RangeError('Missing example schedule');
 const applied=allocateOldest(schedule.map(x=>({sequence:x.sequence,outstandingIrr:x.unitsIrr})),amountIrr);
 let outstanding=0n,overdue=0n;
 const items=applied.map((line,index)=>{
  const scheduleLine=schedule[index],remaining=BigInt(line.outstandingIrr);
  outstanding+=remaining;
  const state=remaining===0n?'covered':scheduleLine.lateFromLocalDate<=localDate?'overdue':
   scheduleLine.localDate===localDate?'due_today':'upcoming';
  if(state==='overdue')overdue+=remaining;
  return {...line,state,jalali:scheduleLine.jalali};
 });
 return {items,amountIrr,outstandingIrr:String(outstanding),overdueIrr:String(overdue),simulation:true,
  receiptCreated:false,contractCreated:false,moneyReceived:false};
}
