/* One-time, in-memory origins. Coordinates never enter app API requests. */
function originPoint(lat,lon,accuracy=0){
  return {lat,lon,accuracy,x:6378137*lon*Math.PI/180,y:6378137*Math.log(Math.tan(Math.PI/4+lat*Math.PI/360))};
}
function originDistance(a,b){
  const r=Math.PI/180, dlat=(b.lat-a.lat)*r, dlon=(b.lon-a.lon)*r;
  const h=Math.sin(dlat/2)**2+Math.cos(a.lat*r)*Math.cos(b.lat*r)*Math.sin(dlon/2)**2;
  return 6371008.8*2*Math.asin(Math.sqrt(Math.min(1,h)));
}
function nearbyBoardingStops(stops,origin){
  return stops.map(stop=>({...stop,distance:originDistance(origin,stop)})).filter(stop=>stop.distance<=1000).sort((a,b)=>a.distance-b.distance);
}
function nearbyRouteOptions(stops,origin){
  const routes=new Map();
  for(const stop of nearbyBoardingStops(stops,origin)){
    for(const route of stop.routes || []){
      if(!routes.has(route))routes.set(route,{id:route,distance:stop.distance,options:new Map()});
      const groups=stop.directions?.[route] || [];
      for(const direction of groups.length?groups:[{id:'',name:'Direction unavailable'}]){
        const options=routes.get(route).options;
        if(!options.has(direction.id))options.set(direction.id,{stop,direction});
      }
    }
  }
  return [...routes.values()].map(route=>({...route,options:[...route.options.values()]}));
}
if(typeof module!=='undefined')module.exports={originPoint,originDistance,nearbyBoardingStops,nearbyRouteOptions};
if(typeof window!=='undefined')window.OriginPicker=class{
  constructor(map){
    this.map=map;this.version=0;
    this.status=document.getElementById('origin-status');this.results=document.getElementById('origin-results');
    this.locate=document.getElementById('use-location');this.clear=document.getElementById('clear-origin');
    document.addEventListener('units-change',()=>{
      if(this.map.origin&&this.status.textContent.startsWith('Your location'))this.describe(this.map.origin,'Your location');
    });
    this.locate.addEventListener('click',()=>this.locateUser());
    document.getElementById('use-map-center').addEventListener('click',()=>{
      if(!map.data){this.status.textContent='Wait for the route map to load.';return;}
      const [x,y,w,h]=map.view, [mx,my]=map.inverse(x+w/2,y+h/2);
      const lat=(2*Math.atan(Math.exp(my/6378137))-Math.PI/2)*180/Math.PI;
      const lon=mx/6378137*180/Math.PI;
      if(Math.abs(lat)>85 || Math.abs(lon)>180){this.status.textContent='Choose an origin within the geographic map.';return;}
      this.set(originPoint(lat,lon),'Map-center origin');
    });
    const finishPick=()=>{map.pickingOrigin=false;document.body.classList.remove('placing-origin');map.node.classList.remove('picking-origin');document.getElementById('pin-prompt').hidden=true;};
    document.getElementById('pick-origin').addEventListener('click',()=>{
      if(!map.data)return;
      document.getElementById('origin-dialog').close();
      map.pickingOrigin=true;document.body.classList.add('placing-origin');map.node.classList.add('picking-origin');document.getElementById('pin-prompt').hidden=false;
      document.querySelector('.mobile-route-picker')?.removeAttribute('open');
    });
    const cancelPick=()=>{if(!map.pickingOrigin)return;finishPick();document.querySelector('.mobile-route-picker')?.setAttribute('open','');};
    document.getElementById('cancel-pin').addEventListener('click',cancelPick);
    document.addEventListener('keydown',e=>{if(e.key==='Escape')cancelPick();});
    document.addEventListener('route-location-cancel',()=>{this.version++;this.locate.disabled=false;this.status.textContent='';});
    map.node.addEventListener('click',e=>{
      if(!map.pickingOrigin)return;
      e.preventDefault();e.stopImmediatePropagation();
      if(map.didPan)return;
      const point=map.mouse(e),[x,y]=map.inverse(point.x,point.y);
      const lat=(2*Math.atan(Math.exp(y/6378137))-Math.PI/2)*180/Math.PI,lon=x/6378137*180/Math.PI;
      if(Math.abs(lat)>85 || Math.abs(lon)>180)return;
      finishPick();this.set(originPoint(lat,lon),'Pinned location');

    },true);
    this.clear.addEventListener('click',()=>{
      this.version++;this.locate.disabled=false;map.setOrigin(null);this.results.replaceChildren();this.clear.hidden=true;
      this.status.textContent='Origin cleared. Use your location or pan the map and use its center.';
    });
  }
  describe(origin,label){
    this.status.textContent=label+(origin.accuracy?' · accuracy ±'+routeUnits.shortMeters(origin.accuracy):'');
  }
  async set(origin,label){
    this.version++;this.locate.disabled=false;this.clear.hidden=false;
    this.map.setOrigin(origin,false);
    this.describe(origin,label);
    document.getElementById('origin-dialog').close();
    document.dispatchEvent(new CustomEvent('route-origin-selected',{detail:{label}}));
  }
  locationError(message){
    this.status.textContent=message+' Pan the map and choose Use map center, or retry.';
    document.dispatchEvent(new CustomEvent('route-location-error',{detail:{message}}));
  }
  locateUser(){
    if(!this.map.data){this.locationError('Wait for the route map to load.');return;}
    if(!window.isSecureContext || !navigator.geolocation){this.locationError('Location requires a supported browser on HTTPS or localhost.');return;}
    const version=++this.version;this.locate.disabled=true;
    this.status.textContent='Waiting for location permission…';
    let retried=false;
    const fail=error=>{
      if(version!==this.version)return;
      if(!retried&&(error.code===2||error.code===3)){
        retried=true;
        this.status.textContent='Checking your location again…';
        document.dispatchEvent(new Event('route-location-retry'));
        setTimeout(()=>{if(version===this.version)request();},750);
        return;
      }
      this.locate.disabled=false;
      this.locationError({1:'Location permission was denied.',2:'Your location is unavailable.',3:'The location request timed out.'}[error.code] || 'Unable to get your location.');
    };
    const success=position=>{
      if(version!==this.version)return;
      const {latitude,longitude,accuracy}=position.coords;
      if(!Number.isFinite(latitude)||!Number.isFinite(longitude)||Math.abs(latitude)>85||Math.abs(longitude)>180){fail({code:2});return;}
      this.set(originPoint(latitude,longitude,Number.isFinite(accuracy)?Math.max(0,accuracy):0),'Your location');
    };
    const request=()=>{
      try{navigator.geolocation.getCurrentPosition(success,fail,{enableHighAccuracy:retried,timeout:12000,maximumAge:60000});}
      catch(error){fail(error);}
    };
    request();
  }
};

