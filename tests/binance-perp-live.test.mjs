import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { MarketHub, decodeBinanceEvent } from '../server/market-hub.mjs';
import { BIN_PERP_STREAM, binPerpCacheCovers, binPerpChartHistory, binPerpHistoryBackup, fetchBinPerpCandles, fetchBinPerpTicker } from '../server/binance-perp.mjs';
import { binPerpBucket,binPerpCoverage } from '../src/binance-perp-coverage.js';

const symbol = 'BINANCE:PANWUSDT';
const hour = 3600000;
const start = Date.UTC(2026,10,6,9);
const at = start + 37*60000;
const ticker = {e:'24hrTicker',s:'PANWUSDT',st:1,E:at,c:'330.23',p:'-12.87',P:'-3.751',o:'343.10',h:'345.70',l:'309.24',v:'4634.52',q:'1500000'};
const kline = {e:'kline',s:'PANWUSDT',E:at,k:{s:'PANWUSDT',i:'1h',t:start,T:start+hour-1,o:'324.16',h:'330.23',l:'323.63',c:'330.23',v:'137.36',q:'44806.6305',x:false}};

test('cached periods cover the right edge even a millisecond after rollover, and weeks open on Monday',()=>{
  const bars=[{timestamp:start-hour},{timestamp:start}];
  const saved={complete:true,candles:bars,updatedAt:start+hour-1};
  assert.equal(binPerpCacheCovers(saved,'1h',null,start+hour-1),true);
  assert.equal(binPerpCacheCovers(saved,'1h',null,start+hour),false);
  assert.equal(binPerpCacheCovers(saved,'1h',start+hour,start+2*hour),true);
  assert.equal(binPerpCacheCovers(saved,'1h',start+hour+1,start+2*hour),false);
  const monday=Date.UTC(2026,10,2),next=monday+7*86400000;
  assert.equal(binPerpBucket(next-1,'1w'),monday);
  assert.equal(binPerpBucket(next,'1w'),next);
  const partial={complete:true,exhausted:true,candles:[{timestamp:start}]};
  assert.equal(binPerpCacheCovers(partial,'1h',null,at),true,'short window since listing');
  assert.equal(binPerpCacheCovers({...partial,candles:[]},'1h',start-hour,at),true,'page before first listing');
  assert.equal(binPerpCacheCovers({...partial,candles:[]},'1h',null,at),false);
});

test('historical pages with interior holes are rechecked and can only be filled by real same-contract observations',async t=>{
  t.mock.method(Date,'now',()=>at);
  const bar=timestamp=>({timestamp,close:330,volume:100,closed:timestamp<start,open:329,high:331,low:328});
  const older=bar(start-3*hour),missing=bar(start-2*hour),yesterday=bar(start-hour);
  const primary={symbol,interval:'1h',candles:[older,yesterday],quote:{price:330,timestamp:start, fallback:true},meta:{provider:'binance-perp',providerName:'Binance',warnings:[]}};
  const args={symbol,interval:'1h',before:start,limit:3};
  const coverage=binPerpCoverage(primary.candles,'1h',start);
  assert.equal(coverage.tailCurrent,true);assert.equal(coverage.historyGap,true);assert.equal(coverage.missingBars,1);
  assert.equal(binPerpCacheCovers({complete:true,candles:primary.candles},'1h',start),false);
  const meta={provider:'tradingview',providerName:'TradingView',sourceSymbol:symbol+'.P',exchange:'Binance',currency:'USDT',instrumentType:'swap',warnings:[]};
  const recovered=await binPerpChartHistory(args,[],async()=>primary,async()=>({meta,candles:[missing,yesterday]}));
  assert.deepEqual(recovered.candles.map(b=>b.timestamp),[older.timestamp,missing.timestamp,yesterday.timestamp]);
  assert.match(recovered.meta.warnings.join(' '),/TradingView/);
  const sparse=await binPerpChartHistory(args,[],async()=>primary,async()=>({meta,candles:[older,yesterday]}));
  assert.equal(binPerpCoverage(sparse.candles,'1h',start).historyGap,true,'genuine hole stays explicit');
});

