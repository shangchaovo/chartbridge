// TradingView-grade 1:1 cursor-locked chart navigation:
// - Direct synchronous wheel/trackpad pan & pinch zoom (zero double-rAF, zero rubbery lerp tail;
//   KLineCharts Canvas._executeListener already batches paints to requestAnimationFrame)
// - Responsive trackpad gesture axis locking (65ms window, 2.0x orthogonal breakout)
// - Crisp, controlled kinetic drag inertia (dead stop when cursor pauses >35ms before release)
// - Snappy ease-out viewport animations for fitChart, zoomChart, and range buttons

export const MIN_BAR_SPACE = 0.25;
export const MAX_BAR_SPACE = 50;

const GESTURE_LOCK_MS = 65;
const GESTURE_BREAKOUT_RATIO = 2.0;
const GESTURE_BREAKOUT_MIN_PX = 10;
const LINE_DELTA_PX = 28;
const PAGE_DELTA_PX = 320;
const WHEEL_ZOOM_SENSITIVITY = 0.0022;
const PINCH_ZOOM_SENSITIVITY = 0.011;
const MAX_EVENT_LOG_STEP = 0.42;
const FLING_SAMPLE_WINDOW_MS = 90;
const FLING_STALE_MS = 35;
const FLING_MIN_VELOCITY = 0.32; // px/ms
const FLING_MAX_VELOCITY = 5.5;  // px/ms
const FLING_STOP_VELOCITY = 0.025; // px/ms
const FLING_TAU_MS = 140;

const activeAnimations = new WeakMap();
const activeNavigation = new WeakMap();

export function clampBarSpace(value, min = MIN_BAR_SPACE, max = MAX_BAR_SPACE) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function easeOutCubic(t) {
  const x = Math.min(1, Math.max(0, t));
  return 1 - (1 - x) ** 3;
}

export function normalizeWheelDelta(event) {
  const mode = event?.deltaMode || 0;
  const scale = mode === 1 ? LINE_DELTA_PX : mode === 2 ? PAGE_DELTA_PX : 1;
  const rawX = Number(event?.deltaX) || 0;
  const rawY = Number(event?.deltaY) || 0;
  return {
    deltaX: Number.isFinite(rawX) ? rawX * scale : 0,
    deltaY: Number.isFinite(rawY) ? rawY * scale : 0,
    isPinch: Boolean(event?.ctrlKey),
    isDiscrete: mode !== 0 || (rawX === 0 && Math.abs(rawY) >= 40)
  };
}

// Responsive trackpad axis locking prevents diagonal swipes and trailing
// momentum ticks from flickering between pan and zoom without feeling stuck.
export function classifyWheelGesture(deltaX, deltaY, state = {}, now = Date.now(), options = {}) {
  const lockWindowMs = options.lockWindowMs ?? GESTURE_LOCK_MS;
  const isPinch = Boolean(options.isPinch);
  const shiftKey = Boolean(options.shiftKey);

  if (isPinch) {
    return {
      axis: 'pinch',
      nextState: { axis: 'pinch', lastTime: now }
    };
  }

  const absX = Math.abs(deltaX);
  const absY = Math.abs(deltaY);

  if (shiftKey && absY > 0) {
    return {
      axis: 'pan',
      nextState: { axis: 'pan', lastTime: now }
    };
  }

  const active = state?.axis && state.axis !== 'pinch' && (now - (state.lastTime || 0)) <= lockWindowMs;
  if (active) {
    if (state.axis === 'pan') {
      if (absY > absX * GESTURE_BREAKOUT_RATIO && absY > GESTURE_BREAKOUT_MIN_PX) {
        return { axis: 'zoom', nextState: { axis: 'zoom', lastTime: now } };
      }
      return { axis: 'pan', nextState: { axis: 'pan', lastTime: now } };
    }
    if (state.axis === 'zoom') {
      if (absX > absY * GESTURE_BREAKOUT_RATIO && absX > GESTURE_BREAKOUT_MIN_PX) {
        return { axis: 'pan', nextState: { axis: 'pan', lastTime: now } };
      }
      return { axis: 'zoom', nextState: { axis: 'zoom', lastTime: now } };
    }
  }

  if (absX === 0 && absY === 0) {
    return { axis: null, nextState: { axis: null, lastTime: now } };
  }

  const axis = absX > absY * 1.15 ? 'pan' : absY > absX * 1.15 ? 'zoom' : (absX > absY ? 'pan' : 'zoom');
  return { axis, nextState: { axis, lastTime: now } };
}

