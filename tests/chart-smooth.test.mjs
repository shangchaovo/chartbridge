import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_BAR_SPACE,
  MAX_BAR_SPACE,
  clampBarSpace,
  normalizeWheelDelta,
  classifyWheelGesture,
  computeFlingVelocity,
  stepKineticInertia,
  attachSmoothNavigation,
  animateChartViewport,
  smoothZoomChart,
  smoothFitChart,
  smoothScrollToRange,
  cancelChartAnimation
} from '../src/chart-smooth.js';
import { bindChartSwipeGuard } from '../src/chart-swipe.js';

function createEventTarget(tagName = 'DIV') {
  const listeners = new Map();
  return {
    tagName,
    nodeType: 1,
    style: {},
    clientWidth: 1000,
    scrollWidth: 1000,
    scrollLeft: 0,
    children: [],
    parentElement: null,
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    closest() { return null; },
    getBoundingClientRect: () => ({ left: 50, top: 0, width: 900, height: 500 }),
    addEventListener(type, fn, opts) {
      const key = `${type}:${Boolean(typeof opts === 'object' ? opts.capture : opts)}`;
      if (!listeners.has(key)) listeners.set(key, new Set());
      listeners.get(key).add(fn);
    },
    removeEventListener(type, fn, opts) {
      const key = `${type}:${Boolean(typeof opts === 'object' ? opts.capture : opts)}`;
      listeners.get(key)?.delete(fn);
    },
    dispatch(type, event, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      for (const fn of [...(listeners.get(key) || [])]) fn(event);
    }
  };
}

function createMockChart({ barSpace = 8, barCount = 500, totalSpace = 900 } = {}) {
  const root = createEventTarget('DIV');
  const mainEl = createEventTarget('DIV');
  const canvasEl = createEventTarget('CANVAS');
  const yAxisEl = createEventTarget('DIV');
  mainEl.parentElement = root;
  canvasEl.parentElement = mainEl;
  yAxisEl.parentElement = root;
  yAxisEl.closest = sel => (sel === '[data-axis="price"]' ? yAxisEl : null);

  let _barSpace = barSpace;
  let _diff = 55 / barSpace;
  let _startDiff = _diff;
  let _scrollEnabled = true;
  let _zoomEnabled = true;
  let _pressedOverlay = null;
  let _progressOverlay = null;
  let _autoScale = false;
  const actions = new Map();
  const data = Array.from({ length: barCount }, (_, i) => ({ timestamp: 1000 + i * 60000 }));

  const timeScaleStore = {
    getBarSpace: () => ({ bar: _barSpace }),
    setBarSpace(space, adjustBeforeFunc) {
      _barSpace = clampBarSpace(space);
      adjustBeforeFunc?.();
    },
    getLastBarRightSideDiffBarCount: () => _diff,
    setLastBarRightSideDiffBarCount(val) { _diff = val; },
    startScroll() { _startDiff = _diff; },
    scroll(distance) {
      const next = _startDiff - distance / _barSpace;
      const clamped = Math.max(-barCount + 2, Math.min(totalSpace / _barSpace - 2, next));
      const changed = clamped !== _diff;
      _diff = clamped;
      if (changed) actions.get('onScroll')?.forEach(fn => fn({ distance }));
    },
    coordinateToFloatIndex(x) {
      const deltaFromRight = (totalSpace - x) / _barSpace;
      return barCount + _diff - deltaFromRight;
    },
    getScrollEnabled: () => _scrollEnabled,
    getZoomEnabled: () => _zoomEnabled,
    adjustVisibleRange() {}
  };

  const overlayStore = {
    getPressedInstanceInfo: () => ({ instance: _pressedOverlay }),
    getProgressInstanceInfo: () => ({ instance: _progressOverlay })
  };

  const actionStore = {
    execute(name, payload) {
      actions.get(name)?.forEach(fn => fn(payload));
    }
  };

  const candlePane = {
    getId: () => 'candle_pane',
    getAxisComponent: () => ({
      setAutoCalcTickFlag(flag) { _autoScale = flag; },
      getAutoCalcTickFlag: () => _autoScale
    })
  };

  const chart = {
    root,
    mainEl,
    canvasEl,
    yAxisEl,
    setOverlayActive(pressed, progress = null) { _pressedOverlay = pressed; _progressOverlay = progress; },
    setScrollEnabled(v) { _scrollEnabled = v; },
    getDom(paneId, pos) {
      if (!paneId) return root;
      if (paneId === 'candle_pane' && pos === 'main') return mainEl;
      if (paneId === 'candle_pane' && pos === 'yAxis') return yAxisEl;
      return null;
    },
    getAllDrawPanes: () => [candlePane],
    getDataList: () => data,
    getBarSpace: () => _barSpace,
    setBarSpace(space) { _barSpace = clampBarSpace(space); },
    setOffsetRightDistance(d) { _diff = d / _barSpace; },
    scrollToRealTime() { _diff = 55 / _barSpace; },
    adjustPaneViewport() {},
    getChartStore: () => ({
      getTimeScaleStore: () => timeScaleStore,
      getOverlayStore: () => overlayStore,
      getActionStore: () => actionStore,
      getTooltipStore: () => ({ recalculateCrosshair() {} })
    }),
    subscribeAction(name, fn) {
      if (!actions.has(name)) actions.set(name, new Set());
      actions.get(name).add(fn);
    },
    unsubscribeAction(name, fn) {
      actions.get(name)?.delete(fn);
    }
  };
  return chart;
}

