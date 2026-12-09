import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { wilderRsi, ema, macd, priceVolumeTrend, energyRatio, averageTradePrice } from '../src/technical-indicators.js';
import { registerChartIndicators } from '../src/chart-indicators.js';
import { runPineScript } from '../src/pine-runtime.js';

// Exercise the actual installed renderer registry, including its parameter/figure regeneration.
const source = await readFile(new URL('../node_modules/klinecharts/dist/index.esm.js', import.meta.url), 'utf8');
const library = await import(`data:text/javascript;base64,${Buffer.from(source + '\nexport { getIndicatorClass };').toString('base64')}`);
registerChartIndicators(library.registerIndicator);
const near = (a, b, message = '') => assert.ok(Math.abs(a - b) < 1e-8, `${message}: ${a} != ${b}`);
const barsFor = values => values.map((close, i) => ({ timestamp: Date.UTC(2025, 0, 1) + i * 86400000,
  open: close, high: close + 1, low: close - 1, close, volume: 1000 + i * 7 }));
async function calculate(name, params, bars) {
  const Constructor = library.getIndicatorClass(name), indicator = new Constructor();
  if (params) indicator.setCalcParams(params);
  assert.equal(await indicator.calcIndicator(bars), true, `${name} calculation succeeds`);
  return indicator;
}

test('RSI uses Wilder smoothing after exactly N close-to-close changes', () => {
  const values = wilderRsi([1, 2, 3, 2, 4, 5, 4, 6], 3);
  assert.deepEqual(values.slice(0, 3), [null, null, null]);
  near(values[3], 200 / 3); near(values[4], 250 / 3);
  near(values[5], 2900 / 33);
});

test('a six-bar rising window never makes RSI crash to zero as the last loss exits', async () => {
  const bars = barsFor([10, 9, 8, 9, 10, 11, 12, 13, 14, 15]);
  const result = (await calculate('RSI', [6], bars)).result;
  assert.deepEqual(result.slice(0, 6), Array.from({ length: 6 }, () => ({})));
  near(result[6].rsi1, 200 / 3);
  near(result[7].rsi1, 650 / 9);
  near(result[8].rsi1, 2075 / 27);
  assert.ok(result.slice(6).every((point, i, rows) => i === 0 || point.rsi1 >= rows[i - 1].rsi1));
});

for (const [name, values, expected] of [
  ['all gains', [1, 2, 3, 4, 5, 6, 7, 8], 100],
  ['all losses', [9, 8, 7, 6, 5, 4, 3, 2], 0],
  ['flat, Pine study convention', Array(8).fill(10), 100],
]) {
  test(`RSI boundary: ${name}`, async () => {
    const indicator = await calculate('RSI', [3], barsFor(values));
    assert.deepEqual(indicator.result.slice(0, 3), [{}, {}, {}]);
    assert.ok(indicator.result.slice(3).every(row => row.rsi1 === expected));
    assert.equal(indicator.minValue, 0); assert.equal(indicator.maxValue, 100);
  });
}

test('multiple RSI periods retain their own warmup, keys, bar indices and input data', async () => {
  const bars = barsFor([10, 9, 8, 9, 10, 11, 12, 13, 14, 15]), copy = structuredClone(bars);
  const result = (await calculate('RSI', [1, 3, 6], bars)).result;
  assert.equal(result.length, bars.length);
  assert.equal(result[1].rsi1, 0); assert.equal(result[3].rsi1, 100);
  assert.equal(result[2].rsi2, undefined); near(result[3].rsi2, 100 / 3);
  assert.equal(result[5].rsi3, undefined); near(result[6].rsi3, 200 / 3);
  assert.deepEqual(bars, copy);
});

