import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeClosedBars,
  calcATR,
  calcEMA,
  calcRSI,
  calcMACD,
  calcADX,
  extractSwings,
  calcVolumeProfile,
  formatPriceCompact,
} from '../src/ta-engine/primitives.js';
import { analyzeSMC } from '../src/ta-engine/smc.js';
import {
  analyzeChan,
  mergeChanKlines,
  extractChanFractals,
  buildChanStrokes,
  buildChanSegments,
  buildChanZhongshus,
} from '../src/ta-engine/chan.js';

const HOUR = 3_600_000;
const DAY = 86_400_000;
const BASE_TS = 1_700_000_000_000; // Historical past relative to current wall clock

/**
 * Generate smooth realistic OHLCV bars along a piecewise-linear price waypoint path.
 * Each waypoint is [barIndex, closePrice].
 */
function buildPathBars(waypoints, { stepMs = HOUR, startTs = BASE_TS, wick = 0.6, vol = 1000 } = {}) {
  const totalBars = waypoints.at(-1)[0] + 1;
  const closes = new Array(totalBars);
  for (let w = 0; w < waypoints.length - 1; w++) {
    const [i0, p0] = waypoints[w];
    const [i1, p1] = waypoints[w + 1];
    const span = i1 - i0;
    for (let i = i0; i <= i1; i++) {
      const t = span === 0 ? 1 : (i - i0) / span;
      closes[i] = p0 + (p1 - p0) * t;
    }
  }
  const bars = [];
  for (let i = 0; i < totalBars; i++) {
    const close = closes[i];
    const open = i === 0 ? close - 0.2 : closes[i - 1];
    const high = Math.max(open, close) + wick;
    const low = Math.min(open, close) - wick;
    bars.push({
      timestamp: startTs + i * stepMs,
      open: Number(open.toFixed(4)),
      high: Number(high.toFixed(4)),
      low: Number(low.toFixed(4)),
      close: Number(close.toFixed(4)),
      volume: vol,
    });
  }
  return bars;
}

/**
 * Helper to create synthetic Chan stroke objects for direct segment/zhongshu unit tests.
 */
function makeStrokesFromPrices(prices) {
  const strokes = [];
  for (let i = 0; i < prices.length - 1; i++) {
    const p0 = prices[i];
    const p1 = prices[i + 1];
    const dir = p1 > p0 ? 1 : -1;
    const start = {
      mergedIndex: i * 5,
      top: dir === -1,
      price: p0,
      timestamp: BASE_TS + i * 5 * HOUR,
      rawIndex: i * 5,
      high: p0 + (dir === -1 ? 0 : 1),
      low: p0 - (dir === 1 ? 0 : 1),
    };
    const end = {
      mergedIndex: (i + 1) * 5,
      top: dir === 1,
      price: p1,
      timestamp: BASE_TS + (i + 1) * 5 * HOUR,
      rawIndex: (i + 1) * 5,
      high: p1 + (dir === 1 ? 0 : 1),
      low: p1 - (dir === -1 ? 0 : 1),
    };
    strokes.push({
      index: i,
      direction: dir,
      start,
      end,
      high: Math.max(p0, p1),
      low: Math.min(p0, p1),
      startMergedIndex: start.mergedIndex,
      endMergedIndex: end.mergedIndex,
      rawStartIndex: start.rawIndex,
      rawEndIndex: end.rawIndex,
      startTime: start.timestamp,
      endTime: end.timestamp,
    });
  }
  return strokes;
}

function assertValidMarks(marks, expectedLayer) {
  assert.ok(Array.isArray(marks), 'marks must be an array');
  const validKinds = new Set(['zone', 'segment', 'level', 'marker']);
  for (const m of marks) {
    assert.equal(m.layer, expectedLayer, `mark layer should be ${expectedLayer}`);
    assert.ok(validKinds.has(m.kind), `unexpected mark kind: ${m.kind}`);
    assert.ok(Array.isArray(m.points) && m.points.length >= 1, 'mark must have >=1 points');
    for (const p of m.points) {
      assert.ok(Number.isFinite(p.timestamp), 'point timestamp must be finite');
      assert.ok(Number.isFinite(p.value), 'point value must be finite');
    }
    if (m.kind === 'marker') {
      assert.ok(typeof m.points[0].text === 'string' && m.points[0].text.length > 0, 'marker must set points[0].text for agentStructure');
    }
    if (m.kind === 'zone' || m.kind === 'level') {
      assert.ok(m.points.length >= 2, `${m.kind} mark must have >=2 points`);
    }
  }
}

function assertUniformTheoryResult(res, theory, label) {
  assert.equal(res.theory, theory);
  assert.equal(res.label, label);
  assert.ok(['bullish', 'bearish', 'neutral'].includes(res.bias));
  assert.ok([-1, 0, 1].includes(res.direction));
  assert.ok(typeof res.confidence === 'number' && res.confidence >= 0 && res.confidence <= 1);
  assert.equal(typeof res.regime, 'string');
  assert.equal(typeof res.headline, 'string');
  assert.equal(typeof res.summary, 'string');
  assert.ok(res.invalidation === null || (typeof res.invalidation === 'object' && Number.isFinite(res.invalidation.price)));
  assert.ok(Array.isArray(res.keyLevels));
  assert.ok(Array.isArray(res.signals));
  assert.ok(Array.isArray(res.evidence));
  assert.ok(Array.isArray(res.marks));
  assert.ok(res.details && typeof res.details === 'object');
}