test('missing current bucket attempts exact-contract backup, preserves real sparse history when both sources lack it',async t=>{
  t.mock.method(Date,'now',()=>start+10);
  const bar=timestamp=>({timestamp,open:329,high:331,low:328,close:330,volume:12,closed:timestamp<start});
  const primary={symbol,interval:'1h',candles:[bar(start-hour)],quote:{price:330,fallback:true,timestamp:start-1},meta:{provider:'binance-perp',providerName:'Binance',warnings:[]}};
  const args={symbol,interval:'1h',limit:2};
  const meta={provider:'tradingview',sourceSymbol:symbol+'.P',exchange:'Binance',currency:'USDT',instrumentType:'swap',warnings:[]};
  const updated=await binPerpChartHistory(args,[bar(start)],async()=>primary,async()=>({meta,candles:[bar(start-hour),bar(start)]}));
  assert.equal(updated.meta.provider,'tradingview');assert.equal(updated.candles.at(-1).timestamp,start);
  const sparse=await binPerpChartHistory(args,[],async()=>primary,async()=>({meta,candles:[bar(start-hour)]}));
  assert.equal(sparse.candles.at(-1).timestamp,start-hour);assert.equal(binPerpCoverage(sparse.candles,'1h').tailCurrent,false);
  assert.match(sparse.meta.warnings.join(' '),/备用历史不可用/);
});

test('a two-bar backup advances the tail while preserving 799 native bars, including a conflicting overlap',async t=>{
  t.mock.method(Date,'now',()=>at);
  const args={symbol,interval:'1h',limit:800};
  const bars=Array.from({length:800},(_,i)=>({timestamp:start-(800-i)*hour,open:99,high:101,low:98,close:100,
    closed:true,volume:120,turnover:12000,closeTime:start-(799-i)*hour-1}));
  const primary={symbol,interval:'1h',candles:bars,quote:{price:340,timestamp:at},meta:{provider:'binance-perp',providerName:'Binance',warnings:[]}};
  const altered={...bars.at(-1),open:349,high:351,low:348,close:350,volume:500};
  const tail={...altered,timestamp:start,closed:false,close:350.2};
  delete altered.turnover;delete tail.turnover;
  const meta={provider:'tradingview',sourceSymbol:symbol+'.P',exchange:'Binance',currency:'USDT',instrumentType:'swap',warnings:[]};
  const data=await binPerpChartHistory(args,[],async()=>primary,async()=>({meta,candles:[altered,tail]}));
  assert.equal(data.candles.length,800);
  assert.deepEqual(data.candles.slice(0,-1),bars.slice(1));
  assert.deepEqual(data.candles.at(-2),bars.at(-1));
  assert.equal(data.candles.at(-1).close,350.2);
  assert.equal(data.meta.provider,'tradingview');assert.equal(data.meta.historyIncomplete,false);
  assert.equal(data.quote,primary.quote);assert.match(data.meta.quoteSource.sourceUrl,/ticker\/24hr/);
  assert.match(data.meta.warnings.join(' '),/末根来自 TradingView/);
});

test('if REST fails, only closed local bars can supplement an internal backup gap',async t=>{
  t.mock.method(Date,'now',()=>at);
  const args={symbol,interval:'1h',limit:5};
  const mk=timestamp=>({timestamp,open:99,high:101,low:98,close:100,volume:120,closed:timestamp<start});
  const online=[mk(start-4*hour),mk(start-hour),mk(start)];
  const closed={...mk(start-3*hour),turnover:12000};
  const saved=[mk(start-5*hour),closed,{...mk(start-2*hour),closed:false},{...mk(start-hour),volume:999}];
  const meta={provider:'tradingview',sourceSymbol:symbol+'.P',exchange:'Binance',currency:'USDT',instrumentType:'swap',warnings:[]};
  const unavailable=async()=>{throw Object.assign(Error('HTTP 429'),{status:503,details:{upstreamStatus:429}});};
  const data=await binPerpChartHistory(args,saved,unavailable,async()=>({meta,candles:online}));
  assert.deepEqual(data.candles.map(b=>b.timestamp),[start-4*hour,closed.timestamp,start-hour,start]);
  assert.equal(data.candles[1].turnover,12000);assert.equal(data.candles[2].volume,120);
  assert.equal(binPerpCoverage(data.candles,'1h').missingBars,1);assert.match(data.meta.warnings.join(' '),/本机保存/);
});