function createVirtualClock() {
  let time = 1000;
  let nextId = 1;
  const tasks = new Map();
  return {
    now: () => time,
    requestAnimationFrame(fn) {
      const id = nextId++;
      tasks.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) {
      tasks.delete(id);
    },
    step(dt = 16) {
      time += dt;
      const batch = [...tasks.entries()];
      tasks.clear();
      for (const [, fn] of batch) fn(time);
    },
    runFrames(count, dt = 16) {
      for (let i = 0; i < count; i++) this.step(dt);
    },
    pending: () => tasks.size
  };
}

test('normalizeWheelDelta converts line/page modes and flags pinch', () => {
  assert.deepEqual(normalizeWheelDelta({ deltaX: 0, deltaY: -3, deltaMode: 1 }), {
    deltaX: 0, deltaY: -84, isPinch: false, isDiscrete: true
  });
  assert.deepEqual(normalizeWheelDelta({ deltaX: 0, deltaY: -4, deltaMode: 0, ctrlKey: true }), {
    deltaX: 0, deltaY: -4, isPinch: true, isDiscrete: false
  });
});

test('classifyWheelGesture locks trackpad pan across trailing diagonal momentum ticks', () => {
  let res = classifyWheelGesture(24, 3, {}, 1000);
  assert.equal(res.axis, 'pan');

  // Trailing momentum tick with small deltaY > deltaX stays locked to pan!
  res = classifyWheelGesture(1, 3, res.nextState, 1020);
  assert.equal(res.axis, 'pan');

  // Strong deliberate vertical gesture breaks out of pan lock
  res = classifyWheelGesture(2, 40, res.nextState, 1040);
  assert.equal(res.axis, 'zoom');

  // After lock window expires, fresh horizontal swipe locks to pan again
  res = classifyWheelGesture(15, 2, res.nextState, 1250);
  assert.equal(res.axis, 'pan');

  // Pinch always classifies as pinch
  res = classifyWheelGesture(10, -5, res.nextState, 1260, { isPinch: true });
  assert.equal(res.axis, 'pinch');
});

test('computeFlingVelocity ignores pauses >35ms, slow drags <0.32px/ms, and clamps extreme speeds', () => {
  assert.equal(computeFlingVelocity([{ x: 0, t: 100 }, { x: 50, t: 150 }], 160), 1);
  // Paused 45ms (> 35ms) before releasing -> dead stop (0 fling)
  assert.equal(computeFlingVelocity([{ x: 0, t: 100 }, { x: 50, t: 150 }], 195), 0);
  // Gentle drag (0.20 px/ms < 0.32 px/ms) -> dead stop
  assert.equal(computeFlingVelocity([{ x: 0, t: 100 }, { x: 10, t: 150 }], 155), 0);
  // Extreme flick clamped to maxVelocity (5.5)
  assert.equal(computeFlingVelocity([{ x: 0, t: 100 }, { x: 1000, t: 110 }], 112), 5.5);
});

test('stepKineticInertia exponential integral is frame-rate independent', () => {
  const one16ms = stepKineticInertia(2.0, 16);
  const first8ms = stepKineticInertia(2.0, 8);
  const second8ms = stepKineticInertia(first8ms.velocity, 8);
  assert.ok(Math.abs(one16ms.dx - (first8ms.dx + second8ms.dx)) < 1e-9);
  assert.ok(Math.abs(one16ms.velocity - second8ms.velocity) < 1e-9);
});

