import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { patchKLineCharts, MIN_BAR_SPACE } from '../scripts/patch-klinecharts.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rawSource = await readFile(resolve(root, 'node_modules/klinecharts/dist/index.esm.js'), 'utf8');
const patchedSource = patchKLineCharts(rawSource);

// Evaluate internal helpers/overlays from the patched bundle in an isolated VM context
// by stripping the trailing `export { ... };` statement.
function loadPatchedInternals(extraGlobals = {}) {
  const exportIdx = patchedSource.lastIndexOf('\nexport {');
  assert.ok(exportIdx > 0, 'Expected trailing ESM export block');
  const scriptBody = `${patchedSource.slice(0, exportIdx)}
this.__internals = {
  BarSpaceLimitConstants,
  TimeScaleStore,
  drawRect,
  horizontalRayLine,
  rayLine,
  segment,
  straightLine,
  fibonacciLine,
  getRayLine,
  clipLineToBounding,
  OverlayStore,
  OverlayView,
  OverlayMode,
  resolveOverlayCursor,
  setWidgetCursor,
  SyntheticEvent,
  Event,
  CandleBarView,
  CandleType,
  volume,
  ChartImp,
  DrawWidget,
  Pane,
  SeparatorWidget,
  SeparatorPane,
  PolygonType,
  LineType,
  LoadDataType
};`;
  const sandbox = {
    process: { env: { NODE_ENV: 'production' } },
    console,
    Math,
    Number,
    Array,
    Object,
    Map,
    Set,
    Date,
    Intl,
    setTimeout,
    clearTimeout,
    ...extraGlobals
  };
  vm.runInNewContext(scriptBody, sandbox);
  return sandbox.__internals;
}

test('patchKLineCharts is idempotent and applies all patches cleanly', () => {
  const secondPass = patchKLineCharts(patchedSource);
  assert.equal(secondPass, patchedSource);
  assert.ok(!patchedSource.includes('willReadFrequently: true'));
});

test('BarSpaceLimitConstants.MIN is lowered to 0.25 for wide zoom-out', () => {
  const { BarSpaceLimitConstants } = loadPatchedInternals();
  assert.equal(BarSpaceLimitConstants.MIN, MIN_BAR_SPACE);
  assert.equal(BarSpaceLimitConstants.MIN, 0.25);
});

test('TimeScaleStore.dataIndexToCoordinate preserves sub-pixel precision and exact round-trip', () => {
  const { TimeScaleStore } = loadPatchedInternals();
  const data = Array.from({ length: 4000 }, (_, i) => ({ timestamp: 1000 + i * 60000 }));
  const chartStore = {
    getDataList: () => data,
    getActionStore: () => ({ execute() {} }),
    adjustVisibleDataList() {},
    executeLoadMoreCallback() {},
    executeLoadDataCallback() {},
    getTooltipStore: () => ({ recalculateCrosshair() {}, getCrosshair: () => ({}) }),
    getChart: () => ({ adjustPaneViewport() {} })
  };
  const store = new TimeScaleStore(chartStore);
  store.setTotalBarSpace(1000);
  store.setBarSpace(0.25);
  assert.equal(store.getBarSpace().bar, 0.25);

  const x0 = store.dataIndexToCoordinate(1000);
  const x1 = store.dataIndexToCoordinate(1001);
  assert.ok(Math.abs((x1 - x0) - 0.25) < 1e-9, `Expected 0.25px spacing, got ${x1 - x0}`);
  assert.equal(store.coordinateToDataIndex(x0), 1000);
  assert.equal(store.coordinateToDataIndex(x1), 1001);
});

