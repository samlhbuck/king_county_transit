const assert=require('node:assert/strict');
const {transferGroups}=require('../web/app.js');
const catalog=[
  ['1','106'],['1','2'],['1','13'],['1','1'],['1','G Line','G-Line Rapid Ride'],
  ['40','Shuttle','2 Line Shuttle Bus'],['40','Shuttle','1 Line Shuttle Bus'],
  ['40','1 Line'],['40','545'],['1','545'],['40','S Line']
].map(([agency_id,name,long_name],i)=>({agency_id,name,long_name,route_id:String(i)}));
const connections=catalog.map(r=>({routeId:r.route_id,name:r.name,source:{id:'boarding'}}));
connections.push({routeId:'missing',name:'X'});
const groups=transferGroups(connections,catalog);
assert.deepEqual(Object.fromEntries(groups.map(([service,rows])=>[service,rows.map(r=>r.label)])),{
  Link:['1 Line'],Sounder:['S Line'],RapidRide:['G Line'],'Metro bus':['1','2','13','106','545'],
  'ST Express':['545'],Shuttles:['1 Line Shuttle','2 Line Shuttle'],'Other routes':['X']
});
assert.equal(groups.at(-1)[1][0].available,false);
assert.equal(groups.flatMap(([,rows])=>rows).length,connections.length);
assert.equal(groups[0][1][0].source.id,'boarding');
console.log('Transfer groups, numeric order, operator boundaries and shuttle names passed');
