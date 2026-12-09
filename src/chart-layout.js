// Chart geometry belongs to this browser: another viewport must not overwrite it.
export const CHART_LAYOUT_STORAGE_KEY = 'shanhai-chart-layout-v1';
const MIN_SAVED_BAR_SPACE = 0.25;
const MAX_SAVED_BAR_SPACE = 50;
const DEFAULT_DEBOUNCE_MS = 400;
const DEFAULT_IDLE_TIMEOUT_MS = 1500;
const rangeKeys = ['from', 'to', 'range', 'realFrom', 'realTo', 'realRange'];
const validRange = range => range && rangeKeys.every(key => Number.isFinite(range[key])) && range.to > range.from && range.realTo > range.realFrom;

export function createChartLayout({
  storage,
  enabled = () => true,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  requestIdleCallback: customRequestIdle = null,
  cancelIdleCallback: customCancelIdle = null,
} = {}) {
  let layouts = {};
  const serializedByKey = new Map();
  try {
    const saved = JSON.parse(storage.getItem(CHART_LAYOUT_STORAGE_KEY) || '{}');
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      layouts = saved;
      for (const [key, value] of Object.entries(layouts)) {
        serializedByKey.set(key, JSON.stringify(value));
      }
    }
  } catch {}

  const bindings = new Map();
  let storageDirty = false;
  let idlePersistId = null;

  const scheduleIdle = fn => {
    const ric = customRequestIdle || globalThis.requestIdleCallback;
    if (typeof ric === 'function') {
      return ric(fn, { timeout: idleTimeoutMs });
    }
    return null;
  };

  const cancelIdle = id => {
    if (id === null || id === undefined) return;
    const cic = customCancelIdle || globalThis.cancelIdleCallback;
    if (typeof cic === 'function') cic(id);
  };

  function cancelPending(record) {
    clearTimeout(record.timer);
    record.timer = null;
    if (record.idleId !== null && record.idleId !== undefined) {
      cancelIdle(record.idleId);
      record.idleId = null;
    }
  }

  function writeStorageNow() {
    if (idlePersistId !== null && idlePersistId !== undefined) {
      cancelIdle(idlePersistId);
      idlePersistId = null;
    }
    if (!storageDirty) return;
    storageDirty = false;
    try {
      storage.setItem(CHART_LAYOUT_STORAGE_KEY, JSON.stringify(layouts));
    } catch {
      /* Interaction still works if storage is unavailable. */
    }
  }

  function commitStorage({ immediate = false } = {}) {
    if (!storageDirty) return;
    if (immediate) {
      writeStorageNow();
      return;
    }
    if (idlePersistId !== null && idlePersistId !== undefined) return;
    const id = scheduleIdle(() => {
      idlePersistId = null;
      writeStorageNow();
    });
    if (id !== null && id !== undefined) {
      idlePersistId = id;
    } else {
      writeStorageNow();
    }
  }

  function save(record, { panes = false, immediate = true } = {}) {
    cancelPending(record);
    panes ||= record.pendingPanes;
    record.pendingPanes = false;
    const { target, key } = record;
    const data = target.getDataList();
    if (!record.ready || record.restoring || !enabled() || !data.length || !target.getDom()?.clientHeight) return;
    const previous = layouts[key] || {};
    const barSpace = target.getBarSpace();
    const offset = target.getChartStore().getTimeScaleStore().getLastBarRightSideDiffBarCount();
    const paneSizes = { ...previous.paneSizes };
    const axes = {};
    for (const pane of target.getAllDrawPanes()) {
      const id = pane.getId();
      const axis = pane.getAxisComponent();
      if (id === 'x_axis_pane') continue;
      if (id !== 'candle_pane' && (panes || !Number.isFinite(paneSizes[id]))) {
        paneSizes[id] = pane.getBounding().height;
      }
      const range = axis.getRange();
      if (!axis.getAutoCalcTickFlag() && validRange(range)) {
        axes[id] = Object.fromEntries(rangeKeys.map(k => [k, range[k]]));
      }
    }
    // Timestamp anchoring keeps a historical view in place as newer bars arrive.
    const anchorIndex = Math.max(0, Math.min(data.length - 1, Math.floor(data.length + offset - 1)));
    const anchor = offset < 0 ? { timestamp: data[anchorIndex].timestamp, remainder: data.length + offset - 1 - anchorIndex } : null;
    const next = { barSpace, offset, anchor, paneSizes, axes, scale: target.getStyles().yAxis.type };
    const nextJson = JSON.stringify(next);
    if (serializedByKey.get(key) === nextJson) {
      if (immediate && storageDirty) writeStorageNow();
      return;
    }
    delete layouts[key];
    layouts[key] = next;
    serializedByKey.set(key, nextJson);
    while (Object.keys(layouts).length > 80) {
      const oldest = Object.keys(layouts)[0];
      delete layouts[oldest];
      serializedByKey.delete(oldest);
    }
    storageDirty = true;
    commitStorage({ immediate });
  }

  function schedule(record, panes = false) {
    if (!record.ready || record.restoring || !enabled()) return;
    record.pendingPanes ||= panes;
    cancelPending(record);
    record.timer = setTimeout(() => {
      record.timer = null;
      const id = scheduleIdle(() => {
        record.idleId = null;
        save(record, { immediate: true });
      });
      if (id !== null && id !== undefined) {
        record.idleId = id;
      } else {
        save(record, { immediate: true });
      }
    }, debounceMs);
  }

  function paneSizes(record) {
    const sizes = layouts[record.key]?.paneSizes;
    if (!sizes || !record.target.getDom()?.clientHeight) return;
    record.restoring = true;
    try {
      for (const [id, height] of Object.entries(sizes)) {
        if (id === 'candle_pane' || !Number.isFinite(height) || height < 40 || height > 10000) continue;
        const pane = record.target.getDrawPaneById(id);
        if (pane && Math.abs(pane.getBounding().height - height) > 0.5) {
          record.target.setPaneOptions({ id, height });
        }
      }
    } finally {
      record.restoring = false;
    }
  }

  function bind(target) {
    if (bindings.has(target)) return;
    const record = { target, key: null, ready: false, restoring: false, pendingPanes: false, timer: null, idleId: null, listeners: [] };
    bindings.set(target, record);
    for (const name of ['onVisibleRangeChange', 'onZoom', 'onScroll', 'onPaneDrag']) {
      const callback = () => schedule(record, name === 'onPaneDrag');
      record.listeners.push([name, callback]);
      target.subscribeAction(name, callback);
    }
    // Price-axis dragging has no chart action in KLineCharts 9; debounce
    // pointerup/wheel so releasing a drag never stalls the main thread.
    const root = target.getDom();
    const changed = () => schedule(record);
    root.addEventListener('wheel', changed, { passive: true });
    root.addEventListener('dblclick', changed);
    root.addEventListener('pointerup', changed, { passive: true });
    root.addEventListener('pointercancel', changed, { passive: true });
    record.removeEvents = () => {
      root.removeEventListener('wheel', changed);
      root.removeEventListener('dblclick', changed);
      root.removeEventListener('pointerup', changed);
      root.removeEventListener('pointercancel', changed);
    };
    if (globalThis.ResizeObserver) {
      record.observer = new ResizeObserver(() => { if (record.ready) paneSizes(record); });
      record.observer.observe(root);
    }
  }

  function suspend(target) {
    const record = bindings.get(target);
    if (record) {
      save(record, { immediate: true });
      record.ready = false;
      cancelPending(record);
    }
  }

  function restore(target, key) {
    const record = bindings.get(target);
    if (!record) return;
    cancelPending(record);
    record.ready = false;
    record.key = key;
    const saved = layouts[key];
    if (saved) {
      paneSizes(record);
      record.restoring = true;
      try {
        if (Number.isFinite(saved.barSpace) && saved.barSpace >= MIN_SAVED_BAR_SPACE && saved.barSpace <= MAX_SAVED_BAR_SPACE) {
          target.setBarSpace(saved.barSpace);
        }
        let offset = saved.offset;
        if (saved.anchor && Number.isFinite(saved.anchor.remainder)) {
          const data = target.getDataList();
          const index = data.findIndex(bar => bar.timestamp === saved.anchor.timestamp);
          if (index >= 0) offset = index + saved.anchor.remainder + 1 - data.length;
        }
        if (Number.isFinite(offset)) target.setOffsetRightDistance(offset * target.getBarSpace());
        if (saved.scale === target.getStyles().yAxis.type) {
          for (const [id, range] of Object.entries(saved.axes || {})) {
            if (validRange(range)) target.getDrawPaneById(id)?.getAxisComponent().setRange({ ...range });
          }
        }
        target.adjustPaneViewport(false, true, true, true, true);
      } finally {
        record.restoring = false;
      }
    }
    record.ready = true;
  }

  function flush() {
    for (const record of bindings.values()) save(record, { immediate: true });
    writeStorageNow();
  }

  function unbind(target) {
    const record = bindings.get(target);
    if (!record) return;
    save(record, { immediate: true });
    cancelPending(record);
    record.observer?.disconnect();
    record.removeEvents();
    for (const [name, callback] of record.listeners) target.unsubscribeAction(name, callback);
    bindings.delete(target);
  }

  const onVisibilityChange = () => { if (globalThis.document?.hidden) flush(); };
  globalThis.addEventListener?.('pagehide', flush);
  globalThis.document?.addEventListener('visibilitychange', onVisibilityChange);

  return { bind, suspend, restore, flush, unbind };
}
