/* A common distance axis for adjacent zoning and a linked map preview. */
// Use the outgoing segment at a bend and the incoming one at a terminus.
// Duplicate vertices and breaks between route sections supply no heading.
function travelHeading(points,index,distance){
  const vertex=points[index]?.distanceFeet===distance?index:index-1;
  for(let i=vertex+1;i<points.length&&!points[i].breakBefore;i++){
    const dx=points[i].x-points[vertex].x,dy=points[i].y-points[vertex].y;
    if(dx||dy)return Math.atan2(dy,dx)*180/Math.PI;
  }
  for(let i=vertex;i>0&&!points[i].breakBefore;i--){
    const dx=points[vertex].x-points[i-1].x,dy=points[vertex].y-points[i-1].y;
    if(dx||dy)return Math.atan2(dy,dx)*180/Math.PI;
  }
  return null;
}
function profilePosition(profile,fraction){
  const distance=Math.max(0,Math.min(1,fraction))*profile.lengthFeet;
  const points=profile.vertices;
  let index=1;
  while(index<points.length-1 && points[index].distanceFeet<distance)index++;
  const a=points[index-1],b=points[index] || a;
  const t=(distance-a.distanceFeet)/(b.distanceFeet-a.distanceFeet || 1);
  return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,distance,heading:travelHeading(points,index,distance)};
}
function nearestProfilePosition(profile,point,heading=null,reference=null){
  let best=null,bestScore=Infinity;
  for(let i=1;i<profile.vertices.length;i++){
    const a=profile.vertices[i-1],b=profile.vertices[i];
    if(b.breakBefore)continue;
    const dx=b.x-a.x,dy=b.y-a.y;
    const t=Math.max(0,Math.min(1,((point.x-a.x)*dx+(point.y-a.y)*dy)/(dx*dx+dy*dy||1)));
    const gap=Math.hypot(point.x-a.x-t*dx,point.y-a.y-t*dy);
    // Prefer the facing segment at crossings, with a bounded geographic penalty.
    const alignment=heading?(heading.x*dx+heading.y*dy)/(Math.hypot(dx,dy)||1):0;
    const fraction=(a.distanceFeet+t*(b.distanceFeet-a.distanceFeet))/profile.lengthFeet;
    const score=gap+(heading?40*(1-alignment):0)+(reference==null?0:10*Math.abs(reference-fraction));
    if(score<bestScore){
      bestScore=score;
      best=heading?{gap,fraction,score}:{gap,fraction};
    }
  }
  return best;
}
function opposingProfile(active,profiles){
  if(!active)return null;
  const start=active.vertices[0],end=active.vertices.at(-1);
  const gap=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  let best=null,bestGap=Infinity;
  for(const profile of profiles){
    if(profile===active || (!profile.directionId && !profile.traversalPart))continue;
    if(active.traversalPart && profile.directionId===active.directionId &&
       profile.traversalPart && profile.traversalPart!==active.traversalPart)return profile;
    if(!active.directionId || profile.directionId===active.directionId)continue;
    const first=profile.vertices[0],last=profile.vertices.at(-1);
    const reversed=gap(start,last)+gap(end,first);
    const forward=gap(start,first)+gap(end,last);
    if(reversed>=forward){
      // A loop can share its start and end. Compare travel headings on the
      // shared geometry when the terminals give no useful direction cue.
      if(Math.abs(reversed-forward)>100)continue;
      const samples=[.2,.4,.6,.8];
      const oppositeCost=samples.reduce((sum,f)=>sum+(reversePosition(active,profile,f)?.score??Infinity),0);
      const sameCost=samples.reduce((sum,f)=>sum+(reversePosition(active,profile,f,null,false)?.score??Infinity),0);
      if(!(oppositeCost+20<sameCost))continue;
    }
    if(reversed<bestGap){best=profile;bestGap=reversed;}
  }
  return best;
}
function reversePosition(active,opposite,fraction,boarding=null,reverse=true){
  const origin=boarding||profilePosition(active,fraction);
  const before=profilePosition(active,Math.max(0,fraction-.002));
  const after=profilePosition(active,Math.min(1,fraction+.002));
  const sign=reverse?1:-1;
  const dx=sign*(before.x-after.x),dy=sign*(before.y-after.y);
  const length=Math.hypot(dx,dy);
  return nearestProfilePosition(opposite,origin,length?{x:dx/length,y:dy/length}:null,reverse?1-fraction:fraction);
}
function orientProfile(profile){
  const points=profile.vertices;
  if(profile.geographicOrientation)return profile;
  if(points.length<2)return profile;
  const dx=points.at(-1).x-points[0].x,dy=points.at(-1).y-points[0].y;
  if((Math.abs(dx)>=Math.abs(dy)?dx:dy)>=0)return profile;
  const length=profile.lengthFeet;
  const interval=s=>({...s,startFeet:length-s.endFeet,endFeet:length-s.startFeet});
  return {...profile,
    vertices:points.map((p,i)=>({...p,distanceFeet:length-p.distanceFeet,breakBefore:!!points[i+1]?.breakBefore})).reverse(),
    samples:profile.samples.map(s=>({...s,...(s.endFeet!=null?interval(s):{}),distanceFeet:s.distanceFeet!=null?length-s.distanceFeet:s.distanceFeet,left:s.right,right:s.left})).reverse(),
    stops:profile.stops.map(s=>({...s,distanceFeet:length-s.distanceFeet})).reverse(),
    elevation:profile.elevation?{...profile.elevation,samples:profile.elevation.samples.map((s,i,rows)=>({...s,distanceFeet:length-s.distanceFeet,breakBefore:!!rows[i+1]?.breakBefore})).reverse()}:null,
    sections:profile.sections?.map(interval).reverse()};
}
// A physical stop can contain multiple platforms. Pair only two distinct,
// unambiguous occurrences on the selected route's opposing traversals.
function boardingPair(stop,active,opposite,boardingId){
  const ids=stop?.oba_stop_ids;
  if(ids?.length!==2||!active||!opposite)return null;
  const occurrence=profile=>profile.stops.filter(s=>ids.includes(s.id));
  const a=occurrence(active),b=occurrence(opposite);
  if(a.length!==1||b.length!==1||a[0].id===b[0].id)return null;
  if(boardingId&&boardingId!==a[0].id)return null;
  const toward=active.stops.at(-1)?.name,returnToward=opposite.stops.at(-1)?.name;
  if(!toward||!returnToward||toward===returnToward)return null;
  return {active:{id:a[0].id,toward},opposite:{id:b[0].id,toward:returnToward}};
}
function frontageColor(name){return (typeof window!=='undefined'?window.zoningColor:require('./map.js').zoningColor)(name);}
if(typeof module!=='undefined')module.exports={boardingPair,profilePosition,nearestProfilePosition,frontageColor,orientProfile,opposingProfile,reversePosition};
if(typeof window!=='undefined')window.FrontageLens=class{
  constructor(map,selectStop,changeDirection){
    this.map=map;this.selectStop=selectStop;this.selectedBoardingIds=[];
    this.panel=document.getElementById('frontage-lens');
    this.path=document.getElementById('frontage-path');
    this.slider=document.getElementById('frontage-position');
    this.changeDirection=changeDirection;
    this.reverseButton=document.getElementById('frontage-reverse');
    this.reverseButton.addEventListener('click',()=>this.reverse());
    this.rideButton=document.getElementById('frontage-ride');
    this.map.rideFollow=true;
    this.rideButton.addEventListener('click',()=>{
      this.map.rideFollow=!this.map.rideFollow;
      this.rideButton.setAttribute('aria-pressed',String(this.map.rideFollow));
      if(!this.map.rideFollow){
        this.map.interruptRide();
        this.map.setProfilePin(this.position);
      }
    });
    this.elevation=new window.ElevationLens(this);
    document.addEventListener('units-change',()=>{
      if(this.method)document.getElementById('frontage-method').textContent=routeUnits.methodology(this.method);
      if(!this.profile)return;
      this.updateLength();
      this.elevation.draw();
      this.elevation.update(this.position?.distance??0);
      if(!document.getElementById('frontage-distance').hidden)this.showDistance();
      this.updateDistanceText();
    });
    this.path.addEventListener('change',()=>this.showPath());
    this.slider.addEventListener('input',()=>{this.startRide(Number(this.slider.value)/1000);this.preview(Number(this.slider.value)/1000,true);this.showDistance();});
    const strip=document.getElementById('frontage-strip');
    const hit=document.getElementById('frontage-scrub-hit');
    const finish=()=>{clearTimeout(this.endpointTimer);this.scrubbing=false;document.getElementById('frontage-distance').hidden=true;this.map.setProfilePin(this.map.rideFollow?null:this.position);};
    for(const target of [strip,this.slider,hit])for(const event of ['pointerup','pointercancel','blur','keyup','change'])target.addEventListener(event,finish);
    const scrub=e=>{
      if(!this.profile || (e.type==='pointermove' && !e.currentTarget.hasPointerCapture(e.pointerId)))return;
      const rect=strip.getBoundingClientRect();
      this.startRide(Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width)));
      this.preview(Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width)),e.type==='pointerdown' || e.buttons===1);
      this.showDistance();
    };
    strip.addEventListener('pointermove',scrub);
    strip.addEventListener('pointerdown',e=>{
      if(e.target.closest('button,input,#frontage-scrub-hit'))return;
      e.preventDefault();scrub(e);strip.setPointerCapture(e.pointerId);
    });
    hit.addEventListener('pointermove',scrub);
    hit.addEventListener('pointerdown',e=>{e.preventDefault();scrub(e);hit.setPointerCapture(e.pointerId);});
  }
  startRide(fraction){
    if(this.map.rideFollow&&!this.scrubbing&&this.profile)this.map.beginRide(profilePosition(this.profile,fraction));
    this.scrubbing=true;
  }
  updateDistanceText(){
    if(!this.position)return;
    const text=routeUnits.route(this.position.distance,2)+this.distanceContext;
    const suggest=this.reverseButton.classList.contains('suggest-reverse');
    this.slider.setAttribute('aria-valuetext',suggest?text+' · Use Reverse to explore the other direction.':text);
    document.getElementById('frontage-readout').textContent=text;
  }
  updateLength(){
    const button=document.getElementById('frontage-length');
    button.textContent=routeUnits.route(this.profile.lengthFeet);
    button.setAttribute('aria-label',button.textContent+' · '+button.title);
  }
  showDistance(){
    if(!this.profile)return;
    const fraction=Number(this.slider.value)/1000;
    const readout=document.getElementById('frontage-distance');
    readout.textContent=routeUnits.route(fraction*this.profile.lengthFeet,2);
    readout.style.left=`${Math.max(6,Math.min(94,fraction*100))}%`;readout.hidden=false;
  }
  load(data,handoff=null){
    document.getElementById('frontage-distance').hidden=true;
    this.map.setProfilePin(null);
    this.position=null;
    this.profiles=[...(data.zoning?.frontage?.paths || [])].map(p=>orientProfile({...p,stops:p.boardingOccurrences||p.stops,directionId:p.directionKey||p.directionId})).sort((a,b)=>b.lengthFeet-a.lengthFeet);
    this.map.profileChoices=this.profiles;
    this.boardingStops=new Map((data.boardingStops||[]).map(stop=>[stop.id,stop]));
    this.map.chooseProfile=id=>{this.path.value=id;this.showPath();};
    this.path.replaceChildren(...this.profiles.map(p=>{const option=new Option(p.name,p.id);option.title=p.feedName || p.name;return option;}));
    if(handoff?.directionId){const matching=this.profiles.find(p=>p.directionId===handoff.directionId);if(matching)this.path.value=matching.id;}
    if(handoff?.boardingId){
      const matching=this.profiles.find(p=>(!handoff.directionId||p.directionId===handoff.directionId)
        &&p.stops.some(s=>s.id===handoff.boardingId));
      if(matching)this.path.value=matching.id;
    }
    if(handoff?.origin&&!handoff.directionId&&!handoff.boardingId){
      const candidates=this.profiles.map(profile=>({profile,nearest:nearestProfilePosition(profile,handoff.origin)})).filter(p=>p.nearest);
      candidates.sort((a,b)=>a.nearest.gap-b.nearest.gap);
      if(candidates[0]&&(handoff.contextual||candidates[0].nearest.gap<=2000))this.path.value=candidates[0].profile.id;
    }
    document.getElementById('frontage-content').hidden=!this.profiles.length;
    this.method=data.zoning?.frontage?.method || 'Adjacent zoning is unavailable for this route. An imported zoning source is required.';
    document.getElementById('frontage-method').textContent=routeUnits.methodology(this.method);
    const sources=data.zoning?.sources || [];
    const loaded=sources.filter(s=>s.available).map(s=>s.name);
    const missing=sources.filter(s=>!s.available).map(s=>s.name);
    document.getElementById('zoning-coverage').textContent=`Zoning caches: ${loaded.join(', ') || 'none'}. ${missing.length?'Not loaded: '+missing.join(', ')+'. ':''}Other jurisdictions are unavailable. Unmapped samples remain unknown.`;
    const links=document.getElementById('zoning-sources');links.replaceChildren();
    for(const source of sources.filter(s=>s.available)){
      const link=document.createElement('a');link.href=source.source;link.target='_blank';link.rel='noopener noreferrer';
      link.textContent=`${source.name} · retrieved ${source.retrievedAt?.slice(0,10) || 'date unknown'}`;
      links.append(link,document.createTextNode(' · '));
    }
    const plan=document.createElement('a');plan.href='https://www.seattlehousing.org/sites/default/files/Yesler_Terrace_Development_Plan.pdf';plan.target='_blank';plan.rel='noopener noreferrer';plan.textContent='Yesler Terrace: mixed-use plan (2011)';
    if(this.profiles.some(p=>p.samples.some(s=>s.left.includes('MPC-YT') || s.right.includes('MPC-YT'))))links.append(plan);
    this.showPath(handoff);
  }
  showPath(handoff=null){
    clearTimeout(this.endpointTimer);this.scrubbing=false;this.map.setProfilePin(null);
    this.profile=this.profiles.find(p=>p.id===this.path.value);
    const profile=this.profile;this.map.setProfilePath(profile);
    this.opposite=opposingProfile(profile,this.profiles);
    this.reverseButton.hidden=!this.opposite;
    this.reverseButton.classList.remove('suggest-reverse');
    this.rideButton.hidden=!profile;
    const oppositeTicks=document.getElementById('frontage-opposite-stops');
    oppositeTicks.replaceChildren();
    oppositeTicks.hidden=!this.opposite;
    for(const stop of this.opposite?.stops||[]){
      const boarding=this.boardingStops.get(stop.id);
      const projection=reversePosition(this.opposite,profile,stop.distanceFeet/this.opposite.lengthFeet,boarding);
      if(!projection)continue;
      const tick=document.createElement('span');
      tick.className='frontage-opposite-stop';tick.title=stop.name;tick.dataset.boardingId=stop.id;
      tick.style.left=`${projection.fraction*100}%`;
      oppositeTicks.append(tick);
    }
    this.elevation.load(profile,this.profiles);
    if(!profile){this.map.setProfilePin(null);return;}
    document.getElementById('frontage-path-note').textContent=`${profile.relationship || 'Route geometry'} · selected section highlighted; others muted.`;
    for(const side of ['left','right']){
      const band=document.getElementById(`frontage-${side}`);band.replaceChildren();
      // Render contiguous zones together so decorative texture does not restart
      // at every narrow sampling cell. Flex weights preserve the distance axis.
      let cell=null,lastName=null,count=0;
      for(const sample of profile.samples){
        const name=sample[side];
        if(name===lastName){count+=sample.endFeet!=null?sample.endFeet-sample.startFeet:1;cell.style.flex=String(count);continue;}
        cell=document.createElement('span');count=sample.endFeet!=null?sample.endFeet-sample.startFeet:1;lastName=name;
        cell.style.flex=String(count);cell.style.backgroundColor=frontageColor(name);cell.title=name;
        if(window.zoningShimmers(name))cell.classList.add('pedestrian-band');
        band.append(cell);
      }
    }
    const sections=document.getElementById('frontage-sections');sections.replaceChildren();
    for(const section of profile.sections || []){const label=document.createElement('span');label.title=section.label || 'Route '+section.route;label.textContent=(section.endFeet-section.startFeet)/profile.lengthFeet>.08?label.title:'';label.style.flex=String(section.endFeet-section.startFeet);sections.append(label);}
    const mix=document.getElementById('frontage-mix');mix.replaceChildren();
    for(const item of profile.mix){
      const label=document.createElement('span'),swatch=document.createElement('i');
      swatch.style.background=frontageColor(item.name);swatch.setAttribute('aria-hidden','true');
      label.append(swatch,document.createTextNode(`${item.name} ${Math.round(item.percent)}%`));mix.append(label);
    }
    document.getElementById('frontage-path-note').title=`${profile.feedName || 'Feed geometry'} · Shared geometry uses a 60-foot tolerance, not verified trip or service patterns.`;
    const ticks=document.getElementById('frontage-stops');ticks.replaceChildren();
    for(const stop of profile.stops){
      const tick=document.createElement('button');tick.type='button';tick.className='frontage-stop';
      tick.style.left=`${stop.distanceFeet/profile.lengthFeet*100}%`;tick.title=(stop.route?'Route '+stop.route+' · ':'')+stop.name;
      tick.setAttribute('aria-label',`Select ${stop.name}`);
      tick.dataset.boardingId=stop.id;
      tick.setAttribute('aria-pressed',String(this.selectedBoardingIds.includes(stop.id)));
      tick.addEventListener('click',()=>{this.preview(stop.distanceFeet/profile.lengthFeet,false);this.selectStop?.(stop.id,profile.name);});ticks.append(tick);
      tick.addEventListener('dblclick',()=>this.selectStop?.(stop.id,profile.name,{inspect:true}));
    }
    this.updateLength();
    const first=profile.stops[0],last=profile.stops.at(-1);
    document.getElementById('frontage-endpoints').textContent=first&&last?`${first.name} → ${last.name}`:'Start → End';
    const nearest=handoff?.origin?nearestProfilePosition(profile,handoff.origin):null;
    // Nearby results refer to a boarding occurrence, not just the closest line segment.
    const boarding=handoff?.boardingId && profile.stops.find(s=>s.id===handoff.boardingId);
    const projection=nearest&&(handoff?.contextual||nearest.gap<=2000)?nearest:null;
    const fraction=boarding?boarding.distanceFeet/profile.lengthFeet:projection?.fraction;
    this.preview(handoff?.fraction??fraction??0,false);
    this.handoffPoint=fraction!=null?this.position:null;
  }
  reverse(){
    if(!this.opposite)return;
    const target=this.opposite;
    const match=reversePosition(this.profile,target,Number(this.slider.value)/1000);
    if(!match)return;
    this.map.interruptRide();
    this.path.value=target.id;
    this.showPath({fraction:match.fraction});
    this.map.setProfilePin(this.position);
    this.changeDirection?.(target.directionId,this.indexStop?.id);
  }
  highlightStop(stop,boardingId,pair){
    for(const tick of document.querySelectorAll('.frontage-opposite-stop')){
      tick.classList.toggle('paired-tick',tick.dataset.boardingId===pair?.opposite.id);
    }
    this.selectedBoardingIds=boardingId?[boardingId]:stop?.oba_stop_ids||[];
    for(const tick of document.querySelectorAll('#frontage-stops .frontage-stop'))tick.setAttribute('aria-pressed',String(this.selectedBoardingIds.includes(tick.dataset.boardingId)));
  }
  chooseBoardingPath(boardingId){
    if(!boardingId||!this.profile||this.profile.stops.some(s=>s.id===boardingId))return;
    // A branch-only platform can be absent from both main traversals.
    const candidates=this.profiles.filter(p=>p.stops.some(s=>s.id===boardingId));
    const target=candidates.find(p=>p.directionId===this.profile.directionId)
      ||candidates.find(p=>p===this.opposite)||candidates[0];
    if(!target)return;
    this.path.value=target.id;
    this.showPath({boardingId});
    return target.directionId;
  }
  selectMapStop(stop,boardingId){
    if(!stop||!this.profile)return;
    const ids=boardingId?[boardingId]:stop.oba_stop_ids||[];
    let ticks=this.profile.stops.filter(s=>ids.includes(s.id));
    if(!ticks.length){
      const matching=this.profiles.find(p=>p.directionId===this.profile.directionId&&p.stops.some(s=>ids.includes(s.id)));
      if(matching){this.path.value=matching.id;this.showPath();ticks=this.profile.stops.filter(s=>ids.includes(s.id));}
    }
    if(!ticks.length)return;
    const current=Number(this.slider.value)/1000*this.profile.lengthFeet;
    const tick=ticks.reduce((a,b)=>Math.abs(a.distanceFeet-current)<=Math.abs(b.distanceFeet-current)?a:b);
    this.preview(tick.distanceFeet/this.profile.lengthFeet,false);
  }
  syncDirection(direction){
    if(!direction||this.profile?.directionId===direction)return;
    const profile=this.profiles.find(p=>p.directionId===direction);
    if(!profile)return;
    const origin=this.profile?profilePosition(this.profile,Number(this.slider.value)/1000):null;
    this.path.value=profile.id;this.showPath({origin});
  }
  preview(fraction,follow){
    if(!this.profile)return;
    const profile=this.profile,point=profilePosition(profile,fraction);
    const sample=profile.samples.find(s=>s.endFeet!=null && point.distance<s.endFeet) || profile.samples[Math.min(profile.samples.length-1,Math.floor(fraction*profile.samples.length))];
    const nearest=profile.stops.reduce((best,stop)=>!best || Math.abs(stop.distanceFeet-point.distance)<Math.abs(best.distanceFeet-point.distance)?stop:best,null);
    this.position=point;this.indexStop=nearest;
    this.slider.value=Math.round(fraction*1000);
    this.distanceContext=`${nearest?` · nearest route stop: ${nearest.name}`:''} · Upper zoning: ${sample.left} · Lower zoning: ${sample.right}`;
    // Give touch drags the last 1% of the track. Never prompt on a handoff.
    const suggest=!!this.opposite && this.scrubbing && follow && fraction>=.99;
    this.reverseButton.classList.toggle('suggest-reverse',suggest);
    this.updateDistanceText();
    document.getElementById('frontage-cursor').style.left=`${fraction*100}%`;
    document.getElementById('frontage-nearest').textContent=nearest?.name || '';
    this.map.setProfileProgress(profile,point.distance);
    this.elevation.update(point.distance);
    if(this.scrubbing&&follow&&nearest)this.selectStop?.(nearest.id,profile.name,{fromScrub:true});
    this.map.setProfilePin(this.scrubbing||!this.map.rideFollow?point:null,follow&&this.map.rideFollow);
    clearTimeout(this.endpointTimer);
    if(this.map.rideFollow&&this.scrubbing&&follow&&!this.map.rideInterrupted&&!this.map.rideFrame&&(fraction<=.04||fraction>=.96)){
      this.endpointTimer=setTimeout(()=>{if(this.scrubbing)this.map.centerProfilePin();},450);
    }
  }
};
