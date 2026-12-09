// Isomorphic drawing-linked K-line touch / breakout alert geometry & evaluator.
// Pure ESM — zero Node-only imports (runs identically in browser and Node).

const INTERVAL_MS = Object.freeze({
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
  '1w': 604_800_000,
});

export const ALERTABLE_DRAWING_TYPES = Object.freeze([
  'horizontalStraightLine',
  'priceLine',
  'horizontalRayLine',
  'horizontalSegment',
  'segment',
  'rayLine',
  'straightLine',
  'arrowLine',
  'parallelStraightLine',
  'priceChannelLine',
  'rect',
]);

const ALERTABLE_SET = new Set(ALERTABLE_DRAWING_TYPES);
const CHANNEL_TYPES = new Set(['parallelStraightLine', 'priceChannelLine']);
const BAND_TYPES = new Set(['rect']);

export const DRAWING_TYPE_LABELS = Object.freeze({
  horizontalStraightLine: '水平线',
  priceLine: '价格线',
  horizontalRayLine: '水平射线',
  horizontalSegment: '水平线段',
  segment: '趋势线段',
  rayLine: '射线',
  straightLine: '趋势直线',
  arrowLine: '箭头线',
  parallelStraightLine: '平行通道',
  priceChannelLine: '价格通道',
  rect: '矩形区间',
});

export const DRAWING_ALERT_CONDITIONS = Object.freeze([
  'touch',
  'cross_up',
  'cross_down',
  'close_cross',
]);

export const DRAWING_CONDITION_LABELS = Object.freeze({
  touch: 'K线触碰',
  cross_up: '向上突破',
  cross_down: '向下跌破',
  close_cross: '收盘突破/跌破',
});

export const DRAWING_ALERT_FREQUENCIES = Object.freeze(['once', 'once_per_bar']);

export const DRAWING_FREQUENCY_LABELS = Object.freeze({
  once: '仅触发一次',
  once_per_bar: '每根K线一次',
});

export const DRAWING_ALERT_RAILS = Object.freeze(['any', 'upper', 'lower']);

export const DRAWING_RAIL_LABELS = Object.freeze({
  any: '任意边界',
  upper: '上轨 / 上沿',
  lower: '下轨 / 下沿',
});

const finite = v => typeof v === 'number' && Number.isFinite(v);

export function isAlertableDrawing(drawingOrName) {
  const name = typeof drawingOrName === 'string' ? drawingOrName : drawingOrName?.name;
  return typeof name === 'string' && ALERTABLE_SET.has(name);
}

export function isChannelOrBandDrawing(drawingOrName) {
  const name = typeof drawingOrName === 'string' ? drawingOrName : drawingOrName?.name;
  return typeof name === 'string' && (CHANNEL_TYPES.has(name) || BAND_TYPES.has(name));
}

export function defaultDrawingAlertOptions(drawing) {
  const name = typeof drawing === 'string' ? drawing : drawing?.name;
  return {
    condition: 'touch',
    frequency: 'once',
    rail: isChannelOrBandDrawing(name) ? 'any' : 'any',
  };
}

function pointX(point, axis) {
  if (!point) return null;
  if (axis && typeof axis.indexAt === 'function') {
    if (Number.isFinite(point.timestamp)) {
      const idx = axis.indexAt(point.timestamp);
      if (finite(idx)) return idx;
    }
    if (finite(point.dataIndex)) return point.dataIndex;
  }
  if (finite(point.timestamp)) return point.timestamp;
  if (finite(point.dataIndex)) return point.dataIndex;
  return null;
}

function queryX(timestamp, options) {
  const axis = options?.axis;
  if (axis && typeof axis.indexAt === 'function' && finite(timestamp)) {
    const idx = axis.indexAt(timestamp);
    if (finite(idx)) return idx;
  }
  if (finite(options?.dataIndex) && !finite(timestamp)) return options.dataIndex;
  return finite(timestamp) ? timestamp : null;
}

function interpolateLine(x0, v0, x1, v1, x) {
  if (![x0, v0, x1, v1, x].every(finite)) return null;
  if (x1 === x0) return v0;
  return v0 + ((x - x0) / (x1 - x0)) * (v1 - v0);
}

/**
 * Compute active drawing price/rail/band at a given timestamp (or bar axis index).
 * Returns { active, kind: 'line'|'channel'|'band', price, upper?, lower? }.
 */
