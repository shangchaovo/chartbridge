import { chartMarketLabel } from './related-charts.js';
import { DEFAULT_DRAWING_COLOR } from './drawing-colors.js';
import { rectangleFigureStyles } from './rectangle-overlays.js';
import { isPosition } from './position-risk.js';

const barCount = 32;
const number = new Intl.NumberFormat('zh-CN', { maximumSignificantDigits: 6 });
const intraday = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const day = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });

const HORIZONTAL_TYPES = new Set(['horizontalStraightLine', 'horizontalRayLine', 'horizontalSegment', 'priceLine', 'simpleTag']);
const VERTICAL_TYPES = new Set(['verticalStraightLine', 'verticalRayLine', 'verticalSegment', 'crossLine']);
const BOX_TYPES = new Set(['rect', 'priceRange', 'dateRange', 'datePriceRange', 'fibonacciLine', 'fibTimeZones', 'fixedVolumeProfile', 'regressionChannel']);
const LINE_TYPES = new Set(['segment', 'rayLine', 'straightLine', 'arrowLine', 'infoLine']);
const CHANNEL_TYPES = new Set(['parallelStraightLine', 'priceChannelLine']);
const MARKER_TYPES = new Set(['localNote', 'simpleAnnotation', 'note', 'anchoredVWAP']);

// Reuse the active chart immediately. A short, bounded cache shares remote snapshots across the three transfer menus.
export function thumbnailFeed(api, currentPage) {
  const pages = new Map();
  return (symbol, interval) => {
    const local = currentPage(symbol, interval);
    if (local?.candles?.length) return Promise.resolve(local);
    const key = symbol + '|' + interval, old = pages.get(key);
    if (old && Date.now() - old.at < 60000) return old.request;
    const request = api('/api/candles?' + new URLSearchParams({ symbol, interval, limit: String(barCount) }));
    pages.delete(key); pages.set(key, { at: Date.now(), request });
    if (pages.size > 20) pages.delete(pages.keys().next().value);
    request.catch(() => { if (pages.get(key)?.request === request) pages.delete(key); });
    return request;
  };
}

function pointIndex(bars, stamp) {
  if (stamp <= bars[0].timestamp) return 0;
  const right = bars.findIndex(b => b.timestamp >= stamp);
  if (right < 0) return bars.length - 1;
  if (right === 0) return 0;
  const left = bars[right - 1].timestamp;
  const span = bars[right].timestamp - left;
  return span > 0 ? right - 1 + (stamp - left) / span : right - 1;
}

function rawIndex(bars, stamp) {
  if (bars.length < 2) return 0;
  const step = Math.max(1, (bars.at(-1).timestamp - bars[0].timestamp) / (bars.length - 1));
  if (stamp < bars[0].timestamp) return (stamp - bars[0].timestamp) / step;
  if (stamp > bars.at(-1).timestamp) return bars.length - 1 + (stamp - bars.at(-1).timestamp) / step;
  return pointIndex(bars, stamp);
}

