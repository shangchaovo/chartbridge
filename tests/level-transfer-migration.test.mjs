import test from 'node:test';
import assert from 'node:assert/strict';
import { SharedCharts } from '../server/shared-charts.mjs';
import { previewTransfer, transferBasis, computeRecentPoints } from '../server/level-transfer.mjs';
import {
  canTransferDrawing,
  prepareDrawingExport,
  buildTransferredDrawing,
  applyTransferToState,
  drawingDisplayName,
  drawingPlacement,
  exportDestinations,
  formatTransferPrice,
  targetDrawingKey,
} from '../src/level-transfer.js';
import { comparableQuotes, resolveChart, chartIdentity } from '../src/related-charts.js';
import { thumbnailMark, thumbnailInk } from '../src/transfer-thumbnails.js';
import { convertTradingViewDrawing } from '../server/tv-drawing-import.mjs';
import { importTradingViewConfig } from '../src/tv-import.js';
import { TREND_SESSION_GRID } from '../src/trend-lines.js';

const catalog = [
  { symbol: 'NVDA', market: 'us', exchange: 'NASDAQ', currency: 'USD', type: 'stock' },
  { symbol: 'BINANCE:NVDAUSDT', market: 'us-binance', underlyingSymbol: 'NVDA', underlyingMarket: 'us', type: 'perpetual', currency: 'USDT' },
  { symbol: 'PYTH:XAUUSD', market: 'commodity', exchange: 'PYTH', currency: 'USD', type: 'spot' },
  { symbol: 'BINANCE:XAUUSDT', market: 'crypto', exchange: 'BINANCE', currency: 'USDT', type: 'perpetual' },
  { symbol: '^GSPC', market: 'indices', exchange: 'SP', currency: '', type: 'index' },
];

const now = Date.UTC(2026, 10, 12, 16, 0, 0);
const minute = 60_000;
const hour = 3_600_000;
const day = 86_400_000;

const bars5m = Array.from({ length: 24 }, (_, i) => ({
  timestamp: now - (25 - i) * 5 * minute,
  open: 100, high: 101, low: 99, close: 100, volume: 10, closed: true,
}));
const target5m = bars5m.map(b => ({ ...b, close: 102, high: 103, low: 101, open: 102 }));

