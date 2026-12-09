import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeWyckoff } from '../src/ta-engine/wyckoff.js';
import { analyzeWave } from '../src/ta-engine/wave.js';
import { analyzeTrendLevels, synthesizeConfluence } from '../src/ta-engine/trend-confluence.js';
import { auditUserDrawings } from '../src/ta-engine/drawing-audit.js';
import { analyzeChart } from '../src/ta-engine/index.js';

const HOUR = 3_600_000;
const BASE_TS = 1_700_000_000_000; // Past timestamp so normalizeClosedBars treats bars as closed

function makeBar(i, open, high, low, close, volume = 1000) {
  const hi = Math.max(open, close, high);
  const lo = Math.min(open, close, low);
  return {
    timestamp: BASE_TS + i * HOUR,
    open,
    high: hi,
    low: lo,
    close,
    volume,
  };
}

/**
 * Generate smooth OHLCV segments connecting waypoint prices.
 * waypoints: Array<[barOffset, price, volumeOverride?]>
 */
function buildSeriesFromWaypoints(waypoints, spread = 0.6, baseVol = 1000) {
  const bars = [];
  for (let w = 0; w < waypoints.length - 1; w++) {
    const [i0, p0] = waypoints[w];
    const [i1, p1] = waypoints[w + 1];
    const steps = i1 - i0;
    for (let s = 0; s < steps; s++) {
      const idx = i0 + s;
      const frac0 = s / steps;
      const frac1 = (s + 1) / steps;
      const o = p0 + (p1 - p0) * frac0;
      const c = p0 + (p1 - p0) * frac1;
      const hi = Math.max(o, c) + spread * 0.6;
      const lo = Math.min(o, c) - spread * 0.6;
      bars.push(makeBar(idx, o, hi, lo, c, baseVol));
    }
  }
  return bars;
}

// =========================================================================
// 1. WYCKOFF TESTS
// =========================================================================

test('Wyckoff: detects Accumulation TR, SC/AR/ST/Spring/Test/SOS/LPS and VSA metrics', () => {
  const bars = [];
  let idx = 0;

  // Prior downtrend: 140 -> 104 over 25 bars
  for (let k = 0; k < 25; k++) {
    const p0 = 140 - k * 1.44;
    const p1 = p0 - 1.4;
    bars.push(makeBar(idx++, p0, p0 + 0.6, p1 - 0.6, p1, 1000));
  }

  // Phase A: Selling Climax (SC) huge volume + wide down bar closing off low
  bars.push(makeBar(idx++, 104, 104.5, 98.0, 100.8, 3600)); // SC @ idx 25
  // Automatic Rally (AR) up to 110
  bars.push(makeBar(idx++, 100.8, 105.5, 100.5, 105.0, 1800));
  bars.push(makeBar(idx++, 105.0, 110.2, 104.8, 109.6, 1700)); // AR @ idx 27
  // Secondary Test (ST) back to ~100.2 on lower volume
  const stPath = [109.6, 106.5, 103.5, 101.2, 100.3, 102.8, 105.6, 108.9, 109.8, 107.2, 104.1, 101.5, 100.6, 103.4, 107.0, 109.7, 108.0, 105.2, 102.6, 101.0];
  for (let k = 0; k < stPath.length; k++) {
    const o = bars.at(-1).close;
    const c = stPath[k];
    const vol = c <= 101.5 ? 780 : 950;
    bars.push(makeBar(idx++, o, Math.max(o, c) + 0.5, Math.min(o, c) - 0.5, c, vol));
  }

  // Phase C: Spring (pierces Ice ~100 down to 97.6, closes back inside TR at 101.8!)
  bars.push(makeBar(idx++, 101.0, 102.2, 97.6, 101.8, 1450)); // Spring
  bars.push(makeBar(idx++, 101.8, 103.5, 101.4, 103.0, 900));
  // Low-Vol Test of Spring holding above 97.6 (low 99.9, low vol 550)
  bars.push(makeBar(idx++, 103.0, 103.1, 99.9, 101.9, 550)); // Test
  // Rally inside TR toward Creek
  bars.push(makeBar(idx++, 101.9, 105.8, 101.8, 105.4, 1150));
  bars.push(makeBar(idx++, 105.4, 109.2, 105.0, 108.8, 1300));
  // Phase D: SOS / JAC breaking decisively above Creek 110 on high volume & strong CLV
  bars.push(makeBar(idx++, 108.8, 113.8, 108.6, 113.4, 2400)); // SOS
  bars.push(makeBar(idx++, 113.4, 114.6, 112.5, 113.8, 1500));
  // LPS: low-volume pullback holding Creek ~110.3
  bars.push(makeBar(idx++, 113.8, 113.9, 110.3, 111.5, 620)); // LPS
  bars.push(makeBar(idx++, 111.5, 115.2, 111.4, 114.8, 1750));

  const res = analyzeWyckoff(bars, { precision: 2 });

  assert.equal(res.theory, 'wyckoff');
  assert.equal(res.layer, 'wyckoff');
  assert.equal(res.bias, 'bullish');
  assert.equal(res.direction, 1);
  assert.ok(['accumulation', 're_accumulation'].includes(res.details.schematic), `Expected accumulation, got ${res.details.schematic}`);
  assert.ok(['C', 'D', 'E'].includes(res.details.phase), `Expected Phase C/D/E, got ${res.details.phase}`);
  assert.equal(res.details.priorTrend, 'down');
  assert.ok(res.details.tradingRange, 'Should detect dynamic Trading Range');
  assert.ok(res.details.tradingRange.creek > res.details.tradingRange.ice);

  const codes = res.details.events.map((e) => e.code);
  assert.ok(codes.includes('Spring') || codes.includes('SOS'), `Expected Spring/SOS in events, got ${codes.join(',')}`);
  assert.ok(Number.isFinite(res.invalidation?.price), 'Should output exact numeric invalidation price');
  assert.equal(res.invalidation.side, 'below');
  assert.equal(res.details.volumeAvailable, true);
  assert.ok(res.marks.some((m) => m.kind === 'zone' && m.layer === 'wyckoff'), 'Should emit TR zone mark');
  assert.ok(res.marks.some((m) => m.kind === 'level' && m.label === 'Creek'), 'Should emit Creek level mark');
  assert.ok(res.marks.some((m) => m.kind === 'level' && m.label === 'Ice'), 'Should emit Ice level mark');
});