function rankedRoutes(catalog,stops,origin,query=''){
  const nearest=new Map();
  if(origin)for(const stop of stops){
    const distance=originDistance(origin,stop);
    for(const id of stop.routes||[]){
      if(distance<(nearest.get(id)?.distance??Infinity))nearest.set(id,{stop,distance});
    }
  }
  const term=query.trim().toLowerCase();
  return catalog.filter(r=>!term||[r.name,r.description,r.long_name,r.route_id].join(' ').toLowerCase().includes(term))
    .map(r=>({...r,distance:Infinity,...nearest.get(r.route_id)}))
    .sort((a,b)=>(term?Number(b.name?.toLowerCase()===term)-Number(a.name?.toLowerCase()===term):0)||(a.distance-b.distance)||(a.name||a.route_id).localeCompare(b.name||b.route_id,undefined,{numeric:true}));
}
if(typeof module!=='undefined')module.exports.rankedRoutes=rankedRoutes;
class RecentRoutes {
  constructor(limit=5){this.limit=limit;this.ids=[];}
  viewed(id){if(id)this.ids=[id,...this.ids.filter(other=>other!==id)].slice(0,this.limit+1);}
  choices(current){return this.ids.filter(id=>id!==current).slice(0,this.limit);}
}
if(typeof module!=='undefined')module.exports.RecentRoutes=RecentRoutes;
if(typeof window!=='undefined')window.MobileRoutePicker=class{
  constructor(catalog,map,chooseNearby){
    this.catalog=catalog;this.map=map;this.stops=[];
    const native=document.getElementById('route');
    this.root=document.createElement('details');this.root.className='mobile-route-picker';
    this.summary=document.createElement('summary');this.summary.textContent='Choose route';
    this.search=document.createElement('input');this.search.type='search';this.search.placeholder='Search any route';this.search.setAttribute('aria-label','Search all routes');
    this.search.enterKeyHint='go';
    this.search.autocomplete='off';this.search.spellcheck=false;
    // WebKit skips its focus-reveal zoom when focus explicitly prevents scroll.
    // Do this synchronously within the user's first tap so the keyboard can open.
    // Subsequent taps keep native caret/selection behavior; never intercept pinch.
    this.search.addEventListener('pointerdown',event=>{
      if(event.pointerType!=='touch'||!event.isPrimary||document.activeElement===this.search)return;
      this.search.focus({preventScroll:true});
      if(document.activeElement===this.search)event.preventDefault();
    });
    this.search.addEventListener('keydown',event=>{
      if(event.key==='Enter'&&!event.isComposing){
        event.preventDefault();this.list.querySelector(':scope > button')?.click();
      }
    });
    this.note=document.createElement('p');this.list=document.createElement('div');
    this.history=new RecentRoutes();
    this.recent=document.createElement('section');this.recent.className='recent-routes';
    this.source='all';
    this.radius=1000;
    const sources=document.createElement('div');sources.className='route-sources';sources.setAttribute('role','group');sources.setAttribute('aria-label','Route list source');
    this.sourceButtons={};
    for(const [key,label] of [['me','Routes near me'],['point','Routes near a point'],['all','All routes']]){
      const button=document.createElement('button');button.type='button';button.textContent=label;this.sourceButtons[key]=button;sources.append(button);
      button.addEventListener('click',()=>{
        this.search.blur();this.search.value='';
        document.dispatchEvent(new Event('route-location-cancel'));
        if(key==='me'){document.getElementById('use-location').click();}
        else if(key==='point'){document.getElementById('origin-dialog').showModal();}
        else{this.source='all';this.render();}
      });
    }
    this.originMessage=document.createElement('p');this.originMessage.setAttribute('role','status');
    new MutationObserver(()=>{this.originMessage.textContent=document.getElementById('origin-status').textContent;}).observe(document.getElementById('origin-status'),{childList:true,subtree:true,characterData:true});
    this.preview=new NearbyMap(this);
    document.addEventListener('route-origin-selected',e=>{
      this.source=e.detail.label==='Your location'?'me':'point';
      this.search.value='';this.render();
      if(this.source==='me'){
        if(this.preview.pending){this.preview.show();return;}
        // A location request from the route list keeps the list open.
        this.preview.gpsOrigin=map.origin;
      }
      this.root.open=true;
      this.summary.focus({preventScroll:true});
    });
    this.root.append(this.summary,sources,this.originMessage,this.search,this.recent,this.note,this.list);native.parentElement.after(this.root);
    this.choose=route=>{
      if(native.disabled)return;
      this.preview?.hide();
      this.search.blur();this.root.open=false;this.search.value='';
      if(route.stop && route.distance<=this.radius)chooseNearby(route.route_id,route.stop);
      else{native.value=route.route_id;native.dispatchEvent(new Event('change'));}
      this.render();
      if(window.matchMedia('(max-width:650px)').matches)window.scrollTo({top:0,left:0,behavior:'instant'});
    };
    this.render=()=>{
      const current=catalog.find(r=>r.route_id===native.value);this.summary.textContent=current?.name||'Choose route';
      const query=this.search.value,origin=this.source==='all'?null:map.origin;
      for(const [key,button] of Object.entries(this.sourceButtons))button.setAttribute('aria-pressed',String(key===this.source));
      const routes=rankedRoutes(catalog,this.stops,origin,query).filter(r=>query||!origin||r.distance<=this.radius);
      const nearby=this.preview&&this.source==='me'&&origin&&!query;
      const limit=nearby?'Nearest 10 plus Link':'Nearest 10';
      this.note.textContent=query?`${routes.length} matching routes`:origin?(routes.length?limit+' within '+routeUnits.radius(this.radius)+' · straight-line distance':'No cached routes within '+routeUnits.radius(this.radius)+'. Choose another point or search all routes.'):'All routes · type to search';
      this.recent.replaceChildren();
      const recent=this.history.choices(native.value).map(id=>routes.find(r=>r.route_id===id)||catalog.find(r=>r.route_id===id)).filter(Boolean);
      this.recent.hidden=!recent.length;
      if(recent.length){
        const title=document.createElement('p');title.textContent='Recent routes';this.recent.append(title);
        for(const route of recent){const button=document.createElement('button');button.type='button';button.textContent=route.name||route.route_id;button.setAttribute('aria-label',`Return to ${route.name||route.route_id}`);button.addEventListener('click',()=>this.choose(route));this.recent.append(button);}
      }
      // Leave the live slider connected while filtering so Safari retains the drag.
      const radius=this.preview&&this.source==='me'&&origin&&!query?this.preview.radiusControl(this.list):null;
      if(radius)this.list.querySelectorAll(':scope > button').forEach(button=>button.remove());
      else this.list.replaceChildren();
      for(const route of (query?routes:nearby?nearbyChoices(routes):routes.slice(0,10))){
        const button=document.createElement('button');button.type='button';
        button.textContent=[route.name||route.route_id,route.description||route.long_name,Number.isFinite(route.distance)?routeUnits.shortMeters(route.distance):null].filter(Boolean).join(' · ');
        if(this.preview&&this.source==='me'&&origin&&!query){
          button.style.borderLeft='5px solid '+nearbyColor(route);
        }
        button.setAttribute('aria-pressed',String(native.value===route.route_id));
        button.addEventListener('click',()=>this.choose(route));this.list.insertBefore(button,radius);
      }
    };
    this.search.addEventListener('input',this.render);this.root.addEventListener('toggle',()=>{if(!this.root.open)this.search.blur();this.render();});
    document.addEventListener('units-change',this.render);
    document.addEventListener('route-origin-change',this.render);document.addEventListener('route-loaded',event=>{this.history.viewed(event.detail?.routeId);this.render();});
    this.render();
    fetch('/api/boarding-stops').then(r=>{if(!r.ok)throw Error();return r.json();}).then(stops=>{
      this.stops=stops;
      this.render();
      this.preview?.ready();
    }).catch(()=>{
      this.preview?.ready(false);
      this.note.textContent='Nearby distances unavailable. Search any route.';
    });
  }
};