export function computeFlingVelocity(samples, releaseTime, options = {}) {
  if (!Array.isArray(samples) || samples.length < 2) return 0;
  const windowMs = options.windowMs ?? FLING_SAMPLE_WINDOW_MS;
  const staleMs = options.staleMs ?? FLING_STALE_MS;
  const minVelocity = options.minVelocity ?? FLING_MIN_VELOCITY;
  const maxVelocity = options.maxVelocity ?? FLING_MAX_VELOCITY;

  const latest = samples[samples.length - 1];
  if (!latest || (releaseTime - latest.t) > staleMs) return 0;

  let oldest = latest;
  for (let i = samples.length - 2; i >= 0; i--) {
    const sample = samples[i];
    if ((latest.t - sample.t) > windowMs) break;
    oldest = sample;
  }

  const dt = latest.t - oldest.t;
  if (!(dt > 0)) return 0;
  const raw = (latest.x - oldest.x) / dt;
  if (!Number.isFinite(raw) || Math.abs(raw) < minVelocity) return 0;
  return Math.sign(raw) * Math.min(maxVelocity, Math.abs(raw));
}

export function stepKineticInertia(velocity, dtMs, options = {}) {
  const tau = options.tauMs ?? FLING_TAU_MS;
  const stopVelocity = options.stopVelocity ?? FLING_STOP_VELOCITY;
  const dt = Math.min(48, Math.max(0.5, Number(dtMs) || 16.67));
  if (!Number.isFinite(velocity) || Math.abs(velocity) < stopVelocity) {
    return { dx: 0, velocity: 0, done: true };
  }
  const decay = Math.exp(-dt / tau);
  const dx = velocity * tau * (1 - decay);
  const nextVelocity = velocity * decay;
  const done = Math.abs(nextVelocity) < stopVelocity || Math.abs(dx) < 0.08;
  return { dx, velocity: done ? 0 : nextVelocity, done };
}