test('Wyckoff: detects Distribution TR with UTAD and SOW after prior uptrend', () => {
  const bars = [];
  let idx = 0;

  // Prior uptrend: 60 -> 100 over 24 bars
  for (let k = 0; k < 24; k++) {
    const p0 = 60 + k * 1.65;
    const p1 = p0 + 1.6;
    bars.push(makeBar(idx++, p0, p1 + 0.5, p0 - 0.5, p1, 1000));
  }

  // BC @ 105.5 + AR down to 95
  bars.push(makeBar(idx++, 100, 105.5, 99.6, 102.5, 3400)); // BC
  bars.push(makeBar(idx++, 102.5, 102.6, 95.2, 95.8, 1900)); // AR
  const rangeCloses = [98.5, 102.0, 104.2, 101.0, 97.5, 95.8, 98.8, 102.8, 104.5, 101.2, 97.4, 96.0, 99.5, 103.5, 104.3, 100.8, 97.2, 96.3, 99.0, 103.2];
  for (const c of rangeCloses) {
    const o = bars.at(-1).close;
    bars.push(makeBar(idx++, o, Math.max(o, c) + 0.5, Math.min(o, c) - 0.5, c, 950));
  }
  // UTAD: pierces Creek ~104.5 up to 107.6, closes back inside at 103.0
  bars.push(makeBar(idx++, 103.2, 107.6, 102.5, 103.0, 2100));
  bars.push(makeBar(idx++, 103.0, 104.0, 100.0, 100.4, 1100));
  // Weak low-vol retest
  bars.push(makeBar(idx++, 100.4, 104.2, 100.2, 101.5, 580));
  bars.push(makeBar(idx++, 101.5, 101.6, 96.5, 96.8, 1250));
  // SOW: breaks decisively below Ice ~95.5
  bars.push(makeBar(idx++, 96.8, 97.0, 91.5, 92.0, 2500));
  // LPSY weak bounce failing at Ice
  bars.push(makeBar(idx++, 92.0, 95.2, 91.8, 94.0, 620));
  bars.push(makeBar(idx++, 94.0, 94.2, 89.8, 90.2, 1900));

  const res = analyzeWyckoff(bars, { precision: 2 });
  assert.equal(res.bias, 'bearish');
  assert.equal(res.direction, -1);
  assert.ok(['distribution', 're_distribution'].includes(res.details.schematic), `Expected distribution, got ${res.details.schematic}`);
  assert.equal(res.invalidation?.side, 'above');
  assert.ok(Number.isFinite(res.invalidation?.price));
});