function isNearbyLink(route){
  return /^[12T] Line$/.test(route.name);
}

// Keep Link distinct from the cool-to-warm boarding distance scale.
function nearbyColor(route){
  if(isNearbyLink(route))return '#7126bf';
  const meters=route.distance;
  if(meters<=125)return '#007447';
  if(meters<=250)return '#0060bc';
  if(meters<=500)return '#44566e';
  if(meters<=750)return '#916200';
  if(meters<=1000)return '#bc4200';
  return '#ae164a';
}

// Only pair the two Link services when the ranked boarding platform matches.
function nearbyBadgeGroups(routes){
  const one=routes.find(route=>route.name==='1 Line');
  const two=routes.find(route=>route.name==='2 Line');
  if(!one?.stop.id||one.stop.id!==two?.stop.id)return routes.map(route=>[route]);
  return [[one,two],...routes.filter(route=>route!==one&&route!==two).map(route=>[route])];
}
if(typeof module!=='undefined')Object.assign(module.exports,{nearbyColor,nearbyBadgeGroups});

// Keep in-range Link platforms discoverable in dense bus corridors.
function nearbyChoices(routes){
  return routes.filter((route,index)=>index<10||isNearbyLink(route));
}

// Map preview of the same boarding choices as the unfiltered nearby list.
class NearbyMap {
  constructor(picker){
    this.picker=picker;
    this.map=picker.map;
    const controls=document.querySelector('.map-framing');
    this.button=document.createElement('button');
    this.button.id='nearby-map';
    this.button.textContent='⌖ Routes near me';
    this.button.title='Hold and slide to a route, then release to review';
    this.menu=document.createElement('div');
    this.menu.id='nearby-choices';
    this.menu.hidden=true;
    this.menu.setAttribute('role','group');
    this.menu.setAttribute('aria-label','Nearby routes by straight-line distance');
    this.button.setAttribute('aria-controls',this.menu.id);
    this.button.setAttribute('aria-expanded','false');
    document.body.append(this.menu);
    this.list=document.createElement('button');
    this.list.hidden=true;
    this.message=document.createElement('span');
    this.message.id='nearby-status';
    this.message.setAttribute('role','status');
    controls.prepend(this.button,this.list,this.message);
    this.list.onclick=()=>{
      picker.root.open=true;
      picker.summary.focus({preventScroll:true});
    };
    let pointerId=null;
    const blockSelection=e=>e.preventDefault();
    const preventSelection=()=>{
      document.documentElement.classList.add('nearby-sliding');
      document.addEventListener('selectstart',blockSelection,true);
    };
    const release=(choice=null)=>{
      if(!this.held&&!this.dotPress)return;
      const shortPress=this.dotPress&&!this.direct;
      clearTimeout(this.dotPress?.timer);
      this.dotPress=null;
      this.direct=false;
      pointerId=null;
      this.held=false;
      this.unlockRadius(this.menu);
      document.documentElement.classList.remove('nearby-sliding');
      document.removeEventListener('selectstart',blockSelection,true);
      if(!shortPress)this.closeChoices();
      if(choice)this.confirm(choice);
    };
    const press=()=>{
      this.dismissPinned();
      picker.root.open=false;
      this.adjusting=false;
      this.animateRadius=true;
      this.held=true;
      if(this.active){this.show();return;}
      if(this.pending)return;
      this.pending=true;
      this.message.textContent='Finding your location…';
      document.getElementById('use-location').click();
    };
    this.button.onpointerdown=e=>{
      if(!e.isPrimary||e.button!==0)return;
      e.preventDefault();
      pointerId=e.pointerId;
      this.button.setPointerCapture(pointerId);
      preventSelection();
      press();
    };
    this.bindDotGesture(preventSelection,release);
    // Mouse capture can outlive button focus. Only keyboard holds end on blur.
    this.button.onpointermove=e=>{
      if(e.pointerId!==pointerId||this.menu.hidden)return;
      if(!this.slideRadius(e))this.highlight(this.choiceAt(e));
    };
    this.button.onpointerup=e=>{
      if(e.pointerId!==pointerId)return;
      release(this.menu.hidden||this.slideRadius(e)?null:this.choiceAt(e));
    };
    for(const event of ['pointercancel','lostpointercapture']){
      this.button.addEventListener(event,e=>{if(e.pointerId===pointerId)release();});
    }
    this.button.addEventListener('blur',()=>{if(pointerId===null)release();});
    this.button.addEventListener('keyup',e=>{
      if(pointerId===null&&(e.key===' '||e.key==='Enter'))release(this.selected);
    });
    window.addEventListener('blur',()=>release());
    document.addEventListener('visibilitychange',()=>{if(document.hidden)release();});
    this.button.onkeydown=e=>{
      if(e.key==='Escape'){release();return;}
      if(!this.menu.hidden&&['+','=','-'].includes(e.key)){
        e.preventDefault();
        this.adjustRadius(picker.radius+(e.key==='-'?-250:250));
        return;
      }
      if(!this.menu.hidden&&this.routes.length&&['ArrowDown','ArrowUp'].includes(e.key)){
        e.preventDefault();
        const i=this.routes.indexOf(this.selected);
        const next=e.key==='ArrowDown'?i+1:(i<=0?this.routes.length-1:i-1);
        this.highlight(this.routes[next%this.routes.length]);
        return;
      }
      if(e.key!==' '&&e.key!=='Enter')return;
      e.preventDefault();
      if(!e.repeat)press();
    };
    this.button.onclick=e=>{if(!e.detail&&!this.held){press();release();}};
    this.button.oncontextmenu=e=>e.preventDefault();
    document.addEventListener('route-location-retry',()=>{
      if(this.pending)this.message.textContent='Checking your location again…';
    });
    document.addEventListener('route-location-error',event=>{
      if(!this.pending)return;
      this.pending=false;
      this.message.replaceChildren(event.detail.message+(this.gpsOrigin?' Showing the last fix. ':' '));
      const pin=document.createElement('button');
      pin.textContent='Pick a point';
      pin.onclick=()=>{
        document.dispatchEvent(new Event('route-location-cancel'));
        document.getElementById('pick-origin').click();
      };
      this.message.append(pin);
    });
    document.addEventListener('route-origin-change',()=>{
      this.gpsOrigin=null;
      this.hide();
    });
    document.addEventListener('route-location-cancel',()=>{
      this.pending=false;
      this.hide();
    });
    document.addEventListener('route-loaded',()=>{
      this.restingView=null;
      if(this.pending)document.dispatchEvent(new Event('route-location-cancel'));
      this.hide();
    });
    document.addEventListener('pointerdown',e=>{
      if(this.pinned&&!this.menu.contains(e.target)&&!e.target.closest('.location-target'))this.dismissPinned();
    },true);
    document.addEventListener('keydown',e=>{
      if(this.pinned&&e.key==='Escape'){
        this.dismissPinned();
        this.map.node.querySelector('.location-target')?.focus({preventScroll:true});
      }
    });
    this.map.drawNearby=unit=>{
      if(this.map.origin&&this.map.origin===this.gpsOrigin)this.draw(unit);
    };
    const refreshList=()=>{
      if(!this.gpsOrigin)return;
      if(this.listVisible){
        this.routes=this.nearest();
        this.loadGeometry();
      }
      this.map.drawPoints();
    };
    picker.root.addEventListener('toggle',refreshList);
    picker.search.addEventListener('input',refreshList);
    picker.sourceButtons.all.addEventListener('click',refreshList);
  }
  bindDotGesture(preventSelection,release){
    const map=this.map,node=map.node;
    const preview=()=>{
      if(this.direct)return;
      this.direct=this.held=true;
      this.pinned=false;
      this.selected=null;
      this.menu.hidden=true;
      this.button.setAttribute('aria-expanded','false');
      this.picker.root.open=false;
      this.animateRadius=true;
      this.flashUntil=performance.now()+1200;
      this.routes=this.nearest();
      this.loadGeometry();
      map.drawPoints();
    };
    this.startDotPress=e=>{
      if(!e.isPrimary||e.button!==0||this.held||map.pickingOrigin)return;
      e.preventDefault();
      preventSelection();
      // Redrawing the labels replaces the dot. Capture on the persistent SVG.
      node.setPointerCapture(e.pointerId);
      this.dotPress={id:e.pointerId,x:e.clientX,y:e.clientY,timer:setTimeout(preview,250)};
    };
    const matches=e=>this.dotPress?.id===e.pointerId;
    node.addEventListener('pointermove',e=>{
      if(!matches(e))return;
      if(Math.hypot(e.clientX-this.dotPress.x,e.clientY-this.dotPress.y)>8)preview();
      if(this.direct)this.highlight(this.mapChoice(e));
    });
    node.addEventListener('pointerup',e=>{
      if(!matches(e))return;
      map.didPan=true; // Consume the synthetic click after a captured tap or drag.
      const tap=!this.direct;
      release(tap?null:this.mapChoice(e));
      if(tap)this.togglePinned();
    });
    for(const type of ['pointercancel','lostpointercapture']){
      node.addEventListener(type,e=>{if(matches(e))release();});
    }
    this.cancelDot=()=>{if(this.dotPress)release();};
    node.addEventListener('pointerdown',e=>{if(!e.isPrimary)this.cancelDot();},true);
    document.addEventListener('keydown',e=>{if(e.key==='Escape')this.cancelDot();});
  }
  mapChoice(e){
    const map=this.map;
    if(Math.hypot(e.clientX-this.dotPress.x,e.clientY-this.dotPress.y)<16)return null;
    if(!map.node.contains(document.elementFromPoint(e.clientX,e.clientY)))return null;
    for(const badge of map.originLayer.querySelectorAll('.nearby-route')){
      const r=badge.getBoundingClientRect();
      if(e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom)
        return this.routes.find(route=>route.route_id===badge.dataset.routeId);
    }
    const point=map.mouse(e),unit=1/map.node.getScreenCTM().a;
    const paths=this.routes.map(route=>this.routeGeometry(route)).filter(Boolean);
    const tolerance=e.pointerType==='touch'?16:9;
    const hits=contextualHits(paths,[point.x,point.y],p=>map.xy(p),tolerance*unit);
    // On shared tracks or streets, require a specific badge.
    if(!hits.length||(hits.length>1&&hits[1].gap-hits[0].gap<2*unit))return null;
    return this.routes.find(route=>route.route_id===hits[0].route.id);
  }
  togglePinned(){
    if(this.held)return;
    if(this.pinned){this.dismissPinned();return;}
    this.pinned=true;
    this.pinnedView=[...this.map.view];
    this.animateRadius=true;
    this.picker.source='me';
    this.picker.search.value='';
    this.picker.render();
    this.show();
  }
  dismissPinned(){
    if(!this.pinned)return;
    this.pinned=false;
    this.restingView=this.pinnedView;
    this.closeChoices();
  }
  get listVisible(){
    return this.picker.root.open&&this.picker.source==='me'&&!this.picker.search.value;
  }
  async loadGeometry(){
    if(this.geometry||this.loadingGeometry||this.map.contextRoutes?.routes.length)return;
    this.loadingGeometry=true;
    try{
      const response=await fetch('/api/context-routes');
      if(!response.ok)return;
      this.geometry=(await response.json()).routes;
      if(this.held||this.pinned||this.listVisible)this.map.drawPoints();
    }catch{
      // The boarding stop remains usable even if linework is unavailable.
    }finally{this.loadingGeometry=false;}
  }
  lockRadius(parent){
    // Hold the track still as rows enter or leave the search area.
    parent.style.height=parent.offsetHeight+'px';
    parent.classList.add('radius-drag');
  }
  unlockRadius(parent){
    parent.classList.remove('radius-drag');
    parent.style.removeProperty('height');
  }
  radiusControl(parent){
    let bar=parent.querySelector('.nearby-radius');
    if(!bar){
      bar=document.createElement('div');
      bar.className='nearby-radius';
      const slider=document.createElement('input');
      slider.type='range';
      slider.min=250;
      slider.max=3000;
      slider.step=250;
      slider.setAttribute('aria-label','Search radius');
      slider.onpointerdown=()=>this.lockRadius(parent);
      slider.onpointerup=slider.onpointercancel=slider.onlostpointercapture=slider.onblur=()=>this.unlockRadius(parent);
      slider.oninput=()=>this.adjustRadius(slider.valueAsNumber);
      bar.append('Radius ',document.createElement('output'),slider);
      parent.append(bar);
    }
    const slider=bar.querySelector('input'),label=routeUnits.radius(this.picker.radius);
    slider.value=this.picker.radius;
    slider.setAttribute('aria-valuetext',label);
    bar.querySelector('output').textContent=label;
    return bar;
  }
  slideRadius(event){
    // The hold button owns pointer capture. Forward horizontal movement once
    // the pointer enters the range, even if filtering shifts the rows above.
    const slider=this.menu.querySelector('input[type=range]');
    if(!slider)return false;
    const rect=slider.getBoundingClientRect();
    if(!this.adjusting){
      if(event.clientY<rect.top||event.clientY>rect.bottom||event.clientX<rect.left||event.clientX>rect.right)return false;
      this.adjusting=true;
      this.lockRadius(this.menu);
      this.highlight(null);
    }
    const fraction=Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width));
    slider.value=Number(slider.min)+fraction*(slider.max-slider.min);
    this.adjustRadius(slider.valueAsNumber);
    return true;
  }
  adjustRadius(meters){
    const picker=this.picker;
    const next=Math.max(250,Math.min(3000,meters));
    if(next===picker.radius)return;
    picker.radius=next;
    picker.render();
    this.routes=this.nearest();
    this.selected=null;
    this.message.textContent=this.routes.length?'':'No cached routes nearby.';
    if(this.held||this.pinned){
      this.openChoices();
      this.fitSearchCircle();
    }else this.map.drawPoints();
  }
  nearest(){
    return nearbyChoices(rankedRoutes(this.picker.catalog,this.picker.stops,this.map.origin)
      .filter(r=>r.distance<=this.picker.radius));
  }
  projectedRadius(){
    return this.picker.radius*this.map.scale/Math.cos(this.map.origin.lat*Math.PI/180);
  }
  openChoices(){
    if(!(this.held||this.pinned)||!this.active)return;
    if(this.held&&!this.adjusting)this.flashUntil=performance.now()+1200;
    if(!this.loaded)return;
    this.loadGeometry();
    const options=document.createElement('div');
    options.setAttribute('role','listbox');
    options.setAttribute('aria-label','Nearby routes');
    const previous=this.menu.querySelector('[role=listbox]');
    if(previous)previous.replaceWith(options);
    else this.menu.prepend(options);
    const anchor=this.button.getBoundingClientRect();
    const available=innerHeight-anchor.bottom-86;
    const rows=Math.max(1,Math.floor(available/34));
    const columns=Math.max(1,Math.ceil(this.routes.length/rows));
    if(!this.menu.classList.contains('radius-drag'))this.menu.style.setProperty('--columns',columns);
    this.menu.style.setProperty('--height',Math.min(42,Math.floor(available/Math.max(1,Math.ceil(this.routes.length/columns))))+'px');
    this.menu.style.left=anchor.left+'px';
    this.menu.style.top=anchor.bottom+5+'px';
    for(const [index,route] of this.routes.entries()){
      const item=document.createElement('div');
      item.dataset.index=index;
      item.dataset.routeId=route.route_id;
      item.style.setProperty('--distance-color',nearbyColor(route));
      item.setAttribute('role','option');
      item.setAttribute('aria-selected','false');
      const name=document.createElement('strong'),distance=document.createElement('span');
      name.textContent=route.name||route.route_id;
      distance.textContent=routeUnits.shortMeters(route.distance);
      if(this.pinned){
        item.tabIndex=0;
        item.onpointerenter=item.onfocus=()=>this.highlight(route);
        item.onpointerleave=item.onblur=()=>{if(this.selected===route)this.highlight(null);};
        item.onclick=()=>{
          this.dismissPinned();
          this.confirm(route);
        };
        item.onkeydown=e=>{
          if(e.key==='Enter'||e.key===' '){e.preventDefault();item.click();}
        };
      }
      item.append(name,distance);
      options.append(item);
    }
    this.radiusControl(this.menu);
    this.menu.hidden=false;
    this.button.setAttribute('aria-expanded','true');
  }
  closeChoices(){
    this.menu.hidden=true;
    this.selected=null;
    this.button.setAttribute('aria-expanded','false');
    if(this.restingView){
      this.map.view=this.restingView;
      this.restingView=null;
      this.map.setView();
    }else this.map.drawPoints();
  }
  choiceAt(event){
    const row=document.elementFromPoint(event.clientX,event.clientY)?.closest('#nearby-choices [data-index]');
    return row?this.routes[Number(row.dataset.index)]:null;
  }
  highlight(route){
    if(this.selected===route)return;
    this.selected=route;
    for(const item of this.menu.querySelectorAll('[data-index]'))item.setAttribute('aria-selected',String(this.routes[item.dataset.index]===route));
    this.map.drawPoints();
  }
  confirm(route){
    const dialog=document.getElementById('nearby-confirm');
    const name=route.name||route.route_id;
    dialog.querySelector('h2').textContent='Take '+(/^\d+$/.test(name)?'Route ':'')+name+'?';
    dialog.querySelector('p').textContent='Board at '+route.stop.name+' · '+routeUnits.shortMeters(route.distance)+' straight-line';
    dialog.returnValue='';
    dialog.onclose=()=>{
      if(dialog.returnValue==='choose')this.picker.choose(route);
    };
    dialog.showModal();
  }
  hide(){
    this.cancelDot();
    this.message.textContent='';
    if(!this.active)return;
    this.active=false;
    this.pinned=false;
    this.list.hidden=true;
    this.button.textContent='⌖ Routes near me';
    this.closeChoices();
  }
  ready(loaded=true){
    this.loaded=loaded;
    if(this.direct){this.routes=this.nearest();this.map.drawPoints();}
    else if(this.active)this.show();
  }
  show(){
    const {picker,map}=this;
    this.pending=false;
    this.active=true;
    this.gpsOrigin=map.origin;
    this.routes=this.nearest();
    this.button.textContent='⌖ Hold for routes';
    this.list.hidden=!this.loaded;
    this.list.textContent='List';
    this.list.setAttribute('aria-label','List nearby routes');
    this.message.textContent=this.loaded===false?'Nearby stops unavailable.':this.loaded===undefined?'Loading stops…':
      this.routes.length?'':'No cached routes nearby.';
    picker.root.open=false;
    if(!this.pinned)this.button.focus({preventScroll:true});
    map.interruptRide();
    if(this.restingView)this.closeChoices();
    this.openChoices();
    const points=[map.origin,...this.routes.map(({stop})=>originPoint(stop.lat,stop.lon))];
    // Expand the current visible extent, preserving the old map for orientation.
    const rect=map.node.getBoundingClientRect();
    const [left,top,right,bottom]=map.routeFrameArea();
    const unit=1/map.node.getScreenCTM().a;
    const center=map.mouse({clientX:rect.left+(left+right)/2,clientY:rect.top+(top+bottom)/2});
    const halfW=Math.max(1,(right-left)/2-40),halfH=Math.max(1,(bottom-top)/2-40);
    let minX=center.x-halfW*unit,maxX=center.x+halfW*unit;
    let minY=center.y-halfH*unit,maxY=center.y+halfH*unit;
    for(const point of points){
      const [x,y]=map.xy([point.x,point.y]);
      minX=Math.min(minX,x);maxX=Math.max(maxX,x);
      minY=Math.min(minY,y);maxY=Math.max(maxY,y);
    }
    map.view=fittedRouteView([minX,minY,maxX,maxY],rect.width,rect.height,[left,top,right,bottom],40);
    this.fitSearchCircle();
  }
  fitSearchCircle(){
    const map=this.map;
    if(!this.menu.hidden){
      const rect=map.node.getBoundingClientRect();
      const [,top,right,bottom]=map.routeFrameArea();
      if(this.restingView)map.view=this.restingView;
      const inset=this.menu.getBoundingClientRect().right-rect.left+6;
      const [x,y]=map.xy([map.origin.x,map.origin.y]),r=this.projectedRadius();
      const scale=map.view[2]/rect.width;
      const fit=fittedRouteView([x-r,y-r,x+r,y+r],rect.width,rect.height,[inset,top,right,bottom],30);
      this.restingView=map.view;
      if(fit[2]>map.view[2])map.view=fit;
      else{
        const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
        map.view=[clamp(map.view[0],x+r-(right-30)*scale,x-r-(inset+30)*scale),
          clamp(map.view[1],y+r-(bottom-30)*scale,y-r-(top+30)*scale),...map.view.slice(2)];
      }
    }
    map.setView();
  }
  routeGeometry(route){
    return this.map.contextRoutes?.routes.find(r=>r.id===route.route_id)
      ||this.geometry?.find(r=>r.id===route.route_id);
  }
  drawRouteLines(layer){
    const map=this.map;
    // The SVG projection changes when the main route changes. Reuse path data
    // during hover, panning and zooming within that projection.
    if(this.projection!==map.bounds){
      this.projection=map.bounds;
      this.pathCache=new WeakMap();
    }
    // Draw nearest routes last on shared streets, then the highlighted route.
    const routes=this.routes.filter(route=>route!==this.selected).reverse();
    if(this.selected)routes.push(this.selected);
    for(const route of routes){
      const geometry=this.routeGeometry(route);
      if(!geometry)continue;
      if(!this.pathCache.has(geometry)){
        this.pathCache.set(geometry,map.path({type:'MultiLineString',coordinates:geometry.paths}));
      }
      const highlighted=route===this.selected;
      const attrs={d:this.pathCache.get(geometry),fill:'none','vector-effect':'non-scaling-stroke',
        'stroke-linejoin':'round','stroke-linecap':'round'};
      if(highlighted)map.el('path',{...attrs,stroke:'white','stroke-width':8},layer);
      map.el('path',{...attrs,class:highlighted?'nearby-line nearby-highlight':'nearby-line',
        'data-route-id':route.route_id,stroke:nearbyColor(route),
        'stroke-width':highlighted?5:3,opacity:highlighted?1:this.selected?0.18:0.82},layer);
    }
  }
  draw(unit){
    const map=this.map,layer=map.originLayer;
    const [ox,oy]=map.xy([map.origin.x,map.origin.y]);
    if(this.held||this.pinned||this.listVisible){
      const area=map.el('circle',{class:'nearby-search-area',cx:ox,cy:oy,r:this.projectedRadius(),
        fill:'#167bd5','fill-opacity':.12,stroke:'#167bd5','stroke-opacity':.55,
        'vector-effect':'non-scaling-stroke'},layer);
      if((this.held||this.pinned)&&this.animateRadius&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
        this.animateRadius=false;
        map.el('animate',{attributeName:'r',from:0,to:this.projectedRadius(),dur:'0.25s',begin:'indefinite'},area).beginElement();
      }
      this.drawRouteLines(layer);
    }
    // Lay out labels in screen pixels, independent of the route's map scale.
    const root=map.el('g',{transform:'translate('+ox+' '+oy+') scale('+unit+')'},layer);
    const lines=map.el('g',{},root),dots=map.el('g',{},root),labels=map.el('g',{},root);
    const target=map.el('g',{class:'location-target',role:'button',tabindex:0,'pointer-events':'all',
      'aria-label':'Routes near my location','aria-controls':this.menu.id,'aria-expanded':String(!!this.pinned)},root);
    map.el('title',{},target).textContent=this.pinned?'Close nearby routes':'Tap for a list or hold and slide to a route';
    target.onpointerdown=this.startDotPress;
    map.el('circle',{r:20,fill:'transparent'},target);
    map.el('circle',{class:'nearby-location',r:9,fill:'#167bd5',stroke:'white','stroke-width':3},target);
    target.onclick=e=>{e.stopPropagation();this.togglePinned();};
    target.onkeydown=e=>{
      if(e.key==='Enter'||e.key===' '){
        e.preventDefault();
        this.togglePinned();
        if(this.pinned)this.menu.querySelector('[role=option],input[type=range]')?.focus({preventScroll:true});
      }
    };
    if(!(this.held||this.pinned)||this.picker.root.open)return;
    const remaining=this.held?this.flashUntil-performance.now():0;
    if(remaining>0)map.el('text',{class:'nearby-you',style:'animation-duration:'+remaining+'ms','text-anchor':'middle',y:-19,fill:'#083968',stroke:'white','stroke-width':4,
      'paint-order':'stroke','font-size':14,'font-weight':700},root).textContent='You';
    const occupied=[[0,0,24,24],[0,-25,40,20]];
    const matrix=map.node.getScreenCTM();
    const left=-matrix.e-ox/unit,top=-matrix.f-oy/unit;
    const menuRight=this.menu.getBoundingClientRect().right;
    const bounds=this.direct?map.routeFrameArea():null;
    const rect=map.node.getBoundingClientRect();
    const stops=new Map();
    const groups=nearbyBadgeGroups(this.routes);
    const choices=this.selected&&!this.direct?groups.filter(group=>group.includes(this.selected)):groups;
    for(const [route] of choices){
      const {stop}=route;
      if(stops.has(stop.id))continue;
      const point=originPoint(stop.lat,stop.lon);
      const [sx,sy]=map.xy([point.x,point.y]);
      const x=(sx-ox)/unit,y=(sy-oy)/unit;
      stops.set(stop.id,[x,y]);
      occupied.push([x,y,12,12]);
      const active=this.selected?.stop.id===stop.id;
      map.el('circle',{class:'nearby-stop',cx:x,cy:y,r:active?10:5,fill:active?'#ffd15b':'#fff',stroke:nearbyColor(route),'stroke-width':2},dots);
    }
    for(const group of choices){
      const {stop}=group[0],[x,y]=stops.get(stop.id),color=nearbyColor(group[0]);
      const names=group.map(route=>{
        const name=route.name||route.route_id;
        return name.length>15?name.slice(0,14)+'…':name;
      });
      const segment=Math.max(40,names[0].length*8+16);
      const width=segment*group.length,side=width/2+16;
      // With no list open, spread crowded badges farther from the stop.
      const offsets=[[0,-34],[0,34],[-side,0],[side,0],[-side,-40],[side,-40],[-side,40],[side,40],[0,-78],[0,78]];
      if(this.direct||group.length>1){
        for(let radius=64;radius<=240;radius+=24){
          for(let i=0;i<16;i++){
            const angle=i*Math.PI/8;
            offsets.push([radius*Math.cos(angle),radius*Math.sin(angle)]);
          }
        }
      }
      for(const [dx,dy] of offsets){
        const px=x+dx,py=y+dy;
        if(px-width/2<left+menuRight||px+width/2>left+innerWidth||py-16<top||py+16>top+innerHeight)continue;
        if(bounds&&(px-width/2<left+rect.left+bounds[0]||px+width/2>left+rect.left+bounds[2]||
          py-16<top+rect.top+bounds[1]||py+16>top+rect.top+bounds[3]))continue;
        if(occupied.some(([a,b,w,h])=>Math.abs(px-a)<(width+w)/2+4&&Math.abs(py-b)<20+h/2))continue;
        occupied.push([px,py,width,32]);
        map.el('line',{x1:x,y1:y,x2:px,y2:py,stroke:color,'stroke-width':2},lines);
        const badge=map.el('g',{transform:'translate('+px+' '+py+')'},labels);
        if(group.length>1){
          badge.classList.add('nearby-link-pair');
          map.el('rect',{x:-width/2,y:-16,width,height:32,rx:10,fill:color,stroke:'white','stroke-width':2},badge);
        }
        group.forEach((route,i)=>{
          const selected=route===this.selected;
          const button=map.el('g',{class:'nearby-route',opacity:this.selected&&!selected ? .55 : 1,
            transform:'translate('+((i+.5)*segment-width/2)+' 0)','data-stop':stop.id,'data-route-id':route.route_id},badge);
          map.el('rect',{x:-segment/2,y:-16,width:segment,height:32,rx:10,fill:color,
            stroke:selected?'#ffd15b':group.length>1?'none':'white','stroke-width':2},button);
          map.el('text',{'text-anchor':'middle',y:5,fill:'white','font-size':13,'font-weight':650},button).textContent=names[i];
        });
        if(group.length>1)map.el('line',{x1:0,y1:-12,x2:0,y2:12,stroke:'white'},badge);
        break;
      }
    }
  }
}