function prefersReducedMotion() {
  try {
    return Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}

function getTimeScaleStore(chart) {
  return chart?.getChartStore?.()?.getTimeScaleStore?.() || null;
}

function getOverlayStore(chart) {
  return chart?.getChartStore?.()?.getOverlayStore?.() || null;
}

function getActionStore(chart) {
  return chart?.getChartStore?.()?.getActionStore?.() || null;
}

function isOverlayInteracting(chart) {
  const store = getOverlayStore(chart);
  if (!store) return false;
  if (store.getPressedInstanceInfo?.()?.instance) return true;
  if (store.getProgressInstanceInfo?.()?.instance) return true;
  return false;
}

function findMainWidgetElement(chart, target) {
  if (!chart || !target) return null;
  const panes = chart.getAllDrawPanes?.() || [];
  for (const pane of panes) {
    const id = pane.getId?.();
    if (!id || id === 'x_axis_pane') continue;
    const mainEl = chart.getDom?.(id, 'main');
    if (mainEl && (mainEl === target || mainEl.contains?.(target))) {
      return mainEl;
    }
  }
  return null;
}

function isTargetInPriceAxis(chart, target) {
  if (!chart || !target) return false;
  if (target.closest?.('[data-axis="price"]')) return true;
  const panes = chart.getAllDrawPanes?.() || [];
  for (const pane of panes) {
    const id = pane.getId?.();
    if (!id || id === 'x_axis_pane') continue;
    const yAxisEl = chart.getDom?.(id, 'yAxis');
    if (yAxisEl && (yAxisEl === target || yAxisEl.contains?.(target))) {
      return true;
    }
  }
  return false;
}

function applyAnchoredBarSpace(chart, nextBarSpace, anchorX) {
  const store = getTimeScaleStore(chart);
  if (!store) {
    chart?.setBarSpace?.(nextBarSpace);
    return false;
  }
  const prevBarSpace = store.getBarSpace?.().bar ?? chart.getBarSpace?.();
  const clamped = clampBarSpace(nextBarSpace);
  if (!Number.isFinite(prevBarSpace) || Math.abs(clamped - prevBarSpace) < 1e-6) {
    return false;
  }
  const hasAnchor = Number.isFinite(anchorX) && typeof store.coordinateToFloatIndex === 'function';
  const floatIndex = hasAnchor ? store.coordinateToFloatIndex(anchorX) : null;
  store.setBarSpace(clamped, hasAnchor ? () => {
    const nextFloat = store.coordinateToFloatIndex(anchorX);
    const currentDiff = store.getLastBarRightSideDiffBarCount();
    store.setLastBarRightSideDiffBarCount(currentDiff + (floatIndex - nextFloat));
  } : undefined);
  const actual = store.getBarSpace?.().bar ?? clamped;
  if (actual !== prevBarSpace) {
    getActionStore(chart)?.execute?.('onZoom', { scale: actual / prevBarSpace });
    return true;
  }
  return false;
}

export function cancelChartAnimation(chart) {
  const running = activeAnimations.get(chart);
  if (running) {
    running.cancel();
    activeAnimations.delete(chart);
  }
  const nav = activeNavigation.get(chart);
  nav?.cancelTransient?.();
}

// Smoothly animate chart barSpace (log-space) and optional right offset or anchorX.
export function animateChartViewport(chart, target = {}, options = {}) {
  if (!chart) return () => {};
  const prev = activeAnimations.get(chart);
  if (prev) {
    prev.cancel();
    activeAnimations.delete(chart);
  }
  activeNavigation.get(chart)?.cancelTransient?.();

  const store = getTimeScaleStore(chart);
  const startBarSpace = clampBarSpace(store?.getBarSpace?.().bar ?? chart.getBarSpace?.() ?? 8);
  const hasTargetSpace = Number.isFinite(target.barSpace);
  const endBarSpace = hasTargetSpace ? clampBarSpace(target.barSpace) : startBarSpace;

  const startDiff = store?.getLastBarRightSideDiffBarCount?.();
  const hasOffsetDistance = Number.isFinite(target.offsetRightDistance);
  const endDiff = hasOffsetDistance ? target.offsetRightDistance / endBarSpace : startDiff;

  const anchorX = Number.isFinite(target.anchorX) ? target.anchorX : null;
  const duration = prefersReducedMotion() ? 0 : (options.duration ?? 130);
  const raf = options.requestAnimationFrame || globalThis.requestAnimationFrame;
  const caf = options.cancelAnimationFrame || globalThis.cancelAnimationFrame;
  const nowFn = options.now || (() => (globalThis.performance?.now?.() ?? Date.now()));

  const applyFrame = (barSpace, diffCount) => {
    if (store && hasOffsetDistance && Number.isFinite(diffCount)) {
      store.setLastBarRightSideDiffBarCount(diffCount);
      if (Math.abs(barSpace - (store.getBarSpace?.().bar ?? barSpace)) > 1e-6) {
        store.setBarSpace(barSpace);
      } else {
        store.adjustVisibleRange?.();
        chart.getChartStore?.()?.getTooltipStore?.()?.recalculateCrosshair?.(true);
        chart.adjustPaneViewport?.(false, true, true, true);
      }
    } else if (anchorX !== null && hasTargetSpace) {
      applyAnchoredBarSpace(chart, barSpace, anchorX);
    } else if (hasTargetSpace) {
      chart.setBarSpace?.(barSpace);
    } else if (hasOffsetDistance) {
      chart.setOffsetRightDistance?.(target.offsetRightDistance);
    }
  };

  if (!(duration > 0) || typeof raf !== 'function') {
    applyFrame(endBarSpace, endDiff);
    if (target.scrollToRealTime && !hasOffsetDistance) chart.scrollToRealTime?.();
    options.onComplete?.();
    return () => {};
  }

  let rafId = null;
  let cancelled = false;
  const startTime = nowFn();
  const startLog = Math.log(startBarSpace);
  const endLog = Math.log(endBarSpace);

  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    if (rafId !== null && typeof caf === 'function') caf(rafId);
    rafId = null;
    if (activeAnimations.get(chart)?.cancel === cancel) activeAnimations.delete(chart);
  };

  const state = { cancel, targetBarSpace: endBarSpace, targetOffsetRightDistance: target.offsetRightDistance };
  activeAnimations.set(chart, state);

  const tick = () => {
    if (cancelled) return;
    const elapsed = nowFn() - startTime;
    const progress = Math.min(1, Math.max(0, elapsed / duration));
    const eased = easeOutCubic(progress);
    const barSpace = Math.exp(startLog + (endLog - startLog) * eased);
    const diff = Number.isFinite(startDiff) && Number.isFinite(endDiff)
      ? startDiff + (endDiff - startDiff) * eased
      : endDiff;

    applyFrame(barSpace, diff);

    if (progress < 1) {
      rafId = raf(tick);
    } else {
      rafId = null;
      if (activeAnimations.get(chart)?.cancel === cancel) activeAnimations.delete(chart);
      if (hasTargetSpace && endBarSpace !== startBarSpace) {
        getActionStore(chart)?.execute?.('onZoom', { scale: endBarSpace / startBarSpace });
      }
      if (hasOffsetDistance) {
        getActionStore(chart)?.execute?.('onScroll', { distance: 1 });
      }
      options.onComplete?.();
    }
  };

  rafId = raf(tick);
  return cancel;
}

