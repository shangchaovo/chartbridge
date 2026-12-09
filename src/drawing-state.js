import {isTrendLine, TREND_SESSION_GRID} from './trend-lines.js';
import {isUsEquityFeed,usRegularSession} from './market-session.js';

// A saved drawing belongs to a symbol. Its original interval key remains its
// storage address so existing collaboration IDs and operations stay compatible.
export function symbolDrawings(drawings, symbol) {
  return Object.fromEntries(Object.entries(drawings || {}).filter(([key, values]) => key.startsWith(`${symbol}|`) && values?.length).sort(([a], [b]) => a.localeCompare(b)));
}

export function replaceSymbolDrawings(drawings, symbol, next) {
  for (const key of Object.keys(drawings)) if (key.startsWith(`${symbol}|`)) delete drawings[key];
  Object.assign(drawings, structuredClone(next));
}

export function intervalMilliseconds(interval) {
  const match = /^(\d+)(m|h|d|w)$/.exec(interval);
  return match ? Number(match[1]) * {m:60000,h:3600000,d:86400000,w:604800000}[match[2]] : 0;
}

const DAY = 86400000, WEEK = 7 * DAY;
const axes = new WeakMap();
const mod = (n, span) => ((n % span) + span) % span;

function lowerBound(count, at, value) {
  let lo = 0, hi = count;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (at(mid) < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// Repeat the slots observed in a majority of up to four weeks at this edge.
// This is a drawing grid outside history. No OHLC bars or holiday data are synthesized.
function edgeOffsets(candles, step, direction) {
  if (!step || step >= WEEK) return [];
  const last = candles.length - 1, span = candles[last].timestamp - candles[0].timestamp;
  const weeks = Math.min(4, Math.floor(span / WEEK));
  if (weeks < 2) return [];
  const edge = candles[direction > 0 ? last : 0].timestamp, votes = new Map();
  for (let i = direction > 0 ? last : 0; i >= 0 && i <= last; i -= direction) {
    const stamp = candles[i].timestamp;
    if (direction * (edge - stamp) >= weeks * WEEK) break;
    // A daily session may open an hour earlier/later across a DST change.
    const time = step === DAY ? stamp - mod(stamp, DAY) + mod(edge, DAY) : stamp;
    const offset = mod(direction * (time - edge), WEEK) || WEEK;
    votes.set(offset, (votes.get(offset) || 0) + 1);
  }
  const offsets = [...votes].filter(([, count]) => count > weeks / 2).map(([offset]) => offset).sort((a, b) => a - b);
  // A continuously traded series uses its nominal grid, including isolated missing bars.
  return offsets.length >= WEEK / step * .95 ? [] : offsets;
}

function makeDrawingAxis(candles, interval, feed) {
  const last = candles.length - 1, step = intervalMilliseconds(interval);
  const firstTime = candles[0].timestamp, lastTime = candles[last].timestamp;
  const us = isUsEquityFeed(feed) && step <= DAY;
  function sessionTime(index) {
    const edge = index < 0 ? firstTime : lastTime, delta = index < 0 ? index : index-last;
    const session = usRegularSession(edge), count = step===DAY ? 1 : Math.ceil(6.5*3600000/step);
    const slot = (step===DAY ? 0 : Math.round((edge-session.start)/step))+delta;
    let days = Math.floor(slot/count), date = new Date(`${session.day}T12:00:00Z`);
    const direction = Math.sign(days), weeks = Math.floor(Math.abs(days)/5);
    date.setUTCDate(date.getUTCDate()+direction*weeks*7);days=Math.abs(days)%5;
    while(days){date.setUTCDate(date.getUTCDate()+direction);if(date.getUTCDay()!==0&&date.getUTCDay()!==6)days--;}
    return usRegularSession(date.getTime()).start+mod(slot,count)*(step===DAY?0:step);
  }
  const grids = new Map();
  function grid(direction) {
    if (!grids.has(direction)) grids.set(direction, edgeOffsets(candles, step, direction));
    return grids.get(direction);
  }
  function offsetAt(n, offsets) {
    if (!offsets.length) return n * step;
    if (!n) return 0;
    return Math.floor((n - 1) / offsets.length) * WEEK + offsets[(n - 1) % offsets.length];
  }
  function outsideIndex(time, direction) {
    if (us) {
      const edgeIndex = direction > 0 ? last : 0;
      let high = 1;
      while (direction * (sessionTime(edgeIndex + direction * high) - time) < 0 && high < 1e8) high *= 2;
      const n = lowerBound(high + 1, i => direction * sessionTime(edgeIndex + direction * i), direction * time);
      const a = edgeIndex + direction * Math.max(0, n - 1), b = edgeIndex + direction * n;
      const ta = integerTime(a), tb = integerTime(b), span = tb - ta;
      if (Number.isFinite(span) && span !== 0) return a + (time - ta) / span * direction;
      if (a === b && time !== ta) {
        const nextIdx = a + direction, nextSpan = integerTime(nextIdx) - ta;
        if (Number.isFinite(nextSpan) && nextSpan * direction > 0) {
          return a + (time - ta) / nextSpan * direction;
        }
      }
      return a;
    }
    const edge = direction > 0 ? lastTime : firstTime, distance = (time - edge) * direction;
    const offsets = grid(direction);
    if (!step) return direction > 0 ? last : 0;
    let bars = distance / step;
    if (offsets.length) {
      const slot = lowerBound(offsets.length, i => offsets[i], distance % WEEK);
      const left = Math.floor(distance / WEEK) * offsets.length + slot;
      const leftTime = offsetAt(left, offsets), rightTime = offsetAt(left + 1, offsets);
      const span = rightTime - leftTime;
      bars = Number.isFinite(span) && span > 0 ? left + (distance - leftTime) / span : left;
    }
    return (direction > 0 ? last : 0) + direction * bars;
  }
  function integerTime(index) {
    if(us&&(index<0||index>last))return sessionTime(index);
    if (index < 0) return firstTime - offsetAt(-index, grid(-1));
    if (index > last) return lastTime + offsetAt(index - last, grid(1));
    return candles[index].timestamp;
  }
  return {
    indexAt(time) {
      if (time < firstTime) return outsideIndex(time, -1);
      if (time > lastTime) return outsideIndex(time, 1);
      const right = lowerBound(candles.length, i => candles[i].timestamp, time);
      if (candles[right].timestamp === time) return right;
      if (right === 0) return 0;
      const left = right - 1, span = candles[right].timestamp - candles[left].timestamp;
      return span > 0 ? left + (time - candles[left].timestamp) / span : left;
    },
    timeAt(index, nominal = false) {
      if (nominal && index < 0) return firstTime + index * step;
      if (nominal && index > last) return lastTime + (index - last) * step;
      const left = Math.floor(index), stamp = integerTime(left);
      return left === index ? stamp : Math.round(stamp + (index - left) * (integerTime(left + 1) - stamp));
    }
  };
}

export function drawingTimeAxis(candles, interval, feed) {
  if (!candles?.length) return null;
  const first = candles[0].timestamp, last = candles.at(-1).timestamp, cached = axes.get(candles);
  const us=isUsEquityFeed(feed);
  if (cached?.interval === interval && cached.us === us && cached.length === candles.length && cached.first === first && cached.last === last) return cached.axis;
  if (!intervalMilliseconds(interval)) return null;
  const axis = makeDrawingAxis(candles, interval, feed);
  axes.set(candles, {interval, us, length:candles.length, first, last, axis});
  return axis;
}

export function drawingTimestamp(index, candles, interval) {
  return Number.isFinite(index) ? drawingTimeAxis(candles, interval)?.timeAt(index) ?? null : null;
}

export function timestampDrawing(drawing, candles, interval) {
  const legacy = isTrendLine(drawing.name) && drawing.extendData !== TREND_SESSION_GRID;
  return {...drawing, points: (drawing.points || []).map(point => {
    const timestamp = Number.isFinite(point.timestamp) ? point.timestamp :
      Number.isFinite(point.dataIndex) ? drawingTimeAxis(candles, interval)?.timeAt(point.dataIndex, legacy) : null;
    if (!Number.isFinite(timestamp)) return {...point};
    const {dataIndex, ...rest} = point;
    return {...rest, timestamp};
  })};
}

export function sharedDrawingEntries(drawings, symbol, interval) {
  const current = `${symbol}|${interval}`, entries = [], seen = new Set();
  for (const [key, values] of Object.entries(symbolDrawings(drawings, symbol))) {
    for (const drawing of values) {
      if (seen.has(drawing.id)) continue;
      if (key !== current && !drawing.points?.every(point => Number.isFinite(point.timestamp))) continue;
      seen.add(drawing.id);entries.push({key, drawing});
    }
  }
  return entries;
}

export function saveDrawingEntries(drawings, currentKey, entries, homeKeys) {
  for (const drawing of entries) {
    const home = homeKeys.get(drawing.id) || Object.keys(drawings).find(key => drawings[key]?.some(item => item.id === drawing.id)) || currentKey;
    const values = drawings[home] ||= [], index = values.findIndex(item => item.id === drawing.id);
    if (index < 0) values.push(drawing);else values[index] = {...values[index], ...drawing};
    homeKeys.set(drawing.id, home);
  }
}

// KLineCharts 9 normally clamps every future timestamp to the last candle and
// returns null for future indices. Wrap both directions together, per chart.
export function installDrawingTimeScale(chart, interval, feed) {
  const scale = chart.getChartStore().getTimeScaleStore();
  if (scale.drawingTimeScale) {Object.assign(scale.drawingTimeScale,{interval,feed});return;}
  const state = scale.drawingTimeScale = {interval,feed};
  const toIndex = scale.timestampToDataIndex.bind(scale);
  scale.dataIndexToTimestamp = index => drawingTimeAxis(chart.getDataList(),state.interval,state.feed)?.timeAt(index) ?? null;
  scale.timestampToDataIndex = timestamp => Number.isFinite(timestamp)
    ? drawingTimeAxis(chart.getDataList(), state.interval,state.feed)?.indexAt(timestamp) ?? toIndex(timestamp)
    : toIndex(timestamp);
}

// Resolve a point's live bar index from its timestamp first so prepending history
// (`applyMoreData`) never leaves overlays using stale `point.dataIndex`.
export function resolvePointBarIndex(point, { candles, chartStore, timeScale, axis, xAxis } = {}) {
  if (!point) return null;
  if (Number.isFinite(point.timestamp)) {
    if (axis && typeof axis.indexAt === 'function') {
      const idx = axis.indexAt(point.timestamp);
      if (Number.isFinite(idx)) return idx;
    }
    const store = chartStore || xAxis?.getParent?.()?.getChart?.()?.getChartStore?.();
    const ts = timeScale || store?.getTimeScaleStore?.();
    if (ts && typeof ts.timestampToDataIndex === 'function') {
      const idx = ts.timestampToDataIndex(point.timestamp);
      if (Number.isFinite(idx)) return idx;
    }
    const list = Array.isArray(candles) && candles.length ? candles : store?.getDataList?.();
    if (Array.isArray(list) && list.length) {
      const t = point.timestamp;
      if (t <= list[0].timestamp) {
        if (list.length >= 2) {
          const step = list[1].timestamp - list[0].timestamp;
          if (step > 0) return (t - list[0].timestamp) / step;
        }
        return 0;
      }
      const last = list.length - 1;
      if (t >= list[last].timestamp) {
        if (list.length >= 2) {
          const step = list[last].timestamp - list[last - 1].timestamp;
          if (step > 0) return last + (t - list[last].timestamp) / step;
        }
        return last;
      }
      const right = lowerBound(list.length, i => list[i].timestamp, t);
      if (list[right].timestamp === t) return right;
      const left = right - 1, span = list[right].timestamp - list[left].timestamp;
      return span > 0 ? left + (t - list[left].timestamp) / span : left;
    }
  }
  return Number.isFinite(point.dataIndex) ? point.dataIndex : null;
}

// Resolve drag-start anchors directly from timestamp -> bar index without pixel round-trip drift.
// Safely falls back to candles/timeScale/fallbackIndex or existing dataIndex when axis is null.
export function resolveDrawingPoints(points, axis, { orderSpan = false, candles, timeScale, xAxis, fallbackIndex } = {}) {
  if (!Array.isArray(points)) return [];
  const resolved = points.map(point => {
    if (!point) return point;
    let idx = resolvePointBarIndex(point, { axis, candles, timeScale, xAxis });
    if (!Number.isFinite(idx) && typeof fallbackIndex === 'function') {
      const fb = fallbackIndex(point);
      if (Number.isFinite(fb)) idx = fb;
    }
    if (!Number.isFinite(idx)) {
      return Number.isFinite(point.dataIndex) ? { ...point, dataIndex: Math.round(point.dataIndex) } : { ...point };
    }
    return { ...point, dataIndex: Math.round(idx) };
  });
  if (orderSpan && resolved.length >= 3) {
    const hasIdx = Number.isFinite(resolved[0]?.dataIndex) && Number.isFinite(resolved[2]?.dataIndex);
    const hasTs = Number.isFinite(resolved[0]?.timestamp) && Number.isFinite(resolved[2]?.timestamp);
    const reversed = hasIdx ? resolved[0].dataIndex > resolved[2].dataIndex : (hasTs ? resolved[0].timestamp > resolved[2].timestamp : false);
    if (reversed) {
      const { timestamp, dataIndex } = resolved[0];
      Object.assign(resolved[0], { ...(Number.isFinite(resolved[2].timestamp) ? { timestamp: resolved[2].timestamp } : {}), ...(Number.isFinite(resolved[2].dataIndex) ? { dataIndex: resolved[2].dataIndex } : {}) });
      Object.assign(resolved[2], { ...(Number.isFinite(timestamp) ? { timestamp } : {}), ...(Number.isFinite(dataIndex) ? { dataIndex } : {}) });
    }
  }
  return resolved;
}

// Populate missing timestamps (including right blank margin & before-history indices) after a drag.
export function hydrateDrawingPoints(points, axis, candles = []) {
  return (Array.isArray(points) ? points : []).map(point => {
    if (!point) return point;
    const next = { ...point };
    if (!Number.isFinite(next.timestamp) && Number.isFinite(next.dataIndex)) {
      const idx = next.dataIndex;
      const bar = Number.isInteger(idx) && idx >= 0 && idx < candles.length ? candles[idx] : null;
      const ts = bar ? bar.timestamp : axis?.timeAt?.(idx);
      if (Number.isFinite(ts)) next.timestamp = ts;
    }
    return next;
  });
}

const NON_PROJECTABLE_DRAWINGS = new Set(['localBrush', 'localHighlighter']);
export function isProjectableDrawing(name) {
  return typeof name === 'string' && name.length > 0 && !NON_PROJECTABLE_DRAWINGS.has(name);
}

function snapBarIndex(timestamp, axis) {
  const idx = axis.indexAt(timestamp);
  return Number.isFinite(idx) ? Math.floor(idx + 1e-8) : null;
}

function snapTimestamp(timestamp, axis) {
  const bar = snapBarIndex(timestamp, axis);
  if (!Number.isFinite(bar)) return timestamp;
  const snapped = axis.timeAt(bar);
  return Number.isFinite(snapped) ? snapped : timestamp;
}

// Each view snaps anchors to its actual bars. The saved anchors retain the
// original selection, so merely changing intervals or colors is reversible.
export class DrawingProjection {
  records = new Map();
  clear() { this.records.clear(); }
  project(drawing, axis) {
    if (!drawing || !isProjectableDrawing(drawing.name) || !axis || !Array.isArray(drawing.points)) return drawing;
    const canonical = structuredClone(drawing.points);
    let points;
    if (drawing.name === 'horizontalRayLine' && canonical.length >= 2 && Number.isFinite(canonical[0]?.timestamp) && Number.isFinite(canonical[1]?.timestamp)) {
      const bar0 = snapBarIndex(canonical[0].timestamp, axis);
      let bar1 = snapBarIndex(canonical[1].timestamp, axis);
      if (Number.isFinite(bar0) && Number.isFinite(bar1)) {
        if (bar0 === bar1 && canonical[0].timestamp !== canonical[1].timestamp) {
          bar1 = bar0 + Math.sign(canonical[1].timestamp - canonical[0].timestamp);
        }
        points = canonical.map((point, idx) => {
          if (idx === 0) return { ...point, timestamp: axis.timeAt(bar0) };
          if (idx === 1) return { ...point, timestamp: axis.timeAt(bar1) };
          return Number.isFinite(point.timestamp) ? { ...point, timestamp: snapTimestamp(point.timestamp, axis) } : { ...point };
        });
      }
    } else if ((drawing.name === 'rayLine' || drawing.name === 'straightLine') && canonical.length >= 2 && Number.isFinite(canonical[0]?.timestamp) && Number.isFinite(canonical[1]?.timestamp)) {
      const bar0 = snapBarIndex(canonical[0].timestamp, axis);
      const bar1 = snapBarIndex(canonical[1].timestamp, axis);
      if (Number.isFinite(bar0) && Number.isFinite(bar1) && bar0 === bar1 && canonical[0].timestamp !== canonical[1].timestamp) {
        // Both anchors fall inside the same higher-TF bar; keep exact fractional timestamps
        // so the ray/extended line preserves its true slope instead of collapsing vertically.
        points = structuredClone(canonical);
      }
    } else if ((drawing.name === 'parallelStraightLine' || drawing.name === 'priceChannelLine') && canonical.length === 6 && Number.isFinite(canonical[0]?.timestamp) && Number.isFinite(canonical[1]?.timestamp)) {
      const bar0 = snapBarIndex(canonical[0].timestamp, axis);
      const bar1 = snapBarIndex(canonical[1].timestamp, axis);
      if (Number.isFinite(bar0) && Number.isFinite(bar1)) {
        const t0 = axis.timeAt(bar0), t1 = axis.timeAt(bar1), tMid = axis.timeAt((bar0 + bar1) / 2);
        points = [
          { ...canonical[0], timestamp: t0 },
          { ...canonical[1], timestamp: t1 },
          { ...canonical[2], timestamp: t0 },
          { ...canonical[3], timestamp: t1 },
          { ...canonical[4], timestamp: tMid },
          { ...canonical[5], timestamp: tMid },
        ];
      }
    }
    if (!points) {
      points = canonical.map(point => Number.isFinite(point?.timestamp) ? { ...point, timestamp: snapTimestamp(point.timestamp, axis) } : { ...point });
    }
    this.records.set(drawing.id, { canonical, display: structuredClone(points) });
    return { ...drawing, points };
  }
  capture(drawing, axis) {
    if (!drawing || !isProjectableDrawing(drawing.name) || !axis || !Array.isArray(drawing.points)) return drawing;
    const previous = this.records.get(drawing.id);
    const points = drawing.points.map((point, i) => {
      if (!point || !Number.isFinite(point.timestamp)) return { ...point };
      const displayed = previous?.display?.[i], canonical = previous?.canonical?.[i];
      if (displayed && canonical && Number.isFinite(canonical.timestamp) && point.timestamp === displayed.timestamp) {
        return { ...point, timestamp: canonical.timestamp };
      }
      return { ...point, timestamp: snapTimestamp(point.timestamp, axis) };
    });
    return { ...drawing, points };
  }
}
