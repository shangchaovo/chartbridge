export function drawingLabelFigures(label, from, to, { inside = false } = {}) {
  if (label?.visible === false || typeof label?.text !== 'string' || !label.text.trim() || !from || !to) return [];
  if (![from.x, from.y, to.x, to.y].every(Number.isFinite)) return [];
  const [left, right] = from.x <= to.x ? [from, to] : [to, from];
  const align = label.align === 'left' || label.align === 'right' ? label.align : 'center';
  const fraction = align === 'left' ? 0 : align === 'right' ? 1 : 0.5;
  const position = label.position === 'top' || label.position === 'bottom' ? label.position : 'middle';
  const pad = Math.min(4, (right.x - left.x) / 2);
  const x = left.x + (right.x - left.x) * fraction + (inside ? pad * (1 - 2 * fraction) : 0);
  const size = Number.isFinite(label.size) ? Math.max(1, Math.min(label.size, 120)) : 12;
  const lineHeight = size + 3;
  const rows = label.text.slice(0, 1000).replace(/\r\n?/g, '\n').split('\n');
  const height = size + (rows.length - 1) * lineHeight;
  const low = Math.min(from.y, to.y), high = Math.max(from.y, to.y);
  const referenceY = left.y + (right.y - left.y) * fraction;
  const y = inside
    ? position === 'top' ? low + 4 : position === 'bottom' ? high - height - 4 : (low + high - height) / 2
    : position === 'top' ? referenceY - height - 4 : position === 'bottom' ? referenceY + 4 : referenceY - height / 2;
  const styles = { size, color: label.color || '#2962ff', backgroundColor: 'transparent', borderSize: 0,
    paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0,
    ...(label.weight ? { weight: label.weight } : {}), ...(label.family ? { family: label.family } : {}) };
  return rows.flatMap((text, index) => text ? [{ type: 'text', attrs: { x, y: y + index * lineHeight, text,
    align, baseline: 'top' }, styles, ignoreEvent: true }] : []);
}

export function withDrawingLineLabel(figures, { overlay, coordinates } = {}) {
  const label = overlay?.styles?.label;
  if (!label?.text) return figures;
  const line = figures.find(figure => figure.type === 'line')?.attrs?.coordinates;
  const coords = Array.isArray(coordinates) ? coordinates : [];
  const anchors = coords.length > 1 && coords[0]?.y !== coords[1]?.y ? coords : line || coords;
  if (!anchors?.length) return figures;
  return [...figures, ...drawingLabelFigures(label, anchors[0], anchors[1] || anchors[0])];
}

export function pointsSpan(coordinates) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, count = 0;
  for (const point of Array.isArray(coordinates) ? coordinates : []) {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    if (point.x < minX) minX = point.x;
    if (point.x > maxX) maxX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.y > maxY) maxY = point.y;
    count++;
  }
  if (!count) return null;
  const width = maxX - minX, height = maxY - minY;
  return { minX, maxX, minY, maxY, width, height, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, maxSpan: Math.max(width, height), diagonal: Math.hypot(width, height) };
}

export function lineHitRibbonFigure(a, b, halfWidth = 6) {
  if (!a || !b || ![a.x, a.y, b.x, b.y].every(Number.isFinite)) return null;
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
  const nx = len > 1e-9 ? (-dy / len) * halfWidth : 0;
  const ny = len > 1e-9 ? (dx / len) * halfWidth : halfWidth;
  const ex = len > 1e-9 ? (dx / len) * 2 : halfWidth;
  const ey = len > 1e-9 ? (dy / len) * 2 : 0;
  return {
    type: 'polygon',
    attrs: {
      coordinates: [
        { x: a.x - ex + nx, y: a.y - ey + ny },
        { x: b.x + ex + nx, y: b.y + ey + ny },
        { x: b.x + ex - nx, y: b.y + ey - ny },
        { x: a.x - ex - nx, y: a.y - ey - ny },
      ],
    },
    styles: { style: 'fill', color: 'transparent', borderSize: 0, borderColor: 'transparent' },
  };
}

export function collapsedDotFigure(x, y, color = '#2962ff', size = 1, { key, ignoreEvent = true, minRadius = 2 } = {}) {
  return {
    type: 'circle',
    ...(key ? { key } : {}),
    attrs: { x, y, r: Math.max(minRadius, (Number.isFinite(size) ? size : 1) / 2 + 1) },
    styles: { style: 'fill', color },
    ...(ignoreEvent ? { ignoreEvent: true } : {}),
  };
}

export function minimumSpanSegment(a, b, minLen = 2, dirX = 1, dirY = 0) {
  if (!a || !b || ![a.x, a.y, b.x, b.y].every(Number.isFinite)) return [a, b];
  const dx = b.x - a.x, dy = b.y - a.y, dist = Math.hypot(dx, dy);
  if (dist >= minLen) return [a, b];
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const rawX = dist > 1e-9 ? dx : dirX, rawY = dist > 1e-9 ? dy : dirY;
  const norm = Math.hypot(rawX, rawY);
  const ux = norm > 1e-9 ? rawX / norm : 1, uy = norm > 1e-9 ? rawY / norm : 0;
  const half = minLen / 2;
  return [{ x: mx - ux * half, y: my - uy * half }, { x: mx + ux * half, y: my + uy * half }];
}

