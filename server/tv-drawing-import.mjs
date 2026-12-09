import { intervalMilliseconds } from '../src/drawing-state.js';
import { MAX_FREEHAND_POINTS } from '../src/freehand.js';
import { MAX_PATH_POINTS, samePathAnchor } from '../src/path-drawing.js';
import { calculatePosition, isPosition, positionLevels, positionSettings } from '../src/position-risk.js';
import { isTrendLine, TREND_SESSION_GRID } from '../src/trend-lines.js';

// TradingView exposes public tool names and stores LineTool identifiers in layouts.
const tools = new Map([
  ['trendline', ['segment', 2]],
  ['extended', ['straightLine', 2]], ['extendedline', ['straightLine', 2]],
  ['ray', ['rayLine', 2]], ['infoline', ['infoLine', 2]], ['arrow', ['arrowLine', 2]],
  ['horizontalline', ['horizontalStraightLine', 1]], ['horzline', ['horizontalStraightLine', 1]],
  ['horizontalray', ['horizontalRayLine', 1, 2]], ['horzray', ['horizontalRayLine', 1, 2]],
  ['verticalline', ['verticalStraightLine', 1]], ['vertline', ['verticalStraightLine', 1]],
  ['crossline', ['crossLine', 1]], ['parallelchannel', ['parallelStraightLine', 3]],
  ['rectangle', ['rect', 2]], ['circle', ['localCircle', 2]], ['ellipse', ['localEllipse', 2]],
  ['triangle', ['localTriangle', 3]], ['path', ['localPath', 2, MAX_PATH_POINTS]],
  ['polyline', ['localPolyline', 2, MAX_PATH_POINTS + 1]],
  ['arc', ['localArc', 3]], ['curve', ['localCurve', 3]], ['bezierquadro', ['localCurve', 3]],
  ['doublecurve', ['localDoubleCurve', 4]], ['beziercubic', ['localDoubleCurve', 4]],
  ['brush', ['localBrush', 1, MAX_FREEHAND_POINTS]], ['highlighter', ['localHighlighter', 1, MAX_FREEHAND_POINTS]],
  ['text', ['localNote', 1]], ['note', ['localNote', 1]], ['textnote', ['localNote', 1]],
  ['pricenote', ['localNote', 1]], ['pricelabel', ['simpleTag', 1]],
  ['fibretracement', ['fibonacciLine', 2]], ['fibtrendext', ['fibExtension', 3]],
  ['trendbasedfibextension', ['fibExtension', 3]], ['fibtimezone', ['fibTimeZones', 2]],
  ['pricerange', ['priceRange', 2]], ['daterange', ['dateRange', 2]],
  ['dateandpricerange', ['datePriceRange', 2]], ['anchoredvwap', ['anchoredVWAP', 1]],
  ['regressiontrend', ['regressionChannel', 2]],
  ['riskrewardlong', ['longPosition', 2, 4]], ['longposition', ['longPosition', 2, 4]],
  ['riskrewardshort', ['shortPosition', 2, 4]], ['shortposition', ['shortPosition', 2, 4]],
]);

const finite = value => typeof value === 'number' && Number.isFinite(value);
const normalize = value => value.toLowerCase().replace(/[^a-z0-9]/g, '');
const isRecord = value => value && typeof value === 'object' && !Array.isArray(value);
const labeledShapes = new Set(['segment', 'rayLine', 'straightLine', 'horizontalStraightLine', 'horizontalRayLine',
  'verticalStraightLine', 'arrowLine', 'rect']);
const dashes = new Map([
  ['1', [1, 2]], ['dotted', [1, 2]], ['2', [5, 3]], ['dashed', [5, 3]],
  ['3', [8, 4]], ['largedashed', [8, 4]], ['4', [1, 4]],
]);

const HORIZONTAL_RAY_MIN_BARS = 24;

