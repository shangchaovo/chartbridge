import {
  withDrawingLineLabel,
  pointsSpan,
  lineHitRibbonFigure,
  collapsedDotFigure,
  minimumSpanSegment,
  thinRectBorderFigures,
  clipSegmentToBounds,
  clipRayToBounds,
  clipInfiniteLineToBounds,
} from './drawing-labels.js';
import { resolvePointBarIndex } from './drawing-state.js';

export function rangeMeasurement(points, context) {
  if (!Array.isArray(points) || points.length < 2 || !points.every(point => Number.isFinite(point?.value))) return null;
  const [start, end] = points, change = end.value - start.value;
  const ctx = Array.isArray(context) ? { candles: context } : (context || {});
  const startIdx = resolvePointBarIndex(start, ctx);
  const endIdx = resolvePointBarIndex(end, ctx);
  return {
    change,
    percent: start.value === 0 ? null : change / Math.abs(start.value) * 100,
    bars: Number.isFinite(startIdx) && Number.isFinite(endIdx) ? Math.round(Math.abs(endIdx - startIdx)) : null,
    elapsed: Number.isFinite(start.timestamp) && Number.isFinite(end.timestamp) ? Math.abs(end.timestamp - start.timestamp) : null,
  };
}

const line = (coordinates, styles = {}) => ({ type: 'line', attrs: { coordinates }, styles });
const colorOf = overlay => overlay?.styles?.line?.color || '#2962ff';
const sizeOf = overlay => overlay?.styles?.line?.size || 1;

// Parallel-channel figures shared by both channel tools, matching TradingView's
// Parallel Channel: three clicks draw it (base start, base end, width), then it
// becomes a six-handle parallelogram band.
//
// Data model: overlay.points holds SIX entries.
//   0 topStart  1 topEnd  2 bottomStart  3 bottomEnd  4 topWidth  5 bottomWidth
// Interaction contract (TradingView semantics):
//   · Width grips (4,5 — the two middle points on the top/bottom edges):
//     BOTH only adjust the WIDTH. A grip translates its own edge vertically
//     through the pointer; the far edge stays frozen. Width changes, shape
//     (slope + x-span) never does.
//   · Body drag (the filled band, not a handle): moves the WHOLE band — both
//     edges translate together, shape and width untouched. The four corners
//     follow along ("其他的就是跟随没有移动" — corners are passengers here).
//   · Corner handles (0-3): each drags its own corner; the band re-projects
//     so top/bottom stay parallel, x-span and width preserved.
// Everything re-projects through the canonical (topStart, topEnd, width)
// triple, so the parallelogram invariant is mathematical, not behavioral.
// Drift-proofing: all deltas come from a drag-start snapshot; every frame is
// idempotent even though klinecharts scratches the dragged point first.
export function isChannelOverlay(name) {
  return name === 'parallelStraightLine' || name === 'priceChannelLine';
}

function midpointTimestamp(ts, te, axis) {
  if (axis && typeof axis.indexAt === 'function' && typeof axis.timeAt === 'function' && Number.isFinite(ts.timestamp) && Number.isFinite(te.timestamp)) {
    const i0 = axis.indexAt(ts.timestamp), i1 = axis.indexAt(te.timestamp);
    if (Number.isFinite(i0) && Number.isFinite(i1)) {
      const mid = axis.timeAt((i0 + i1) / 2);
      if (Number.isFinite(mid)) return mid;
    }
  }
  return (ts.timestamp + te.timestamp) / 2;
}

export function expandChannelPoints(overlay, axis) {
  if (!isChannelOverlay(overlay.name) || overlay.points.length !== 3) return false;
  const [ts, te, w] = overlay.points;
  let k, dxW;
  if (axis && typeof axis.indexAt === 'function' && [ts.timestamp, te.timestamp, w.timestamp].every(Number.isFinite)) {
    const iTs = axis.indexAt(ts.timestamp), iTe = axis.indexAt(te.timestamp), iW = axis.indexAt(w.timestamp);
    k = (te.value - ts.value) / ((iTe - iTs) || 1e-9);
    dxW = iW - iTs;
  } else {
    k = (te.value - ts.value) / ((te.timestamp - ts.timestamp) || 1e-9);
    dxW = w.timestamp - ts.timestamp;
  }
  const off = w.value - (ts.value + k * dxW);
  const bs = { timestamp: ts.timestamp, value: ts.value + off };
  const be = { timestamp: te.timestamp, value: te.value + off };
  const midT = midpointTimestamp(ts, te, axis);
  overlay.points = [
    ts, te, bs, be,
    { timestamp: midT, value: (ts.value + te.value) / 2 },
    { timestamp: midT, value: (bs.value + be.value) / 2 },
  ];
  return true;
}

