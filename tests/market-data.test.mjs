import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fetchCandles, fetchHistoryPage, fetchYahoo, searchSymbols, SYMBOL_CATALOG, MarketDataError, MAX_CANDLE_LIMIT } from '../server/market-data.mjs';
import { collectPagedCandles } from '../server/candle-pages.mjs';

afterEach(() => mock.restoreAll());
const jsonResponse = data => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });

test('Yahoo omits null OHLC, deduplicates timestamps, sorts bars and preserves real quote time', async () => {
  mock.method(globalThis, 'fetch', async url => {
    assert.match(url, /chart\/AAPL/);
    return jsonResponse({ chart: { error: null, result: [{
      meta: { symbol: 'AAPL', currency: 'USD', exchangeName: 'NMS', regularMarketPrice: 12,
        currentTradingPeriod:{regular:{start:1_792_000_000,end:1_792_020_000}},
        regularMarketTime: 1_792_000_123, regularMarketChangePercent: 2, chartPreviousClose: 8 },
      timestamp: [1_792_000_120, 1_792_000_000, 1_792_000_060, 1_792_000_120],
      indicators: { quote: [{ open: [10, 9, null, 11], high: [12, 11, 12, 13], low: [9, 8, 9, 10],
        close: [11, 10, 11, 12], volume: [1, 2, 3, 4] }] },
    }] } });
  });
  const result = await fetchYahoo('AAPL','1d',10);
  assert.deepEqual(result.candles, [
    { timestamp: 1_792_000_000_000, open: 9, high: 11, low: 8, close: 10, volume: 2 },
    { timestamp: 1_792_000_120_000, open: 11, high: 13, low: 10, close: 12, volume: 4 },
  ]);
  assert.equal(result.meta.delayMinutes, 0);
  assert.deepEqual(result.meta.currentSession,{start:1_792_000_000_000,end:1_792_020_000_000});
  assert.equal(result.quote.timestamp, 1_792_000_123_000);
  assert.equal(result.quote.changePercent, 2);
  assert.equal(result.quote.previousClose, null, 'range-start previous close must not masquerade as yesterday close');
  assert.equal(result.quote.change, null);
  assert.match(result.meta.warnings.join(' '), /1 根/);
});

test('Binance requests public-only hosts, converts string OHLCV and labels rolling 24h change', async () => {
  const urls = [];
  mock.method(globalThis, 'fetch', async url => {
    urls.push(url);
    assert.equal(new URL(url).host, 'data-api.binance.vision');
    if (url.includes('/klines?')) return jsonResponse([
      [1_792_000_000_000, '10', '12', '9', '11', '5.2'],
      [1_792_014_400_000, '11', '14', '10', '13', '4.3'],
    ]);
    return jsonResponse({ lastPrice: '13.2', priceChange: '1.2', priceChangePercent: '10.0',
      prevClosePrice: '12', closeTime: 1_792_014_500_000, volume: '1234' });
  });
  const result = await fetchCandles({ symbol: 'btcusdt', interval: '4h', limit: 2 });
  assert.equal(urls.length, 2);
  assert.equal(result.candles[0].timestamp, 1_792_000_000_000);
  assert.equal(result.candles[0].volume, 5.2);
  assert.equal(result.quote.price, 13.2);
  assert.equal(result.quote.changePercent, 10);
  assert.equal(result.quote.changePeriod, 'rolling-24h');
  assert.equal(result.meta.provider, 'binance');
});

test('Unavailable quote endpoint does not replace candle data or invent a change', async () => {
  mock.method(globalThis, 'fetch', async url => {
    if (url.includes('/ticker/')) throw new TypeError('network unavailable');
    return jsonResponse([[1_792_000_000_000, '10', '12', '9', '11', '5.2']]);
  });
  const result = await fetchCandles({ symbol: 'BTCUSDT', limit: 2 });
  assert.equal(result.candles.length, 1);
  assert.equal(result.quote.price, 11);
  assert.equal(result.quote.changePercent, null);
  assert.match(result.meta.warnings.join(' '), /报价端点不可用/);
});