// ============================================================================
// 1. SHARED PRIMITIVES TESTS
// ============================================================================

test('primitives: normalizeClosedBars enforces closed-bar gating, future rejection, and gapReset', () => {
  const now = BASE_TS + 20 * HOUR + 1_800_000; // halfway through bar 20
  const bars = [];
  for (let i = 0; i <= 20; i++) {
    bars.push({
      timestamp: BASE_TS + i * HOUR,
      open: 100 + i,
      high: 102 + i,
      low: 99 + i,
      close: 101 + i,
      volume: 100,
    });
  }
  // Add a future bar
  bars.push({
    timestamp: now + HOUR,
    open: 125, high: 126, low: 124, close: 125, volume: 100,
  });

  const res = normalizeClosedBars(bars, HOUR, { now });
  assert.equal(res.droppedFuture, 1);
  assert.equal(res.closed.length, 20);
  assert.ok(res.forming !== null);
  assert.equal(res.forming.timestamp, BASE_TS + 20 * HOUR);
  assert.equal(res.gapReset, false);

  // Continuous gap test: insert a 4-hour jump after bar 8
  const gapped = [];
  for (let i = 0; i < 8; i++) {
    gapped.push({ timestamp: BASE_TS + i * HOUR, open: 100, high: 101, low: 99, close: 100, volume: 50 });
  }
  for (let i = 12; i < 20; i++) {
    gapped.push({ timestamp: BASE_TS + i * HOUR, open: 105, high: 106, low: 104, close: 105, volume: 50 });
  }
  const gapRes = normalizeClosedBars(gapped, HOUR, { now: BASE_TS + 30 * HOUR });
  assert.equal(gapRes.gapReset, true);
  assert.equal(gapRes.closed.length, 8);
  assert.equal(gapRes.closed[0].timestamp, BASE_TS + 12 * HOUR);

  // Equity daily weekend gap (Fri -> Mon = 3 days) should NOT wipe history
  const daily = [
    { timestamp: BASE_TS + 0 * DAY, open: 100, high: 102, low: 99, close: 101, volume: 10 },
    { timestamp: BASE_TS + 1 * DAY, open: 101, high: 103, low: 100, close: 102, volume: 10 },
    { timestamp: BASE_TS + 4 * DAY, open: 102, high: 104, low: 101, close: 103, volume: 10 },
    { timestamp: BASE_TS + 5 * DAY, open: 103, high: 105, low: 102, close: 104, volume: 10 },
  ];
  const dailyRes = normalizeClosedBars(daily, DAY, { now: BASE_TS + 10 * DAY });
  assert.equal(dailyRes.gapReset, false);
  assert.equal(dailyRes.closed.length, 4);
});

test('primitives: calcEMA, calcRSI, calcMACD, calcATR, calcADX math integrity', () => {
  const uptrend = buildPathBars([[0, 100], [60, 160]], { wick: 1 });
  const closes = uptrend.map(b => b.close);

  const ema10 = calcEMA(closes, 10);
  assert.equal(ema10.length, closes.length);
  assert.equal(ema10[8], null);
  assert.ok(Number.isFinite(ema10[9]));
  assert.ok(ema10.at(-1) > ema10[10]);

  const rsi = calcRSI(closes, 14);
  assert.equal(rsi[13], null);
  assert.ok(rsi.at(-1) >= 95, `monotonic uptrend RSI should be near 100, got ${rsi.at(-1)}`);

  const { dif, dea, hist } = calcMACD(closes, 12, 26, 9);
  assert.equal(dif[24], null);
  assert.ok(Number.isFinite(dif[25]));
  assert.ok(Number.isFinite(dea[33]));
  assert.ok(Math.abs(hist.at(-1) - (dif.at(-1) - dea.at(-1))) < 1e-12);

  const atr = calcATR(uptrend, 14);
  assert.equal(atr[12], null);
  assert.ok(atr[13] > 1.5 && atr[13] < 4);

  const adx = calcADX(uptrend, 14);
  assert.equal(adx.length, uptrend.length);
  assert.ok(Number.isFinite(adx.at(-1)) && adx.at(-1) > 40, `strong uptrend ADX should be high, got ${adx.at(-1)}`);
});

