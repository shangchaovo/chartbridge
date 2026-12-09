import test from 'node:test';
import assert from 'node:assert/strict';
import { transferBasis, previewTransfer } from '../server/level-transfer.mjs';
import { relatedCharts, resolveChart, chartIdentity } from '../src/related-charts.js';
import { drawingLevels, rectanglePlacement, exportDestinations, exportAllDrawings, transferDrawingStyles } from '../src/level-transfer.js';
import {thumbnailFeed,thumbnailMark,thumbnailInk} from '../src/transfer-thumbnails.js';

const catalog=[
  {symbol:'NVDA',market:'us',exchange:'NASDAQ',currency:'USD',type:'stock'},
  {symbol:'BINANCE:NVDAUSDT',market:'us-binance',underlyingSymbol:'NVDA',underlyingMarket:'us',type:'perpetual',currency:'USDT'},
  {symbol:'NVDABUSDT',market:'us-binance',underlyingSymbol:'NVDA',type:'stock-token',currency:'USDT'},
  {symbol:'NVDAUSDT',market:'crypto',baseAsset:'NVDA',currency:'USDT'},
  {symbol:'BINANCE:NVDAUSDC',market:'us-binance',underlyingSymbol:'NVDA',underlyingMarket:'pre-ipo',type:'perpetual'},
];
const now=Date.UTC(2026,10,12,5), minute=60000;
const bars=Array.from({length:24},(_,i)=>({timestamp:now-(25-i)*5*minute,open:100,high:101,low:99,close:100,volume:12,closed:true}));
const target=bars.map(row=>({...row,close:101}));

test('a hand-drawn zone contributes both original boundaries and a migrated copy is excluded from batch candidates',()=>{
  const points=[{timestamp:10,value:101},{timestamp:20,value:95}];
  const levels=drawingLevels([{id:'zone',name:'rect',points},{id:'transfer-existing',name:'horizontalStraightLine',points},{id:'diagonal',name:'segment',points}],30);
  assert.deepEqual(levels.map(p=>[p.kind,p.price,p.timestamp]),[['zone-high',101,10],['zone-low',95,20]]);
});

test('a previously copied horizontal line can be forwarded by selecting its row alone',()=>{
  const points=[{timestamp:10,value:101},{timestamp:20,value:95}];
  const lines=['transfer-older','another'].map(id=>({id,name:'horizontalStraightLine',points}));
  assert.deepEqual(drawingLevels(lines,30,'transfer-older'),[{id:'transfer-older',timestamp:10,price:101,kind:'drawing'}]);
  assert.deepEqual(drawingLevels(lines,30).map(row=>row.id),['another']);
});

test('broker, token, perpetual and TradingView share an equity identity across either direction',()=>{
  for (const start of ['NVDA','BINANCE:NVDAUSDT','NVDABUSDT','LONGPORT:NVDA','TV:NASDAQ:NVDA','TV:BINANCE:NVDAUSDT.P']) {
    const item=resolveChart(start,catalog), relatives=relatedCharts(item,catalog);
    assert.equal(chartIdentity(item),'us:NVDA');
    assert.ok(relatives.some(row=>row.symbol===(start==='NVDA'?'NVDABUSDT':'NVDA')));
    assert.ok(relatives.every(row=>!['NVDAUSDT','BINANCE:NVDAUSDC',start].includes(row.symbol)));
  }
  assert.equal(chartIdentity({symbol:'BINANCE:HK0700USDT',market:'us-binance',underlyingMarket:'hk',underlyingSymbol:'HK0700'}),'hk:700');
});

test('mapping uses simultaneous closes, supports zero-volume feeds, warns on diverging samples and supports strict mode',()=>{
  const base=transferBasis(bars,target,now);
  assert.equal(base.ratio,1.01);
  assert.equal(base.confidence,'high');
  assert.deepEqual(base.warnings,[]);
  assert.equal(transferBasis(target,bars,now).ratio,1/1.01);
  assert.throws(()=>transferBasis(bars,target.map(b=>({...b,timestamp:b.timestamp+minute})),now),/不足/);
  // Zero-volume feeds (FX, gold, indices, thin sessions) are now supported with warning instead of hard 422.
  const zeroVol=transferBasis(bars,target.map(b=>({...b,volume:0})),now);
  assert.equal(zeroVol.ratio,1.01);
  assert.equal(zeroVol.zeroVolumeUsed,true);
  assert.ok(zeroVol.warnings.length>0);
  // Stale outside 7d window widens cleanly when bars exist, but rejects when truly empty.
  assert.throws(()=>transferBasis([],target,now),/不足/);
  // Diverging spread warns and downgrades confidence instead of hard-blocking (strict mode still throws).
  const diverging=transferBasis(bars,target.map((b,i)=>({...b,close:i%2?106:92})),now);
  assert.equal(diverging.confidence,'low');
  assert.ok(diverging.warnings.some(w=>w.includes('波动')));
  assert.throws(()=>transferBasis(bars,target.map((b,i)=>({...b,close:i%2?106:92})),now,{strict:true}),/价差/);
  assert.equal(transferBasis(bars,target.map((b,i)=>({...b,closed:i>2})),now).count,21);
});

