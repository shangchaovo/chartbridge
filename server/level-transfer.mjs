import { createHash } from 'node:crypto';
import { historicalLevels, median } from './technical-structures.mjs';
import { studyBarClosed } from '../src/agent-study-range.js';
import { INTERVAL_MS } from '../src/bar-countdown.js';
import { chartIdentity, comparableQuotes, resolveChart } from '../src/related-charts.js';
import { isFreehand, MAX_FREEHAND_POINTS } from '../src/freehand.js';
import { isPath, MAX_PATH_POINTS } from '../src/path-drawing.js';
import { isPosition } from '../src/position-risk.js';
import { agentCompletion } from './agent-mark.mjs';

const fail = message => { throw Object.assign(new Error(message), {status:422}); };
const day = 86400000;
const MAX_TIMESTAMP = 8.64e15;

export const TRANSFERABLE_DRAWING_TYPES = new Set([
  'horizontalStraightLine', 'horizontalRayLine', 'horizontalSegment', 'priceLine', 'simpleTag',
  'verticalStraightLine', 'verticalRayLine', 'verticalSegment', 'crossLine',
  'segment', 'rayLine', 'straightLine', 'arrowLine', 'infoLine',
  'parallelStraightLine', 'priceChannelLine',
  'rect', 'priceRange', 'dateRange', 'datePriceRange',
  'fibonacciLine', 'fibExtension', 'fibTimeZones',
  'longPosition', 'shortPosition',
  'localCircle', 'localEllipse', 'localTriangle',
  'localArc', 'localCurve', 'localDoubleCurve',
  'localPath', 'localPolyline',
  'localBrush', 'localHighlighter',
  'localNote', 'simpleAnnotation', 'note',
  'anchoredVWAP', 'fixedVolumeProfile', 'regressionChannel',
]);

function pointLimits(name) {
  if (isFreehand(name)) return [1, MAX_FREEHAND_POINTS];
  if (isPath(name)) return [2, MAX_PATH_POINTS];
  if (name === 'localDoubleCurve') return [4, 4];
  if (name === 'parallelStraightLine' || name === 'priceChannelLine') return [3, 6];
  if (name === 'longPosition' || name === 'shortPosition' || name === 'fibExtension' ||
      name === 'localTriangle' || name === 'localArc' || name === 'localCurve') return [3, 3];
  if (name === 'rect' || name === 'segment' || name === 'rayLine' || name === 'straightLine' ||
      name === 'arrowLine' || name === 'infoLine' || name === 'horizontalSegment' ||
      name === 'verticalRayLine' || name === 'verticalSegment' || name === 'priceRange' ||
      name === 'dateRange' || name === 'datePriceRange' || name === 'fibonacciLine' ||
      name === 'fibTimeZones' || name === 'localCircle' || name === 'localEllipse' ||
      name === 'fixedVolumeProfile' || name === 'regressionChannel') return [2, 2];
  if (name === 'horizontalRayLine') return [1, 2];
  return [1, 12];
}

function closed(rows, now, period) {
  if (!Array.isArray(rows)) return [];
  return rows.filter((bar, i) => bar && studyBarClosed(bar, i < rows.length - 1 || bar.timestamp + period <= now, now) && Number.isFinite(bar.close) && bar.close > 0);
}

function validPriceBars(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.filter(bar => bar && Number.isFinite(bar.timestamp) && Number.isFinite(bar.close) && bar.close > 0);
}

function medianBarStep(bars, fallbackStep) {
  if (!Array.isArray(bars) || bars.length < 2) return fallbackStep || 60000;
  const diffs = [];
  const start = Math.max(1, bars.length - 64);
  for (let i = start; i < bars.length; i++) {
    const d = bars[i].timestamp - bars[i - 1].timestamp;
    if (d > 0) diffs.push(d);
  }
  if (!diffs.length) return fallbackStep || 60000;
  diffs.sort((a, b) => a - b);
  const obs = median(diffs);
  if (fallbackStep && obs > 0 && obs < fallbackStep * 0.5) return obs;
  return fallbackStep || obs || 60000;
}