export function thumbnailMark(d, bars, includeOutside = false) {
  if (!bars.length || d.visible === false) return null;
  const points = d.points || [], first = points[0], last = points[1];
  if (!Number.isFinite(first?.value)) return null;
  const start = bars[0].timestamp, end = bars.at(-1).timestamp;

  // Preserve exact geometry contract for rectangles and horizontal tools.
  if (d.name === 'rect' || HORIZONTAL_TYPES.has(d.name)) {
    const rect = d.name === 'rect';
    let from = start, to = end;
    if (rect || d.name === 'horizontalSegment') {
      if (!Number.isFinite(first.timestamp) || !Number.isFinite(last?.timestamp) || !Number.isFinite(last.value)) return null;
      from = Math.min(first.timestamp, last.timestamp); to = Math.max(first.timestamp, last.timestamp);
    } else if (d.name === 'horizontalRayLine' && Number.isFinite(first.timestamp)) {
      if (last?.timestamp < first.timestamp) to = first.timestamp; else from = first.timestamp;
    } else if ((d.name === 'priceLine' || d.name === 'simpleTag') && Number.isFinite(first.timestamp)) {
      from = first.timestamp;
    }
    if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
    if (to < start || from > end) return includeOutside ? { outside: true } : null;
    return { rect, left: pointIndex(bars, from), right: pointIndex(bars, to), a: first.value, b: rect ? last.value : first.value };
  }

  const valid = points.filter(p => Number.isFinite(p?.timestamp) && Number.isFinite(p?.value));
  if (!valid.length) return null;
  const minT = Math.min(...valid.map(p => p.timestamp)), maxT = Math.max(...valid.map(p => p.timestamp));
  const minV = Math.min(...valid.map(p => p.value)), maxV = Math.max(...valid.map(p => p.value));

  // Positions: 3 points [entry, stop, target].
  if (isPosition(d.name) && valid.length >= 3) {
    if (maxT < start || minT > end) return includeOutside ? { outside: true } : null;
    return {
      kind: 'position',
      left: pointIndex(bars, minT),
      right: pointIndex(bars, maxT),
      entry: valid[0].value,
      stop: valid[1].value,
      target: valid[2].value,
      a: minV,
      b: maxV,
    };
  }

  // Vertical & cross lines.
  if (VERTICAL_TYPES.has(d.name)) {
    if (maxT < start || minT > end) return includeOutside ? { outside: true } : null;
    return {
      kind: d.name === 'crossLine' ? 'cross' : 'vertical',
      x: pointIndex(bars, valid[0].timestamp),
      a: valid[0].value,
      b: valid[0].value,
    };
  }

  // Single-point notes / markers.
  if (MARKER_TYPES.has(d.name) || valid.length === 1) {
    if (valid[0].timestamp < start || valid[0].timestamp > end) return includeOutside ? { outside: true } : null;
    return { kind: 'marker', x: pointIndex(bars, valid[0].timestamp), a: valid[0].value, b: valid[0].value };
  }

  // Trendlines / rays / extended lines / arrows / infoLine.
  if (LINE_TYPES.has(d.name) && valid.length >= 2) {
    const extendLeft = d.name === 'straightLine';
    const extendRight = d.name === 'straightLine' || d.name === 'rayLine';
    const x0 = rawIndex(bars, valid[0].timestamp), x1 = rawIndex(bars, valid[1].timestamp);
    const rayGoesRight = x1 >= x0;
    const reachesWindow =
      !(maxT < start || minT > end) ||
      (extendRight && ((rayGoesRight && valid[0].timestamp <= end) || (!rayGoesRight && valid[0].timestamp >= start))) ||
      (extendLeft && true);
    if (!reachesWindow) return includeOutside ? { outside: true } : null;
    return {
      kind: 'line',
      x0, y0: valid[0].value,
      x1, y1: valid[1].value,
      extendLeft,
      extendRight,
      a: minV,
      b: maxV,
    };
  }

  // Channels (3-point or 6-point expanded).
  if (CHANNEL_TYPES.has(d.name) && valid.length >= 3) {
    if (maxT < start || minT > end) return includeOutside ? { outside: true } : null;
    const baseA = valid[0], baseB = valid[1];
    const oppA = valid.length >= 6 ? valid[2] : valid[2];
    const oppB = valid.length >= 6 ? valid[3] : {
      timestamp: baseB.timestamp + (oppA.timestamp - baseA.timestamp),
      value: baseB.value + (oppA.value - baseA.value),
    };
    return {
      kind: 'channel',
      rails: [
        [rawIndex(bars, baseA.timestamp), baseA.value, rawIndex(bars, baseB.timestamp), baseB.value],
        [rawIndex(bars, oppA.timestamp), oppA.value, rawIndex(bars, oppB.timestamp), oppB.value],
      ],
      a: minV,
      b: maxV,
    };
  }

  // Box-like ranges / fibs / volume profile / regression.
  if (BOX_TYPES.has(d.name) && valid.length >= 2) {
    if (maxT < start || minT > end) return includeOutside ? { outside: true } : null;
    return {
      rect: true,
      left: pointIndex(bars, minT),
      right: pointIndex(bars, maxT),
      a: valid[0].value,
      b: valid[1].value,
    };
  }

  // Multi-point shapes, fib extension, curves, paths, polylines, freehand.
  if (maxT < start || minT > end) return includeOutside ? { outside: true } : null;
  const step = Math.max(1, Math.floor(valid.length / 48));
  const sampled = [];
  for (let i = 0; i < valid.length; i += step) sampled.push(valid[i]);
  if (sampled.at(-1) !== valid.at(-1)) sampled.push(valid.at(-1));
  return {
    kind: 'polyline',
    pts: sampled.map(p => ({ x: rawIndex(bars, p.timestamp), y: p.value })),
    closed: d.name === 'localTriangle' || d.name === 'localCircle' || d.name === 'localEllipse' || Boolean(d.extendData?.closed),
    a: minV,
    b: maxV,
  };
}

