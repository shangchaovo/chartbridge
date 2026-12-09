import test from 'node:test';
import assert from 'node:assert/strict';
import { simulateStrategy,compareStrategies,walkForward,strategySeries,labOptions,STRATEGIES } from '../src/strategy-lab.js';
import { MarketLab,closedSample } from '../server/market-lab.mjs';
const bars=(n=420)=>Array.from({length:n},(_,i)=>{const close=100+i*.03+Math.sin(i/6)*12;return {timestamp:1700000000000+i*86400000,open:close-.25,high:close+1,low:close-1,close,volume:1000+i,closed:true};});
test('all nine strategies and benchmark retain causal, costed trades',()=>{
  const data=bars(),results=compareStrategies(data).results;assert.equal(results.length,10);
  for(const r of results){assert.ok(Number.isFinite(r.metrics.finalEquity));for(const t of r.trades){assert.equal(t.signalTimestamp,data[t.entryBarIndex-1].timestamp);assert.equal(t.entryPrice,data[t.entryBarIndex].open*1.0005);assert.ok(t.exitTimestamp>=t.entryTimestamp);assert.ok(t.entryFee>0);assert.ok(t.exitFee>0);}}
  for(const name of Object.keys(STRATEGIES))assert.ok(results.some(r=>r.strategy===name));
});
test('future data cannot change earlier strategy signals or training choice',()=>{
  const original=bars(),changed=structuredClone(original);
  for(let i=260;i<changed.length;i++){for(const k of ['open','high','low','close'])changed[i][k]*=2;}
  assert.deepEqual(strategySeries(original).slice(0,260),strategySeries(changed).slice(0,260));
  const a=walkForward(original,{trainBars:250,testBars:50}),b=walkForward(changed,{trainBars:250,testBars:50});
  assert.equal(a.windows[0].selected,b.windows[0].selected);assert.equal(a.windows[0].trainingReturn,b.windows[0].trainingReturn);
  for(const w of a.windows){assert.ok(w.trainTo<w.testFrom);if(w.result)assert.ok(w.result.trades.every(t=>t.entryTimestamp>=w.testFrom&&t.exitTimestamp<=w.testTo));}
});
test('same-bar stop/target uses stop, with gap loss filled at open',()=>{
  const b=bars(4);for(const x of b)Object.assign(x,{open:100,high:101,low:99,close:100});b[1].high=120;b[1].low=80;
  const r=simulateStrategy(b,'buy-hold',{stopPct:5,targetPct:5,feeBps:0,slippageBps:0});assert.equal(r.trades[0].exitReason,'stop');assert.equal(r.trades[0].exitPrice,95);
  b[1].high=101;b[1].low=99;Object.assign(b[2],{open:80,high:81,low:79,close:80});const g=simulateStrategy(b,'buy-hold',{stopPct:5,feeBps:0,slippageBps:0});assert.equal(g.trades[0].exitPrice,80);assert.equal(g.trades[0].exitReason,'gap-stop');
});
test('trailing stop never uses the current bar high before its low',()=>{
  const b=bars(4);for(const x of b)Object.assign(x,{open:100,high:101,low:99,close:100});b[1].high=120;b[1].low=99;b[1].close=115;b[2].open=115;b[2].high=116;b[2].low=108;b[2].close=110;
  const r=simulateStrategy(b,'buy-hold',{trailingPct:5,feeBps:0,slippageBps:0});assert.equal(r.trades[0].exitBarIndex,2);assert.equal(r.trades[0].exitPrice,114);
});
test('invalid inputs and unclosed bars cannot silently enter the lab',()=>{
  assert.throws(()=>labOptions({feeBps:-1}));assert.throws(()=>labOptions({fast:50,slow:20}));assert.throws(()=>labOptions({stopPct:Infinity}));
  const b=bars(5);b.at(-1).closed=false;assert.equal(closedSample({candles:b}).bars.length,4);delete b[3].closed;assert.equal(closedSample({candles:b}).bars.length,4);b[2].timestamp=b[1].timestamp;assert.throws(()=>closedSample({candles:b}));
});
test('multi timeframe retains failed periods and does not fabricate consensus',async()=>{
  const service=new MarketLab({candles:async p=>{if(p.get('interval')==='4h')throw new Error('missing history');return {symbol:p.get('symbol'),interval:p.get('interval'),candles:bars(),meta:{provider:'fixture'}};},config:()=>({})});
  const result=await service.run('multi',{symbol:'TSLA',intervals:['1h','4h','1d']});assert.equal(result.partial,true);assert.deepEqual(result.coverage,{available:2,requested:3});assert.equal(result.rows[1].ok,false);assert.equal(result.rows[0].source.provider,'fixture');
  assert.equal((await service.run('multi',{symbol:'TSLA',intervals:['1h','4h','1d']})).cache,'hit');
});
test('worker computes strategy comparison and walk forward through real lab service',async()=>{
  const service=new MarketLab({candles:async p=>({symbol:p.get('symbol'),interval:p.get('interval'),candles:bars(),meta:{provider:'fixture'}}),config:()=>({})});
  const r=await service.run('compare',{symbol:'TSLA'});assert.equal(r.results.length,10);assert.equal(r.data.usedBars,420);
  const w=await service.run('walk-forward',{symbol:'TSLA',trainBars:250,testBars:50});assert.equal(w.windows.length,3);assert.equal(w.unusedBars,20);
});
test('missing news key is explicit; combined analysis keeps usable technical results',async()=>{
  const service=new MarketLab({candles:async p=>({symbol:p.get('symbol'),interval:p.get('interval'),candles:bars(),meta:{}}),config:()=>({})});
  await assert.rejects(service.run('news',{symbols:['TSLA']}),e=>e.code==='NEWS_KEY_REQUIRED');
  const r=await service.run('combined',{symbol:'TSLA'});assert.ok(r.technical);assert.equal(r.news,null);assert.equal(r.partial,true);
});