test('updating the current bar recalculates from history without accumulating ticks or using future bars', async () => {
  const values = Array.from({ length: 100 }, (_, i) => 100 + i / 4 + Math.sin(i / 4) * 8);
  const history = barsFor(values), full = (await calculate('RSI', [6, 14], history)).result;
  const prefix = await calculate('RSI', [6, 14], history.slice(0, 70));
  assert.deepEqual(prefix.result, full.slice(0, 70));
  const last = history.at(-1);
  for (const close of [last.close + 3, last.close - 3, last.close]) {
    const current = [...history.slice(0, -1), { ...last, close, high: close + 1, low: close - 1 }];
    await prefix.calcIndicator(current);
  }
  assert.deepEqual(prefix.result, full);
});

test('invalid period and missing-data gaps cannot produce a plausible zero RSI', () => {
  for (const period of [0, -1, 1.5, NaN, Infinity]) assert.throws(() => wilderRsi([1, 2, 3], period), RangeError);
  assert.deepEqual(wilderRsi([1, 2, null, 3, 4, 5], 2), [null, null, null, null, null, 100]);
});

test('MACD uses difference minus signal once and waits for the complete signal warmup', async () => {
  const values = [1, 2, 4, 3, 6, 8, 5, 7];
  const result = (await calculate('MACD', [2, 3, 2], barsFor(values))).result;
  assert.deepEqual(result.slice(0, 2), [{}, {}]);
  near(result[2].dif, 5 / 6); assert.equal(result[2].dea, undefined);
  near(result[3].dif, 7 / 18); near(result[3].dea, 11 / 18); near(result[3].macd, -2 / 9);
  for (const row of result.slice(3)) near(row.macd, row.dif - row.dea);
});

test('chart RSI / MACD / MA / EMA / BOLL / VOL / PVT / CR agree bar by bar with the independent Pine engine', async () => {
  const bars = barsFor(Array.from({ length: 160 }, (_, i) => 100 + i / 5 + Math.sin(i / 4) * 8 + Math.cos(i / 7) * 3));
  const pine = await runPineScript({ symbol: 'TEST', interval: '1d', candles: bars, code: `//@version=6
indicator("Indicator parity")
plot(ta.rsi(close, 6), "RSI6")
plot(ta.rsi(close, 14), "RSI14")
plot(ta.sma(close, 20), "MA")
plot(ta.ema(close, 12), "EMA")
[dif, dea, hist] = ta.macd(close, 12, 26, 9)
plot(dif, "DIF")
plot(dea, "DEA")
plot(hist, "HIST")
[basis, upper, lower] = ta.bb(close, 20, 2)
plot(basis, "MID")
plot(upper, "UP")
plot(lower, "DN")
plot(volume, "VOL")
plot(ta.sma(volume, 5), "VOLMA")
plot(ta.pvt, "PVT")
midpoint=(high[1]+low[1])/2
cr=100*math.sum(math.max(high-midpoint,0),26)/math.sum(math.max(midpoint-low,0),26)
plot(cr,"CR")
plot(ta.sma(cr,10)[5],"CRMA1")
plot(ta.sma(cr,20)[9],"CRMA2")` });
  assert.equal(pine.ok, true, JSON.stringify(pine.error));
  const expected = Object.fromEntries(pine.plots.map(plot => [plot.title, plot.data]));
  const cases = [ ['RSI', [6, 14], { rsi1: 'RSI6', rsi2: 'RSI14' }],
    ['MA', [20], { ma1: 'MA' }], ['EMA', [12], { ema1: 'EMA' }],
    ['MACD', [12, 26, 9], { dif: 'DIF', dea: 'DEA', macd: 'HIST' }],
    ['BOLL', [20, 2], { mid: 'MID', up: 'UP', dn: 'DN' }], ['VOL', [5], { volume: 'VOL', ma1: 'VOLMA' }],
    ['PVT', [], { pvt: 'PVT' }], ['CR', [26, 10, 20, 40, 60], { cr: 'CR', ma1: 'CRMA1', ma2: 'CRMA2' }] ];
  for (const [name, params, keys] of cases) {
    const indicator = await calculate(name, params, bars);
    for (const [key, title] of Object.entries(keys)) for (let i = 0; i < bars.length; i++) {
      const actual = indicator.result[i][key], point = expected[title][i];
      assert.equal(point.time, bars[i].timestamp);
      if (point.value === null) assert.equal(actual, undefined, `${name}.${key} warmup at ${i}`);
      else near(actual, point.value, `${name}.${key} at ${i}`);
    }
  }
});

