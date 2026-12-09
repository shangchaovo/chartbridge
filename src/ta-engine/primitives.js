// Pure isomorphic ESM technical analysis primitives (browser + Node, zero Node-only imports).

const MINUTE = 60_000;
const DAY = 86_400_000;
const MAX_SOURCE_CLOCK_LEAD_MS = 5_000;

export const INTERVAL_MS = Object.freeze({
  '1m': MINUTE,
  '2m': 2 * MINUTE,
  '3m': 3 * MINUTE,
  '5m': 5 * MINUTE,
  '10m': 10 * MINUTE,
  '15m': 15 * MINUTE,
  '30m': 30 * MINUTE,
  '1h': 60 * MINUTE,
  '2h': 120 * MINUTE,
  '4h': 240 * MINUTE,
  '6h': 360 * MINUTE,
  '8h': 480 * MINUTE,
  '12h': 720 * MINUTE,
  '1d': DAY,
  '3d': 3 * DAY,
  '1w': 7 * DAY,
});

function resolveIntervalMs(intervalOrMs) {
  if (Number.isFinite(intervalOrMs) && intervalOrMs > 0) return intervalOrMs;
  if (typeof intervalOrMs === 'string' && Object.hasOwn(INTERVAL_MS, intervalOrMs)) {
    return INTERVAL_MS[intervalOrMs];
  }
  return null;
}

function isValidBar(b) {
  return Boolean(
    b &&
    Number.isFinite(b.timestamp) && b.timestamp > 0 &&
    Number.isFinite(b.open) &&
    Number.isFinite(b.high) &&
    Number.isFinite(b.low) &&
    Number.isFinite(b.close) &&
    b.high >= b.low &&
    b.high >= Math.max(b.open, b.close) &&
    b.low <= Math.min(b.open, b.close)
  );
}

function cleanBar(b) {
  return {
    timestamp: b.timestamp,
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    volume: Number.isFinite(b.volume) && b.volume >= 0 ? b.volume : null,
  };
}