test('drawRect never drops borders on thin StrokeFill boxes when zoomed out', () => {
  const { drawRect, PolygonType, LineType } = loadPatchedInternals();
  const makeCtx = () => {
    const ops = [];
    return {
      ops,
      beginPath() { ops.push(['beginPath']); },
      closePath() { ops.push(['closePath']); },
      rect(...args) { ops.push(['rect', ...args]); },
      moveTo(x, y) { ops.push(['moveTo', x, y]); },
      lineTo(x, y) { ops.push(['lineTo', x, y]); },
      fill() { ops.push(['fill']); },
      stroke() { ops.push(['stroke']); },
      fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h]); },
      setLineDash(v) { ops.push(['setLineDash', v]); }
    };
  };

  // Thin tall position/zone box (0.3px wide, 60px tall) with translucent fill
  const tallCtx = makeCtx();
  drawRect(tallCtx, { x: 100, y: 20, width: 0.3, height: 60 }, {
    style: PolygonType.StrokeFill,
    color: 'rgba(41,98,255,0.05)',
    borderColor: '#2962ff',
    borderSize: 1,
    borderStyle: LineType.Solid
  });
  assert.ok(tallCtx.ops.some(op => op[0] === 'stroke'), 'Thin tall box must still stroke a visible border');

  // Thin flat box (80px wide, 0.25px tall)
  const flatCtx = makeCtx();
  drawRect(flatCtx, { x: 10, y: 50, width: 80, height: 0.25 }, {
    style: PolygonType.StrokeFill,
    color: 'rgba(41,98,255,0.05)',
    borderColor: '#2962ff',
    borderSize: 1
  });
  assert.ok(flatCtx.ops.some(op => op[0] === 'stroke'), 'Thin flat box must still stroke a visible border');

  // Sub-pixel tiny box (0.2px x 0.2px)
  const dotCtx = makeCtx();
  drawRect(dotCtx, { x: 50, y: 50, width: 0.2, height: 0.2 }, {
    style: PolygonType.StrokeFill,
    color: 'rgba(41,98,255,0.05)',
    borderColor: '#2962ff',
    borderSize: 1
  });
  const fillRectOp = dotCtx.ops.find(op => op[0] === 'fillRect');
  assert.ok(fillRectOp && fillRectOp[3] >= 1 && fillRectOp[4] >= 1, 'Tiny box must draw at least 1x1 marker');
});

test('horizontalRayLine uses timestamp/dataIndex direction even when coordinates collapse and clips off-screen start', () => {
  const { horizontalRayLine } = loadPatchedInternals();
  const bounding = { width: 1000, height: 500 };

  // Collapsed coordinates[0].x === coordinates[1].x, but timestamp[1] > timestamp[0] -> must extend RIGHT
  const figsRight = horizontalRayLine.createPointFigures({
    coordinates: [{ x: 120, y: 200 }, { x: 120, y: 200 }],
    bounding,
    overlay: { points: [{ timestamp: 1000, value: 100 }, { timestamp: 2000, value: 100 }] }
  });
  assert.equal(figsRight.length, 1);
  assert.deepEqual(structuredClone(figsRight[0].attrs.coordinates), [{ x: 120, y: 200 }, { x: 1000, y: 200 }]);

  // Anchor off-screen left pointing right -> must stay visible from x=0 to x=1000
  const figsOffLeft = horizontalRayLine.createPointFigures({
    coordinates: [{ x: -500, y: 200 }, { x: -500, y: 200 }],
    bounding,
    overlay: { points: [{ timestamp: 1000, value: 100 }, { timestamp: 2000, value: 100 }] }
  });
  assert.equal(figsOffLeft.length, 1);
  assert.deepEqual(structuredClone(figsOffLeft[0].attrs.coordinates), [{ x: 0, y: 200 }, { x: 1000, y: 200 }]);

  // Left-pointing ray stays left
  const figsLeft = horizontalRayLine.createPointFigures({
    coordinates: [{ x: 400, y: 200 }, { x: 400, y: 200 }],
    bounding,
    overlay: { points: [{ timestamp: 2000, value: 100 }, { timestamp: 1000, value: 100 }] }
  });
  assert.deepEqual(structuredClone(figsLeft[0].attrs.coordinates), [{ x: 400, y: 200 }, { x: 0, y: 200 }]);
});

test('rayLine and straightLine clip steep extrapolated coordinates to viewport bounds', () => {
  const { rayLine, straightLine } = loadPatchedInternals();
  const bounding = { width: 1000, height: 500 };

  // Very steep slope: dx = 0.01, dy = 100 -> unclipped y at x=0/1000 would be ±5,000,000!
  const coords = [{ x: 500, y: 100 }, { x: 500.01, y: 200 }];
  const overlay = { points: [{ timestamp: 1000, value: 100 }, { timestamp: 2000, value: 50 }] };

  const straightFigs = straightLine.createPointFigures({ coordinates: coords, bounding, overlay });
  assert.equal(straightFigs.length, 1);
  const [s0, s1] = straightFigs[0].attrs.coordinates;
  for (const pt of [s0, s1]) {
    assert.ok(pt.x >= -2.01 && pt.x <= 1002.01, `straightLine x out of bounds: ${pt.x}`);
    assert.ok(pt.y >= -2.01 && pt.y <= 502.01, `straightLine y out of bounds: ${pt.y}`);
  }
  assert.ok(Math.abs(s0.y - (-2)) < 1e-6);
  assert.ok(Math.abs(s1.y - 502) < 1e-6);

  const rayFigs = rayLine.createPointFigures({ coordinates: coords, bounding, overlay });
  assert.equal(rayFigs.length, 1);
  const [r0, r1] = rayFigs[0].attrs.coordinates;
  assert.ok(Math.abs(r0.x - 500) < 1e-6 && Math.abs(r0.y - 100) < 1e-6);
  assert.ok(r1.y <= 502.01 && r1.y >= 501.99);

  // Off-screen ray pointing away returns empty figures
  const offRay = rayLine.createPointFigures({
    coordinates: [{ x: 1200, y: 100 }, { x: 1210, y: 100 }],
    bounding,
    overlay: { points: [{ timestamp: 1000, value: 100 }, { timestamp: 2000, value: 100 }] }
  });
  assert.equal(offRay.length, 0);
});