function barIndexAt(bars, timestamp, step) {
  const last = bars.length - 1;
  if (last <= 0) return (timestamp - bars[0].timestamp) / step;
  if (timestamp <= bars[0].timestamp) return (timestamp - bars[0].timestamp) / step;
  if (timestamp >= bars[last].timestamp) return last + (timestamp - bars[last].timestamp) / step;
  let lo = 0, hi = last;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (bars[mid].timestamp < timestamp) lo = mid + 1;
    else hi = mid;
  }
  if (bars[lo].timestamp === timestamp) return lo;
  const left = lo - 1;
  const span = bars[lo].timestamp - bars[left].timestamp;
  return span > 0 ? left + (timestamp - bars[left].timestamp) / span : left;
}

function barTimeAt(bars, index, step) {
  const last = bars.length - 1;
  if (last <= 0 || index <= 0) return Math.round(bars[0].timestamp + index * step);
  if (index >= last) return Math.round(bars[last].timestamp + (index - last) * step);
  const left = Math.floor(index);
  const frac = index - left;
  return Math.round(bars[left].timestamp + frac * (bars[left + 1].timestamp - bars[left].timestamp));
}

export function computeRecentPoints(points, sourceBars, targetBars, interval) {
  if (!Array.isArray(points) || !points.length || !Array.isArray(targetBars) || !targetBars.length) return null;
  const nominal = INTERVAL_MS[interval] || 60000;
  const targetStep = medianBarStep(targetBars, nominal);
  const srcStep = sourceBars?.length >= 2 ? medianBarStep(sourceBars, nominal) : targetStep;
  const sourceIndices = sourceBars?.length >= 2
    ? points.map(p => barIndexAt(sourceBars, p.timestamp, srcStep))
    : (() => {
        const end = Math.max(...points.map(p => p.timestamp));
        return points.map(p => (p.timestamp - end) / targetStep);
      })();
  const maxIdx = Math.max(...sourceIndices);
  const targetEndIdx = targetBars.length - 1;
  return points.map((p, i) => ({
    ...p,
    timestamp: barTimeAt(targetBars, targetEndIdx + (sourceIndices[i] - maxIdx), targetStep),
  }));
}

function alignPairs(leftBars, rightBars, { byUtcDay = false } = {}) {
  if (byUtcDay) {
    const leftByDay = new Map();
    for (const b of leftBars) leftByDay.set(Math.floor(b.timestamp / day), b);
    const rightByDay = new Map();
    for (const b of rightBars) rightByDay.set(Math.floor(b.timestamp / day), b);
    const pairs = [];
    for (const [dayKey, r] of rightByDay) {
      const l = leftByDay.get(dayKey);
      if (l) pairs.push({ timestamp: r.timestamp, ratio: r.close / l.close, sourceClose: l.close });
    }
    pairs.sort((a, b) => a.timestamp - b.timestamp);
    return pairs.slice(-156);
  }
  const leftByTime = new Map(leftBars.map(b => [b.timestamp, b.close]));
  return rightBars
    .filter(b => leftByTime.has(b.timestamp))
    .slice(-156)
    .map(b => ({ timestamp: b.timestamp, ratio: b.close / leftByTime.get(b.timestamp), sourceClose: leftByTime.get(b.timestamp) }));
}