export function drawingLevelAt(drawing, timestamp, options = {}) {
  const inactive = (kind = 'line') => ({ active: false, kind, price: null });
  if (!drawing || !isAlertableDrawing(drawing)) return inactive();
  const points = Array.isArray(drawing.points) ? drawing.points : [];
  const name = drawing.name;
  const axis = options?.axis || null;
  const x = queryX(timestamp, options);

  // Horizontal full line / price line
  if (name === 'horizontalStraightLine' || name === 'priceLine') {
    const v = points[0]?.value;
    if (!finite(v) || v <= 0) return inactive('line');
    return { active: true, kind: 'line', price: v };
  }

  // Horizontal ray
  if (name === 'horizontalRayLine') {
    const p0 = points[0], p1 = points[1];
    if (!finite(p0?.value) || p0.value <= 0) return inactive('line');
    const x0 = pointX(p0, axis);
    const x1 = pointX(p1, axis);
    if (finite(x) && finite(x0)) {
      const goesLeft = finite(x1) && x1 < x0;
      if (goesLeft ? x > x0 : x < x0) return inactive('line');
    }
    return { active: true, kind: 'line', price: p0.value };
  }

  // Horizontal segment
  if (name === 'horizontalSegment') {
    const p0 = points[0], p1 = points[1];
    if (!finite(p0?.value) || p0.value <= 0) return inactive('line');
    const x0 = pointX(p0, axis);
    const x1 = pointX(p1, axis);
    if (finite(x) && finite(x0) && finite(x1)) {
      const lo = Math.min(x0, x1), hi = Math.max(x0, x1);
      if (x < lo || x > hi) return inactive('line');
    }
    return { active: true, kind: 'line', price: p0.value };
  }

  // Sloped lines: segment, arrowLine, rayLine, straightLine
  if (name === 'segment' || name === 'arrowLine' || name === 'rayLine' || name === 'straightLine') {
    const p0 = points[0], p1 = points[1];
    if (!finite(p0?.value) || !finite(p1?.value)) return inactive('line');
    const x0 = pointX(p0, axis);
    const x1 = pointX(p1, axis);
    if (!finite(x0) || !finite(x1)) return inactive('line');
    const evalX = finite(x) ? x : x1;
    if (name === 'segment' || name === 'arrowLine') {
      const lo = Math.min(x0, x1), hi = Math.max(x0, x1);
      if (evalX < lo || evalX > hi) return inactive('line');
    } else if (name === 'rayLine') {
      const goesLeft = x1 < x0;
      if (goesLeft ? evalX > x0 : evalX < x0) return inactive('line');
    }
    const val = interpolateLine(x0, p0.value, x1, p1.value, evalX);
    if (!finite(val) || val <= 0) return inactive('line');
    return { active: true, kind: 'line', price: val };
  }

  // Parallel channels: 3 anchor points (p0-p1 baseline + p2 parallel rail offset)
  if (CHANNEL_TYPES.has(name)) {
    const p0 = points[0], p1 = points[1], p2 = points[2];
    if (!finite(p0?.value) || !finite(p1?.value) || !finite(p2?.value)) return inactive('channel');
    const x0 = pointX(p0, axis);
    const x1 = pointX(p1, axis);
    const x2 = pointX(p2, axis);
    if (!finite(x0) || !finite(x1) || !finite(x2)) return inactive('channel');
    const evalX = finite(x) ? x : Math.max(x0, x1, x2);
    const baseAtP2 = interpolateLine(x0, p0.value, x1, p1.value, x2);
    const baseAtEval = interpolateLine(x0, p0.value, x1, p1.value, evalX);
    if (!finite(baseAtP2) || !finite(baseAtEval)) return inactive('channel');
    const offset = p2.value - baseAtP2;
    const otherAtEval = baseAtEval + offset;
    const upper = Math.max(baseAtEval, otherAtEval);
    const lower = Math.min(baseAtEval, otherAtEval);
    if (upper <= 0 || lower <= 0) return inactive('channel');
    return { active: true, kind: 'channel', price: (upper + lower) / 2, upper, lower };
  }

  // Rectangle / Zone
  if (BAND_TYPES.has(name)) {
    const p0 = points[0], p1 = points[1];
    if (!finite(p0?.value) || !finite(p1?.value)) return inactive('band');
    const upper = Math.max(p0.value, p1.value);
    const lower = Math.min(p0.value, p1.value);
    if (upper <= 0 || lower <= 0) return inactive('band');
    const x0 = pointX(p0, axis);
    const x1 = pointX(p1, axis);
    if (!options?.ignoreTimeRange && finite(x) && finite(x0) && finite(x1)) {
      const startX = Math.min(x0, x1);
      // Supply/demand zone boxes stay active from box start forward (including future bars returning to the zone)
      if (x < startX) return inactive('band');
    }
    return { active: true, kind: 'band', price: (upper + lower) / 2, upper, lower };
  }

  return inactive();
}

