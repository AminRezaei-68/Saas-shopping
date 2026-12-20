// Inputs are already validated rial strings. This only selects a read path.
export function useBroadLowPrice(ordering,minimum,maximum,page){
 if(ordering!=='low'||(page!==1&&page!==2)||minimum===null||maximum===null)return false;
 const lo=BigInt(minimum),hi=BigInt(maximum);
 return lo>=0n&&hi>lo&&4n*(hi-lo)>=lo;
}