test('OverlayStore.updatePointPosition syncs point.dataIndex when timestamp is present on Forward prepend', () => {
  const { OverlayStore, LoadDataType } = loadPatchedInternals();
  const data = Array.from({ length: 300 }, (_, i) => ({ timestamp: 1000 + i * 100 }));
  const chartStore = {
    getDataList: () => data,
    getTimeScaleStore: () => ({
      timestampToDataIndex: ts => data.findIndex(d => d.timestamp === ts)
    })
  };
  const store = new OverlayStore(chartStore);
  const overlay = {
    points: [
      { timestamp: 1000 + 250 * 100, dataIndex: 50, value: 10 },
      { timestamp: null, dataIndex: 60, value: 12 }
    ]
  };
  store._instances.set('candle_pane', [overlay]);
  store.updatePointPosition(200, LoadDataType.Forward);
  assert.equal(overlay.points[0].dataIndex, 250);
  assert.equal(overlay.points[1].dataIndex, 260);
  assert.equal(overlay.points[1].timestamp, data[260].timestamp);
});

test('SyntheticEvent dispatches pressedMouseMoveEvent at 1-frame latency and preserves modifier keys', () => {
  const { SyntheticEvent } = loadPatchedInternals({
    window: { navigator: { userAgent: '' } }
  });

  const pressedMoves = [];
  const noopTarget = {
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    ownerDocument: {
      documentElement: { addEventListener() {}, removeEventListener() {} }
    }
  };

  const se = Object.create(SyntheticEvent.prototype);
  se._target = noopTarget;
  se._handler = {
    pressedMouseMoveEvent: e => pressedMoves.push({ x: e.pageX, ctrlKey: e.ctrlKey, metaKey: e.metaKey }),
    mouseUpEvent() {},
    mouseClickEvent() {},
    mouseDoubleClickEvent() {}
  };
  se._mousePressed = true;
  se._cancelClick = true;
  se._mouseMoveStartCoordinate = { x: 0, y: 0 };
  se._unsubscribeRootMouseEvents = null;
  se._clickTimeoutId = null;
  se._clickCount = 0;
  se._clickCoordinate = { x: 0, y: 0 };
  se._lastTouchEventTimeStamp = 0;

  const mkMove = (x, extra = {}) => ({ type: 'mousemove', button: 0, pageX: x, pageY: 0, clientX: x, clientY: 0, timeStamp: 1000, ...extra });
  se._mouseMoveWithDownHandler(mkMove(10));
  se._mouseMoveWithDownHandler(mkMove(25, { ctrlKey: true }));
  se._mouseMoveWithDownHandler(mkMove(40, { metaKey: true }));

  assert.deepEqual(pressedMoves, [
    { x: 10, ctrlKey: false, metaKey: false },
    { x: 25, ctrlKey: true, metaKey: false },
    { x: 40, ctrlKey: false, metaKey: true }
  ]);
  assert.ok(!patchedSource.includes('throttle(_this._pressedTouchMouseMoveEvent, 20)'), 'SeparatorWidget 20ms drag throttle must be removed');
});