function projectBand(ts, te, width, axis) {
  const bs = { timestamp: ts.timestamp, value: ts.value + width };
  const be = { timestamp: te.timestamp, value: te.value + width };
  const midT = midpointTimestamp(ts, te, axis);
  return [
    ts, te, bs, be,
    { timestamp: midT, value: (ts.value + te.value) / 2 },
    { timestamp: midT, value: (bs.value + be.value) / 2 },
  ];
}

export function channelDragSnapshot(overlay, { axis, bodyPoint } = {}) {
  if (!isChannelOverlay(overlay?.name) || overlay.points?.length !== 6) return null;
  const snapshot = structuredClone(overlay.points.map(p => ({ timestamp: p.timestamp, value: p.value })));
  if (axis && typeof axis.indexAt === 'function' && typeof axis.timeAt === 'function') {
    snapshot.axis = axis;
    snapshot.indices = snapshot.map(p => (Number.isFinite(p.timestamp) ? axis.indexAt(p.timestamp) : null));
  }
  if (bodyPoint) {
    if (Number.isFinite(bodyPoint.timestamp)) snapshot.bodyTime = bodyPoint.timestamp;
    if (Number.isFinite(bodyPoint.value)) snapshot.bodyValue = bodyPoint.value;
    if (Number.isFinite(bodyPoint.dataIndex)) {
      snapshot.bodyIndex = bodyPoint.dataIndex;
    } else if (snapshot.axis && Number.isFinite(bodyPoint.timestamp)) {
      const idx = snapshot.axis.indexAt(bodyPoint.timestamp);
      if (Number.isFinite(idx)) snapshot.bodyIndex = idx;
    }
  }
  return snapshot;
}