function medianValue(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function inferIntervalMs(bars) {
  const deltas = [];
  for (let i = 1; i < bars.length; i++) {
    const a = bars[i - 1]?.timestamp;
    const b = bars[i]?.timestamp;
    if (Number.isFinite(a) && Number.isFinite(b) && b > a) {
      deltas.push(b - a);
    }
  }
  if (!deltas.length) return null;
  // Prefer the smallest recurring positive delta (handles weekend/overnight gaps).
  deltas.sort((x, y) => x - y);
  return deltas[Math.floor(deltas.length * 0.25)] || deltas[0];
}

function shouldTreatAsContinuous(rows, span, explicitContinuous) {
  if (typeof explicitContinuous === 'boolean') return explicitContinuous;
  if (!span) return false;
  const deltas = [];
  for (let i = 1; i < rows.length; i++) {
    const d = rows[i].timestamp - rows[i - 1].timestamp;
    if (d > 0) deltas.push(d);
  }
  if (!deltas.length) return true;
  if (span >= DAY) {
    // Daily/weekly equities naturally have 3-4 day weekend/holiday breaks.
    // Treat as session-based unless gaps are strictly anomalous (> 5x span).
    return false;
  }
  // Intraday: if almost all steps match span and there are only isolated gap(s),
  // treat as continuous so feed interruptions trigger gapReset; if there are
  // repeating overnight/weekend session breaks (>= 3 breaks of 8h..96h), do not wipe history.
  const irregular = deltas.filter(d => d !== span);
  const sessionBreaks = irregular.filter(d => d >= 6 * 3600_000 && d <= 96 * 3600_000);
  if (sessionBreaks.length >= 3 && irregular.length === sessionBreaks.length) {
    return false;
  }
  return true;
}

/**
 * Strict closed-bar gating, future-timestamp rejection, and continuous-gap reset (anti-repaint).
 * @param {Array} bars
 * @param {number|string|object} [intervalMs]
 * @param {object} [options]
 * @returns {{ closed: Array, forming: object|null, droppedFuture: number, gapReset: boolean, gapCount: number, droppedInvalid: number, warnings: string[], intervalMs: number|null }}
 */
export function normalizeClosedBars(bars, intervalMs, options = {}) {
  let opts = options;
  let span = resolveIntervalMs(intervalMs);
  if (intervalMs && typeof intervalMs === 'object') {
    opts = intervalMs;
    span = resolveIntervalMs(opts.intervalMs ?? opts.interval);
  }

  const now = Number.isFinite(opts?.now) ? opts.now : Date.now();
  const maxBars = Number.isInteger(opts?.maxBars) && opts.maxBars > 0 ? opts.maxBars : null;
  const meta = opts?.meta || {};
  const warnings = [];

  if (!Array.isArray(bars) || !bars.length) {
    return {
      closed: [],
      forming: null,
      droppedFuture: 0,
      gapReset: false,
      gapCount: 0,
      droppedInvalid: 0,
      warnings,
      intervalMs: span,
    };
  }

  let droppedFuture = 0;
  let droppedInvalid = 0;
  const filtered = [];

  for (const b of bars) {
    if (!b || !Number.isFinite(b.timestamp)) {
      droppedInvalid++;
      continue;
    }
    if (b.timestamp > now) {
      droppedFuture++;
      continue;
    }
    filtered.push(b);
  }

  if (droppedFuture > 0) {
    warnings.push(`已排除 ${droppedFuture} 根未来时间戳的 K 线。`);
  }

  const sliced = maxBars && filtered.length > maxBars ? filtered.slice(-maxBars) : filtered;
  if (!span) span = inferIntervalMs(sliced);
  const continuous = shouldTreatAsContinuous(sliced, span, opts?.continuous);

  let closed = [];
  let forming = null;
  let gapReset = false;
  let gapCount = 0;
  let prevTime = null;

  for (let i = 0; i < sliced.length; i++) {
    const b = sliced[i];
    const hasNext = i + 1 < sliced.length;

    if (prevTime !== null && b.timestamp <= prevTime) {
      // Duplicate or out-of-order timestamp cannot safely merge with prior history.
      droppedInvalid++;
      if (hasNext) {
        closed = [];
        gapReset = true;
      }
      warnings.push('检测到重复或乱序时间戳，已重置连续计算窗口。');
      prevTime = b.timestamp;
      continue;
    }

    if (prevTime !== null && span) {
      const delta = b.timestamp - prevTime;
      const isGap = continuous
        ? delta > span * 1.001
        : (span >= DAY ? delta > span * 7 : delta > Math.max(span * 12, 5 * DAY));
      if (isGap) {
        gapCount++;
        gapReset = true;
        closed = [];
      }
    }
    prevTime = b.timestamp;

    const deadline = Number.isFinite(b.closeTime)
      ? b.closeTime + 1
      : (span ? b.timestamp + span : b.timestamp);

    const receivedOpenTick = !hasNext && b.closed === false && now < deadline &&
      Number.isFinite(b.receivedAt) && b.receivedAt >= b.timestamp && b.receivedAt <= now &&
      Number.isFinite(b.sourceTime) && (b.sourceTime - b.receivedAt <= MAX_SOURCE_CLOCK_LEAD_MS);

    if (
      !isValidBar(b) ||
      (Number.isFinite(b.sourceTime) && b.sourceTime > now && !receivedOpenTick) ||
      (Number.isFinite(b.receivedAt) && b.receivedAt > now) ||
      (Number.isFinite(b.closeTime) && b.closeTime < b.timestamp)
    ) {
      if (Number.isFinite(b.sourceTime) && b.sourceTime > now && !receivedOpenTick) {
        droppedFuture++;
      } else {
        droppedInvalid++;
      }
      if (hasNext) closed = [];
      continue;
    }

    const bar = cleanBar(b);
    const fetchedAfterClose = Number.isFinite(meta.fetchedAt) && meta.fetchedAt >= deadline && meta.fetchedAt <= now;
    const sessionClosed = b.closed === true && !continuous && !Number.isFinite(b.closeTime);
    const ended = sessionClosed || now >= deadline;

    if (b.closed === true) {
      closed.push(bar);
    } else if (b.closed === false) {
      if (!hasNext) {
        forming = bar;
      } else {
        // Interior bar explicitly flagged unclosed breaks continuity.
        closed = [];
        droppedInvalid++;
      }
    } else if (ended && (hasNext || fetchedAfterClose || !span || now >= deadline)) {
      closed.push(bar);
    } else if (!hasNext && !ended) {
      forming = bar;
    } else {
      if (hasNext) closed = [];
      droppedInvalid++;
    }
  }

  if (gapReset) {
    warnings.push(`检测到 ${Math.max(1, gapCount)} 处时间缺口，已从最后一段连续样本重新起算。`);
  }
  if (forming) {
    warnings.push('最新未收盘 K 线已单独隔离，结构判定仅使用已收盘 K 线。');
  }

  return {
    closed,
    forming,
    droppedFuture,
    gapReset,
    gapCount,
    droppedInvalid,
    warnings,
    intervalMs: span,
  };
}

function extractNumericSeries(input, field = 'close') {
  if (!Array.isArray(input)) return [];
  return input.map(v => (typeof v === 'number' ? v : (v && typeof v === 'object' ? v[field] : NaN)));
}

/**
 * SMA-seeded Exponential Moving Average (matches src/technical-indicators.js).
 * @param {number[]|Array<{close:number}>} values
 * @param {number} period
 * @returns {(number|null)[]}
 */
export function calcEMA(values, period) {
  if (!Number.isInteger(period) || period < 1) {
    throw new RangeError('EMA period must be a positive integer.');
  }
  const series = extractNumericSeries(values);
  const out = new Array(series.length).fill(null);
  const alpha = 2 / (period + 1);
  let count = 0;
  let sum = 0;
  let avg = null;

  for (let i = 0; i < series.length; i++) {
    const v = series[i];
    if (!Number.isFinite(v)) {
      out[i] = null;
      continue;
    }
    if (avg === null) {
      sum += v / period;
      if (++count < period) {
        out[i] = null;
        continue;
      }
      avg = sum;
    } else {
      avg = alpha * v + (1 - alpha) * avg;
    }
    out[i] = avg;
  }
  return out;
}

/**
 * Wilder's Relative Strength Index.
 * @param {number[]|Array<{close:number}>} values
 * @param {number} [period=14]
 * @returns {(number|null)[]}
 */
export function calcRSI(values, period = 14) {
  if (!Number.isInteger(period) || period < 1) {
    throw new RangeError('RSI period must be a positive integer.');
  }
  const series = extractNumericSeries(values);
  const out = new Array(series.length).fill(null);
  let prev = null;
  let count = 0;
  let gain = 0;
  let loss = 0;

  for (let i = 0; i < series.length; i++) {
    const v = series[i];
    if (!Number.isFinite(v)) {
      prev = null;
      count = 0;
      gain = 0;
      loss = 0;
      out[i] = null;
      continue;
    }
    if (prev === null) {
      prev = v;
      out[i] = null;
      continue;
    }
    const diff = v - prev;
    prev = v;
    count++;
    if (count <= period) {
      gain += Math.max(diff, 0) / period;
      loss += Math.max(-diff, 0) / period;
    } else {
      gain = (gain * (period - 1) + Math.max(diff, 0)) / period;
      loss = (loss * (period - 1) + Math.max(-diff, 0)) / period;
    }
    if (count < period) {
      out[i] = null;
    } else {
      out[i] = loss === 0 ? 100 : gain === 0 ? 0 : 100 - 100 / (1 + gain / loss);
    }
  }
  return out;
}

/**
 * Standard MACD (dif, dea, hist = dif - dea).
 * @param {number[]|Array<{close:number}>} values
 * @param {number} [fast=12]
 * @param {number} [slow=26]
 * @param {number} [signal=9]
 * @returns {{ dif: (number|null)[], dea: (number|null)[], hist: (number|null)[] }}
 */
export function calcMACD(values, fast = 12, slow = 26, signal = 9) {
  const series = extractNumericSeries(values);
  const fastEma = calcEMA(series, fast);
  const slowEma = calcEMA(series, slow);
  const dif = series.map((_, i) => (
    fastEma[i] === null || slowEma[i] === null ? null : fastEma[i] - slowEma[i]
  ));
  const dea = calcEMA(dif, signal);
  const hist = dif.map((d, i) => (
    d === null || dea[i] === null ? null : d - dea[i]
  ));
  return { dif, dea, hist };
}

/**
 * Wilder's Average True Range.
 * @param {Array<{high:number, low:number, close:number}>} bars
 * @param {number} [period=14]
 * @returns {(number|null)[]}
 */
export function calcATR(bars, period = 14) {
  if (!Number.isInteger(period) || period < 1) {
    throw new RangeError('ATR period must be a positive integer.');
  }
  if (!Array.isArray(bars) || !bars.length) return [];
  const out = new Array(bars.length).fill(null);
  let sum = 0;
  let count = 0;
  let atr = null;

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (!b || !Number.isFinite(b.high) || !Number.isFinite(b.low)) continue;
    const prevClose = i > 0 && Number.isFinite(bars[i - 1]?.close) ? bars[i - 1].close : null;
    const tr = prevClose === null
      ? b.high - b.low
      : Math.max(b.high - b.low, Math.abs(b.high - prevClose), Math.abs(b.low - prevClose));

    if (atr === null) {
      sum += tr;
      count++;
      if (count === period) {
        atr = sum / period;
        out[i] = atr;
      }
    } else {
      atr = (atr * (period - 1) + tr) / period;
      out[i] = atr;
    }
  }
  return out;
}