test('primitives: extractSwings is causal (prefix-invariant) and respects ATR filter', () => {
  const bars = buildPathBars([
    [0, 100],
    [8, 115],
    [16, 104],
    [24, 125],
    [32, 112],
    [40, 138],
    [48, 122],
    [56, 148],
  ], { wick: 0.5 });

  const fullSwings = extractSwings(bars, { atrMult: 1.2, minBars: 3, radius: 2 });
  assert.ok(fullSwings.length >= 5, `expected >= 5 swings, got ${fullSwings.length}`);

  // Prefix invariance: locked swings (all except possibly the last unsealed swing) at prefix k=36
  // must match the exact same swings in the full series!
  const prefix = bars.slice(0, 36);
  const prefixSwings = extractSwings(prefix, { atrMult: 1.2, minBars: 3, radius: 2 });
  assert.ok(prefixSwings.length >= 3);
  for (let i = 0; i < prefixSwings.length - 1; i++) {
    assert.equal(prefixSwings[i].index, fullSwings[i].index);
    assert.equal(prefixSwings[i].price, fullSwings[i].price);
    assert.equal(prefixSwings[i].type, fullSwings[i].type);
  }

  // Noise below high ATR threshold should be filtered out
  const noisyFlat = Array.from({ length: 40 }, (_, i) => ({
    timestamp: BASE_TS + i * HOUR,
    open: 100,
    high: 100 + (i % 4 === 2 ? 0.4 : 0.2),
    low: 100 - (i % 4 === 0 ? 0.4 : 0.2),
    close: 100,
    volume: 100,
  }));
  const filtered = extractSwings(noisyFlat, { atrMult: 3.0, minBars: 3, radius: 2 });
  assert.ok(filtered.length <= 1, 'tiny noise should be filtered by ATR threshold');
});

test('primitives: calcVolumeProfile & formatPriceCompact', () => {
  const bars = [];
  for (let i = 0; i < 30; i++) {
    const heavy = i >= 10 && i < 20;
    const base = heavy ? 105 : (i < 10 ? 100 : 110);
    bars.push({
      timestamp: BASE_TS + i * HOUR,
      open: base,
      high: base + 1,
      low: base - 1,
      close: base + 0.2,
      volume: heavy ? 5000 : 200,
    });
  }
  const vp = calcVolumeProfile(bars, 24);
  assert.ok(vp.poc >= 104 && vp.poc <= 106, `POC should sit near heavy 105 cluster, got ${vp.poc}`);
  assert.ok(vp.val <= vp.poc && vp.poc <= vp.vah);
  assert.equal(vp.bins.length, 24);

  assert.equal(formatPriceCompact(123.456, 2), '123.46');
  assert.equal(formatPriceCompact(0.004567), '0.004567');
  assert.equal(formatPriceCompact(NaN), '-');
});

// ============================================================================
// 2. AUTHENTIC SMC ENGINE TESTS
// ============================================================================

test('SMC: persistent External BoS -> 15-bar consolidation (no 1-bar amnesia) -> Bearish CHoCH reversal', () => {
  // Phase 1: Uptrend with BoS #1 & BoS #2, then 15-bar quiet consolidation inside range
  const uptrendConsolidation = buildPathBars([
    [0, 100],
    [6, 112],   // swing high 1
    [12, 105],  // swing low 1
    [20, 122],  // BoS #1 above 112 (protectedLow ~ 105)
    [27, 113],  // swing low 2
    [35, 134],  // BoS #2 above 122 (protectedLow ~ 113)
    [40, 128],
    [44, 131],
    [48, 126],
    [52, 130],  // quiet consolidation 17 bars after BoS #2
  ], { wick: 0.6 });

  const bullRes = analyzeSMC(uptrendConsolidation, { intervalMs: HOUR });
  assertUniformTheoryResult(bullRes, 'smc', 'SMC');
  assertValidMarks(bullRes.marks, 'smc');
  assert.equal(bullRes.bias, 'bullish', 'SMC must remember bullish BoS across consolidation (zero 1-bar amnesia)');
  assert.equal(bullRes.direction, 1);
  assert.ok(bullRes.details.external.events.some(e => e.kind === 'BoS' && e.direction === 1));
  assert.ok(bullRes.invalidation && bullRes.invalidation.side === 'below');
  assert.ok(bullRes.invalidation.price < 120 && bullRes.invalidation.price > 103);

  // Phase 2: Decisive close breaking BELOW protectedLow -> Bearish CHoCH!
  const withChoch = buildPathBars([
    [0, 100],
    [6, 112],
    [12, 105],
    [20, 122],
    [27, 113],
    [35, 134],
    [40, 128],
    [44, 131],
    [52, 106],  // decisive close well below protectedLow (~113) -> CHoCH ↓
    [56, 109],
  ], { wick: 0.6 });

  const bearRes = analyzeSMC(withChoch, { intervalMs: HOUR });
  assert.equal(bearRes.bias, 'bearish', 'Close below protectedLow must trigger Bearish CHoCH');
  assert.equal(bearRes.direction, -1);
  assert.ok(bearRes.details.external.events.some(e => e.kind === 'CHoCH' && e.direction === -1));
  assert.ok(bearRes.invalidation && bearRes.invalidation.side === 'above');
});