// Apply one drag frame. `i` is the grip index (0-5), or -1 for a body drag of
// the whole band. `p` is the pointer in data coordinates.
// Passing `axis` (a `drawingTimeAxis`) shifts body drags by bar-index delta so
// equity channels never warp across weekends or overnight session gaps.
export function channelApplyDrag({ snapshot, points, performPointIndex: i, performPoint: p, axis }) {
  if (!snapshot || snapshot.length !== 6 || !p) return false;
  const s = snapshot, width = s[2].value - s[0].value;
  const activeAxis = (axis && typeof axis.indexAt === 'function' && typeof axis.timeAt === 'function')
    ? axis
    : (s.axis && typeof s.axis.indexAt === 'function' && typeof s.axis.timeAt === 'function' ? s.axis : null);
  if (i === 4) {
    // 鼠标起点是边的中点，用中点差值避免按下时跳位。
    const delta = p.value - s[4].value;
    const ts = { ...s[0], value: s[0].value + delta }, te = { ...s[1], value: s[1].value + delta };
    const next = projectBand(ts, te, s[2].value - ts.value, activeAxis);
    for (let j = 0; j < 6; j++) points[j] = next[j];
    return true;
  }
  if (i === 5) {
    const delta = p.value - s[5].value;
    const bs = { ...s[2], value: s[2].value + delta };
    const next = projectBand({ ...s[0] }, { ...s[1] }, bs.value - s[0].value, activeAxis);
    for (let j = 0; j < 6; j++) points[j] = next[j];
    return true;
  }
  if (i === -1) {
    // Body drag: translate the WHOLE band by the pointer's delta from the
    // snapshot's body grab position. Corners and grips all follow.
    if (!Number.isFinite(s.bodyValue) || !Number.isFinite(p.value)) return false;
    const dv = p.value - s.bodyValue;
    if (activeAxis) {
      const bodyIdx = Number.isFinite(s.bodyIndex)
        ? s.bodyIndex
        : (Number.isFinite(s.bodyTime) ? activeAxis.indexAt(s.bodyTime) : null);
      const pointerIdx = Number.isFinite(p.timestamp)
        ? activeAxis.indexAt(p.timestamp)
        : (Number.isFinite(p.dataIndex) ? p.dataIndex : null);
      const startI0 = Number.isFinite(s.indices?.[0]) ? s.indices[0] : (Number.isFinite(s[0].timestamp) ? activeAxis.indexAt(s[0].timestamp) : null);
      const startI1 = Number.isFinite(s.indices?.[1]) ? s.indices[1] : (Number.isFinite(s[1].timestamp) ? activeAxis.indexAt(s[1].timestamp) : null);
      if ([bodyIdx, pointerIdx, startI0, startI1].every(Number.isFinite)) {
        const di = pointerIdx - bodyIdx;
        const t0 = activeAxis.timeAt(startI0 + di), t1 = activeAxis.timeAt(startI1 + di);
        if (Number.isFinite(t0) && Number.isFinite(t1)) {
          const ts = { timestamp: t0, value: s[0].value + dv };
          const te = { timestamp: t1, value: s[1].value + dv };
          const next = projectBand(ts, te, width, activeAxis);
          for (let j = 0; j < 6; j++) points[j] = next[j];
          return true;
        }
      }
    }
    if (!Number.isFinite(s.bodyTime) || !Number.isFinite(p.timestamp)) return false;
    const dt = p.timestamp - s.bodyTime;
    const ts = { timestamp: s[0].timestamp + dt, value: s[0].value + dv };
    const te = { timestamp: s[1].timestamp + dt, value: s[1].value + dv };
    const next = projectBand(ts, te, width, activeAxis);
    for (let j = 0; j < 6; j++) points[j] = next[j];
    return true;
  }
  if (i >= 0 && i <= 3) {
    // Corner drag: the corner rides the pointer; the band re-projects with
    // the same width, the far endpoint of the edge keeps its snapshot x.
    if (i <= 1) {
      const ts = i === 0 ? { timestamp: p.timestamp, value: p.value } : { ...s[0] };
      const te = i === 1 ? { timestamp: p.timestamp, value: p.value } : { ...s[1] };
      if (i === 0) te.timestamp = s[1].timestamp; else ts.timestamp = s[0].timestamp;
      const next = projectBand(ts, te, width, activeAxis);
      for (let j = 0; j < 6; j++) points[j] = next[j];
    } else {
      const bs = i === 2 ? { timestamp: p.timestamp, value: p.value } : { ...s[2] };
      const be = i === 3 ? { timestamp: p.timestamp, value: p.value } : { ...s[3] };
      if (i === 2) be.timestamp = s[3].timestamp; else bs.timestamp = s[2].timestamp;
      const ts = { timestamp: bs.timestamp, value: bs.value - width };
      const te = { timestamp: be.timestamp, value: be.value - width };
      const next = projectBand(ts, te, width, activeAxis);
      for (let j = 0; j < 6; j++) points[j] = next[j];
    }
    return true;
  }
  return false;
}

function clipLargeSegment(a, b, bounding) {
  if (!bounding || !Number.isFinite(bounding.width) || !Number.isFinite(bounding.height)) return [a, b];
  const pad = 2000;
  if (a.x >= -pad && a.x <= bounding.width + pad && a.y >= -pad && a.y <= bounding.height + pad &&
      b.x >= -pad && b.x <= bounding.width + pad && b.y >= -pad && b.y <= bounding.height + pad) {
    return [a, b];
  }
  return clipSegmentToBounds(a, b, bounding, 200);
}