test('the futures connection shares ticker demand but only sends requested candle intervals', async t => {
  t.mock.method(Date,'now',()=>at);
  class Socket extends EventEmitter {
    readyState=0; sent=[];
    send(frame){this.sent.push(JSON.parse(frame));}
    close(){this.readyState=3;this.emit('close');}
  }
  const socket = new Socket(), urls=[], main=[], watch=[];
  const hub = new MarketHub({perpSocket:url=>{urls.push(url);return socket;},
    perpTicker:async()=>null,perpPage:async()=>({candles:[],meta:{}})});
  try {
    const release=hub.subscribe([{symbol,interval:'1h'},{symbol,interval:'5m'}],e=>main.push(e));
    const unwatch=hub.subscribe([{symbol}],e=>watch.push(e));
    socket.readyState=1;socket.emit('open');
    assert.deepEqual(urls,[BIN_PERP_STREAM]);
    assert.deepEqual(new Set(socket.sent[0].params),new Set(['panwusdt@ticker','panwusdt@kline_1h','panwusdt@kline_5m']));
    assert.equal(hub.wanted().streams.size,0);
    for(const frame of [ticker,kline])socket.emit('message',JSON.stringify({data:frame}));
    const quote=main.find(e=>e.type==='quote'),bar=main.find(e=>e.type==='candle');
    assert.equal(quote.symbol,symbol);assert.equal(quote.quote.price,330.23);assert.equal(quote.quote.changePercent,-3.751);
    assert.equal(quote.quote.previousClose,null);assert.equal(quote.quote.volume,1500000);
    assert.equal(bar.symbol,symbol);assert.equal(bar.interval,'1h');assert.equal(bar.candle.close,330.23);
    assert.equal(bar.candle.turnover,44806.6305);assert.equal(bar.meta.sourceTime,at);
    assert.equal(bar.meta.provider,'binance-perp-ws');assert.equal(watch.some(e=>e.type==='candle'),false);
    assert.ok(hub.perpPushing(symbol,'1h'));assert.equal(hub.perpPushing(symbol,'5m'),false);
    assert.equal(decodeBinanceEvent({...ticker,st:2},at,true),null);
    assert.equal(decodeBinanceEvent({...ticker,E:at+3600000},at,true),null);
    assert.equal(decodeBinanceEvent({...kline,k:{...kline.k,s:'BTCUSDT'}},at,true),null);
    release();unwatch();assert.equal(socket.readyState,3);
  } finally {hub.close();}
});

test('a historical page requests the requested size and its close never becomes a current ticker',async t=>{
  t.mock.method(Date,'now',()=>at);
  const urls=[],past=start-48*hour, before=past+hour;
  t.mock.method(globalThis,'fetch',async url=>{
    urls.push(new URL(url));
    return Response.json([[past,'350.65','354.84','349.43','353.74','132.69',before-1,'46678.9374']]);
  });
  const data=await fetchBinPerpCandles({symbol,interval:'1h',limit:2,before});
  assert.equal(urls.length,1);assert.equal(urls[0].searchParams.get('limit'),'2');
  assert.equal(urls[0].searchParams.get('endTime'),String(before-1));
  assert.deepEqual([data.quote.price,data.quote.timestamp,data.quote.fallback],[353.74,before-1,true]);
});

