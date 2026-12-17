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
  await send('Emulation.setDeviceMetricsOverride', {width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false});
  await send('Page.navigate', {url: (process.env.APP_URL || 'http://127.0.0.1:8000') + '/?offline=1&showAllRouteStops=1'});
  let ready = false;
  for (let i = 0; i < 150; i++) {
    ready = await evaluate(`!!document.querySelector('#dashboard:not([hidden]) .stop-marker')`);
    if (ready) break;
    await sleep(100);
  }
  assert.ok(ready, 'dashboard must load: '+await evaluate(`document.getElementById('status').textContent`));
  assert.equal(await evaluate(`document.querySelector('.map-panel #route-summary')!==null`),true);
  await evaluate(`document.querySelector('.mobile-route-picker summary').click()`);
  assert.equal(await evaluate(`document.querySelector('.mobile-route-picker').open`),true);
  await evaluate(`document.querySelector('.route-sources button:nth-child(2)').click()`);
  assert.equal(await evaluate(`document.getElementById('origin-dialog').open`),true);
  await evaluate(`document.getElementById('close-origin').click()`);
  assert.equal(await evaluate(`document.getElementById('origin-dialog').open`),false);
  const firstStop=await evaluate(`document.getElementById('stop').value`);
  assert.ok(firstStop);
  assert.equal(await evaluate(`document.getElementById('previous-stop').disabled`),true);
  await evaluate(`document.getElementById('next-stop').click();document.getElementById('previous-stop').click()`);
  assert.equal(await evaluate(`document.getElementById('stop').value`),firstStop);
  await evaluate(`document.getElementById('summary-stop').dispatchEvent(new PointerEvent('pointerdown',{pointerType:'touch',clientX:200,clientY:100}));document.getElementById('summary-stop').dispatchEvent(new PointerEvent('pointerup',{pointerType:'touch',clientX:100,clientY:100}))`);
  assert.notEqual(await evaluate(`document.getElementById('stop').value`),firstStop);
  await evaluate(`document.getElementById('summary-route').click()`);
  assert.equal(await evaluate(`new Set(Array.from(document.querySelectorAll('.stop-marker'),node=>node.dataset.stopId)).size`), 10);
  assert.ok(await evaluate(`document.querySelectorAll('#frontage-path option').length>=2`));
  assert.ok(await evaluate(`document.querySelectorAll('#frontage-left span').length>0`));
  await evaluate(`document.getElementById('frontage-lens').scrollIntoView({block:'center'})`);
  const frontageShot=await send('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync('/tmp/route-explorer-frontage.png',Buffer.from(frontageShot.data,'base64'));
  await evaluate(`document.querySelectorAll('.frontage-stop')[3].click()`);
  assert.ok(await evaluate(`document.getElementById('stop').value.length>0`));
  assert.equal(await evaluate(`document.querySelectorAll('.stop-marker[aria-pressed="true"]').length`),1);
  assert.ok(await evaluate(`document.querySelectorAll('.frontage-stop[aria-pressed="true"]').length>0`));
  await evaluate(`document.getElementById('clear').click()`);
  const selectionBeforeProfile=await evaluate(`document.getElementById('stop').value`);
  assert.equal(await evaluate(`document.querySelector('.profile-pin')`),null,'pin appears only while scrubbing');
  await evaluate(`document.getElementById('frontage-position').value=600;document.getElementById('frontage-position').dispatchEvent(new Event('input'))`);
  assert.ok(await evaluate(`!!document.querySelector('.profile-pin')`));
  assert.ok(await evaluate(`document.getElementById('stop').value.length>0`),'scrubbing selects its nearest route stop');
  assert.match(await evaluate(`document.getElementById('frontage-readout').textContent`),/Upper zoning:.*Lower zoning:/);
  assert.equal(await evaluate(`document.getElementById('frontage-distance').hidden`),false);
  assert.match(await evaluate(`document.getElementById('frontage-distance').textContent`),/mi$/);
  await evaluate(`document.getElementById('frontage-position').dispatchEvent(new Event('change'))`);
  assert.equal(await evaluate(`document.getElementById('frontage-distance').hidden`),true);
  await evaluate(`document.getElementById('frontage-path').selectedIndex=1;document.getElementById('frontage-path').dispatchEvent(new Event('change'));document.getElementById('fit').click()`);

  // One-time origins: manual fallback, success, denial and stale callbacks.
  await evaluate(`document.getElementById('use-map-center').click()`);
  for(let i=0;i<50;i++){
    if(await evaluate(`!document.getElementById('origin-status').textContent.includes('Finding cached')`))break;
    await sleep(100);
  }
  assert.match(await evaluate(`document.getElementById('origin-status').textContent`),/Map-center origin/);
  await evaluate(`navigator.geolocation.getCurrentPosition=success=>success({coords:{latitude:47.60,longitude:-122.32,accuracy:35}});document.getElementById('use-location').click()`);
  assert.match(await evaluate(`document.getElementById('origin-status').textContent`),/accuracy ±115 ft/);
  assert.ok(await evaluate(`document.querySelectorAll('#map circle[fill="#167bd5"]').length>0`));
  await evaluate(`navigator.geolocation.getCurrentPosition=(success,fail)=>fail({code:1});document.getElementById('use-location').click()`);
  assert.match(await evaluate(`document.getElementById('origin-status').textContent`),/permission was denied/);
  await evaluate(`navigator.geolocation.getCurrentPosition=success=>window.pendingLocation=success;document.getElementById('use-location').click();document.getElementById('clear-origin').click();window.pendingLocation({coords:{latitude:47.60,longitude:-122.32,accuracy:10}});document.getElementById('fit').click()`);
  assert.match(await evaluate(`document.getElementById('origin-status').textContent`),/Origin cleared/);
  assert.equal(await evaluate(`document.querySelectorAll('.origin-results-row').length`),0);

  async function assertTransitDetails(){
    const state=await evaluate(`(()=>{
      const visible=id=>!!document.getElementById(id).getClientRects().length;
      return {
        transit:['summary-stop','load-departures'].every(visible),
        development:['stop-summary','comparison-title','annual-chart','ranking','project-rows','map-all-stops','show-projects'].filter(visible),
        markers:document.querySelectorAll('.project-marker,.top-stop').length,
        charts:document.querySelectorAll('#ranking .chart-row,#project-rows tr,#zoning-pie .comparison-inner').length
      };
    })()`);
    assert.deepEqual(state,{transit:true,development:[],markers:0,charts:0});
  }
  await evaluate(`document.getElementById('desktop-details-toggle').click()`);
  await assertTransitDetails();
  await evaluate(`document.getElementById('desktop-details-toggle').click()`);
  assert.equal(await evaluate(`document.querySelectorAll('.ownership-areas path,.stop-marker text,.stop-summary-marker').length`),0);
  await evaluate(`document.getElementById('direction').selectedIndex=1; document.getElementById('direction').dispatchEvent(new Event('change'))`);
  assert.ok(await evaluate(`document.getElementById('direction').value.length>0`));
  await evaluate(`document.getElementById('reset').click()`);
  // Direction filtering stays available without development controls.
  await evaluate(`document.getElementById('open-filters').click()`);
  assert.equal(await evaluate(`document.getElementById('filter-dialog').open`), true);
  assert.doesNotMatch(await evaluate(`document.getElementById('filter-dialog').innerText`),/permit|issued from|work type|compare stops|date range/i);
  await evaluate(`document.getElementById('close-filters').click()`);
  assert.equal(await evaluate(`document.getElementById('filter-dialog').open`), false);
  await evaluate(`document.getElementById('direction').selectedIndex=2;document.getElementById('direction').dispatchEvent(new Event('change'))`);
  assert.match(await evaluate(`document.getElementById('map-direction').textContent`), /Pioneer Square/);
  assert.match(await evaluate(`document.querySelectorAll('#stop option')[1].textContent`), /Denny/);
  await evaluate(`document.getElementById('reset').click()`);
  const initialSummary = await evaluate(`document.getElementById('summary-title').textContent`);
  await evaluate(`document.querySelector('.stop-marker[data-stop-id='+CSS.escape(document.getElementById('stop').options[4].value)+']').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
  assert.match(await evaluate(`document.getElementById('stop-full-name').textContent`), /12th & Jackson/);
  assert.notEqual(await evaluate(`document.getElementById('summary-title').textContent`), initialSummary);
  assert.equal(await evaluate(`document.querySelectorAll('.stop-marker[aria-pressed="true"]').length`), 1);
  assert.equal(await evaluate(`document.querySelectorAll('.stop-marker text').length`),0);
  assert.ok(await evaluate(`document.querySelectorAll('#transfers .connection-route').length>0`));
  const selectedSummary=await evaluate(`document.getElementById('summary-title').textContent`);
  await evaluate(`document.getElementById('summary-route').click()`);
  assert.equal(await evaluate(`document.getElementById('summary-title').textContent`),initialSummary);
  assert.equal(await evaluate(`document.getElementById('summary-route').getAttribute('aria-pressed')`),'true');
  await evaluate(`document.getElementById('summary-stop').click()`);
  assert.equal(await evaluate(`document.getElementById('summary-title').textContent`),selectedSummary);
  await evaluate(`document.getElementById('focus-stop').click()`);

  // Sparse selected-route schedules stay visible ahead of other frequent routes.
  await evaluate(`window.departureFetch=window.fetch;window.fetch=async(url,options)=>String(url).startsWith('/api/departures')?new Response(JSON.stringify({selectedDepartures:[{route:'43',destination:'UW',departureTime:Date.now()+86400000,predicted:false,linkedTrips:[{relation:'next',route:'44',routeId:'1_100224',destination:'Ballard'}]}],otherDepartures:[{route:'10',destination:'Downtown',departureTime:Date.now()+300000,predicted:true}],scheduleSearched:true,notes:[]})):window.departureFetch(url,options);document.getElementById('load-departures').click()`);
  for(let i=0;i<50;i++){if(await evaluate(`!document.getElementById('load-departures').disabled`))break;await sleep(100);}
  assert.match(await evaluate(`document.getElementById('departures').textContent`),/Selected route/);
  assert.match(await evaluate(`document.getElementById('departures').textContent`),/Other routes at this stop/);
  assert.match(await evaluate(`document.getElementById('departures').textContent`),/44 toward Ballard/);
  assert.match(await evaluate(`document.getElementById('departures').textContent`),/Scheduled/);
  await evaluate(`window.fetch=window.departureFetch`);

  // Transfer to a cached line, arrive at its closest stop, then restore the old view.
  const beforeTransfer = await evaluate(`({stop:document.getElementById('stop').value, view:document.getElementById('map').getAttribute('viewBox'), start:document.getElementById('start').value, fraction:document.getElementById('frontage-position').value})`);
  const expectedTransferStop = await evaluate(`(async()=>{
    const source=await (await fetch('/api/data?route=23_102638')).json();
    const target=await (await fetch('/api/data?route=1_100039')).json();
    const origin=source.stops.find(s=>s.id===document.getElementById('stop').value);
    return target.stops.sort((a,b)=>Math.hypot(a.x-origin.x,a.y-origin.y)-Math.hypot(b.x-origin.x,b.y-origin.y))[0].id;
  })()`);
  await evaluate(`document.querySelector('#transfers [data-route-id="1_100039"]').click()`);
  for(let i=0;i<200;i++){if(await evaluate(`!document.getElementById('route').disabled`))break;await sleep(100);}
  assert.equal(await evaluate(`document.getElementById('route').value`),'1_100039');
  assert.equal(await evaluate(`document.getElementById('stop').value`),expectedTransferStop);
  assert.ok(await evaluate(`(()=>{
    const marker=document.querySelector('.stop-marker[aria-pressed=true]');
    const cue=document.querySelector('.route-start');
    const slider=document.getElementById('frontage-position');
    const track=slider.parentElement;
    const pulseX=parseFloat(getComputedStyle(track,'::after').left);
    const thumbX=8+(track.clientWidth-16)*Number(slider.value)/1000;
    return cue?.getAttribute('transform')===marker.getAttribute('transform')&&
      cue.querySelector('text').textContent===document.getElementById('frontage-nearest').textContent&&
      (matchMedia('(prefers-reduced-motion: reduce)').matches||Math.abs(pulseX-thumbX)<1);
  })()`),'arrival cue matches the receiving stop and slider thumb');
  assert.ok(await evaluate(`Number(document.getElementById('frontage-position').value)>0`),'transfer initializes scrubber at geographic handoff');
  assert.ok(await evaluate(`document.querySelector('.route-progress').getAttribute('d').includes('L')`),'route filled up to handoff');
  assert.match(await evaluate(`document.getElementById('map-route-title').textContent`),/14/);
  assert.equal(await evaluate(`document.getElementById('back-route').hidden`),false);
  await evaluate(`document.getElementById('back-route').click()`);
  for(let i=0;i<200;i++){if(await evaluate(`!document.getElementById('route').disabled`))break;await sleep(100);}
  assert.equal(await evaluate(`document.getElementById('route').value`),'23_102638');
  assert.deepEqual(await evaluate(`({stop:document.getElementById('stop').value, view:document.getElementById('map').getAttribute('viewBox'), start:document.getElementById('start').value, fraction:document.getElementById('frontage-position').value})`),beforeTransfer);
  assert.equal(await evaluate(`document.getElementById('back-route').hidden`),true);
  assert.ok(await evaluate(`(()=>{const svg=document.getElementById('map'), r=svg.getBoundingClientRect(), inv=svg.getScreenCTM().inverse(), p=new DOMPoint(r.left,r.top).matrixTransform(inv);const nums=document.querySelector('.catchment-spotlight').getAttribute('d').match(/-?[0-9]+(?:[.][0-9]+)?(?:e[+-]?[0-9]+)?/gi).map(Number);return Math.abs(nums[0]-p.x)<.01 && Math.abs(nums[1]-p.y)<.01})()`),'spotlight covers actual SVG viewport including letterboxing');

  await evaluate(`document.getElementById('fit').click()`);

  const view = await evaluate(`document.getElementById('map').getAttribute('viewBox')`);
  await evaluate(`document.getElementById('zoom-in').click()`);
  assert.notEqual(await evaluate(`document.getElementById('map').getAttribute('viewBox')`), view);
  await evaluate(`document.getElementById('fit').click()`);
  assert.equal(await evaluate(`document.getElementById('map').getAttribute('viewBox')`), view);
  await evaluate(`document.getElementById('reset').click()`);
  assert.equal(await evaluate(`document.getElementById('dashboard').hidden`), false);
  assert.equal(await evaluate(`document.getElementById('summary-title').textContent`), initialSummary);
  // Real cached routes that previously failed the equal-direction restriction.
  for (const [routeId, minimumStops] of [['1_102745', 15], ['1_100089', 54], ['1_100275', 41], ['1_100230', 20], ['40_100479', 20], ['40_2LINE', 10], ['23_102638', 10]]) {
    await evaluate(`document.getElementById('route').value='${routeId}'; document.getElementById('route').dispatchEvent(new Event('change'))`);
    let loaded = false;
    for (let attempt = 0; attempt < 200; attempt++) {
      loaded = await evaluate(`!document.getElementById('route').disabled`);
      if (loaded) break;
      await sleep(100);
    }
    assert.ok(loaded, `route ${routeId} should load`);
    assert.ok(await evaluate(`(()=>{
      const first=document.querySelector('.frontage-stop');
      return first?.getAttribute('aria-pressed')==='true'&&
        document.querySelector('.stop-marker[aria-pressed=true]')?.dataset.boardingId===first.dataset.boardingId&&
        Math.round(parseFloat(first.style.left)*10)===Number(document.getElementById('frontage-position').value);
    })()`),'ordinary choice starts at the first boarding stop of '+routeId);
    assert.equal(await evaluate(`document.getElementById('route').value`), routeId);
    assert.ok(await evaluate(`new Set(Array.from(document.querySelectorAll('.stop-marker'),node=>node.dataset.stopId)).size >= ${minimumStops}`));
    assert.equal(await evaluate(`document.getElementById('status').classList.contains('error')`), false);
    if(routeId==='40_2LINE' && await evaluate(`document.getElementById('zoning-coverage').textContent.includes('Bellevue') && document.getElementById('zoning-coverage').textContent.includes('Redmond')`)){
      assert.match(await evaluate(`document.getElementById('frontage-mix').textContent`),/Bellevue/);
      assert.match(await evaluate(`document.getElementById('frontage-mix').textContent`),/Redmond/);
      await evaluate(`document.getElementById('frontage-lens').scrollIntoView({block:'center'})`);
      const municipalShot=await send('Page.captureScreenshot',{format:'png'});
      fs.writeFileSync('/tmp/route-explorer-municipal.png',Buffer.from(municipalShot.data,'base64'));
    }
    if (routeId === '40_100479' || routeId === '40_2LINE') {
      assert.equal(await evaluate(`document.getElementById('start').value`), routeId === '40_100479' ? '2009-07-18' : '2024-04-27');
      assert.equal(await evaluate(`document.querySelectorAll('.project-cluster,.stop-summary-marker,.stop-marker text').length`), 0);
      await evaluate(`document.querySelector('.stop-marker').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
      await evaluate(`document.getElementById('focus-stop').click()`);
      assert.ok(await evaluate(`document.querySelectorAll('.stop-marker circle').length > 0`));
      assert.ok(await evaluate(`document.querySelector('.stop-marker').getAttribute('transform').includes('scale(')`));
    }
    if (routeId === '1_102745') {
      assert.equal(await evaluate(`document.getElementById('start').value`), '2024-09-14');
      assert.equal(await evaluate(`new Set(Array.from(document.querySelectorAll('.stop-marker'),node=>node.dataset.stopId)).size`), 15);
      assert.equal(await evaluate(`document.querySelectorAll('#stop option').length`), 16);
      await evaluate(`document.querySelector('[data-preset="ytd"]').click()`);
      assert.ok(await evaluate(`document.getElementById('start').value.endsWith('-01-01')`));
      await evaluate(`document.querySelector('[data-preset="1y"]').click()`);
      assert.equal(await evaluate(`document.querySelector('[data-preset="1y"]').getAttribute('aria-pressed')`), 'true');
      await evaluate(`document.querySelector('[data-preset="5y"]').click()`);
      assert.equal(await evaluate(`document.querySelector('[data-preset="5y"]').getAttribute('aria-pressed')`), 'true');
      await evaluate(`document.getElementById('life-preset').click()`);
      assert.equal(await evaluate(`document.getElementById('start').value`), '2024-09-14');
    }
    if (routeId === '1_100275') {
      const names = await evaluate(`Array.from(document.querySelectorAll('#stop option'), o=>o.textContent)`);
      assert.ok(names.some(name=>name.includes('27th')));
      assert.ok(names.some(name=>name.includes('S Hill St / S Walker St')));
      await evaluate(`const target=Array.from(document.querySelectorAll('#stop option')).find(o=>o.textContent.includes('S Hill St / S Walker St')); document.getElementById('stop').value=target.value; document.getElementById('stop').dispatchEvent(new Event('change'))`);
      assert.match(await evaluate(`document.getElementById('selection-title').textContent`), /S Hill St \/ S Walker St/);
    }
    if (routeId === '1_100230') {
      const labels=await evaluate(`Array.from(document.querySelectorAll('#stop option'),n=>n.textContent)`);
      assert.ok(labels.includes('SW Hanford St'),'Route 50 omits California for its unique Hanford stop');
      assert.ok(labels.includes('California / Admiral'),'reversed Admiral intersection names collapse');
    }
    if (routeId === '1_100089') {
      assert.equal(await evaluate("document.getElementById('life-preset').disabled"),true);
      const endpoints=()=>evaluate(`(()=>{
        const ticks=document.querySelectorAll('.frontage-stop');
        return [ticks[0].dataset.boardingId,ticks[ticks.length-1].dataset.boardingId];
      })()`);
      const reverse=()=>evaluate("document.getElementById('frontage-reverse').click()");
      assert.deepEqual(await endpoints(),['1_2550','1_2850']);
      await reverse();
      assert.deepEqual(await endpoints(),['1_2850','1_2550']);
      await evaluate(`document.querySelector('.stop-marker[data-boarding-id="1_1471"]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
      assert.deepEqual(await endpoints(),['1_2550','1_1471']);
      assert.equal(await evaluate("document.getElementById('frontage-position').value"),'1000');
      await reverse();
      assert.deepEqual(await endpoints(),['1_1530','1_2550']);
      await evaluate(`document.querySelector('.stop-marker[data-boarding-id="1_2850"]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
      assert.deepEqual(await endpoints(),['1_2850','1_2550']);
    }


    await evaluate(`document.querySelector('.stop-marker').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    assert.equal(await evaluate(`document.querySelectorAll('.stop-marker[aria-pressed="true"]').length`), 1);
  }
  await evaluate(`document.getElementById('reset').click()`);
  const unauthorized = await evaluate(`fetch('/api/refresh?source=transit',{method:'POST'}).then(r=>r.status)`);
  assert.equal(unauthorized, 403);
  assert.equal(await evaluate(`fetch('/api/data?route=unknown').then(r=>r.status)`), 400);
  // Verify the refresh UI calls the intended endpoint without downloading live datasets.
  await evaluate(`window.originalFetch=window.fetch; window.fetch=async (url,options)=>{window.lastRequest={url,options}; return new Response(JSON.stringify({error:'Simulated download failure'}),{status:503,headers:{'Content-Type':'application/json'}})}; document.getElementById('refresh').click()`);
  await sleep(100);
  assert.match(await evaluate(`window.lastRequest.url`), /api\/refresh.*source=transit/);
  assert.match(await evaluate(`document.getElementById('status').textContent`), /previous route remains/);
  assert.equal(await evaluate(`new Set(Array.from(document.querySelectorAll('.stop-marker'),node=>node.dataset.stopId)).size`), 10);
  await evaluate(`window.fetch=window.originalFetch; document.getElementById('status').textContent='Browser interaction checks passed';`);
  await evaluate(`document.getElementById('show-zoning').click()`);
  assert.equal(await evaluate(`document.querySelector('.zoning-layer').style.display`), '');
  await evaluate(`document.getElementById('status').className='';document.getElementById('map').scrollIntoView({block:'start'});document.querySelector('.stop-marker[data-stop-id='+CSS.escape(document.getElementById('stop').options[4].value)+']').dispatchEvent(new MouseEvent('click',{bubbles:true}));document.getElementById('focus-stop').click()`);
  // Real pointer movement: consecutive drags should produce equal map translations.
  const dragOrigin=await evaluate(`(()=>{const r=document.getElementById('map').getBoundingClientRect();return {x:r.right-100,y:r.top+150}})()`);
  const dragView=await evaluate(`document.getElementById('map').getAttribute('viewBox').split(' ').map(Number)`);
  await send('Input.dispatchMouseEvent',{type:'mousePressed',x:dragOrigin.x,y:dragOrigin.y,button:'left',clickCount:1});
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:dragOrigin.x+20,y:dragOrigin.y,button:'left',buttons:1});
  const dragOne=await evaluate(`document.getElementById('map').getAttribute('viewBox').split(' ').map(Number)`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:dragOrigin.x+40,y:dragOrigin.y,button:'left',buttons:1});
  const dragTwo=await evaluate(`document.getElementById('map').getAttribute('viewBox').split(' ').map(Number)`);
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:dragOrigin.x+40,y:dragOrigin.y,button:'left',clickCount:1});
  assert.ok(Math.abs(dragOne[0]-dragView[0])>1,'drag moves map');
  assert.ok(Math.abs((dragTwo[0]-dragOne[0])-(dragOne[0]-dragView[0]))<.1,'drag remains anchored');
  assert.ok(await evaluate(`document.getElementById('map-route-title').getBoundingClientRect().top>=0`),'route identity stays visible');
  const shot = await send('Page.captureScreenshot', {format: 'png'});
  fs.writeFileSync('/tmp/route-explorer-desktop.png', Buffer.from(shot.data, 'base64'));
  await send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 1, mobile: true});
  await sleep(100);
  await evaluate(`document.getElementById('map').scrollIntoView({block:'start'})`);
  assert.ok(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth`), 'mobile page should not overflow horizontally');
  assert.equal(await evaluate(`document.body.classList.contains('mobile-map-app')`),true);
  await evaluate(`document.querySelector('.mobile-route-picker summary').click()`);
  assert.equal(await evaluate(`document.querySelector('.mobile-route-picker').open`),true);
  await evaluate(`document.querySelector('.mobile-route-picker').open=false;document.getElementById('mobile-details').click()`);
  assert.equal(await evaluate(`document.getElementById('mobile-detail-panel').hidden`),false);
  await assertTransitDetails();
  await evaluate(`document.getElementById('mobile-close-details').click()`);
  assert.equal(await evaluate(`document.getElementById('mobile-detail-panel').hidden`),true);
  assert.ok(await evaluate(`document.documentElement.scrollWidth<=window.innerWidth`));
  const mobile = await send('Page.captureScreenshot', {format: 'png'});
  fs.writeFileSync('/tmp/route-explorer-mobile.png', Buffer.from(mobile.data, 'base64'));
  assert.deepEqual(exceptions, []);
  console.log('Browser passed route exploration, hidden development UI, departures, transfers, map controls and mobile layout.');
  console.log('Screenshots: /tmp/route-explorer-desktop.png and /tmp/route-explorer-mobile.png');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { socket?.close(); chrome.kill(); });