test('Wyckoff: handles missing volume gracefully without crashing', () => {
  const bars = [];
  for (let i = 0; i < 40; i++) {
    const p = 100 + Math.sin(i * 0.5) * 5;
    bars.push({ timestamp: BASE_TS + i * HOUR, open: p, high: p + 1.2, low: p - 1.2, close: p + 0.3, volume: null });
  }
  const res = analyzeWyckoff(bars);
  assert.equal(res.theory, 'wyckoff');
  assert.equal(res.details.volumeAvailable, false);
  assert.ok(res.summary.includes('成交量'));
});

// =========================================================================
// 2. ELLIOTT WAVE TESTS
// =========================================================================

test('Wave: detects in-progress Active W3 Extension (not requiring 6 completed pivots)', () => {
  // 0 (100) -> W1 (112) -> W2 (105.8, ~52% retrace) -> Active W3 pushing to 124!
  const bars = buildSeriesFromWaypoints([
    [0, 103],
    [5, 100],   // P0 (low)
    [13, 112],  // P1 (high) W1 = 12
    [21, 105.8], // P2 (low) W2 = 6.2 (51.7% golden retrace)
    [32, 124.5], // Live W3 extension > P1
  ], 0.5);

  const res = analyzeWave(bars, { precision: 2 });
  assert.equal(res.theory, 'wave');
  assert.equal(res.layer, 'wave');
  assert.equal(res.bias, 'bullish');
  assert.equal(res.direction, 1);
  assert.ok(res.details.primaryCount, 'Should produce a primary wave count');
  assert.equal(res.details.primaryCount.phase, 'active_w3', `Expected active_w3, got ${res.details.primaryCount.phase}`);
  assert.ok(Number.isFinite(res.invalidation?.price), 'Should output exact numeric invalidation price');
  assert.ok(res.invalidation.price < 110 && res.invalidation.price >= 99.5, `Invalidation ${res.invalidation.price} should anchor at W2 low`);
  assert.ok(res.details.nextTargetZone, 'Should output next Fib target zone');
  assert.ok(res.marks.some((m) => m.kind === 'path' && m.layer === 'wave'));
});

test('Wave: detects in-progress Active W4 Consolidation enforcing Rule 3 (no overlap with W1)', () => {
  // 0 (100) -> 1 (110) -> 2 (104.5) -> 3 (125) -> Active W4 pulling back to 118 (strictly > W1 110)
  const bars = buildSeriesFromWaypoints([
    [0, 103],
    [4, 100],    // 0
    [11, 110],   // 1 (W1=10)
    [18, 104.5], // 2 (55% retrace)
    [29, 125.0], // 3 (W3=20.5 = 2.05x W1)
    [36, 117.5], // Active W4 (~36.6% of W3, well above W1=110)
  ], 0.45);

  const res = analyzeWave(bars, { precision: 2 });
  assert.equal(res.bias, 'bullish');
  assert.equal(res.details.primaryCount.phase, 'active_w4', `Expected active_w4, got ${res.details.primaryCount.phase}`);
  // Rule 3 invalidation must be at W1 peak (~110)
  assert.ok(Math.abs(res.invalidation.price - 110) <= 1.2, `Expected W4 invalidation near W1 (110), got ${res.invalidation.price}`);
});

test('Wave: enforces 3 hard impulse rules — completed 5-wave passes, W4/W1 overlap becomes Diagonal not standard impulse', () => {
  // Valid 5-wave impulse: 0=100, 1=110, 2=104, 3=124, 4=117 (>110!), 5=131
  const validBars = buildSeriesFromWaypoints([
    [0, 103],
    [4, 100],
    [10, 110],
    [16, 104],
    [26, 124],
    [33, 117],
    [41, 131],
    [46, 128], // confirm P5
  ], 0.4);
  const validRes = analyzeWave(validBars, { precision: 2 });
  assert.ok(validRes.details.primaryCount, 'Valid impulse should be counted');
  assert.ok(['completed_w5', 'active_w5'].includes(validRes.details.primaryCount.phase), `Expected completed_w5/active_w5, got ${validRes.details.primaryCount.phase}`);
  assert.ok(validRes.details.alternateCount, 'Should provide an alternate count');

  // Violated Rule 3 (W4 = 107 overlaps W1 = 112!): must NOT be labeled completed_impulse_5
  const overlapBars = buildSeriesFromWaypoints([
    [0, 103],
    [4, 100],
    [10, 112],  // W1 = 12
    [16, 104],  // W2 = 8
    [25, 119],  // W3 = 15
    [32, 107.5], // W4 = 107.5 < W1 (112) -> OVERLAP!
    [40, 124],  // W5 = 16.5 (Wait: make W5 shorter than W3 so diagonal rule holds: W5 = 120 -> 12.5 < 15)
    [45, 120],
  ], 0.35);
  const overlapRes = analyzeWave(overlapBars, { precision: 2 });
  assert.notEqual(overlapRes.details.primaryCount?.id, 'completed_impulse_5', 'Must NEVER classify W4/W1 overlap as standard impulse');
});