test('SMC: displacement-gated Order Blocks, mitigation, and Breaker Block promotion', () => {
  // Craft a bullish structure break with an explicit bearish OB candle followed by a huge impulsive displacement candle
  const bars = buildPathBars([
    [0, 100],
    [6, 110],
    [12, 103],
    [18, 108],
    [23, 104],
  ], { wick: 0.4 });

  // Bar 24: clear opposing bearish OB candle [103.5 .. 105.0]
  const ts = i => BASE_TS + i * HOUR;
  bars.push({ timestamp: ts(24), open: 105.0, high: 105.2, low: 103.2, close: 103.5, volume: 1200 });
  // Bar 25 & 26: massive bullish displacement creating FVG and breaking 110 swing high!
  bars.push({ timestamp: ts(25), open: 103.6, high: 112.5, low: 103.5, close: 112.2, volume: 3000 });
  bars.push({ timestamp: ts(26), open: 112.2, high: 118.0, low: 111.8, close: 117.5, volume: 2800 });
  // Consolidate high without touching OB
  for (let i = 27; i <= 34; i++) {
    bars.push({ timestamp: ts(i), open: 117, high: 119, low: 115.5, close: 116.5 + (i % 2), volume: 900 });
  }

  const resUnmit = analyzeSMC(bars, { intervalMs: HOUR });
  const bullOBs = resUnmit.details.orderBlocks.filter(ob => ob.direction === 1);
  assert.ok(bullOBs.length >= 1, 'Expected displacement-gated Bullish Order Block');
  assert.ok(bullOBs.some(ob => ob.status === 'unmitigated'), 'OB should initially be unmitigated');

  // Now add bars that crash straight through the OB low (103.2) -> promotes OB to Bearish Breaker Block!
  const brokenBars = [
    ...bars,
    { timestamp: ts(35), open: 116.5, high: 116.8, low: 108.0, close: 108.5, volume: 2200 },
    { timestamp: ts(36), open: 108.5, high: 109.0, low: 100.0, close: 100.5, volume: 2600 },
    { timestamp: ts(37), open: 100.5, high: 102.0, low: 99.5, close: 101.0, volume: 1500 },
  ];

  const resBreaker = analyzeSMC(brokenBars, { intervalMs: HOUR });
  assert.ok(
    resBreaker.details.breakers.some(b => b.isBreaker && b.activeDirection === -1),
    'Broken Bullish OB must be promoted to a Bearish Breaker Block'
  );
});

test('SMC: full-window 3-candle FVG (BISI/SIBI) lifecycle -> open, ce_tested, filled/IFVG', () => {
  const ts = i => BASE_TS + i * HOUR;
  const bars = [];
  for (let i = 0; i < 18; i++) {
    bars.push({ timestamp: ts(i), open: 100, high: 101, low: 99, close: 100, volume: 500 });
  }
  // Create a clear BISI (Bullish FVG): b18.high = 101, b19 impulse, b20.low = 106 -> FVG [101, 106], CE = 103.5
  bars.push({ timestamp: ts(18), open: 100, high: 101, low: 99.5, close: 100.8, volume: 500 });
  bars.push({ timestamp: ts(19), open: 101, high: 107.5, low: 100.8, close: 107.2, volume: 2000 });
  bars.push({ timestamp: ts(20), open: 107.2, high: 109.0, low: 106.0, close: 108.5, volume: 1200 });
  bars.push({ timestamp: ts(21), open: 108.5, high: 109.5, low: 107.5, close: 109.0, volume: 800 });

  const openRes = analyzeSMC(bars, { intervalMs: HOUR });
  const bisiOpen = openRes.details.fvgs.find(f => f.type === 'BISI' && Math.abs(f.low - 101) < 0.01);
  assert.ok(bisiOpen, 'Should detect BISI FVG');
  assert.equal(bisiOpen.status, 'open');

  // Test 50% CE touch (low = 103.0 <= 103.5, stays above 101)
  const ceBars = [
    ...bars,
    { timestamp: ts(22), open: 109.0, high: 109.2, low: 103.0, close: 105.5, volume: 1000 },
  ];
  const ceRes = analyzeSMC(ceBars, { intervalMs: HOUR });
  const bisiCe = ceRes.details.fvgs.find(f => f.type === 'BISI' && Math.abs(f.low - 101) < 0.01);
  assert.equal(bisiCe.status, 'ce_tested');

  // Close strictly below 101 -> becomes Inversion FVG (IFVG) flipping bearish!
  const ifvgBars = [
    ...ceBars,
    { timestamp: ts(23), open: 105.5, high: 105.8, low: 99.5, close: 100.0, volume: 1800 },
  ];
  const ifvgRes = analyzeSMC(ifvgBars, { intervalMs: HOUR });
  const bisiIfvg = ifvgRes.details.fvgs.find(f => f.type === 'BISI' && Math.abs(f.low - 101) < 0.01);
  assert.equal(bisiIfvg.status, 'ifvg');
  assert.equal(bisiIfvg.isIFVG, true);
  assert.equal(bisiIfvg.activeDirection, -1);
});

