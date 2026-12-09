import { chartIdentity, chartMarketLabel, comparableQuotes } from './related-charts.js';
import { mountChartPair, thumbnailInk } from './transfer-thumbnails.js';
import { rectangleFigureStyles } from './rectangle-overlays.js';
import { DRAWING_NAMES } from './drawing-catalog.js';
import { symbolDrawings } from './drawing-state.js';
import { isFreehand, MAX_FREEHAND_POINTS } from './freehand.js';
import { isPath, MAX_PATH_POINTS } from './path-drawing.js';
import { isPosition } from './position-risk.js';
import { INTERVAL_MS } from './bar-countdown.js';
import { TREND_SESSION_GRID } from './trend-lines.js';

const MAX_TIMESTAMP = 8.64e15;

export function formatTransferPrice(value, reference) {
  if (!Number.isFinite(value)) return '';
  const abs = Math.abs(reference ?? value);
  let maxFrac = 2;
  if (abs === 0) maxFrac = 2;
  else if (abs < 0.001) maxFrac = 8;
  else if (abs < 0.1) maxFrac = 6;
  else if (abs < 1) maxFrac = 4;
  else if (abs < 10) maxFrac = 4;
  else if (abs < 100) maxFrac = 3;
  else maxFrac = 2;
  const rounded = Number(value.toFixed(maxFrac));
  return rounded.toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: maxFrac });
}

const price = value => formatTransferPrice(value);
const ratioText = value => Number(value.toPrecision(7)).toString();
const clock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const date = value => clock.format(value);

const horizontalTools = new Set(['horizontalStraightLine', 'horizontalRayLine', 'horizontalSegment', 'priceLine', 'simpleTag']);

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

const EXTRA_NAMES = {
  simpleAnnotation: '文字标注',
  note: '文字标注',
  verticalRayLine: '垂直射线',
  verticalSegment: '垂直线段',
};

function drawingTypeLabel(name) {
  return DRAWING_NAMES[name] || EXTRA_NAMES[name] || name || '图形';
}

function normalizedName(name) {
  return name === 'note' ? 'localNote' : name;
}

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

export const canTransferDrawing = d => Boolean(d?.id && TRANSFERABLE_DRAWING_TYPES.has(d.name));
const batchDrawing = d => canTransferDrawing(d) && !d.id.startsWith('transfer-');

function validTransferPoint(p, allowFreehandOffset = false) {
  if (!p || typeof p !== 'object') return null;
  const timestamp = Number.isFinite(p.timestamp) ? Math.round(p.timestamp) : NaN;
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp > MAX_TIMESTAMP) return null;
  if (!Number.isFinite(p.value) || p.value <= 0) return null;
  const pt = { timestamp, value: p.value };
  if (allowFreehandOffset && Number.isFinite(p.xOffset) && Math.abs(p.xOffset) <= 1) {
    pt.xOffset = p.xOffset;
  }
  return pt;
}

function extractTransferDrawing(d) {
  if (!canTransferDrawing(d) || !Array.isArray(d.points)) return null;
  const name = normalizedName(d.name);
  const [minPts, maxPts] = pointLimits(name);
  if (d.points.length < minPts || d.points.length > maxPts) return null;
  const freehand = isFreehand(name);
  const points = d.points.map(p => validTransferPoint(p, freehand));
  if (points.some(p => !p)) return null;
  if (name === 'rect' && (points[0].timestamp === points[1].timestamp || points[0].value === points[1].value)) return null;
  if (isPosition(name)) {
    const [entry, stop, target] = points;
    const sign = name === 'longPosition' ? 1 : -1;
    if (sign * (entry.value - stop.value) <= 0 || sign * (target.value - entry.value) <= 0) return null;
  }
  return { id: d.id, name, points };
}

function levelsFromDrawing(d) {
  const band = d.name === 'rect' && d.points?.length === 2;
  const points = band ? d.points : horizontalTools.has(d.name) ? (d.points || []).slice(0, 1) : [];
  return points.flatMap((p, i) => {
    const valid = validTransferPoint(p);
    if (!valid) return [];
    const kind = band ? (valid.value >= points[1 - i].value ? 'zone-high' : 'zone-low') : 'drawing';
    return [{ id: band ? d.id + '-' + kind : d.id, price: valid.value, timestamp: valid.timestamp, kind }];
  });
}

export function drawingLevels(drawings, _now = Date.now(), selectedId) {
  return drawings.filter(d => selectedId ? d.id === selectedId : batchDrawing(d)).flatMap(d => levelsFromDrawing(d));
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
  const mid = diffs.length >> 1;
  const obs = diffs.length % 2 ? diffs[mid] : (diffs[mid - 1] + diffs[mid]) / 2;
  if (fallbackStep && obs > 0 && obs < fallbackStep * 0.5) return obs;
  return fallbackStep || obs || 60000;
}

function barIndexAt(bars, timestamp, step) {
  const last = bars.length - 1;
  if (last <= 0 || timestamp <= bars[0].timestamp) return (timestamp - bars[0].timestamp) / step;
  if (timestamp >= bars[last].timestamp) return last + (timestamp - bars[last].timestamp) / step;
  let lo = 0, hi = last;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].timestamp < timestamp) lo = mid + 1;
    else hi = mid;
  }
  if (bars[lo].timestamp === timestamp) return lo;
  const left = lo - 1, span = bars[lo].timestamp - bars[left].timestamp;
  return span > 0 ? left + (timestamp - bars[left].timestamp) / span : left;
}

function barTimeAt(bars, index, step) {
  const last = bars.length - 1;
  if (last <= 0 || index <= 0) return Math.round(bars[0].timestamp + index * step);
  if (index >= last) return Math.round(bars[last].timestamp + (index - last) * step);
  const left = Math.floor(index), frac = index - left;
  return Math.round(bars[left].timestamp + frac * (bars[left + 1].timestamp - bars[left].timestamp));
}