test('pre-listing annotations survive round-trip conversion while the model can only select known levels',async()=>{
  const timestamp=Date.UTC(2020,0,1);
  const value={source:'NVDA',target:'NVDABUSDT',interval:'1d',ai:true,manual:[{id:'h1',timestamp,price:80}]};
  const deps={catalog,now,config:{model:'example'},candles:async params=>({candles:params.get('symbol')==='NVDA'?bars:target,meta:{}}),
    complete:async(_,messages)=>{const {levels}=JSON.parse(messages[1].content);return {content:JSON.stringify({levels:[{id:'unknown',reason:'x'},{id:levels[0].id,reason:'依据已有水平位',targetPrice:999}]})};}};
  const result=await previewTransfer(value,deps);
  assert.equal(result.levels[0].targetPrice,80.8);assert.equal(result.levels[0].timestamp,timestamp);
  assert.equal(result.review.picks.length,1);assert.equal(result.review.picks[0].targetPrice,undefined);
  const again=await previewTransfer(value,deps);assert.equal(again.levels[0].id,result.levels[0].id);
  const reverse=await previewTransfer({...value,source:value.target,target:value.source,ai:false,manual:[{id:'r1',timestamp,price:80.8}]},deps);
  assert.ok(Math.abs(reverse.levels[0].targetPrice-80)<1e-10);
  await assert.rejects(previewTransfer({...value,target:'NVDAUSDT'},deps),/同一标的/);
  const offline=await previewTransfer(value,{...deps,complete:async()=>{throw Error('offline');}});
  assert.equal(offline.review,null);assert.equal(offline.levels.length,1);
});

test('a rectangle is a single candidate with two independently mapped prices, original corner order and reversible placement',async()=>{
  const points=[{timestamp:now-100*minute,value:105},{timestamp:now-140*minute,value:93}];
  const args={source:'NVDA',target:'NVDABUSDT',interval:'1d',rectangles:[{id:'zone',points}],ai:true};
  const deps={now,catalog,candles:async params=>({candles:params.get('symbol')==='NVDA'?bars:target,meta:{}}),
    config:{model:'test'},complete:async(_,messages)=>{
      const request=JSON.parse(messages[1].content);
      return {content:JSON.stringify({levels:[{id:request.rectangles[0].id,reason:'区间',points:[]}]})};
    }};
  const report=await previewTransfer(args,deps),[zone]=report.rectangles;
  assert.equal(report.levels.length,0);assert.equal(report.rectangles.length,1);
  assert.deepEqual(zone.sourcePoints,points);
  assert.deepEqual(zone.points,points.map(p=>({...p,value:p.value*1.01})));
  assert.equal(report.review.picks[0].id,zone.id);
  assert.deepEqual(rectanglePlacement(zone,'original',report.targetTo),{id:zone.id,points:zone.points});
  const shifted=rectanglePlacement(zone,'recent',report.targetTo);
  assert.deepEqual(shifted.points.map(p=>p.timestamp),[report.targetTo,report.targetTo-40*minute]);
  assert.notEqual(shifted.id,zone.id);
  assert.equal((await previewTransfer(args,deps)).rectangles[0].id,zone.id);
  const reverse=await previewTransfer({...args,source:args.target,target:args.source,rectangles:[{id:'zone',points:zone.points}],ai:false},deps);
  assert.notEqual(reverse.rectangles[0].id,zone.id);
  reverse.rectangles[0].points.forEach((p,i)=>{assert.equal(p.timestamp,points[i].timestamp);assert.ok(Math.abs(p.value-points[i].value)<1e-10);});
  const future={timestamp:now+60*minute,value:93};
  assert.equal((await previewTransfer({...args,ai:false,rectangles:[{id:'future',points:[points[0],future]}]},deps)).rectangles[0].points[1].timestamp,future.timestamp);
  await assert.rejects(previewTransfer({...args,rectangles:[{id:'invalid',points:[points[0],points[0]]}]},deps),/矩形/);
});

