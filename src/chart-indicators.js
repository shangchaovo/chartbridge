import { wilderRsi, macd, priceVolumeTrend, energyRatio, averageTradePrice } from './technical-indicators.js';

function checkPeriod(period) {
  if (!Number.isInteger(period) || period < 1 || period > 10000) {
    throw new RangeError('指标周期必须是 1 至 10000 的整数。');
  }
}

function stepRsi(state, value, period) {
  if (!Number.isFinite(value)) {
    state.previous = null;
    state.count = 0;
    state.gain = 0;
    state.loss = 0;
    return null;
  }
  if (state.previous === null) {
    state.previous = value;
    return null;
  }
  const change = value - state.previous;
  state.previous = value;
  state.count++;
  if (state.count <= period) {
    state.gain += Math.max(change, 0) / period;
    state.loss += Math.max(-change, 0) / period;
  } else {
    state.gain = (state.gain * (period - 1) + Math.max(change, 0)) / period;
    state.loss = (state.loss * (period - 1) + Math.max(-change, 0)) / period;
  }
  if (state.count < period) return null;
  return state.loss === 0 ? 100 : state.gain === 0 ? 0 : 100 - 100 / (1 + state.gain / state.loss);
}

function stepEma(state, value, period) {
  if (!Number.isFinite(value)) return null;
  if (state.average === null) {
    state.sum += value / period;
    if (++state.count < period) return null;
    state.average = state.sum;
  } else {
    const alpha = 2 / (period + 1);
    state.average = alpha * value + (1 - alpha) * state.average;
  }
  return state.average;
}

function prefixMatches(bars, cache, paramsKey) {
  if (!cache || cache.paramsKey !== paramsKey) return false;
  const pLen = cache.prefixLen;
  if (pLen < 1 || bars.length < pLen + 1 || bars.length > pLen + 2) return false;
  const first = bars[0];
  const mid = bars[pLen >> 1];
  const prev = bars[pLen - 1];
  return (
    first?.timestamp === cache.firstTs &&
    first?.close === cache.firstClose &&
    mid?.timestamp === cache.midTs &&
    mid?.close === cache.midClose &&
    prev?.timestamp === cache.prevTs &&
    prev?.close === cache.prevClose
  );
}

function snapshotPrefixMeta(bars, prefixLen, paramsKey) {
  const first = bars[0];
  const mid = bars[prefixLen >> 1];
  const prev = bars[prefixLen - 1];
  return {
    prefixLen,
    paramsKey,
    firstTs: first?.timestamp,
    firstClose: first?.close,
    midTs: mid?.timestamp,
    midClose: mid?.close,
    prevTs: prev?.timestamp,
    prevClose: prev?.close,
  };
}

function makeIncrementalRsiCalc() {
  const caches = new WeakMap();
  return (bars, indicator) => {
    const calcParams = indicator.calcParams || [14];
    const figures = indicator.figures || [];
    const len = bars.length;
    if (!len) return [];
    const pCount = calcParams.length;
    for (let j = 0; j < pCount; j++) checkPeriod(calcParams[j]);
    const keys = new Array(pCount);
    for (let j = 0; j < pCount; j++) keys[j] = figures[j]?.key || `rsi${j + 1}`;
    const paramsKey = `${calcParams.join(',')}|${keys.join(',')}`;
    const cache = caches.get(indicator);

    if (len >= 2 && prefixMatches(bars, cache, paramsKey)) {
      const results = cache.results;
      const prefixStates = cache.prefixStates;
      if (len === cache.prefixLen + 2) {
        // 1 new bar appended: advance immutable prefix state by 1 bar cleanly.
        const penultClose = bars[len - 2].close;
        const penultRow = {};
        for (let j = 0; j < pCount; j++) {
          const val = stepRsi(prefixStates[j], penultClose, calcParams[j]);
          if (val !== null) penultRow[keys[j]] = val;
        }
        results[len - 2] = penultRow;
        Object.assign(cache, snapshotPrefixMeta(bars, len - 1, paramsKey));
      }
      // Compute last bar from immutable prefixStates without accumulating ticks.
      const lastClose = bars[len - 1].close;
      const lastRow = {};
      for (let j = 0; j < pCount; j++) {
        const s = prefixStates[j];
        const tmp = { previous: s.previous, count: s.count, gain: s.gain, loss: s.loss };
        const val = stepRsi(tmp, lastClose, calcParams[j]);
        if (val !== null) lastRow[keys[j]] = val;
      }
      results[len - 1] = lastRow;
      results.length = len;
      return results;
    }

    // Full O(N) pass (direct object construction, zero flatMap/Object.fromEntries churn).
    const states = Array.from({ length: pCount }, () => ({ previous: null, count: 0, gain: 0, loss: 0 }));
    const results = new Array(len);
    let prefixStates = null;
    for (let i = 0; i < len; i++) {
      const close = bars[i].close;
      const row = {};
      for (let j = 0; j < pCount; j++) {
        const val = stepRsi(states[j], close, calcParams[j]);
        if (val !== null) row[keys[j]] = val;
      }
      results[i] = row;
      if (i === len - 2) {
        prefixStates = states.map(s => ({ previous: s.previous, count: s.count, gain: s.gain, loss: s.loss }));
      }
    }
    if (len >= 2 && prefixStates) {
      caches.set(indicator, {
        ...snapshotPrefixMeta(bars, len - 1, paramsKey),
        prefixStates,
        results,
      });
    } else {
      caches.delete(indicator);
    }
    return results;
  };
}