function shiftPointsBarAware(points, targetTo, { sourceBars, targetBars, interval } = {}) {
  if (Array.isArray(targetBars) && targetBars.length >= 2) {
    const nominal = INTERVAL_MS[interval] || 60000;
    const targetStep = medianBarStep(targetBars, nominal);
    const srcStep = sourceBars?.length >= 2 ? medianBarStep(sourceBars, nominal) : targetStep;
    const indices = sourceBars?.length >= 2
      ? points.map(p => barIndexAt(sourceBars, p.timestamp, srcStep))
      : (() => {
          const end = Math.max(...points.map(p => p.timestamp));
          return points.map(p => (p.timestamp - end) / targetStep);
        })();
    const maxIdx = Math.max(...indices);
    const endIdx = targetBars.length - 1;
    return points.map((p, i) => ({
      ...p,
      timestamp: barTimeAt(targetBars, endIdx + (indices[i] - maxIdx), targetStep),
    }));
  }
  const end = Math.max(...points.map(p => p.timestamp));
  return points.map(p => ({ ...p, timestamp: targetTo - (end - p.timestamp) }));
}

export function drawingPlacement(shape, mode, targetTo, options = {}) {
  if (mode !== 'recent') return { id: shape.id, points: shape.points };
  if (Array.isArray(options.targetBars) && options.targetBars.length >= 2) {
    return { id: shape.id + '-recent', points: shiftPointsBarAware(shape.points, targetTo, options) };
  }
  if (Array.isArray(shape.recentPoints) && shape.recentPoints.length === shape.points.length) {
    return { id: shape.id + '-recent', points: shape.recentPoints };
  }
  return { id: shape.id + '-recent', points: shiftPointsBarAware(shape.points, targetTo, options) };
}

export function rectanglePlacement(zone, mode, targetTo, options = {}) {
  return drawingPlacement(zone, mode, targetTo, options);
}

const times = points => points.map(p => p.timestamp).sort((a, b) => a - b);
const span = points => {
  const sorted = times(points);
  return sorted.length >= 2 ? `${date(sorted[0])} — ${date(sorted.at(-1))}` : sorted.length ? date(sorted[0]) : '';
};
const band = points => {
  const vals = points.map(p => p.value).filter(Number.isFinite);
  if (!vals.length) return '';
  const lo = Math.min(...vals), hi = Math.max(...vals);
  return lo === hi ? price(hi) : `${price(hi)} – ${price(lo)}`;
};
const isTimePlaced = shape => {
  const name = shape.name || shape.original?.name;
  if (name === 'horizontalStraightLine') return false;
  return Array.isArray(shape.points) && shape.points.length >= 1;
};
const defaultMode = (shape, report) => {
  if (!isTimePlaced(shape) || !shape.points?.length) return 'original';
  const sorted = times(shape.points);
  return sorted.at(-1) < report.targetFrom ? 'recent' : 'original';
};

function selectedRectangle(zone, original, mode, targetTo) {
  return { ...rectanglePlacement(zone, mode, targetTo), name: 'rect', original, sourceId: zone.sourceId, sourcePoints: zone.sourcePoints, mode };
}

function selectedDrawing(item, original, mode, targetTo) {
  const placed = drawingPlacement(item, mode, targetTo);
  return {
    ...placed,
    name: normalizedName(item.name || original?.name),
    original,
    sourceId: item.sourceId,
    sourcePoints: item.sourcePoints,
    mode,
    ...(item.originalOnTarget ? { originalOnTarget: item.originalOnTarget } : {}),
  };
}

export function transferDrawingStyles(shape) {
  if (!shape.original) return { line: { color: shape.role === '支撑' ? '#26a69a' : '#ef5350' } };
  const styles = structuredClone(shape.original.styles || {});
  if (shape.name !== 'rect' && shape.original.name === 'rect') {
    const border = rectangleFigureStyles(styles);
    return { line: { color: border.borderColor, size: border.borderSize, style: border.borderStyle } };
  }
  return styles;
}

export function targetDrawingKey(shape, report) {
  const frame = shape.original?.sourceInterval || report.interval;
  return `${report.target}|${frame}`;
}

export function buildTransferredDrawing(shape, report, { fallbackTimestamp } = {}) {
  const original = shape.original || null;
  const name = normalizedName(shape.name || original?.name || 'horizontalStraightLine');
  let points;
  if (Array.isArray(shape.points) && shape.points.length) {
    points = shape.points.map(p => ({
      timestamp: Math.round(p.timestamp),
      value: p.value,
      ...(p.xOffset !== undefined ? { xOffset: p.xOffset } : {}),
    }));
  } else {
    const stamp = Number.isFinite(shape.timestamp) ? Math.round(shape.timestamp)
      : Number.isFinite(original?.points?.[0]?.timestamp) ? Math.round(original.points[0].timestamp)
      : Number.isFinite(fallbackTimestamp) ? Math.round(fallbackTimestamp)
      : report.targetTo;
    points = [{ timestamp: stamp, value: shape.targetPrice }];
  }

  const styles = transferDrawingStyles(shape);
  styles.transfer = {
    source: report.source,
    target: report.target,
    interval: report.interval,
    ...(shape.sourceId || original?.id ? { sourceId: shape.sourceId || original.id } : {}),
    ratio: Number(report.basis.ratio.toPrecision(10)),
    method: report.basis.method || '5m',
    confidence: report.basis.confidence || 'high',
    ...(shape.mode ? { mode: shape.mode } : {}),
    at: Date.now(),
  };

  const drawing = {
    id: shape.id,
    name,
    points,
    styles,
    visible: original ? original.visible !== false : true,
    lock: Boolean(original?.lock),
  };

  if (Number.isFinite(original?.zLevel)) drawing.zLevel = original.zLevel;

  // Preserve original extendData untouched (user notes, TREND_SESSION_GRID, positionSettings,
  // polyline {closed,fill}, curve {fill}); never add extendData to localPath.
  if (original) {
    if (name !== 'localPath' && original.extendData !== undefined) {
      drawing.extendData = structuredClone(original.extendData);
    }
  } else if (name !== 'localPath') {
    // Generated historical swing / agent study level (no user extendData to overwrite).
    drawing.extendData = `${shape.role || '水平位'} · ${shape.origin || '换算参考'} · ${price(shape.price)} → ${price(shape.targetPrice)}`;
  }

  return drawing;
}

