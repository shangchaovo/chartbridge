// Safari may still navigate on horizontal overscroll even with the root CSS
// guard. Cancel chart-area horizontal wheel gestures without stopping the
// chart's own listener, fast-path chart canvas subtrees with zero layout reads,
// and allow nested horizontal scrollers to consume them first.
const HORIZONTAL_LOCK_MS = 65;

export function bindChartSwipeGuard(area) {
  let lastHorizontalTime = 0;

  const onWheel = event => {
    if (!event.cancelable || event.ctrlKey || event.metaKey) return;

    const absX = Math.abs(event.deltaX);
    const absY = Math.abs(event.deltaY);
    const now = globalThis.performance?.now?.() ?? Date.now();
    const lockedHorizontal = (now - lastHorizontalTime) <= HORIZONTAL_LOCK_MS;

    if (absX > absY) {
      lastHorizontalTime = now;
    } else if (!(lockedHorizontal && absX > 0.5 && absY <= absX * 2.0)) {
      return;
    } else {
      lastHorizontalTime = now;
    }

    const targetEl = event.target?.nodeType === 1 ? event.target : event.target?.parentElement;
    // Fast-path: chart hosts never contain horizontal scrollers; avoid ancestor
    // walks and scrollWidth/clientWidth forced layout reads during 2-finger pan.
    if (targetEl?.closest?.('#chart, #chart-secondary')) {
      event.preventDefault();
      return;
    }

    for (let element = targetEl; element && element !== area; element = element.parentElement) {
      if (element.tagName === 'CANVAS' || element.style?.overflowX === 'hidden' || element.style?.overflow === 'hidden') {
        continue;
      }
      const overflow = element.scrollWidth - element.clientWidth;
      if (!(overflow > 0.5)) continue;
      const style = getComputedStyle(element);
      if (style.overflowX !== 'auto' && style.overflowX !== 'scroll') continue;
      const min = style.direction === 'rtl' ? -overflow : 0;
      const max = style.direction === 'rtl' ? 0 : overflow;
      if (event.deltaX < 0 ? element.scrollLeft > min + 0.5 : element.scrollLeft < max - 0.5) return;
    }
    event.preventDefault();
  };

  area.addEventListener('wheel', onWheel, { capture: true, passive: false });
  return () => area.removeEventListener('wheel', onWheel, { capture: true });
}
