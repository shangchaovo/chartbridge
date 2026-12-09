import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchCandles, fetchHistoryPage, searchSymbols } from '../server/market-data.mjs';
import { fetchVenuePage, fetchVenueQuote, venueSourceStatus } from '../server/crypto-venue-feeds.mjs';
import { MarketHub } from '../server/market-hub.mjs';
import { LiveFeed } from '../src/live-feed.js';
import { cryptoVenueInstrument, alternativeCryptoMarkets, CRYPTO_VENUE_CATALOG } from '../src/crypto-venues.js';

const span=300000, now=Date.UTC(2026,10,1,0,2), start=Math.floor(now/span)*span;
const json=(data,headers={})=>new Response(JSON.stringify(data),{headers});

test('every venue preserves the market, OHLC order, base volume, turnover and source time',async t=>{
  t.mock.method(Date,'now',()=>now);
  let market;
  t.mock.method(globalThis,'fetch',async raw=>{
    const url=new URL(raw),p=url.searchParams,perp=market.type==='perpetual';
    if(market.provider==='bitget'){
      assert.equal(p.get('category'),perp?'USDT-FUTURES':'SPOT');
      if(url.pathname.endsWith('/tickers'))return json({code:'00000',data:[{category:p.get('category'),symbol:'BTCUSDT',lastPrice:'101',openPrice24h:'100',ts:String(now-345),volume24h:'30'}]});
      return json({code:'00000',data:[[start,100,105,98,101,3.5,351]]});
    }
    if(market.provider==='gate'){
      if(url.pathname.includes('/contracts/'))return json({name:'BTC_USDT',type:'direct',quanto_multiplier:'0.0001'});
      assert.equal(p.get(perp?'contract':'currency_pair'),'BTC_USDT');
      if(url.pathname.endsWith('/tickers'))return json([{[perp?'contract':'currency_pair']:'BTC_USDT',last:'101',change_percentage:'1'}],{'x-out-time':String((now-345)*1000)});
      return json(perp?[{t:start/1000,o:'100',h:'105',l:'98',c:'101',v:'35000',sum:'351'}]:[[start/1000,'351',101,105,98,100,'3.5','false']]);
    }
    if(url.pathname.includes('/contracts/'))return json({code:'200000',data:{symbol:'XBTUSDTM',quoteCurrency:'USDT',settleCurrency:'USDT',isInverse:false,expireDate:null,multiplier:0.001}});
    assert.equal(p.get('symbol'),perp?'XBTUSDTM':'BTC-USDT');
    if(url.pathname.endsWith('/ticker'))return json({code:'200000',data:{tradeType:p.get('tradeType'),ts:(now-345)*1e6,
      list:[{symbol:p.get('symbol'),lastPrice:'101',open:'100',baseVolume:'30',markPrice:'120',indexPrice:'130'}]}});
    return json({code:'200000',data:perp?[[start,100,105,98,101,3500,351]]:[[start/1000,100,101,105,98,3.5,351]]});
  });
  for(const venue of ['BITGET','GATE','KUCOIN'])for(const suffix of ['','.P']){
    const symbol=venue+':BTCUSDT'+suffix;market=cryptoVenueInstrument(symbol);
    const {candles,meta}=await fetchVenuePage({symbol,interval:'5m',limit:2});
    assert.deepEqual(candles,[{timestamp:start,open:100,high:105,low:98,close:101,volume:3.5,turnover:351,closeTime:start+span-1,closed:false}]);
    assert.equal(meta.volumeUnit,'BTC');assert.equal(meta.turnoverUnit,'USDT');
    assert.ok(meta.providerName.includes(market.type==='perpetual'?'永续':'现货'));
    const event=await fetchVenueQuote(symbol);
    assert.equal(event.quote.timestamp,now-345);assert.equal(event.quote.price,101);assert.equal(event.quote.changePercent,1);
    assert.equal(event.meta.provider,market.provider);
  }
});

