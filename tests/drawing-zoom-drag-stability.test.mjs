import test from 'node:test';
import assert from 'node:assert/strict';
import { getOverlayClass } from 'klinecharts/dist/index.esm.js';
import {
  registerChartOverlays,
  rangeMeasurement,
  formatRangeDelta,
  formatRangeElapsed,
  expandChannelPoints,
  channelDragSnapshot,
  channelApplyDrag,
} from '../src/chart-overlays.js';
import { registerRectangleOverlay, moveRectanglePoints, rectangleCursor } from '../src/rectangle-overlays.js';
import { registerPositionOverlays } from '../src/position-overlays.js';
import { movePositionPoints, POSITION_HANDLES, positionCursor } from '../src/position-geometry.js';
import { registerStudyOverlays } from '../src/study-overlays.js';
import { curveFigures } from '../src/curve-drawing.js';
import { pathFigures } from '../src/path-drawing.js';
import { registerFreehandOverlays } from '../src/freehand.js';
import { registerAgentStudyOverlay } from '../src/agent-studies.js';
import {
  drawingTimeAxis,
  DrawingProjection,
  resolvePointBarIndex,
  resolveDrawingPoints,
  hydrateDrawingPoints,
} from '../src/drawing-state.js';
import { usRegularSession } from '../src/market-session.js';

const BOUNDING = { width: 1000, height: 600 };

function collectTemplates() {
  const map = new Map();
  const register = tpl => map.set(tpl.name, tpl);
  registerChartOverlays(register, getOverlayClass);
  registerRectangleOverlay(register, {});
  registerPositionOverlays(register, {});
  registerFreehandOverlays(register);
  registerAgentStudyOverlay(register);
  return map;
}

function hasVisibleDrawable(figures) {
  return figures.some(f => {
    if (f.type === 'circle' && Number.isFinite(f.attrs?.r) && f.attrs.r >= 2) return true;
    if (f.type === 'line') {
      const coords = Array.isArray(f.attrs?.coordinates) ? f.attrs.coordinates : [];
      if (coords.length >= 2) {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const p of coords) {
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.y > maxY) maxY = p.y;
        }
        if (Math.hypot(maxX - minX, maxY - minY) >= 2) return true;
      }
    }
    return false;
  });
}