// 两图优先按同一根 K 线开盘时间对齐；自动兼容零成交量行情并在价差较大时给出预警而非硬拦截。
export function transferBasis(source, target, now = Date.now(), options = {}) {
  const {
    period = 300000,
    method = period === 300000 ? '5m' : period === 900000 ? '15m' : period === 3600000 ? '1h' : period === day ? '1d' : 'custom',
    windowMs = period <= 300000 ? 7 * day : period <= 900000 ? 14 * day : period <= 3600000 ? 30 * day : 180 * day,
    minPairs = 12,
    allowZeroVolume = true,
    alignByUtcDay = period >= day,
    strict = false,
  } = options;

  const allClosed = rows => closed(rows, now, period).filter(b => b.timestamp + period <= now);
  const srcAll = allClosed(source), tgtAll = allClosed(target);
  const inWindow = rows => rows.filter(b => b.timestamp >= now - windowMs);
  const traded = rows => rows.filter(b => b.volume !== 0 && b.volume != null);

  let pairs = [];
  let zeroVolumeUsed = false;
  let widenedWindow = false;
  let alignByDayUsed = false;

  const attempts = [
    { src: traded(inWindow(srcAll)), tgt: traded(inWindow(tgtAll)), zero: false, wide: false, byDay: false },
    ...(allowZeroVolume ? [{ src: inWindow(srcAll), tgt: inWindow(tgtAll), zero: true, wide: false, byDay: false }] : []),
    { src: traded(srcAll), tgt: traded(tgtAll), zero: false, wide: true, byDay: false },
    ...(allowZeroVolume ? [{ src: srcAll, tgt: tgtAll, zero: true, wide: true, byDay: false }] : []),
    ...(alignByUtcDay ? [
      { src: inWindow(srcAll), tgt: inWindow(tgtAll), zero: true, wide: false, byDay: true },
      { src: srcAll, tgt: tgtAll, zero: true, wide: true, byDay: true },
    ] : []),
  ];

  let bestPartial = null;
  for (const attempt of attempts) {
    const matched = alignPairs(attempt.src, attempt.tgt, { byUtcDay: attempt.byDay });
    if (!bestPartial || matched.length > bestPartial.pairs.length) {
      bestPartial = { pairs: matched, zero: attempt.zero, wide: attempt.wide, byDay: attempt.byDay };
    }
    if (matched.length >= minPairs) {
      pairs = matched;
      zeroVolumeUsed = attempt.zero && matched.some((p, idx) => {
        const s = attempt.src.find(b => b.timestamp === p.timestamp);
        const t = attempt.tgt.find(b => b.timestamp === p.timestamp);
        return s?.volume === 0 || s?.volume == null || t?.volume === 0 || t?.volume == null;
      });
      widenedWindow = attempt.wide;
      alignByDayUsed = attempt.byDay;
      break;
    }
  }

  if (pairs.length < minPairs) {
    fail(`最近窗口不足 ${minPairs} 根同一时刻的 ${method} 收盘价，暂时无法换算。`);
  }

  const ratios = pairs.map(p => p.ratio).sort((a, b) => a - b);
  const ratio = median(ratios);
  if (!(Number.isFinite(ratio) && ratio > 0)) fail('无法计算有效的两图价格比率。');
  const spread = ratios.length >= 2
    ? ratios[Math.floor((ratios.length - 1) * 0.9)] / ratios[Math.floor((ratios.length - 1) * 0.1)] - 1
    : 0;
  const drift = Math.abs(pairs.at(-1).ratio / ratio - 1);

  const warnings = [];
  const ratioFar = Math.abs(Math.log(ratio)) > Math.log(1.15);
  const ratioExtreme = Math.abs(Math.log(ratio)) > Math.log(2);
  const spreadHigh = spread > 0.05;
  const spreadExtreme = spread > 0.15;
  const driftHigh = drift > 0.05;

  if (strict && (ratioFar || spreadHigh || driftHigh)) {
    fail('两图价差过大或不稳定，需要核对合约单位、复权和计价币。');
  }
  if (ratioFar) warnings.push(`两图价格比率偏离较大（× ${Number(ratio.toPrecision(6))}），请核对合约单位、复权或计价币，必要时可手动指定换算比率。`);
  if (spreadHigh) warnings.push(`对齐样本比率波动较大（中央 80% 跨度 ${(spread * 100).toFixed(2)}%），建议核对换算结果。`);
  if (driftHigh) warnings.push(`最新对齐价差偏离中位数 ${(drift * 100).toFixed(2)}%，请留意近期基差变化。`);
  if (zeroVolumeUsed) warnings.push('部分行情缺少成交量数据，已包含零成交量收盘价参与对齐。');
  if (widenedWindow) warnings.push(`已扩大 ${method} 对齐窗口以获取足够样本。`);
  if (alignByDayUsed) warnings.push('已按同一 UTC 交易日收盘价对齐两图行情。');

  let confidence = (method === '5m' || method === '15m') && pairs.length >= 12 && !widenedWindow && !alignByDayUsed ? 'high' : 'medium';
  if (zeroVolumeUsed || pairs.length < 12 || ratioFar || spreadHigh) {
    if (confidence === 'high') confidence = 'medium';
  }
  if (pairs.length < 3 || spreadExtreme || ratioExtreme || driftHigh) {
    confidence = 'low';
  }

  return {
    ratio,
    spread,
    drift,
    count: pairs.length,
    from: pairs[0].timestamp,
    to: pairs.at(-1).timestamp,
    sourceClose: pairs.at(-1).sourceClose,
    method,
    confidence,
    zeroVolumeUsed,
    warnings,
  };
}

