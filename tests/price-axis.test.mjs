import test from 'node:test';
import assert from 'node:assert/strict';
import {
  nextPriceRange,
  wheelScale,
  scalePriceRangeByPixels,
  findPriceAxisPane,
  bindSmoothPriceAxis
} from '../src/price-axis.js';

test('wheel up shrinks the price range around its midpoint and wheel down expands it', () => {
  const range = { from: 100, to: 200, range: 100, realFrom: 100, realTo: 200, realRange: 100 };
  const zoomIn = nextPriceRange(range, wheelScale({ deltaX: 0, deltaY: -100, deltaMode: 0 }));
  const zoomOut = nextPriceRange(range, wheelScale({ deltaX: 0, deltaY: 100, deltaMode: 0 }));
  assert.ok(zoomIn.range < range.range);
  assert.ok(zoomOut.range > range.range);
  assert.ok(Math.abs((zoomIn.from + zoomIn.to) / 2 - 150) < 1e-9);
  assert.equal(zoomIn.realRange, zoomIn.realTo - zoomIn.realFrom);
});

test('a horizontal wheel is left to the time axis', () => {
  assert.equal(wheelScale({ deltaX: 40, deltaY: 5, deltaMode: 0 }), 0);
  assert.equal(nextPriceRange({ from: 1, to: 2, range: 1 }, 0), null);
});

test('scalePriceRangeByPixels scales exponentially around midpoint without inversion', () => {
  const base = { from: 100, to: 200, range: 100, realFrom: 100, realTo: 200, realRange: 100 };
  const expanded = scalePriceRangeByPixels(base, 120);
  const shrunk = scalePriceRangeByPixels(base, -120);
  assert.ok(expanded.range > base.range);
  assert.ok(shrunk.range < base.range && shrunk.range > 0);
  assert.ok(Math.abs((expanded.from + expanded.to) / 2 - 150) < 1e-9);
  assert.ok(Math.abs(expanded.range * shrunk.range - base.range * base.range) < 1e-6);
});

test('findPriceAxisPane resolves target via DOM containment with zero getBoundingClientRect calls', () => {
  let rectCalls = 0;
  const yAxisEl = {
    contains: node => node === yAxisEl || node === child,
    getBoundingClientRect() { rectCalls++; return { left: 900, right: 980, top: 0, bottom: 500 }; }
  };
  const child = {};
  const pane = { getId: () => 'candle_pane' };
  const chart = {
    getAllDrawPanes: () => [pane],
    getDom: (id, pos) => (id === 'candle_pane' && pos === 'yAxis' ? yAxisEl : null)
  };
  assert.equal(findPriceAxisPane(chart, { target: child }), pane);
  assert.equal(findPriceAxisPane(chart, { target: {} }), null);
  assert.equal(rectCalls, 0);
});

test('bindSmoothPriceAxis handles rAF wheel zoom, exponential drag scaling, and double-click auto-fit', () => {
  const listeners = new Map();
  const mkTarget = () => ({
    addEventListener(type, fn, opts) {
      const k = `${type}:${Boolean(typeof opts === 'object' ? opts.capture : opts)}`;
      if (!listeners.has(k)) listeners.set(k, new Set());
      listeners.get(k).add(fn);
    },
    removeEventListener(type, fn, opts) {
      const k = `${type}:${Boolean(typeof opts === 'object' ? opts.capture : opts)}`;
      listeners.get(k)?.delete(fn);
    },
    emit(type, ev, capture = false) {
      const k = `${type}:${Boolean(capture)}`;
      for (const fn of [...(listeners.get(k) || [])]) fn(ev);
    }
  });
  const root = mkTarget();
  const win = mkTarget();
  const yAxisEl = { contains: n => n === yAxisEl };

  let currentRange = { from: 100, to: 200, range: 100, realFrom: 100, realTo: 200, realRange: 100 };
  let autoCalc = false;
  let updates = 0;
  const yAxis = {
    getScrollZoomEnabled: () => true,
    getRange: () => currentRange,
    setRange(r) { currentRange = r; autoCalc = false; },
    convertToRealValue: v => v,
    getAutoCalcTickFlag: () => autoCalc,
    setAutoCalcTickFlag(v) { autoCalc = v; },
    isReverse: () => false
  };
  const pane = { getId: () => 'candle_pane', getAxisComponent: () => yAxis };
  const chart = {
    getDom: (id, pos) => (!id ? root : (id === 'candle_pane' && pos === 'yAxis' ? yAxisEl : null)),
    getAllDrawPanes: () => [pane],
    adjustPaneViewport() { updates++; }
  };

  let time = 1000;
  let rafId = 1;
  const queue = new Map();
  const unbind = bindSmoothPriceAxis(chart, {
    window: win,
    now: () => time,
    requestAnimationFrame: fn => { const id = rafId++; queue.set(id, fn); return id; },
    cancelAnimationFrame: id => queue.delete(id)
  });

  // Wheel zoom applies immediately 1:1 (zero trailing rAF lerp)
  root.emit('wheel', { target: yAxisEl, deltaX: 0, deltaY: -100, deltaMode: 0, cancelable: true, preventDefault() {}, stopPropagation() {} }, true);
  assert.equal(queue.size, 0);
  assert.ok(currentRange.range < 90 && updates === 1);

  // Drag expand applies immediately 1:1 on mousemove (zero double-rAF lag)
  const rangeBeforeDrag = currentRange.range;
  root.emit('mousedown', { button: 0, target: yAxisEl, clientY: 200, cancelable: true, preventDefault() {}, stopPropagation() {} }, true);
  win.emit('mousemove', { clientY: 320 }, false);
  assert.equal(queue.size, 0);
  assert.ok(currentRange.range > rangeBeforeDrag);
  win.emit('mouseup', {}, false);

  // Double-click auto-fit
  root.emit('dblclick', { target: yAxisEl }, true);
  assert.equal(autoCalc, true);

  unbind();
});
