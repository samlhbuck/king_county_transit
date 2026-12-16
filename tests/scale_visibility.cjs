const assert=require('node:assert/strict');
const {scaleRouteEligibility:eligibility}=require('../web/route_visibility.js');

// Deliberately synthetic 44/67-like crossing. West/East and South/North
// are projected coordinates and the equator makes the test distances exact.
const close={bounds:[-400,-400,400,400],focus:[0,0],projectedMetersPerPixel:1};
const wide={...close,bounds:[-1200,-1200,1200,1200],projectedMetersPerPixel:8};
const crossing={paths:[[[30,-900],[30,900]]],boardingPoints:[[30,150],[30,600]]};

assert.equal(eligibility(crossing,close).reason,'nearby stop');
assert.equal(eligibility(crossing,{...close,focus:[-350,0]}).passes,false);
assert.equal(eligibility({...crossing,boardingPoints:[]},close).reason,'no cached boarding stops');
assert.equal(eligibility({...crossing,boardingPoints:[[0,401]]},close).stopCount,0);
assert.equal(eligibility(crossing,wide).reason,'insufficient in-view stop spread');
const reachesAcross={...crossing,boardingPoints:[[30,-500],[30,500]]};
assert.equal(eligibility(reachesAcross,wide).reason,'stop spread');
assert.equal(eligibility(reachesAcross,{...wide,bounds:[-700,-700,700,700]}).passes,true,
  'changing visible area without changing scale does not change an otherwise identical decision');
assert.equal(eligibility({...crossing,paths:[[[2000,0],[3000,0]]]},close).passes,false);
const y=6378137*Math.log(Math.tan(Math.PI/4+Math.PI*47.6/360));
const atLatitude=eligibility({paths:[[[0,y-500],[0,y+500]]],boardingPoints:[[300,y]]},
  {bounds:[-500,y-500,500,y+500],focus:[0,y],projectedMetersPerPixel:2.5});
assert.ok(atLatitude.close&&atLatitude.passes&&atLatitude.metersPerPixel<2,
  'Web Mercator scale is converted to ground distance at the focus latitude');

console.log('Scale visibility: local stop, crossing, offscreen, spread, viewport and latitude checks passed.');