async function resolveBasis({ source, target, interval, read, now, manualRatio, history, destination, initialLeft, initialRight }) {
  const fetchedPages = [initialLeft, initialRight].filter(Boolean);
  if (manualRatio !== undefined && manualRatio !== null) {
    if (typeof manualRatio !== 'number' || !Number.isFinite(manualRatio) || manualRatio <= 0 || manualRatio > 1e9) {
      fail('手动换算比率必须是有效正数。');
    }
    const srcValid = validPriceBars(history?.candles).length ? validPriceBars(history.candles) : validPriceBars(initialLeft?.candles);
    const lastSrc = srcValid.at(-1);
    const sourceClose = lastSrc?.close ?? 1;
    const stamp = lastSrc?.timestamp ?? now;
    return {
      basis: {
        ratio: manualRatio,
        spread: 0,
        drift: 0,
        count: 0,
        from: stamp,
        to: stamp,
        sourceClose,
        method: 'manual',
        confidence: 'manual',
        zeroVolumeUsed: false,
        warnings: [`已使用手动指定的换算比率（× ${Number(manualRatio.toPrecision(8))}）。`],
      },
      fetchedPages,
    };
  }

  const tiers = [
    { frame: '5m', limit: 2000, period: INTERVAL_MS['5m'], windowMs: 7 * day, minPairs: 12, alignByUtcDay: false },
    { frame: '15m', limit: 1000, period: INTERVAL_MS['15m'], windowMs: 14 * day, minPairs: 6, alignByUtcDay: false },
    { frame: '1h', limit: 1000, period: INTERVAL_MS['1h'], windowMs: 30 * day, minPairs: 4, alignByUtcDay: false },
    { frame: '1d', limit: 365, period: INTERVAL_MS['1d'], windowMs: 180 * day, minPairs: 2, alignByUtcDay: true },
  ];

  const seriesByFrame = new Map();
  if (initialLeft && initialRight) seriesByFrame.set('5m', [initialLeft, initialRight]);
  if (history && destination && !seriesByFrame.has(interval)) seriesByFrame.set(interval, [history, destination]);

  let bestPartial = null;

  for (const tier of tiers) {
    let pair = seriesByFrame.get(tier.frame);
    if (!pair) {
      try {
        pair = await Promise.all([read(source, tier.frame, tier.limit), read(target, tier.frame, tier.limit)]);
        seriesByFrame.set(tier.frame, pair);
        fetchedPages.push(pair[0], pair[1]);
      } catch {
        continue;
      }
    }
    const [leftPage, rightPage] = pair;
    try {
      const basis = transferBasis(leftPage?.candles || [], rightPage?.candles || [], now, {
        period: tier.period,
        method: tier.frame,
        windowMs: tier.windowMs,
        minPairs: tier.minPairs,
        alignByUtcDay: tier.alignByUtcDay,
      });
      if (tier.frame !== '5m') {
        basis.warnings = [`5m 重叠样本不足，已自动回退至 ${tier.frame} 收盘价对齐。`, ...basis.warnings];
      }
      return { basis, fetchedPages };
    } catch {
      // Try collecting any partial match (>= 1 pair) as backup before falling back to latest close.
      try {
        const partial = transferBasis(leftPage?.candles || [], rightPage?.candles || [], now, {
          period: tier.period,
          method: tier.frame,
          windowMs: tier.windowMs,
          minPairs: 1,
          alignByUtcDay: tier.alignByUtcDay,
        });
        if (!bestPartial || partial.count > bestPartial.count) bestPartial = partial;
      } catch {}
    }
  }

  if (bestPartial) {
    bestPartial.confidence = 'low';
    bestPartial.warnings = [
      `仅找到 ${bestPartial.count} 根重叠 ${bestPartial.method} K 线，建议核对换算比率或手动调整。`,
      ...bestPartial.warnings,
    ];
    return { basis: bestPartial, fetchedPages };
  }

  // Final fallback: latest available close ratio across any fetched timeframe.
  const latestOf = pages => {
    for (const page of pages) {
      const closedBars = validPriceBars(page?.candles).filter(b => b.closed !== false);
      if (closedBars.length) return closedBars.at(-1);
    }
    for (const page of pages) {
      const anyBars = validPriceBars(page?.candles);
      if (anyBars.length) return anyBars.at(-1);
    }
    return null;
  };
  const leftPages = [history, initialLeft, ...[...seriesByFrame.values()].map(p => p[0])].filter(Boolean);
  const rightPages = [destination, initialRight, ...[...seriesByFrame.values()].map(p => p[1])].filter(Boolean);
  const lastLeft = latestOf(leftPages);
  const lastRight = latestOf(rightPages);
  if (!lastLeft || !lastRight) {
    fail('两图缺少有效收盘价，暂时无法换算；可稍后重试或手动输入换算比率。');
  }
  const ratio = lastRight.close / lastLeft.close;
  if (!(Number.isFinite(ratio) && ratio > 0)) {
    fail('两图最新收盘价无效，无法计算换算比率。');
  }
  const warnings = ['两图缺少重叠 K 线，已回退至最新收盘价比率估算，建议核对或手动指定换算比率。'];
  if (Math.abs(Math.log(ratio)) > Math.log(1.15)) {
    warnings.push(`两图价格比率偏离较大（× ${Number(ratio.toPrecision(6))}），请确认合约单位、复权与计价币。`);
  }
  return {
    basis: {
      ratio,
      spread: 0,
      drift: 0,
      count: 1,
      from: Math.min(lastLeft.timestamp, lastRight.timestamp),
      to: Math.max(lastLeft.timestamp, lastRight.timestamp),
      sourceClose: lastLeft.close,
      method: 'latest-close',
      confidence: 'low',
      zeroVolumeUsed: true,
      warnings,
    },
    fetchedPages,
  };
}

