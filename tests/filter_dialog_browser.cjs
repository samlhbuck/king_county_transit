// Test the actual Filters & Dates markup and app handlers without transit data.
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {spawn}=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'route-lens-filter-test-'));
const types={'.js':'text/javascript','.css':'text/css','.html':'text/html'};
const server=createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost');
  const filename=url.pathname==='/'?'index.html':url.pathname.slice(1);
  if(!/^[\w.-]+$/.test(filename)||!types[path.extname(filename)]){
    res.writeHead(404);return res.end();
  }
  res.setHeader('Content-Type',types[path.extname(filename)]+';charset=utf-8');
  let body=fs.readFileSync(path.join(__dirname,'..','web',filename),'utf8');
  if(filename==='index.html'&&url.searchParams.has('fallback'))body=body.replace(' closedby="any"','');
  res.end(body);
});
let chrome,socket;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  chrome=spawn(process.env.CHROME_BIN||'chromium',['--no-sandbox','--headless','--disable-gpu',
    '--remote-debugging-port=0','--user-data-dir='+dir,'about:blank'],{stdio:'ignore'});
  const portFile=path.join(dir,'DevToolsActivePort');
  for(let i=0;i<100&&!fs.existsSync(portFile);i++)await wait(50);
  const port=fs.readFileSync(portFile,'utf8').split('\n')[0];
  const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  socket=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
  let seq=0;const pending=new Map();
  socket.onmessage=({data})=>{
    const {id,result,error}=JSON.parse(data),task=pending.get(id);
    if(task){pending.delete(id);error?task.reject(error):task.resolve(result);}
  };
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++seq;pending.set(id,{resolve,reject});socket.send(JSON.stringify({id,method,params}));
  });
  const evalPage=async expression=>{
    const r=await send('Runtime.evaluate',{expression,returnByValue:true});
    assert.ok(!r.exceptionDetails,JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  const mouse=(type,x,y)=>send('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});
  const click=async(x,y)=>{await mouse('mousePressed',x,y);await mouse('mouseReleased',x,y);};
  await send('Page.enable');
  const open=()=>evalPage('document.getElementById("filter-dialog")?.open');
  const openDialog=()=>evalPage(`(()=>{const b=document.getElementById('open-filters');b.focus();b.click();})()`);
  for(const [width,fallback] of [[1280,false],[390,false],[1280,true],[390,true]]){
    await send('Emulation.setDeviceMetricsOverride',{width,height:744,deviceScaleFactor:1,mobile:false});
    const injection=fallback?await send('Page.addScriptToEvaluateOnNewDocument',{source:'delete HTMLDialogElement.prototype.closedBy;'}):null;
    const query='?offline=1&width='+width+(fallback?'&fallback=1':'');
    await send('Page.navigate',{url:'http://127.0.0.1:'+server.address().port+'/'+query});
    for(let i=0;i<60;i++){
      if(await evalPage(`location.search===${JSON.stringify(query)}&&document.readyState==="complete"&&!!document.querySelector("#open-filters")`))break;
      await wait(50);
    }
    assert.equal(await evalPage('"closedBy" in document.querySelector("#filter-dialog")'),!fallback);
    if(width===390)await evalPage('document.querySelector("#mobile-details").click()');
    await openDialog();
    assert.equal(await open(),true);
    const point=await evalPage(`(()=>{const d=document.querySelector('#filter-dialog'),r=d.getBoundingClientRect();
      d.style.maxHeight='200px';const q=d.getBoundingClientRect();d.scrollTop=d.scrollHeight;
      return {inX:Math.round(q.left+3),inY:Math.round(q.top+12),outX:Math.max(1,Math.floor(r.left/2)),
        scrolled:d.scrollTop};})()`);
    assert.ok(point.scrolled>0,'dialog is scrolled away from Done');
    await click(point.inX,point.inY);
    assert.equal(await open(),true,'inside click keeps dialog open');
    await mouse('mousePressed',point.inX,point.inY);
    await mouse('mouseReleased',point.outX,2);
    assert.equal(await open(),true,'dragging out does not dismiss');
    await click(point.outX,2);
    assert.equal(await open(),false,'backdrop dismisses while scrolled');
    assert.equal(await evalPage('document.activeElement.id'),'open-filters','focus returns to opener');
    await openDialog();
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    assert.equal(await open(),false,'Escape still dismisses');
    await openDialog();
    await evalPage('document.querySelector("#close-filters").click()');
    assert.equal(await open(),false,'Done still dismisses');
    if(injection)await send('Page.removeScriptToEvaluateOnNewDocument',{identifier:injection.identifier});
    console.log(`Filters: backdrop, focus, inside click, drag, Escape and Done passed at ${width}px (${fallback?'fallback':'native'}).`);
  }
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
  socket?.close();server.close();
  if(chrome&&chrome.exitCode===null){
    chrome.kill();await new Promise(r=>chrome.once('close',r));
  }
  fs.rmSync(dir,{recursive:true,force:true});
});