test('zoomed-out collapsed overlays always emit >= 2px visible strokes or dots', () => {
  const templates = collectTemplates();
  const tiny = [{ x: 250, y: 200 }, { x: 250.3, y: 200.2 }];
  const identical = [{ x: 250, y: 200 }, { x: 250, y: 200 }];
  const overlayBase = { id: 'o1', styles: { line: { color: '#ff8800', size: 1 } }, points: [{ timestamp: 1000, value: 100 }, { timestamp: 2000, value: 101 }], isDrawing: () => false };

  for (const name of ['segment', 'horizontalSegment', 'arrowLine', 'localCircle', 'localTriangle', 'priceRange', 'dateRange', 'datePriceRange']) {
    const tpl = templates.get(name);
    assert.ok(tpl, `${name} registered`);
    for (const coords of [tiny, identical]) {
      const pts = name === 'localTriangle' ? [...coords, { x: 250.1, y: 200.4 }] : coords;
      const figs = tpl.createPointFigures({ coordinates: pts, overlay: { ...overlayBase, name }, bounding: BOUNDING });
      assert.ok(hasVisibleDrawable(figs), `${name} must remain visible when collapsed`);
    }
  }

  // Parallel channels: 2-pt, 3-pt, collapsed 6-pt, and vertically-tall / horizontally-collapsed 6-pt
  for (const name of ['parallelStraightLine', 'priceChannelLine']) {
    const tpl = templates.get(name);
    const collapsed6 = [
      { x: 250, y: 200 }, { x: 250.2, y: 200.1 },
      { x: 250, y: 200.5 }, { x: 250.2, y: 200.6 },
      { x: 250.1, y: 200.05 }, { x: 250.1, y: 200.55 },
    ];
    assert.ok(hasVisibleDrawable(tpl.createPointFigures({ coordinates: collapsed6, overlay: { ...overlayBase, name }, bounding: BOUNDING })), `${name} 6-pt collapsed`);
    const tallSliver6 = [
      { x: 250, y: 120 }, { x: 250.3, y: 120.1 },
      { x: 250, y: 240 }, { x: 250.3, y: 240.1 },
      { x: 250.15, y: 120.05 }, { x: 250.15, y: 240.05 },
    ];
    const sliverFigs = tpl.createPointFigures({ coordinates: tallSliver6, overlay: { ...overlayBase, name }, bounding: BOUNDING });
    assert.ok(sliverFigs.some(f => f.type === 'line' && Math.abs(f.attrs.coordinates[1].y - f.attrs.coordinates[0].y) >= 100), `${name} tall sliver gets vertical stroke`);
  }

  // Curves, paths, polylines, freehand
  for (const name of ['localCurve', 'localArc', 'localDoubleCurve']) {
    const pts = name === 'localDoubleCurve' ? [tiny[0], tiny[1], { x: 250.1, y: 200.3 }, { x: 250.2, y: 200.1 }] : [tiny[0], tiny[1], { x: 250.1, y: 200.3 }];
    const figs = curveFigures({ coordinates: pts, overlay: { name, styles: overlayBase.styles, isDrawing: () => false } });
    assert.ok(hasVisibleDrawable(figs), `${name} collapsed visible`);
  }
  for (const name of ['localPath', 'localPolyline']) {
    const figs = pathFigures({ coordinates: [tiny[0], tiny[1], { x: 250.2, y: 200.5 }], overlay: { name, extendData: { closed: name === 'localPolyline', fill: true }, styles: overlayBase.styles, isDrawing: () => false } });
    assert.ok(hasVisibleDrawable(figs), `${name} collapsed visible`);
  }
  for (const name of ['localBrush', 'localHighlighter']) {
    const tpl = templates.get(name);
    const figs = tpl.createPointFigures({ coordinates: tiny, overlay: { name, points: [{}, {}], styles: overlayBase.styles }, barSpace: { bar: 0.5 } });
    assert.ok(hasVisibleDrawable(figs), `${name} collapsed visible`);
  }

  // Rectangle sub-pixel float box (repro of real MU 742.59–741.16 box on 1D/1W)
  const rectTpl = templates.get('rect');
  const subpixelRect = rectTpl.createPointFigures({ coordinates: [{ x: 400, y: 220 }, { x: 400, y: 220.3 }], overlay: { id: 'mu1', styles: { rect: { borderColor: '#2962ff' } } }, bounding: BOUNDING });
  assert.ok(subpixelRect.some(f => f.type === 'circle' && f.attrs.r >= 2), 'sub-pixel float rectangle emits visible dot');
  const thinHorizRect = rectTpl.createPointFigures({ coordinates: [{ x: 400, y: 220 }, { x: 430, y: 220.6 }], overlay: { id: 'mu2', styles: { rect: { borderColor: '#2962ff' } } }, bounding: BOUNDING });
  assert.ok(thinHorizRect.some(f => f.type === 'line' && f.styles.size >= 2), 'sub-2px height rectangle emits crisp horizontal line');
  // Off-screen left anchor panning must clamp huge coordinates without disappearing
  const pannedRect = rectTpl.createPointFigures({ coordinates: [{ x: -50000, y: 100 }, { x: 200, y: 180 }], overlay: { id: 'mu3', styles: { rect: { borderColor: '#2962ff' } } }, bounding: BOUNDING });
  assert.equal(pannedRect[0].attrs.x, -200);
  assert.equal(pannedRect[0].attrs.width, 400);

  // Positions zoomed out vertically and horizontally
  for (const name of ['longPosition', 'shortPosition']) {
    const posTpl = templates.get(name);
    const isLong = name === 'longPosition';
    const pts = isLong
      ? [{ timestamp: 1000, value: 100 }, { timestamp: 1000, value: 99.9 }, { timestamp: 2000, value: 100.1 }]
      : [{ timestamp: 1000, value: 100 }, { timestamp: 1000, value: 100.1 }, { timestamp: 2000, value: 99.9 }];
    const yAxis = { convertToPixel: v => 300 - (v - 100) * 5 }; // 0.5px band heights!
    const figs = posTpl.createPointFigures({
      coordinates: [{ x: 300, y: 300 }, { x: 300, y: 300.5 }, { x: 300.2, y: 299.5 }],
      overlay: { id: 'pos', points: pts, extendData: {}, isDrawing: () => false },
      yAxis,
      bounding: BOUNDING,
    });
    const entryLine = figs.find(f => f.type === 'line' && f.key === POSITION_HANDLES.body);
    assert.ok(entryLine && entryLine.attrs.coordinates[1].x - entryLine.attrs.coordinates[0].x >= 12, `${name} entry line maintains >= 12px visible width`);
    const borderFallbacks = figs.filter(f => f.type === 'line' && f.ignoreEvent === true);
    assert.equal(borderFallbacks.length, 2, `${name} emits crisp fallback borders for thin target & stop bands`);
  }

  // Agent structure faint historical zone (0c alpha) when thin/collapsed
  const agentTpl = templates.get('agentStructure');
  const thinZone = agentTpl.createPointFigures({
    coordinates: [{ x: 150, y: 200 }, { x: 150.4, y: 250 }],
    overlay: { extendData: { mark: { kind: 'zone', label: '中枢', points: [{}, {}] }, color: '#46a5df', historical: true } },
    bounding: BOUNDING,
  });
  assert.ok(hasVisibleDrawable(thinZone), 'faint historical agentStructure zone remains visible when thin');
  const collapsedZone = agentTpl.createPointFigures({
    coordinates: [{ x: 150, y: 200 }, { x: 150.3, y: 200.4 }],
    overlay: { extendData: { mark: { kind: 'zone', label: '中枢', points: [{}, {}] }, color: '#46a5df', historical: true } },
    bounding: BOUNDING,
  });
  assert.ok(collapsedZone.some(f => f.type === 'circle' && f.attrs.r >= 2), 'collapsed agentStructure zone emits visible dot');
});