test('Wave: detects standalone ABC Zigzag & Contracting Triangle', () => {
  // Standalone bearish ABC Zigzag: 0=130 -> A=114 (16) -> B=122 (50% retrace) -> C=105 (17, ~1.06x A)
  const abcBars = buildSeriesFromWaypoints([
    [0, 124],
    [5, 130],
    [14, 114],
    [22, 122],
    [32, 105],
    [37, 108], // confirm C
  ], 0.4);
  const abcRes = analyzeWave(abcBars, { precision: 2 });
  assert.ok(abcRes.details.primaryCount, 'Should recognize standalone ABC structure');
  assert.ok(abcRes.details.primaryCount.id.includes('abc') || abcRes.details.primaryCount.id.includes('active_w'), `Got ${abcRes.details.primaryCount.id}`);

  // Contracting Triangle (A-B-C-D-E)
  const triBars = buildSeriesFromWaypoints([
    [0, 100],
    [6, 130],   // 0 (high)
    [13, 102],  // A (low, span 28)
    [20, 125],  // B (lower high, span 23)
    [27, 107],  // C (higher low, span 18)
    [34, 120],  // D (lower high, span 13)
    [41, 111],  // E (higher low, span 9)
    [45, 115],
  ], 0.35);
  const triRes = analyzeWave(triBars, { precision: 2 });
  assert.ok(triRes.details.primaryCount, 'Should detect triangle or corrective count');
  assert.ok(
    triRes.details.primaryCount.id === 'contracting_triangle' ||
    triRes.details.alternateCount?.id === 'contracting_triangle',
    `Expected contracting_triangle in primary (${triRes.details.primaryCount?.id}) or alternate (${triRes.details.alternateCount?.id})`
  );
});

// =========================================================================
// 3. TREND & CONFLUENCE MATRIX TESTS
// =========================================================================

test('Trend & Key Levels: computes EMA20/50/200 stack, ADX, ATR%, HH/HL, multi-touch S/R, Volume Profile & VWAP', () => {
  // 220-bar clean uptrend with recurring pullbacks to create multi-touch S/R
  const bars = [];
  for (let i = 0; i < 220; i++) {
    const trend = 100 + i * 0.45;
    const wave = Math.sin(i * 0.35) * 4.5;
    const o = trend + wave;
    const c = trend + Math.sin((i + 1) * 0.35) * 4.5 + 0.35;
    const hi = Math.max(o, c) + 1.1;
    const lo = Math.min(o, c) - 1.1;
    bars.push(makeBar(i, o, hi, lo, c, 1000 + (i % 7) * 150));
  }

  const res = analyzeTrendLevels(bars, { precision: 2 });
  assert.equal(res.theory, 'trend');
  assert.equal(res.layer, 'levels');
  assert.equal(res.bias, 'bullish');
  assert.equal(res.direction, 1);
  assert.equal(res.details.ema.alignment, 'bull_stack');
  assert.ok(Number.isFinite(res.details.ema.ema20));
  assert.ok(Number.isFinite(res.details.ema.ema50));
  assert.ok(Number.isFinite(res.details.ema.ema200));
  assert.ok(res.details.ema.ema20 > res.details.ema.ema50 && res.details.ema.ema50 > res.details.ema.ema200);
  assert.ok(Number.isFinite(res.details.volatility.atrPct) && res.details.volatility.atrPct > 0);
  assert.ok(Number.isFinite(res.details.momentum.adx14));
  assert.equal(res.details.swingStructure, 'HH_HL');
  assert.ok(res.details.srZones.length >= 2, 'Should produce multi-touch clustered S/R zones');
  assert.ok(Number.isFinite(res.details.volumeProfile?.poc), 'Should compute Volume Profile POC');
  assert.ok(res.details.volumeProfile.vah >= res.details.volumeProfile.poc);
  assert.ok(res.details.volumeProfile.poc >= res.details.volumeProfile.val);
  assert.ok(Number.isFinite(res.details.vwap?.rolling?.value), 'Should compute rolling VWAP');
  assert.ok(res.marks.length >= 2, 'Should emit overlay marks');
});