/**
 * Wilder's Directional Movement Index (ADX + +DI / -DI).
 * @param {Array<{high:number, low:number, close:number}>} bars
 * @param {number} [period=14]
 * @returns {{ adx: (number|null)[], plusDI: (number|null)[], minusDI: (number|null)[] }}
 */
export function calcDMI(bars, period = 14) {
  if (!Number.isInteger(period) || period < 1) {
    throw new RangeError('ADX period must be a positive integer.');
  }
  if (!Array.isArray(bars) || !bars.length) {
    return { adx: [], plusDI: [], minusDI: [] };
  }
  const n = bars.length;
  const adx = new Array(n).fill(null);
  const plusDI = new Array(n).fill(null);
  const minusDI = new Array(n).fill(null);
  if (n <= period) return { adx, plusDI, minusDI };

  let trSum = 0;
  let plusSum = 0;
  let minusSum = 0;
  let dxSum = 0;
  let dxCount = 0;
  let smoothTR = null;
  let smoothPlus = null;
  let smoothMinus = null;
  let smoothADX = null;

  for (let i = 1; i < n; i++) {
    const cur = bars[i];
    const prev = bars[i - 1];
    if (!cur || !prev || !Number.isFinite(cur.high) || !Number.isFinite(cur.low) ||
        !Number.isFinite(prev.high) || !Number.isFinite(prev.low) || !Number.isFinite(prev.close)) {
      continue;
    }
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close)
    );
    const upMove = cur.high - prev.high;
    const downMove = prev.low - cur.low;
    const plusDM = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDM = downMove > upMove && downMove > 0 ? downMove : 0;

    if (i <= period) {
      trSum += tr;
      plusSum += plusDM;
      minusSum += minusDM;
      if (i < period) continue;
      smoothTR = trSum;
      smoothPlus = plusSum;
      smoothMinus = minusSum;
    } else {
      smoothTR = smoothTR - smoothTR / period + tr;
      smoothPlus = smoothPlus - smoothPlus / period + plusDM;
      smoothMinus = smoothMinus - smoothMinus / period + minusDM;
    }

    const pdi = smoothTR > 0 ? (100 * smoothPlus) / smoothTR : 0;
    const mdi = smoothTR > 0 ? (100 * smoothMinus) / smoothTR : 0;
    plusDI[i] = pdi;
    minusDI[i] = mdi;

    const diSum = pdi + mdi;
    const dx = diSum > 0 ? (100 * Math.abs(pdi - mdi)) / diSum : 0;

    if (smoothADX === null) {
      dxSum += dx;
      dxCount++;
      if (dxCount === period) {
        smoothADX = dxSum / period;
        adx[i] = smoothADX;
      }
    } else {
      smoothADX = (smoothADX * (period - 1) + dx) / period;
      adx[i] = smoothADX;
    }
  }

  return { adx, plusDI, minusDI };
}

