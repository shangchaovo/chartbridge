// KLineCharts 9.8.12 zooms the time scale on vertical wheel only when the pointer
// is over the main plot. The price scale already zooms while dragging (with a
// pageY-ratio formula that varies with viewport position). This module provides
// 1:1 cursor-locked, layout-thrash-free price-axis wheel zoom, proportional
// exponential drag scaling, and clean double-click auto-fit.

const DRAG_SENSITIVITY = 0.0055;

export function wheelScale(event) {
  if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return 0;
  let delta = -(Number(event.deltaY) / 100);
  if (event.deltaMode === 1) delta *= 32;
  else if (event.deltaMode === 2) delta *= 120;
  if (!Number.isFinite(delta) || delta === 0) return 0;
  return Math.sign(delta) * Math.min(1, Math.abs(delta));
}

export function nextPriceRange(range, scale, convertToRealValue = value => value) {
  if (!range || !(range.range > 0) || !Number.isFinite(scale) || scale === 0) return null;
  const factor = 0.8 ** scale;
  const mid = (range.from + range.to) / 2;
  const minRange = Math.max(Math.abs(mid) * 1e-6, 1e-8);
  const maxRange = Math.max(Math.abs(mid) * 200, range.range * 80, minRange * 2);
  const next = Math.min(maxRange, Math.max(minRange, range.range * factor));
  const shift = (next - range.range) / 2;
  const from = range.from - shift;
  const to = range.to + shift;
  const realFrom = convertToRealValue(from);
  const realTo = convertToRealValue(to);
  if (![from, to, realFrom, realTo, next].every(Number.isFinite) || !(to > from)) return null;
  return { from, to, range: to - from, realFrom, realTo, realRange: realTo - realFrom };
}

// Proportional exponential Y-axis drag scaling: dragging down expands price
// range (zooms out), dragging up shrinks price range (zooms in), independent of
// where the pane sits vertically on screen.
export function scalePriceRangeByPixels(range, deltaY, convertToRealValue = value => value, sensitivity = DRAG_SENSITIVITY) {
  if (!range || !(range.range > 0) || !Number.isFinite(deltaY) || deltaY === 0) return null;
  const clampedDelta = Math.max(-900, Math.min(900, deltaY));
  const factor = Math.exp(clampedDelta * sensitivity);
  const mid = (range.from + range.to) / 2;
  const minRange = Math.max(Math.abs(mid) * 1e-6, 1e-8);
  const maxRange = Math.max(Math.abs(mid) * 200, range.range * 80, minRange * 2);
  const next = Math.min(maxRange, Math.max(minRange, range.range * factor));
  const shift = (next - range.range) / 2;
  const from = range.from - shift;
  const to = range.to + shift;
  const realFrom = convertToRealValue(from);
  const realTo = convertToRealValue(to);
  if (![from, to, realFrom, realTo, next].every(Number.isFinite) || !(to > from)) return null;
  return { from, to, range: to - from, realFrom, realTo, realRange: realTo - realFrom };
}

// Resolve which pane's Y-axis received an event via DOM containment (zero layout thrash).
export function findPriceAxisPane(chart, event) {
  const panes = chart?.getAllDrawPanes?.() || [];
  const target = event?.target;
  if (target) {
    for (const pane of panes) {
      const id = pane.getId?.();
      if (!id || id === 'x_axis_pane') continue;
      const el = chart.getDom?.(id, 'yAxis');
      if (el && (el === target || el.contains?.(target))) return pane;
    }
    return null;
  }
  if (Number.isFinite(event?.clientX) && Number.isFinite(event?.clientY)) {
    return panes.find(pane => {
      const el = chart.getDom?.(pane.getId?.(), 'yAxis');
      if (!el?.getBoundingClientRect) return false;
      const box = el.getBoundingClientRect();
      return event.clientX >= box.left && event.clientX <= box.right &&
        event.clientY >= box.top && event.clientY <= box.bottom;
    }) || null;
  }
  return null;
}