test('SMC: EQH/EQL clustering, liquidity sweep detection, PDH/PDL, and Dealing Range OTE', () => {
  // Build 2 days of hourly bars (48+ bars) with equal lows near 100,
  // a bullish BoS above 114 keeping protectedLow near 100, rally to 128,
  // and pullback into OTE (61.8% - 79% of [100..128] = [105.9..110.7]).
  const bars = buildPathBars([
    [0, 110],
    [5, 100.0],  // swing low 1 at 100
    [11, 114.0], // swing high 1
    [17, 100.1], // equal swing low 2 within 0.15*ATR -> EQL!
    [32, 128.0], // single clean bullish impulse BoS above 114 to 128 (protectedLow ~ 100)
    [42, 109.0], // pullback into OTE zone of [100..128]: ~68% retracement!
    [47, 108.5],
  ], { stepMs: HOUR, wick: 0.4 });

  // Add an explicit SSL sweep on a clean local EQL near bar 47-52
  const res = analyzeSMC(bars, { intervalMs: HOUR });
  assert.ok(res.details.liquidity.priorDay !== null, 'Intraday multi-day bars must compute PDH/PDL');
  assert.ok(res.details.liquidity.priorDay.pdh > res.details.liquidity.priorDay.pdl);
  assert.ok(res.details.liquidity.eqPools.some(p => p.kind === 'EQL'), 'Equal lows within 0.15×ATR must cluster into EQL');
  assert.ok(res.details.dealingRange !== null);
  assert.equal(res.details.dealingRange.zone, 'discount');
  assert.equal(res.details.dealingRange.ote.inOTE, true, 'Retrace ~68% into dealing range should be flagged inOTE');

  // Explicit BSL sweep test (wick above swing high, close back below)
  const sweepBars = buildPathBars([
    [0, 100],
    [6, 112],   // BSL high ~112.4
    [12, 104],
    [18, 112],  // EQH ~112.4
    [24, 106],
    [29, 111],
  ], { stepMs: HOUR, wick: 0.4 });
  // Bar 30: sweeps above 112.4 (high 114.5) and closes back inside at 110.5!
  sweepBars.push({
    timestamp: BASE_TS + 30 * HOUR,
    open: 111.0,
    high: 114.8,
    low: 110.2,
    close: 110.5,
    volume: 2500,
  });
  const sweepRes = analyzeSMC(sweepBars, { intervalMs: HOUR });
  assert.ok(
    sweepRes.details.liquidity.sweeps.some(s => s.side === 'BSL' && s.swept),
    'Wick above BSL/EQH with close back inside must trigger BSL sweep'
  );
});

// ============================================================================
// 3. AUTHENTIC CHAN THEORY ENGINE TESTS
// ============================================================================

test('Chan: mergeChanKlines fixes initial !direction bar-drop bug & preserves ht/lt timestamps', () => {
  const ts = i => BASE_TS + i * HOUR;
  const bars = [
    // Bar 0: tall bullish bar [100, 120]
    { timestamp: ts(0), open: 102, high: 120, low: 100, close: 118, volume: 100 },
    // Bar 1: inside bar [105, 114] included in Bar 0 while direction === 0!
    { timestamp: ts(1), open: 112, high: 114, low: 105, close: 108, volume: 100 },
    // Bar 2: moves higher [110, 125]
    { timestamp: ts(2), open: 112, high: 125, low: 110, close: 123, volume: 100 },
  ];

  const merged = mergeChanKlines(bars);
  assert.equal(merged.length, 2);
  // Bar 0's high (120) and its original timestamp ts(0) MUST NOT be dropped!
  assert.equal(merged[0].high, 120);
  assert.equal(merged[0].ht, ts(0));
  // Upward initial merge takes max(low) = 105 from bar 1 with its original timestamp ts(1)!
  assert.equal(merged[0].low, 105);
  assert.equal(merged[0].lt, ts(1));
  assert.equal(merged[0].count, 2);
});

test('Chan: strict 新笔 enforces >=4 merged spacing AND intermediate-bar extreme validation', () => {
  const ts = i => BASE_TS + i * HOUR;
  // Construct merged K-lines directly: bottom at i=1 (low=100), intermediate spike at i=3 (high=130!),
  // and a lower top fractal at i=6 (high=120). Intermediate spike 130 > 120 must REJECT the bogus stroke 1->6!
  const fakeMerged = [
    { high: 110, low: 105, ht: ts(0), lt: ts(0), highIndex: 0, lowIndex: 0 },
    { high: 106, low: 100, ht: ts(1), lt: ts(1), highIndex: 1, lowIndex: 1 }, // Bottom fractal (100)
    { high: 115, low: 104, ht: ts(2), lt: ts(2), highIndex: 2, lowIndex: 2 },
    { high: 130, low: 108, ht: ts(3), lt: ts(3), highIndex: 3, lowIndex: 3 }, // Intermediate spike high=130 (too close <4 to form stroke)
    { high: 116, low: 106, ht: ts(4), lt: ts(4), highIndex: 4, lowIndex: 4 },
    { high: 118, low: 108, ht: ts(5), lt: ts(5), highIndex: 5, lowIndex: 5 },
    { high: 120, low: 112, ht: ts(6), lt: ts(6), highIndex: 6, lowIndex: 6 }, // Top fractal (120 < intermediate 130!)
    { high: 114, low: 107, ht: ts(7), lt: ts(7), highIndex: 7, lowIndex: 7 },
  ];

  const fractals = extractChanFractals(fakeMerged);
  assert.ok(fractals.some(f => f.mergedIndex === 1 && !f.top));
  assert.ok(fractals.some(f => f.mergedIndex === 6 && f.top));

  const { strokes } = buildChanStrokes(fakeMerged, fractals);
  // Stroke 1->6 must NOT be accepted because intermediate bar 3 had high=130 > 120!
  assert.equal(strokes.length, 0, 'Intermediate extreme breach (130 > 120) must reject invalid stroke');
});

