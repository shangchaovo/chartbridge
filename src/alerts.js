// A price alert fires when the latest price reaches the level from either side.
// The previous price must sit strictly on one side, and the current price must
// touch or pass the level. A price that is already on the level — including the
// first quote observed after the alert exists — does not fire. It has to leave
// and come back. Legacy above/below/crossing directions are the same reach rule.
// Drawing-linked alerts (`kind: 'drawing'`) delegate to `src/drawing-alerts.js`.

import { evaluateDrawingAlert } from './drawing-alerts.js';

export const PRICE_REACH = 'reach';

export const alertRunKey = alert => {
  if (alert?.kind === 'drawing' && alert.frequency === 'once_per_bar') {
    return `${alert.id}:${alert.generation || 0}:${alert.lastFiredBarTime ?? alert.firedAt ?? 0}`;
  }
  return `${alert.id}:${alert.generation || 0}:${alert.firedAt}`;
};

const REACH_DIRECTIONS = new Set([
  PRICE_REACH,
  'above',
  'below',
  'crossing',
  'crossingUp',
  'crossingDown',
  'cross',
  'crossUp',
  'crossDown',
]);

export function isReachDirection(direction) {
  return direction == null || direction === '' || REACH_DIRECTIONS.has(direction);
}

export function normalizePriceAlert(alert) {
  if (!alert || typeof alert !== 'object') return alert;
  if (alert.kind === 'drawing') return alert;
  if (!isReachDirection(alert.direction)) return alert;
  return { ...alert, direction: PRICE_REACH };
}

export function priceReached(previousPrice, price, target) {
  if (!Number.isFinite(previousPrice) || !Number.isFinite(price) || !Number.isFinite(target) || target <= 0) return false;
  const fromBelow = previousPrice < target && price >= target;
  const fromAbove = previousPrice > target && price <= target;
  return fromBelow || fromAbove;
}

function findDrawingForAlert(drawings, alert) {
  if (!drawings || !alert?.drawingId) return null;
  if (Array.isArray(drawings)) {
    return drawings.find(d => d && d.id === alert.drawingId) || null;
  }
  if (typeof drawings === 'object') {
    const exact = drawings[`${alert.symbol}|${alert.interval}`];
    if (Array.isArray(exact)) {
      const hit = exact.find(d => d && d.id === alert.drawingId);
      if (hit) return hit;
    }
    for (const [key, list] of Object.entries(drawings)) {
      if (!key.startsWith(`${alert.symbol}|`) || !Array.isArray(list)) continue;
      const hit = list.find(d => d && d.id === alert.drawingId);
      if (hit) return hit;
    }
  }
  return null;
}

export function evaluateAlerts(alerts, quoteOrEvent, previousPrice, options = {}) {
  if (!Array.isArray(alerts) || !quoteOrEvent || typeof quoteOrEvent !== 'object') return [];
  const isCandle = quoteOrEvent.type === 'candle' || (quoteOrEvent.candle && typeof quoteOrEvent.candle === 'object');
  const symbol = quoteOrEvent.symbol ?? quoteOrEvent.quote?.symbol;
  if (typeof symbol !== 'string') return [];

  const quotePrice = isCandle ? null : (quoteOrEvent.quote?.price ?? quoteOrEvent.price);
  const hits = [];
  for (const alert of alerts) {
    if (!alert || alert.paused || alert.symbol !== symbol) continue;
    if (alert.kind === 'drawing') {
      const drawing = findDrawingForAlert(options.drawings, alert);
      const eventObj = isCandle
        ? (quoteOrEvent.type === 'candle' ? quoteOrEvent : { type: 'candle', symbol, interval: quoteOrEvent.interval, candle: quoteOrEvent.candle })
        : (quoteOrEvent.type === 'quote' ? quoteOrEvent : { type: 'quote', symbol, quote: quoteOrEvent });
      const res = evaluateDrawingAlert(alert, drawing, eventObj, previousPrice, options);
      if (res.triggered) {
        hits.push(options.withDetail ? { alert, ...res } : alert);
      }
      continue;
    }
    if (isCandle) continue;
    if (alert.firedAt) continue;
    if (!Number.isFinite(quotePrice) || !Number.isFinite(previousPrice)) continue;
    if (!isReachDirection(alert.direction) || !Number.isFinite(alert.price) || alert.price <= 0) continue;
    if (priceReached(previousPrice, quotePrice, alert.price)) {
      hits.push(options.withDetail ? { alert, triggered: true, triggerPrice: quotePrice, barTimestamp: null, reason: '' } : alert);
    }
  }
  return hits;
}

export function alertStatus(alert) {
  if (alert?.kind === 'drawing' && alert.frequency === 'once_per_bar') {
    if (alert.paused || alert.orphaned) return 'paused';
    return 'active';
  }
  if (alert?.firedAt) return 'fired';
  if (alert?.paused || alert?.orphaned) return 'paused';
  return 'active';
}
