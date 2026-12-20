const fixtures=new Map([
 ['approve','fixture-seller-panel'],
 ['decline','fixture-seller-panel-decline'],
 ['unknown','fixture-seller-panel-unknown']
]);

export function merchantForPanelExercise(scenario){
 return fixtures.get(scenario);
}

// Artifact of the local demonstration only: neither incoming HTTP fields nor
// data from an outside service determine a payment result.
export async function verifyPanelExerciseFixture(expected){
 if(![fixtures.get('approve'),fixtures.get('decline')].includes(expected.fixtureMerchant))return null;
 return {
  status:expected.fixtureMerchant===fixtures.get('decline')?'declined':'verified',
  attemptId:expected.id,fixtureMerchant:expected.fixtureMerchant,amountUnits:expected.amountUnits,unit:expected.unit
 };
}