test('Chan: Line Segments (线段) via 特征序列 handles Case 1 (no gap) AND Case 2 (gap)', () => {
  // Case 1 (no gap): upward segment 100->110->104->120->108->116->102
  // Counter-trend down strokes: X1=[104,110], X2=[108,120] (overlaps X1: 108<=110!), X3=[102,116] -> top fractal Case 1!
  const case1Strokes = makeStrokesFromPrices([100, 110, 104, 120, 108, 116, 102, 110, 96]);
  const segs1 = buildChanSegments(case1Strokes);
  assert.ok(segs1.length >= 2, `Case 1 should break into >=2 segments, got ${segs1.length}`);
  assert.equal(segs1[0].direction, 1);
  assert.equal(segs1[0].end.price, 120);
  assert.equal(segs1[0].breakCase, 'case1');
  assert.equal(segs1[0].confirmed, true);
  assert.equal(segs1[1].direction, -1);

  // Case 2 (with gap): X1=[104,110], X2=[115,125] (GAP: 115 > 110!), X3=[113,122]
  // Reverse characteristic sequence (up strokes after 125): Y1=[115,122], Y2=[113,119], Y3=[111,116], Y4=[113,120]
  // Note: gap NEVER closes (all lows >= 111 > 110), yet reverse bottom fractal Y2-Y3-Y4 confirms Case 2!
  const case2Strokes = makeStrokesFromPrices([100, 110, 104, 125, 115, 122, 113, 119, 111, 116, 113, 120]);
  const segs2 = buildChanSegments(case2Strokes);
  assert.ok(segs2.length >= 2, `Case 2 gap with reverse fractal should confirm segment break, got ${segs2.length}`);
  assert.equal(segs2[0].direction, 1);
  assert.equal(segs2[0].end.price, 125);
  assert.equal(segs2[0].breakCase, 'case2');
  assert.equal(segs2[0].confirmed, true);
});

test('Chan: Zhongshu lifecycle tracks ZG/ZD/GG/DD, 延伸, 新生 (trend), and 扩张 across full history', () => {
  // 1) Two disjoint upward Zhongshus (新生 + 3B between them):
  // s0(enter): 100->120
  // Z1 core s1,s2,s3: 120->110, 110->118, 118->112 => ZG=118, ZD=112, GG=120, DD=110
  // s4(leave): 112->132, s5(3B pullback): 132->123 (> ZG=118!)
  // Z2 core s5,s6,s7: 132->123, 123->135, 135->126 => ZG=132, ZD=126, GG=135, DD=123
  // Notice Z1.GG (120) < Z2.DD (123) => strictly disjoint => 新生 (newborn)!
  const newbornStrokes = makeStrokesFromPrices([100, 120, 110, 118, 112, 132, 123, 135, 126, 140]);
  const zNewborn = buildChanZhongshus(newbornStrokes);
  assert.equal(zNewborn.length, 2, 'Full history must track multiple Zhongshus, not just 1');
  assert.equal(zNewborn[0].zg, 118);
  assert.equal(zNewborn[0].zd, 112);
  assert.equal(zNewborn[0].gg, 120);
  assert.equal(zNewborn[0].dd, 110);
  assert.equal(zNewborn[0].thirdPointType, '3B');
  assert.equal(zNewborn[1].relation, 'newborn');
  assert.equal(zNewborn[1].zg, 132);
  assert.equal(zNewborn[1].zd, 126);

  // 2) 中枢扩张 (expansion): Z1 [ZD=112, ZG=118, GG=124] and Z2 [ZD=121, ZG=128, DD=119]
  // [ZD, ZG] disjoint (118 < 121), 3B confirmed (119 > 118), yet Z1.GG (124) >= Z2.DD (119) => expansion!
  const expStrokes = makeStrokesFromPrices([100, 124, 110, 118, 112, 128, 119, 130, 121, 129]);
  const zExp = buildChanZhongshus(expStrokes);
  assert.equal(zExp.length, 2);
  assert.equal(zExp[0].thirdPointType, '3B');
  assert.equal(zExp[1].relation, 'expansion');

  // 3) 中枢延伸 (extension): 5 overlapping strokes inside [112, 118]
  const extStrokes = makeStrokesFromPrices([100, 120, 110, 118, 112, 119, 111, 117]);
  const zExt = buildChanZhongshus(extStrokes);
  assert.equal(zExt.length, 1);
  assert.equal(zExt[0].lifecycle, 'extension');
  assert.ok(zExt[0].strokeCount >= 5);
});