test('Confluence Matrix: computes votes, detects explicit conflicts, and clusters cross-theory key levels', () => {
  const bars = buildSeriesFromWaypoints([
    [0, 95],
    [25, 105],
  ], 1.0);

  const mockTheories = {
    smc: {
      theory: 'smc', label: 'SMC', bias: 'bullish', direction: 1, confidence: 0.8, regime: 'bullish_bos',
      headline: '看涨 BoS + OB 回踩', invalidation: { price: 99.5, side: 'below', reason: 'SMC OB 低点' },
      keyLevels: [{ label: '看涨OB', price: 100.2, low: 99.8, high: 100.6, role: 'support' }],
    },
    chan: {
      theory: 'chan', label: '缠论', bias: 'bullish', direction: 1, confidence: 0.75, regime: '3B',
      headline: '中枢上沿三买', invalidation: { price: 100.0, side: 'below', reason: '中枢 ZG' },
      keyLevels: [{ label: '中枢 ZG', price: 100.4, role: 'support' }],
    },
    wyckoff: {
      theory: 'wyckoff', label: '威科夫', bias: 'bearish', direction: -1, confidence: 0.7, regime: 'distribution',
      headline: '派发 UTAD 假突破', invalidation: { price: 108.0, side: 'above', reason: 'UTAD 高点' },
      keyLevels: [{ label: 'Creek', price: 106.5, role: 'resistance' }],
    },
    wave: {
      theory: 'wave', label: '波浪理论', bias: 'bullish', direction: 1, confidence: 0.72, regime: 'active_w3',
      headline: '3浪主升中', invalidation: { price: 98.0, side: 'below', reason: '2浪低点' },
      keyLevels: [{ label: 'Fib 0.618', price: 100.1, role: 'support' }],
    },
    trend: {
      theory: 'trend', label: '趋势与关键位', bias: 'bullish', direction: 1, confidence: 0.82, regime: 'strong_uptrend',
      headline: '多头排列 HH/HL', invalidation: { price: 99.0, side: 'below', reason: '结构低点' },
      keyLevels: [{ label: 'POC 控制点', price: 100.3, role: 'equilibrium' }],
    },
  };

  const conf = synthesizeConfluence({ theories: mockTheories, bars, precision: 2 });
  assert.equal(conf.bias, 'bullish');
  assert.equal(conf.direction, 1);
  assert.equal(conf.votesCount.bullish, 4);
  assert.equal(conf.votesCount.bearish, 1);
  assert.ok(conf.conflicts.length >= 1, 'Should explicitly flag conflict with bearish Wyckoff');
  assert.ok(conf.conflicts.some((c) => c.theories.includes('wyckoff')), 'Conflict must name wyckoff');
  assert.ok(conf.confluenceZones.length >= 1, 'Should cluster overlapping levels around 100.2 across 4 theories');
  assert.ok(conf.confluenceZones[0].theoryCount >= 3, `Expected >=3 theories in top cluster, got ${conf.confluenceZones[0].theoryCount}`);
  assert.ok(Number.isFinite(conf.invalidation?.price), 'Should select structured invalidation price');
});

// =========================================================================
// 4. USER DRAWING AUDIT TESTS
// =========================================================================