test('OverlayView._coordinateToPoint fixes weak/strong magnet pixel sensitivity, blank margin & Ctrl/Meta bypass', () => {
  const { OverlayView, OverlayMode } = loadPatchedInternals();
  // Linear Y-axis: pixel 0 -> price 200, pixel 200 -> price 0 (1px = 1 price unit)
  const makeView = (reverse = false) => {
    const dataList = [
      { timestamp: 1000, open: 100, high: 150, low: 50, close: 120 }
    ];
    const yAxis = {
      convertFromPixel: y => (reverse ? y : 200 - y),
      convertToPixel: price => (reverse ? price : 200 - price)
    };
    const xAxis = { convertFromPixel: x => Math.floor(x / 10) };
    const timeScaleStore = {
      dataIndexToTimestamp: idx => dataList[idx]?.timestamp ?? null,
      getDataByDataIndex: idx => dataList[idx] ?? null
    };
    const view = Object.create(OverlayView.prototype);
    view.getWidget = () => ({
      getPane: () => ({
        getId: () => 'candle_pane',
        getAxisComponent: () => yAxis,
        getChart: () => ({
          getXAxisPane: () => ({ getAxisComponent: () => xAxis }),
          getChartStore: () => ({
            getTimeScaleStore: () => timeScaleStore,
            getDataList: () => dataList
          })
        })
      })
    });
    return view;
  };

  const view = makeView(false);
  const weak = { mode: OverlayMode.WeakMagnet, modeSensitivity: 8 };
  const strong = { mode: OverlayMode.StrongMagnet, modeSensitivity: 8 };

  // 1. WeakMagnet below low (price 45 -> y = 155, low = 50 -> lowY = 150, dist = 5 <= 8) -> snaps to 50!
  assert.equal(view._coordinateToPoint(weak, { x: 5, y: 155 }).value, 50);
  // WeakMagnet far below low (price 30 -> y = 170, dist = 20 > 8) -> does NOT snap!
  assert.equal(view._coordinateToPoint(weak, { x: 5, y: 170 }).value, 30);
  // 2. WeakMagnet inside tall candle mid-body (price 75 -> y = 125; dist to low 50 is 25, open 100 is 25 > 8) -> does NOT snap!
  assert.equal(view._coordinateToPoint(weak, { x: 5, y: 125 }).value, 75);
  // WeakMagnet inside tall candle close to open (price 104 -> y = 96; dist to open 100 is 4 <= 8) -> snaps to 100!
  assert.equal(view._coordinateToPoint(weak, { x: 5, y: 96 }).value, 100);
  // 3. Reversed Y-axis WeakMagnet below low (low = 50 -> y = 50; cursor y = 45 -> price 45, dist = 5 <= 8) -> snaps to 50!
  assert.equal(makeView(true)._coordinateToPoint(weak, { x: 5, y: 45 }).value, 50);
  // 4. StrongMagnet snaps to nearest OHLC even far away (price 180 -> snaps to high 150)
  assert.equal(view._coordinateToPoint(strong, { x: 5, y: 20 }).value, 150);
  // 5. Ctrl or Meta bypasses StrongMagnet & WeakMagnet completely
  assert.equal(view._coordinateToPoint(strong, { x: 5, y: 20, ctrlKey: true }).value, 180);
  assert.equal(view._coordinateToPoint(strong, { x: 5, y: 20, metaKey: true }).value, 180);
  assert.equal(view._coordinateToPoint(weak, { x: 5, y: 155, ctrlKey: true }).value, 45);
  // 6. Right blank margin (dataIndex = 5 >= dataList.length) skips magnet completely
  assert.equal(view._coordinateToPoint(strong, { x: 55, y: 20 }).value, 180);
  // Pre-history (dataIndex = -2 < 0) skips magnet completely
  assert.equal(view._coordinateToPoint(strong, { x: -20, y: 20 }).value, 180);
});