function transferId(key) {
  return 'transfer-' + createHash('sha256').update(key).digest('hex').slice(0, 24);
}

const lineId = (from, to, id, stamp, price) => transferId([from, to, id, stamp, price].join('|'));
const zoneId = (from, to, id, points) => transferId(JSON.stringify(['rect', from, to, id, points.map(({ timestamp, value }) => ({ timestamp, value }))]));
const drawingTransferId = (from, to, name, id, points) => {
  if (name === 'rect' && points.length === 2) return zoneId(from, to, id, points);
  if (name === 'horizontalStraightLine' && points.length === 1) return lineId(from, to, id, points[0].timestamp, points[0].value);
  return transferId(JSON.stringify([name, from, to, id, points.map(({ timestamp, value }) => ({ timestamp, value }))]));
};

function sanitizePoint(p, allowFreehandOffset = false) {
  if (!p || typeof p !== 'object') return null;
  const timestamp = Number.isFinite(p.timestamp) ? Math.round(p.timestamp) : NaN;
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp > MAX_TIMESTAMP) return null;
  if (!Number.isFinite(p.value) || p.value <= 0) return null;
  const point = { timestamp, value: p.value };
  if (allowFreehandOffset && Number.isFinite(p.xOffset) && Math.abs(p.xOffset) <= 1) {
    point.xOffset = p.xOffset;
  }
  return point;
}