function fmtPrice(v, precision) {
  if (!finite(v)) return '—';
  if (Number.isInteger(precision) && precision >= 0 && precision <= 8) return v.toFixed(precision);
  return Number(v.toPrecision(6)).toString();
}

export function formatDrawingAlertSummary(alert, drawing = null, precision = null) {
  if (!alert || typeof alert !== 'object') return '';
  const resolved = drawing || (alert.drawingName && Array.isArray(alert.points) ? { name: alert.drawingName, points: alert.points } : null);
  const typeLabel = DRAWING_TYPE_LABELS[resolved?.name || alert.drawingName] || '画线';
  const condLabel = DRAWING_CONDITION_LABELS[alert.condition] || 'K线触碰';
  const freqLabel = DRAWING_FREQUENCY_LABELS[alert.frequency] || '仅触发一次';
  const isMulti = isChannelOrBandDrawing(resolved?.name || alert.drawingName);
  const railSuffix = isMulti && alert.rail && alert.rail !== 'any' ? ` (${DRAWING_RAIL_LABELS[alert.rail] || alert.rail})` : '';

  const level = resolved ? drawingLevelAt(resolved, Date.now(), { ignoreTimeRange: true }) : null;
  let priceDesc = '';
  if (level?.active) {
    if (level.kind === 'channel' || level.kind === 'band') {
      if (alert.rail === 'upper') priceDesc = ` ${fmtPrice(level.upper, precision)}`;
      else if (alert.rail === 'lower') priceDesc = ` ${fmtPrice(level.lower, precision)}`;
      else priceDesc = ` [${fmtPrice(level.lower, precision)}–${fmtPrice(level.upper, precision)}]`;
    } else if (finite(level.price)) {
      priceDesc = ` ${fmtPrice(level.price, precision)}`;
    }
  } else if (finite(alert.price)) {
    priceDesc = ` ${fmtPrice(alert.price, precision)}`;
  }

  const parts = [`${typeLabel}${railSuffix}${priceDesc}`, condLabel, freqLabel];
  if (alert.orphaned) parts.push('画线已删除');
  return parts.join(' · ');
}

function sanitizePoints(points) {
  return (Array.isArray(points) ? points : [])
    .slice(0, 6)
    .filter(p => p && finite(p.value) && p.value > 0)
    .map(p => ({
      value: p.value,
      ...(finite(p.timestamp) ? { timestamp: p.timestamp } : {}),
      ...(Number.isInteger(p.dataIndex) ? { dataIndex: p.dataIndex } : {}),
    }));
}