test('all geometric, position, fib, channel, horizontal, curve, path, freehand and annotation drawings transfer and pass SharedCharts validation', async () => {
  const t0 = bars5m[2].timestamp;
  const t1 = bars5m[8].timestamp;
  const t2 = bars5m[14].timestamp;
  const t3 = bars5m[18].timestamp;
  const futureT = now + 2 * hour;

  const sourceDrawings = [
    { id: 'd-seg', name: 'segment', points: [{ timestamp: t0, value: 100 }, { timestamp: t1, value: 110 }], extendData: TREND_SESSION_GRID, styles: { line: { color: '#ff9800', size: 2, style: 'dashed' }, label: { text: '趋势线备注' } }, visible: true, lock: true, zLevel: 5, sourceInterval: '4h' },
    { id: 'd-ray', name: 'rayLine', points: [{ timestamp: t0, value: 98 }, { timestamp: futureT, value: 105 }], extendData: TREND_SESSION_GRID },
    { id: 'd-straight', name: 'straightLine', points: [{ timestamp: t0, value: 95 }, { timestamp: t1, value: 102 }], extendData: TREND_SESSION_GRID },
    { id: 'd-arrow', name: 'arrowLine', points: [{ timestamp: t0, value: 99 }, { timestamp: t1, value: 104 }] },
    { id: 'd-info', name: 'infoLine', points: [{ timestamp: t0, value: 100 }, { timestamp: t1, value: 106 }] },
    { id: 'd-chan', name: 'parallelStraightLine', points: [
      { timestamp: t0, value: 100 }, { timestamp: t2, value: 110 },
      { timestamp: t0, value: 95 }, { timestamp: t2, value: 105 },
      { timestamp: t1, value: 105 }, { timestamp: t1, value: 100 },
    ] },
    { id: 'd-pchan', name: 'priceChannelLine', points: [{ timestamp: t0, value: 100 }, { timestamp: t2, value: 112 }, { timestamp: t0, value: 94 }] },
    { id: 'd-hline', name: 'horizontalStraightLine', points: [{ timestamp: futureT, value: 101 }], extendData: '关键支撑', styles: { line: { color: '#089981', size: 2 } }, visible: false, lock: true, zLevel: 3, sourceInterval: '1h' },
    { id: 'd-hray', name: 'horizontalRayLine', points: [{ timestamp: t1, value: 103 }, { timestamp: t0, value: 103 }], extendData: '左向射线', styles: { line: { color: '#e91e63' } } },
    { id: 'd-hseg', name: 'horizontalSegment', points: [{ timestamp: t0, value: 104 }, { timestamp: t2, value: 104 }] },
    { id: 'd-pline', name: 'priceLine', points: [{ timestamp: t1, value: 105 }], extendData: '目标位' },
    { id: 'd-tag', name: 'simpleTag', points: [{ timestamp: t1, value: 106 }], extendData: '突破标签' },
    { id: 'd-rect', name: 'rect', points: [{ timestamp: t0, value: 108 }, { timestamp: futureT, value: 102 }], extendData: '需求区', styles: { rect: { borderColor: '#2962ff', color: '#2962ff33', extendRight: true } } },
    { id: 'd-prange', name: 'priceRange', points: [{ timestamp: t0, value: 100 }, { timestamp: t1, value: 110 }] },
    { id: 'd-drange', name: 'dateRange', points: [{ timestamp: t0, value: 100 }, { timestamp: t1, value: 105 }] },
    { id: 'd-dprange', name: 'datePriceRange', points: [{ timestamp: t0, value: 100 }, { timestamp: t1, value: 110 }] },
    { id: 'd-fib', name: 'fibonacciLine', points: [{ timestamp: t0, value: 90 }, { timestamp: t2, value: 115 }] },
    { id: 'd-fibext', name: 'fibExtension', points: [{ timestamp: t0, value: 90 }, { timestamp: t1, value: 110 }, { timestamp: t2, value: 100 }] },
    { id: 'd-fibtz', name: 'fibTimeZones', points: [{ timestamp: t0, value: 100 }, { timestamp: t1, value: 105 }] },
    { id: 'd-long', name: 'longPosition', points: [{ timestamp: t0, value: 100 }, { timestamp: t0, value: 95 }, { timestamp: t2, value: 115 }], extendData: { accountSize: 20000, riskMode: 'percent', riskValue: 2, tickSize: 0.01 } },
    { id: 'd-short', name: 'shortPosition', points: [{ timestamp: t0, value: 100 }, { timestamp: t0, value: 105 }, { timestamp: t2, value: 85 }], extendData: { accountSize: 10000, riskMode: 'amount', riskValue: 200, tickSize: 0.05 } },
    { id: 'd-circle', name: 'localCircle', points: [{ timestamp: t0, value: 100 }, { timestamp: t1, value: 104 }] },
    { id: 'd-ellipse', name: 'localEllipse', points: [{ timestamp: t0, value: 100 }, { timestamp: t1, value: 104 }] },
    { id: 'd-tri', name: 'localTriangle', points: [{ timestamp: t0, value: 100 }, { timestamp: t1, value: 110 }, { timestamp: t2, value: 95 }] },
    { id: 'd-arc', name: 'localArc', points: [{ timestamp: t0, value: 100 }, { timestamp: t2, value: 100 }, { timestamp: t1, value: 106 }], extendData: { fill: true } },
    { id: 'd-curve', name: 'localCurve', points: [{ timestamp: t0, value: 100 }, { timestamp: t2, value: 102 }, { timestamp: t1, value: 108 }], extendData: { fill: false } },
    { id: 'd-dcurve', name: 'localDoubleCurve', points: [{ timestamp: t0, value: 100 }, { timestamp: t3, value: 105 }, { timestamp: t1, value: 108 }, { timestamp: t2, value: 98 }], extendData: { fill: true } },
    { id: 'd-path', name: 'localPath', points: [{ timestamp: t0, value: 100 }, { timestamp: t1, value: 105 }, { timestamp: t2, value: 102 }] },
    { id: 'd-poly', name: 'localPolyline', points: [{ timestamp: t0, value: 100 }, { timestamp: t1, value: 108 }, { timestamp: t2, value: 99 }], extendData: { closed: true, fill: true } },
    { id: 'd-brush', name: 'localBrush', points: [{ timestamp: t0, value: 100, xOffset: 0.2 }, { timestamp: t1, value: 103, xOffset: -0.1 }] },
    { id: 'd-hl', name: 'localHighlighter', points: [{ timestamp: t0, value: 101, xOffset: 0 }, { timestamp: t1, value: 104, xOffset: 0.5 }] },
    { id: 'd-note', name: 'localNote', points: [{ timestamp: t1, value: 107 }], extendData: '右侧观察', styles: { text: { color: '#ffeb3b', size: 14 } } },
    { id: 'd-annot', name: 'simpleAnnotation', points: [{ timestamp: t1, value: 108 }], extendData: '注解' },
  ];

  for (const d of sourceDrawings) assert.equal(canTransferDrawing(d), true, `expected ${d.name} to be transferable`);

  const deps = {
    catalog, now,
    candles: async params => ({ candles: params.get('symbol') === 'NVDA' ? bars5m : target5m, meta: {} }),
  };
  const ctx = {
    item: catalog[0],
    interval: '1h',
    current: () => true,
    drawingsFor: () => [],
    sourceData: async () => ({ drawings: sourceDrawings, studies: [] }),
    api: async (_, req) => previewTransfer(JSON.parse(req.body), deps),
  };

  const { report, shapes, unavailable } = await prepareDrawingExport(ctx, 'BINANCE:NVDAUSDT', new AbortController().signal);
  assert.equal(unavailable, 0);
  assert.equal(shapes.length, sourceDrawings.length);

  // Build every transferred drawing and persist into SharedCharts to prove full schema compliance.
  const transferResult = applyTransferToState({ drawings: {}, report, shapes, unavailable });
  assert.equal(transferResult.ok, true);
  assert.equal(transferResult.changed, true);
  assert.equal(transferResult.added.length, sourceDrawings.length);

  const charts = new SharedCharts(':memory:');
  try {
    const ops = transferResult.added.map(({ key, drawing }) => ({ type: 'upsert_drawing', key, drawing }));
    const saved = charts.apply('main', { baseRevision: 0, batchId: 'migrate-all', actor: { id: 'test' }, operations: ops }, { role: 'owner' });
    const allSaved = Object.values(saved.state.drawings).flat();
    assert.equal(allSaved.length, sourceDrawings.length);

    // Verify NO destructive flattening and FULL fidelity preservation.
    const bySourceId = new Map(allSaved.map(d => [d.styles.transfer.sourceId, d]));

    const hray = bySourceId.get('d-hray');
    assert.equal(hray.name, 'horizontalRayLine');
    assert.equal(hray.points.length, 2);
    assert.ok(hray.points[1].timestamp < hray.points[0].timestamp, 'leftward ray direction preserved');
    assert.equal(hray.points[0].value, 103 * 1.02);
    assert.equal(hray.extendData, '左向射线');

    const hseg = bySourceId.get('d-hseg');
    assert.equal(hseg.name, 'horizontalSegment');
    assert.equal(hseg.points.length, 2);

    const hline = bySourceId.get('d-hline');
    assert.equal(hline.name, 'horizontalStraightLine');
    assert.equal(hline.points[0].timestamp, futureT, 'future-anchored timestamp preserved');
    assert.equal(hline.extendData, '关键支撑', 'user extendData not overwritten');
    assert.equal(hline.visible, false);
    assert.equal(hline.lock, true);
    assert.equal(hline.zLevel, 3);
    assert.equal(hline.styles.transfer.source, 'NVDA');
    assert.equal(hline.styles.transfer.target, 'BINANCE:NVDAUSDT');
    assert.ok(saved.state.drawings['BINANCE:NVDAUSDT|1h'].some(d => d.id === hline.id), 'sourceInterval preserved');

    const seg = bySourceId.get('d-seg');
    assert.equal(seg.name, 'segment');
    assert.equal(seg.extendData, TREND_SESSION_GRID);
    assert.equal(seg.styles.label.text, '趋势线备注');
    assert.equal(seg.lock, true);
    assert.equal(seg.zLevel, 5);
    assert.ok(saved.state.drawings['BINANCE:NVDAUSDT|4h'].some(d => d.id === seg.id), '4h sourceInterval preserved');

    const longPos = bySourceId.get('d-long');
    assert.equal(longPos.name, 'longPosition');
    assert.deepEqual(longPos.points.map(p => Number(p.value.toFixed(4))), [102, 96.9, 117.3]);
    assert.equal(longPos.extendData.accountSize, 20000);
    assert.equal(longPos.extendData.riskValue, 2);

    const brush = bySourceId.get('d-brush');
    assert.equal(brush.points[0].xOffset, 0.2);
    assert.equal(brush.points[1].xOffset, -0.1);

    const path = bySourceId.get('d-path');
    assert.equal(path.extendData, undefined, 'localPath must keep extendData undefined');
  } finally {
    charts.close();
  }
});