test('PVT weights price returns by volume; doubling volume doubles the series', () => {
  const bars=barsFor([10,12,9]).map((bar,i)=>({...bar,volume:[100,200,300][i]}));
  assert.deepEqual(priceVolumeTrend(bars),[{pvt:0},{pvt:40},{pvt:-35}]);
  assert.deepEqual(priceVolumeTrend(bars.map(bar=>({...bar,volume:bar.volume*2}))),[{pvt:0},{pvt:80},{pvt:-70}]);
});

test('CR accumulates the full window against the previous high/low midpoint', () => {
  const bars=[{high:11,low:9},{high:14,low:10},{high:13,low:8},{high:12,low:9}];
  const result=energyRatio(bars,[2,2]);
  assert.deepEqual(result.slice(0,2),[{},{}]);near(result[2].cr,125);near(result[3].cr,100*2.5/5.5);
  assert.ok(energyRatio([{high:10,low:10},{high:12,low:11},{high:14,low:13}],[2]).every(row=>row.cr===undefined));
});

test('AVP uses actual turnover and never fabricates zero prices or close-times-volume estimates', async () => {
  const bars=barsFor([11,13]).map((bar,i)=>({...bar,volume:[2,3][i],turnover:[20,36][i]}));
  assert.deepEqual(averageTradePrice(bars),[{avp:10},{avp:11.2}]);
  assert.deepEqual((await calculate('AVP',null,barsFor([10,11,12]))).result,[{},{},{}]);
  assert.deepEqual(averageTradePrice([bars[0],{...bars[1],turnover:undefined},bars[1]]),[{avp:10},{},{}]);
});

test('shared calculation handles empty series and one-period EMA / MACD', () => {
  assert.deepEqual(wilderRsi([], 6), []); assert.deepEqual(macd([]), []);
  assert.deepEqual(ema([1, 3, 2], 1), [1, 3, 2]);
  assert.deepEqual(macd([1, 3, 2], 1, 1, 1), Array.from({ length: 3 }, () => ({ dif: 0, dea: 0, macd: 0 })));
});

test('incremental RSI and MACD match full O(N) calculation across live ticks and single-bar appends', async () => {
  const baseValues = Array.from({ length: 400 }, (_, i) => 100 + Math.sin(i / 5) * 12 + i * 0.05);
  const fullBars = barsFor(baseValues);

  for (const [name, params] of [['RSI', [6, 14]], ['MACD', [12, 26, 9]]]) {
    const Ctor = library.getIndicatorClass(name);
    const inc = new Ctor();
    inc.setCalcParams(params);
    // Initial prefix of 398 bars
    const cur = fullBars.slice(0, 398).map(b => ({ ...b }));
    await inc.calcIndicator(cur);
    // Multiple live ticks on bar 397 (must NOT accumulate drift!)
    for (const delta of [4, -6, 2.5, 0]) {
      cur[cur.length - 1] = { ...fullBars[397], close: fullBars[397].close + delta };
      await inc.calcIndicator(cur);
    }
    // Append bar 398, tick it, then append bar 399
    cur.push({ ...fullBars[398], close: fullBars[398].close + 5 });
    await inc.calcIndicator(cur);
    cur[cur.length - 1] = { ...fullBars[398] };
    await inc.calcIndicator(cur);
    cur.push({ ...fullBars[399] });
    await inc.calcIndicator(cur);

    const fresh = await calculate(name, params, fullBars);
    assert.equal(inc.result.length, fresh.result.length);
    for (let i = 0; i < fullBars.length; i++) {
      assert.deepEqual(Object.keys(inc.result[i]).sort(), Object.keys(fresh.result[i]).sort());
      for (const k of Object.keys(fresh.result[i])) {
        near(inc.result[i][k], fresh.result[i][k], `${name}.${k}[${i}]`);
      }
    }
  }
});