export function thumbnailInk(drawing) {
  if (drawing.name === 'rect') {
    const { borderColor, color, borderSize } = rectangleFigureStyles(drawing.styles);
    return { stroke: borderColor, fill: color, size: borderSize };
  }
  if (isPosition(drawing.name)) {
    const ext = drawing.extendData || {};
    const targetColor = ext.targetColor || '#089981';
    const stopColor = ext.stopColor || '#f23645';
    return { stroke: ext.lineColor || targetColor, fill: `${targetColor}33`, targetColor, stopColor, size: ext.lineWidth || 1 };
  }
  const line = drawing.styles?.line;
  const text = drawing.styles?.text;
  const stroke = line?.color || text?.color || DEFAULT_DRAWING_COLOR;
  const fill = drawing.styles?.rect?.color || drawing.styles?.polygon?.color || (BOX_TYPES.has(drawing.name) ? `${stroke}1f` : undefined);
  return { stroke, ...(fill ? { fill } : {}), size: line?.size || 1 };
}

function paint(canvas, bars, marks) {
  const { width: w, height: h } = canvas.getBoundingClientRect();
  if (!w || !h || !bars.length) return;
  const dpr = window.devicePixelRatio || 1;
  const pixelWidth = Math.max(1, Math.round(w * dpr)), pixelHeight = Math.max(1, Math.round(h * dpr));
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  const ctx = canvas.getContext('2d'), pad = 5, step = (w - pad * 2) / bars.length;
  ctx.setTransform(pixelWidth / w, 0, 0, pixelHeight / h, 0, 0);
  const css = getComputedStyle(canvas);
  const color = name => css.getPropertyValue(name).trim();
  let low = Math.min(...bars.map(b => b.low)), high = Math.max(...bars.map(b => b.high));
  for (const { geometry: m } of marks) { low = Math.min(low, m.a, m.b); high = Math.max(high, m.a, m.b); }
  const range = high - low || Math.max(Math.abs(high) * 0.01, 0.000001);
  const y = v => high === low ? h / 2 : pad + (high - v) / range * (h - 2 * pad);
  const x = i => pad + (i + 0.5) * step;
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = color('--line'); ctx.lineWidth = 1;
  for (const row of [h / 3, h * 2 / 3]) { ctx.beginPath(); ctx.moveTo(0, row); ctx.lineTo(w, row); ctx.stroke(); }
  bars.forEach((bar, i) => {
    ctx.fillStyle = ctx.strokeStyle = color(bar.close >= bar.open ? '--up' : '--down'); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x(i), y(bar.high)); ctx.lineTo(x(i), y(bar.low)); ctx.stroke();
    ctx.fillRect(x(i) - step * 0.31, Math.min(y(bar.open), y(bar.close)), step * 0.62, Math.max(1, Math.abs(y(bar.close) - y(bar.open))));
  });
  for (const { geometry: m, ink, pending } of marks) {
    ctx.strokeStyle = ink.stroke;
    ctx.lineWidth = Math.max(1.5, 1.25 / dpr, Math.min(2.5, ink.size));
    ctx.setLineDash(pending ? [4, 3] : []);
    if (m.kind === 'position') {
      const left = x(m.left), right = Math.max(x(m.right), left + 6);
      const yE = y(m.entry), yT = y(m.target), yS = y(m.stop);
      ctx.fillStyle = (ink.targetColor || '#089981') + '33';
      ctx.fillRect(left, Math.min(yE, yT), right - left, Math.max(2, Math.abs(yE - yT)));
      ctx.fillStyle = (ink.stopColor || '#f23645') + '33';
      ctx.fillRect(left, Math.min(yE, yS), right - left, Math.max(2, Math.abs(yE - yS)));
      ctx.beginPath(); ctx.moveTo(left, yE); ctx.lineTo(right, yE); ctx.stroke();
    } else if (m.kind === 'line') {
      let ax = x(m.x0), ay = y(m.y0), bx = x(m.x1), by = y(m.y1);
      const dx = bx - ax, dy = by - ay;
      if (Math.abs(dx) > 1e-4) {
        if (m.extendLeft) {
          const tx = dx > 0 ? 0 : w;
          ay = ay + (tx - ax) * (dy / dx); ax = tx;
        }
        if (m.extendRight) {
          const tx = dx > 0 ? w : 0;
          by = by + (tx - bx) * (dy / dx); bx = tx;
        }
      }
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    } else if (m.kind === 'channel') {
      for (const [rx0, ry0, rx1, ry1] of m.rails) {
        ctx.beginPath(); ctx.moveTo(x(rx0), y(ry0)); ctx.lineTo(x(rx1), y(ry1)); ctx.stroke();
      }
    } else if (m.kind === 'polyline') {
      if (m.pts.length) {
        ctx.beginPath();
        ctx.moveTo(x(m.pts[0].x), y(m.pts[0].y));
        for (let i = 1; i < m.pts.length; i++) ctx.lineTo(x(m.pts[i].x), y(m.pts[i].y));
        if (m.closed) ctx.closePath();
        ctx.stroke();
      }
    } else if (m.kind === 'vertical' || m.kind === 'cross') {
      const vx = x(m.x);
      ctx.beginPath(); ctx.moveTo(vx, pad); ctx.lineTo(vx, h - pad); ctx.stroke();
      if (m.kind === 'cross') {
        const vy = y(m.a);
        ctx.beginPath(); ctx.moveTo(pad, vy); ctx.lineTo(w - pad, vy); ctx.stroke();
      }
    } else if (m.kind === 'marker') {
      const mx = x(m.x), my = y(m.a);
      ctx.fillStyle = ink.stroke;
      ctx.beginPath(); ctx.arc(mx, my, 3, 0, Math.PI * 2); ctx.fill();
    } else if (m.rect) {
      const left = x(m.left), right = x(m.right), a = y(m.a), b = y(m.b);
      const width = Math.max(right - left, 6), height = Math.max(Math.abs(a - b), 5);
      const x0 = (left + right - width) / 2, y0 = (a + b - height) / 2;
      ctx.fillStyle = ink.fill || `${ink.stroke}1f`; ctx.fillRect(x0, y0, width, height); ctx.strokeRect(x0, y0, width, height);
    } else {
      const left = x(m.left), right = x(m.right), a = y(m.a);
      ctx.beginPath(); ctx.moveTo(left, a); ctx.lineTo(Math.max(right, left + 4), a); ctx.stroke();
    }
  }
  ctx.setLineDash([]);
}