test('Yahoo tries its two hosts once and reports an outage when both fail', async () => {
  const hosts = [];
  mock.method(globalThis, 'fetch', async url => { hosts.push(new URL(url).hostname); throw new TypeError('network unavailable'); });
  await assert.rejects(fetchCandles({ symbol: 'AAPL' }), error =>
    error instanceof MarketDataError && error.code === 'UPSTREAM_UNAVAILABLE' && error.status === 502);
  assert.deepEqual(hosts, ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']);
});

function yahooSample(times) {
  return {chart:{result:[{meta:{symbol:'GOOGL',regularMarketPrice:10,regularMarketTime:times.at(-1)},
    timestamp:times,indicators:{quote:[{open:times.map(()=>9),high:times.map(()=>11),low:times.map(()=>8),
      close:times.map(()=>10),volume:times.map(()=>20)}]}}]}};
}

test('a missing Yahoo quote uses the price and time from the same candle',async()=>{
  const now=Math.floor(Date.now()/1000),times=[now-900,now-600],sample=yahooSample(times);
  Object.assign(sample.chart.result[0].meta,{regularMarketPrice:null,regularMarketTime:now,regularMarketChange:1.2,previousClose:8});
  mock.method(globalThis,'fetch',async()=>jsonResponse(sample));
  const result=await fetchYahoo('GOOGL','5m',2);
  assert.deepEqual(result.quote,{price:10,timestamp:times.at(-1)*1000,previousClose:null,change:null,changePercent:null,volume:null});
});

test('Yahoo clamps scrolling and disk backfills to the remaining intraday retention window', async () => {
  const now=Date.UTC(2026,9,31,16),day=86400000;
  mock.method(Date,'now',()=>now);
  const urls=[];
  mock.method(globalThis,'fetch',async url=>{
    const params=new URL(url).searchParams;
    const start=Number(params.get('period1')),end=Number(params.get('period2'));
    urls.push({start,end});
    return jsonResponse(yahooSample([start+3600,start+7200]));
  });
  for(const [interval,days] of [['1m',30],['5m',60],['15m',60],['30m',60],['1h',730]]) {
    const floor=now-days*day, before=floor+2*day;
    const page=await fetchCandles({symbol:'GOOGL',interval,before,limit:800});
    const {start,end}=urls.at(-1);
    assert.ok(start*1000>floor && start*1000<floor+10*60000);
    assert.equal(end*1000,before);
    assert.equal(page.meta.exhausted,true);
    assert.equal(page.candles.length,2);
    const disk=await fetchHistoryPage({symbol:'GOOGL',interval,before});
    assert.deepEqual(disk.candles,page.candles);
    const count=urls.length;
    await assert.rejects(fetchCandles({symbol:'GOOGL',interval,before:floor,limit:10}),{code:'NO_DATA'});
    assert.equal(urls.length,count);
  }
});

test('Yahoo fails over only on transient errors and identifies the host that served the bars', async () => {
  const urls=[];
  let status=503;
  const now=Math.floor(Date.now()/1000);
  const sample=yahooSample([now-600,now-300]);
  mock.method(globalThis,'fetch',async value=>{
    const url=new URL(value);urls.push(url);
    return url.hostname.startsWith('query1')?new Response(null,{status}):jsonResponse(sample);
  });
  const page=await fetchYahoo('GOOGL','5m',2);
  assert.equal(page.candles.length,2);
  assert.equal(urls[0].pathname+urls[0].search,urls[1].pathname+urls[1].search);
  assert.equal(new URL(page.meta.sourceUrl).hostname,'query2.finance.yahoo.com');
  assert.match(page.meta.warnings.join(' '),/备用端点/);
  for(status of [404,422,429]) {
    urls.length=0;
    await assert.rejects(fetchYahoo('GOOGL','5m',2),error=>error.code==='UPSTREAM_HTTP_ERROR'&&error.details.upstreamStatus===status);
    assert.equal(urls.length,1);
  }
});

test('a transient failure after a valid history page leaves the older cursor retryable',async()=>{
  const now=Math.floor(Date.now()/1000);
  let calls=0;
  mock.method(globalThis,'fetch',async()=>++calls===1?jsonResponse(yahooSample([now-900,now-600])):new Response(null,{status:503}));
  const page=await fetchYahoo('GOOGL','5m',3);
  assert.equal(page.candles.length,2);
  assert.equal(page.meta.exhausted,false);
  assert.equal(page.meta.historyIncomplete,true);
});

test('Unsupported periods and invalid inputs are rejected before network access', async () => {
  const stub = mock.method(globalThis, 'fetch', () => { throw new Error('must not fetch'); });
  await assert.rejects(fetchCandles({ symbol: 'AAPL', interval: '2h' }), { code: 'INVALID_INTERVAL' });
  await assert.rejects(fetchCandles({ symbol: '../secret' }), { code: 'INVALID_SYMBOL' });
  await assert.rejects(fetchCandles({ symbol: 'AAPL', limit: 5001 }), { code: 'INVALID_LIMIT' });
  await assert.rejects(fetchCandles({ symbol: 'AAPL', before: 0 }), { code: 'INVALID_BEFORE' });
  assert.equal(stub.mock.callCount(), 0);
});

test('AAPL 4h follows the regular New York session', async () => {
  const bucket = 4 * 60 * 60 * 1000;
  const aligned = Date.UTC(2026,9,30,13,30);
  const hours = [0, 1, 2, 3, 4].map(index => aligned / 1000 + index * 3600);
  mock.method(globalThis, 'fetch', async url => {
    assert.match(url, /interval=1h/);
    assert.doesNotMatch(url, /interval=4h/);
    return jsonResponse({ chart: { result: [{
      meta: { symbol: 'AAPL', currency: 'USD', exchangeName: 'NMS', exchangeTimezoneName: 'America/New_York', regularMarketPrice: 19, regularMarketTime: hours.at(-1) },
      timestamp: hours,
      indicators: { quote: [{ open: [10, 11, 12, 13, 14], high: [20, 21, 22, 23, 24], low: [5, 5, 5, 5, 5], close: [15, 16, 17, 18, 19], volume: [1, 1, 1, 1, 1] }] },
    }] } });
  });
  const result = await fetchCandles({ symbol: 'AAPL', interval: '4h', limit: 10 });
  assert.equal(result.interval, '4h');
  assert.equal(result.candles.length, 2);
  assert.deepEqual(result.candles[0], { timestamp: aligned, open: 10, high: 23, low: 5, close: 18, volume: 4,closeTime:aligned+bucket-1,closed:true });
  assert.equal(result.candles[1].timestamp, aligned + bucket);
  assert.equal(result.candles[1].open, 14);
  assert.equal(result.candles[1].volume, 1);
  assert.equal(result.meta.aggregation.sourceProvider, 'yahoo');
  assert.equal(result.meta.aggregation.sourceInterval, '1h');
  assert.equal(result.meta.aggregation.timezone, 'America/New_York');
  assert.equal(result.meta.aggregation.alignment, 'us-regular-session-v1');
  assert.equal(result.meta.aggregation.partialBuckets, 1);
  assert.match(result.meta.warnings.join(' '), /Yahoo Finance 公开 1 小时/);
  assert.match(result.meta.warnings.join(' '), /09:30/);
  const history=await fetchHistoryPage({symbol:'AAPL',interval:'4h'});
  assert.deepEqual(history.candles,result.candles);
  assert.equal(history.meta.aggregation.sourceInterval,'1h');
});

test('All-invalid upstream candles result in NO_DATA', async () => {
  mock.method(globalThis, 'fetch', async () => jsonResponse({ chart: { result: [{
    timestamp: [1_792_000_000], indicators: { quote: [{ open: [null], high: [12], low: [9], close: [11], volume: [1] }] },
  }] } }));
  await assert.rejects(fetchCandles({ symbol: 'AAPL' }), { code: 'NO_DATA', status: 404 });
});

test('Yahoo appended weekly quote is not treated as a second candle in the same week', async () => {
  mock.method(globalThis, 'fetch', async () => jsonResponse({ chart: { result: [{
    meta: { regularMarketTime: 1_792_010_168, regularMarketPrice: 12 },
    timestamp: [1_791_172_800, 1_791_777_600, 1_792_010_168],
    indicators: { quote: [{ open: [9, 10, 11], high: [11, 13, 12], low: [8, 9, 10], close: [10, 12, 12], volume: [5, 15, 3] }] },
  }] } }));
  const result = await fetchCandles({ symbol: '^GSPC', interval: '1w', limit: 10 });
  assert.equal(result.candles.length, 2);
  assert.equal(result.candles.at(-1).volume, 15);
  assert.equal(result.quote.timestamp, 1_792_010_168_000);
  assert.match(result.meta.warnings.join(' '), /同周期报价快照/);
});

test('Search merges verified metadata, deduplicates catalog and discloses offline fallback', async () => {
  mock.method(globalThis, 'fetch', async () => jsonResponse({ quotes: [
    { symbol: 'AAPL', shortname: 'Apple', quoteType: 'EQUITY' },
    { symbol: 'XYZ.HK', longname: 'Example listed instrument', quoteType: 'EQUITY', exchDisp: 'HKSE' },
    { symbol: 'UNKNOWN', shortname: 'Unsupported quote type', quoteType: 'NONE' },
  ] }));
  const result = await searchSymbols('aapl');
  assert.equal(result.results.filter(item => item.symbol === 'AAPL').length, 1);
  assert.equal(result.results.find(item => item.symbol === 'XYZ.HK').market, 'hk');
  assert.equal(result.results.some(item => item.symbol === 'UNKNOWN'), false);
  mock.restoreAll();
  mock.method(globalThis, 'fetch', async () => { throw new TypeError('offline'); });
  const offline = await searchSymbols('AAPL');
  assert.deepEqual(offline.results.map(item => item.symbol), ['AAPL', 'BINANCE:AAPLUSDT']);
  assert.match(offline.meta.warnings.join(' '), /本地品种目录/);
  assert.ok(SYMBOL_CATALOG.some(item => item.market === 'futures'));
});

test('Chinese search explains catalog coverage and avoids an unsupported remote query', async () => {
  const stub = mock.method(globalThis, 'fetch', () => { throw new Error('must not fetch'); });
  const result = await searchSymbols('腾讯');
  assert.ok(result.results.some(item => item.symbol === '0700.HK'), 'chinese name matches local catalog');
  assert.match(result.meta.warnings.join(' '), /中文名称检索使用本地目录/);
  assert.equal(stub.mock.callCount(), 0);
});

test('explicit Binance stock perpetual codes retain their venue instead of becoming spot pairs', async () => {
  const stub = mock.method(globalThis, 'fetch', () => { throw new Error('must not fetch'); });
  for (const query of ['BINANCE:TSLAUSDT', 'binance:aaplusdt']) {
    const result = await searchSymbols(query);
    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].symbol, query.toUpperCase());
    assert.equal(result.results[0].market, 'us-binance');
    assert.equal(result.results[0].provider, 'binance-perp');
  }
  assert.equal(stub.mock.callCount(), 0);
});