test('a fallback candle can advance in the same hour after the futures socket goes quiet',async t=>{
  const clock=at+30000;
  t.mock.method(Date,'now',()=>clock);
  const pushed=decodeBinanceEvent(kline,at,true);
  const polled={...pushed.candle,close:330.29,high:330.29,volume:138};
  const hub=new MarketHub({perpPage:async()=>({candles:[polled],meta:{}})});
  try{
    hub.publish(pushed);
    await hub.pollPerp(symbol,'1h',()=>true);
    const latest=hub.lastBars.get(symbol+'|1h');
    assert.equal(latest.candle.close,330.29);
    assert.equal(latest.meta.sourceTime,start,'REST supplies the open time on a forming candle');
    hub.publish(pushed);
    assert.equal(hub.lastBars.get(symbol+'|1h').candle.close,330.29);
    const tick=decodeBinanceEvent({...kline,E:clock+1000,k:{...kline.k,h:'330.40',c:'330.40',v:'139'}},clock+1000,true);
    hub.publish(tick);assert.equal(hub.lastBars.get(symbol+'|1h').candle.close,330.40);
  }finally{hub.close();}
});

test('backup history verifies the identical perpetual, its source and its requested time range',async t=>{
  t.mock.method(Date,'now',()=>at);
  const bar={timestamp:start,open:324.16,high:330.23,low:323.63,close:330.23,volume:137.36};
  const args={symbol,interval:'1h',limit:2};
  const failure=Object.assign(Error('HTTP 429'),{status:503,details:{upstreamStatus:429}});
  const meta={provider:'tradingview',sourceSymbol:symbol+'.P',exchange:'Binance',currency:'USDT',instrumentType:'swap',warnings:[]};
  const tv=async request=>{assert.equal(request.symbol,symbol+'.P');return {meta,candles:[bar]};};
  const data=await binPerpHistoryBackup(args,failure,tv,[{...bar,turnover:44806.6305}]);
  assert.equal(data.symbol,symbol);assert.equal(data.meta.provider,'tradingview');assert.equal(data.meta.historyIncomplete,true);
  assert.deepEqual([data.quote.price,data.quote.timestamp,data.quote.changePercent],[330.23,start,null]);
  assert.equal(data.candles[0].turnover,44806.6305);
  assert.equal((await binPerpHistoryBackup(args,failure,tv,[{...bar,close:328,turnover:99}])).candles[0].turnover,undefined);
  for(const patch of [{sourceSymbol:'NASDAQ:PANW'},{instrumentType:'spot'},{currency:'USD'},{exchange:'BYBIT'}])
    await assert.rejects(binPerpHistoryBackup(args,failure,async()=>({meta:{...meta,...patch},candles:[bar]})),/未确认同一币安永续合约/);
  await assert.rejects(binPerpHistoryBackup(args,failure,async()=>({meta,candles:[{...bar,timestamp:start-2*hour}]})),/所需时段/);
  await assert.rejects(binPerpHistoryBackup(args,Object.assign(Error('HTTP 451'),{details:{upstreamStatus:451}}),()=>assert.fail('restricted market')),/HTTP 451/);
});

test('a limit response pauses all futures REST symbols and endpoints until the exchange permits a retry',async t=>{
  let clock=at,calls=0;
  t.mock.method(Date,'now',()=>clock);
  t.mock.method(globalThis,'fetch',async()=>{
    calls++;
    if(calls===1)return Response.json({msg:'Too many requests'},{status:429,headers:{'retry-after':'90'}});
    if(calls===2)return Response.json({msg:'IP banned until '+(clock+120000)},{status:418});
    return Response.json({symbol:'PANWUSDT',lastPrice:'330.23',closeTime:clock});
  });
  await assert.rejects(fetchBinPerpTicker(symbol),e=>e.details.retryAt===at+90000);
  await assert.rejects(fetchBinPerpCandles({symbol:'BINANCE:ETHUSDT',interval:'1h',limit:2}),/限流/);
  clock+=89999;await assert.rejects(fetchBinPerpTicker(symbol),/限流/);assert.equal(calls,1);
  clock++;await assert.rejects(fetchBinPerpTicker(symbol),e=>e.details.retryAt===clock+120000);
  clock+=119999;await assert.rejects(fetchBinPerpTicker(symbol),/限流/);assert.equal(calls,2);
  clock++;assert.equal((await fetchBinPerpTicker(symbol)).price,330.23);assert.equal(calls,3);
});
