import test, { mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fetchCandles } from '../server/market-data.mjs';
import { decodeBinanceEvent } from '../server/market-hub.mjs';
import { averageTradePrice } from '../src/technical-indicators.js';

afterEach(()=>mock.restoreAll());
for(const symbol of ['BTCUSDT','BINANCE:MUUSDT'])test(`${symbol} retains upstream quote-asset turnover without reconstructing it from close`,async()=>{
  mock.method(globalThis,'fetch',async url=>new Response(JSON.stringify(String(url).includes('/klines?')?
    [[1792000000000,'10','12','9','11','2',1792086399999,'20'],[1792086400000,'11','14','10','13','3',1792172799999,'36']]:
    {lastPrice:'13',closeTime:1792090000000}),{status:200}));
  const payload=await fetchCandles({symbol,interval:'1d',limit:2});
  assert.deepEqual(payload.candles.map(bar=>bar.turnover),[20,36]);
  assert.deepEqual(averageTradePrice(payload.candles),[{avp:10},{avp:11.2}]);
});

test('live kline turnover comes from the exchange q field and absence stays missing',()=>{
  const frame={e:'kline',s:'BTCUSDT',E:1792000010000,k:{i:'1m',t:1792000000000,T:1792000059999,o:'10',h:'12',l:'9',c:'11',v:'2',q:'20',x:false}};
  assert.equal(decodeBinanceEvent(frame).candle.turnover,20);
  delete frame.k.q;assert.equal(decodeBinanceEvent(frame).candle.turnover,undefined);
});