test('Expanded directory exposes Chinese names, ETF types and every market without network access', async () => {
  const stub = mock.method(globalThis, 'fetch', () => { throw new Error('must not fetch'); });
  for (const [query, symbol] of [['半导体','SMH'],['天然气','NG=F'],['日经','^N225'],['派拓','PANW'],['创科实业','0669.HK']]) {
    assert.ok((await searchSymbols(query)).results.some(item => item.symbol === symbol), query);
  }
  assert.ok(SYMBOL_CATALOG.filter(item => item.type === 'etf').length >= 30);
  assert.equal((await searchSymbols('')).results.length, SYMBOL_CATALOG.length);
  assert.equal(stub.mock.callCount(), 0);
});

test('Numeric and exchange-prefixed codes find canonical symbols even when remote search is offline', async () => {
  mock.method(globalThis, 'fetch', async () => { throw new TypeError('offline'); });
  for (const [query, symbol] of [['700','0700.HK'],['09988.HK','9988.HK'],['NASDAQ:PANW','PANW']]) {
    const result = await searchSymbols(query);
    assert.equal(result.results[0].symbol, symbol, query);
    assert.equal(result.results[0].direct, undefined, 'known metadata stays verified');
  }
});

test('Directory-external codes disclose unverified availability and keep exchange routing', async () => {
  const stub = mock.method(globalThis, 'fetch', async () => { throw new TypeError('offline'); });
  for (const [query, symbol, provider] of [['OKX:BTC-USDC','OKX:BTC-USDC','okx'],['KRAKEN:LINK/EUR','KRAKEN:LINK/EUR','kraken'],['BINANCE:LINKUSDC','LINKUSDC','binance']]) {
    const result = await searchSymbols(query);
    assert.equal(result.results[0].symbol, symbol);
    assert.equal(result.results[0].provider, provider);
    assert.equal(result.results[0].direct, true);
    assert.match(result.meta.warnings.join(' '), /行情源验证/);
  }
  assert.equal(stub.mock.callCount(), 0, 'exchange codes do not go through Yahoo');
  const direct = await searchSymbols('NASDAQ:ZZZZZZ');
  assert.equal(direct.results[0].symbol, 'ZZZZZZ');
  assert.equal(direct.results[0].direct, true);
  assert.deepEqual((await searchSymbols('../../secret')).results, []);
  assert.deepEqual((await searchSymbols('SINA:RB0')).results, []);
  assert.deepEqual((await searchSymbols('TQ:KQ.m@SHFE.rb')).results, []);
});