export function smoothZoomChart(chart, direction, options = {}) {
  if (!chart || !direction) return () => {};
  const running = activeAnimations.get(chart);
  const baseSpace = Number.isFinite(running?.targetBarSpace)
    ? running.targetBarSpace
    : (chart.getBarSpace?.() ?? 8);
  const factor = Number.isFinite(options.factor)
    ? options.factor
    : (direction > 0 ? 1.2 : 1 / 1.2);
  const nextSpace = clampBarSpace(baseSpace * factor, options.minBarSpace ?? MIN_BAR_SPACE, options.maxBarSpace ?? MAX_BAR_SPACE);
  const mainEl = chart.getDom?.('candle_pane', 'main');
  const anchorX = Number.isFinite(options.anchorX)
    ? options.anchorX
    : (mainEl?.clientWidth ? mainEl.clientWidth / 2 : undefined);
  return animateChartViewport(chart, { barSpace: nextSpace, anchorX }, { duration: options.duration ?? 120, ...options });
}

export function smoothFitChart(chart, options = {}) {
  if (!chart) return () => {};
  const barCount = Math.max(1, Number(options.barCount) || chart.getDataList?.()?.length || 1);
  const hostWidth = Number(options.width) || chart.getDom?.('candle_pane', 'main')?.clientWidth || chart.getDom?.()?.clientWidth || 800;
  const padding = Number.isFinite(options.padding) ? options.padding : 80;
  const rightOffset = Number.isFinite(options.rightOffset) ? options.rightOffset : 55;
  const targetBarSpace = clampBarSpace(
    (Math.max(80, hostWidth - padding)) / barCount,
    options.minBarSpace ?? MIN_BAR_SPACE,
    options.maxBarSpace ?? MAX_BAR_SPACE
  );
  if (options.resetPriceScale !== false) {
    for (const pane of chart.getAllDrawPanes?.() || []) {
      pane.getAxisComponent?.()?.setAutoCalcTickFlag?.(true);
    }
  }
  return animateChartViewport(
    chart,
    { barSpace: targetBarSpace, offsetRightDistance: rightOffset },
    { duration: options.duration ?? 140, ...options }
  );
}