/**
 * Wilder's Average Directional Index.
 * @param {Array<{high:number, low:number, close:number}>} bars
 * @param {number} [period=14]
 * @returns {(number|null)[]}
 */
export function calcADX(bars, period = 14) {
  return calcDMI(bars, period).adx;
}

/**
 * Strict causal (non-repainting) pivot extractor with ATR amplitude and minimum bar spacing filter.
 * A pivot at index i is only eligible once bar i + radius has closed.
 * @param {Array} bars
 * @param {object} [options]
 * @returns {Array<{ index: number, timestamp: number, price: number, type: 'high'|'low', bar: object, confirmedAt: number }>}
 */
export function extractSwings(bars, { atr, atrMult = 1.2, minBars = 3, radius = 2 } = {}) {
  if (!Array.isArray(bars) || bars.length < radius * 2 + 1) return [];
  const r = Math.max(1, Math.floor(radius));
  const spacing = Math.max(1, Math.floor(minBars));
  const mult = Number.isFinite(atrMult) && atrMult >= 0 ? atrMult : 1.2;

  const atrSeries = Array.isArray(atr) && atr.length === bars.length ? atr : calcATR(bars, 14);

  // Build causal running median true range fallback for bars before ATR warms up.
  const trs = new Array(bars.length);
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const prevClose = i > 0 ? bars[i - 1].close : b.open;
    trs[i] = Math.max(b.high - b.low, Math.abs(b.high - prevClose), Math.abs(b.low - prevClose));
  }

  const getLocalAtr = idx => {
    if (Number.isFinite(atrSeries[idx]) && atrSeries[idx] > 0) return atrSeries[idx];
    const slice = trs.slice(Math.max(0, idx - 13), idx + 1);
    return medianValue(slice) || trs[idx] || 0;
  };

  const swings = [];

  for (let i = r; i < bars.length - r; i++) {
    const b = bars[i];
    let isHigh = true;
    let isLow = true;

    for (let k = i - r; k < i; k++) {
      if (bars[k].high >= b.high) isHigh = false;
      if (bars[k].low <= b.low) isLow = false;
    }
    for (let k = i + 1; k <= i + r; k++) {
      if (bars[k].high > b.high) isHigh = false;
      if (bars[k].low < b.low) isLow = false;
    }

    // Outside bar (simultaneous local high and low): intrabar ordering is ambiguous from OHLC.
    if (isHigh === isLow) continue;

    const type = isHigh ? 'high' : 'low';
    const price = isHigh ? b.high : b.low;
    const cand = {
      index: i,
      timestamp: b.timestamp,
      price,
      type,
      bar: b,
      confirmedAt: i + r,
    };

    const last = swings.at(-1);
    if (!last) {
      swings.push(cand);
      continue;
    }

    if (last.type === type) {
      if (type === 'high' ? price > last.price : price < last.price) {
        swings[swings.length - 1] = cand;
      }
      continue;
    }

    const barGap = i - last.index;
    const move = type === 'high' ? price - last.price : last.price - price;
    const threshold = getLocalAtr(i) * mult;

    if (barGap >= spacing && move > 0 && move >= threshold) {
      swings.push(cand);
    }
  }

  return swings;
}