test('horizontalRayLine never flips on collapsed X; rayLine & straightLine preserve slope and clip to viewport', () => {
  const templates = collectTemplates();

  // Horizontal ray with floored x0 === x1 but timestamp p1 > p0 must point RIGHT to bounding.width
  const hRay = templates.get('horizontalRayLine');
  const rightRay = hRay.createPointFigures({
    coordinates: [{ x: 120, y: 200 }, { x: 120, y: 200 }],
    overlay: { points: [{ timestamp: 1000, value: 50 }, { timestamp: 2000, value: 50 }] },
    bounding: BOUNDING,
  });
  assert.deepEqual(rightRay[0].attrs.coordinates, [{ x: 120, y: 200 }, { x: 1000, y: 200 }]);

  // Off-screen left anchor pointing right clips cleanly to [0, bounding.width]
  const offLeftRay = hRay.createPointFigures({
    coordinates: [{ x: -500, y: 200 }, { x: -500, y: 200 }],
    overlay: { points: [{ timestamp: 1000, value: 50 }, { timestamp: 2000, value: 50 }] },
    bounding: BOUNDING,
  });
  assert.deepEqual(offLeftRay[0].attrs.coordinates, [{ x: 0, y: 200 }, { x: 1000, y: 200 }]);

  // Left-pointing ray stays left
  const leftRay = hRay.createPointFigures({
    coordinates: [{ x: 400, y: 200 }, { x: 400, y: 200 }],
    overlay: { points: [{ timestamp: 2000, value: 50 }, { timestamp: 1000, value: 50 }] },
    bounding: BOUNDING,
  });
  assert.deepEqual(leftRay[0].attrs.coordinates, [{ x: 400, y: 200 }, { x: 0, y: 200 }]);

  // Steep straightLine & rayLine clip cleanly inside [0, W] x [0, H] (no ±1e6 px!)
  for (const name of ['straightLine', 'rayLine']) {
    const tpl = templates.get(name);
    const figs = tpl.createPointFigures({
      coordinates: [{ x: 400, y: 300 }, { x: 400.001, y: 200 }],
      overlay: { points: [{ timestamp: 1000, value: 100 }, { timestamp: 2000, value: 200 }] },
      bounding: BOUNDING,
    });
    const [p0, p1] = figs[0].attrs.coordinates;
    for (const pt of [p0, p1]) {
      assert.ok(pt.x >= -1e-6 && pt.x <= BOUNDING.width + 1e-6, `${name} x clipped: ${pt.x}`);
      assert.ok(pt.y >= -1e-6 && pt.y <= BOUNDING.height + 1e-6, `${name} y clipped: ${pt.y}`);
    }
  }

  // Collapsed floored X on sloped rayLine recovers sub-pixel slope from points + barSpace
  const slopedRay = templates.get('rayLine').createPointFigures({
    coordinates: [{ x: 200, y: 300 }, { x: 200, y: 299 }],
    overlay: { points: [{ dataIndex: 10, value: 100 }, { dataIndex: 12, value: 101 }] },
    barSpace: { bar: 0.5 },
    bounding: BOUNDING,
  });
  const [rp0, rp1] = slopedRay[0].attrs.coordinates;
  assert.deepEqual(rp0, { x: 200, y: 300 });
  // dx = 2 * 0.5 = 1, dy = -1 -> slope -1, exits top at y=0, x=500 (NOT vertical x=200!)
  assert.ok(Math.abs(rp1.x - 500) < 1e-6 && Math.abs(rp1.y - 0) < 1e-6, `recovered slope endpoint (${rp1.x}, ${rp1.y})`);

  // Fibonacci retracement renders high-contrast pills and avoids overlap on vertical zoom-out
  const fib = templates.get('fibonacciLine');
  const crampedFib = fib.createPointFigures({
    coordinates: [{ x: 200, y: 300 }, { x: 205, y: 310 }],
    overlay: { points: [{ timestamp: 1000, value: 110 }, { timestamp: 2000, value: 100 }], styles: { line: { color: '#2962ff' } } },
    bounding: BOUNDING,
    precision: { price: 2 },
  });
  const fibTexts = crampedFib.filter(f => f.type === 'text');
  assert.ok(fibTexts.length >= 1 && fibTexts.length < 7, 'cramped fib culls overlapping labels');
  assert.equal(fibTexts[0].styles.color, '#e6edf7', 'fib text has crisp light color on dark pill');
  assert.ok(fibTexts[0].styles.backgroundColor.includes('16, 21, 30'), 'fib text has dark background pill');

  // Off-screen fibonacciLine (panned completely left or right) culls cleanly and never pins labels into viewport
  const offLeftFib = fib.createPointFigures({
    coordinates: [{ x: -300, y: 100 }, { x: -120, y: 400 }],
    overlay: { points: [{ timestamp: 1000, value: 110 }, { timestamp: 2000, value: 100 }], styles: { line: { color: '#2962ff' } } },
    bounding: BOUNDING,
    precision: { price: 2 },
  });
  assert.deepEqual(offLeftFib, [], 'off-screen left fibonacciLine returns []');
  const offRightFib = fib.createPointFigures({
    coordinates: [{ x: 1050, y: 100 }, { x: 1200, y: 400 }],
    overlay: { points: [{ timestamp: 1000, value: 110 }, { timestamp: 2000, value: 100 }], styles: { line: { color: '#2962ff' } } },
    bounding: BOUNDING,
    precision: { price: 2 },
  });
  assert.deepEqual(offRightFib, [], 'off-screen right fibonacciLine returns []');

  // Vertically out-of-bounds fib levels do not emit clipped/off-screen labels
  const partialVertFib = fib.createPointFigures({
    coordinates: [{ x: 200, y: -150 }, { x: 400, y: 750 }],
    overlay: { points: [{ timestamp: 1000, value: 200 }, { timestamp: 2000, value: 100 }], styles: { line: { color: '#2962ff' } } },
    bounding: BOUNDING,
    precision: { price: 2 },
  });
  const vertTexts = partialVertFib.filter(f => f.type === 'text');
  assert.ok(vertTexts.length > 0 && vertTexts.length < 7, 'only in-bounds vertical fib labels render');
  for (const t of vertTexts) {
    assert.ok(t.attrs.y >= 10 && t.attrs.y <= BOUNDING.height - 4, `fib label y inside viewport: ${t.attrs.y}`);
  }
});