test('OverlayView drag-to-draw completes 2-point overlay without panning chart and preserves click-move-click', () => {
  const { OverlayView, Event } = loadPatchedInternals();
  const handlers = new Map();
  const container = { style: { cursor: 'crosshair' } };
  let completed = false;
  let drawEndCalled = false;
  let updates = 0;

  const makeRectOverlay = () => {
    const ov = {
      name: 'rect',
      totalStep: 3,
      currentStep: 1,
      points: [],
      mode: 'normal',
      isStart() { return this.currentStep === 1; },
      isDrawing() { return this.currentStep !== -1; },
      eventMoveForDrawing(pt) {
        const idx = this.currentStep - 1;
        this.points[idx] = pt;
      },
      nextStep() {
        if (this.currentStep >= this.totalStep - 1) this.currentStep = -1;
        else this.currentStep++;
      },
      onDrawing() {},
      onDrawEnd() { drawEndCalled = true; }
    };
    return ov;
  };

  let progress = { paneId: 'candle_pane', instance: makeRectOverlay() };
  const overlayStore = {
    getProgressInstanceInfo: () => progress,
    updateProgressInstanceInfo(paneId) { if (progress) progress.paneId = paneId; },
    progressInstanceComplete() { completed = true; progress = null; },
    getPressedInstanceInfo: () => ({ instance: null }),
    setPressedInstanceInfo() {},
    getHoverInstanceInfo: () => ({ instance: null }),
    setHoverInstanceInfo() {},
    setClickInstanceInfo() {},
    isDrawing: () => Boolean(progress && progress.instance.isDrawing())
  };

  const view = Object.create(OverlayView.prototype);
  view.registerEvent = function (name, fn) { handlers.set(name, fn); return this; };
  view._coordinateToPoint = (_ov, coord) => ({ dataIndex: Math.round(coord.x / 10), value: coord.y });
  view._figureMouseMoveEvent = () => () => true;
  view._figureMouseClickEvent = () => () => true;
  view.getWidget = () => ({
    getContainer: () => container,
    getPane: () => ({
      getId: () => 'candle_pane',
      getChart: () => ({
        updatePane() { updates++; },
        getChartStore: () => ({
          getOverlayStore: () => overlayStore,
          getTooltipStore: () => ({ getActiveIcon: () => null })
        })
      })
    })
  });
  view._initEvent();

  // Event.mouseDownEvent must NOT set _startScrollCoordinate when overlayStore.isDrawing()
  let startScrollCalls = 0;
  const chartEvent = Object.create(Event.prototype);
  chartEvent._chart = {
    getChartStore: () => ({
      getOverlayStore: () => overlayStore,
      getTimeScaleStore: () => ({ startScroll() { startScrollCalls++; } })
    })
  };
  chartEvent._findWidgetByEvent = () => ({
    pane: { getAxisComponent: () => ({ getRange: () => ({ from: 0, to: 100, range: 100 }) }) },
    widget: { getName: () => 'main', getBounding: () => ({ left: 0, top: 0 }), dispatchEvent: (n, ev) => handlers.get(n)?.(ev) ?? false }
  });
  chartEvent._makeWidgetEvent = ev => ev;

  const downConsumed = chartEvent.mouseDownEvent({ x: 100, y: 120, pageX: 100, pageY: 120 });
  assert.equal(downConsumed, true);
  assert.equal(chartEvent._startScrollCoordinate, null);
  assert.equal(startScrollCalls, 0);

  // Drag > 6px consumes pressedMouseMoveEvent (prevents chart pan) and live-previews P2
  const moveConsumed = handlers.get('pressedMouseMoveEvent')({ x: 260, y: 300, pageX: 260, pageY: 300 });
  assert.equal(moveConsumed, true);
  assert.equal(progress.instance.points.length, 2);
  assert.deepEqual(progress.instance.points[0], { dataIndex: 10, value: 120 });
  assert.deepEqual(progress.instance.points[1], { dataIndex: 26, value: 300 });
  assert.ok(updates >= 1);

  // MouseUp completes P2 and fires onDrawEnd
  handlers.get('mouseUpEvent')({ x: 280, y: 320, pageX: 280, pageY: 320 });
  assert.equal(completed, true);
  assert.equal(drawEndCalled, true);
  assert.equal(progress, null);
});

test('resolveOverlayCursor & OverlayView hover/press set exact resize and grab/grabbing cursors', () => {
  const { resolveOverlayCursor, OverlayView } = loadPatchedInternals();
  const unlocked = { lock: false, isDrawing: () => false };
  const locked = { lock: true, isDrawing: () => false };
  const drawing = { lock: false, isDrawing: () => true };

  assert.equal(resolveOverlayCursor(drawing, 2, 'rectangle-nw', false), 'crosshair');
  assert.equal(resolveOverlayCursor(locked, 2, 'rectangle-nw', false), 'default');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'rectangle-nw', false), 'nwse-resize');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'rectangle-se', true), 'nwse-resize');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'rectangle-ne', false), 'nesw-resize');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'rectangle-sw', false), 'nesw-resize');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'rectangle-n', false), 'ns-resize');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'rectangle-s', false), 'ns-resize');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'position-target', false), 'ns-resize');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'position-stop', false), 'ns-resize');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'position-target-handle', false), 'ns-resize');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'position-stop-handle', false), 'ns-resize');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'rectangle-w', false), 'ew-resize');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'rectangle-e', false), 'ew-resize');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'position-width', false), 'ew-resize');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'position-width-handle', false), 'ew-resize');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'rectangle-body', false), 'grab');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'rectangle-body', true), 'grabbing');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'rectangle-center', false), 'grab');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'position-body', false), 'grab');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'position-body', true), 'grabbing');
  assert.equal(resolveOverlayCursor(unlocked, 2, 'position-entry', false), 'grab');
  assert.equal(resolveOverlayCursor(unlocked, 1, 'overlay_point_0', false), 'move');
  assert.equal(resolveOverlayCursor(unlocked, 2, '', false), 'grab');
  assert.equal(resolveOverlayCursor(unlocked, 2, '', true), 'grabbing');

  // Verify live DOM cursor updates on figure hover -> mousedown -> mouseup -> empty canvas
  const container = { style: { cursor: 'crosshair' } };
  let pressed = { instance: null };
  let hover = { instance: null };
  const handlers = new Map();
  const view = Object.create(OverlayView.prototype);
  view.registerEvent = function (name, fn) { handlers.set(name, fn); return this; };
  view._coordinateToPoint = () => ({ dataIndex: 0, value: 100 });
  view.getWidget = () => ({
    getContainer: () => container,
    getPane: () => ({
      getId: () => 'candle_pane',
      getChart: () => ({
        getChartStore: () => ({
          getOverlayStore: () => ({
            getProgressInstanceInfo: () => null,
            getPressedInstanceInfo: () => pressed,
            setPressedInstanceInfo: info => { pressed = info; },
            getHoverInstanceInfo: () => hover,
            setHoverInstanceInfo: info => { hover = info; }
          }),
          getTooltipStore: () => ({ getActiveIcon: () => null })
        })
      })
    })
  });
  view._initEvent();

  const rectOv = { lock: false, isDrawing: () => false, startPressedMove() {} };
  view._figureMouseMoveEvent(rectOv, 2, 'rectangle-nw', 0, 0)({});
  assert.equal(container.style.cursor, 'nwse-resize');

  view._figureMouseMoveEvent(rectOv, 2, 'rectangle-body', 0, 0)({});
  assert.equal(container.style.cursor, 'grab');

  view._figureMouseDownEvent(rectOv, 2, 'rectangle-body', 0, 0)({});
  assert.equal(container.style.cursor, 'grabbing');

  handlers.get('mouseUpEvent')({});
  assert.equal(container.style.cursor, 'grab');

  handlers.get('mouseMoveEvent')({});
  assert.equal(container.style.cursor, 'crosshair');
});