function showOutsideMarks(el, marks) {
  el.hidden = !marks.length;
  el.replaceChildren();
  if (!marks.length) return;
  el.append(document.createTextNode(`${marks.length} 项在窗外`));
  const seen = new Set();
  for (const { ink, pending } of marks) {
    const key = JSON.stringify([ink.stroke, ink.fill, pending]);
    if (seen.has(key)) continue;
    seen.add(key);
    const swatch = document.createElement('i');
    swatch.className = ink.fill ? 'transfer-swatch' : 'transfer-line-swatch';
    swatch.style.borderColor = ink.stroke;
    if (ink.fill) swatch.style.backgroundColor = ink.fill;
    if (pending) swatch.style[ink.fill ? 'borderStyle' : 'borderTopStyle'] = 'dashed';
    swatch.title = (pending ? '待添加' : '已有') + (ink.fill ? '区域图形' : '线条标注') + ' · ' + ink.stroke;
    el.append(swatch);
  }
}

export function mountChartPair(host, { source, target, interval, loadPage, esc, onChange, onSwap, signal }) {
  const card = (side, { item }) => {
    const role = side === 'from' ? '来源' : '目标';
    const title = `<small>${role} · ${esc(chartMarketLabel(item))}</small><strong>${esc(item.symbol)}</strong>`;
    return `<section class="transfer-mini" data-mini="${side}" data-symbol="${esc(item.symbol)}">
      ${onChange ? `<button type="button" class="transfer-endpoint" data-change="${side}" title="更换${role}图">${title}</button>` : `<div class="transfer-mini-title">${title}</div>`}
      <div class="transfer-mini-plot"><canvas width="320" height="118" aria-label="${esc(item.symbol)} ${esc(interval)} K 线" role="img"></canvas><span data-mini-status>载入行情…</span></div>
      <small data-mini-quote></small><small data-mini-count></small><small data-mini-outside hidden></small></section>`;
  };
  host.innerHTML = `<div class="transfer-chart-pair">${card('from', source)}<div class="transfer-mini-direction"><span aria-label="从来源复制到目标">→</span>
    ${onSwap ? '<button type="button" data-swap title="互换来源和目标" aria-label="互换来源和目标">⇄</button>' : ''}</div>${card('to', target)}</div>
    <div class="transfer-mini-legend"><span>已有标注</span><span data-pending-key hidden>预计新增</span><small>${esc(interval.toUpperCase())} · 近 ${barCount} 根</small></div>`;
  if (onChange) host.querySelectorAll('[data-change]').forEach(b => b.onclick = () => onChange(b.dataset.change));
  if (onSwap) host.querySelector('[data-swap]').onclick = onSwap;
  const legend = host.querySelector('[data-pending-key]');
  let pending = null, pendingLabel = '';
  const cards = [source, target].map((model, i) => {
    const el = host.querySelector(i ? '[data-mini="to"]' : '[data-mini="from"]'), canvas = el.querySelector('canvas'), status = el.querySelector('[data-mini-status]');
    let bars = [], visible = [];
    const redraw = () => paint(canvas, bars, visible);
    const observer = new ResizeObserver(redraw);
    observer.observe(canvas, { box: 'devicePixelContentBoxSize' in ResizeObserverEntry.prototype ? 'device-pixel-content-box' : 'content-box' });
    signal.addEventListener('abort', () => observer.disconnect(), { once: true });
    const update = () => {
      const added = i && pending ? pending : [];
      const countLabel = el.querySelector('[data-mini-count]');
      countLabel.textContent = `已有 ${model.drawings.length}` + (i ? (pending !== null ? ` · 待添加 ${pending.length}` : pendingLabel) : '');
      if (bars.length) {
        visible = [];
        const outside = [];
        let hidden = 0, count = 0;
        for (const [drawings, isPending] of [[model.drawings, false], [added, true]]) {
          for (const d of drawings) {
            if (d.visible === false) { hidden++; continue; }
            const geometry = thumbnailMark(d, bars, true);
            if (!geometry) continue;
            const mark = { geometry, ink: thumbnailInk(d), pending: isPending };
            if (geometry.outside) outside.push(mark);
            else { visible.push(mark); if (isPending) count++; }
          }
        }
        redraw();
        showOutsideMarks(el.querySelector('[data-mini-outside]'), outside);
        if (hidden) countLabel.textContent += ` · ${hidden} 项隐藏`;
        canvas.title = `${bars.length} 根 K 线（北京时间），${day.format(bars[0].timestamp)} — ${day.format(bars.at(-1).timestamp)}` +
          (added.length ? `。预计新增 ${added.length} 个，其中 ${count} 个在此窗口可见。` : '');
        canvas.setAttribute('aria-label', model.item.symbol + ' ' + canvas.title);
      }
    };
    update();
    Promise.resolve().then(() => loadPage(model.item.symbol, interval)).then(page => {
      if (signal.aborted || !el.isConnected) return;
      bars = page.candles.slice(-barCount).filter(b => [b.timestamp, b.open, b.high, b.low, b.close].every(Number.isFinite));
      if (!bars.length) { status.textContent = '暂无 K 线'; return; }
      status.hidden = true;
      const last = bars.at(-1), formatted = (/[dw]$/.test(interval) ? day : intraday).format(last.timestamp);
      const quote = el.querySelector('[data-mini-quote]');
      const state = page.meta?.cache === 'stale' ? ' · 离线缓存' : last.closed === false ? ' · 未收盘' : '';
      const currency = page.meta?.currency || model.item.currency;
      quote.textContent = number.format(last.close) + (currency ? ' ' + currency : '') + ' · ' + formatted + state;
      quote.title = '末根 K 线价格和开盘时间（北京时间）' + (last.closed === true ? ' · 已收盘' : state);
      el.dataset.bars = String(bars.length); update();
    }).catch(() => { if (el.isConnected) status.textContent = '行情暂不可用'; });
    return update;
  });
  return (shapes, message = '') => {
    pending = shapes; pendingLabel = message ? ' · ' + message : '';
    legend.hidden = !pending?.length; cards[1]();
  };
}