export function summarizeTransferredDrawings(shapes) {
  if (!shapes?.length) return '';
  const counts = new Map();
  for (const s of shapes) {
    const name = normalizedName(s.name || s.original?.name || 'horizontalStraightLine');
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const parts = [];
  for (const [name, count] of counts) {
    const unit = name === 'rect' || isPosition(name) ? '个' :
      ['segment', 'rayLine', 'straightLine', 'arrowLine', 'infoLine', 'horizontalStraightLine', 'horizontalRayLine', 'horizontalSegment', 'priceLine', 'verticalStraightLine'].includes(name) ? '条' : '个';
    parts.push(`${count} ${unit}${drawingTypeLabel(name)}`);
  }
  return parts.length <= 3 ? parts.join('、') : `${shapes.length} 个标注`;
}

export function newOnTarget(shape, ids, provenanceKeys = null) {
  if (ids.has(shape.id)) return false;
  if (shape.originalOnTarget && ids.has(shape.originalOnTarget)) return false;
  if (shape.otherPlacementId && ids.has(shape.otherPlacementId)) return false;
  if (provenanceKeys && shape.sourceId && provenanceKeys.has(shape.sourceId)) return false;
  return true;
}

export function applyTransferToState({
  drawings,
  report,
  shapes,
  unavailable = 0,
  maxPerKey = 200,
  maxTotal = 2000,
  fallbackTimestamp,
} = {}) {
  const existingTargetEntries = Object.values(symbolDrawings(drawings || {}, report.target)).flat();
  const targetIds = new Set(existingTargetEntries.map(d => d.id));
  const targetProvenance = new Set(
    existingTargetEntries
      .filter(d => d.styles?.transfer?.source === report.source && d.styles?.transfer?.sourceId)
      .map(d => d.styles.transfer.sourceId),
  );

  const fresh = shapes.filter(shape => newOnTarget(shape, targetIds, targetProvenance));
  const existing = shapes.length - fresh.length;
  const skipped = unavailable ? `，${unavailable} 个缺少有效锚点或可换算的行情` : '';

  if (!fresh.length) {
    return {
      ok: true,
      changed: false,
      nextDrawings: drawings,
      added: [],
      existing,
      skipped: unavailable,
      target: report.target,
      source: report.source,
      summary: '',
      message: existing
        ? `${report.target} 已有这 ${existing} 个标注${skipped}，未重复添加。`
        : `所选标注已在 ${report.target} 上。`,
      warnings: report.basis?.warnings || [],
    };
  }

  const nextDrawings = structuredClone(drawings || {});
  const totals = new Map();
  for (const shape of fresh) {
    const key = targetDrawingKey(shape, report);
    const count = (totals.get(key) ?? nextDrawings[key]?.length ?? 0) + 1;
    if (count > maxPerKey) {
      return {
        ok: false,
        changed: false,
        error: `${report.target} 的 ${key.split('|').at(-1)} 周期最多保存 ${maxPerKey} 个图形，本次未添加。`,
        target: report.target,
        source: report.source,
      };
    }
    totals.set(key, count);
  }
  const currentTotal = Object.values(nextDrawings).reduce((sum, rows) => sum + (rows?.length || 0), 0);
  if (currentTotal + fresh.length > maxTotal) {
    return {
      ok: false,
      changed: false,
      error: `本次复制会超过工作区的 ${maxTotal} 个图形上限，本次未添加。`,
      target: report.target,
      source: report.source,
    };
  }

  const added = [];
  for (const shape of fresh) {
    const key = targetDrawingKey(shape, report);
    const drawing = buildTransferredDrawing(shape, report, { fallbackTimestamp });
    const list = nextDrawings[key] ||= [];
    list.push(drawing);
    added.push({ key, drawing, shape });
  }

  const summary = summarizeTransferredDrawings(fresh);
  const shifted = fresh.length === 1 && fresh[0].mode === 'recent' ? '，已按 K 线根数平移到最近区间' : '';
  const message = `${report.source} → ${report.target} · 已复制 ${summary}${shifted}${existing ? `，${existing} 个已存在` : ''}${skipped}。`;

  return {
    ok: true,
    changed: true,
    nextDrawings,
    added,
    existing,
    skipped: unavailable,
    target: report.target,
    source: report.source,
    summary,
    message,
    warnings: report.basis?.warnings || [],
  };
}

function confidenceBadge(basis) {
  const methodLabel = {
    '5m': '5m 对齐',
    '15m': '15m 回退对齐',
    '1h': '1h 回退对齐',
    '1d': '1d 回退对齐',
    'latest-close': '最新收盘估算',
    manual: '手动指定比率',
  }[basis.method || '5m'] || (basis.method || '5m');
  const map = {
    high: ['高精度', 'high'],
    medium: ['中精度', 'medium'],
    low: ['低精度 · 建议核对', 'low'],
    manual: ['手动比率', 'manual'],
  };
  const [text, tone] = map[basis.confidence] || ['标准', 'high'];
  return { text: `${text} · ${methodLabel}`, tone };
}

const isInternalExtendData = value =>
  typeof value === 'string' && (value === TREND_SESSION_GRID || value.startsWith('chartbridge:'));

export function drawingDisplayName(original, fallbackName) {
  const rawLabel = original?.styles?.label?.text ||
    (typeof original?.extendData === 'string' && !isInternalExtendData(original.extendData) ? original.extendData : '');
  const label = rawLabel.trim();
  const type = drawingTypeLabel(normalizedName(original?.name || fallbackName));
  return label ? `${type} · ${label.slice(0, 28)}` : type;
}

function mountTransferPreview({ output, report, originals, targetIds, targetProvenance, esc, reviewAgain, applyManualRatio, confirm, previous, showChanges }) {
  const { target, basis, sample, rectangles, drawings: reportDrawings = [], review } = report;
  const picks = new Map((review?.picks || []).map(p => [p.id, p.reason]));
  const note = id => picks.has(id) ? `<small class="transfer-reading">AI · ${esc(picks.get(id))}</small>` : '';
  const zones = rectangles.map(rect => ({ ...rect, name: 'rect', original: originals.get(rect.sourceId) }));
  const shapes = reportDrawings.map(item => ({ ...item, original: originals.get(item.sourceId) }));
  const levels = report.levels.map(l => ({ ...l, name: normalizedName(originals.get(l.sourceId)?.name || 'horizontalStraightLine'), original: originals.get(l.sourceId) }));
  const placedItems = [...zones, ...shapes];
  const entries = [...placedItems, ...levels];
  const isEdge = row => row.origin === '手绘区间上沿' || row.origin === '手绘区间下沿';
  const modes = new Map(placedItems.map(item => [item.id, previous?.modes?.get(item.id) || defaultMode(item, report)]));
  const defaults = placedItems.length ? placedItems : entries.filter(row => !isEdge(row));
  const selected = new Set(previous?.selected || defaults.map(row => row.id));
  const placedShape = item => item.name === 'rect'
    ? rectanglePlacement(item, modes.get(item.id), report.targetTo)
    : drawingPlacement(item, modes.get(item.id), report.targetTo);
  const existsOnTarget = (item, placedId) =>
    targetIds.has(placedId) ||
    Boolean(item.originalOnTarget && targetIds.has(item.originalOnTarget)) ||
    Boolean(item.sourceId && targetProvenance?.has(item.sourceId));
  const badge = confidenceBadge(basis);

  output.innerHTML = `<div class="transfer-candidates">
      ${zones.length ? `<h4>矩形 <small>${zones.length}</small></h4>` : ''}
      ${zones.map((z, i) => `<article class="transfer-zone" data-placed="${i}">
        <label><input type="checkbox" data-id="${esc(z.id)}"><span><strong><i class="transfer-swatch" aria-hidden="true"></i>${esc(drawingDisplayName(z.original, 'rect'))}</strong>
        <small class="zone-prices">${band(z.sourcePoints)}　→　${band(z.points)}</small></span></label>
        <details class="transfer-placement"><summary data-placement-summary></summary>
        <small>来源时段　${span(z.sourcePoints)}（北京时间）</small><label>目标位置 <select data-mode aria-label="矩形目标时间位置">
        <option value="original">保留原起止时间</option><option value="recent">按 K 线根数平移到最近区间</option></select></label>
        <small data-target-span></small>${times(z.points)[0] < report.targetFrom ? '<small>原时段始于本次载入的目标 K 线之前。</small>' : ''}
        </details><small class="transfer-existing" data-existing></small>${note(z.id)}</article>`).join('')}
      ${shapes.length ? `<h4>图形标注 <small>${shapes.length}</small></h4>` : ''}
      ${shapes.map((s, idx) => `<article class="transfer-zone transfer-shape" data-placed="${zones.length + idx}">
        <label><input type="checkbox" data-id="${esc(s.id)}"><span><strong><i class="transfer-line-swatch" aria-hidden="true"></i>${esc(drawingDisplayName(s.original, s.name))}</strong>
        <small class="zone-prices">${band(s.sourcePoints)}　→　${band(s.points)}</small></span></label>
        <details class="transfer-placement"><summary data-placement-summary></summary>
        <small>来源时段　${span(s.sourcePoints)}（北京时间）</small><label>目标位置 <select data-mode aria-label="${esc(drawingTypeLabel(s.name))}目标时间位置">
        <option value="original">保留原锚点时间</option><option value="recent">按 K 线根数平移到最近区间</option></select></label>
        <small data-target-span></small>${times(s.points)[0] < report.targetFrom ? '<small>原时段始于本次载入的目标 K 线之前。</small>' : ''}
        </details><small class="transfer-existing" data-existing></small>${note(s.id)}</article>`).join('')}
      ${levels.length ? `<details class="transfer-lines" ${placedItems.length ? '' : 'open'}><summary>水平线与参考位 <small>${levels.length}</small></summary>` : ''}
      ${levels.map(l => `<label class="transfer-level"><input type="checkbox" data-id="${esc(l.id)}"><span><strong><i class="transfer-line-swatch" aria-hidden="true"></i>${esc(l.original ? drawingDisplayName(l.original, l.name) : l.role)}　${price(l.price)} → ${price(l.targetPrice)}</strong>
        <small>${esc(l.origin)} · ${date(l.timestamp)}${existsOnTarget(l, l.id) ? ' · 目标图已有' : ''}</small>${note(l.id)}</span></label>`).join('')}
      ${levels.length ? '</details>' : ''}</div>
    <details class="transfer-basis" ${basis.confidence === 'low' || basis.warnings?.length ? 'open' : ''}>
      <summary>换算依据 · × ${ratioText(basis.ratio)} <span class="transfer-confidence" data-confidence="${esc(badge.tone)}">${esc(badge.text)}</span></summary>
      <p>来源图 ${esc(sample.provider || report.source)} · ${sample.count} 根已收盘 · ${date(sample.from)} — ${date(sample.to)}</p>
      ${basis.method === 'manual'
        ? '<p>当前使用手动指定换算比率，所有目标价格均按 来源价 × 手动比率 换算。</p>'
        : `<p>${esc(basis.method || '5m')} 对齐样本 ${basis.count} 根（${date(basis.from)} — ${date(basis.to)}，北京时间）。中央 80% 比率跨度 ${(basis.spread * 100).toFixed(2)}%。</p>`}
      <div class="transfer-manual-ratio">
        <label>手动比率 <input type="number" step="any" min="0.00000001" data-manual-ratio value="${esc(ratioText(basis.ratio))}" aria-label="手动指定换算比率"></label>
        <button type="button" class="secondary" data-apply-ratio>应用比率</button>
        ${basis.method === 'manual' ? '<button type="button" class="secondary" data-reset-ratio>恢复自动</button>' : ''}
      </div>
    </details>
    ${report.notes.map(n => `<p class="transfer-note">${esc(n)}</p>`).join('')}${review ? `<p>AI 复核 · ${esc(review.model)}</p>` : ''}
    <div class="transfer-actions"><button type="button" class="secondary" data-ai>AI 复核</button><button type="button" class="primary" data-apply></button></div>`;

  const checkboxes = new Map([...output.querySelectorAll('[data-id]')].map(el => [el.dataset.id, el]));
  const submit = output.querySelector('[data-apply]');
  const checked = id => checkboxes.get(id)?.checked && !checkboxes.get(id)?.disabled;
  const choices = () => [
    ...zones.filter(z => checked(z.id)).map(z => selectedRectangle(z, z.original, modes.get(z.id), report.targetTo)),
    ...shapes.filter(s => checked(s.id)).map(s => selectedDrawing(s, s.original, modes.get(s.id), report.targetTo)),
    ...levels.filter(l => checked(l.id)),
  ];

  let initialized = false;
  function update() {
    if (!initialized) return;
    const count = [...checkboxes.values()].filter(el => el.checked && !el.disabled).length;
    submit.disabled = !count;
    submit.textContent = count ? `复制 ${count} 个标注到 ${target}` : `请选择要复制到 ${target} 的标注`;
    showChanges(choices());
  }
  function check(id, exists) {
    const el = checkboxes.get(id);
    if (!el) return;
    el.disabled = exists; el.checked = !exists && selected.has(id);
    el.onchange = () => { if (el.checked) selected.add(id); else selected.delete(id); update(); };
  }
  for (const l of levels) {
    check(l.id, existsOnTarget(l, l.id));
    const swatch = checkboxes.get(l.id)?.parentElement?.querySelector('.transfer-line-swatch');
    if (swatch) swatch.style.borderColor = thumbnailInk({ name: l.name, styles: transferDrawingStyles(l), extendData: l.original?.extendData }).stroke;
  }
  for (const el of output.querySelectorAll('[data-placed]')) {
    const item = placedItems[Number(el.dataset.placed)], select = el.querySelector('[data-mode]');
    const swatch = el.querySelector('.transfer-swatch, .transfer-line-swatch');
    if (item.name === 'rect') {
      const style = rectangleFigureStyles(item.original?.styles);
      if (swatch) { swatch.style.borderColor = style.borderColor; swatch.style.backgroundColor = style.color; }
    } else if (swatch) {
      swatch.style.borderColor = thumbnailInk({ name: item.name, styles: transferDrawingStyles(item), extendData: item.original?.extendData }).stroke;
    }
    select.value = modes.get(item.id);
    function placement() {
      modes.set(item.id, select.value);
      const p = placedShape(item), exists = existsOnTarget(item, p.id);
      el.querySelector('[data-placement-summary]').textContent = select.value === 'recent' ? '已按 K 线根数平移到最近区间 · 调整' : '保留原时段 · 调整';
      el.querySelector('[data-target-span]').textContent = '目标时段　' + span(p.points);
      el.querySelector('[data-existing]').textContent = exists ? '此标注已在目标图上。' : '';
      check(item.id, exists); update();
    }
    select.onchange = placement; placement();
  }
  initialized = true; update();
  output.querySelector('[data-ai]').onclick = () => reviewAgain({ selected, modes });
  output.querySelector('[data-apply-ratio]')?.addEventListener('click', () => {
    const val = Number(output.querySelector('[data-manual-ratio]')?.value);
    if (Number.isFinite(val) && val > 0) applyManualRatio(val, { selected, modes });
  });
  output.querySelector('[data-reset-ratio]')?.addEventListener('click', () => applyManualRatio(null, { selected, modes }));
  submit.onclick = () => confirm(choices());
}

function savedRoute(ctx) {
  const key = 'chartbridge-transfer-route:' + chartIdentity(ctx.item);
  let pair;
  try { pair = JSON.parse(ctx.storage.getItem(key)); } catch {}
  const peer = pair?.source === ctx.item.symbol ? pair.target : pair?.target === ctx.item.symbol ? pair.source : null;
  return {
    peer,
    incoming: peer && pair.target === ctx.item.symbol,
    remember(source, target) {
      try { ctx.storage.setItem(key, JSON.stringify({ source, target })); } catch {}
    },
  };
}

export function exportDestinations(item, targets, storage) {
  const peers = targets.filter(row => comparableQuotes(item, row));
  const key = 'chartbridge-export-target:' + item.symbol;
  let preferred;
  try { preferred = storage.getItem(key); } catch {}
  const previous = savedRoute({ item, storage }).peer;
  const underlying = chartIdentity(item)?.split(':')[1];
  const natural = peers.find(row => item.market === 'us-binance' ? row.symbol === underlying : row.market === 'us-binance' && row.type === 'perpetual');
  const target = peers.find(row => row.symbol === preferred) || peers.find(row => row.symbol === previous) || natural || peers[0];
  return { peers, target, remember(symbol) { try { storage.setItem(key, symbol); } catch {} } };
}

async function loadTransfer(ctx, source, target, signal, { selectedId, ai = false, drawingsOnly = false, manualRatio = null } = {}) {
  const data = await ctx.sourceData(source, signal, selectedId, drawingsOnly);
  signal.throwIfAborted();
  // Include all transferable drawings (including previously transferred copies so reverse import never silently drops them).
  const drawings = data.drawings.filter(d => canTransferDrawing(d) && (!selectedId || d.id === selectedId));
  const rectangles = [];
  const generalDrawings = [];
  const manual = [];

  for (const d of drawings) {
    const extracted = extractTransferDrawing(d);
    if (!extracted) continue;
    if (extracted.name === 'rect') {
      rectangles.push({ id: extracted.id, points: extracted.points });
      if (!selectedId && !drawingsOnly) {
        manual.push(...levelsFromDrawing(d));
      }
    } else if (extracted.name === 'horizontalStraightLine' && extracted.points.length === 1) {
      manual.push(...levelsFromDrawing(d));
    } else {
      generalDrawings.push(extracted);
    }
  }

  if (!selectedId && !drawingsOnly && Array.isArray(data.studies)) {
    manual.push(...data.studies);
  }

  if ((selectedId || drawingsOnly) && !rectangles.length && !generalDrawings.length && !manual.length) {
    throw new Error('没有可导出的有效图形或水平标注。');
  }

  const shouldCheckOriginals = drawingsOnly || drawings.some(d => d.id.startsWith('transfer-'));
  const destinationMarks = shouldCheckOriginals
    ? ctx.drawingsFor(target).filter(canTransferDrawing).flatMap(d => {
        const extracted = extractTransferDrawing(d);
        return extracted ? [{ id: extracted.id, name: extracted.name, points: extracted.points }] : [];
      })
    : [];

  const body = {
    source,
    target,
    interval: ctx.interval,
    manual,
    rectangles,
    ...(generalDrawings.length ? { drawings: generalDrawings } : {}),
    selectedOnly: Boolean(selectedId),
    ...(drawingsOnly ? { drawingsOnly } : {}),
    ...(destinationMarks.length ? { destinationMarks } : {}),
    ...(manualRatio != null ? { manualRatio } : {}),
    ai,
  };

  const report = await ctx.api('/api/chart/level-transfer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify(body),
  });
  if (report.source !== source || report.target !== target || report.interval !== ctx.interval) {
    throw new Error('图表已切换，请重新选择目标。');
  }
  return { report, originals: new Map(drawings.map(d => [d.id, d])) };
}