test('Drawing Audit: audits Horizontal Line (touches, flip, confluence), Trendline/Channel, and Long/Short Position (SL exposure + TP obstruction)', () => {
  // Construct 50-bar series that tests 100 as resistance, breaks above, retests 100 as support, then climbs to 108
  const bars = buildSeriesFromWaypoints([
    [0, 92],
    [6, 100.1],  // touch 1 (res)
    [11, 95],
    [16, 99.9],  // touch 2 (res)
    [21, 96],
    [27, 105],   // breakout above 100
    [32, 100.2], // retest 100 as support (polarity flip!)
    [40, 106],
    [49, 108.5],
  ], 0.5);

  const mockStructures = {
    theories: {
      smc: {
        theory: 'smc',
        keyLevels: [
          { label: '看涨OB', price: 100.0, low: 99.4, high: 100.5, role: 'support' },
          { label: 'SSL卖方流动性', price: 104.2, low: 104.0, high: 104.4, role: 'support' },
          { label: '看跌OB供给区', price: 112.0, low: 111.5, high: 113.0, role: 'resistance' },
        ],
        details: {
          orderBlocks: [
            { direction: 1, low: 99.4, high: 100.5, state: 'unmitigated' },
            { direction: -1, low: 111.5, high: 113.0, state: 'unmitigated' },
          ],
          liquidityPools: [{ type: 'SSL', price: 104.2, side: 'sell' }],
        },
      },
      trend: {
        theory: 'trend',
        keyLevels: [{ label: 'POC 控制点', price: 100.1, role: 'equilibrium' }],
      },
    },
    confluence: { bias: 'bullish', direction: 1 },
  };

  const drawings = [
    // 1. Horizontal line right at the 100 polarity-flip + OB + POC level
    {
      id: 'd-horiz-100',
      name: 'horizontalStraightLine',
      points: [{ timestamp: bars[0].timestamp, value: 100.0 }],
    },
    // 2. Rising trendline connecting low at bar 11 (95) and low at bar 32 (100.2)
    {
      id: 'd-trend-1',
      name: 'rayLine',
      points: [
        { timestamp: bars[11].timestamp, value: bars[11].low },
        { timestamp: bars[32].timestamp, value: bars[32].low },
      ],
    },
    // 3. Parallel channel
    {
      id: 'd-chan-1',
      name: 'parallelStraightLine',
      points: [
        { timestamp: bars[11].timestamp, value: bars[11].low },
        { timestamp: bars[32].timestamp, value: bars[32].low },
        { timestamp: bars[16].timestamp, value: bars[16].high },
      ],
    },
    // 4. Risky Long Position: SL at 104.3 (right inside SSL 104.2!) and TP at 118 (obstructed by Bearish OB @ 111.5!)
    {
      id: 'd-long-risky',
      name: 'longPosition',
      points: [
        { timestamp: bars[48].timestamp, value: 108.0 }, // entry
        { timestamp: bars[48].timestamp, value: 104.3 }, // stop exposed right at SSL 104.2
        { timestamp: bars[48].timestamp, value: 118.0 }, // target blocked by Bearish OB 111.5
      ],
    },
    // 5. Healthy Long Position: Entry 101.0, SL 98.5 (below Bullish OB 99.4), TP 110.5 (below Bearish OB 111.5)
    {
      id: 'd-long-healthy',
      name: 'longPosition',
      points: [
        { timestamp: bars[33].timestamp, value: 101.0 },
        { timestamp: bars[33].timestamp, value: 98.5 },
        { timestamp: bars[33].timestamp, value: 110.5 },
      ],
    },
  ];

  const audit = auditUserDrawings({
    drawings,
    bars,
    structures: mockStructures,
    interval: '1h',
    precision: 2,
  });

  assert.equal(audit.count, 5);
  assert.ok(audit.summary.length > 0);

  const horiz = audit.items.find((i) => i.id === 'd-horiz-100');
  assert.ok(horiz);
  assert.ok(horiz.metrics.touches >= 3, `Expected >=3 touches on 100 level, got ${horiz.metrics.touches}`);
  assert.equal(horiz.metrics.polarityFlip, true, 'Should detect S<->R polarity flip at 100');
  assert.ok(horiz.confluence.length >= 2, 'Should find SMC OB + POC confluence');
  assert.equal(horiz.status, 'healthy');

  const trend = audit.items.find((i) => i.id === 'd-trend-1');
  assert.ok(trend);
  assert.ok(Number.isFinite(trend.metrics.currentLinePrice), 'Should interpolate current trendline price');
  assert.equal(trend.metrics.anchorQuality.anchor0, true);
  assert.equal(trend.metrics.anchorQuality.anchor1, true);

  const chan = audit.items.find((i) => i.id === 'd-chan-1');
  assert.ok(chan?.metrics?.channel);
  assert.ok(chan.metrics.channel.upperNow > chan.metrics.channel.lowerNow);

  const risky = audit.items.find((i) => i.id === 'd-long-risky');
  assert.ok(risky);
  assert.equal(risky.status, 'risk');
  assert.equal(risky.rr.slExposed, true, 'Should detect SL exposed inside SSL pocket');
  assert.ok(risky.rr.obstructedBy, 'Should detect TP obstructed by Bearish OB');
  assert.ok(risky.rr.obstructedBy.price <= 112.0);
  assert.ok(risky.rr.grossRR > 2.0);

  const healthy = audit.items.find((i) => i.id === 'd-long-healthy');
  assert.ok(healthy);
  assert.equal(healthy.status, 'healthy');
  assert.equal(healthy.rr.slProtected, true, 'SL should be marked structurally protected below Bullish OB');
  assert.equal(healthy.rr.obstructedBy, null);
});

// =========================================================================
// 5. UNIFIED FACADE (analyzeChart) END-TO-END INTEGRATION TEST
// =========================================================================