function channelFigures({ coordinates, overlay, bounding }) {
  if (coordinates.length < 2) return [];
  const color = colorOf(overlay), size = sizeOf(overlay), lineStyle = overlay.styles?.line?.style || 'solid', fill = `${color}33`;
  if (coordinates.length < 3) {
    const [a, b] = coordinates;
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const seg = dist < 2 ? minimumSpanSegment(a, b, 2) : (clipLargeSegment(a, b, bounding) || [a, b]);
    const figures = [line(seg, { color, size, style: lineStyle })];
    if (dist < 2) figures.push(collapsedDotFigure((a.x + b.x) / 2, (a.y + b.y) / 2, color, size));
    return figures;
  }
  if (coordinates.length < 6) {
    const [a, b, c] = coordinates, dx = b.x - a.x;
    if (Math.abs(dx) < 1e-6) {
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      const figures = [line(dist < 2 ? minimumSpanSegment(a, b, 2) : [a, b], { color, size, style: lineStyle })];
      if (dist < 2) figures.push(collapsedDotFigure((a.x + b.x) / 2, (a.y + b.y) / 2, color, size));
      return figures;
    }
    const k = (b.y - a.y) / dx, yAt = x => a.y + k * (x - a.x), oy = c.y - yAt(c.x);
    const p1 = { x: a.x, y: a.y + oy }, p2 = { x: b.x, y: b.y + oy };
    const figures = [
      line(clipLargeSegment(a, b, bounding) || [a, b], { color, size, style: lineStyle }),
      line(clipLargeSegment(p1, p2, bounding) || [p1, p2], { color, size, style: lineStyle }),
    ];
    const span = pointsSpan([a, b, p1, p2]);
    if (span && span.width < 2 && span.height < 2) figures.push(collapsedDotFigure(span.cx, span.cy, color, size));
    return figures;
  }
  const [ts, te, bs, be] = coordinates;
  const middleStart = { x: (ts.x + bs.x) / 2, y: (ts.y + bs.y) / 2 };
  const middleEnd = { x: (te.x + be.x) / 2, y: (te.y + be.y) / 2 };
  const topSeg = clipLargeSegment(ts, te, bounding);
  const botSeg = clipLargeSegment(bs, be, bounding);
  const midSeg = clipLargeSegment(middleStart, middleEnd, bounding);
  const figures = [
    // The body carries a figure key so the click/press handler can tell a
    // band drag from a handle drag; klinecharts maps hits on this polygon to
    // figureType Other (not a point), which main.js relays as body drag.
    { type: 'polygon', attrs: { coordinates: [ts, te, be, bs] }, styles: { style: 'fill', color: fill }, key: 'channel-body' },
  ];
  if (topSeg) figures.push(line(topSeg, { color, size, style: lineStyle }));
  if (botSeg) figures.push(line(botSeg, { color, size, style: lineStyle }));
  if (midSeg) figures.push(line(midSeg, { color: `${color}88`, size: 1, style: 'dashed' }));
  const topLen = Math.hypot(te.x - ts.x, te.y - ts.y);
  const botLen = Math.hypot(be.x - bs.x, be.y - bs.y);
  if (topLen < 2 && botLen < 2) {
    const span = pointsSpan([ts, te, bs, be]);
    if (span) {
      if (span.height >= 2) {
        figures.push({ ...line([{ x: span.cx, y: span.minY }, { x: span.cx, y: span.maxY }], { color, size: Math.max(size, 2), style: lineStyle }), ignoreEvent: true });
      } else {
        figures.push(collapsedDotFigure(span.cx, span.cy, color, size, { minRadius: 2.5 }));
      }
    }
  }
  return figures;
}

const channelOverlay = name => ({
  name,
  totalStep: 4,
  needDefaultPointFigure: true,
  createPointFigures: args => channelFigures(args),
});

function resolveDirectionFromPoints(args) {
  const points = args?.overlay?.points;
  if (!Array.isArray(points) || points.length < 2) return null;
  const [p0, p1] = points;
  const i0 = resolvePointBarIndex(p0, args), i1 = resolvePointBarIndex(p1, args);
  if (Number.isFinite(i0) && Number.isFinite(i1) && i0 !== i1) return i1 - i0;
  if (Number.isFinite(p0?.timestamp) && Number.isFinite(p1?.timestamp) && p0.timestamp !== p1.timestamp) {
    return Math.sign(p1.timestamp - p0.timestamp);
  }
  if (Number.isFinite(p0?.dataIndex) && Number.isFinite(p1?.dataIndex) && p0.dataIndex !== p1.dataIndex) {
    return p1.dataIndex - p0.dataIndex;
  }
  return null;
}

function resilientSegmentFigures(args, horizontal = false) {
  const { coordinates, overlay, bounding } = args;
  if (!Array.isArray(coordinates) || coordinates.length < 2) return [];
  const a = coordinates[0];
  const b = horizontal ? { x: coordinates[1].x, y: a.y } : coordinates[1];
  if (![a?.x, a?.y, b?.x, b?.y].every(Number.isFinite)) return [];
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  if (dist < 2) {
    const dir = resolveDirectionFromPoints(args) || 1;
    const expanded = minimumSpanSegment(a, b, 2, dir, 0);
    return [
      { type: 'line', attrs: { coordinates: expanded } },
      collapsedDotFigure((a.x + b.x) / 2, (a.y + b.y) / 2, colorOf(overlay), sizeOf(overlay)),
    ];
  }
  const clipped = clipLargeSegment(a, b, bounding);
  if (!clipped) return [];
  return [{ type: 'line', attrs: { coordinates: clipped } }];
}