export async function prepareDrawingExport(ctx, target, signal, { manualRatio = null } = {}) {
  const { report, originals } = await loadTransfer(ctx, ctx.item.symbol, target, signal, { drawingsOnly: true, manualRatio });
  signal.throwIfAborted();
  const reportDrawings = report.drawings || [];
  if ([...report.rectangles, ...reportDrawings, ...report.levels].some(row => !originals.has(row.sourceId))) {
    throw new Error('行情服务未能匹配来源标注，请刷新后重试。');
  }
  const shapes = [];
  for (const zone of report.rectangles) {
    const mode = defaultMode(zone, report);
    shapes.push({
      ...selectedRectangle(zone, originals.get(zone.sourceId), mode, report.targetTo),
      originalOnTarget: zone.originalOnTarget,
      otherPlacementId: mode === 'recent' ? zone.id : zone.id + '-recent',
    });
  }
  for (const item of reportDrawings) {
    const mode = defaultMode(item, report);
    shapes.push({
      ...selectedDrawing(item, originals.get(item.sourceId), mode, report.targetTo),
      originalOnTarget: item.originalOnTarget,
      otherPlacementId: mode === 'recent' ? item.id : item.id + '-recent',
    });
  }
  for (const line of report.levels) {
    const original = originals.get(line.sourceId);
    shapes.push({
      ...line,
      original,
      name: normalizedName(original?.name || 'horizontalStraightLine'),
    });
  }
  return { report, shapes, unavailable: originals.size - shapes.length };
}