test('history prepend (applyMoreData) keeps fibTimeZones, infoLine, and rangeMeasurement aligned via timestamp', () => {
  const hour = 3600000;
  const baseCandles = Array.from({ length: 100 }, (_, i) => ({
    timestamp: 1700000000000 + i * hour,
    open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i, volume: 50,
  }));
  // Prepend 500 historical bars!
  const prepended = [
    ...Array.from({ length: 500 }, (_, i) => ({
      timestamp: 1700000000000 - (500 - i) * hour,
      open: 50, high: 52, low: 49, close: 51, volume: 50,
    })),
    ...baseCandles,
  ];
  const studies = new Map();
  registerStudyOverlays(tpl => studies.set(tpl.name, tpl), { candles: () => prepended });

  // Stale dataIndex (10 and 15) while timestamps now live at indices 510 and 515!
  const stalePoints = [
    { timestamp: baseCandles[10].timestamp, dataIndex: 10, value: 110 },
    { timestamp: baseCandles[15].timestamp, dataIndex: 15, value: 115 },
  ];
  const xAxis = { convertToPixel: idx => idx * 2 };

  const fibFigs = studies.get('fibTimeZones').createPointFigures({
    coordinates: [{ x: 1020, y: 200 }, { x: 1030, y: 200 }],
    overlay: { points: stalePoints },
    bounding: { width: 2000, height: 600 },
    xAxis,
  });
  const lineXs = fibFigs.filter(f => f.type === 'line').map(f => f.attrs.coordinates[0].x);
  // 510*2=1020, 515*2=1030, 520*2=1040, 525*2=1050, 535*2=1070, 550*2=1100, 575*2=1150, 615*2=1230
  assert.deepEqual(lineXs, [1020, 1030, 1040, 1050, 1070, 1100, 1150, 1230]);

  // infoLine with one stale dataIndex still computes exact 5 bars from timestamps
  const infoFigs = studies.get('infoLine').createPointFigures({
    coordinates: [{ x: 1020, y: 200 }, { x: 1030, y: 180 }],
    overlay: { points: [stalePoints[0], { timestamp: baseCandles[15].timestamp, dataIndex: 515, value: 115 }] },
    bounding: BOUNDING,
    xAxis,
  });
  const infoText = infoFigs.find(f => f.type === 'text').attrs.text;
  assert.match(infoText, /5 根间隔/, `expected 5 bars, got: ${infoText}`);

  // rangeMeasurement resolves live bar count from candles / xAxis even when dataIndex is stale
  const m = rangeMeasurement([stalePoints[0], { timestamp: baseCandles[15].timestamp, dataIndex: 515, value: 115 }], { candles: prepended });
  assert.equal(m.bars, 5);

  // Study overlays zoomed-out visibility
  const collapsedStudyCoords = [{ x: 200, y: 200 }, { x: 200.2, y: 200.1 }];
  assert.ok(hasVisibleDrawable(studies.get('infoLine').createPointFigures({ coordinates: collapsedStudyCoords, overlay: { points: stalePoints }, bounding: BOUNDING })));
  assert.ok(hasVisibleDrawable(studies.get('localEllipse').createPointFigures({ coordinates: collapsedStudyCoords, overlay: { points: stalePoints } })));
  const tinyXAxis = { convertToPixel: idx => 200 + (idx - 510) * 0.05 };
  const tinyYAxis = { convertToPixel: v => 300 - (v - 110) * 0.05 };
  assert.ok(hasVisibleDrawable(studies.get('anchoredVWAP').createPointFigures({
    overlay: { points: [{ timestamp: baseCandles[99].timestamp, value: 200 }] },
    xAxis: tinyXAxis,
    yAxis: tinyYAxis,
  })));
  assert.ok(hasVisibleDrawable(studies.get('regressionChannel').createPointFigures({
    overlay: { points: stalePoints },
    xAxis: tinyXAxis,
    yAxis: tinyYAxis,
    bounding: BOUNDING,
  })));
  const vpFigs = studies.get('fixedVolumeProfile').createPointFigures({
    overlay: { points: stalePoints },
    xAxis: tinyXAxis,
    yAxis: tinyYAxis,
  });
  const pocLine = vpFigs.find(f => f.type === 'line');
  assert.ok(pocLine && pocLine.attrs.coordinates[1].x - pocLine.attrs.coordinates[0].x >= 30, 'zoomed-out volume profile POC line stays >= 30px');
});

test('channel body drag shifts by bar-index delta so equity channels never warp across weekends', () => {
  const hour = 3600000;
  const feed = { provider: 'yahoo', timezone: 'America/New_York', exchange: 'NasdaqGS', instrumentType: 'EQUITY' };
  // Thu Oct 29, Fri Oct 30, Mon Nov 2, Tue Nov 3, Wed Nov 4 (4h regular session bars: 2 bars/day)
  const days = ['2026-10-29', '2026-10-30', '2026-11-02', '2026-11-03', '2026-11-04'];
  const bars = days.flatMap(day => {
    const start = usRegularSession(Date.parse(`${day}T18:00Z`)).start;
    return [{ timestamp: start }, { timestamp: start + 4 * hour }];
  });
  const axis = drawingTimeAxis(bars, '4h', feed);

  // Channel spanning 3 bars: bar 0 (Thu open) -> bar 3 (Fri afternoon)
  const overlay = {
    name: 'parallelStraightLine',
    points: [
      { timestamp: bars[0].timestamp, value: 100 },
      { timestamp: bars[3].timestamp, value: 130 },
      { timestamp: bars[1].timestamp, value: 90 },
    ],
  };
  assert.equal(expandChannelPoints(overlay, axis), true);
  const startSpan = axis.indexAt(overlay.points[1].timestamp) - axis.indexAt(overlay.points[0].timestamp);
  assert.equal(startSpan, 3);

  // Grab body at bar 1 (Thu afternoon) and drag across the weekend to bar 5 (Mon afternoon, +4 bars!)
  const snapshot = channelDragSnapshot(overlay, { axis, bodyPoint: { timestamp: bars[1].timestamp, value: 100 } });
  const points = structuredClone(overlay.points);
  assert.equal(channelApplyDrag({
    snapshot,
    points,
    performPointIndex: -1,
    performPoint: { timestamp: bars[5].timestamp, value: 110 },
    axis,
  }), true);

  const endStartIdx = axis.indexAt(points[0].timestamp);
  const endEndIdx = axis.indexAt(points[1].timestamp);
  const midIdx = axis.indexAt(points[4].timestamp);
  assert.ok(Math.abs(endStartIdx - 4) < 1e-6, `channel starts at bar 4 (Mon open), got ${endStartIdx}`);
  assert.ok(Math.abs(endEndIdx - 7) < 1e-6, `channel ends at bar 7 (Tue afternoon), got ${endEndIdx}`);
  assert.ok(Math.abs((endEndIdx - endStartIdx) - 3) < 1e-6, 'bar span remains exactly 3 across weekend');
  assert.ok(Math.abs(midIdx - 5.5) < 1e-6, 'midpoint grip stays centered in bar-index space');
  assert.equal(points[0].value, 110);
  assert.equal(points[1].value, 140);
});