function resilientHorizontalRayFigures(args) {
  const { coordinates, overlay, bounding } = args;
  if (!Array.isArray(coordinates) || !coordinates.length) return [];
  const a = coordinates[0];
  if (!Number.isFinite(a?.x) || !Number.isFinite(a?.y)) return [];
  const pointDir = resolveDirectionFromPoints(args);
  let dir;
  if (pointDir !== null) {
    dir = pointDir > 0 ? 1 : -1;
  } else if (coordinates.length >= 2 && Number.isFinite(coordinates[1]?.x) && coordinates[1].x !== a.x) {
    dir = coordinates[1].x > a.x ? 1 : -1;
  } else {
    dir = coordinates.length >= 2 ? 1 : -1;
  }
  const width = bounding?.width;
  if (!Number.isFinite(width) || width <= 0) {
    return [{ type: 'line', attrs: { coordinates: [a, { x: dir > 0 ? a.x + 100 : 0, y: a.y }] } }];
  }
  const endX = dir > 0 ? width : 0;
  let startX = a.x;
  if (dir > 0) {
    if (startX > width) return [];
    if (startX < 0) startX = 0;
  } else {
    if (startX < 0) return [];
    if (startX > width) startX = width;
  }
  if (Math.abs(endX - startX) < 2) {
    const seg = minimumSpanSegment({ x: startX, y: a.y }, { x: endX, y: a.y }, 2, dir, 0);
    return [
      { type: 'line', attrs: { coordinates: seg } },
      collapsedDotFigure(startX, a.y, colorOf(overlay), sizeOf(overlay)),
    ];
  }
  return [{ type: 'line', attrs: { coordinates: [{ x: startX, y: a.y }, { x: endX, y: a.y }] } }];
}

function resilientRayOrLineFigures(args, infinite) {
  const { coordinates, overlay, bounding, barSpace } = args;
  if (!Array.isArray(coordinates) || coordinates.length < 2) return [];
  const [a, b] = coordinates;
  if (![a?.x, a?.y, b?.x, b?.y].every(Number.isFinite)) return [];
  let dx = b.x - a.x, dy = b.y - a.y;
  // Recover true sub-pixel horizontal delta when floored coordinates collapse x0 === x1.
  if (Math.abs(dx) < 1e-6) {
    const pointDelta = resolveDirectionFromPoints(args);
    if (pointDelta !== null && pointDelta !== 0) {
      const barW = Number.isFinite(barSpace?.bar) && barSpace.bar > 0 ? barSpace.bar : 1;
      dx = pointDelta * barW;
    }
  }
  if (Math.abs(dx) < 1e-12 && Math.abs(dy) < 1e-12) {
    const seg = minimumSpanSegment(a, b, 2, 1, 0);
    return [
      { type: 'line', attrs: { coordinates: seg } },
      collapsedDotFigure(a.x, a.y, colorOf(overlay), sizeOf(overlay)),
    ];
  }
  const clipped = infinite ? clipInfiniteLineToBounds(a, dx, dy, bounding) : clipRayToBounds(a, dx, dy, bounding);
  if (!clipped) return [];
  const len = Math.hypot(clipped[1].x - clipped[0].x, clipped[1].y - clipped[0].y);
  if (len < 2) {
    return [
      { type: 'line', attrs: { coordinates: minimumSpanSegment(clipped[0], clipped[1], 2, dx, dy) } },
      collapsedDotFigure(clipped[0].x, clipped[0].y, colorOf(overlay), sizeOf(overlay)),
    ];
  }
  return [{ type: 'line', attrs: { coordinates: clipped } }];
}

function withLineRibbon(figures) {
  const firstLine = figures.find(f => f.type === 'line')?.attrs?.coordinates;
  if (Array.isArray(firstLine) && firstLine.length === 2) {
    const ribbon = lineHitRibbonFigure(firstLine[0], firstLine[1], 6);
    if (ribbon) return [...figures, ribbon];
  }
  return figures;
}