export function buildDrawingAlert({
  id,
  drawing,
  symbol,
  interval = '1h',
  condition = 'touch',
  frequency = 'once',
  rail = 'any',
  message = '',
  notice = null,
  now = Date.now(),
  currentTimestamp = null,
} = {}) {
  if (!drawing || !isAlertableDrawing(drawing)) {
    throw new Error('当前画线类型不支持设置触碰警报。');
  }
  if (!drawing.id || typeof drawing.id !== 'string') {
    throw new Error('画线缺少有效 ID。');
  }
  if (!symbol || typeof symbol !== 'string') {
    throw new Error('警报缺少标的符号。');
  }
  const safeCond = DRAWING_ALERT_CONDITIONS.includes(condition) ? condition : 'touch';
  const safeFreq = DRAWING_ALERT_FREQUENCIES.includes(frequency) ? frequency : 'once';
  const safeRail = DRAWING_ALERT_RAILS.includes(rail) ? rail : 'any';
  const points = sanitizePoints(drawing.points);
  if (!points.length) {
    throw new Error('画线缺少有效的价格锚点。');
  }
  const level = drawingLevelAt({ name: drawing.name, points }, currentTimestamp ?? now, { ignoreTimeRange: true });
  let previewPrice = level.active
    ? (safeRail === 'upper' && finite(level.upper) ? level.upper : safeRail === 'lower' && finite(level.lower) ? level.lower : level.price)
    : points[0].value;
  if (!finite(previewPrice) || previewPrice <= 0) previewPrice = points[0].value;

  return {
    id: id || `dalert-${drawing.id}-${now}`,
    kind: 'drawing',
    drawingId: drawing.id,
    drawingName: drawing.name,
    symbol,
    interval,
    direction: 'reach',
    condition: safeCond,
    frequency: safeFreq,
    rail: isChannelOrBandDrawing(drawing.name) ? safeRail : 'any',
    points,
    price: Number(previewPrice),
    message: String(message || '').trim().slice(0, 200),
    createdAt: now,
    firedAt: null,
    triggerPrice: null,
    lastFiredBarTime: null,
    lastTriggeredAt: null,
    notice,
    paused: false,
    orphaned: false,
    generation: 0,
  };
}

function samePoints(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]?.value !== b[i]?.value || a[i]?.timestamp !== b[i]?.timestamp || a[i]?.dataIndex !== b[i]?.dataIndex) {
      return false;
    }
  }
  return true;
}

function lookupDrawing(drawingsSource, symbol, interval, drawingId) {
  if (!drawingsSource || !drawingId) return null;
  if (Array.isArray(drawingsSource)) {
    return drawingsSource.find(d => d && d.id === drawingId) || null;
  }
  if (typeof drawingsSource === 'object') {
    const key = `${symbol}|${interval}`;
    const list = drawingsSource[key];
    if (Array.isArray(list)) {
      const hit = list.find(d => d && d.id === drawingId);
      if (hit) return hit;
    }
    // Fallback: search all intervals for same symbol in case interval key differs slightly
    for (const [k, rows] of Object.entries(drawingsSource)) {
      if (!k.startsWith(`${symbol}|`) || !Array.isArray(rows)) continue;
      const hit = rows.find(d => d && d.id === drawingId);
      if (hit) return hit;
    }
  }
  return null;
}

export function syncAlertsWithDrawings(alerts, drawingsSource, { symbol = null, interval = null, currentTimestamp = null } = {}) {
  if (!Array.isArray(alerts)) return { alerts: [], changed: false };
  const isScopedArray = Array.isArray(drawingsSource);
  let changed = false;
  const now = currentTimestamp ?? Date.now();

  const nextAlerts = alerts.map(alert => {
    if (!alert || alert.kind !== 'drawing') return alert;
    if (isScopedArray && ((symbol && alert.symbol !== symbol) || (interval && alert.interval !== interval))) {
      return alert;
    }
    const found = lookupDrawing(drawingsSource, alert.symbol, alert.interval, alert.drawingId);
    if (!found || !isAlertableDrawing(found)) {
      if (!alert.orphaned || !alert.paused) {
        changed = true;
        return { ...alert, orphaned: true, paused: true };
      }
      return alert;
    }
    const nextPoints = sanitizePoints(found.points);
    const level = drawingLevelAt({ name: found.name, points: nextPoints }, now, { ignoreTimeRange: true });
    const nextPreview = level.active
      ? (alert.rail === 'upper' && finite(level.upper) ? level.upper : alert.rail === 'lower' && finite(level.lower) ? level.lower : level.price)
      : (nextPoints[0]?.value ?? alert.price);

    const pointsChanged = !samePoints(alert.points, nextPoints);
    const nameChanged = alert.drawingName !== found.name;
    const orphanCleared = Boolean(alert.orphaned);
    const priceChanged = finite(nextPreview) && nextPreview > 0 && Math.abs((alert.price || 0) - nextPreview) > 1e-12;

    if (pointsChanged || nameChanged || orphanCleared || priceChanged) {
      changed = true;
      return {
        ...alert,
        drawingName: found.name,
        points: nextPoints,
        price: finite(nextPreview) && nextPreview > 0 ? Number(nextPreview) : alert.price,
        orphaned: false,
      };
    }
    return alert;
  });

  return { alerts: nextAlerts, changed };
}