test('attachSmoothNavigation applies 1:1 synchronous cursor-anchored zoom, pinch, and pan without double-rAF lag', () => {
  const chart = createMockChart({ barSpace: 8 });
  const win = createEventTarget('WINDOW');
  const clock = createVirtualClock();
  const dispose = attachSmoothNavigation(chart, chart.root, {
    window: win,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    now: clock.now
  });

  const store = chart.getChartStore().getTimeScaleStore();
  const anchorClientX = 350; // relative anchorX = 350 - 50 = 300
  const anchorBefore = store.coordinateToFloatIndex(300);

  let prevented = false;
  let stopped = false;
  chart.root.dispatch('wheel', {
    target: chart.canvasEl,
    deltaX: 0,
    deltaY: -120,
    deltaMode: 0,
    clientX: anchorClientX,
    cancelable: true,
    preventDefault() { prevented = true; },
    stopPropagation() { stopped = true; }
  }, true);

  assert.equal(prevented, true);
  assert.equal(stopped, true);
  // 1:1 immediate zoom (zero trailing lerp rAF queued!)
  assert.equal(clock.pending(), 0);
  assert.ok(chart.getBarSpace() > 9.5, `Expected immediate 1:1 zoom in, got ${chart.getBarSpace()}`);
  const anchorAfter = store.coordinateToFloatIndex(300);
  assert.ok(Math.abs(anchorAfter - anchorBefore) < 1e-4, `Anchor drifted: ${anchorBefore} -> ${anchorAfter}`);

  // Pinch zoom out (ctrlKey: true) applies immediately with zero rAF tail
  const spaceBeforePinch = chart.getBarSpace();
  chart.root.dispatch('wheel', {
    target: chart.canvasEl,
    deltaX: 0,
    deltaY: 20,
    deltaMode: 0,
    ctrlKey: true,
    clientX: anchorClientX,
    cancelable: true,
    preventDefault() {},
    stopPropagation() {}
  }, true);
  assert.equal(clock.pending(), 0);
  assert.ok(chart.getBarSpace() < spaceBeforePinch);

  // Horizontal 2-finger trackpad pan applies immediately with zero extra rAF
  const diffBeforePan = store.getLastBarRightSideDiffBarCount();
  clock.step(100);
  chart.root.dispatch('wheel', {
    target: chart.canvasEl,
    deltaX: 30,
    deltaY: 0,
    deltaMode: 0,
    clientX: anchorClientX,
    cancelable: true,
    preventDefault() {},
    stopPropagation() {}
  }, true);
  assert.equal(clock.pending(), 0);
  assert.notEqual(store.getLastBarRightSideDiffBarCount(), diffBeforePan);

  // Wheel over Y-axis is left untouched for price-axis zoom
  let yAxisPrevented = false;
  chart.root.dispatch('wheel', {
    target: chart.yAxisEl,
    deltaX: 0,
    deltaY: -100,
    deltaMode: 0,
    clientX: 980,
    cancelable: true,
    preventDefault() { yAxisPrevented = true; }
  }, true);
  assert.equal(yAxisPrevented, false);

  dispose();
});

test('attachSmoothNavigation applies kinetic drag inertia on pan release and ignores overlay drags', () => {
  const chart = createMockChart({ barSpace: 8 });
  const win = createEventTarget('WINDOW');
  const clock = createVirtualClock();
  const dispose = attachSmoothNavigation(chart, chart.root, {
    window: win,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    now: clock.now
  });
  const store = chart.getChartStore().getTimeScaleStore();

  // Normal pan drag + release -> flings smoothly
  chart.root.dispatch('mousedown', { button: 0, clientX: 200, target: chart.canvasEl }, false);
  store.startScroll();
  clock.step(16);
  win.dispatch('mousemove', { clientX: 240 }, false);
  store.scroll(40);
  clock.step(16);
  win.dispatch('mousemove', { clientX: 300 }, false);
  store.scroll(100);
  const diffAtRelease = store.getLastBarRightSideDiffBarCount();
  win.dispatch('mouseup', { clientX: 300 }, false);

  assert.equal(clock.pending(), 1, 'Expected kinetic fling rAF scheduled');
  clock.runFrames(10, 16);
  assert.ok(store.getLastBarRightSideDiffBarCount() < diffAtRelease - 5, 'Expected chart to glide further after release');

  // Pointer down cancels active fling immediately
  chart.root.dispatch('mousedown', { button: 0, clientX: 300, target: chart.canvasEl }, false);
  assert.equal(clock.pending(), 0, 'Expected mousedown to cancel fling');
  win.dispatch('mouseup', { clientX: 300 }, false);

  // Overlay drag MUST NOT trigger fling
  chart.setOverlayActive({ id: 'trend_1' });
  chart.root.dispatch('mousedown', { button: 0, clientX: 200, target: chart.canvasEl }, false);
  clock.step(16);
  win.dispatch('mousemove', { clientX: 320 }, false);
  win.dispatch('mouseup', { clientX: 320 }, false);
  assert.equal(clock.pending(), 0, 'Overlay drag must never trigger kinetic fling');

  dispose();
});