test('bar-count-aware recent placement preserves bar width across stock weekend and overnight gaps', () => {
  // Source stock 1h bars: Fri 14:30, Fri 15:30, [weekend 65h gap], Mon 09:30, Mon 10:30, Mon 11:30.
  const fri1430 = Date.UTC(2026, 10, 6, 14, 30);
  const mon0930 = Date.UTC(2026, 10, 9, 9, 30);
  const sourceBars = [
    { timestamp: fri1430, close: 100 },
    { timestamp: fri1430 + hour, close: 101 },
    { timestamp: mon0930, close: 102 },
    { timestamp: mon0930 + hour, close: 103 },
    { timestamp: mon0930 + 2 * hour, close: 104 },
  ];
  // Target 24/7 perpetual 1h bars ending Wed 15:00 (20 consecutive hourly bars).
  const wed1500 = Date.UTC(2026, 10, 11, 15, 0);
  const targetBars = Array.from({ length: 20 }, (_, i) => ({
    timestamp: wed1500 - (19 - i) * hour,
    close: 105,
  }));

  // Rectangle spans Fri 14:30 (idx 0) to Mon 10:30 (idx 3) = exactly 3 bars (despite 68 wall-clock hours!).
  const pts = [{ timestamp: fri1430, value: 105 }, { timestamp: mon0930 + hour, value: 100 }];
  const recent = computeRecentPoints(pts, sourceBars, targetBars, '1h');
  // Shifted to targetBars end (Wed 15:00, idx 19): must span Wed 12:00 (idx 16) to Wed 15:00 (idx 19) = 3 hours, NOT 68 hours!
  assert.equal(recent[1].timestamp, wed1500);
  assert.equal(recent[0].timestamp, wed1500 - 3 * hour);

  // drawingPlacement also supports direct targetBars/sourceBars bar-aware shifting.
  const placed = drawingPlacement({ id: 'z1', points: pts }, 'recent', wed1500, { sourceBars, targetBars, interval: '1h' });
  assert.equal(placed.id, 'z1-recent');
  assert.equal(placed.points[1].timestamp, wed1500);
  assert.equal(placed.points[0].timestamp, wed1500 - 3 * hour);
});