test('Chan: end-to-end MACD area divergence (a vs b + zero-axis pullback) + 1B / 2B / 3B buy points', () => {
  // Build a full realistic bar series:
  // 1) Warmup plateau so MACD is fully initialized before entering leg a
  // 2) Sharp downward entering leg a (150 -> 108 over 12 bars -> huge negative MACD area)
  // 3) Extended Zhongshu oscillation around 108..122 (30+ bars -> DIF/DEA pulls back near 0!)
  // 4) Shallow slower leaving leg b (116 -> 103 over 12 bars -> lower low 103 < 108, MUCH smaller MACD area -> 1B!)
  // 5) Rebound (103 -> 115) + pullback holding above 103 (115 -> 107 -> 2B!)
  // 6) Rally breaking above Zhongshu ZG (107 -> 132) + pullback holding strictly above ZG (132 -> 124 -> 3B!)
  // 7) Continuation (124 -> 138)
  const bars = buildPathBars([
    [0, 140],
    [12, 146],
    [22, 142],
    [35, 152],   // MACD warmup + clear top fractal before entering leg a
    [47, 108],   // sharp entering leg a (-44 pts in 12 bars -> deep negative MACD area)
    [56, 121],   // Zhongshu stroke 1 (up)
    [65, 111],   // Zhongshu stroke 2 (down)
    [74, 120],   // Zhongshu stroke 3 (up)
    [83, 112],   // Zhongshu stroke 4 (down) -> DIF/DEA pulls back toward zero axis!
    [92, 119],   // Zhongshu stroke 5 (up)
    [104, 103],  // slower leaving leg b (lower low 103 < 108, smaller negative MACD area -> 1B!)
    [113, 115],  // rebound stroke
    [122, 107],  // higher low pullback > 103 -> 2B!
    [134, 134],  // breakout above Zhongshu ZG (~119-120)
    [143, 125],  // pullback holding strictly above ZG -> 3B!
    [152, 138],  // continuation
  ], { stepMs: HOUR, wick: 0.4 });

  const res = analyzeChan(bars, { intervalMs: HOUR });
  assertUniformTheoryResult(res, 'chan', '缠论');
  assertValidMarks(res.marks, 'chan');

  assert.ok(res.details.strokes.length >= 8, `expected >=8 strokes, got ${res.details.strokes.length}`);
  assert.ok(res.details.zhongshus.length >= 1, 'expected at least 1 Zhongshu');
  assert.ok(res.details.divergences.length >= 1, 'expected Zhongshu-anchored MACD area divergence');

  const bottomDiv = res.details.divergences.find(d => d.type === 'bottom_divergence');
  assert.ok(bottomDiv, 'expected bottom divergence between entering leg a and leaving leg b');
  assert.ok(bottomDiv.areaB < bottomDiv.areaA, 'leaving leg MACD area must be smaller than entering leg area');
  assert.equal(bottomDiv.zeroAxisPullback, true, 'DIF/DEA should pull back to zero axis during Zhongshu');

  const codes = new Set(res.details.buySellPoints.map(p => p.code));
  assert.ok(codes.has('1B'), `expected 1B in ${[...codes]}`);
  assert.ok(codes.has('2B'), `expected 2B in ${[...codes]}`);
  assert.ok(codes.has('3B'), `expected 3B in ${[...codes]}`);

  const p1B = res.details.buySellPoints.find(p => p.code === '1B');
  const p2B = res.details.buySellPoints.find(p => p.code === '2B');
  const p3B = res.details.buySellPoints.find(p => p.code === '3B');
  assert.equal(p2B.invalidation, p1B.price, '2B invalidation must equal 1B price');
  assert.ok(p3B.price > p3B.invalidation, '3B price must stay strictly above Zhongshu ZG invalidation');
  assert.equal(res.bias, 'bullish');

  // Verify chart marks include Zhongshu zone, strokes polyline, and buy point markers
  assert.ok(res.marks.some(m => m.kind === 'zone' && m.role === 'zhongshu'));
  assert.ok(res.marks.some(m => m.kind === 'segment' && m.role === 'strokes'));
  assert.ok(res.marks.some(m => m.kind === 'marker' && ['1B', '2B', '3B'].includes(m.points[0].text)));
});

test('Chan: symmetric top divergence 1S / 2S / 3S sell points on uptrend exhaustion', () => {
  const bars = buildPathBars([
    [0, 112],
    [12, 106],
    [22, 110],
    [35, 100],   // MACD warmup + clear bottom fractal before entering leg a
    [47, 145],   // sharp entering leg a (+45 pts in 12 bars -> strong positive MACD area)
    [56, 130],   // Zhongshu stroke 1 (down)
    [65, 140],   // Zhongshu stroke 2 (up)
    [74, 131],   // Zhongshu stroke 3 (down)
    [83, 139],   // Zhongshu stroke 4 (up)
    [92, 132],   // Zhongshu stroke 5 (down) -> zero-axis pullback
    [104, 150],  // slower leaving leg b (higher high 150 > 145, smaller positive MACD area -> 1S!)
    [113, 137],  // drop stroke
    [122, 145],  // lower high bounce < 150 -> 2S!
    [134, 118],  // breakdown below Zhongshu ZD (~131-132)
    [143, 126],  // bounce staying strictly below ZD -> 3S!
    [152, 112],  // continuation down
  ], { stepMs: HOUR, wick: 0.4 });

  const res = analyzeChan(bars, { intervalMs: HOUR });
  assertUniformTheoryResult(res, 'chan', '缠论');
  assertValidMarks(res.marks, 'chan');

  const codes = new Set(res.details.buySellPoints.map(p => p.code));
  assert.ok(codes.has('1S'), `expected 1S in ${[...codes]}`);
  assert.ok(codes.has('2S'), `expected 2S in ${[...codes]}`);
  assert.ok(codes.has('3S'), `expected 3S in ${[...codes]}`);
  assert.equal(res.bias, 'bearish');
});