function resilientFibonacciLineFigures(args) {
  const { coordinates, overlay, bounding, precision, yAxis } = args;
  if (!Array.isArray(coordinates) || !coordinates.length) return [];
  const points = overlay?.points || [];
  const color = colorOf(overlay), size = sizeOf(overlay);
  const hasW = Number.isFinite(bounding?.width) && bounding.width > 0;
  const hasH = Number.isFinite(bounding?.height) && bounding.height > 0;
  if (coordinates.length < 2 || !Number.isFinite(points[0]?.value) || !Number.isFinite(points[1]?.value)) {
    if (hasW && (coordinates[0].x < -2 || coordinates[0].x > bounding.width + 2)) return [];
    return [collapsedDotFigure(coordinates[0].x, coordinates[0].y, color, size)];
  }
  const [a, b] = coordinates;
  const rawLeft = Math.min(a.x, b.x), rawRight = Math.max(a.x, b.x);
  const minRight = Math.max(rawRight, rawLeft + 40);
  if (hasW && (minRight < -2 || rawLeft > bounding.width + 2)) return [];
  const left = hasW ? Math.max(-200, Math.min(rawLeft, bounding.width + 200)) : rawLeft;
  const right = hasW ? Math.max(left + 2, Math.min(minRight, bounding.width + 200)) : minRight;
  const yDif = a.y - b.y, valueDif = points[0].value - points[1].value;
  const digits = Number.isInteger(precision?.price) ? precision.price : 2;
  const fmtPrice = v => Number(v.toFixed(digits)).toLocaleString('en-US', { minimumFractionDigits: Math.min(digits, 2), maximumFractionDigits: digits });
  const ratios = [1, 0.786, 0.618, 0.5, 0.382, 0.236, 0];
  const figures = [];
  const anchorClip = clipLargeSegment(a, b, bounding);
  if (anchorClip) figures.push(line(anchorClip, { color: `${color}88`, size: 1, style: 'dashed' }));
  // Prioritize key levels when zoomed out so labels never mash into a solid blob.
  const priorityOrder = [0, 1, 0.618, 0.5, 0.382, 0.786, 0.236];
  const entries = ratios.map(ratio => {
    const val = points[1].value + valueDif * ratio;
    const y = yAxis?.convertToPixel ? yAxis.convertToPixel(val) : b.y + yDif * ratio;
    return { ratio, val, y };
  }).filter(item => Number.isFinite(item.y));
  for (const { y } of entries) {
    if (hasH && (y < -2 || y > bounding.height + 2)) continue;
    figures.push(line([{ x: left, y }, { x: right, y }], { color, size, style: 'solid' }));
  }
  const placedY = [];
  const labelX = hasW ? Math.max(4, Math.min(left + 4, bounding.width - 96)) : left + 4;
  for (const targetRatio of priorityOrder) {
    const entry = entries.find(item => item.ratio === targetRatio);
    if (!entry) continue;
    if (hasH && (entry.y < 12 || entry.y > bounding.height - 2)) continue;
    if (placedY.some(py => Math.abs(py - entry.y) < 14)) continue;
    placedY.push(entry.y);
    figures.push({
      type: 'text',
      attrs: { x: labelX, y: entry.y - 2, text: `${fmtPrice(entry.val)} (${(entry.ratio * 100).toFixed(1)}%)`, align: 'left', baseline: 'bottom' },
      styles: {
        color: '#e6edf7',
        size: 10,
        backgroundColor: 'rgba(16, 21, 30, 0.88)',
        borderColor: color,
        borderSize: 1,
        borderRadius: 2,
        paddingLeft: 4,
        paddingRight: 4,
        paddingTop: 1,
        paddingBottom: 1,
      },
      ignoreEvent: true,
    });
  }
  if (Math.abs(yDif) < 2 && Math.abs(rawRight - rawLeft) < 2) {
    figures.push(collapsedDotFigure((a.x + b.x) / 2, (a.y + b.y) / 2, color, size));
  }
  return figures;
}

const number = value => Number(value.toFixed(6)).toLocaleString('en-US', { maximumFractionDigits: 6 });

export function formatRangeDelta(value, precision) {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const digits = Number.isInteger(precision?.price) && precision.price >= 0 && precision.price <= 8
    ? precision.price
    : (abs >= 1 || abs === 0 ? 2 : abs >= 0.01 ? 4 : 6);
  const rounded = Number(value.toFixed(digits));
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  return normalized.toLocaleString('en-US', { maximumFractionDigits: digits });
}

export function formatRangeElapsed(elapsedMs) {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return '';
  const totalMinutes = Math.round(elapsedMs / 60000);
  if (totalMinutes < 1) {
    const secs = Math.round(elapsedMs / 1000);
    return secs > 0 ? `${secs}秒` : '0分钟';
  }
  if (totalMinutes < 60) return `${totalMinutes}分钟`;
  if (totalMinutes < 1440) {
    const hours = Math.floor(totalMinutes / 60), mins = totalMinutes % 60;
    return mins ? `${hours}时 ${mins}分` : `${hours}小时`;
  }
  const days = Math.floor(totalMinutes / 1440), remHours = Math.floor((totalMinutes % 1440) / 60);
  return remHours ? `${days}天 ${remHours}时` : `${days}天`;
}