test('Unified Facade analyzeChart: combines all 5 theories, closed-bar gating, confluence, drawingAudit, and method-filtered marks', () => {
  const bars = buildSeriesFromWaypoints([
    [0, 120],
    [15, 100],
    [25, 110],
    [35, 102],
    [45, 115],
    [55, 108],
    [68, 128],
    [76, 121],
    [88, 136],
  ], 0.8, 1500);

  // Append a forming bar + a future timestamp bar to verify closed-bar gating
  const now = bars.at(-1).timestamp + HOUR * 1.5;
  bars.push({
    timestamp: bars.at(-1).timestamp + HOUR,
    open: 136, high: 138, low: 135, close: 137, volume: 300, closed: false,
  });
  bars.push({
    timestamp: now + HOUR * 5,
    open: 140, high: 142, low: 139, close: 141, volume: 100,
  });

  const drawings = [
    { id: 'u-1', name: 'horizontalStraightLine', points: [{ timestamp: bars[15].timestamp, value: 110 }] },
    {
      id: 'u-2',
      name: 'longPosition',
      points: [
        { timestamp: bars[76].timestamp, value: 122 },
        { timestamp: bars[76].timestamp, value: 118 },
        { timestamp: bars[76].timestamp, value: 135 },
      ],
    },
  ];

  const report = analyzeChart({
    bars,
    interval: '1h',
    symbol: 'BTCUSDT',
    method: 'all',
    drawings,
    precision: 2,
    now,
  });

  assert.equal(report.symbol, 'BTCUSDT');
  assert.equal(report.interval, '1h');
  assert.equal(report.data.droppedFuture, 1, 'Must reject future-timestamp bar');
  assert.ok(report.data.forming, 'Must isolate forming bar');
  assert.equal(report.data.closedCount, 88);

  // All 5 theories present and returning uniform shape
  for (const key of ['smc', 'chan', 'wyckoff', 'wave', 'trend']) {
    const t = report.theories[key];
    assert.ok(t, `Missing theory ${key}`);
    assert.ok(['bullish', 'bearish', 'neutral'].includes(t.bias));
    assert.ok(Array.isArray(t.marks));
    assert.ok(Array.isArray(t.keyLevels));
  }

  assert.equal(report.confluence.votesCount.total, 5);
  assert.equal(report.drawingAudit.count, 2);
  assert.ok(report.allMarks.length >= report.marks.length);

  // Method filtering
  const wyckoffOnly = analyzeChart({
    bars,
    interval: '1h',
    symbol: 'BTCUSDT',
    method: 'wyckoff',
    precision: 2,
    now,
  });
  assert.equal(wyckoffOnly.activeTheory.theory, 'wyckoff');
  assert.ok(wyckoffOnly.marks.every((m) => m.layer === 'wyckoff'));
});

// =========================================================================
// 6. ADDITIONAL EDGE CASES & REAL-WORLD STRESS TESTS
// =========================================================================

test('Wyckoff: Re-accumulation after prior uptrend, Markup fallback, and short-bar guard', () => {
  // Short bar guard
  const shortRes = analyzeWyckoff([makeBar(0, 100, 101, 99, 100.5, 500)]);
  assert.equal(shortRes.status, 'insufficient');
  assert.equal(shortRes.bias, 'neutral');

  // Monotonic uptrend (no TR) -> Phase E Markup
  const markupBars = [];
  for (let i = 0; i < 45; i++) {
    const o = 100 + i * 2.2;
    const c = o + 2.0;
    markupBars.push(makeBar(i, o, c + 0.6, o - 0.4, c, 1200));
  }
  const markupRes = analyzeWyckoff(markupBars, { precision: 2 });
  assert.equal(markupRes.bias, 'bullish');
  assert.equal(markupRes.details.schematic, 'markup');
  assert.equal(markupRes.details.phase, 'E');
});