function validateDrawingInput(d) {
  if (!d || typeof d !== 'object' || typeof d.id !== 'string' || !d.id.length || d.id.length > 160) {
    fail('来源图形缺少有效 ID。');
  }
  const name = d.name === 'note' ? 'localNote' : d.name;
  if (typeof name !== 'string' || !TRANSFERABLE_DRAWING_TYPES.has(name)) {
    fail(`暂不支持迁移该图形类型：${String(d.name || '')}。`);
  }
  const [minPts, maxPts] = pointLimits(name);
  if (!Array.isArray(d.points) || d.points.length < minPts || d.points.length > maxPts) {
    fail(`图形 ${name} 需要 ${minPts} 到 ${maxPts} 个有效锚点。`);
  }
  const freehand = isFreehand(name);
  const points = d.points.map(p => sanitizePoint(p, freehand));
  if (points.some(p => !p)) {
    fail(`图形 ${name} 存在无效的价格或时间锚点。`);
  }
  if (name === 'rect' && (points[0].timestamp === points[1].timestamp || points[0].value === points[1].value)) {
    fail('矩形需要两个不同时间、不同价格的有效角点。');
  }
  if (isPosition(name)) {
    const [entry, stop, target] = points;
    const sign = name === 'longPosition' ? 1 : -1;
    if (sign * (entry.value - stop.value) <= 0 || sign * (target.value - entry.value) <= 0) {
      fail('仓位图形的入场、止损和止盈价位顺序无效。');
    }
  }
  return { id: d.id, name, points };
}