test('copying one selected mark emits only that mark and uses the same ID as the batch preview',async()=>{
  const prices=bars.map((bar,i)=>({...bar,high:i===5?115:101,low:i===16?89:99}));
  const deps={catalog,now,candles:async params=>{
    const data=params.get('symbol')==='NVDA'?prices:target;
    return {candles:data.slice(-Number(params.get('limit'))),meta:{}};
  }};
  const line={id:'manual-line',timestamp:bars[4].timestamp,price:98};
  const rect={id:'manual-zone',points:[{timestamp:bars[5].timestamp,value:110},{timestamp:bars[11].timestamp,value:105}]};
  const pair={source:'NVDA',target:'NVDABUSDT',interval:'1d'};
  const batch=await previewTransfer({...pair,manual:[line],rectangles:[rect]},deps);
  assert.ok(batch.levels.length>1);
  const quickLine=await previewTransfer({...pair,manual:[line],selectedOnly:true},deps);
  assert.deepEqual(quickLine.levels,[batch.levels.find(candidate=>candidate.price===line.price)]);
  assert.deepEqual(quickLine.rectangles,[]);
  const quickRect=await previewTransfer({...pair,rectangles:[rect],selectedOnly:true},deps);
  assert.deepEqual(quickRect.rectangles,batch.rectangles);
  assert.deepEqual(quickRect.levels,[]);
  await assert.rejects(previewTransfer({...pair,rectangles:[rect],manual:[line],selectedOnly:true},deps),/请选择一个/);
  await assert.rejects(previewTransfer({...pair,selectedOnly:true},deps),/请选择一个/);
});

test('quick transfer checks unadjusted Longport history for a price jump before copying a mark',async()=>{
  const split=bars.map((bar,i)=>i<10?{...bar,close:200,open:200}:bar);
  const deps={catalog,now,candles:async params=>{
    if(params.get('symbol')==='LONGPORT:NVDA' && params.get('interval')==='1d'){
      assert.equal(params.get('limit'),'5000');
      return {candles:split,meta:{provider:'longport'}};
    }
    return {candles:bars,meta:{}};
  }};
  const args={source:'LONGPORT:NVDA',target:'NVDABUSDT',interval:'1d',selectedOnly:true};
  const line=i=>[{id:'manual',timestamp:bars[i].timestamp,price:123}];
  await assert.rejects(previewTransfer({...args,manual:line(3)},deps),/没有可迁移/);
  assert.equal((await previewTransfer({...args,manual:line(12)},deps)).levels.length,1);
});

test('one-click export uses one price basis for the whole list, exports trendlines alongside rects/lines, preserves equal prices and identifies originals on a return trip',async()=>{
  const rect={id:'box',name:'rect',points:[{timestamp:100,value:103},{timestamp:200,value:97}],styles:{line:{color:'#ffd810'}}};
  const lines=['first','transfer-existing'].map(id=>({id,name:'horizontalStraightLine',points:[{timestamp:100,value:99}]}));
  const invalid={...rect,id:'unfinished',points:rect.points.slice(0,1)};
  const diagonal={...rect,id:'diagonal',name:'segment'};
  const deps={catalog,now,candles:async params=>({candles:params.get('symbol')==='NVDA'?bars:target,meta:{}})};
  let calls=0,shapes,report,skipped;
  const ctx={item:catalog[0],interval:'1d',current:()=>true,drawingsFor:()=>[],sourceData:async()=>({drawings:[rect,...lines,invalid,diagonal],studies:[]}),
    api:async(_,request)=>{calls++;return previewTransfer(JSON.parse(request.body),deps);},
    apply:async(r,s,n)=>{report=r;shapes=s;skipped=n;}};
  await exportAllDrawings(ctx,'NVDABUSDT',new AbortController().signal);
  assert.equal(calls,1);assert.equal(skipped,1);
  assert.deepEqual(shapes.map(s=>s.original.id),['box','diagonal','first','transfer-existing']);
  assert.equal(new Set(shapes.map(s=>s.id)).size,4);
  assert.equal(shapes[0].mode,'recent');assert.equal(shapes[0].original.styles.line.color,'#ffd810');
  assert.equal(shapes[1].name,'segment');
  assert.deepEqual(report.levels.map(l=>l.targetPrice),[99.99,99.99]);
  const reverse=await previewTransfer({source:'NVDABUSDT',target:'NVDA',interval:'1d',drawingsOnly:true,
    rectangles:[{id:shapes[0].id,points:shapes[0].points}],
    drawings:[{id:shapes[1].id,name:'segment',points:shapes[1].points}],
    manual:report.levels.map(l=>({id:l.id,timestamp:now,price:l.targetPrice})),
    destinationMarks:[rect,diagonal,...lines].map(({id,name,points})=>({id,name,points}))},deps);
  assert.equal(reverse.rectangles[0].originalOnTarget,'box');
  assert.equal(reverse.drawings[0].originalOnTarget,'diagonal');
  assert.deepEqual(reverse.levels.map(l=>l.originalOnTarget),['first','transfer-existing']);
});