test('paged history walks every full page and stops on a short page', async () => {
  const calls = [];
  const result = await collectPagedCandles({
    limit: 5,
    pageSize: 2,
    fetchPage: async ({ limit, endTime }) => {
      calls.push({ limit, endTime });
      if (calls.length === 1) return [{ timestamp: 30, close: 3 }, { timestamp: 40, close: 4 }];
      if (calls.length === 2) return [{ timestamp: 10, close: 1 }, { timestamp: 20, close: 2 }];
      return [{ timestamp: 5, close: 1 }];
    },
  });
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map(call => call.limit), [2, 2, 2]);
  assert.deepEqual(calls.map(call => call.endTime), [null, 29, 9]);
  assert.deepEqual(result.rows.map(row => row.timestamp), [5, 10, 20, 30, 40]);
  assert.equal(result.exhausted, true);
  assert.equal(MAX_CANDLE_LIMIT, 5000);
});

test('paged history does not stop at the old fixed page ceilings', async () => {
  let page = 0;
  const result = await collectPagedCandles({
    limit: 5000,
    pageSize: 2,
    fetchPage: async () => {
      page += 1;
      if (page <= 9) {
        const base = 10_000 - page * 2;
        return [{ timestamp: base, close: 1, open: 1, high: 1, low: 1 }, { timestamp: base + 1, close: 1, open: 1, high: 1, low: 1 }];
      }
      return [{ timestamp: 1, close: 1, open: 1, high: 1, low: 1 }];
    },
  });
  assert.ok(result.pages > 8);
  assert.equal(result.exhausted, true);
  assert.equal(result.rows[0].timestamp, 1);
  assert.equal(result.rows.length, 19);
});