test('Bitget history keeps the immediately preceding candle at every exclusive cursor',async t=>{
  t.mock.method(Date,'now',()=>now);
  const bounds=[];
  t.mock.method(globalThis,'fetch',async raw=>{
    const url=new URL(raw),p=url.searchParams,limit=Number(p.get('limit')),bound=Math.floor(Number(p.get('endTime'))/span)*span;
    assert.equal(url.pathname,'/api/v3/market/history-candles');assert.ok(limit<=100);bounds.push(bound);
    return json({code:'00000',data:Array.from({length:limit},(_,i)=>[bound-(limit-i)*span,100,102,99,101,2,201])});
  });
  const page=await fetchCandles({symbol:'BITGET:ETHUSDT.P',interval:'5m',before:start,limit:205});
  assert.deepEqual(bounds,[start,start-100*span,start-200*span]);
  assert.deepEqual(page.candles.map(b=>b.timestamp),Array.from({length:205},(_,i)=>start-(205-i)*span));
});

test('KuCoin futures paginates from the most recent bucket despite its 200-row cap',async t=>{
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'fetch',async raw=>{
    const url=new URL(raw);
    if(url.pathname.includes('/contracts/'))return json({code:'200000',data:{symbol:'ETHUSDTM',quoteCurrency:'USDT',settleCurrency:'USDT',isInverse:false,multiplier:0.01}});
    if(url.pathname.endsWith('/ticker'))return json({code:'200000',data:{tradeType:'FUTURES',ts:now*1e6,list:[{symbol:'ETHUSDTM',lastPrice:'101'}]}});
    const from=Number(url.searchParams.get('from')),to=Number(url.searchParams.get('to')),rows=[];
    for(let t=Math.ceil(from/span)*span;t<=to&&rows.length<200;t+=span)rows.push([t,100,102,99,101,20,20.1]);
    return json({code:'200000',data:rows});
  });
  const page=await fetchCandles({symbol:'KUCOIN:ETHUSDT.P',interval:'5m',limit:450});
  assert.equal(page.candles.length,450);assert.equal(page.candles.at(-1).timestamp,start);
  assert.ok(page.candles.slice(1).every((b,i)=>b.timestamp-page.candles[i].timestamp===span));
  const earlier=await fetchHistoryPage({symbol:'KUCOIN:ETHUSDT.P',interval:'5m',before:page.candles[0].timestamp});
  assert.equal(earlier.candles.at(-1).timestamp,page.candles[0].timestamp-span);
});

test('venue lookup works offline and separates spot, perpetual and custom symbols',async t=>{
  t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected network lookup');});
  assert.equal((await searchSymbols('BITGET:ETHUSDT.P')).results[0].type,'perpetual');
  const spot=(await searchSymbols('GATE:ALGOUSDT')).results[0];assert.equal(spot.market,'crypto');assert.equal(spot.direct,true);
  const choices=alternativeCryptoMarkets(cryptoVenueInstrument('GATE:BTCUSDT.P'),CRYPTO_VENUE_CATALOG);
  assert.deepEqual(choices.map(item=>item.symbol),['BITGET:BTCUSDT.P','GATE:BTCUSDT.P','KUCOIN:BTCUSDT.P']);
  await assert.rejects(fetchCandles({symbol:'GATE:BTCUSD',interval:'5m',limit:2}),{code:'INVALID_SYMBOL'});
});

test('per-market observations distinguish untested, delayed, failed and recovered without guessing a time',async t=>{
  t.mock.method(Date,'now',()=>now);
  let mode='old';
  t.mock.method(globalThis,'fetch',async()=>{
    if(mode==='fail')return new Response('{"code":"429","msg":"rate limited"}',{status:429});
    return json({code:'00000',data:[{symbol:'CHECKUSDT',category:'SPOT',lastPrice:'10',ts:mode==='old'?now-120000:now}]});
  });
  const state=async()=> (await venueSourceStatus('CHECK','5m')).sources[0];
  assert.equal((await state()).quote.state,'untested');
  await fetchVenueQuote('BITGET:CHECKUSDT');assert.equal((await state()).quote.state,'delayed');
  mode='fail';await assert.rejects(fetchVenueQuote('BITGET:CHECKUSDT'));assert.equal((await state()).quote.state,'error');
  assert.equal((await state()).quote.lastSuccessAt,now);assert.equal((await state()).candles.state,'untested');
  mode='ok';await fetchVenueQuote('BITGET:CHECKUSDT');assert.equal((await state()).quote.state,'ok');
});