test('one-click export remembers a separate comparable destination for each source chart',()=>{
  const values=new Map(),storage={getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};
  const routes=item=>exportDestinations(item,relatedCharts(item,catalog),storage);
  assert.equal(routes(catalog[0]).target.symbol,'BINANCE:NVDAUSDT');
  assert.equal(routes(catalog[1]).target.symbol,'NVDA');
  routes(catalog[0]).remember('NVDABUSDT');
  assert.equal(routes(catalog[0]).target.symbol,'NVDABUSDT');assert.equal(routes(catalog[1]).target.symbol,'NVDA');
  routes(catalog[0]).remember('no-longer-available');
  assert.equal(routes(catalog[0]).target.symbol,'BINANCE:NVDAUSDT');
});

test('thumbnail zones use the actual candle slots, clip overlapping dates, and omit hidden and out-of-window marks',()=>{
  const bars=[100,200,500].map(timestamp=>({timestamp}));
  const zone=(a,b)=>({name:'rect',points:[{timestamp:a,value:95},{timestamp:b,value:102}]});
  assert.deepEqual(thumbnailMark(zone(350,50),bars),{rect:true,left:0,right:1.5,a:95,b:102});
  assert.equal(thumbnailMark(zone(2,20),bars),null);
  assert.equal(thumbnailMark({...zone(100,350),visible:false},bars),null);
  assert.equal(thumbnailMark({name:'horizontalStraightLine',points:[{timestamp:2,value:9}]},bars).right,2);
  assert.equal(thumbnailMark({name:'horizontalRayLine',points:[{timestamp:600,value:9}]},bars),null);
});

test('thumbnail feed reuses local bars and coalesces matching market and interval reads, failed reads can retry',async()=>{
  const requests=[],local={candles:bars,meta:{}};
  const get=thumbnailFeed(async path=>{requests.push(path);if(requests.length===1)throw Error('offline');return local;},
    (symbol,frame)=>symbol==='NVDA' && frame==='1d'?local:null);
  assert.equal(await get('NVDA','1d'),local);assert.equal(requests.length,0);
  await assert.rejects(get('NVDABUSDT','1h'),/offline/);
  const a=get('NVDABUSDT','1h');assert.equal(a,get('NVDABUSDT','1h'));await a;
  await get('NVDABUSDT','1w');assert.equal(requests.length,3);
});

test('a manual import maps lines and extracted zone edges back to their original ink; generated levels use role colors',async()=>{
  const zone={id:'box',name:'rect',styles:{rect:{borderColor:'#771199',color:'transparent'}},
    points:[{timestamp:bars[1].timestamp,value:93},{timestamp:bars[8].timestamp,value:107}]};
  const line={id:'support',name:'horizontalStraightLine',styles:{line:{color:'#00aa88',size:2}},points:[{timestamp:now,value:94}]};
  const originals=new Map([zone,line].map(d=>[d.id,d]));
  const manual=[...drawingLevels([zone,line],now),{id:'study',kind:'study',price:95,timestamp:now}];
  const deps={catalog,now,candles:async params=>({candles:params.get('symbol')==='NVDA'?bars:target,meta:{}})};
  const report=await previewTransfer({source:'NVDA',target:'NVDABUSDT',interval:'1d',manual},deps);
  assert.deepEqual(report.levels.map(l=>l.sourceId),['box','box','support',undefined]);
  const colors=report.levels.map(l=>thumbnailInk({name:'horizontalStraightLine',
    styles:transferDrawingStyles({...l,name:'horizontalStraightLine',original:originals.get(l.sourceId)})}).stroke);
  assert.deepEqual(colors,['#771199','#771199','#00aa88','#26a69a']);
  assert.equal(transferDrawingStyles({role:'压力'}).line.color,'#ef5350');
  assert.deepEqual(thumbnailInk(zone),{stroke:'#771199',fill:'transparent',size:1});
  assert.deepEqual(thumbnailInk({...zone,styles:{line:{color:'#102030'}}}),{stroke:'#102030',fill:'#1020301f',size:1});
  assert.equal(thumbnailInk({...zone,styles:{}}).stroke,'#2962ff');
});