test('segment clips far off-screen anchors to viewport bounds while preserving straddling lines', () => {
  const { segment } = loadPatchedInternals();
  const bounding = { width: 1000, height: 500 };

  // Left anchor far off-screen (-50000), right anchor on-screen (400) -> visible clipped portion
  const straddle = segment.createPointFigures({
    coordinates: [{ x: -50000, y: 100 }, { x: 400, y: 300 }],
    bounding
  });
  assert.equal(straddle.length, 1);
  const [p0, p1] = straddle[0].attrs.coordinates;
  assert.ok(p0.x >= -2.01 && p0.x <= 1002.01);
  assert.ok(Math.abs(p1.x - 400) < 1e-6 && Math.abs(p1.y - 300) < 1e-6);

  // Both anchors completely off-screen left -> returns empty
  const offLeft = segment.createPointFigures({
    coordinates: [{ x: -500, y: 100 }, { x: -50, y: 200 }],
    bounding
  });
  assert.equal(offLeft.length, 0);
});

test('fibonacciLine spans anchor width, uses high-contrast transparent labels, and skips colliding labels on zoom-out', () => {
  const { fibonacciLine } = loadPatchedInternals();
  const bounding = { width: 1000, height: 500 };
  const baseParams = {
    bounding,
    precision: { price: 2, excludePriceVolumeMax: 2 },
    thousandsSeparator: ',',
    decimalFoldThreshold: 3,
    defaultStyles: { line: { color: '#2962ff' } },
    yAxis: { isInCandle: () => true }
  };

  // Normal view: lines span anchor X [200, 500], NOT [0, 1000], and labels have transparent bg + line color
  const normal = fibonacciLine.createPointFigures({
    ...baseParams,
    coordinates: [{ x: 200, y: 100 }, { x: 500, y: 380 }],
    overlay: { points: [{ value: 700 }, { value: 600 }], styles: { line: { color: '#26a69a' } } }
  });
  assert.equal(normal.length, 2);
  assert.equal(normal[0].attrs.length, 7);
  for (const line of normal[0].attrs) {
    assert.equal(line.coordinates[0].x, 200);
    assert.equal(line.coordinates[1].x, 500);
  }
  assert.equal(normal[1].styles.backgroundColor, 'transparent');
  assert.equal(normal[1].styles.color, '#26a69a');
  assert.equal(normal[1].attrs.length, 7);

  // Tightly compressed vertical span (zoomed out: 25px total height) -> skips colliding labels!
  const compressed = fibonacciLine.createPointFigures({
    ...baseParams,
    coordinates: [{ x: 300, y: 200 }, { x: 302, y: 225 }],
    overlay: { points: [{ value: 700 }, { value: 600 }], styles: { line: { color: '#26a69a' } } }
  });
  assert.equal(compressed.length, 2);
  // Horizontal span expanded to >= 12px so zoomed-out fib stays visible
  assert.ok(compressed[0].attrs[0].coordinates[1].x - compressed[0].attrs[0].coordinates[0].x >= 12);
  // Only non-overlapping priority labels placed (0% and 100%, 25px apart >= 14px)
  assert.ok(compressed[1].attrs.length < 7 && compressed[1].attrs.length >= 2);
  const ys = compressed[1].attrs.map(t => t.y);
  for (let i = 0; i < ys.length; i++) {
    for (let j = i + 1; j < ys.length; j++) {
      assert.ok(Math.abs(ys[i] - ys[j]) >= 14, `Labels collided: ${ys[i]} vs ${ys[j]}`);
    }
  }

  // Completely off-screen left -> returns empty (no phantom 100%-width lines)
  const offScreen = fibonacciLine.createPointFigures({
    ...baseParams,
    coordinates: [{ x: -400, y: 100 }, { x: -100, y: 300 }],
    overlay: { points: [{ value: 700 }, { value: 600 }], styles: {} }
  });
  assert.equal(offScreen.length, 0);
});