function drawingPoint(point, { stepMs = 0, lastBarTimestamp = null } = {}) {
  const offset = point?.offset ?? 0, resolved = point?.resolvedTimestamp;
  if (!Number.isInteger(offset) || Math.abs(offset) > 100000) return null;
  const price = point?.price ?? point?.value;
  if (!finite(price)) return null;
  if (finite(resolved)) {
    const timestamp = Math.round(resolved);
    return Math.abs(timestamp) <= 8.64e15 ? { timestamp, value: price } : null;
  }
  const rawTime = point?.timestamp ?? point?.time ?? point?.time_t ?? (offset !== 0 ? lastBarTimestamp : null);
  if (!finite(rawTime)) return null;
  const isAlreadyMs = point?.timestamp != null || (point?.time == null && point?.time_t == null && Math.abs(rawTime) >= 1e11) || Math.abs(rawTime) >= 1e11;
  const baseTimestamp = Math.round(isAlreadyMs ? rawTime : rawTime * 1000);
  if (offset !== 0 && !(finite(stepMs) && stepMs > 0)) return null;
  const timestamp = offset !== 0 ? Math.round(baseTimestamp + offset * stepMs) : baseTimestamp;
  return Math.abs(timestamp) <= 8.64e15 ? { timestamp, value: price } : null;
}

function drawingProperties(value) {
  if (!isRecord(value)) return {};
  const properties = Object.create(null);
  for (const source of [value.state, value]) {
    if (!isRecord(source)) continue;
    for (const [key, setting] of Object.entries(source)) {
      const property = /^linetool[a-z0-9]+\.([a-z][a-z0-9_]*)$/i.exec(key)?.[1] || key;
      properties[normalize(property)] = setting;
    }
  }
  return properties;
}

function cssColor(value) {
  if (typeof value !== 'string') return null;
  const color = value.trim().toLowerCase();
  if (/^#(?:[\da-f]{6}|[\da-f]{8})$/.test(color)) return color;
  if (/^#(?:[\da-f]{3}|[\da-f]{4})$/.test(color)) return '#' + [...color.slice(1)].map(channel => channel.repeat(2)).join('');
  if (/^[a-z]{1,30}$/.test(color)) return color;
  const match = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(\d*\.?\d+))?\s*\)$/.exec(color);
  if (!match) return null;
  const rgb = match.slice(1, 4).map(Number), alpha = match[4] === undefined ? 1 : Number(match[4]);
  if (rgb.some(channel => channel > 255) || alpha > 1) return null;
  return '#' + [...rgb, ...(alpha === 1 ? [] : [Math.round(alpha * 255)])].map(channel => channel.toString(16).padStart(2, '0')).join('');
}