test('rectangle and position drags avoid ±1 bar drift and retain future timestamps in right blank margin', () => {
  const hour = 3600000;
  const candles = Array.from({ length: 20 }, (_, i) => ({ timestamp: 1700000000000 + i * 4 * hour }));
  const axis = drawingTimeAxis(candles, '4h');

  // Direct timestamp -> index resolution never drifts by ±1
  const rawRect = [
    { timestamp: candles[5].timestamp, value: 110 },
    { timestamp: candles[15].timestamp, value: 90 },
  ];
  const resolved = resolveDrawingPoints(rawRect, axis);
  assert.deepEqual(resolved.map(p => p.dataIndex), [5, 15]);

  // Drag rectangle body +10 bars so right edge lands in right blank margin (index 25 > last 19!)
  const movedRect = moveRectanglePoints(resolved, 'rectangle-body', { dataIndex: 20, value: 105 }, { dataIndex: 10, value: 100 }, { axis });
  assert.deepEqual(movedRect.map(p => p.dataIndex), [15, 25]);
  assert.equal(movedRect[0].timestamp, candles[15].timestamp);
  assert.equal(movedRect[1].timestamp, axis.timeAt(25), 'right-margin rectangle corner retains extrapolated timestamp');

  // Hydrate also populates missing timestamps in right blank margin
  const hydrated = hydrateDrawingPoints([{ dataIndex: 25, value: 95 }, { dataIndex: -3, value: 105 }], axis, candles);
  assert.equal(hydrated[0].timestamp, axis.timeAt(25));
  assert.equal(hydrated[1].timestamp, axis.timeAt(-3));

  // Position drag into right blank margin retains valid timestamps on all 3 anchors
  const rawPos = [
    { timestamp: candles[12].timestamp, value: 100 },
    { timestamp: candles[12].timestamp, value: 95 },
    { timestamp: candles[18].timestamp, value: 110 },
  ];
  const resolvedPos = resolveDrawingPoints(rawPos, axis, { orderSpan: true });
  const movedPos = movePositionPoints(resolvedPos, POSITION_HANDLES.body, { dataIndex: 20, value: 104 }, { dataIndex: 15, value: 100 }, { direction: 'long', tick: 0.01, axis });
  assert.deepEqual(movedPos.map(p => p.dataIndex), [17, 17, 23]);
  assert.equal(movedPos[0].timestamp, candles[17].timestamp);
  assert.equal(movedPos[2].timestamp, axis.timeAt(23), 'right-margin position end retains extrapolated timestamp');

  const widenedPos = movePositionPoints(resolvedPos, POSITION_HANDLES.width, { dataIndex: 28, value: 102 }, null, { direction: 'long', tick: 0.01, axis });
  assert.equal(widenedPos[2].dataIndex, 28);
  assert.equal(widenedPos[2].timestamp, axis.timeAt(28), 'width handle drag into right margin retains timestamp');
});

