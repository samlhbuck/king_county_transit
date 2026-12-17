// Browser integration for the production ContextRoutes layer, with a synthetic
// cache and a small SVG camera fixture (no API credentials or raw data needed).
const {spawn}=require('node:child_process');
const {readFileSync}=require('node:fs');
const {createServer}=require('node:http');
const assert=require('node:assert/strict');

const script=readFileSync(require.resolve('../web/route_visibility.js'));
const html=`<!doctype html><meta name="viewport" content="width=device-width">
<input id="frontage-position"><div id="filter-dialog"></div>
<svg id="map" style="display:block;width:min(800px,100%);height:600px" viewBox="-350 -300 700 600">
<g id="catchment"></g></svg><output id="result">not run</output>
<div class="frontage-axis"><span></span><button id="frontage-length"></button></div>
<script src="/units.js"></script><script src="/route_visibility.js"></script><script>
(async()=>{
  const node=document.querySelector('#map');
  const map={node,scale:1,data:{routeId:'44',route:[]},profilePin:{x:0,y:0},
    xy:([x,y])=>[x,-y],inverse:(x,y)=>[x,-y],
    visibleBounds:()=>{const {x,y,width,height}=node.viewBox.baseVal;return [x,y,width,height];},
    routeFrameArea:()=>[0,0,node.clientWidth,node.clientHeight],
    catchmentLayer:document.querySelector('#catchment'),
    el(tag,attrs,parent=node){const el=document.createElementNS(node.namespaceURI,tag);
      Object.entries(attrs).forEach(([k,v])=>el.setAttribute(k,v));parent.append(el);return el;},
    path(g){return g.coordinates.map(([x,y],i)=>(i?'L':'M')+x+' '+(-y)).join(' ');}
  };
  const originalFetch=window.fetch;
  let requests=0;
  window.fetch=async (...args)=>{
    const response=await originalFetch(...args);
    if(++requests!==1)return response;
    const data=await response.json();
    return Response.json({routes:data.routes.filter(r=>r.id!=='67')});
  };
  const c=new ContextRoutes(map);
  for(let i=0;i<30&&!c.nodes?.size;i++)await new Promise(r=>setTimeout(r,50));
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const visible=id=>c.visibleIds.has(id)&&c.nodes.get(id).getAttribute('tabindex')==='0';
  c.update();
  check(!c.nodes.has('67'),'67 starts uncached');
  function load(routeId){
    map.data.routeId=routeId;
    c.attach();
    document.dispatchEvent(new CustomEvent('route-loaded',{detail:{routeId}}));
  }
  load('67');
  for(let i=0;i<30&&!c.nodes.has('67');i++)await new Promise(r=>setTimeout(r,50));
  c.update();
  check(c.nodes.has('67')&&!visible('67'),'newly cached active route stays hidden');
  load('44');
  c.update();
  check(requests===2&&c.metrics.textContent.includes('67 ·'),'return uses refreshed diagnostics');
  check(c.useScale&&visible('67')&&!visible('no-stop')&&!visible('44'),'close zoom and active-route exclusion');
  map.profilePin={x:-345,y:0}; c.update();
  check(!visible('67'),'moving the scrubber focus changes eligibility without changing the scale');
  map.profilePin={x:0,y:0};
  node.setAttribute('viewBox','-4000 -3000 8000 6000'); c.update();
  check(!visible('67')&&visible('wide'),'wide zoom requires in-view stop spread');
  document.querySelector('#context-scale-eligibility').click(); c.update();
  check(!c.useScale&&c.analysis.grid.mode==='baseline','switch back to original grid');
  check(c.metrics.textContent.includes('eligible'),'original grid diagnostics remain');
  document.querySelector('#context-scale-eligibility').click(); c.update();
  check(c.metrics.textContent.includes('no cached boarding stops')&&!c.debugLayer.childElementCount,
    'scale diagnostics explain missing data without drawing boxes');
  c.filtered=false; c.update();
  check(visible('no-stop'),'bypass shows in-view lines with missing stop data');
  document.querySelector('#result').textContent='PASS';
})().catch(e=>{document.querySelector('#result').textContent=e.message;});
</script>`;
const cross=[[30,-1800],[30,1800]];
const data={routes:[
  {id:'44',paths:[[[-3000,0],[3000,0]]],boardingPoints:[[0,0]]},
  {id:'67',paths:[cross],boardingPoints:[[30,150],[30,300]]},
  {id:'wide',paths:[cross],boardingPoints:[[30,-1200],[30,1200]]},
  {id:'no-stop',paths:[cross],boardingPoints:[]},
]};
const server=createServer((req,res)=>{
  if(req.url==='/route_visibility.js'){res.setHeader('Content-Type','application/javascript');res.end(script);}
  else if(req.url==='/units.js'){res.setHeader('Content-Type','application/javascript');res.end(readFileSync(require.resolve('../web/units.js')));}
  else if(req.url==='/api/context-routes'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));}
  else{res.setHeader('Content-Type','text/html');res.end(html);}
});
server.listen(0,'127.0.0.1',async()=>{
  try{
    for(const width of [1280,390]){
      const run=spawn(process.env.CHROME_BIN||'chromium',['--no-sandbox','--headless','--disable-gpu','--dump-dom',
        '--virtual-time-budget=3500',`--window-size=${width},844`,
        `http://127.0.0.1:${server.address().port}/?diagnostics=1`]);
      let stdout='',stderr='';
      run.stdout.on('data',d=>stdout+=d);run.stderr.on('data',d=>stderr+=d);
      const code=await new Promise((resolve,reject)=>{run.on('error',reject);run.on('close',resolve);});
      assert.equal(code,0,stderr);
      assert.match(stdout,/<output id="result">PASS<\/output>/,stdout.match(/<output[^>]*>.*?<\/output>/)?.[0]);
      console.log(`Scale layer: zoom, scrub, grid comparison and bypass passed at ${width}px.`);
    }
  }catch(e){console.error(e);process.exitCode=1;}
  finally{server.close();}
});