function fillColor(color, transparency) {
  if (!finite(transparency) || transparency < 0 || transparency > 100 || !color) return color;
  if (/^#[a-f0-9]{6}$/.test(color)) return color + Math.round((1 - transparency / 100) * 255).toString(16).padStart(2, '0');
  return color;
}

function strokeStyle(color, width, rawStroke) {
  const lineColor = cssColor(color), size = finite(width) && width > 0 ? Math.min(width, 24) : null;
  const stroke = typeof rawStroke === 'number' || typeof rawStroke === 'string' ? normalize(String(rawStroke)) : '';
  const dash = dashes.get(stroke);
  return {
    ...(lineColor ? {color:lineColor} : {}), ...(size ? {size} : {}),
    ...(dash ? {style: 'dashed', dashedValue: dash} : stroke === '0' || stroke === 'solid' ? {style: 'solid'} : {}),
  };
}

function textStyle(properties) {
  const color = cssColor(properties.textcolor ?? properties.color);
  const size = properties.fontsize;
  const weight = [properties.italic === true ? 'italic' : '', properties.bold === true ? 'bold' : ''].filter(Boolean).join(' ');
  return {
    ...(color ? {color} : {}), ...(finite(size) && size > 0 ? {size: Math.min(size, 120)} : {}),
    ...(weight ? {weight} : {}),
    ...(typeof properties.font === 'string' && /^[a-z0-9 ,_-]{1,80}$/i.test(properties.font) ? {family:properties.font} : {}),
  };
}

function drawingStyles(name, properties) {
  const line = strokeStyle(properties.linecolor ?? properties.bordercolor ?? properties.color,
    properties.linewidth ?? properties.borderwidth ?? properties.width, properties.linestyle ?? properties.borderstyle);
  const color = line.color;
  const styles = Object.keys(line).length ? {line} : {};
  if (name === 'rect') {
    const background = cssColor(properties.backgroundcolor ?? properties.fillcolor);
    const fill = properties.fillbackground === false ? 'transparent' : fillColor(background || (finite(properties.transparency) ? color : null), properties.transparency);
    const middle = properties.middleline;
    const rect = {...(color ? {borderColor: color} : {}), ...(fill ? {color: fill} : {}),
      ...(properties.extendleft === true ? {extendLeft:true} : {}), ...(properties.extendright === true ? {extendRight:true} : {}),
      ...(middle?.showLine === true ? {middleLine:{visible:true,...strokeStyle(middle.lineColor,middle.lineWidth,middle.lineStyle)}} : {})};
    if (Object.keys(rect).length) styles.rect = rect;
  }
  if (name === 'localNote' || name === 'simpleTag') {
    const backgroundColor = cssColor(properties.backgroundcolor);
    styles.text = {
      ...textStyle(properties),
      ...(backgroundColor && properties.fillbackground !== false && properties.drawbackground !== false ? {backgroundColor} : {}),
    };
  }
  if (labeledShapes.has(name) && typeof properties.text === 'string' && properties.text.trim()) {
    const align = properties.horzlabelsalign, position = properties.vertlabelsalign;
    styles.label = {text:properties.text.slice(0,1000), ...textStyle(properties),
      ...(align === 'left' || align === 'center' || align === 'right' ? {align} : {}),
      ...(position === 'top' || position === 'middle' || position === 'bottom' ? {position} : {}),
      ...(properties.showtext === false ? {visible:false} : {}),
    };
  }
  return styles;
}

function inferTickSize(entryPrice, stopTicks, targetTicks) {
  if (!finite(entryPrice) || entryPrice <= 0) return null;
  const fixed = Number(entryPrice.toPrecision(10)).toString();
  let decimals = 2;
  if (fixed.includes('e-')) {
    const [mantissa, exp] = fixed.split('e-');
    const frac = mantissa.split('.')[1]?.length || 0;
    decimals = Math.min(10, Number(exp) + frac);
  } else if (fixed.includes('.')) {
    decimals = Math.min(10, Math.max(2, fixed.split('.')[1].length));
  } else if (entryPrice < 1) {
    decimals = 4;
  }
  let tick = Number((10 ** -decimals).toPrecision(12));
  const maxTicks = Math.max(stopTicks, targetTicks);
  for (let guard = 0; guard < 10 && tick > 1e-12; guard++) {
    if (stopTicks * tick < entryPrice * 0.95 && targetTicks * tick < entryPrice * 50) {
      if (maxTicks * tick <= entryPrice * 0.95 || stopTicks * tick < entryPrice * 0.5) break;
    }
    tick = Number((tick / 10).toPrecision(12));
  }
  return tick >= 1e-12 && tick <= 1e12 ? tick : null;
}

function positionDrawing(name, points, properties, { tickSize: fallbackTickSize } = {}) {
  const [entry, end] = points;
  const direction = name === 'longPosition' ? 'long' : 'short';
  const sign = direction === 'long' ? 1 : -1;
  // TradingView's first two stored points anchor the entry line and the box's
  // duration. Optional simulation points describe execution, not the drawing.
  const priceTolerance = Math.max(1e-9, Math.abs(entry.value) * 1e-6);
  if (Math.abs(entry.value - end.value) > priceTolerance || entry.timestamp >= end.timestamp || !(entry.value > 0)) return null;

  const stopTicks = properties.stoplevel, targetTicks = properties.profitlevel;
  const explicitStop = properties.stopprice;
  const explicitTarget = properties.profitprice ?? properties.targetprice;
  let tickSize = properties.ticksize ?? properties.mintick ??
    (finite(properties.minmov) && finite(properties.pricescale) && properties.pricescale > 0 ? properties.minmov / properties.pricescale : null) ??
    (finite(fallbackTickSize) && fallbackTickSize > 0 ? fallbackTickSize : null);

  let stopValue, targetValue;
  if (finite(explicitStop) && finite(explicitTarget) && explicitStop > 0 && explicitTarget > 0 &&
      sign * (entry.value - explicitStop) > 0 && sign * (explicitTarget - entry.value) > 0) {
    stopValue = explicitStop;
    targetValue = explicitTarget;
    if (!(finite(tickSize) && tickSize > 0)) {
      if (finite(stopTicks) && stopTicks > 0) tickSize = Number((Math.abs(entry.value - stopValue) / stopTicks).toPrecision(12));
      else tickSize = inferTickSize(entry.value, 10, 10) ?? 0.01;
    }
  } else {
    if (![stopTicks, targetTicks].every(value => finite(value) && value > 0)) return null;
    if (!(finite(tickSize) && tickSize > 0)) tickSize = inferTickSize(entry.value, stopTicks, targetTicks);
    if (!(finite(tickSize) && tickSize > 0)) return null;
    const priceAt = delta => Number((entry.value + delta * tickSize * sign).toPrecision(15));
    stopValue = priceAt(-stopTicks);
    targetValue = priceAt(targetTicks);
  }
  if (!(stopValue > 0 && targetValue > 0)) return null;
  const restored = [
    { timestamp: entry.timestamp, value: entry.value },
    { timestamp: entry.timestamp, value: stopValue },
    { timestamp: end.timestamp, value: targetValue },
  ];

  const settings = {tickSize};
  for (const [field, key] of [['accountSize','accountsize'], ['riskValue','risk'], ['leverage','leverage'],
    ['fontSize','fontsize'], ['lineWidth','linewidth']]) {
    if (finite(properties[key])) settings[field] = properties[key];
  }
  if (properties.riskdisplaymode === 'percents') settings.riskMode = 'percent';
  if (properties.riskdisplaymode === 'absolute' || properties.riskdisplaymode === 'amount') settings.riskMode = 'amount';
  for (const [field, key] of [['compact','compact'], ['alwaysShowStats','alwaysshowstats'], ['priceLabels','showpricelabels']]) {
    if (typeof properties[key] === 'boolean') settings[field] = properties[key];
  }
  const stopFill = fillColor(cssColor(properties.stopbackground), properties.stopbackgroundtransparency);
  const targetFill = fillColor(cssColor(properties.profitbackground), properties.profitbackgroundtransparency);
  for (const [field, color] of [['stopColor',stopFill], ['targetColor',targetFill], ['textColor',cssColor(properties.textcolor)],
    ['lineColor',cssColor(properties.linecolor)]]) {
    if (color?.startsWith('#')) settings[field] = color.slice(0,7);
  }
  const fillOpacity = color => color?.length === 9 ? Math.round(parseInt(color.slice(7),16) / 255 * 100) : null;
  const stopOpacity = fillOpacity(stopFill), targetOpacity = fillOpacity(targetFill);
  if (stopOpacity !== null && stopOpacity === targetOpacity && stopOpacity <= 80) settings.fillOpacity = stopOpacity;

  // TradingView lot size multiplies the value of a contract. Bridge uses a
  // separate multiplier and order step. Retain the captured quantity when it
  // differs from Bridge's risk calculation, e.g. due to a leverage cap.
  if (finite(properties.lotsize) && properties.lotsize > 0) settings.multiplier = properties.lotsize;
  if (finite(properties.pointvalue) && properties.pointvalue > 0) settings.multiplier = (settings.multiplier ?? 1) * properties.pointvalue;
  const rawPrecision = properties.qtyprecision;
  const precision = /^(?:0|[1-9]\d?)$/.test(String(rawPrecision)) ? Math.min(12,Number(rawPrecision)) : 12;
  settings.quantityPrecision = precision;
  settings.lotSize = 10 ** -precision;
  const levels = positionLevels(restored);
  try {
    const result = calculatePosition({direction,...levels,settings});
    if (finite(properties.qty) && properties.qty >= 0 && Math.abs(result.quantity - properties.qty) > settings.lotSize * 1.001) {
      settings.quantityMode = 'manual';
      settings.quantity = properties.qty;
    }
    const normalized = positionSettings(settings);
    calculatePosition({direction,...levels,settings:normalized});
    return { points:restored, extendData:normalized };
  } catch { return null; }
}

export function convertTradingViewDrawing(shape, {id, interval, lastBarTimestamp = null, tickSize = null} = {}) {
  if (typeof shape?.name !== 'string' || !Array.isArray(shape.points) || typeof id !== 'string' || !/^[a-z0-9][a-z0-9_.:-]{0,100}$/i.test(id)) return null;
  const tool = normalize(shape.name).replace(/^linetool/, '');
  const mapping = tools.get(tool);
  if (!mapping) return null;
  let [name, minPoints, maxPoints = minPoints] = mapping;
  if (shape.points.length < minPoints || shape.points.length > maxPoints) return null;
  const stepMs = intervalMilliseconds(interval);
  const position = isPosition(name);
  const points = (position ? shape.points.slice(0,2) : shape.points).map(pt => drawingPoint(pt, { stepMs, lastBarTimestamp }));
  if (points.some(point => !point)) return null;
  const properties = drawingProperties(shape.properties);
  const visible = typeof shape.visible === 'boolean' ? shape.visible : properties.visible !== false;
  const lock = typeof shape.locked === 'boolean' ? shape.locked : properties.frozen === true || properties.locked === true;
  if (position) {
    const restored = positionDrawing(name, points, properties, { tickSize });
    return restored ? {id, name, ...restored, visible, lock} : null;
  }
  let extendData;

  if (name === 'segment' && (properties.extendleft === true || properties.extendright === true)) {
    name = properties.extendleft && properties.extendright ? 'straightLine' : 'rayLine';
    if (name === 'rayLine' && (points[1].timestamp > points[0].timestamp) !== (properties.extendright === true)) points.reverse();
  }
  if (isTrendLine(name)) extendData = TREND_SESSION_GRID;
  if (name === 'horizontalRayLine') {
    // Use a multi-bar direction offset so zoomed-out charts never collapse x0 === x1 and flip the ray.
    const raySpan = Math.max((stepMs || 3600000) * HORIZONTAL_RAY_MIN_BARS, HORIZONTAL_RAY_MIN_BARS * 60000);
    if (points.length === 1) {
      points.push({...points[0], timestamp: points[0].timestamp + raySpan});
    } else if (points.length >= 2) {
      const dir = points[1].timestamp < points[0].timestamp ? -1 : 1;
      points[1] = {
        ...points[1],
        value: points[0].value,
        timestamp: Math.abs(points[1].timestamp - points[0].timestamp) < raySpan
          ? points[0].timestamp + dir * raySpan
          : points[1].timestamp,
      };
    }
  }
  if (name === 'localPolyline') {
    const repeatedFirst = samePathAnchor(points[0], points.at(-1));
    if (repeatedFirst) points.pop();
    const closed = repeatedFirst || properties.closed === true || properties.isclosed === true;
    if (points.length > MAX_PATH_POINTS || points.length < (closed ? 3 : 2)) return null;
    extendData = {closed, fill: properties.fillbackground !== false && properties.fill !== false};
  }
  if (name === 'localArc' || name === 'localCurve' || name === 'localDoubleCurve') {
    const fill = properties.fillbackground ?? properties.fill;
    if (typeof fill === 'boolean') extendData = {fill};
  }
  if ((name === 'localNote' || name === 'simpleTag') && typeof properties.text === 'string') extendData = properties.text.slice(0, 1000);

  const styles = drawingStyles(name, properties);
  return {id, name, points, visible, lock, ...(Object.keys(styles).length ? {styles} : {}), ...(extendData !== undefined ? {extendData} : {})};
}