test('outsideIndex guards zero denominators and DrawingProjection projects all geometric tools across timeframes', () => {
  const hour = 3600000;
  const feed = { provider: 'yahoo', timezone: 'America/New_York', exchange: 'NasdaqGS', instrumentType: 'EQUITY' };
  const days = ['2026-10-28', '2026-10-29', '2026-10-30', '2026-11-02'];
  const daily = days.map(d => ({ timestamp: usRegularSession(Date.parse(`${d}T18:00Z`)).start }));
  const four = daily.flatMap(b => [b, { timestamp: b.timestamp + 4 * hour }]);

  // Edge case 1: extended-hours / after-hours last candle where sessionTime(last) could match/cross boundary
  const extendedLast = [...four, { timestamp: four.at(-1).timestamp + 8 * hour }];
  const extAxis = drawingTimeAxis(extendedLast, '4h', feed);
  for (const offset of [1, 60000, hour, 4 * hour, 72 * hour]) {
    const idx = extAxis.indexAt(extendedLast.at(-1).timestamp + offset);
    assert.ok(Number.isFinite(idx), `future index finite for offset ${offset}: ${idx}`);
  }
  const preIdx = extAxis.indexAt(extendedLast[0].timestamp - 60000);
  assert.ok(Number.isFinite(preIdx), `past index finite: ${preIdx}`);

  // Edge case 2: duplicate timestamps in candles never produce NaN
  const dupAxis = drawingTimeAxis([{ timestamp: 1000 }, { timestamp: 1000 }, { timestamp: 5000 }], '1h');
  assert.ok(Number.isFinite(dupAxis.indexAt(1000)));
  assert.ok(Number.isFinite(dupAxis.indexAt(2000)));

  // Expanded DrawingProjection covers channels, rects, positions, fibs, paths, curves, and right-margin anchors
  const dailyAxis = drawingTimeAxis(daily, '1d', feed);
  const fourAxis = drawingTimeAxis(four, '4h', feed);
  const proj = new DrawingProjection();
  const future4h = fourAxis.timeAt(four.length + 5); // right-margin anchor

  for (const drawing of [
    { id: 'r1', name: 'rect', points: [{ timestamp: four[1].timestamp, value: 100 }, { timestamp: future4h, value: 120 }] },
    { id: 'p1', name: 'longPosition', points: [{ timestamp: four[1].timestamp, value: 100 }, { timestamp: four[1].timestamp, value: 95 }, { timestamp: future4h, value: 110 }] },
    { id: 'f1', name: 'fibExtension', points: [{ timestamp: four[1].timestamp, value: 100 }, { timestamp: four[3].timestamp, value: 120 }, { timestamp: four[5].timestamp, value: 110 }] },
    { id: 'pt1', name: 'localPath', points: [{ timestamp: four[1].timestamp, value: 100 }, { timestamp: four[3].timestamp, value: 110 }, { timestamp: future4h, value: 105 }] },
    { id: 'cv1', name: 'localCurve', points: [{ timestamp: four[1].timestamp, value: 100 }, { timestamp: four[5].timestamp, value: 120 }, { timestamp: four[3].timestamp, value: 130 }] },
  ]) {
    const view = proj.project(drawing, dailyAxis);
    assert.equal(view.points[0].timestamp, daily[0].timestamp, `${drawing.name} snaps to daily bar`);
    // Style-only edit round-trips exact canonical 4h & right-margin timestamps!
    const captured = proj.capture({ ...view, styles: { line: { color: '#fff' } } }, dailyAxis);
    assert.deepEqual(captured.points, drawing.points, `${drawing.name} capture restores exact canonical timestamps`);
  }

  // Channel projection keeps 6-handle midpoints centered in bar-index space
  const ch = {
    id: 'ch1',
    name: 'parallelStraightLine',
    points: [
      { timestamp: four[1].timestamp, value: 100 },
      { timestamp: four[7].timestamp, value: 130 },
      { timestamp: four[1].timestamp, value: 90 },
      { timestamp: four[7].timestamp, value: 120 },
      { timestamp: four[4].timestamp, value: 115 },
      { timestamp: four[4].timestamp, value: 105 },
    ],
  };
  const chView = proj.project(ch, dailyAxis);
  assert.equal(chView.points[0].timestamp, daily[0].timestamp);
  assert.equal(chView.points[1].timestamp, daily[3].timestamp);
  assert.equal(chView.points[4].timestamp, dailyAxis.timeAt(1.5));
  assert.deepEqual(proj.capture(chView, dailyAxis).points, ch.points);

  // horizontalRayLine with both anchors inside same 1d bar preserves ray direction!
  const hRay = {
    id: 'hr1',
    name: 'horizontalRayLine',
    points: [{ timestamp: four[0].timestamp, value: 100 }, { timestamp: four[1].timestamp, value: 100 }],
  };
  const hRayView = proj.project(hRay, dailyAxis);
  assert.ok(hRayView.points[1].timestamp > hRayView.points[0].timestamp, 'same-bar horizontalRayLine keeps rightward direction');
  assert.deepEqual(proj.capture(hRayView, dailyAxis).points, hRay.points);

  // rayLine / straightLine with both anchors inside same 1d bar keep exact slope instead of collapsing vertically
  const sameDayRay = {
    id: 'ray1',
    name: 'rayLine',
    points: [{ timestamp: four[0].timestamp, value: 100 }, { timestamp: four[1].timestamp, value: 110 }],
  };
  const sameDayView = proj.project(sameDayRay, dailyAxis);
  assert.ok(sameDayView.points[1].timestamp > sameDayView.points[0].timestamp, 'same-bar rayLine preserves slope');

  // Freehand strokes stay unsnapped (preserve sub-bar xOffset)
  const brush = { id: 'b1', name: 'localBrush', points: [{ timestamp: four[1].timestamp, value: 100, xOffset: 0.3 }] };
  assert.deepEqual(proj.project(brush, dailyAxis).points, brush.points);

  // Legacy index-only points without timestamp never produce NaN
  const legacy = { id: 'leg1', name: 'rect', points: [{ dataIndex: 2, value: 100 }, { dataIndex: 5, value: 90 }] };
  assert.deepEqual(proj.project(legacy, dailyAxis).points, legacy.points);
  assert.deepEqual(proj.capture(legacy, dailyAxis).points, legacy.points);

  // resolvePointBarIndex works via xAxis.getParent().getChart().getChartStore()
  const mockXAxis = {
    getParent: () => ({
      getChart: () => ({
        getChartStore: () => ({
          getTimeScaleStore: () => ({ timestampToDataIndex: ts => (ts === four[3].timestamp ? 503 : null) }),
          getDataList: () => four,
        }),
      }),
    }),
  };
  assert.equal(resolvePointBarIndex({ timestamp: four[3].timestamp, dataIndex: 3 }, { xAxis: mockXAxis }), 503);
});