test('subscribers share venue quotes but receive only candles for their own interval',async t=>{
  t.mock.method(Date,'now',()=>now);
  const calls=[],a=[],b=[];
  const hub=new MarketHub({history:async()=>{throw Error('unexpected Yahoo route');},
    venueQuote:async symbol=>{calls.push('quote');return {type:'quote',symbol,quote:{price:101,timestamp:now},meta:{sourceTime:now}};},
    venuePage:async({interval})=>{calls.push(interval);return {meta:{},candles:[{timestamp:start,closed:false,close:101}]};}});
  try{
    const symbol='BITGET:BTCUSDT.P';
    hub.clients.add({requests:[{symbol,interval:'5m'}],callback:e=>a.push(e)});
    hub.clients.add({requests:[{symbol,interval:'1h'}],callback:e=>b.push(e)});
    await Promise.all([hub.pollVenues(),hub.pollVenues()]);
    assert.deepEqual(calls.sort(),['1h','5m','quote']);assert.deepEqual(a.filter(e=>e.type==='candle').map(e=>e.interval),['5m']);
    assert.deepEqual(b.filter(e=>e.type==='candle').map(e=>e.interval),['1h']);
    hub.clients.clear();await hub.pollVenues();assert.equal(hub.venueJobs.size,0);
  }finally{hub.close();}
});

test('a full watchlist still subscribes newly added venues beyond the first 50 requests',()=>{
  const old=globalThis.EventSource,connections=[];
  globalThis.EventSource=class {
    constructor(path){this.params=new URL(path,'http://localhost').searchParams;connections.push(this);}
    addEventListener(){} close(){this.closed=true;}
  };
  const feed=new LiveFeed({event(){},status(){}});
  try{
    const symbols=['BTCUSDT',...Array.from({length:68},(_,i)=>'TEST'+i), 'GATE:BTCUSDT.P'];
    feed.connect('BTCUSDT','5m',symbols,'15m');
    assert.equal(connections.length,2);
    assert.equal(connections[0].params.get('symbols').split(',').length,48);
    assert.equal(connections[1].params.get('quotesOnly'),'1');
    assert.deepEqual(connections.flatMap(c=>c.params.get('symbols').split(',')),symbols.slice(1));
    feed.close();assert.ok(connections.every(c=>c.closed));
  }finally{
    feed.close();
    if(old===undefined)delete globalThis.EventSource;else globalThis.EventSource=old;
  }
});

test('Binance spot resumes its own push feed after a same-exchange REST backup',async t=>{
  let clock=now,calls=0;const events=[];
  t.mock.method(Date,'now',()=>clock);
  const hub=new MarketHub({spotSnapshot:async()=>{calls++;return {quote:{price:101,timestamp:clock},meta:{provider:'binance',device:'Mac mini'},candles:[{timestamp:start,closed:false,close:101}]};}});
  try{
    hub.clients.add({requests:[{symbol:'BTCUSDT',interval:'5m'}],callback:e=>events.push(e)});
    await hub.pollVenues();assert.equal(calls,0);
    clock+=16000;await hub.pollVenues();assert.equal(calls,1);
    assert.equal(events.find(e=>e.type==='quote').meta.device,'Mac mini');
    clock+=1000;hub.publish({type:'quote',symbol:'BTCUSDT',quote:{price:102,timestamp:clock},meta:{provider:'binance-ws',sourceTime:clock}});
    clock+=5000;await hub.pollVenues();assert.equal(calls,1);
    assert.equal(hub.quotes.get('BTCUSDT').meta.provider,'binance-ws');
  }finally{hub.close();}
});