function makeIncrementalMacdCalc() {
  const caches = new WeakMap();
  return (bars, indicator) => {
    const calcParams = indicator.calcParams || [12, 26, 9];
    const fast = calcParams[0] ?? 12;
    const slow = calcParams[1] ?? 26;
    const signal = calcParams[2] ?? 9;
    const len = bars.length;
    if (!len) return [];
    checkPeriod(fast);
    checkPeriod(slow);
    checkPeriod(signal);
    const paramsKey = `${fast},${slow},${signal}`;
    const cache = caches.get(indicator);

    const stepRow = (st, close) => {
      const f = stepEma(st.fast, close, fast);
      const s = stepEma(st.slow, close, slow);
      const dif = f === null || s === null ? null : f - s;
      const dea = stepEma(st.signal, dif, signal);
      const row = {};
      if (dif !== null) row.dif = dif;
      if (dea !== null) row.dea = dea;
      if (dif !== null && dea !== null) row.macd = dif - dea;
      return row;
    };

    const cloneState = st => ({
      fast: { count: st.fast.count, sum: st.fast.sum, average: st.fast.average },
      slow: { count: st.slow.count, sum: st.slow.sum, average: st.slow.average },
      signal: { count: st.signal.count, sum: st.signal.sum, average: st.signal.average },
    });

    if (len >= 2 && prefixMatches(bars, cache, paramsKey)) {
      const results = cache.results;
      if (len === cache.prefixLen + 2) {
        results[len - 2] = stepRow(cache.prefixState, bars[len - 2].close);
        Object.assign(cache, snapshotPrefixMeta(bars, len - 1, paramsKey));
      }
      results[len - 1] = stepRow(cloneState(cache.prefixState), bars[len - 1].close);
      results.length = len;
      return results;
    }

    const state = {
      fast: { count: 0, sum: 0, average: null },
      slow: { count: 0, sum: 0, average: null },
      signal: { count: 0, sum: 0, average: null },
    };
    const results = new Array(len);
    let prefixState = null;
    for (let i = 0; i < len; i++) {
      results[i] = stepRow(state, bars[i].close);
      if (i === len - 2) {
        prefixState = cloneState(state);
      }
    }
    if (len >= 2 && prefixState) {
      caches.set(indicator, {
        ...snapshotPrefixMeta(bars, len - 1, paramsKey),
        prefixState,
        results,
      });
    } else {
      caches.delete(indicator);
    }
    return results;
  };
}

function makeIncrementalPvtCalc() {
  const caches = new WeakMap();
  return (bars, indicator) => {
    const len = bars.length;
    if (!len) return [];
    const cache = caches.get(indicator);
    if (len >= 2 && prefixMatches(bars, cache, 'pvt')) {
      const results = cache.results;
      if (len === cache.prefixLen + 2) {
        const prev = bars[len - 3].close;
        const bar = bars[len - 2];
        if (!Number.isFinite(prev) || prev === 0 || !Number.isFinite(bar.close) || !Number.isFinite(bar.volume)) {
          results[len - 2] = {};
        } else {
          cache.prefixTotal += (bar.close - prev) / prev * bar.volume;
          results[len - 2] = { pvt: cache.prefixTotal };
        }
        Object.assign(cache, snapshotPrefixMeta(bars, len - 1, 'pvt'));
      }
      const prev = bars[len - 2].close;
      const last = bars[len - 1];
      if (!Number.isFinite(prev) || prev === 0 || !Number.isFinite(last.close) || !Number.isFinite(last.volume)) {
        results[len - 1] = {};
      } else {
        results[len - 1] = { pvt: cache.prefixTotal + (last.close - prev) / prev * last.volume };
      }
      results.length = len;
      return results;
    }
    const results = priceVolumeTrend(bars);
    if (len >= 2) {
      let prefixTotal = 0;
      for (let i = len - 2; i >= 0; i--) {
        if (Number.isFinite(results[i]?.pvt)) { prefixTotal = results[i].pvt; break; }
      }
      caches.set(indicator, { ...snapshotPrefixMeta(bars, len - 1, 'pvt'), prefixTotal, results });
    } else {
      caches.delete(indicator);
    }
    return results;
  };
}

