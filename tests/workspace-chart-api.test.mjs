import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {WebSocket} from 'ws';
const root=fileURLToPath(new URL('../',import.meta.url));
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('HTTP workspace reads, old PUTs, SSE and WebSocket updates and restart all retain versioned chart state',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'chartbridge-chart-api-'));
 const seed={id:'plan',name:'rect',lock:true,points:[{dataIndex:10,value:100},{dataIndex:20,value:90}]};
 await writeFile(join(dir,'workspace.json'),JSON.stringify({watchlist:['AAPL'],drawings:{'BTCUSDT|1d':[seed]},notes:{}}));
 const socket=createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));const url='http://127.0.0.1:'+port;
 let child,logs='';const stop=async()=>{if(child&&child.exitCode===null){const exited=new Promise(resolve=>child.once('exit',resolve));child.kill();await exited;}};
 t.after(async()=>{await stop();await rm(dir,{recursive:true,force:true});});
 async function start(){
  child=spawn(process.execPath,['server/index.mjs'],{cwd:root,env:{...process.env,TERMINAL_PORT:String(port),TERMINAL_HOST:'127.0.0.1',TERMINAL_DATA_DIR:dir},stdio:['ignore','pipe','pipe'],windowsHide:true});
  child.stdout.on('data',b=>{logs+=b;});child.stderr.on('data',b=>{logs+=b;});
  for(let i=0;i<150;i++){if(child.exitCode!==null)throw Error(logs);try{const r=await fetch(url+'/api/chart');if(r.ok)return;}catch{}await pause(50);}throw Error('Server did not start: '+logs);
 }
 const get=async path=>{const r=await fetch(url+path);assert.equal(r.status,200);return r.json();};
 const send=async(path,method,body)=>{const r=await fetch(url+path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});assert.equal(r.status,200,await r.clone().text());return r.json();};
 await start();const initial=await get('/api/chart');const eventsAbort=new AbortController();const events=await fetch(url+'/api/chart/events',{signal:eventsAbort.signal});const reader=events.body.getReader();let text='';
 const received=(async()=>{try{while(true){const {done,value}=await reader.read();if(done)return;text+=new TextDecoder().decode(value);}}catch(error){if(error.name!=='AbortError')throw error;}})();
 await t.test('remote chart roles use the host model without reading or replacing its configuration',async()=>{
   const local={baseUrl:'http://127.0.0.1:3425/v1',model:'auto/deepseek-v4.1-flash'};
   await send('/api/agent/config','PUT',local);
   assert.equal((await get('/api/agent/status')).canConfigure,true);
   const tokens=JSON.parse(await readFile(join(dir,'access.json'),'utf8'));
   for(const role of ['reader','editor']){
     const headers={Authorization:'Bearer '+tokens[role],'Content-Type':'application/json'};
     const remote=(path,method='GET',data)=>fetch(url+path,{headers,method,...(data?{body:JSON.stringify(data)}:{})});
     const status=await (await remote('/api/agent/status')).json();
     assert.equal(status.canRun,role==='editor');assert.equal(status.canConfigure,false);
     assert.equal('apiKey' in status,false);assert.equal('baseUrl' in status,false);
     assert.equal((await remote('/api/agent/config','PUT',local)).status,403);
     assert.deepEqual(await (await remote('/api/agent/studies?symbol=BTCUSDT&interval=1d')).json(),{report:null});
     assert.deepEqual(await (await remote('/api/agent/studies?symbol=BTCUSDT&interval=1d&lookback=720')).json(),{report:null,windows:[]});
     assert.equal((await remote('/api/agent/studies?symbol=BTCUSDT&interval=1d&lookback=11')).status,400);
     assert.equal((await remote('/api/agent/studies','POST',{symbol:'BTCUSDT',interval:'1d',lookback:5001})).status,role==='editor'?400:403);
     const rejected=await remote('/api/agent/studies','POST',{symbol:'BTCUSDT',interval:'unsupported',model:local.model});
     assert.equal(rejected.status,role==='editor'?400:403);
     if(role==='editor')assert.match((await rejected.json()).error,/只接收行情代码与周期/);
   }
 });
 const wsUrl=`ws://127.0.0.1:${port}/api/chart/events`;
 await assert.rejects(once(new WebSocket(wsUrl,{origin:'https://untrusted.example'}),'open'),/403/);
 await assert.rejects(once(new WebSocket(wsUrl,{headers:{Authorization:'Bearer invalid'}}),'open'),/401/);
 await assert.rejects(once(new WebSocket(`ws://127.0.0.1:${port}/api/state`),'open'),/404/);
 const updates=new WebSocket(wsUrl);
 async function nextChart(ws) {
   const [message]=await once(ws,'message',{signal:AbortSignal.timeout(5000)});
   const [type,json]=message.toString().split('\n');
   assert.equal(type,'chart');
   return JSON.parse(json);
 }
 assert.deepEqual(await nextChart(updates),initial);
 const pushed=nextChart(updates);
 const updated={...seed,lock:false,points:[{dataIndex:10,value:120},{dataIndex:20,value:110}]};
 const committed=await send('/api/chart/operations','POST',{baseRevision:initial.revision,batchId:'api-review',actor:{id:'review',name:'Review'},operations:[{type:'upsert_drawing',key:'BTCUSDT|1d',drawing:updated}]});
 for(let i=0;i<80&&!text.includes('"batchId":"api-review"');i++)await pause(10);
 assert.ok(text.includes('"batchId":"api-review"'),'real SSE publishes the saved batch');
 assert.deepEqual(await pushed,committed);
 updates.close();
 await send('/api/state','PUT',{watchlist:['AAPL','MSFT'],drawings:{'BTCUSDT|1d':[seed]},notes:{}});
 assert.deepEqual((await get('/api/state')).drawings['BTCUSDT|1d'],[updated]);assert.equal((await get('/api/chart')).revision,committed.revision);
 assert.deepEqual((await get('/api/state')).watchlist,['AAPL','MSFT']);
 eventsAbort.abort();await received;await stop();await start();
 const reconnected=new WebSocket(wsUrl);
 assert.equal((await nextChart(reconnected)).revision,committed.revision);
 reconnected.close();
 assert.deepEqual((await get('/api/chart')).state.drawings['BTCUSDT|1d'],[updated]);assert.deepEqual((await get('/api/state')).drawings['BTCUSDT|1d'],[updated]);
 await t.test('TradingView import persists isolated lists and drawings across reimport and restart',async()=>{
   const file={name:'TV-list.txt',text:'###现货,NASDAQ:AAPL,###合约,BINANCE:BTCUSDT.P'};
   const layout={name:'Saved layout',id:'source-layout',charts:[
     {id:'pane-one',symbol:'NASDAQ:AAPL',interval:'60',chartType:1,drawings:[
       {id:'trend',name:'trend_line',points:[{time:1788825600,price:230},{time:1788912000,price:240}],properties:{linecolor:'#ff0000'},locked:true},
       {id:'unknown',name:'unsupported_tool',points:[{time:1788825600,price:220}]}
     ]},
     {id:'pane-two',symbol:'NASDAQ:AAPL',interval:'60',chartType:3,drawings:[
       {id:'trend',name:'horizontal_line',points:[{time:1788825600,price:232}]}
     ]}
   ]};
   const request={files:[file,{name:'layout.json',text:JSON.stringify(layout)}]};
   const imported=await send('/api/tv-local/import','POST',request);
   assert.deepEqual(imported.imported,{lists:1,charts:2,drawings:2});
   assert.deepEqual(imported.skippedDrawings,[{type:'unsupported_tool',count:1}]);
   assert.deepEqual(imported.library.lists[0].sections,[{name:'现货',symbols:['TV:NASDAQ:AAPL']},{name:'合约',symbols:['TV:BINANCE:BTCUSDT.P']}]);
   const [first,second]=imported.library.charts;
   assert.notDeepEqual(first.drawingIds,second.drawingIds);
   assert.deepEqual([first.interval,first.chartType,second.chartType],['1h','candle_solid','area']);
   assert.deepEqual((await get('/api/state')).watchlist,['AAPL','MSFT']);
   assert.deepEqual((await get('/api/chart')).state.drawings['BTCUSDT|1d'],[updated]);
   const current=await get('/api/chart');
   const trend=current.state.drawings['TV:NASDAQ:AAPL|1h'].find(drawing=>drawing.id===first.drawingIds[0]);
   assert.deepEqual(trend.points,[{timestamp:1788825600000,value:230},{timestamp:1788912000000,value:240}]);
   assert.equal(trend.styles.line.color,'#ff0000');
   assert.equal(trend.lock,true);
   const edited={...trend,lock:false};
   await send('/api/chart/operations','POST',{baseRevision:current.revision,batchId:'edit-tv-drawing',operations:[{type:'upsert_drawing',key:'TV:NASDAQ:AAPL|1h',drawing:edited}]});
   const again=await send('/api/tv-local/import','POST',request);
   assert.equal(again.imported.drawings,0);
   assert.deepEqual(again.library,imported.library);
   await send('/api/state','PUT',{watchlist:['AAPL','MSFT']});
   await stop();await start();
   assert.deepEqual(await get('/api/tv-local/library'),imported.library);
   assert.deepEqual((await get('/api/chart')).state.drawings['TV:NASDAQ:AAPL|1h'].find(drawing=>drawing.id===trend.id),edited);
 });
});
