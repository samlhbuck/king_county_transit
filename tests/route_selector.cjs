// Dependency-free Chrome smoke test. Requires Node 22+ and Google Chrome.
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'route-explorer-chrome-'));
const chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
  `--user-data-dir=${profile}`, 'about:blank',
], {stdio: 'ignore'});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let socket;
(async () => {
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(100);
  const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let seq = 0;
  const pending = new Map(), exceptions = [];
  socket.onmessage = event => {
    const data = JSON.parse(event.data);
    if (data.id) { const task = pending.get(data.id); pending.delete(data.id); data.error ? task.reject(data.error) : task.resolve(data.result); }
    if (data.method === 'Runtime.exceptionThrown') exceptions.push(data.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, {resolve, reject}); socket.send(JSON.stringify({id, method, params})); });
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  await send('Runtime.enable');
  await send('Page.enable');

  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await send('Page.navigate',{url:(process.env.APP_URL || 'http://127.0.0.1:8000')+'/?offline=1'});
  let ready=false;
  for(let i=0;i<300;i++){ready=await evaluate(`!!document.querySelector('#dashboard:not([hidden]) .stop-marker')`);if(ready)break;await sleep(100);}
  assert.ok(ready,'app loaded');
  for(const width of [1280,651,390]){
    await send('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:width<=650});
    await sleep(200);
    const layout=await evaluate(`(()=>{
      const picker=document.querySelector('.mobile-route-picker');
      const toolbar=picker.closest('.route-tools');
      const header=[picker.querySelector('summary'),...toolbar.querySelectorAll(':scope > button')];
      const positions=()=>header.map(el=>[el.offsetWidth,el.getBoundingClientRect().left,el.getBoundingClientRect().top]);
      const before=positions();
      picker.querySelector('summary').click();
      const after=positions();
      const panel=innerWidth>650 ? toolbar : picker;
      const usable=panel.clientWidth-parseFloat(getComputedStyle(panel).paddingInlineStart)*2;
      const widths=['.route-sources','input[type=search]','div:last-child > button'].map(s=>picker.querySelector(s).offsetWidth);
      picker.querySelector('summary').click();
      return {before,after,usable,widths};
    })()`);
    assert.ok(layout.usable>0 && layout.widths.every(w=>Math.abs(w-layout.usable)<=1),JSON.stringify({width,layout}));
    if(width>650)assert.deepEqual(layout.after,layout.before,'desktop toolbar stays in place');
  }
  const selected=await evaluate(`document.getElementById('route').value`);
  const viewport=await evaluate(`document.getElementById('map').getAttribute('viewBox')`);
  await evaluate(`document.querySelector('.mobile-route-picker').open=true;document.querySelectorAll('.route-sources button')[1].click()`);
  assert.ok(await evaluate(`document.getElementById('origin-dialog').open`));
  await evaluate(`document.getElementById('use-map-center').click()`);
  assert.equal(await evaluate(`document.getElementById('origin-dialog').open`),false);
  assert.ok(await evaluate(`document.querySelector('.mobile-route-picker').open`));
  assert.equal(await evaluate(`document.getElementById('route').value`),selected);
  assert.equal(await evaluate(`document.getElementById('map').getAttribute('viewBox')`),viewport);
  await evaluate(`navigator.geolocation.getCurrentPosition=success=>success({coords:{latitude:47.61,longitude:-122.32,accuracy:20}});document.querySelectorAll('.route-sources button')[0].click()`);
  assert.equal(await evaluate(`document.querySelectorAll('.route-sources button')[0].getAttribute('aria-pressed')`),'true');
  assert.ok(await evaluate(`document.querySelector('.mobile-route-picker').open`));
  assert.equal(await evaluate(`document.getElementById('route').value`),selected);
  await evaluate(`document.querySelectorAll('.route-sources button')[1].click();document.getElementById('pick-origin').click();document.getElementById('cancel-pin').click()`);
  assert.ok(await evaluate(`document.querySelector('.mobile-route-picker').open`),'cancel returns to selector');
  await evaluate(`document.querySelectorAll('.route-sources button')[2].click()`);
  assert.equal(await evaluate(`document.getElementById('route').value`),selected);
  assert.ok(await evaluate(`document.documentElement.scrollWidth<=innerWidth`),'no horizontal overflow');
  assert.ok(await evaluate(`document.getElementById('map').getBoundingClientRect().height>150`),'map visible');
  const shot=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync('/tmp/route-selector.png',Buffer.from(shot.data,'base64'));
  // Same physical intersection, different directional boarding stops.
  for(const [latitude,longitude,id] of [[47.615696,-122.309723,'1_107'],[47.615521,-122.310516,'1_123']]){
    await evaluate(`navigator.geolocation.getCurrentPosition=ok=>ok({coords:{latitude:${latitude},longitude:${longitude},accuracy:10}});
      document.querySelector('.route-sources button').click()`);
    const result=`[...document.querySelectorAll('.mobile-route-picker>div:last-child button')].find(b=>b.textContent.startsWith('G Line')&&b.textContent.endsWith('0 ft'))`;
    for(let i=0;i<100&&!await evaluate(`!!(${result})`);i++)await sleep(50);
    await evaluate(`(${result}).click()`);
    for(let i=0;i<300&&await evaluate("document.getElementById('route').disabled");i++)await sleep(100);
    assert.equal(await evaluate("document.getElementById('route').value"),'1_102745');
    assert.deepEqual(await evaluate(`(()=>{
      const marker=document.querySelector('.stop-marker[aria-pressed=true]');
      const box=marker.getBoundingClientRect();
      const tick=document.querySelector('.frontage-stop[aria-pressed=true]');
      return [marker.dataset.boardingId,tick.dataset.boardingId,
        Math.round(parseFloat(tick.style.left)*10)===Number(document.getElementById('frontage-position').value),
        Math.abs(box.x+box.width/2-innerWidth/2)<25&&Math.abs(box.y+box.height/2-innerHeight/2)<25];
    })()`),[id,id,true,true]);
    const other=id==='1_107'?'1_123':'1_107';
    const pairState=()=>evaluate(`[
      document.querySelector('.stop-marker[aria-pressed=true]').dataset.boardingId,
      document.querySelector('.opposite-stop-ring').parentElement.dataset.boardingId,
      document.querySelector('.paired-tick').dataset.boardingId,
      document.querySelector('#boarding-pair [aria-pressed=true]').dataset.boardingId,
      document.querySelector('.frontage-stop[aria-pressed=true]').dataset.boardingId
    ]`);
    assert.deepEqual(await pairState(),[id,other,other,id,id]);
    const camera=await evaluate("document.getElementById('map').getAttribute('viewBox')");
    await evaluate(`document.getElementById('mobile-details').click();document.querySelector('#boarding-pair [aria-pressed=false]').click()`);
    assert.deepEqual(await pairState(),[other,id,id,other,other]);
    await evaluate(`document.getElementById('mobile-close-details').click();document.querySelector('.opposite-stop-ring').parentElement.dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    assert.deepEqual(await pairState(),[id,other,other,id,id]);
    assert.equal(await evaluate("document.getElementById('map').getAttribute('viewBox')"),camera);
  }
  assert.ok(await evaluate("!!document.querySelector('#nearby-map')"));
  await evaluate("document.getElementById('frontage-length').click()");
  await send('Page.navigate',{url:(process.env.APP_URL||'http://127.0.0.1:8000')+'/?offline=1'});
  await sleep(300);
  for(let i=0;i<300&&!await evaluate("!!document.querySelector('#nearby-map')&&!!document.querySelector('.stop-marker')");i++)await sleep(100);
  assert.match(await evaluate("document.getElementById('frontage-length').textContent"),/ km$/,'metric preference survives navigation');
  await send('Emulation.setTouchEmulationEnabled',{enabled:true});
  const before=await evaluate(`(()=>{
    navigator.geolocation.getCurrentPosition=(ok,fail)=>setTimeout(()=>fail({code:1}),80);
    const r=document.querySelector('#nearby-map').getBoundingClientRect();
    return {x:r.x+10,y:r.y+10,width:document.querySelector('#map').viewBox.baseVal.width,route:document.querySelector('#route').value};
  })()`);
  const hold=()=>send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:before.x,y:before.y}]});
  const tap=async()=>{
    await hold();
    await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await sleep(250);
  };
  await tap();
  assert.match(await evaluate("document.getElementById('nearby-status').textContent"),/denied/);
  assert.equal(await evaluate("document.querySelector('.mobile-route-picker').open"),false);
  assert.ok(await evaluate("!!document.querySelector('#nearby-status button')"),'manual fallback after denial');
  await evaluate("document.querySelector('#nearby-status button').click()");
  assert.ok(await evaluate("!document.querySelector('#pin-prompt').hidden"));
  await evaluate("document.querySelector('#cancel-pin').click();document.querySelector('.mobile-route-picker').open=false");
  await sleep(150);
  await evaluate("window.attempts=0;navigator.geolocation.getCurrentPosition=(ok,fail)=>++attempts===1?fail({code:2}):setTimeout(()=>ok({coords:{latitude:47.661,longitude:-122.317,accuracy:15}}),100)");
  await tap();
  await sleep(850);
  assert.equal(await evaluate('attempts'),2,'unavailable location retries once');
  assert.equal(await evaluate("document.querySelector('.mobile-route-picker').open"),false);
  assert.ok(await evaluate("!!document.querySelector('.nearby-location')&&!document.querySelector('.nearby-route')"),'quick tap keeps location only');
  await hold();
  for(let i=0;i<60&&!await evaluate("!!document.querySelector('.nearby-route')");i++)await sleep(50);
  assert.ok(await evaluate("!!document.querySelector('.nearby-route')"),'routes during press');
  assert.ok(await evaluate("document.querySelector('#map').viewBox.baseVal.width")>before.width,'zoom out to include distant location');
  assert.ok(await evaluate(`(()=>{
    const dot=document.querySelector('.nearby-location').getBoundingClientRect();
    return dot.left>0&&dot.right<innerWidth&&dot.top>document.querySelector('.map-framing').getBoundingClientRect().bottom&&dot.bottom<document.querySelector('#frontage-lens').getBoundingClientRect().top;
  })()`),'location in usable viewport');
  for(const type of ['touchEnd','touchCancel']){
    if(type==='touchCancel')await hold();
    await send('Input.dispatchTouchEvent',{type,touchPoints:[]});
    await sleep(100);
    assert.equal(await evaluate("!!document.querySelector('.nearby-route')"),false);
    assert.ok(await evaluate("!!document.querySelector('.nearby-location')"));
  }
  await hold();
  for(let i=0;i<80&&!await evaluate("!!document.querySelector('.nearby-line')");i++)await sleep(50);
  const previewColors=()=>evaluate(`(()=>{
    const rows=[...document.querySelectorAll('#nearby-choices [role=option]')];
    const lines=[...document.querySelectorAll('.nearby-line')];
    const badges=[...document.querySelectorAll('.nearby-route')];
    return rows.map(row=>{
      const matches=el=>el.dataset.routeId===row.dataset.routeId;
      return {id:row.dataset.routeId,color:getComputedStyle(row).borderLeftColor,
        line:getComputedStyle(lines.find(matches)).stroke,
        badge:badges.find(matches)?getComputedStyle(badges.find(matches).querySelector('rect')).fill:null};
    });
  })()`);
  const colors=await previewColors();
  assert.ok(colors.length>1&&colors.every(c=>c.color===c.line),'each nearby line matches its selector row');
  assert.ok(colors.some(c=>c.badge)&&colors.every(c=>!c.badge||c.badge===c.color),'badges use line colors');
  assert.ok(new Set(colors.map(c=>c.line)).size>1,'multiple distance colors');
  const circleRadius=()=>evaluate("Number(document.querySelector('.nearby-search-area').getAttribute('r'))");
  const initialRadius=await circleRadius();
  assert.ok(initialRadius>0);
  assert.ok(await evaluate(`(()=>{
    const circle=document.querySelector('.nearby-search-area').getBoundingClientRect();
    const list=document.getElementById('nearby-choices').getBoundingClientRect();
    return circle.left>=list.right&&circle.right<=innerWidth;
  })()`),'circle fits beside the route choices');
  const selectionAllowed=()=>evaluate("document.body.dispatchEvent(new Event('selectstart',{bubbles:true,cancelable:true}))");
  assert.equal(await selectionAllowed(),false);
  const rangePoint=fraction=>evaluate(`(()=>{
    const r=document.querySelector('#nearby-choices input[type=range]').getBoundingClientRect();
    return {x:r.left+r.width*${fraction},y:r.top+r.height/2};
  })()`);
  const smaller=await rangePoint(2/11);
  await send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[smaller]});
  await sleep(80);
  assert.ok(Math.abs(await circleRadius()/initialRadius-.75)<.001);
  for(const current of await previewColors())assert.equal(current.line,colors.find(c=>c.id===current.id).line);
  assert.equal(await evaluate("document.querySelector('#nearby-choices output').textContent"),'0.75 km');
  await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  assert.equal(await selectionAllowed(),true);
  assert.ok(await evaluate("!document.querySelector('.nearby-search-area,.nearby-line')&&!document.getElementById('nearby-confirm').open"));
  const nearbyRow=()=>evaluate(`(()=>{
    const row=document.querySelector('#nearby-choices [role=option]');
    const r=row.getBoundingClientRect();
    return {x:r.left+r.width/2,y:r.top+r.height/2};
  })()`);
  const checkHighlight=async()=>{
    for(let i=0;i<80&&!await evaluate("!!document.querySelector('.nearby-highlight')");i++)await sleep(50);
    assert.ok(await evaluate("!!document.querySelector('.nearby-highlight')"),'cached route shown on map');
    assert.ok(await evaluate("!!document.querySelector('#nearby-choices [aria-selected=true]')"));
  };
  await hold();
  assert.ok(await evaluate("!!document.querySelector('.nearby-you')"));
  await send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[await nearbyRow()]});
  await checkHighlight();
  await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await sleep(100);
  assert.ok(await evaluate("document.getElementById('nearby-confirm').open"));
  assert.ok(await evaluate("document.getElementById('nearby-choices').hidden&&!document.querySelector('.nearby-you,.nearby-highlight,.nearby-route')"));
  await evaluate("document.querySelector('#nearby-confirm [value=cancel]').click()");
  await sleep(100);
  assert.equal(await evaluate("document.querySelector('#route').value"),before.route);
  // A tap on the existing GPS fix opens the selector without another request.
  await evaluate("navigator.geolocation.getCurrentPosition=()=>{throw Error('unexpected location request')}");
  const dotPosition=()=>evaluate(`(()=>{
    const r=document.querySelector('.nearby-location').getBoundingClientRect();
    return {x:r.left+r.width/2,y:r.top+r.height/2};
  })()`);
  const tapAt=async point=>{
    await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
    await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await sleep(150);
  };
  const isOpen=()=>evaluate("!document.getElementById('nearby-choices').hidden&&!!document.querySelector('.nearby-search-area')&&!document.querySelector('.nearby-you')");
  await tapAt(await dotPosition());
  assert.ok(await isOpen(),'location tap keeps choices visible after release');
  await evaluate("window.testRange=document.querySelector('#nearby-choices input[type=range]')");
  await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[await rangePoint(.22)]});
  const startY=(await rangePoint(.2)).y;
  for(const fraction of [.65,.9,.01,.3]){
    await send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[await rangePoint(fraction)]});
    await sleep(80);
    assert.equal((await rangePoint(.2)).y,startY,'filtering keeps slider in place');
    assert.ok(await evaluate("testRange.isConnected"),'live slider stays connected');
    assert.ok(await isOpen(),'drag keeps pinned choices open');
  }
  await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await sleep(100);
  assert.ok(Math.abs(await circleRadius()/initialRadius-1)<.001);
  await tapAt(await dotPosition());
  assert.equal(await isOpen(),false,'tap again to dismiss');
  assert.equal(await evaluate("document.querySelectorAll('.nearby-line').length"),0);
  await tapAt(await dotPosition());
  await tapAt(await nearbyRow());
  assert.ok(await evaluate("document.getElementById('nearby-confirm').open"));
  await evaluate("document.querySelector('#nearby-confirm [value=cancel]').click()");
  await sleep(100);
  assert.equal(await evaluate("document.querySelector('#route').value"),before.route);
  await evaluate("document.getElementById('open-origin').click()");
  assert.equal(await evaluate("document.querySelector('.mobile-route-picker').open"),false,'flagged location control stays on map');
  await evaluate("document.querySelector('#nearby-map + button').click()");
  assert.ok(await evaluate("document.querySelector('.mobile-route-picker').open"));
  const setRange=meters=>evaluate(`(()=>{
    const slider=document.querySelector('.mobile-route-picker .nearby-radius input');
    slider.value=${meters};
    slider.dispatchEvent(new Event('input',{bubbles:true}));
    return slider.isConnected;
  })()`);
  assert.ok(await setRange(250));
  assert.equal(await evaluate("document.querySelector('.mobile-route-picker .nearby-radius output').textContent"),'0.25 km');
  assert.ok(await evaluate(`[...document.querySelectorAll('.mobile-route-picker>div:last-child>button')].every(b=>Number(b.textContent.match(/(\\d+) m$/)[1])<=250)`));
  assert.ok(await setRange(1000));
  assert.ok(Math.abs(await circleRadius()/initialRadius-1)<.001);
  const distanceLabels=()=>evaluate(`[document.querySelector('.mobile-route-picker>div:last-child button').textContent,document.getElementById('origin-status').textContent]`);
  const [metric,accuracy]=await distanceLabels();
  assert.match(metric,/ m$/);
  assert.match(accuracy,/±15 m/);
  await evaluate("document.getElementById('frontage-length').click()");
  const [imperial,feet]=await distanceLabels();
  assert.match(imperial,/ ft$/);
  assert.match(feet,/±49 ft/);
  assert.ok(await evaluate("!!document.querySelector('.nearby-line')"),'nearby list shows route geometry');
  await evaluate("document.querySelectorAll('.route-sources button')[2].click()");
  assert.equal(await evaluate("document.querySelectorAll('.nearby-line').length"),0,'All routes clears temporary lines');
  await evaluate("document.querySelector('.mobile-route-picker').open=false");
  await send('Emulation.setTouchEmulationEnabled',{enabled:false});
  await send('Emulation.setDeviceMetricsOverride',{width:1280,height:850,deviceScaleFactor:1,mobile:false});
  await sleep(200);
  const mouse=await evaluate(`(()=>{
    const r=document.getElementById('nearby-map').getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2,button:'left',clickCount:1};
  })()`);
  const clickAt=async point=>{
    for(const type of ['mousePressed','mouseReleased']){
      await send('Input.dispatchMouseEvent',{...mouse,...point,type,buttons:type==='mousePressed'?1:0});
    }
  };
  await clickAt(await dotPosition());
  assert.ok(await isOpen(),'desktop location click');
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...await nearbyRow()});
  await checkHighlight();
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape'});
  assert.equal(await isOpen(),false,'escape dismisses pinned list');
  await send('Input.dispatchMouseEvent',{...mouse,type:'mousePressed',buttons:1});
  await evaluate("document.getElementById('nearby-map').blur()");
  assert.equal(await selectionAllowed(),false);
  await send('Input.dispatchMouseEvent',{...mouse,x:850,y:460,type:'mouseMoved',buttons:1});
  assert.ok(await evaluate("getSelection().isCollapsed&&getComputedStyle(document.body).userSelect==='none'"));
  await sleep(200);
  assert.ok(await evaluate("!!document.querySelector('.nearby-route')"),'mouse hold survives button focus loss');
  await send('Input.dispatchMouseEvent',{...mouse,x:800,y:350,type:'mouseReleased',buttons:0});
  assert.equal(await selectionAllowed(),true);
  assert.equal(await evaluate("!!document.querySelector('.nearby-route')"),false,'release outside clears preview');
  assert.ok(await evaluate("!!document.querySelector('.nearby-location')"));
  assert.ok(await evaluate("!document.getElementById('nearby-confirm').open"));
  await send('Input.dispatchMouseEvent',{...mouse,type:'mousePressed',buttons:1});
  const target=await nearbyRow();
  await send('Input.dispatchMouseEvent',{...mouse,...target,type:'mouseMoved',buttons:1});
  await checkHighlight();
  const stopId=await evaluate("document.querySelector('.nearby-route').dataset.stop");
  await send('Input.dispatchMouseEvent',{...mouse,...target,type:'mouseReleased',buttons:0});
  assert.ok(await evaluate("document.getElementById('nearby-confirm').open"));
  assert.equal(await evaluate("document.querySelector('#route').value"),before.route,'release waits for confirmation');
  await evaluate("document.querySelector('#nearby-confirm [value=choose]').click()");
  for(let i=0;i<300&&!await evaluate(`!document.getElementById('route').disabled&&document.getElementById('route').value!==${JSON.stringify(before.route)}`);i++)await sleep(100);
  assert.equal(await evaluate("document.querySelector('.frontage-stop[aria-pressed=true]').dataset.boardingId"),stopId);
  const boardingView=await evaluate("document.getElementById('map').getAttribute('viewBox')");
  await clickAt(await dotPosition());
  assert.ok(await isOpen(),'location remains clickable after boarding');
  await clickAt({x:850,y:380});
  assert.equal(await isOpen(),false,'map click dismisses location choices');
  assert.equal(await evaluate("document.getElementById('map').getAttribute('viewBox')"),boardingView);
  // Madison & 12th has more than ten closer routes than Capitol Hill Station.
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await send('Emulation.setTouchEmulationEnabled',{enabled:true});
  await send('Page.reload');
  await sleep(400);
  for(let i=0;i<300&&!await evaluate("!!document.querySelector('#nearby-map')&&!!document.querySelector('.stop-marker')");i++)await sleep(100);
  await evaluate(`navigator.geolocation.getCurrentPosition=ok=>ok({coords:{latitude:47.6119,longitude:-122.3163,accuracy:15}});
    document.getElementById('nearby-map').click()`);
  await sleep(500);
  const dot=await dotPosition();
  const view=()=>evaluate("document.getElementById('map').getAttribute('viewBox')");
  const startView=await view();
  const touch=(type,point)=>send('Input.dispatchTouchEvent',{type,touchPoints:point?[point]:[]});
  for(const end of ['touchCancel','touchEnd']){
    await touch('touchStart',dot);
    await sleep(400);
    assert.ok(await evaluate("document.querySelector('#nearby-choices').hidden&&!document.querySelector('.mobile-route-picker').open"));
    const badges=await evaluate(`Object.fromEntries([...document.querySelectorAll('.nearby-route')].map(b=>{
      const r=b.getBoundingClientRect();
      return [b.textContent,{point:{x:r.x+r.width/2,y:r.y+r.height/2},...b.dataset}];
    }))`);
    assert.ok(badges['1 Line']&&badges['2 Line']&&badges['G Line']);
    assert.equal(await evaluate("document.querySelectorAll('.nearby-link-pair > .nearby-route').length"),2);
    assert.equal(badges['1 Line'].stop,badges['2 Line'].stop);
    assert.equal(badges['1 Line'].point.y,badges['2 Line'].point.y);
    assert.ok(badges['1 Line'].point.x<badges['2 Line'].point.x);
    for(const name of ['1 Line','2 Line','G Line']){
      await touch('touchMove',badges[name].point);
      await sleep(80);
      assert.equal(await evaluate("document.querySelector('.nearby-highlight')?.dataset.routeId"),badges[name].routeId,name);
    }
    assert.equal(await view(),startView,'sliding from location leaves the camera fixed');
    await touch(end);
    await sleep(120);
    assert.ok(await selectionAllowed());
    assert.equal(await evaluate("!!document.querySelector('.nearby-route,.nearby-line')"),false);
    assert.equal(await evaluate("document.querySelector('#nearby-confirm').open"),end==='touchEnd');
    if(end==='touchEnd'){
      assert.match(await evaluate("document.querySelector('#nearby-confirm').innerText"),/Take G Line.*E Madison St & 12th Ave/s);
      await evaluate("document.querySelector('#nearby-confirm [value=choose]').click()");
      for(let i=0;i<300&&!await evaluate("!document.getElementById('route').disabled&&!!document.querySelector('.frontage-stop[aria-pressed=true]')");i++)await sleep(100);
      assert.equal(await evaluate("document.querySelector('#route').value"),badges['G Line'].routeId);
      assert.equal(await evaluate("document.querySelector('.frontage-stop[aria-pressed=true]').dataset.boardingId"),badges['G Line'].stop);
    }
  }
  assert.deepEqual(exceptions,[]);
  console.log('Route selector: nearby sources, preserved route/viewport, cancellation and responsive picker layout passed');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{socket?.close();chrome.kill();});