// Direct 1:1 Y-axis wheel zoom, exponential drag scaling, and double-click auto-fit
// without double-rAF lag, trailing wheel lerp, or getBoundingClientRect() thrashing.
export function bindSmoothPriceAxis(chart, options = {}) {
  const root = chart?.getDom?.();
  if (!chart || !root) return () => {};

  const win = options.window || globalThis;
  const onUpdate = options.onUpdate;

  // Exponential drag state
  let dragPane = null;
  let dragBaseRange = null;
  let dragStartY = 0;

  const stopDrag = () => {
    dragPane = null;
    dragBaseRange = null;
  };

  const applyPriceRange = (pane, next) => {
    const yAxis = pane?.getAxisComponent?.();
    if (!yAxis || !next) return false;
    yAxis.setRange(next);
    chart.adjustPaneViewport?.(false, true, true, true);
    onUpdate?.(pane);
    return true;
  };

  const onWheel = event => {
    const scale = wheelScale(event);
    if (!scale) return;
    const pane = findPriceAxisPane(chart, event);
    if (!pane) return;
    const yAxis = pane.getAxisComponent?.();
    if (!yAxis?.getScrollZoomEnabled?.()) return;

    if (event.cancelable) event.preventDefault();
    event.stopPropagation?.();

    const next = nextPriceRange(yAxis.getRange?.(), scale, value => yAxis.convertToRealValue(value));
    if (next) applyPriceRange(pane, next);
  };

  const onMouseDown = event => {
    if (event.button !== 0) return;
    const pane = findPriceAxisPane(chart, event);
    if (!pane) return;
    const yAxis = pane.getAxisComponent?.();
    if (!yAxis?.getScrollZoomEnabled?.()) return;
    const range = yAxis.getRange?.();
    if (!range || !(range.range > 0)) return;

    dragPane = pane;
    dragBaseRange = { ...range };
    dragStartY = event.clientY;
    // Prevent KLineCharts' inconsistent pageY-ratio Y-axis drag from fighting us.
    event.stopPropagation?.();
    if (event.cancelable) event.preventDefault();
  };

  const onMouseMove = event => {
    if (!dragPane || !dragBaseRange) return;
    const yAxis = dragPane.getAxisComponent?.();
    if (!yAxis?.getScrollZoomEnabled?.()) return;
    const deltaY = event.clientY - dragStartY;
    if (deltaY === 0) return;
    const sign = yAxis.isReverse?.() ? -1 : 1;
    const next = scalePriceRangeByPixels(dragBaseRange, deltaY * sign, value => yAxis.convertToRealValue(value));
    if (next) applyPriceRange(dragPane, next);
  };

  const onMouseUp = () => {
    if (!dragPane) return;
    stopDrag();
  };

  const onDblClick = event => {
    const pane = findPriceAxisPane(chart, event);
    if (!pane) return;
    const yAxis = pane.getAxisComponent?.();
    if (!yAxis) return;
    stopDrag();
    if (!yAxis.getAutoCalcTickFlag?.()) {
      yAxis.setAutoCalcTickFlag?.(true);
      chart.adjustPaneViewport?.(false, true, true, true);
      onUpdate?.(pane);
    }
  };

  root.addEventListener('wheel', onWheel, { capture: true, passive: false });
  root.addEventListener('mousedown', onMouseDown, { capture: true });
  root.addEventListener('dblclick', onDblClick, { capture: true });
  win.addEventListener?.('mousemove', onMouseMove, { passive: true });
  win.addEventListener?.('mouseup', onMouseUp, { passive: true });
  win.addEventListener?.('blur', onMouseUp);

  return () => {
    stopDrag();
    root.removeEventListener('wheel', onWheel, { capture: true });
    root.removeEventListener('mousedown', onMouseDown, { capture: true });
    root.removeEventListener('dblclick', onDblClick, { capture: true });
    win.removeEventListener?.('mousemove', onMouseMove);
    win.removeEventListener?.('mouseup', onMouseUp);
    win.removeEventListener?.('blur', onMouseUp);
  };
}