test('DrawWidget, Pane, and SeparatorPane skip redundant DOM style writes and sync clientWidth/Height reflows', () => {
  const { DrawWidget, Pane, SeparatorPane } = loadPatchedInternals();
  let styleWrites = 0;
  let layoutReads = 0;
  const makeContainer = () => {
    const store = { left: '', width: '', height: '', marginLeft: '', backgroundColor: '' };
    const style = new Proxy(store, {
      set(target, prop, value) {
        styleWrites++;
        target[prop] = value;
        return true;
      }
    });
    return {
      style,
      get clientWidth() { layoutReads++; return 900; },
      get clientHeight() { layoutReads++; return 400; }
    };
  };

  // DrawWidget: first update sets styles, 20 repeated updates with same bounding do 0 DOM writes & 0 layout reads
  const widget = Object.create(DrawWidget.prototype);
  widget._mainCanvas = { update() {} };
  widget._overlayCanvas = { update() {} };
  const wContainer = makeContainer();
  const bounding = { left: 0, width: 900, height: 400 };
  widget.updateImp(wContainer, bounding, 4);
  const writesAfterFirst = styleWrites;
  for (let i = 0; i < 20; i++) widget.updateImp(wContainer, bounding, 4);
  assert.equal(styleWrites, writesAfterFirst, 'Repeated DrawWidget updates must not rewrite unchanged styles');
  assert.equal(layoutReads, 0, 'DrawWidget must not force clientWidth/clientHeight reflows');

  // Pane: zero clientHeight reads and zero redundant writes
  const pane = Object.create(Pane.prototype);
  pane._bounding = { height: 400 };
  pane._container = makeContainer();
  pane.updateImp = () => {};
  pane.update(4);
  const paneWrites = styleWrites;
  for (let i = 0; i < 20; i++) pane.update(4);
  assert.equal(styleWrites, paneWrites);
  assert.equal(layoutReads, 0);

  // SeparatorPane: zero redundant writes across 20 updates
  const sep = Object.create(SeparatorPane.prototype);
  sep.getChart = () => ({ getStyles: () => ({ separator: { color: '#222', size: 1 } }) });
  sep._separatorWidget = { update() {} };
  const sContainer = makeContainer();
  sep.updateImp(4, sContainer, { left: 0, width: 900, height: 1 });
  const sepWrites = styleWrites;
  for (let i = 0; i < 20; i++) sep.updateImp(4, sContainer, { left: 0, width: 900, height: 1 });
  assert.equal(styleWrites, sepWrites);
});

test('SyntheticEvent._makeCompatEvent caches target getBoundingClientRect across mousemove bursts and refreshes on mousedown', () => {
  let rectCalls = 0;
  const { SyntheticEvent } = loadPatchedInternals({
    window: { navigator: { userAgent: '' } }
  });
  const se = Object.create(SyntheticEvent.prototype);
  se._target = {
    getBoundingClientRect() {
      rectCalls++;
      return { left: 40, top: 20 };
    },
    ownerDocument: {
      documentElement: { addEventListener() {}, removeEventListener() {} }
    }
  };
  se._handler = {
    mouseDownEvent() {},
    pressedMouseMoveEvent() {},
    mouseUpEvent() {},
    mouseClickEvent() {},
    mouseDoubleClickEvent() {}
  };
  se._cachedTargetRect = null;
  se._cachedTargetRectTime = 0;
  se._unsubscribeRootMouseEvents = null;
  se._clickTimeoutId = null;
  se._lastTouchEventTimeStamp = 0;

  for (let i = 0; i < 25; i++) {
    const ev = se._makeCompatEvent({ type: 'mousemove', clientX: 100 + i, clientY: 50, pageX: 100 + i, pageY: 50 });
    assert.equal(ev.x, 60 + i);
    assert.equal(ev.y, 30);
  }
  assert.equal(rectCalls, 1, '25 consecutive mousemove events must hit cached rect (1 getBoundingClientRect call)');

  // mousedown invalidates cache and refreshes once
  se._mouseDownHandler({ type: 'mousedown', button: 0, clientX: 100, clientY: 50, pageX: 100, pageY: 50, timeStamp: 2000 });
  assert.equal(rectCalls, 2);
});