test('attachSmoothNavigation suppresses kinetic drag/fling when isToolActive() is true', () => {
  const chart = createMockChart({ barSpace: 8 });
  const win = createEventTarget('WINDOW');
  const clock = createVirtualClock();
  let toolActive = true;
  const dispose = attachSmoothNavigation(chart, chart.root, {
    window: win,
    isToolActive: () => toolActive,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    now: clock.now
  });
  const store = chart.getChartStore().getTimeScaleStore();

  chart.root.dispatch('mousedown', { button: 0, clientX: 200, target: chart.canvasEl }, false);
  store.startScroll();
  clock.step(16);
  win.dispatch('mousemove', { clientX: 340 }, false);
  store.scroll(140);
  win.dispatch('mouseup', { clientX: 340 }, false);
  assert.equal(clock.pending(), 0, 'Armed drawing tool must suppress kinetic fling');

  // Once tool is disarmed, kinetic fling resumes normally
  toolActive = false;
  chart.root.dispatch('mousedown', { button: 0, clientX: 200, target: chart.canvasEl }, false);
  store.startScroll();
  clock.step(16);
  win.dispatch('mousemove', { clientX: 340 }, false);
  store.scroll(140);
  win.dispatch('mouseup', { clientX: 340 }, false);
  assert.equal(clock.pending(), 1, 'Disarmed tool should allow kinetic fling');

  dispose();
});

test('smoothFitChart, smoothZoomChart, and smoothScrollToRange animate smoothly and respect MIN_BAR_SPACE = 0.25', () => {
  const chart = createMockChart({ barSpace: 10, barCount: 3000, totalSpace: 900 });
  const clock = createVirtualClock();

  // Fit 3000 bars into ~820px -> target barSpace ~0.273 (< 1, >= 0.25)
  smoothFitChart(chart, {
    barCount: 3000,
    width: 900,
    duration: 200,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    now: clock.now
  });
  clock.runFrames(5, 20);
  assert.ok(chart.getBarSpace() < 10 && chart.getBarSpace() > 0.273, 'Mid-animation barSpace should ease smoothly');
  clock.runFrames(10, 20);
  assert.ok(chart.getBarSpace() >= MIN_BAR_SPACE && chart.getBarSpace() < 0.35);
  assert.equal(chart.getAllDrawPanes()[0].getAxisComponent().getAutoCalcTickFlag(), true);

  // Rapid smoothZoomChart calls accumulate cleanly
  smoothZoomChart(chart, 1, { duration: 160, requestAnimationFrame: clock.requestAnimationFrame, cancelAnimationFrame: clock.cancelAnimationFrame, now: clock.now });
  smoothZoomChart(chart, 1, { duration: 160, requestAnimationFrame: clock.requestAnimationFrame, cancelAnimationFrame: clock.cancelAnimationFrame, now: clock.now });
  clock.runFrames(12, 16);
  assert.ok(chart.getBarSpace() > 0.35);

  // smoothScrollToRange
  smoothScrollToRange(chart, 50, { width: 900, duration: 160, requestAnimationFrame: clock.requestAnimationFrame, cancelAnimationFrame: clock.cancelAnimationFrame, now: clock.now });
  clock.runFrames(12, 16);
  assert.ok(Math.abs(chart.getBarSpace() - (835 / 50)) < 0.05);

  cancelChartAnimation(chart);
  assert.equal(clampBarSpace(999), MAX_BAR_SPACE);
});

test('bindChartSwipeGuard fast-paths #chart subtrees with zero scrollWidth reads and guards trailing momentum', () => {
  const area = createEventTarget('DIV');
  const chartHost = createEventTarget('DIV');
  let layoutReads = 0;
  Object.defineProperty(chartHost, 'scrollWidth', { get() { layoutReads++; return 1000; } });
  chartHost.parentElement = area;
  const canvas = createEventTarget('CANVAS');
  canvas.parentElement = chartHost;
  canvas.closest = sel => (sel === '#chart, #chart-secondary' ? chartHost : null);
  const unbind = bindChartSwipeGuard(area);

  let prevented1 = false;
  area.dispatch('wheel', {
    target: canvas,
    deltaX: 20,
    deltaY: 2,
    cancelable: true,
    preventDefault() { prevented1 = true; }
  }, true);
  assert.equal(prevented1, true);
  assert.equal(layoutReads, 0, 'Fast-path inside #chart must never read scrollWidth');

  // Trailing diagonal momentum tick still guarded within 65ms lock window
  let prevented2 = false;
  area.dispatch('wheel', {
    target: canvas,
    deltaX: 3,
    deltaY: 5,
    cancelable: true,
    preventDefault() { prevented2 = true; }
  }, true);
  assert.equal(prevented2, true);
  assert.equal(layoutReads, 0);

  unbind();
});