function evalLineCandle(condition, levelPrice, candle, prevPrice) {
  const { open, high, low, close, closed } = candle;
  const ref = finite(prevPrice) ? prevPrice : open;

  if (condition === 'touch') {
    const insideBar = low <= levelPrice && high >= levelPrice;
    const gapCross = (ref < levelPrice && high >= levelPrice) || (ref > levelPrice && low <= levelPrice);
    if (insideBar || gapCross) {
      const trig = insideBar ? levelPrice : close;
      return { triggered: true, triggerPrice: trig, reason: `K线触碰价位 ${fmtPrice(levelPrice)}` };
    }
    return null;
  }

  if (condition === 'cross_up') {
    if ((ref < levelPrice && high >= levelPrice) || (open < levelPrice && close >= levelPrice)) {
      return { triggered: true, triggerPrice: close >= levelPrice ? close : high, reason: `向上突破 ${fmtPrice(levelPrice)}` };
    }
    return null;
  }

  if (condition === 'cross_down') {
    if ((ref > levelPrice && low <= levelPrice) || (open > levelPrice && close <= levelPrice)) {
      return { triggered: true, triggerPrice: close <= levelPrice ? close : low, reason: `向下跌破 ${fmtPrice(levelPrice)}` };
    }
    return null;
  }

  if (condition === 'close_cross') {
    if (closed !== true) return null;
    if ((ref < levelPrice && close >= levelPrice) || (open < levelPrice && close >= levelPrice)) {
      return { triggered: true, triggerPrice: close, reason: `收盘突破 ${fmtPrice(levelPrice)}` };
    }
    if ((ref > levelPrice && close <= levelPrice) || (open > levelPrice && close <= levelPrice)) {
      return { triggered: true, triggerPrice: close, reason: `收盘跌破 ${fmtPrice(levelPrice)}` };
    }
    return null;
  }

  return null;
}

function evalLineQuote(condition, levelPrice, price, prevPrice) {
  if (condition === 'close_cross') return null; // Only closed candles trigger close_cross
  if (!finite(prevPrice) || !finite(price)) return null;
  const up = prevPrice < levelPrice && price >= levelPrice;
  const down = prevPrice > levelPrice && price <= levelPrice;

  if (condition === 'touch' && (up || down)) {
    return { triggered: true, triggerPrice: price, reason: `实时价触碰 ${fmtPrice(levelPrice)}` };
  }
  if (condition === 'cross_up' && up) {
    return { triggered: true, triggerPrice: price, reason: `实时价向上突破 ${fmtPrice(levelPrice)}` };
  }
  if (condition === 'cross_down' && down) {
    return { triggered: true, triggerPrice: price, reason: `实时价向下跌破 ${fmtPrice(levelPrice)}` };
  }
  return null;
}

/**
 * Evaluate a drawing-linked alert against a candle or quote event.
 * Returns { triggered, triggerPrice, barTimestamp, reason }.
 */