test('CandleBarView.drawImp uses fast batched fillRect coalescing when barSpace < 2 (4,000 bars)', () => {
  const { CandleBarView, CandleType } = loadPatchedInternals();
  const visibleList = Array.from({ length: 4000 }, (_, i) => ({
    dataIndex: i,
    x: i * 0.25,
    data: { open: 100, high: 110, low: 90, close: i % 2 ? 105 : 95 }
  }));

  let createFigureCalls = 0;
  let fillRectCalls = 0;
  const ctx = {
    fillStyle: '',
    fillRect() { fillRectCalls++; }
  };

  const view = Object.create(CandleBarView.prototype);
  view.createFigure = () => { createFigureCalls++; return { draw() {} }; };
  view.getWidget = () => ({
    getPane: () => ({
      getId: () => 'candle_pane',
      getAxisComponent: () => ({ convertToPixel: v => 300 - v }),
      getChart: () => ({
        getChartStore: () => ({
          getStyles: () => ({
            candle: {
              type: CandleType.CandleSolid,
              bar: { upColor: '#26a69a', downColor: '#ef5350', noChangeColor: '#888', upWickColor: '#26a69a', downWickColor: '#ef5350', noChangeWickColor: '#888' }
            }
          }),
          getTimeScaleStore: () => ({ getBarSpace: () => ({ bar: 0.25, gapBar: 1, halfGapBar: 0 }) }),
          getVisibleDataList: () => visibleList
        })
      })
    })
  });

  view.drawImp(ctx);
  assert.equal(createFigureCalls, 0, 'Zoomed-out CandleSolid must skip per-bar Figure allocations');
  assert.ok(fillRectCalls > 0 && fillRectCalls <= 1001, `Expected column-coalesced fillRect calls (<=1001), got ${fillRectCalls}`);
});

test('VOL indicator calc is O(1) incremental on live ticks and 1-bar appends without drift', () => {
  const { volume } = loadPatchedInternals();
  const baseBars = Array.from({ length: 200 }, (_, i) => ({
    timestamp: 1000 + i * 60000,
    volume: 100 + (i % 17) * 13
  }));
  const indicator = {
    calcParams: [5, 10, 20],
    figures: [{ key: 'ma1' }, { key: 'ma2' }, { key: 'ma3' }, { key: 'volume' }]
  };

  // Initial calc over 199 bars
  const live = baseBars.slice(0, 199).map(b => ({ ...b }));
  const r1 = volume.calc(live, indicator);
  // Same-bar ticks must reuse result array in place without accumulating drift
  live[198] = { ...baseBars[198], volume: 9999 };
  const r2 = volume.calc(live, indicator);
  assert.equal(r2, r1, 'Same-bar tick should reuse cached result array');
  live[198] = { ...baseBars[198] };
  volume.calc(live, indicator);
  // Single-bar append
  live.push({ ...baseBars[199] });
  const r3 = volume.calc(live, indicator);
  assert.equal(r3, r1, 'Single-bar append should reuse cached result array');

  // Compare bit-for-bit against fresh cold calculation
  const freshIndicator = {
    calcParams: [5, 10, 20],
    figures: [{ key: 'ma1' }, { key: 'ma2' }, { key: 'ma3' }, { key: 'volume' }]
  };
  const expected = volume.calc(baseBars, freshIndicator);
  assert.deepEqual(structuredClone(r3), structuredClone(expected));
});

test('ChartImp._measurePaneWidth caches container clientWidth and skips unchanged bounding writes', () => {
  const { ChartImp } = loadPatchedInternals();
  let widthReads = 0;
  let setBoundingCalls = 0;
  let totalBarSpaceCalls = 0;
  const chart = Object.create(ChartImp.prototype);
  chart._container = { get clientWidth() { widthReads++; return 1200; } };
  chart._drawPanes = [
    {
      getId: () => 'candle_pane',
      getAxisComponent: () => ({ getAutoSize: () => 68 }),
      setBounding() { setBoundingCalls++; }
    }
  ];
  chart._separatorPanes = new Map();
  chart._chartStore = {
    getStyles: () => ({ yAxis: { position: 'right', inside: false }, separator: { fill: true } }),
    getTimeScaleStore: () => ({ setTotalBarSpace() { totalBarSpaceCalls++; } })
  };

  for (let i = 0; i < 20; i++) chart._measurePaneWidth();
  assert.equal(widthReads, 1, '20 consecutive _measurePaneWidth calls must read clientWidth once');
  assert.equal(setBoundingCalls, 1, 'Unchanged pane geometry must skip redundant setBounding calls');
  assert.equal(totalBarSpaceCalls, 1);

  // resize invalidates cache
  chart.adjustPaneViewport = () => {};
  chart.resize();
  chart._measurePaneWidth();
  assert.equal(widthReads, 2);
});