/**
 * Volume-by-price distribution (POC, VAH, VAL, bins) proportional to bar overlap.
 * @param {Array} bars
 * @param {number} [bins=24]
 * @returns {{ poc: number|null, vah: number|null, val: number|null, bins: Array<{low:number, high:number, mid:number, volume:number, ratio:number}>, totalVolume: number }}
 */
export function calcVolumeProfile(bars, bins = 24) {
  const count = Number.isInteger(bins) && bins >= 2 && bins <= 200 ? bins : 24;
  if (!Array.isArray(bars) || !bars.length) {
    return { poc: null, vah: null, val: null, bins: [], totalVolume: 0 };
  }
  const rows = bars.filter(
    b => b && Number.isFinite(b.low) && Number.isFinite(b.high) &&
      Number.isFinite(b.close) && b.low <= b.high &&
      Number.isFinite(b.volume) && b.volume > 0
  );
  const totalVolume = rows.reduce((sum, b) => sum + b.volume, 0);
  if (!rows.length || totalVolume <= 0) {
    return { poc: null, vah: null, val: null, bins: [], totalVolume: 0 };
  }

  let low = Infinity;
  let rawHigh = -Infinity;
  for (const b of rows) {
    if (b.low < low) low = b.low;
    if (b.high > rawHigh) rawHigh = b.high;
  }
  const high = rawHigh === low ? low + Math.max(Math.abs(low) * 1e-6, 1e-8) : rawHigh;
  const width = (high - low) / count;

  const buckets = Array.from({ length: count }, (_, idx) => {
    const bLow = low + idx * width;
    const bHigh = low + (idx + 1) * width;
    return { low: bLow, high: bHigh, mid: (bLow + bHigh) / 2, volume: 0, ratio: 0 };
  });

  for (const b of rows) {
    const range = b.high - b.low;
    if (range <= 0) {
      const idx = Math.max(0, Math.min(count - 1, Math.floor((b.close - low) / width)));
      buckets[idx].volume += b.volume;
      continue;
    }
    const startIdx = Math.max(0, Math.floor((b.low - low) / width));
    const endIdx = Math.min(count - 1, Math.floor((b.high - low) / width));
    for (let idx = startIdx; idx <= endIdx; idx++) {
      const bin = buckets[idx];
      const overlap = Math.max(0, Math.min(bin.high, b.high) - Math.max(bin.low, b.low));
      if (overlap > 0) bin.volume += (b.volume * overlap) / range;
    }
  }

  let pocIndex = 0;
  for (let i = 0; i < buckets.length; i++) {
    buckets[i].ratio = buckets[i].volume / totalVolume;
    if (buckets[i].volume > buckets[pocIndex].volume) pocIndex = i;
  }

  let left = pocIndex;
  let right = pocIndex;
  let area = buckets[pocIndex].volume;
  const target = totalVolume * 0.7;

  while (area < target && (left > 0 || right < count - 1)) {
    const leftVol = left > 0 ? buckets[left - 1].volume : -1;
    const rightVol = right < count - 1 ? buckets[right + 1].volume : -1;
    if (leftVol >= rightVol && left > 0) {
      area += buckets[--left].volume;
    } else if (right < count - 1) {
      area += buckets[++right].volume;
    } else {
      break;
    }
  }

  return {
    poc: buckets[pocIndex].mid,
    vah: buckets[right].high,
    val: buckets[left].low,
    bins: buckets,
    totalVolume,
  };
}

/**
 * Compact numeric price formatter.
 * @param {number} price
 * @param {number} [precision]
 * @returns {string}
 */
export function formatPriceCompact(price, precision) {
  if (!Number.isFinite(price)) return '-';
  if (Number.isInteger(precision) && precision >= 0) {
    const p = Math.min(10, precision);
    return price.toFixed(p);
  }
  const abs = Math.abs(price);
  let decimals;
  if (abs === 0) decimals = 2;
  else if (abs >= 1000) decimals = 2;
  else if (abs >= 10) decimals = 2;
  else if (abs >= 1) decimals = 3;
  else if (abs >= 0.01) decimals = 4;
  else if (abs >= 0.0001) decimals = 6;
  else decimals = 8;
  return Number(price.toFixed(decimals)).toString();
}