test('price-basis calculation gracefully handles zero-volume feeds, timeframe fallback (5m -> 15m -> 1h -> 1d -> latest-close), wide ratios and manual override', async () => {
  // 1. Gold zero-volume feeds with NO 5m/15m overlap, only 1h overlap -> falls back to 1h cleanly!
  const bars1h = Array.from({ length: 8 }, (_, i) => ({
    timestamp: now - (10 - i) * hour,
    open: 2600, high: 2610, low: 2590, close: 2600, volume: 0, closed: true,
  }));
  const target1h = bars1h.map(b => ({ ...b, close: 2626, volume: 0 }));

  const fallbackDeps = {
    catalog, now,
    candles: async params => {
      const sym = params.get('symbol'), frame = params.get('interval');
      if (frame === '5m' || frame === '15m') return { candles: [], meta: {} };
      return { candles: sym === 'PYTH:XAUUSD' ? bars1h : target1h, meta: {} };
    },
  };
  const goldReport = await previewTransfer({
    source: 'PYTH:XAUUSD',
    target: 'BINANCE:XAUUSDT',
    interval: '1h',
    drawings: [{ id: 'g1', name: 'segment', points: [{ timestamp: bars1h[0].timestamp, value: 2600 }, { timestamp: bars1h[4].timestamp, value: 2650 }] }],
  }, fallbackDeps);
  assert.equal(goldReport.basis.method, '1h');
  assert.ok(Math.abs(goldReport.basis.ratio - 1.01) < 1e-9);
  assert.ok(goldReport.basis.warnings.some(w => w.includes('1h')));
  assert.ok(Math.abs(goldReport.drawings[0].points[0].value - 2626) < 1e-6);

  // 2. Daily UTC-day alignment when providers timestamp daily bars at different UTC hours (00:00 vs 13:30).
  const src1d = Array.from({ length: 5 }, (_, i) => ({
    timestamp: Date.UTC(2026, 10, 5 + i, 13, 30),
    open: 100, high: 102, low: 98, close: 100, volume: 0, closed: true,
  }));
  const tgt1d = Array.from({ length: 5 }, (_, i) => ({
    timestamp: Date.UTC(2026, 10, 5 + i, 0, 0),
    open: 105, high: 107, low: 103, close: 105, volume: 0, closed: true,
  }));
  const dailyDeps = {
    catalog, now,
    candles: async params => {
      const sym = params.get('symbol'), frame = params.get('interval');
      if (frame !== '1d') return { candles: [], meta: {} };
      return { candles: sym === 'NVDA' ? src1d : tgt1d, meta: {} };
    },
  };
  const dailyReport = await previewTransfer({
    source: 'NVDA', target: 'BINANCE:NVDAUSDT', interval: '1d',
    manual: [{ id: 'd1', timestamp: src1d[0].timestamp, price: 100 }],
  }, dailyDeps);
  assert.equal(dailyReport.basis.method, '1d');
  assert.ok(Math.abs(dailyReport.basis.ratio - 1.05) < 1e-9);

  // 3. Latest-close fallback when NO timestamps align across any timeframe (e.g. different calendar days).
  const latestDeps = {
    catalog, now,
    candles: async params => {
      const sym = params.get('symbol');
      return {
        candles: sym === 'NVDA'
          ? [{ timestamp: now - 3 * day, open: 200, high: 200, low: 200, close: 200, volume: 10, closed: true }]
          : [{ timestamp: now - day, open: 400, high: 400, low: 400, close: 400, volume: 10, closed: true }],
        meta: {},
      };
    },
  };
  const latestReport = await previewTransfer({
    source: 'NVDA', target: 'BINANCE:NVDAUSDT', interval: '1d',
    manual: [{ id: 'l1', timestamp: now - 3 * day, price: 200 }],
  }, latestDeps);
  assert.equal(latestReport.basis.method, 'latest-close');
  assert.equal(latestReport.basis.confidence, 'low');
  assert.equal(latestReport.basis.ratio, 2);
  assert.ok(latestReport.basis.warnings.length > 0);
  assert.equal(latestReport.levels[0].targetPrice, 400);

  // 4. Manual ratio override bypasses market alignment cleanly (e.g. 10:1 split adjustment).
  const manualReport = await previewTransfer({
    source: 'NVDA', target: 'BINANCE:NVDAUSDT', interval: '1d',
    manualRatio: 0.1,
    manual: [{ id: 'm1', timestamp: now - 3 * day, price: 1000 }],
  }, latestDeps);
  assert.equal(manualReport.basis.method, 'manual');
  assert.equal(manualReport.basis.confidence, 'manual');
  assert.equal(manualReport.basis.ratio, 0.1);
  assert.equal(manualReport.levels[0].targetPrice, 100);
});

