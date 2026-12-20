export const shippingCities=Object.freeze({
 tehran:'تهران',karaj:'کرج',isfahan:'اصفهان',shiraz:'شیراز',mashhad:'مشهد',tabriz:'تبریز',qom:'قم'
});
export const isShippingCity=x=>typeof x==='string'&&Object.hasOwn(shippingCities,x);