export async function previewTransfer(
  { source, target, interval, manual = [], rectangles = [], drawings = [], ai = false, selectedOnly = false, drawingsOnly = false, destinationMarks = [], manualRatio = null },
  { catalog, candles, config, complete = agentCompletion, now = Date.now() },
) {
  const a = resolveChart(source, catalog), b = resolveChart(target, catalog);
  if (!a || !b || source === target || !chartIdentity(a) || chartIdentity(a) !== chartIdentity(b)) fail('请选择同一标的的两张图表。');
  if (!comparableQuotes(a, b)) fail('这两张图的计价币需要独立汇率换算，目前仅支持快捷跳转。');
  if (!Object.hasOwn(INTERVAL_MS, interval) || !Array.isArray(manual) || manual.length > 3300) fail('迁移周期或水平位数量无效。');
  for (const p of manual) {
    if (!p || typeof p.id !== 'string' || p.id.length > 160 || !(Number.isFinite(p.price) && p.price > 0) ||
        !(Number.isSafeInteger(p.timestamp) && p.timestamp > 0 && p.timestamp <= MAX_TIMESTAMP)) {
      fail('来源标注缺少有效的历史价格或时间。');
    }
  }
  if (!Array.isArray(rectangles) || rectangles.length > 1600) fail('来源矩形数量无效。');
  if (!Array.isArray(drawings) || drawings.length > 2000) fail('来源图形数量无效。');
  if (typeof selectedOnly !== 'boolean' || (selectedOnly && manual.length + rectangles.length + drawings.length !== 1)) {
    fail('请选择一个图形或水平标注。');
  }
  if (typeof drawingsOnly !== 'boolean' || !Array.isArray(destinationMarks) || destinationMarks.length > 2000) {
    fail('图形导出请求无效。');
  }

  const originals = new Map();
  for (const mark of destinationMarks) {
    if (typeof mark?.id !== 'string' || mark.id.length > 160 || !Array.isArray(mark.points) ||
        mark.points.length < 1 || mark.points.length > MAX_FREEHAND_POINTS ||
        !mark.points.every(p => p && Number.isSafeInteger(p.timestamp) && Number.isFinite(p.value))) {
      fail('目标图形缺少有效锚点。');
    }
    const markName = mark.name === 'note' ? 'localNote' : mark.name;
    if (markName && TRANSFERABLE_DRAWING_TYPES.has(markName)) {
      const reverse = drawingTransferId(target, source, markName, mark.id, mark.points);
      originals.set(reverse, mark.id);
      if (mark.points.length >= 2 || markName !== 'horizontalStraightLine') {
        originals.set(reverse + '-recent', mark.id);
      }
    } else {
      // Legacy fallback when caller omitted mark.name (1 pt = line, 2 pts = rect).
      const [p] = mark.points;
      const reverse = mark.points.length === 2 ? zoneId(target, source, mark.id, mark.points) : lineId(target, source, mark.id, p.timestamp, p.value);
      originals.set(reverse, mark.id);
      if (mark.points.length === 2) originals.set(reverse + '-recent', mark.id);
    }
  }

  for (const rect of rectangles) {
    if (!rect || typeof rect.id !== 'string' || !rect.id.length || rect.id.length > 160 || !Array.isArray(rect.points) || rect.points.length !== 2 ||
        !rect.points.every(p => p && Number.isSafeInteger(p.timestamp) && p.timestamp > 0 && p.timestamp <= MAX_TIMESTAMP && Number.isFinite(p.value) && p.value > 0) ||
        rect.points[0].timestamp === rect.points[1].timestamp || rect.points[0].value === rect.points[1].value) {
      fail('矩形需要两个不同时间、不同价格的有效角点。');
    }
  }

  const validatedDrawings = drawings.map(validateDrawingInput);
  const read = (symbol, frame, limit) => candles(new URLSearchParams({ symbol, interval: frame, limit: String(limit) }));

  // 单个水平位已有价格；长桥需完整历史检查不复权跳变；多点图形需历史 K 线做按 K 线根数平移。
  const explicit = selectedOnly || drawingsOnly;
  const hasTimePlacedShapes = rectangles.length > 0 || validatedDrawings.length > 0;
  const lookback = source.startsWith('LONGPORT:') ? 5000 : (explicit ? (hasTimePlacedShapes ? 800 : 2) : 5000);

  const [history, destination, left, right] = await Promise.all([
    read(source, interval, lookback),
    read(target, interval, 800),
    manualRatio != null ? Promise.resolve(null) : read(source, '5m', 2000).catch(() => null),
    manualRatio != null ? Promise.resolve(null) : read(target, '5m', 2000).catch(() => null),
  ]);

  const { basis, fetchedPages } = await resolveBasis({
    source, target, interval, read, now, manualRatio, history, destination, initialLeft: left, initialRight: right,
  });

  const period = INTERVAL_MS[interval];
  const bars = closed(history.candles, now, period);
  const targets = closed(destination.candles, now, period);
  if (!bars.length || !targets.length) fail('所选周期缺少已收盘的来源或目标 K 线。');

  const last = bars.at(-1), notes = [];
  if ([history, destination, ...fetchedPages].some(page => page?.meta?.cache === 'stale')) {
    notes.push('部分行情来自离线历史缓存。');
  }
  if (basis.method === '5m' && basis.to - last.timestamp > period) {
    notes.push('来源图此周期的历史末根早于五分钟对齐样本，请核对两段行情的截止时间。');
  }
  for (const warning of basis.warnings || []) {
    if (!notes.includes(warning)) notes.push(warning);
  }

  let earliestSafe = 0;
  if (history.meta?.provider === 'longport') {
    earliestSafe = bars[0].timestamp;
    for (let i = 1; i < bars.length; i++) {
      if (Math.abs(Math.log(bars[i].open / bars[i - 1].close)) > Math.log(1.6)) earliestSafe = bars[i].timestamp;
    }
    notes.push('长桥为不复权行情。可疑价格跳变之前或样本外的价位已排除。');
  }

  const comparable = bars.filter(row => row.timestamp >= earliestSafe);
  const historical = comparable.filter(row => row.timestamp < targets[0].timestamp);
  const origins = new Map([['study', 'Agent 支撑与压力标注'], ['zone-high', '手绘区间上沿'], ['zone-low', '手绘区间下沿']]);
  const candidates = [
    ...manual.map(p => ({
      ...p,
      sourceId: p.kind === 'study' ? undefined :
        (p.kind === 'zone-high' || p.kind === 'zone-low') ? p.id.replace(/-zone-(?:high|low)$/, '') : p.id,
      role: p.price <= basis.sourceClose ? '支撑' : '压力',
      origin: origins.get(p.kind) || '已有标注',
    })),
    ...(explicit ? [] : historicalLevels(historical, basis.sourceClose)).map(p => ({ ...p, origin: '目标样本之前的摆动位' })),
    ...(explicit ? [] : historicalLevels(comparable, basis.sourceClose)).map(p => ({ ...p, origin: '历史摆动位' })),
  ];

  const seen = new Set(), levels = [];
  for (const p of candidates) {
    const identity = drawingsOnly ? p.id : p.price;
    if (p.timestamp < earliestSafe || seen.has(identity)) continue;
    seen.add(identity);
    levels.push({
      id: lineId(source, target, p.id || interval, p.timestamp, p.price),
      role: p.role,
      origin: p.origin,
      ...(p.sourceId ? { sourceId: p.sourceId } : {}),
      ...(originals.has(p.id) ? { originalOnTarget: originals.get(p.id) } : {}),
      timestamp: p.timestamp,
      price: p.price,
      targetPrice: p.price * basis.ratio,
    });
  }

  const sourceSeries = validPriceBars(history.candles);
  const targetSeries = validPriceBars(destination.candles);

  const zones = rectangles.filter(rect => rect.points.every(p => p.timestamp >= earliestSafe)).map(rect => {
    const sourcePoints = rect.points.map(({ timestamp, value }) => ({ timestamp, value }));
    const points = sourcePoints.map(p => ({ ...p, value: p.value * basis.ratio }));
    const recentPoints = computeRecentPoints(points, sourceSeries, targetSeries, interval);
    const id = zoneId(source, target, rect.id, sourcePoints);
    return {
      id,
      sourceId: rect.id,
      sourcePoints,
      points,
      ...(recentPoints ? { recentPoints } : {}),
      ...(originals.has(rect.id) ? { originalOnTarget: originals.get(rect.id) } : {}),
    };
  });

  const mappedDrawings = validatedDrawings.filter(d => d.points.every(p => p.timestamp >= earliestSafe)).map(d => {
    const sourcePoints = d.points.map(p => ({ timestamp: p.timestamp, value: p.value, ...(p.xOffset !== undefined ? { xOffset: p.xOffset } : {}) }));
    const points = sourcePoints.map(p => ({ ...p, value: p.value * basis.ratio }));
    const recentPoints = computeRecentPoints(points, sourceSeries, targetSeries, interval);
    const id = drawingTransferId(source, target, d.name, d.id, sourcePoints);
    return {
      id,
      name: d.name,
      sourceId: d.id,
      sourcePoints,
      points,
      ...(recentPoints ? { recentPoints } : {}),
      ...(originals.has(d.id) ? { originalOnTarget: originals.get(d.id) } : {}),
    };
  });

  if (!levels.length && !zones.length && !mappedDrawings.length) {
    fail('来源图没有可迁移的标注。可先绘制图形或水平线，再预览。');
  }

  let review = null;
  if (ai) {
    try {
      const result = await complete(config, [
        { role: 'system', content: '复核从来源图复制到目标图的支撑、压力、矩形区间及趋势/通道/仓位图形。只从所给水平位、矩形和图形的 ID 中选最多四项。优先手绘图形及较早的摆动，简述依据与局限。不改价格、时间或迁移方向。只输出 JSON {"levels":[{"id":"候选 ID","reason":"简短中文"}]}。' },
        { role: 'user', content: JSON.stringify({ source, target, interval, basis, notes, levels, rectangles: zones, drawings: mappedDrawings }) },
      ]);
      const raw = String(result.content), parsed = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
      const ids = new Set([...levels, ...zones, ...mappedDrawings].map(item => item.id));
      const picks = (Array.isArray(parsed.levels) ? parsed.levels : []).filter(p => ids.has(p?.id) && typeof p.reason === 'string' && p.reason.trim()).slice(0, 4);
      if (!picks.length) throw new Error('模型未选出有效的候选位。');
      review = { model: result.model || config.model, picks: picks.map(({ id, reason }) => ({ id, reason: reason.slice(0, 240) })) };
    } catch (error) {
      notes.push('AI 复核未完成，可按实测价位手动选择。' + error.message);
    }
  }

  return {
    source,
    target,
    interval,
    basis,
    levels,
    rectangles: zones,
    drawings: mappedDrawings,
    notes,
    review,
    sample: { count: bars.length, from: bars[0].timestamp, to: last.timestamp, provider: history.meta?.providerName },
    targetFrom: targets[0].timestamp,
    targetTo: destination.candles.at(-1).timestamp,
  };
}