test('rectangle suppresses handles & drag events while isDrawing, shows Click-1 marker, and exposes full-edge hit-ribbons when completed', () => {
  let tpl, selectedCount = 0, updatedCount = 0;
  registerRectangleOverlay(item => { tpl = item; }, {
    selected: () => 'r-active',
    select: () => { selectedCount++; },
    updatePoints: () => { updatedCount++; },
    point: () => ({ dataIndex: 12, value: 105 }),
  });

  // 1. Click-1 feedback (coordinates.length === 1) emits non-interactive anchor crosshair + dot
  const drawingOverlay = { id: 'r-active', points: [{ dataIndex: 10, value: 100 }], styles: { rect: { borderColor: '#2962ff' } }, isDrawing: () => true };
  const click1Figs = tpl.createPointFigures({ coordinates: [{ x: 180, y: 240 }], overlay: drawingOverlay, bounding: BOUNDING });
  assert.ok(click1Figs.length >= 3, 'Click-1 renders anchor marker');
  assert.ok(click1Figs.every(f => f.ignoreEvent === true), 'Click-1 marker ignores pointer events');
  assert.ok(click1Figs.some(f => f.type === 'circle' && f.attrs.x === 180 && f.attrs.y === 240));

  // 2. Mid-draw preview (coordinates.length === 2, isDrawing() === true) suppresses all 9 handles & ignores events
  const midFigs = tpl.createPointFigures({ coordinates: [{ x: 180, y: 240 }, { x: 380, y: 340 }], overlay: drawingOverlay, bounding: BOUNDING });
  assert.equal(midFigs.filter(f => String(f.key || '').startsWith('rectangle-') && f.key !== 'rectangle-body').length, 0, 'no resize handles while isDrawing');
  assert.equal(midFigs[0].ignoreEvent, true, 'preview body ignores events while isDrawing');

  // 3. onPressedMoveStart & onPressedMoving are blocked while isDrawing() === true
  assert.equal(tpl.onPressedMoveStart({ overlay: drawingOverlay, figureKey: 'rectangle-se', x: 380, y: 340 }), false);
  assert.equal(tpl.onPressedMoving({ overlay: drawingOverlay, x: 400, y: 360 }), false);
  assert.equal(selectedCount, 0, 'isDrawing never triggers premature selection');
  assert.equal(updatedCount, 0, 'isDrawing never calls updatePoints');

  // 4. Completed & active rectangle exposes full-edge hit-ribbons (n/s/w/e), corner handles last, and semantic cursors
  const doneOverlay = { id: 'r-active', points: [{ dataIndex: 10, value: 100 }, { dataIndex: 20, value: 90 }], styles: {}, isDrawing: () => false };
  const doneFigs = tpl.createPointFigures({ coordinates: [{ x: 100, y: 100 }, { x: 300, y: 220 }], overlay: doneOverlay, bounding: BOUNDING });
  const nHit = doneFigs.find(f => f.key === 'rectangle-n');
  const sHit = doneFigs.find(f => f.key === 'rectangle-s');
  const wHit = doneFigs.find(f => f.key === 'rectangle-w');
  const eHit = doneFigs.find(f => f.key === 'rectangle-e');
  assert.ok(nHit.attrs.width >= 180 && nHit.attrs.height === 12, 'north edge has full-edge hit ribbon');
  assert.ok(sHit.attrs.width >= 180 && sHit.attrs.height === 12, 'south edge has full-edge hit ribbon');
  assert.ok(wHit.attrs.width === 12 && wHit.attrs.height >= 100, 'west edge has full-edge hit ribbon');
  assert.ok(eHit.attrs.width === 12 && eHit.attrs.height >= 100, 'east edge has full-edge hit ribbon');
  assert.ok(doneFigs.findIndex(f => f.key === 'rectangle-nw') > doneFigs.findIndex(f => f.key === 'rectangle-n'), 'corners drawn after edge ribbons');
  assert.equal(rectangleCursor('rectangle-body'), 'grab');
  assert.equal(rectangleCursor('rectangle-center'), 'grab');
  assert.equal(rectangleCursor('rectangle-n'), 'ns-resize');
  assert.equal(rectangleCursor('rectangle-w'), 'ew-resize');
  assert.equal(rectangleCursor('rectangle-nw'), 'nwse-resize');
  assert.equal(rectangleCursor('rectangle-ne'), 'nesw-resize');
});