function makeIncrementalAvpCalc() {
  const caches = new WeakMap();
  return (bars, indicator) => {
    const len = bars.length;
    if (!len) return [];
    const cache = caches.get(indicator);
    const stepAvp = (st, bar) => {
      if (!Number.isFinite(bar.turnover) || bar.turnover < 0 || !Number.isFinite(bar.volume) || bar.volume < 0) st.complete = false;
      if (!st.complete) return {};
      st.turnover += bar.turnover;
      st.volume += bar.volume;
      return st.volume > 0 ? { avp: st.turnover / st.volume } : {};
    };
    if (len >= 2 && prefixMatches(bars, cache, 'avp')) {
      const results = cache.results;
      if (len === cache.prefixLen + 2) {
        results[len - 2] = stepAvp(cache.prefixState, bars[len - 2]);
        Object.assign(cache, snapshotPrefixMeta(bars, len - 1, 'avp'));
      }
      const tmp = { ...cache.prefixState };
      results[len - 1] = stepAvp(tmp, bars[len - 1]);
      results.length = len;
      return results;
    }
    const st = { turnover: 0, volume: 0, complete: true };
    const results = new Array(len);
    let prefixState = null;
    for (let i = 0; i < len; i++) {
      results[i] = stepAvp(st, bars[i]);
      if (i === len - 2) prefixState = { ...st };
    }
    if (len >= 2 && prefixState) {
      caches.set(indicator, { ...snapshotPrefixMeta(bars, len - 1, 'avp'), prefixState, results });
    } else {
      caches.delete(indicator);
    }
    return results;
  };
}

// Register before chart creation so restored layouts also use the corrected formulas.
// Keep the existing names/figure keys to preserve user parameters and pane layout.
export function registerChartIndicators(registerIndicator) {
  registerIndicator({
    name: 'PVT', shortName: 'PVT', precision: 2,
    figures: [{ key: 'pvt', title: 'PVT: ', type: 'line' }],
    calc: makeIncrementalPvtCalc(),
  });
  registerIndicator({
    name: 'CR', shortName: 'CR', calcParams: [26, 10, 20, 40, 60], precision: 2,
    figures: [{ key: 'cr', title: 'CR: ', type: 'line' }, ...[1, 2, 3, 4].map(i => ({ key: `ma${i}`, title: `MA${i}: `, type: 'line' }))],
    calc: (bars, { calcParams }) => energyRatio(bars, calcParams),
  });
  registerIndicator({
    name: 'AVP', shortName: 'AVP', series: 'price', precision: 2,
    figures: [{ key: 'avp', title: 'AVP: ', type: 'line' }],
    calc: makeIncrementalAvpCalc(),
  });
  registerIndicator({
    name: 'RSI', shortName: 'RSI', calcParams: [14], precision: 2,
    minValue: 0, maxValue: 100,
    figures: [{ key: 'rsi1', title: 'RSI1: ', type: 'line' }],
    regenerateFigures: params => params.map((_, i) => ({ key: `rsi${i + 1}`, title: `RSI${i + 1}: `, type: 'line' })),
    calc: makeIncrementalRsiCalc(),
  });
  registerIndicator({
    name: 'MACD', shortName: 'MACD', calcParams: [12, 26, 9], precision: 2,
    figures: [
      { key: 'dif', title: 'DIF: ', type: 'line' },
      { key: 'dea', title: 'DEA: ', type: 'line' },
      { key: 'macd', title: 'MACD: ', type: 'bar', baseValue: 0,
        styles: ({ prev, current }, indicator, defaults) => {
          const value = current.indicatorData?.macd ?? 0;
          const previous = prev.indicatorData?.macd ?? Number.MIN_SAFE_INTEGER;
          const key = value > 0 ? 'upColor' : value < 0 ? 'downColor' : 'noChangeColor';
          const color = indicator.styles?.bars?.[0]?.[key] ?? defaults.bars[0][key];
          return { style: previous < value ? 'stroke' : 'fill', color, borderColor: color };
        } },
    ],
    calc: makeIncrementalMacdCalc(),
  });
}

// Re-export reference helpers for tests/diagnostics without breaking existing imports.
export { wilderRsi, macd, averageTradePrice };