export async function exportAllDrawings(ctx, target, signal, prepared) {
  const { report, shapes, unavailable } = await (prepared || prepareDrawingExport(ctx, target, signal));
  if (!signal.aborted && ctx.current()) await ctx.apply(report, shapes, unavailable, { stayOnChart: true });
}

export function transferChartPair(host, ctx, source, target, options = {}) {
  const model = symbol => ({
    item: symbol === ctx.item.symbol ? ctx.item : ctx.targets.find(d => d.symbol === symbol),
    drawings: ctx.drawingsFor(symbol).filter(canTransferDrawing),
  });
  const destination = model(target);
  const ids = new Set(destination.drawings.map(d => d.id));
  const provenance = new Set(
    destination.drawings
      .filter(d => d.styles?.transfer?.source === source && d.styles?.transfer?.sourceId)
      .map(d => d.styles.transfer.sourceId),
  );
  const update = mountChartPair(host, { source: model(source), target: destination, interval: ctx.interval, loadPage: ctx.thumbnailPage, esc: ctx.esc, ...options });
  return (shapes, message, keepVisibility = false) => update(
    shapes?.filter(s => newOnTarget(s, ids, provenance)).map(s => ({
      name: normalizedName(s.name || s.original?.name || 'horizontalStraightLine'),
      points: s.points || [{ timestamp: s.timestamp, value: s.targetPrice }],
      styles: transferDrawingStyles(s),
      extendData: s.original?.extendData,
      visible: !keepVisibility || s.original?.visible !== false,
    })) ?? null,
    message,
  );
}