export function evaluateDrawingAlert(alert, drawing, event, prevPrice, options = {}) {
  const miss = { triggered: false, triggerPrice: null, barTimestamp: null, reason: '' };
  if (!alert || alert.kind !== 'drawing' || alert.paused || alert.orphaned) return miss;
  const frequency = alert.frequency || 'once';
  if (frequency === 'once' && alert.firedAt) return miss;
  if (!event || typeof event !== 'object') return miss;

  const isCandle = event.type === 'candle' || (event.candle && typeof event.candle === 'object');
  const isQuote = !isCandle && (event.type === 'quote' || finite(event.price) || finite(event.quote?.price));
  if (!isCandle && !isQuote) return miss;

  const eventSymbol = event.symbol ?? event.quote?.symbol;
  if (eventSymbol && eventSymbol !== alert.symbol) return miss;

  const resolvedDrawing = drawing || (alert.drawingName && Array.isArray(alert.points)
    ? { id: alert.drawingId, name: alert.drawingName, points: alert.points }
    : null);
  if (!resolvedDrawing || !isAlertableDrawing(resolvedDrawing)) return miss;

  const condition = alert.condition || 'touch';
  const rail = alert.rail || 'any';

  if (isCandle) {
    const candle = event.candle || event;
    if (event.interval && alert.interval && event.interval !== alert.interval) return miss;
    if (![candle.open, candle.high, candle.low, candle.close].every(finite)) return miss;
    const barTimestamp = finite(candle.timestamp) ? candle.timestamp : null;
    if (frequency === 'once_per_bar' && barTimestamp !== null && alert.lastFiredBarTime === barTimestamp) {
      return miss;
    }

    const level = drawingLevelAt(resolvedDrawing, barTimestamp ?? Date.now(), options);
    if (!level.active) return miss;

    // Band (rectangle) with rail === 'any'
    if (level.kind === 'band' && rail === 'any') {
      if (condition === 'touch') {
        const overlaps = candle.high >= level.lower && candle.low <= level.upper;
        if (overlaps) {
          const trig = candle.close >= level.lower && candle.close <= level.upper
            ? candle.close
            : (Math.abs(candle.close - level.upper) <= Math.abs(candle.close - level.lower) ? level.upper : level.lower);
          return { triggered: true, triggerPrice: trig, barTimestamp, reason: `K线进入/触碰区间 [${fmtPrice(level.lower)}–${fmtPrice(level.upper)}]` };
        }
        return miss;
      }
      if (condition === 'cross_up') {
        const hit = evalLineCandle('cross_up', level.upper, candle, prevPrice);
        return hit ? { ...hit, barTimestamp } : miss;
      }
      if (condition === 'cross_down') {
        const hit = evalLineCandle('cross_down', level.lower, candle, prevPrice);
        return hit ? { ...hit, barTimestamp } : miss;
      }
      if (condition === 'close_cross') {
        const up = evalLineCandle('close_cross', level.upper, candle, prevPrice);
        if (up) return { ...up, barTimestamp };
        const dn = evalLineCandle('close_cross', level.lower, candle, prevPrice);
        if (dn) return { ...dn, barTimestamp };
        return miss;
      }
    }

    // Line or specific rail(s)
    const targets = level.kind === 'line'
      ? [level.price]
      : rail === 'upper'
        ? [level.upper]
        : rail === 'lower'
          ? [level.lower]
          : [level.upper, level.lower];

    for (const target of targets) {
      if (!finite(target) || target <= 0) continue;
      const hit = evalLineCandle(condition, target, candle, prevPrice);
      if (hit) return { ...hit, barTimestamp };
    }
    return miss;
  }

  // Quote event
  const quote = event.quote || event;
  const price = quote.price;
  if (!finite(price) || price <= 0) return miss;
  const evalTs = finite(quote.timestamp) ? quote.timestamp : (options.now ?? Date.now());
  const intervalMs = INTERVAL_MS[alert.interval] || 60_000;
  const barTimestamp = Math.floor(evalTs / intervalMs) * intervalMs;
  if (frequency === 'once_per_bar' && alert.lastFiredBarTime === barTimestamp) {
    return miss;
  }

  const level = drawingLevelAt(resolvedDrawing, evalTs, options);
  if (!level.active) return miss;

  if (level.kind === 'band' && rail === 'any') {
    if (condition === 'touch' && finite(prevPrice)) {
      const enterFromBelow = prevPrice < level.lower && price >= level.lower;
      const enterFromAbove = prevPrice > level.upper && price <= level.upper;
      if (enterFromBelow || enterFromAbove) {
        return { triggered: true, triggerPrice: price, barTimestamp, reason: `实时价进入区间 [${fmtPrice(level.lower)}–${fmtPrice(level.upper)}]` };
      }
      return miss;
    }
    if (condition === 'cross_up') {
      const hit = evalLineQuote('cross_up', level.upper, price, prevPrice);
      return hit ? { ...hit, barTimestamp } : miss;
    }
    if (condition === 'cross_down') {
      const hit = evalLineQuote('cross_down', level.lower, price, prevPrice);
      return hit ? { ...hit, barTimestamp } : miss;
    }
    return miss;
  }

  const targets = level.kind === 'line'
    ? [level.price]
    : rail === 'upper'
      ? [level.upper]
      : rail === 'lower'
        ? [level.lower]
        : [level.upper, level.lower];

  for (const target of targets) {
    if (!finite(target) || target <= 0) continue;
    const hit = evalLineQuote(condition, target, price, prevPrice);
    if (hit) return { ...hit, barTimestamp };
  }
  return miss;
}
