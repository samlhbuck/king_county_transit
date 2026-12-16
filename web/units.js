// Convert for display only. Route geometry uses feet and geolocation uses meters.
const routeUnits={
  metric:false,
  shortFeet(feet){return this.metric?Math.round(feet*.3048)+' m':Math.round(feet)+' ft';},
  shortMeters(meters){return this.shortFeet(meters/.3048);},
  route(feet,digits=1){
    return this.metric?(feet*.3048/1000).toFixed(digits)+' km':(feet/5280).toFixed(digits)+' mi';
  },
  radius(meters=1000){
    return this.metric?(meters/1000)+' km':(meters/1609.344).toFixed(2)+' mi';
  },
  methodology(text){
    return this.metric?text.replaceAll('⅓-mile','537 m').replace(/(\d+) (ft|feet)\b/g,(_,feet)=>this.shortFeet(Number(feet))):text;
  }
};
if(typeof module!=='undefined')module.exports=routeUnits;
if(typeof document!=='undefined'){
  const key='route-lens-units';
  try{routeUnits.metric=localStorage.getItem(key)==='metric';}catch{}
  const button=document.getElementById('frontage-length');
  const notes=[...document.querySelectorAll('[data-unit-note]')].map(node=>[node,node.textContent]);
  function updateUnits(){
    button.title=routeUnits.metric?'Switch to imperial units (mi, ft)':'Switch to metric units (km, m)';
    document.querySelector('.frontage-axis span').textContent=routeUnits.route(0,0);
    for(const [node,text] of notes)node.textContent=routeUnits.methodology(text);
  }
  updateUnits();
  button.onclick=()=>{
    routeUnits.metric=!routeUnits.metric;
    try{localStorage.setItem(key,routeUnits.metric?'metric':'imperial');}catch{}
    updateUnits();
    document.dispatchEvent(new Event('units-change'));
  };
}