function peerRows(rows, ctx, { anchor, incoming = false, quick = false, preferred }) {
  const { esc } = ctx;
  const peers = rows.filter(row => row.symbol !== anchor.symbol);
  const alternateFeed = row => Number(row.provider === 'tradingview' || row.exchange === 'LONGPORT');
  peers.sort((a, b) => Number(b.symbol === preferred) - Number(a.symbol === preferred) || alternateFeed(a) - alternateFeed(b));
  return peers.map(row => {
    const allowed = ctx.ready && !ctx.readOnly && comparableQuotes(anchor, row);
    const name = chartMarketLabel(row) || row.symbol, action = incoming ? '从' : '复制到';
    const count = incoming ? ctx.drawingsFor(row.symbol).filter(canTransferDrawing).length : 0;
    return `<div class="transfer-peer-row"><button type="button" class="transfer-peer" data-peer="${esc(row.symbol)}" ${allowed ? '' : 'disabled'} aria-label="${action} ${esc(name)} ${esc(row.symbol)}${incoming ? ' 导入' : ''}">
      <span><strong>${esc(name)}</strong><small>${esc(row.symbol)}</small></span>
      <span class="transfer-peer-tail">${!allowed ? '不可复制' : count ? count + ' 个标注' : row.symbol === preferred ? '上次使用' : ''}<b aria-hidden="true">›</b></span></button>
      ${quick ? '' : `<button type="button" class="transfer-jump" data-jump="${esc(row.symbol)}" title="打开 ${esc(row.symbol)} 图表" aria-label="打开 ${esc(row.symbol)} 图表">↗</button>`}</div>`;
  }).join('');
}

function previewPeers(list, signal, show) {
  let timer;
  const schedule = button => { clearTimeout(timer); timer = setTimeout(() => show(button.dataset.peer), 140); };
  for (const b of list.querySelectorAll('[data-peer]:not(:disabled)')) {
    b.addEventListener('pointerenter', () => schedule(b), { signal }); b.addEventListener('focus', () => schedule(b), { signal });
  }
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
}

function dismissQuickTransferPicker() {
  const old = document.getElementById('drawing-transfer-picker');
  if (!old) return;
  try { if (old.matches(':popover-open')) old.hidePopover(); } catch {}
  old.remove();
}