test('applyTransferToState decouples writes from chart navigation, prevents duplicates via provenance, and enforces limits atomically', () => {
  const report = {
    source: 'NVDA',
    target: 'BINANCE:NVDAUSDT',
    interval: '1h',
    basis: { ratio: 1.02, method: '5m', confidence: 'high', warnings: [] },
    targetTo: now,
  };
  const shape = {
    id: 'transfer-abc123',
    name: 'segment',
    sourceId: 'orig-seg-1',
    points: [{ timestamp: now - 2 * hour, value: 102 }, { timestamp: now - hour, value: 108 }],
    original: { id: 'orig-seg-1', name: 'segment', extendData: TREND_SESSION_GRID, visible: true, lock: false, sourceInterval: '4h' },
  };
  const initial = { 'NVDA|4h': [shape.original] };

  const first = applyTransferToState({ drawings: initial, report, shapes: [shape] });
  assert.equal(first.ok, true);
  assert.equal(first.changed, true);
  assert.equal(initial['BINANCE:NVDAUSDT|4h'], undefined, 'original state object is not mutated');
  assert.equal(first.nextDrawings['BINANCE:NVDAUSDT|4h'].length, 1);
  assert.equal(targetDrawingKey(shape, report), 'BINANCE:NVDAUSDT|4h');

  // Re-applying same source drawing (even with a different ID like -recent) is deduplicated via styles.transfer provenance!
  const dup = applyTransferToState({
    drawings: first.nextDrawings,
    report,
    shapes: [{ ...shape, id: 'transfer-abc123-recent' }],
  });
  assert.equal(dup.ok, true);
  assert.equal(dup.changed, false);
  assert.equal(dup.existing, 1);

  // Per-key limit check fails atomically without partial writes.
  const limitFail = applyTransferToState({
    drawings: first.nextDrawings,
    report,
    shapes: [{ ...shape, id: 'transfer-new-2', sourceId: 'orig-seg-2' }],
    maxPerKey: 1,
  });
  assert.equal(limitFail.ok, false);
  assert.match(limitFail.error, /最多保存 1 个/);
});

