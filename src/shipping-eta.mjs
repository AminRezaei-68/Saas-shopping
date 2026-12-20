export function isShippingEta(eta){
 return eta!==null&&typeof eta==='object'&&!Array.isArray(eta)&&Object.keys(eta).length===2&&
  Object.hasOwn(eta,'minDays')&&Object.hasOwn(eta,'maxDays')&&
  Number.isInteger(eta.minDays)&&Number.isInteger(eta.maxDays)&&
  eta.minDays>=1&&eta.maxDays>=eta.minDays&&eta.maxDays<=60;
}