export function openQuickTransfer(ctx, drawing, anchor) {
  const old = document.getElementById('drawing-transfer-picker');
  if (old?.matches(':popover-open')) {
    const sameAnchor = anchor.popoverTargetElement === old;
    old.hidePopover(); old.remove();
    if (sameAnchor) return;
  }
  if (!canTransferDrawing(drawing) || !ctx.ready || ctx.readOnly) return;
  const popup = document.createElement('div'), route = savedRoute(ctx), source = ctx.item.symbol;
  const typeName = drawingTypeLabel(normalizedName(drawing.name));
  const multiPoint = drawing.name !== 'horizontalStraightLine' && (drawing.points?.length || 0) >= 2;
  const sidebar = anchor.closest('#drawing-objects-panel');
  const priceLabel = band(drawing.points || []);
  popup.id = 'drawing-transfer-picker'; popup.popover = 'auto'; popup.setAttribute('role', 'dialog');
  popup.setAttribute('aria-label', `复制${typeName}到其他图表`);
  popup.innerHTML = `<header><strong>复制${ctx.esc(typeName)}到</strong><small>来自 ${ctx.esc(source)} · ${ctx.esc(chartMarketLabel(ctx.item))}</small>
    ${sidebar && priceLabel ? `<small class="transfer-source-price">来源价位　${priceLabel}</small>` : ''}</header>
    <div data-chart-pair></div><div class="transfer-peer-list">${peerRows(ctx.targets, ctx, { anchor: ctx.item, quick: true, preferred: route.peer })}</div>
    ${multiPoint ? '<label class="quick-placement">早于目标行情时<select aria-label="早于目标行情时"><option value="recent">按 K 线根数平移到最近区间</option><option value="original">保留原时段</option></select></label>' : ''}
    <p data-status role="status" hidden></p>`;
  document.body.append(popup);
  const controller = new AbortController();
  const position = () => {
    const maxH = Math.max(220, innerHeight - 24);
    popup.style.maxHeight = maxH + 'px';
    popup.style.overflowY = 'auto';
    const box = anchor.getBoundingClientRect(), w = popup.offsetWidth, h = Math.min(popup.offsetHeight, maxH);
    const sideLeft = sidebar ? sidebar.getBoundingClientRect().left - w - 6 : -1;
    const beside = sideLeft >= 8;
    const top = beside ? box.top : box.bottom + 6 + h > innerHeight ? box.top - h - 6 : box.bottom + 6;
    popup.style.left = Math.max(8, Math.min(beside ? sideLeft : box.left, innerWidth - w - 8)) + 'px';
    popup.style.top = Math.max(8, Math.min(top, innerHeight - h - 8)) + 'px';
  };
  popup.addEventListener('beforetoggle', e => {
    if (e.newState === 'closed') {
      controller.abort(); anchor.popoverTargetElement = null; anchor.setAttribute('aria-expanded', 'false');
      queueMicrotask(() => popup.remove());
    }
  });
  anchor.popoverTargetElement = popup;
  popup.showPopover({ source: anchor }); anchor.setAttribute('aria-expanded', 'true'); position();
  popup.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); popup.hidePopover(); anchor.focus(); }
  });
  window.addEventListener('resize', position, { signal: controller.signal });
  const sizeObserver = new ResizeObserver(position); sizeObserver.observe(popup);
  controller.signal.addEventListener('abort', () => sizeObserver.disconnect(), { once: true });
  sidebar?.addEventListener('scroll', () => {
    const box = anchor.getBoundingClientRect(), panel = sidebar.getBoundingClientRect();
    if (box.bottom <= panel.top || box.top >= panel.bottom) popup.hidePopover(); else position();
  }, { signal: controller.signal });

  let busy = false, view;
  const placement = popup.querySelector('select');
  function shapeFor({ report, originals }) {
    const original = originals.get(drawing.id) || drawing;
    if (drawing.name === 'rect') {
      const zone = report.rectangles.find(z => z.sourceId === drawing.id);
      if (!zone) throw new Error('该矩形的价格或时段无法换算。');
      const mode = defaultMode(zone, report) === 'recent' ? (placement?.value || 'recent') : 'original';
      return selectedRectangle(zone, original, mode, report.targetTo);
    }
    const item = (report.drawings || []).find(d => d.sourceId === drawing.id);
    if (item) {
      const mode = defaultMode(item, report) === 'recent' ? (placement?.value || 'recent') : 'original';
      return selectedDrawing(item, original, mode, report.targetTo);
    }
    if (report.levels.length === 1) {
      return { ...report.levels[0], name: normalizedName(original.name), original };
    }
    throw new Error(`该${typeName}的价格或锚点无法换算。`);
  }

  function choose(target, retry = false) {
    if (view?.target === target && !(retry && (view.failed || Date.now() - view.at > 60000))) return view;
    view?.controller.abort();
    const next = { target, at: Date.now(), controller: new AbortController() };
    view = next;
    const signal = AbortSignal.any([controller.signal, next.controller.signal]);
    const update = transferChartPair(popup.querySelector('[data-chart-pair]'), ctx, source, target, { signal });
    update(null, '换算中');
    for (const b of popup.querySelectorAll('[data-peer]')) b.toggleAttribute('data-previewing', b.dataset.peer === target);
    next.request = loadTransfer(ctx, source, target, signal, { selectedId: drawing.id });
    next.request.then(data => {
      if (!signal.aborted) {
        const badge = data.report.basis?.confidence === 'low' ? '低精度 · 建议核对' : '';
        next.refresh = () => update([shapeFor(data)], badge);
        next.refresh();
      }
    }).catch(() => { next.failed = true; if (!signal.aborted) update(null, '暂无法换算'); });
    return next;
  }

  if (placement) placement.onchange = () => view?.refresh?.();
  previewPeers(popup, controller.signal, target => { if (!busy) choose(target); });
  const first = popup.querySelector('[data-peer]:not(:disabled)');
  if (first) { choose(first.dataset.peer); first.focus({ preventScroll: true }); }
  popup.onclick = async e => {
    const target = e.target.closest('[data-peer]')?.dataset.peer;
    if (!target || busy || !ctx.current()) return;
    busy = true;
    const status = popup.querySelector('[data-status]');
    if (placement) placement.disabled = true;
    status.hidden = false; status.textContent = '正在换算到 ' + target + '…'; position();
    popup.setAttribute('aria-busy', 'true');
    try {
      const data = await choose(target, true).request;
      if (controller.signal.aborted || !ctx.current()) return;
      const shape = shapeFor(data);
      route.remember(source, target);
      popup.hidePopover();
      await ctx.apply(data.report, [shape], 0, { stayOnChart: true });
    } catch (error) {
      if (!controller.signal.aborted) { status.textContent = error.message || '复制失败，请重试。'; position(); }
    } finally { busy = false; if (placement) placement.disabled = false; popup.removeAttribute('aria-busy'); }
  };
}