test('comparableQuotes infers currencies for TV gold/crypto and matches same-index charts', () => {
  const tvGold = resolveChart('TV:OANDA:XAUUSD', catalog);
  const binanceGold = resolveChart('BINANCE:XAUUSDT', catalog);
  assert.equal(chartIdentity(tvGold), 'commodity:XAU');
  assert.equal(chartIdentity(binanceGold), 'commodity:XAU');
  assert.equal(comparableQuotes(tvGold, binanceGold), true);

  const spxTv = resolveChart('TV:SP:SPX', catalog);
  const spxNative = resolveChart('^GSPC', catalog);
  assert.equal(comparableQuotes(spxTv, spxNative), true);
});

test('formatTransferPrice rounds display prices to instrument precision cleanly', () => {
  assert.equal(formatTransferPrice(707.6168632), '707.62');
  assert.equal(formatTransferPrice(814.95001), '814.95');
  assert.equal(formatTransferPrice(1.084567), '1.0846');
  assert.equal(formatTransferPrice(0.0045219), '0.004522');
});

test('thumbnailMark and thumbnailInk support trendlines, channels, positions, and notes', () => {
  const b = [100, 200, 300, 400].map(timestamp => ({ timestamp, open: 100, high: 110, low: 90, close: 105 }));
  const seg = thumbnailMark({ name: 'segment', points: [{ timestamp: 150, value: 95 }, { timestamp: 350, value: 108 }] }, b);
  assert.equal(seg.kind, 'line');
  assert.equal(seg.a, 95);
  assert.equal(seg.b, 108);

  const pos = thumbnailMark({ name: 'longPosition', points: [{ timestamp: 150, value: 100 }, { timestamp: 150, value: 95 }, { timestamp: 350, value: 112 }] }, b);
  assert.equal(pos.kind, 'position');
  assert.equal(pos.entry, 100);
  assert.equal(pos.stop, 95);
  assert.equal(pos.target, 112);

  const posInk = thumbnailInk({ name: 'longPosition', extendData: { targetColor: '#00cc88', stopColor: '#ff3344', lineColor: '#999999' } });
  assert.equal(posInk.targetColor, '#00cc88');
  assert.equal(posInk.stopColor, '#ff3344');

  const chan = thumbnailMark({ name: 'parallelStraightLine', points: [{ timestamp: 100, value: 95 }, { timestamp: 300, value: 105 }, { timestamp: 100, value: 90 }] }, b);
  assert.equal(chan.kind, 'channel');
  assert.equal(chan.rails.length, 2);
});