test('SMC & Chan: anti-repaint forming-bar isolation, dual-tier SMC pullback, and 500-bar stress stability', () => {
  // 1) Forming-bar isolation: appending an unclosed extreme spike bar must NOT change any output!
  const base = buildPathBars([
    [0, 100], [8, 114], [16, 106], [24, 126], [32, 116], [42, 138], [50, 128], [58, 144],
  ], { stepMs: HOUR, wick: 0.6 });
  const withForming = [
    ...base,
    { timestamp: BASE_TS + 59 * HOUR, open: 144, high: 190, low: 80, close: 85, volume: 99999, closed: false },
  ];

  const smcClean = analyzeSMC(base, { intervalMs: HOUR });
  const smcForming = analyzeSMC(withForming, { intervalMs: HOUR });
  assert.deepEqual(smcForming.bias, smcClean.bias);
  assert.deepEqual(smcForming.invalidation, smcClean.invalidation);
  assert.deepEqual(smcForming.marks, smcClean.marks);

  const chanClean = analyzeChan(base, { intervalMs: HOUR });
  const chanForming = analyzeChan(withForming, { intervalMs: HOUR });
  assert.deepEqual(chanForming.bias, chanClean.bias);
  assert.deepEqual(chanForming.invalidation, chanClean.invalidation);
  assert.deepEqual(chanForming.marks, chanClean.marks);

  // 2) Dual-tier SMC: External bullish with Internal bearish CHoCH pullback -> pullback_in_uptrend
  const dualBars = buildPathBars([
    [0, 100], [6, 112], [12, 104], [20, 124], [26, 114], [34, 142], // Strong External BoS ↑ (protectedLow ~114)
    [38, 134], [41, 139], [44, 129], [47, 133], [50, 123],          // Internal bearish BoS/CHoCH ↓ while staying >114!
  ], { stepMs: HOUR, wick: 0.4 });
  const dualRes = analyzeSMC(dualBars, { intervalMs: HOUR });
  assert.equal(dualRes.details.external.trend, 1);
  assert.equal(dualRes.details.internal.trend, -1);
  assert.equal(dualRes.regime, 'pullback_in_uptrend');

  // 3) 500-bar deterministic pseudo-random market stress test (no NaN, capped readable marks)
  let seed = 42;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000; };
  let price = 100;
  const stressBars = [];
  for (let i = 0; i < 500; i++) {
    const drift = Math.sin(i / 35) * 0.45 + (rand() - 0.49) * 2.2;
    const open = price;
    const close = Math.max(10, open + drift);
    const high = Math.max(open, close) + rand() * 1.4;
    const low = Math.max(5, Math.min(open, close) - rand() * 1.4);
    stressBars.push({
      timestamp: BASE_TS + i * HOUR,
      open, high, low, close,
      volume: Math.round(500 + rand() * 3000),
    });
    price = close;
  }

  const smcStress = analyzeSMC(stressBars, { intervalMs: HOUR });
  const chanStress = analyzeChan(stressBars, { intervalMs: HOUR });
  assertUniformTheoryResult(smcStress, 'smc', 'SMC');
  assertUniformTheoryResult(chanStress, 'chan', '缠论');
  assertValidMarks(smcStress.marks, 'smc');
  assertValidMarks(chanStress.marks, 'chan');
  assert.ok(smcStress.marks.length <= 20, `SMC marks should stay capped & readable, got ${smcStress.marks.length}`);
  assert.ok(chanStress.marks.length <= 15, `Chan marks should stay capped & readable, got ${chanStress.marks.length}`);
});

test('SMC & Chan: graceful insufficient-bar handling without throwing', () => {
  const tiny = buildPathBars([[0, 100], [5, 105]]);
  const smcRes = analyzeSMC(tiny, { intervalMs: HOUR });
  const chanRes = analyzeChan(tiny, { intervalMs: HOUR });

  assertUniformTheoryResult(smcRes, 'smc', 'SMC');
  assertUniformTheoryResult(chanRes, 'chan', '缠论');
  assert.equal(smcRes.regime, 'insufficient');
  assert.equal(chanRes.regime, 'insufficient');
  assert.equal(smcRes.marks.length, 0);
  assert.equal(chanRes.marks.length, 0);

  assert.equal(analyzeSMC([]).regime, 'insufficient');
  assert.equal(analyzeChan([]).regime, 'insufficient');
});
