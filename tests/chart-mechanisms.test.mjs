import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,basename} from 'node:path';
import {aggregateCandles} from '../server/aggregate-bars.mjs';
import {createHistoryStore} from '../server/history-store.mjs';
import {drawingTimeAxis,DrawingProjection} from '../src/drawing-state.js';
import {usRegularSession} from '../src/market-session.js';
import {candleChange} from '../src/candle-change.js';
import {LiveFeed} from '../src/live-feed.js';
import {sendFeishuText} from '../server/feishu.mjs';
import {WorkspaceStore} from '../server/workspace-store.mjs';
import {createPriceAlerts,mergeFiredAlerts} from '../server/price-alerts.mjs';
import {restartPriceAlert} from '../server/alert-lifecycle.mjs';
const feed={provider:'yahoo',timezone:'America/New_York',exchange:'NasdaqGS',instrumentType:'EQUITY'};
const hour=3600000,bar=timestamp=>({timestamp,open:10,high:12,low:9,close:11,volume:1});
test('cash 4h bars align to the session across DST and ignore off-grid quote snapshots',()=>{
  for(const day of ['2026-10-30','2026-11-02']){
    const session=usRegularSession(Date.parse(day+'T18:00Z'));
    const source=Array.from({length:7},(_,i)=>bar(session.start+i*hour));
    source.push({...bar(session.end),high:999,close:999});
    const bars=aggregateCandles(source,4*hour,feed);
    assert.equal(bars.length,2);assert.equal(bars[0].timestamp,Date.parse(day+(day.endsWith('30')?'T13:30Z':'T14:30Z')));
    assert.deepEqual(bars.map(b=>b.volume),[4,3]);assert.equal(bars[1].closeTime,session.end-1);assert.equal(bars[1].high,12);
  }
  const start=Date.parse('2026-11-27T14:30Z'),end=start+3.5*hour;
  const early=aggregateCandles(Array.from({length:4},(_,i)=>({...bar(start+i*hour),sessionEnd:end})),4*hour,feed);
  assert.equal(early.length,1);assert.equal(early[0].closeTime,end-1);
  const fx=aggregateCandles([bar(Date.parse('2026-11-02T14:30Z'))],4*hour,{...feed,instrumentType:'CURRENCY'});
  assert.equal(fx[0].timestamp,Date.parse('2026-11-02T12:00Z'));
});
test('trend view snapping preserves canonical intraday anchors through style edits, reload and DST futures',()=>{
  const days=['2026-10-28','2026-10-29','2026-10-30','2026-11-02'];
  const daily=days.map(d=>bar(usRegularSession(Date.parse(d+'T18:00Z')).start));
  const four=daily.flatMap(b=>[b,bar(b.timestamp+4*hour)]);
  const source={id:'line',name:'segment',points:[{timestamp:four[1].timestamp,value:410},{timestamp:Date.parse('2026-11-09T18:30Z'),value:400}]};
  const p=new DrawingProjection(),dailyAxis=drawingTimeAxis(daily,'1d',feed),fourAxis=drawingTimeAxis(four,'4h',feed);
  const view=p.project(source,dailyAxis);
  assert.equal(view.points[0].timestamp,daily[0].timestamp);assert.equal(view.points[1].timestamp,Date.parse('2026-11-09T14:30Z'));
  const saved=p.capture({...view,styles:{line:{color:'#fff'}}},dailyAxis);
  assert.deepEqual(saved.points,source.points);assert.deepEqual(p.project(saved,fourAxis).points,source.points);
  const edited=p.project(saved,dailyAxis);edited.points[0].value=412;
  assert.equal(p.capture(edited,dailyAxis).points[0].timestamp,source.points[0].timestamp);
  edited.points[0].timestamp=daily[1].timestamp;
  assert.equal(p.capture(edited,dailyAxis).points[0].timestamp,daily[1].timestamp);
  const afterFriday=drawingTimeAxis(four.slice(0,6),'4h',feed);
  assert.equal(afterFriday.timeAt(6),Date.parse('2026-11-02T14:30Z'));
  for(const index of [-25.5,-1,0,5,5.5,6,51.5])assert.ok(Math.abs(afterFriday.indexAt(afterFriday.timeAt(index))-index)<1e-8);
});
test('history keeps committed chunks after a failed manifest write and isolates old UTC bars',async()=>{
  const root=await mkdtemp(join(tmpdir(),'cb-atomic-'));let fail=false;
  try{
    const store=createHistoryStore(root,{writeJson:async(path,value)=>{if(fail&&basename(path)==='meta.json')throw new Error('disk unavailable');await writeFile(path,JSON.stringify(value));}});
    const pair={symbol:'TSLA',interval:'4h'};
    await store.merge({...pair,bars:[bar(100)],feed:{provider:'legacy'}});
    const meta=await store.stat('TSLA','4h');fail=true;
    await assert.rejects(store.merge({...pair,bars:[{...bar(100),close:12},bar(200)]}),/disk unavailable/);
    assert.equal((await store.read({...pair,limit:5})).candles[0].close,11);
    assert.equal(JSON.parse(await readFile(join(root,'TSLA','4h',meta.chunks[0].file),'utf8'))[0].close,11);
    fail=false;
    await writeFile(join(root,'TSLA','4h','meta.json'),JSON.stringify({...meta,feed:{...feed,aggregation:{alignment:'unix-epoch-floor'}}}));
    assert.deepEqual((await store.read({...pair,limit:5})).candles,[]);
    await store.merge({...pair,bars:[bar(200)],feed:{...feed,aggregation:{alignment:'us-regular-session-v1'}}});
    assert.deepEqual((await store.read({...pair,limit:5})).candles.map(b=>b.timestamp),[200]);
    assert.equal(JSON.parse(await readFile(join(root,'TSLA','4h',meta.chunks[0].file),'utf8'))[0].timestamp,100);
    assert.throws(()=>store.read({symbol:'..',interval:'1d',limit:5}),/代码无效/);
    await store.merge({symbol:'A:B',interval:'1d',bars:[bar(1)]});
    await store.merge({symbol:'A_B',interval:'1d',bars:[bar(2)]});
    assert.equal((await store.read({symbol:'A:B',interval:'1d',limit:5})).candles[0].timestamp,1);
    assert.equal((await store.read({symbol:'A_B',interval:'1d',limit:5})).candles[0].timestamp,2);
  }finally{await rm(root,{recursive:true,force:true});}
});
test('invalid HTTP 200 notification responses remain retryable',async()=>{
  for(const body of ['{}','null','{"code":null}','<html>bad gateway</html>','{"code":false}']){
    const result=await sendFeishuText({configured:true,url:'https://example.invalid'},'test',async()=>new Response(body));
    assert.equal(result.sent,false,body);
  }
  assert.equal((await sendFeishuText({configured:true,url:'https://example.invalid'},'test',async()=>Response.json({code:0}))).sent,true);
});
test('closed market subscriptions cannot deliver queued candles or connection status into the new chart',t=>{
  const sources=[];class Source extends EventTarget{constructor(){super();sources.push(this);}close(){}}
  const original=globalThis.EventSource;globalThis.EventSource=Source;t.after(()=>{globalThis.EventSource=original;});
  const received=[],statuses=[],live=new LiveFeed({event:e=>received.push(e),status:s=>statuses.push(s)});
  live.connect('TSLA','4h');const old=sources[0];live.connect('TSLA','1d');
  old.dispatchEvent(new MessageEvent('candle',{data:'{"type":"candle"}'}));old.onopen();old.onerror();
  sources[1].dispatchEvent(new MessageEvent('candle',{data:'{"type":"current"}'}));
  assert.deepEqual(received,[{type:'current'}]);assert.deepEqual(statuses,[]);live.close();
});
// Only a construction seam for the browser API, no network is opened in tests.
if(!globalThis.EventSource)globalThis.EventSource=class {};
test('selected candle change uses previous close and missing history stays unknown',()=>{
  const candles=[{timestamp:1,close:100},{timestamp:2,open:108,close:105},{timestamp:3,close:103}];
  assert.deepEqual(candleChange(candles,candles[1]),{change:5,percent:5});
  assert.equal(candleChange(candles,candles[2]).change,-2);
  assert.deepEqual(candleChange(candles,candles[0]),{change:null,percent:null});
});
test('restarting and deleting alerts preserve immutable trigger logs and late delivery receipts',()=>{
  const db=new WorkspaceStore(':memory:');
  try{
    const original={id:'a',symbol:'TSLA',price:410,direction:'reach',firedAt:100,triggerPrice:411,notice:'pending'};
    db.write({alerts:[original]});
    const stale=db.read(),next=db.read();restartPriceAlert(next,'a',0,200);db.write(next);
    assert.equal(db.read().alerts[0].generation,1);assert.equal(db.read().alerts[0].firedAt,null);
    assert.equal(mergeFiredAlerts(db.read(),stale).alerts[0].generation,1);
    assert.throws(()=>restartPriceAlert(db.read(),'a',0),{status:409});
    db.updateAlertNotice({...original,notice:'local'});
    assert.equal(db.alertLog()[0].notice,'local');assert.equal(db.read().alerts[0].firedAt,null);
    const fired=db.read();Object.assign(fired.alerts[0],{price:420,firedAt:300,triggerPrice:421,notice:'local'});db.write(fired);
    const edited=db.read();edited.alerts[0].price=430;db.write(edited);db.write({alerts:[]});
    assert.deepEqual(db.alertLog().map(a=>a.price),[420,410]);
    assert.deepEqual(db.alertLog({after:150}).map(a=>a.price),[420]);
  }finally{db.close();}
});
test('out-of-order quotes cannot cause false crossings',async()=>{
  let state={alerts:[{id:'a',symbol:'TSLA',price:100,direction:'reach'}]},triggers=0;
  const service=createPriceAlerts({readState:()=>state,updateAlerts:async list=>{triggers++;state={alerts:list};},deliver:async()=>({commit:true,notice:'local'}),clock:()=>10000});
  try{
    await service.scan([{type:'quote',symbol:'TSLA',quote:{price:99,timestamp:500}}]);
    await service.scan([{type:'quote',symbol:'TSLA',quote:{price:101,timestamp:400}}]);
    assert.equal(triggers,0);
    await service.scan([{type:'quote',symbol:'TSLA',quote:{price:100,timestamp:600}}]);
    assert.equal(state.alerts[0].firedAt,10000);
  }finally{service.close();}
});