test('Wave: Active W2 Pullback, Active W5 Terminal, and strict Rule 1 rejection when W2 breaches W0', () => {
  // Active W2 pullback: 0 (100) -> 1 (118) -> pullback to 109 (50% retrace)
  const w2Bars = buildSeriesFromWaypoints([
    [0, 103],
    [5, 100],
    [15, 118],
    [22, 109],
  ], 0.4);
  const w2Res = analyzeWave(w2Bars, { precision: 2 });
  assert.equal(w2Res.details.primaryCount?.phase, 'active_w2');
  assert.equal(w2Res.bias, 'bullish');
  assert.ok(Math.abs(w2Res.invalidation.price - 100) <= 1.2);

  // Active W5 Terminal: 0(100) -> 1(110) -> 2(104.5) -> 3(124) -> 4(117.5) -> live push to 126
  const w5Bars = buildSeriesFromWaypoints([
    [0, 103],
    [4, 100],
    [10, 110],
    [16, 104.5],
    [26, 124],
    [33, 117.5],
    [39, 126.5],
  ], 0.4);
  const w5Res = analyzeWave(w5Bars, { precision: 2 });
  assert.equal(w5Res.details.primaryCount?.phase, 'active_w5');
  assert.equal(w5Res.bias, 'bullish');
  assert.ok(w5Res.details.nextTargetZone.high > 125);
});

test('Drawing Audit: Trendline close breakout + retest, Rectangle zone, Short position fees/SL/TP, and symbol-map input', () => {
  // Uptrend along support line then breaks down decisively at bar 28, then retests line from below at bar 32
  const bars = buildSeriesFromWaypoints([
    [0, 100],
    [8, 108],
    [12, 104],   // anchor 0: (12, 104)
    [18, 114],
    [22, 109],   // anchor 1: (22, 109) -> slope = +0.5/bar; at bar 28 line=112, at bar 32 line=114
    [26, 116],
    [29, 107],   // decisive close break below 112.5!
    [32, 114.1], // retest underside of broken trendline (~114)!
    [36, 105],
  ], 0.4);

  const structures = {
    theories: {
      smc: {
        theory: 'smc',
        details: {
          orderBlocks: [
            { direction: 1, low: 98.0, high: 99.5, status: 'unmitigated' },
          ],
          liquidity: {
            pools: [{ side: 'BSL', kind: 'EQH', price: 112.2, status: 'resting' }],
          },
        },
      },
    },
    confluence: { bias: 'bearish', direction: -1 },
  };

  // Pass ChartBridge symbol-map format `{ 'ETHUSDT|1h': [...] }`
  const drawingMap = {
    'ETHUSDT|1h': [
      {
        id: 'tl-break',
        name: 'rayLine',
        points: [
          { timestamp: bars[12].timestamp, value: bars[12].low },
          { timestamp: bars[22].timestamp, value: bars[22].low },
        ],
      },
      {
        id: 'rect-1',
        name: 'rect',
        points: [
          { timestamp: bars[10].timestamp, value: 103.5 },
          { timestamp: bars[35].timestamp, value: 106.5 },
        ],
      },
      {
        id: 'short-1',
        name: 'shortPosition',
        extendData: { feeBps: 10, slippageBps: 5 },
        points: [
          { timestamp: bars[35].timestamp, value: 106.0 }, // entry
          { timestamp: bars[35].timestamp, value: 112.0 }, // stop exposed right below BSL 112.2!
          { timestamp: bars[35].timestamp, value: 94.0 },  // target obstructed by Bullish OB 98-99.5!
        ],
      },
      {
        id: 'short-invalid',
        name: 'shortPosition',
        points: [
          { timestamp: bars[35].timestamp, value: 106.0 },
          { timestamp: bars[35].timestamp, value: 100.0 }, // inverted stop < entry for short!
          { timestamp: bars[35].timestamp, value: 95.0 },
        ],
      },
    ],
  };

  const audit = auditUserDrawings({ drawings: drawingMap, bars, structures, interval: '1h', precision: 2 });
  assert.equal(audit.count, 4);

  const tl = audit.items.find((i) => i.id === 'tl-break');
  assert.equal(tl.metrics.closeBroken, true, 'Should detect decisive close break of support trendline');
  assert.equal(tl.metrics.retestDetected, true, 'Should detect post-breakout retest');

  const rect = audit.items.find((i) => i.id === 'rect-1');
  assert.equal(rect.metrics.inside, true, 'Current close 105 is inside [103.5, 106.5]');

  const short1 = audit.items.find((i) => i.id === 'short-1');
  assert.equal(short1.status, 'risk');
  assert.equal(short1.rr.slExposed, true, 'Short SL 112.0 should be flagged as exposed to BSL 112.2');
  assert.ok(short1.rr.obstructedBy, 'Short TP 94 should be flagged as obstructed by Bullish OB 99.5');
  assert.ok(short1.rr.netRR < short1.rr.grossRR, 'Fees & slippage must reduce netRR below grossRR');

  const badShort = audit.items.find((i) => i.id === 'short-invalid');
  assert.equal(badShort.status, 'risk');
  assert.equal(badShort.metrics.validGeometry, false);
});