export function smoothScrollToRange(chart, barCount, options = {}) {
  if (!chart) return () => {};
  const count = Math.max(5, Number(barCount) || 5);
  const hostWidth = Number(options.width) || chart.getDom?.('candle_pane', 'main')?.clientWidth || chart.getDom?.()?.clientWidth || 800;
  const padding = Number.isFinite(options.padding) ? options.padding : 65;
  const rightOffset = Number.isFinite(options.rightOffset) ? options.rightOffset : 55;
  const targetBarSpace = clampBarSpace(
    Math.max(40, hostWidth - padding) / count,
    options.minBarSpace ?? MIN_BAR_SPACE,
    options.maxBarSpace ?? 40
  );
  return animateChartViewport(
    chart,
    { barSpace: targetBarSpace, offsetRightDistance: rightOffset },
    { duration: options.duration ?? 130, ...options }
  );
}

// Attach 1:1 cursor-locked wheel/pinch zoom, direct trackpad pan, responsive
// gesture axis locking, and crisp kinetic drag inertia to a KLineCharts instance.
export function attachSmoothNavigation(chart, container, options = {}) {
  const root = container || chart?.getDom?.();
  if (!chart || !root) {
    const noop = () => {};
    noop.cancel = noop;
    noop.destroy = noop;
    return noop;
  }

  // Clean up any existing binding on this chart to stay idempotent.
  activeNavigation.get(chart)?.destroy?.();

  const raf = options.requestAnimationFrame || globalThis.requestAnimationFrame;
  const caf = options.cancelAnimationFrame || globalThis.cancelAnimationFrame;
  const nowFn = options.now || (() => (globalThis.performance?.now?.() ?? Date.now()));
  const win = options.window || globalThis;

  // --- Wheel / Pinch / Trackpad state ---
  let gestureState = { axis: null, lastTime: 0 };
  let cachedMainLeft = null;
  let cachedMainWidth = 0;
  let cachedMainEl = null;
  let cachedRectTime = 0;

  // --- Kinetic drag inertia state ---
  let dragActive = false;
  let dragSuppressed = false;
  let dragScrolled = false;
  let dragStartDiff = 0;
  let dragSamples = [];
  let flingRafId = null;
  let flingVelocity = 0;
  let flingLastTime = 0;

  const stopFling = () => {
    if (flingRafId !== null && typeof caf === 'function') caf(flingRafId);
    flingRafId = null;
    flingVelocity = 0;
  };

  const cancelTransient = () => {
    stopFling();
  };

  const invalidateRectCache = () => {
    cachedMainLeft = null;
    cachedMainEl = null;
    cachedRectTime = 0;
  };

  const resolveAnchorX = (mainEl, clientX) => {
    const now = nowFn();
    if (cachedMainEl !== mainEl || cachedMainLeft === null || (now - cachedRectTime) > 250) {
      const box = mainEl.getBoundingClientRect?.();
      if (box) {
        cachedMainEl = mainEl;
        cachedMainLeft = box.left;
        cachedMainWidth = box.width;
        cachedRectTime = now;
      }
    }
    if (cachedMainLeft === null || !Number.isFinite(clientX)) {
      return cachedMainWidth > 0 ? cachedMainWidth / 2 : 0;
    }
    return Math.max(0, Math.min(cachedMainWidth || Infinity, clientX - cachedMainLeft));
  };

  const stepFling = () => {
    flingRafId = null;
    const store = getTimeScaleStore(chart);
    if (!store || store.getScrollEnabled?.() === false || isOverlayInteracting(chart) || options.isToolActive?.()) {
      stopFling();
      return;
    }
    const now = nowFn();
    const dt = now - flingLastTime;
    flingLastTime = now;

    const { dx, velocity, done } = stepKineticInertia(flingVelocity, dt, options);
    if (dx !== 0) {
      const before = store.getLastBarRightSideDiffBarCount?.();
      store.startScroll();
      store.scroll(dx);
      const after = store.getLastBarRightSideDiffBarCount?.();
      // Hit scroll boundary clamp -> stop gracefully.
      if (Number.isFinite(before) && Number.isFinite(after) && Math.abs(after - before) < 1e-6) {
        stopFling();
        return;
      }
    }

    flingVelocity = velocity;
    if (!done && typeof raf === 'function') {
      flingRafId = raf(stepFling);
    } else {
      stopFling();
    }
  };

  const onScrollAction = () => {
    if (dragActive) dragScrolled = true;
  };
  chart.subscribeAction?.('onScroll', onScrollAction);

  const onWheel = event => {
    if (options.shouldIgnoreWheel?.(event)) return;
    if (isTargetInPriceAxis(chart, event.target)) return;

    const mainEl = findMainWidgetElement(chart, event.target);
    if (!mainEl) return;

    const { deltaX, deltaY, isPinch } = normalizeWheelDelta(event);
    if (deltaX === 0 && deltaY === 0) return;

    const now = nowFn();
    const { axis, nextState } = classifyWheelGesture(deltaX, deltaY, gestureState, now, {
      isPinch,
      shiftKey: event.shiftKey
    });
    gestureState = nextState;
    if (!axis) return;

    const store = getTimeScaleStore(chart);
    if (!store) return;

    // Cancel any fling or programmatic viewport animation on user wheel input.
    const runningAnim = activeAnimations.get(chart);
    if (runningAnim) {
      runningAnim.cancel();
      activeAnimations.delete(chart);
    }
    stopFling();

    // Direct 1:1 pan — KLineCharts Canvas already coalesces repaints to rAF.
    if (axis === 'pan') {
      if (store.getScrollEnabled?.() === false) return;
      if (event.cancelable) event.preventDefault();
      event.stopPropagation?.();
      const panDelta = event.shiftKey && Math.abs(deltaY) > Math.abs(deltaX) ? -deltaY : -deltaX;
      if (!panDelta) return;
      store.startScroll();
      store.scroll(panDelta);
      return;
    }

    // Direct 1:1 cursor-anchored logarithmic zoom (zero trailing lerp lag).
    if (store.getZoomEnabled?.() === false) return;
    if (event.cancelable) event.preventDefault();
    event.stopPropagation?.();

    const sensitivity = axis === 'pinch'
      ? (options.pinchSensitivity ?? PINCH_ZOOM_SENSITIVITY)
      : (options.wheelSensitivity ?? WHEEL_ZOOM_SENSITIVITY);
    const step = Math.max(-MAX_EVENT_LOG_STEP, Math.min(MAX_EVENT_LOG_STEP, -deltaY * sensitivity));
    if (step === 0) return;

    const minSpace = options.minBarSpace ?? MIN_BAR_SPACE;
    const maxSpace = options.maxBarSpace ?? MAX_BAR_SPACE;
    const currentSpace = clampBarSpace(store.getBarSpace?.().bar ?? chart.getBarSpace?.() ?? 8, minSpace, maxSpace);
    const nextBarSpace = clampBarSpace(currentSpace * Math.exp(step), minSpace, maxSpace);
    const anchorX = resolveAnchorX(mainEl, event.clientX);
    applyAnchoredBarSpace(chart, nextBarSpace, anchorX);
  };

  const onMouseDown = event => {
    // Always cancel active inertia/animation when user touches the chart.
    cancelTransient();
    const runningAnim = activeAnimations.get(chart);
    if (runningAnim) {
      runningAnim.cancel();
      activeAnimations.delete(chart);
    }

    if (event.button !== 0 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) {
      dragActive = false;
      return;
    }
    if (options.isToolActive?.() || options.shouldIgnoreDrag?.(event)) {
      dragActive = false;
      return;
    }
    if (isTargetInPriceAxis(chart, event.target)) {
      dragActive = false;
      return;
    }
    if (!findMainWidgetElement(chart, event.target)) {
      dragActive = false;
      return;
    }
    const store = getTimeScaleStore(chart);
    if (!store || store.getScrollEnabled?.() === false) {
      dragActive = false;
      return;
    }

    dragActive = true;
    dragSuppressed = isOverlayInteracting(chart);
    dragScrolled = false;
    dragStartDiff = store.getLastBarRightSideDiffBarCount?.() ?? 0;
    dragSamples = [{ x: event.clientX, t: nowFn() }];
  };

  const onMouseMove = event => {
    if (!dragActive) return;
    if (dragSuppressed || isOverlayInteracting(chart)) {
      dragSuppressed = true;
      return;
    }
    const now = nowFn();
    dragSamples.push({ x: event.clientX, t: now });
    const cutoff = now - (FLING_SAMPLE_WINDOW_MS + 30);
    while (dragSamples.length > 2 && dragSamples[0].t < cutoff) {
      dragSamples.shift();
    }
  };

  const onMouseUp = () => {
    if (!dragActive) return;
    const wasSuppressed = dragSuppressed || isOverlayInteracting(chart) || Boolean(options.isToolActive?.());
    const wasScrolled = dragScrolled;
    const samples = dragSamples;
    const startDiff = dragStartDiff;

    dragActive = false;
    dragSuppressed = false;
    dragScrolled = false;
    dragSamples = [];

    if (wasSuppressed || prefersReducedMotion() || typeof raf !== 'function') return;

    const store = getTimeScaleStore(chart);
    if (!store || store.getScrollEnabled?.() === false) return;
    const endDiff = store.getLastBarRightSideDiffBarCount?.() ?? startDiff;
    const actuallyPanned = wasScrolled || Math.abs(endDiff - startDiff) > 1e-6;
    if (!actuallyPanned) return;

    const velocity = computeFlingVelocity(samples, nowFn(), options);
    if (velocity === 0) return;

    flingVelocity = velocity;
    flingLastTime = nowFn();
    flingRafId = raf(stepFling);
  };

  const onTouchOrBlurCancel = () => {
    dragActive = false;
    dragSamples = [];
    cancelTransient();
  };

  root.addEventListener('wheel', onWheel, { capture: true, passive: false });
  root.addEventListener('mousedown', onMouseDown, { capture: false });
  root.addEventListener('touchstart', onTouchOrBlurCancel, { capture: true, passive: true });
  win.addEventListener?.('mousemove', onMouseMove, { passive: true });
  win.addEventListener?.('mouseup', onMouseUp, { passive: true });
  win.addEventListener?.('blur', onTouchOrBlurCancel);
  win.addEventListener?.('resize', invalidateRectCache, { passive: true });

  const dispose = () => {
    cancelTransient();
    const runningAnim = activeAnimations.get(chart);
    if (runningAnim) {
      runningAnim.cancel();
      activeAnimations.delete(chart);
    }
    chart.unsubscribeAction?.('onScroll', onScrollAction);
    root.removeEventListener('wheel', onWheel, { capture: true });
    root.removeEventListener('mousedown', onMouseDown, { capture: false });
    root.removeEventListener('touchstart', onTouchOrBlurCancel, { capture: true });
    win.removeEventListener?.('mousemove', onMouseMove);
    win.removeEventListener?.('mouseup', onMouseUp);
    win.removeEventListener?.('blur', onTouchOrBlurCancel);
    win.removeEventListener?.('resize', invalidateRectCache);
    if (activeNavigation.get(chart)?.destroy === dispose) {
      activeNavigation.delete(chart);
    }
  };

  dispose.cancel = cancelTransient;
  dispose.destroy = dispose;
  activeNavigation.set(chart, { cancelTransient, destroy: dispose });
  return dispose;
}