export function openRelatedCharts(ctx, { incoming: initialDirection } = {}) {
  dismissQuickTransferPicker();
  const { item, targets, openModal, esc, jump } = ctx;
  const rows = [item, ...targets], bySymbol = new Map(rows.map(row => [row.symbol, row])), route = savedRoute(ctx);
  let fixed = item, incoming = initialDirection ?? Boolean(route.incoming), peer = route.peer, controller;
  openModal('同标的图表', '<section class="related-charts"></section>');
  const panel = document.querySelector('.related-charts'), dialog = panel.closest('dialog');
  const active = () => panel.isConnected && dialog.open && ctx.current();
  dialog.addEventListener('close', () => controller?.abort(), { once: true });

  function chooser() {
    controller?.abort(); controller = new AbortController();
    panel.innerHTML = `<div class="transfer-direction" role="group" aria-label="复制方向">
      <button type="button" data-direction="out" aria-pressed="${!incoming}">复制到其他图</button>
      <button type="button" data-direction="in" aria-pressed="${incoming}">从其他图导入</button></div>
      <div data-chart-pair></div>
      <div class="transfer-peer-list">${peerRows(rows, ctx, { anchor: fixed, incoming, preferred: peer })}</div>
      ${ctx.readOnly ? '<p>只读访问，可以直接打开图表。</p>' : !ctx.ready ? '<p>主图就绪并退出回放后可复制标注。</p>' : ''}`;
    panel.querySelectorAll('[data-direction]').forEach(b => b.onclick = () => {
      incoming = b.dataset.direction === 'in';
      chooser();
      panel.querySelector('[aria-pressed="true"]').focus();
    });
    panel.querySelectorAll('[data-peer]').forEach(b => b.onclick = () => {
      if (!active()) return;
      peer = b.dataset.peer;
      void preview(incoming ? peer : fixed.symbol, incoming ? fixed.symbol : peer);
    });
    panel.querySelectorAll('[data-jump]').forEach(b => b.onclick = () => { if (active()) { dialog.close(); void jump(b.dataset.jump); } });
    let shown, chartView;
    function show(symbol) {
      if (shown === symbol) return;
      shown = symbol;
      chartView?.abort(); chartView = new AbortController();
      transferChartPair(panel.querySelector('[data-chart-pair]'), ctx, incoming ? symbol : fixed.symbol, incoming ? fixed.symbol : symbol,
        { signal: AbortSignal.any([controller.signal, chartView.signal]) });
      for (const b of panel.querySelectorAll('[data-peer]')) b.toggleAttribute('data-previewing', b.dataset.peer === symbol);
    }
    const first = panel.querySelector('[data-peer]:not(:disabled)') || panel.querySelector('[data-peer]');
    if (first) show(first.dataset.peer);
    previewPeers(panel, controller.signal, show);
  }

  async function preview(source, target, ai = false, previous, manualRatio = null) {
    controller?.abort(); controller = new AbortController(); const { signal } = controller;
    panel.innerHTML = `<div class="transfer-preview-nav">
      <button type="button" class="secondary" data-back>← 返回列表</button>
      <button type="button" class="secondary" data-open-target>打开 ${esc(target)} ↗</button>
    </div><div data-chart-pair></div><div data-transfer-result aria-live="polite"></div>`;
    panel.querySelector('[data-back]').onclick = () => { if (active()) chooser(); };
    panel.querySelector('[data-open-target]').onclick = () => { if (active()) { dialog.close(); void jump(target); } };
    const output = panel.querySelector('[data-transfer-result]');
    function change(changingSource) {
      incoming = changingSource; fixed = bySymbol.get(incoming ? target : source) || item; peer = incoming ? source : target; chooser();
      panel.querySelector('[data-peer]:not(:disabled)')?.focus();
    }
    const showChanges = transferChartPair(panel.querySelector('[data-chart-pair]'), ctx, source, target, {
      signal, onChange: side => change(side === 'from'), onSwap: () => { if (active()) void preview(target, source); },
    });
    showChanges(null, '换算中');
    output.textContent = ai ? '正在复核标注…' : '正在对齐行情…';
    try {
      const { report, originals } = await loadTransfer(ctx, source, target, signal, { ai, manualRatio });
      if (signal.aborted || !active()) return;
      route.remember(source, target);
      const targetDrawings = ctx.drawingsFor(target);
      const targetIds = new Set(targetDrawings.map(d => d.id));
      const targetProvenance = new Set(
        targetDrawings
          .filter(d => d.styles?.transfer?.source === source && d.styles?.transfer?.sourceId)
          .map(d => d.styles.transfer.sourceId),
      );
      mountTransferPreview({
        output, report, originals, targetIds, targetProvenance, esc, previous, showChanges,
        reviewAgain: choices => preview(source, target, true, choices, manualRatio),
        applyManualRatio: (ratio, choices) => preview(source, target, false, choices, ratio),
        confirm: values => {
          if (!signal.aborted && active() && values.length) {
            dialog.close();
            void ctx.apply(report, values, 0, { stayOnChart: true });
          }
        },
      });
    } catch (error) {
      if (signal.aborted || !active()) return;
      showChanges(null, '暂无法换算');
      output.innerHTML = `<p>${esc(error.message || '换算失败')}</p>
        <div class="transfer-manual-ratio">
          <label>手动比率 <input type="number" step="any" min="0.00000001" data-manual-ratio value="${esc(manualRatio ? ratioText(manualRatio) : '1')}" aria-label="手动指定换算比率"></label>
          <button type="button" class="secondary" data-apply-ratio>用手动比率预览</button>
          <button type="button" class="secondary" data-retry>重试</button>
        </div>`;
      output.querySelector('[data-retry]').onclick = () => preview(source, target, ai, previous, manualRatio);
      output.querySelector('[data-apply-ratio]').onclick = () => {
        const val = Number(output.querySelector('[data-manual-ratio]')?.value);
        if (Number.isFinite(val) && val > 0) void preview(source, target, ai, previous, val);
      };
    }
  }
  chooser();
}