test('long/short position guards isDrawing, keeps live preview non-interactive, and exposes edge resize hit-ribbons', () => {
  const templates = new Map();
  let selectedCount = 0, updatedCount = 0;
  registerPositionOverlays(tpl => templates.set(tpl.name, tpl), {
    selected: () => 'pos-1',
    select: () => { selectedCount++; },
    updatePoints: () => { updatedCount++; },
    point: () => ({ dataIndex: 15, value: 102 }),
  });
  const tpl = templates.get('longPosition');
  const yAxis = { convertToPixel: v => 400 - v * 2 };
  const pts = [{ timestamp: 1000, dataIndex: 10, value: 100 }, { timestamp: 1000, dataIndex: 10, value: 90 }, { timestamp: 2000, dataIndex: 20, value: 120 }];
  const coords = [{ x: 100, y: 200 }, { x: 100, y: 220 }, { x: 260, y: 160 }];

  // While drawing: no resize handles, preview ignores pointer events, onPressedMoveStart/Moving return false
  const drawingOverlay = { id: 'pos-1', points: pts, extendData: {}, isDrawing: () => true };
  assert.equal(tpl.onPressedMoveStart({ overlay: drawingOverlay, figureKey: POSITION_HANDLES.body }), false);
  assert.equal(tpl.onPressedMoving({ overlay: drawingOverlay }), false);
  assert.equal(selectedCount, 0);
  assert.equal(updatedCount, 0);
  const drawFigs = tpl.createPointFigures({ coordinates: coords, overlay: drawingOverlay, yAxis, bounding: BOUNDING });
  assert.ok(drawFigs.length > 0, 'placement preview renders figures');
  assert.ok(drawFigs.every(f => f.ignoreEvent === true), 'all placement preview figures ignore pointer events');
  assert.equal(drawFigs.some(f => f.key === POSITION_HANDLES.target || f.key === POSITION_HANDLES.stop || f.key === POSITION_HANDLES.width), false);

  // Completed & selected: exposes edge hit-ribbons + handles with semantic keys & cursors
  const doneOverlay = { id: 'pos-1', points: pts, extendData: {}, isDrawing: () => false };
  const doneFigs = tpl.createPointFigures({ coordinates: coords, overlay: doneOverlay, yAxis, bounding: BOUNDING });
  const targetEdge = doneFigs.find(f => f.key === POSITION_HANDLES.target && f.attrs.width > 20);
  const stopEdge = doneFigs.find(f => f.key === POSITION_HANDLES.stop && f.attrs.width > 20);
  const widthEdge = doneFigs.find(f => f.key === POSITION_HANDLES.width && f.attrs.height > 20);
  assert.ok(targetEdge, 'target edge has full-width ns-resize hit-ribbon');
  assert.ok(stopEdge, 'stop edge has full-width ns-resize hit-ribbon');
  assert.ok(widthEdge, 'right edge has full-height ew-resize hit-ribbon');
  assert.equal(positionCursor('position-target'), 'ns-resize');
  assert.equal(positionCursor('position-target-handle'), 'ns-resize');
  assert.equal(positionCursor('position-stop-handle'), 'ns-resize');
  assert.equal(positionCursor('position-width-handle'), 'ew-resize');
  assert.equal(positionCursor('position-entry'), 'grab');
  assert.equal(positionCursor('position-body'), 'grab');
  // movePositionPoints accepts -handle suffix cleanly
  const movedTarget = movePositionPoints(pts, 'position-target-handle', { dataIndex: 25, value: 125 }, null, { direction: 'long', tick: 0.01 });
  assert.equal(movedTarget[2].value, 125);
});

test('ruler rangeMeasurement formats price deltas and elapsed durations cleanly without 6-decimal floats', () => {
  assert.equal(formatRangeDelta(-93.895782), '-93.9');
  assert.equal(formatRangeDelta(-93.895782, { price: 2 }), '-93.9');
  assert.equal(formatRangeDelta(12.3456, { price: 2 }), '12.35');
  assert.equal(formatRangeDelta(0.05678), '0.0568');
  assert.equal(formatRangeDelta(0.0012346), '0.001235');
  assert.equal(formatRangeElapsed((23 * 24 + 1) * 3600000), '23天 1时');
  assert.equal(formatRangeElapsed(5 * 3600000 + 30 * 60000), '5时 30分');
  assert.equal(formatRangeElapsed(15 * 60000), '15分钟');
  assert.equal(formatRangeElapsed(4 * 3600000), '4小时');

  const templates = collectTemplates();
  const ruler = templates.get('datePriceRange');
  const figs = ruler.createPointFigures({
    coordinates: [{ x: 100, y: 120 }, { x: 320, y: 380 }],
    overlay: {
      points: [
        { timestamp: 1700000000000, dataIndex: 10, value: 176.123456 },
        { timestamp: 1700000000000 + (23 * 24 + 1) * 3600000, dataIndex: 44, value: 82.227674 },
      ],
    },
    precision: { price: 2 },
    bounding: BOUNDING,
  });
  const label = figs.find(f => f.type === 'text').attrs.text;
  assert.ok(!label.includes('93.895782'), `no raw 6-decimal delta: ${label}`);
  assert.ok(!label.includes('23.041667'), `no raw 6-decimal days: ${label}`);
  assert.ok(label.includes('-93.9') && label.includes('34 根间隔') && label.includes('23天 1时'), `clean formatted ruler text: ${label}`);
});

test('resolveDrawingPoints handles null axis safely with candles, fallbackIndex, and timestamp span ordering', () => {
  const hour = 3600000;
  const candles = Array.from({ length: 10 }, (_, i) => ({ timestamp: 1700000000000 + i * hour }));

  // Null axis + candles fallback resolves exact indices
  const fromCandles = resolveDrawingPoints([{ timestamp: candles[2].timestamp, value: 100 }, { timestamp: candles[7].timestamp, value: 90 }], null, { candles });
  assert.deepEqual(fromCandles.map(p => p.dataIndex), [2, 7]);

  // Null axis + no candles preserves existing dataIndex & never writes NaN
  const preserved = resolveDrawingPoints([{ dataIndex: 4.2, value: 100 }, { timestamp: 999999, value: 90 }], null);
  assert.equal(preserved[0].dataIndex, 4);
  assert.equal('dataIndex' in preserved[1], false);

  // Null axis + fallbackIndex callback works
  const withFallback = resolveDrawingPoints([{ timestamp: 100, value: 10 }, { timestamp: 200, value: 20 }], null, { fallbackIndex: p => p.timestamp / 10 });
  assert.deepEqual(withFallback.map(p => p.dataIndex), [10, 20]);

  // Null axis + orderSpan still orders reversed timestamps cleanly without NaN
  const reversedPos = resolveDrawingPoints([
    { timestamp: 5000, value: 100 },
    { timestamp: 5000, value: 95 },
    { timestamp: 2000, value: 110 },
  ], null, { orderSpan: true });
  assert.equal(reversedPos[0].timestamp, 2000);
  assert.equal(reversedPos[2].timestamp, 5000);
});