test('Binance walks a second kline page when the first public page is full', async () => {
  const hour = 3_600_000;
  const start = 1_700_000_000_000;
  const page = (from, count) => Array.from({ length: count }, (_, index) => {
    const timestamp = from + index * hour;
    return [timestamp, '10', '12', '9', '11', '1', timestamp + hour - 1];
  });
  const urls = [];
  mock.method(globalThis, 'fetch', async url => {
    urls.push(url);
    if (url.includes('/ticker/')) return jsonResponse({ lastPrice: '11', priceChange: '1', priceChangePercent: '1', prevClosePrice: '10', closeTime: start, volume: '1' });
    const endTime = new URL(url).searchParams.get('endTime');
    if (!endTime) return jsonResponse(page(start, 1000));
    assert.equal(Number(endTime), start - 1);
    return jsonResponse(page(start - 500 * hour, 500));
  });
  const result = await fetchCandles({ symbol: 'BTCUSDT', interval: '1h', limit: 1500 });
  assert.equal(urls.filter(url => url.includes('/klines?')).length, 2);
  assert.equal(result.candles.length, 1500);
  assert.equal(result.candles[0].timestamp, start - 500 * hour);
  assert.equal(result.candles.at(-1).timestamp, start + 999 * hour);
});

test('Yahoo walks earlier windows with period bounds instead of a fixed range', async () => {
  const urls = [];
  mock.method(globalThis, 'fetch', async url => {
    urls.push(url);
    return jsonResponse({ chart: { result: [{
      meta: { symbol: 'AAPL', currency: 'USD', exchangeName: 'NMS', regularMarketPrice: 12, regularMarketTime: 1_792_086_400 },
      timestamp: [1_792_000_000, 1_792_086_400],
      indicators: { quote: [{ open: [10, 11], high: [12, 13], low: [9, 10], close: [11, 12], volume: [1, 1] }] },
    }] } });
  });
  await fetchCandles({ symbol: 'AAPL', interval: '1d', limit: 800 });
  const first = new URL(urls[0]);
  const span = Number(first.searchParams.get('period2')) - Number(first.searchParams.get('period1'));
  assert.ok(span > 1000 * 86400 && span < 6 * 365 * 86400);
  const marked = urls.length;
  await fetchCandles({ symbol: 'AAPL', interval: '1d', limit: 1500 });
  const wider = new URL(urls[marked]);
  const widerSpan = Number(wider.searchParams.get('period2')) - Number(wider.searchParams.get('period1'));
  assert.ok(widerSpan > span);
  const older = await fetchCandles({ symbol: 'AAPL', interval: '1d', limit: 1000, before: 1_792_086_400_000 });
  const bounded = urls.map(url => new URL(url)).find(url => url.searchParams.get('period2') === '1792086400');
  assert.ok(bounded);
  assert.deepEqual(older.candles.map(bar => bar.timestamp), [1_792_000_000_000]);
  assert.equal(older.meta.exhausted, true);
});