export function registerChartOverlays(register, getOverlayClass) {
  if (getOverlayClass) {
    for (const name of ['segment', 'horizontalSegment', 'rayLine', 'straightLine', 'horizontalStraightLine', 'horizontalRayLine', 'verticalStraightLine', 'fibonacciLine']) {
      const Builtin = getOverlayClass(name);
      if (!Builtin) continue;
      const template = new Builtin(), create = template.createPointFigures;
      if (!create) continue;
      register({
        ...template,
        createPointFigures(args) {
          let figures;
          if (name === 'segment') figures = withLineRibbon(resilientSegmentFigures(args, false));
          else if (name === 'horizontalSegment') figures = withLineRibbon(resilientSegmentFigures(args, true));
          else if (name === 'horizontalRayLine') figures = withLineRibbon(resilientHorizontalRayFigures(args));
          else if (name === 'rayLine') figures = withLineRibbon(resilientRayOrLineFigures(args, false));
          else if (name === 'straightLine') figures = withLineRibbon(resilientRayOrLineFigures(args, true));
          else if (name === 'fibonacciLine') figures = resilientFibonacciLineFigures(args);
          else figures = withLineRibbon(create.call(this, args));
          return withDrawingLineLabel(figures, args);
        },
      });
    }
  }
  register({
    name: 'crossLine',
    totalStep: 2,
    needDefaultPointFigure: true,
    createPointFigures: ({ coordinates, bounding }) => coordinates.length ? [
      line([{ x: 0, y: coordinates[0].y }, { x: bounding.width, y: coordinates[0].y }]),
      line([{ x: coordinates[0].x, y: 0 }, { x: coordinates[0].x, y: bounding.height }]),
    ] : [],
  });
  // TradingView-style parallel channels: a bounded filled band with a dashed
  // median rail instead of infinite parallel lines.
  register(channelOverlay('parallelStraightLine'));
  register(channelOverlay('priceChannelLine'));
  register({
    name: 'arrowLine',
    totalStep: 3,
    needDefaultPointFigure: true,
    createPointFigures: args => {
      const { coordinates, overlay, bounding } = args;
      if (coordinates.length < 2) return [];
      const [a, b] = coordinates;
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      const pointDir = dist < 2 ? (resolveDirectionFromPoints(args) || 1) : null;
      const angle = dist > 1e-9 ? Math.atan2(b.y - a.y, b.x - a.x) : (pointDir < 0 ? Math.PI : 0);
      const size = 12;
      const shaft = dist < 2 ? minimumSpanSegment(a, b, 2, Math.cos(angle), Math.sin(angle)) : (clipLargeSegment(a, b, bounding) || [a, b]);
      const head = [
        { x: b.x - size * Math.cos(angle - .45), y: b.y - size * Math.sin(angle - .45) },
        b,
        { x: b.x - size * Math.cos(angle + .45), y: b.y - size * Math.sin(angle + .45) },
      ];
      const figures = [line(shaft), line(head)];
      if (dist < 2) figures.push(collapsedDotFigure((a.x + b.x) / 2, (a.y + b.y) / 2, colorOf(overlay), sizeOf(overlay)));
      return withDrawingLineLabel(withLineRibbon(figures), args);
    },
  });
  register({
    name: 'localCircle',
    totalStep: 3,
    needDefaultPointFigure: true,
    createPointFigures: ({ coordinates, overlay }) => {
      if (coordinates.length < 2) return [];
      const [a, b] = coordinates;
      const rawR = Math.hypot(b.x - a.x, b.y - a.y);
      const color = colorOf(overlay), strokeSize = sizeOf(overlay);
      return [{
        type: 'circle',
        attrs: { x: a.x, y: a.y, r: Math.max(2, rawR) },
        styles: {
          style: 'stroke_fill',
          borderColor: color,
          borderSize: rawR < 2 ? Math.max(1.5, strokeSize) : strokeSize,
          color: `${color}18`,
        },
      }];
    },
  });
  register({
    name: 'localTriangle',
    totalStep: 4,
    needDefaultPointFigure: true,
    createPointFigures: ({ coordinates, overlay }) => {
      if (coordinates.length <= 1) return [];
      const figures = [line([...coordinates, ...(coordinates.length === 3 ? [coordinates[0]] : [])])];
      const span = pointsSpan(coordinates);
      if (span && span.width < 2 && span.height < 2) {
        figures.push(collapsedDotFigure(span.cx, span.cy, colorOf(overlay), sizeOf(overlay)));
      }
      return figures;
    },
  });
  register({
    name: 'fibExtension',
    totalStep: 4,
    needDefaultPointFigure: true,
    createPointFigures: ({ coordinates, overlay, yAxis, bounding, precision }) => {
      if (coordinates.length < 2) return [];
      const [a, b, c] = coordinates, figures = [line(coordinates, { style: 'dashed' })];
      const baseSpan = pointsSpan(coordinates);
      if (!c) {
        if (baseSpan && baseSpan.width < 2 && baseSpan.height < 2) {
          figures.push(collapsedDotFigure(baseSpan.cx, baseSpan.cy, colorOf(overlay), sizeOf(overlay)));
        }
        return figures;
      }
      const points = overlay.points;
      const rawLeft = Math.min(a.x, b.x, c.x), rawRight = Math.max(a.x, b.x, c.x) + 120;
      const hasWidth = Number.isFinite(bounding?.width) && bounding.width > 0;
      const left = hasWidth ? Math.max(-200, Math.min(rawLeft, bounding.width + 200)) : rawLeft;
      const right = hasWidth ? Math.max(left + 2, Math.min(rawRight, bounding.width + 200)) : rawRight;
      for (const ratio of [0, .382, .5, .618, 1, 1.272, 1.618, 2.618]) {
        const value = points[2].value + (points[1].value - points[0].value) * ratio;
        const y = yAxis?.convertToPixel(value) ?? c.y + (b.y - a.y) * ratio;
        if (!Number.isFinite(y)) continue;
        figures.push(line([{ x: left, y }, { x: right, y }]));
        figures.push({
          type: 'text',
          attrs: { x: right, y, text: `${ratio}  ${formatRangeDelta(value, precision)}`, align: 'right', baseline: 'bottom' },
          styles: { color: colorOf(overlay), size: 10 },
          ignoreEvent: true,
        });
      }
      return figures;
    },
  });
  for (const name of ['priceRange', 'dateRange', 'datePriceRange']) {
    register({
      name,
      totalStep: 3,
      needDefaultPointFigure: true,
      createPointFigures: args => {
        const { coordinates, overlay, precision, bounding } = args;
        if (coordinates.length < 2) return [];
        const [a, b] = coordinates, m = rangeMeasurement(overlay.points, args);
        if (!m) return [];
        const color = m.change >= 0 ? '#089981' : '#f23645';
        const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
        const width = Math.abs(b.x - a.x), height = Math.abs(b.y - a.y);
        const parts = [];
        if (name !== 'dateRange') parts.push(`${m.change >= 0 ? '+' : ''}${formatRangeDelta(m.change, precision)} (${m.percent === null ? '—' : m.percent.toFixed(2) + '%'})`);
        if (name !== 'priceRange') {
          if (m.bars !== null) parts.push(`${m.bars} 根间隔`);
          if (m.elapsed !== null) {
            const elapsedText = formatRangeElapsed(m.elapsed);
            if (elapsedText) parts.push(elapsedText);
          }
        }
        let labelX = x + width / 2;
        let labelY = y - 7;
        let baseline = 'bottom';
        if (Number.isFinite(bounding?.width) && bounding.width > 0) {
          const padX = Math.min(56, bounding.width / 2);
          labelX = Math.max(padX, Math.min(bounding.width - padX, labelX));
        }
        if (Number.isFinite(bounding?.height) && bounding.height > 0) {
          if (labelY < 24) {
            labelY = Math.min(bounding.height - 18, y + height + 7);
            baseline = 'top';
          }
          labelY = Math.max(18, Math.min(bounding.height - 18, labelY));
        }
        return [
          { type: 'rect', attrs: { x, y, width: Math.max(1, width), height: Math.max(1, height) }, styles: { style: 'stroke_fill', borderColor: color, borderSize: 1, color: `${color}18` } },
          ...thinRectBorderFigures(x, y, width, height, { color, size: 1 }),
          { type: 'text', attrs: { x: labelX, y: labelY, text: parts.join(' · '), align: 'center', baseline }, styles: { color, size: 11, backgroundColor: '#10151e', paddingLeft: 6, paddingRight: 6, paddingTop: 4, paddingBottom: 4 }, ignoreEvent: true },
        ];
      },
    });
  }
}