test('TV config import accepts uppercase D/W intervals and TV drawing import supports explicit stop/profit prices', () => {
  const cfg = importTradingViewConfig(JSON.stringify({ symbol: 'NASDAQ:NVDA', interval: 'D' }));
  assert.equal(cfg.interval, '1d');
  const cfgW = importTradingViewConfig(JSON.stringify({ symbol: 'NASDAQ:NVDA', interval: 'W' }));
  assert.equal(cfgW.interval, '1w');

  const t = 1720000000;
  const pos = convertTradingViewDrawing(
    {
      name: 'LineToolRiskRewardLong',
      points: [{ time: t, price: 100 }, { time: t + 3600, price: 100.0000001 }],
      properties: { stopPrice: 95, profitPrice: 115 },
    },
    { id: 'tv-pos-explicit', interval: '1h' },
  );
  assert.ok(pos);
  assert.deepEqual(pos.points.map(p => p.value), [100, 95, 115]);
});

test('exportDestinations prefers us-binance perpetual peer for stock symbols even when another peer appears first', () => {
  const storage = { getItem: () => null, setItem: () => {} };
  const stock = catalog[0];
  const nonPerpFirst = [
    { symbol: 'A_STOCK_TOKEN', market: 'us-binance', underlyingSymbol: 'NVDA', underlyingMarket: 'us', type: 'stock-token', currency: 'USDT' },
    catalog[1], // BINANCE:NVDAUSDT perpetual
  ];
  assert.equal(exportDestinations(stock, nonPerpFirst, storage).target.symbol, 'BINANCE:NVDAUSDT');
});

test('drawingDisplayName filters out internal chartbridge:* markers while keeping user labels', () => {
  assert.equal(drawingDisplayName({ name: 'segment', extendData: TREND_SESSION_GRID }, 'segment'), '趋势线');
  assert.equal(drawingDisplayName({ name: 'rayLine', extendData: 'chartbridge:custom:v2' }, 'rayLine'), '射线');
  assert.equal(drawingDisplayName({ name: 'segment', extendData: TREND_SESSION_GRID, styles: { label: { text: '突破线' } } }, 'segment'), '趋势线 · 突破线');
  assert.equal(drawingDisplayName({ name: 'rect', extendData: '需求区' }, 'rect'), '矩形 · 需求区');
});