// KLineCharts drawRect skips strokes whenever width <= 2*borderSize or height <= 2*borderSize.
// Emit a crisp fallback border/line/dot so thin or collapsed rectangles remain visible on zoom-out.
export function thinRectBorderFigures(x, y, width, height, outlineStyles = {}, { minSize = 2, ignoreEvent = true } = {}) {
  const color = outlineStyles.color || '#2962ff';
  const size = Number.isFinite(outlineStyles.size) ? outlineStyles.size : 1;
  const style = outlineStyles.style || 'solid';
  const dashed = outlineStyles.dashedValue ? { dashedValue: outlineStyles.dashedValue } : {};
  const thinLimit = Math.max(2 * size, 2.5);
  if (Math.min(width, height) > thinLimit) return [];
  const cx = x + width / 2, cy = y + height / 2;
  if (width < minSize && height < minSize) {
    return [collapsedDotFigure(cx, cy, color, size, { ignoreEvent, minRadius: Math.max(2, size / 2 + 0.5) })];
  }
  if (width < minSize) {
    return [{ type: 'line', attrs: { coordinates: [{ x: cx, y }, { x: cx, y: y + height }] },
      styles: { color, size: Math.max(size, 2), style, ...dashed }, ...(ignoreEvent ? { ignoreEvent: true } : {}) }];
  }
  if (height < minSize) {
    return [{ type: 'line', attrs: { coordinates: [{ x, y: cy }, { x: x + width, y: cy }] },
      styles: { color, size: Math.max(size, 2), style, ...dashed }, ...(ignoreEvent ? { ignoreEvent: true } : {}) }];
  }
  return [{ type: 'line', attrs: { coordinates: [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }, { x, y }] },
    styles: { color, size, style, ...dashed }, ...(ignoreEvent ? { ignoreEvent: true } : {}) }];
}

function validBounds(bounding) {
  return Boolean(bounding) && Number.isFinite(bounding.width) && bounding.width > 0 && Number.isFinite(bounding.height) && bounding.height > 0;
}

function clipParametricLine(ox, oy, dx, dy, tMin, tMax, minX, minY, maxX, maxY) {
  let t0 = tMin, t1 = tMax;
  const clip = (p, q) => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (!clip(-dx, ox - minX)) return null;
  if (!clip(dx, maxX - ox)) return null;
  if (!clip(-dy, oy - minY)) return null;
  if (!clip(dy, maxY - oy)) return null;
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || t0 > t1) return null;
  return [{ x: ox + t0 * dx, y: oy + t0 * dy }, { x: ox + t1 * dx, y: oy + t1 * dy }];
}

export function clipSegmentToBounds(a, b, bounding, pad = 0) {
  if (!a || !b || ![a.x, a.y, b.x, b.y].every(Number.isFinite)) return null;
  if (!validBounds(bounding)) return [a, b];
  const minX = -pad, minY = -pad, maxX = bounding.width + pad, maxY = bounding.height + pad;
  if (a.x >= minX && a.x <= maxX && a.y >= minY && a.y <= maxY && b.x >= minX && b.x <= maxX && b.y >= minY && b.y <= maxY) {
    return [a, b];
  }
  const dx = b.x - a.x, dy = b.y - a.y;
  if (Math.abs(dx) < 1e-12 && Math.abs(dy) < 1e-12) {
    return a.x >= minX && a.x <= maxX && a.y >= minY && a.y <= maxY ? [a, b] : null;
  }
  return clipParametricLine(a.x, a.y, dx, dy, 0, 1, minX, minY, maxX, maxY);
}

export function clipRayToBounds(origin, dirX, dirY, bounding) {
  if (!origin || ![origin.x, origin.y, dirX, dirY].every(Number.isFinite)) return null;
  if (!validBounds(bounding)) return [origin, { x: origin.x + dirX, y: origin.y + dirY }];
  if (Math.abs(dirX) < 1e-12 && Math.abs(dirY) < 1e-12) return null;
  return clipParametricLine(origin.x, origin.y, dirX, dirY, 0, Infinity, 0, 0, bounding.width, bounding.height);
}

export function clipInfiniteLineToBounds(origin, dirX, dirY, bounding) {
  if (!origin || ![origin.x, origin.y, dirX, dirY].every(Number.isFinite)) return null;
  if (!validBounds(bounding)) return [origin, { x: origin.x + dirX, y: origin.y + dirY }];
  if (Math.abs(dirX) < 1e-12 && Math.abs(dirY) < 1e-12) return null;
  const clipped = clipParametricLine(origin.x, origin.y, dirX, dirY, -Infinity, Infinity, 0, 0, bounding.width, bounding.height);
  if (!clipped) return null;
  const [p0, p1] = clipped;
  if (Math.abs(p0.x - p1.x) > 1e-9) return p0.x <= p1.x ? [p0, p1] : [p1, p0];
  return p0.y <= p1.y ? [p0, p1] : [p1, p0];
}
