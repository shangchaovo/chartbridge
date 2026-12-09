import { evaluateAlerts, alertRunKey } from '../src/alerts.js';
import { DRAWING_TYPE_LABELS, DRAWING_CONDITION_LABELS } from '../src/drawing-alerts.js';

export function mergeFiredAlerts(previous, next) {
  if (!next || typeof next !== 'object' || !Array.isArray(next.alerts)) return next;
  const prior = new Map((previous?.alerts || []).filter(alert => alert?.id).map(alert => [alert.id, alert]));
  next.alerts = next.alerts.map(alert => {
    const saved = prior.get(alert?.id);
    if (saved && (saved.generation || 0) !== (alert.generation || 0)) return { ...saved };
    if (saved?.kind === 'drawing' && saved.frequency === 'once_per_bar') {
      const savedBar = saved.lastFiredBarTime ?? -Infinity;
      const nextBar = alert.lastFiredBarTime ?? -Infinity;
      if (savedBar > nextBar || (savedBar === nextBar && saved.lastTriggeredAt)) {
        return {
          ...alert,
          lastFiredBarTime: saved.lastFiredBarTime,
          lastTriggeredAt: saved.lastTriggeredAt,
          triggerPrice: saved.triggerPrice,
          notice: saved.notice,
        };
      }
      return alert;
    }
    if (!saved?.firedAt) return alert;
    // Trigger and delivery status belong to the server, including when a stale
    // browser submits an already-fired alert with an older delivery status.
    return { ...alert, firedAt: saved.firedAt, triggerPrice: saved.triggerPrice, notice: saved.notice };
  });
  return next;
}

export function alertMessage(alert, price) {
  if (alert?.kind === 'drawing') {
    const typeLabel = DRAWING_TYPE_LABELS[alert.drawingName] || '画线';
    const condLabel = DRAWING_CONDITION_LABELS[alert.condition] || 'K线触碰';
    const suffix = alert.message ? ` · ${alert.message}` : '';
    return `画线提醒：${alert.symbol} (${alert.interval || ''}) ${typeLabel} ${condLabel}，触发价 ${price}${suffix}`;
  }
  return `价格提醒：${alert.symbol} 最新价 ${price}，已达到 ${alert.price}`;
}

export function createPriceAlerts({ readState, readPending, readDrawings, updateAlerts, deliver, publish, clock = Date.now, retryMs = 15_000 }) {
  const lastPrice = new Map();
  const lastTime = new Map();
  const lastCandleClose = new Map(); // `${symbol}|${interval}` -> { timestamp, prevClose, close }
  const runs = new Map();
  const crossed = new Map();
  const deliveryQueue = new Set();
  const delivering = new Set();
  const retryTimers = new Map();
  let tail = Promise.resolve();
  let crossingTimer = null;
  let closed = false;

  function retryCrossings() {
    if (closed || crossingTimer) return;
    crossingTimer = setTimeout(() => {
      crossingTimer = null;
      void enqueue([]).catch(retryCrossings);
    }, retryMs);
    crossingTimer.unref?.();
  }

  function retryDelivery(id) {
    if (closed || retryTimers.has(id)) return;
    const timer = setTimeout(() => {
      retryTimers.delete(id);
      queueDelivery(id);
    }, retryMs);
    timer.unref?.();
    retryTimers.set(id, timer);
  }

  function queueDelivery(id) {
    if (closed || delivering.has(id) || retryTimers.has(id)) return;
    deliveryQueue.add(id);
    pumpDeliveries();
  }

  function pumpDeliveries() {
    while (!closed && delivering.size < 3 && deliveryQueue.size) {
      const id = deliveryQueue.values().next().value;
      deliveryQueue.delete(id);
      delivering.add(id);
      void (async () => {
        try {
          const alert = runs.get(id);
          const hasTriggered = Boolean(alert?.firedAt || alert?.lastTriggeredAt);
          if (!hasTriggered || alert.notice !== 'pending') return;
          const result = await deliver(alert, alert.triggerPrice);
          if (!result?.commit) { retryDelivery(id); return; }
          await updateAlerts([{ ...alert, notice: result.notice || 'local' }], { kind: 'delivery' });
          runs.delete(id);
        } catch {
          retryDelivery(id);
        } finally {
          delivering.delete(id);
          pumpDeliveries();
        }
      })();
    }
  }

  async function consider(events) {
    const moves = [];
    const candleMoves = [];

    for (const event of events || []) {
      if (event?.type === 'quote' && typeof event.symbol === 'string' && Number.isFinite(event.quote?.price)) {
        const timestamp = event.quote.timestamp;
        if (Number.isFinite(timestamp)) {
          if (timestamp > clock() + 60000 || timestamp < (lastTime.get(event.symbol) ?? -Infinity)) continue;
          lastTime.set(event.symbol, timestamp);
        }
        const previous = lastPrice.get(event.symbol);
        lastPrice.set(event.symbol, event.quote.price);
        if (Number.isFinite(previous)) {
          moves.push({ symbol: event.symbol, previous, price: event.quote.price, timestamp });
        }
        continue;
      }

      if (event?.type === 'candle' && typeof event.symbol === 'string' && event.candle && Number.isFinite(event.candle.close)) {
        const interval = event.interval || '';
        const key = `${event.symbol}|${interval}`;
        const prevRec = lastCandleClose.get(key);
        let prevClose = event.candle.open;
        if (prevRec) {
          if (event.candle.timestamp > prevRec.timestamp) {
            prevClose = prevRec.close;
            lastCandleClose.set(key, { timestamp: event.candle.timestamp, prevClose: prevRec.close, close: event.candle.close });
          } else if (event.candle.timestamp === prevRec.timestamp) {
            prevClose = prevRec.prevClose;
            prevRec.close = event.candle.close;
          } else {
            continue; // Ignore out-of-order older candle
          }
        } else {
          lastCandleClose.set(key, { timestamp: event.candle.timestamp, prevClose: event.candle.open, close: event.candle.close });
        }
        candleMoves.push({ event, prevClose });
      }
    }

    if (!moves.length && !candleMoves.length && !crossed.size) return;
    const state = await readState();
    const alerts = Array.isArray(state?.alerts) ? state.alerts.slice(0, 100) : [];
    const drawings = (typeof readDrawings === 'function' ? await readDrawings() : null) || state?.drawings || null;
    const byId = new Map(alerts.filter(alert => alert?.id).map(alert => [alert.id, alert]));

    for (const [id, crossing] of crossed) {
      const alert = byId.get(id);
      if (!alert || alert.paused || alert.orphaned || alert.symbol !== crossing.symbol || (alert.generation || 0) !== crossing.generation) {
        crossed.delete(id);
        continue;
      }
      if (alert.kind === 'drawing') {
        if (alert.frequency === 'once' && alert.firedAt) crossed.delete(id);
        else if (alert.frequency === 'once_per_bar' && crossing.barTimestamp !== null && alert.lastFiredBarTime === crossing.barTimestamp) crossed.delete(id);
      } else if (alert.firedAt || alert.price !== crossing.target) {
        crossed.delete(id);
      }
    }

    for (const move of moves) {
      const hits = evaluateAlerts(
        alerts,
        { type: 'quote', symbol: move.symbol, quote: { price: move.price, timestamp: move.timestamp ?? clock() } },
        move.previous,
        { drawings, withDetail: true, now: clock() },
      );
      for (const hit of hits) {
        const alert = hit.alert;
        if (!crossed.has(alert.id)) {
          crossed.set(alert.id, {
            symbol: alert.symbol,
            target: alert.price,
            price: hit.triggerPrice ?? move.price,
            barTimestamp: hit.barTimestamp ?? null,
            generation: alert.generation || 0,
            kind: alert.kind || 'price',
          });
        }
      }
    }

    for (const { event, prevClose } of candleMoves) {
      const hits = evaluateAlerts(alerts, event, prevClose, { drawings, withDetail: true, now: clock() });
      for (const hit of hits) {
        const alert = hit.alert;
        if (!crossed.has(alert.id)) {
          crossed.set(alert.id, {
            symbol: alert.symbol,
            target: alert.price,
            price: hit.triggerPrice ?? event.candle.close,
            barTimestamp: hit.barTimestamp ?? event.candle.timestamp ?? null,
            generation: alert.generation || 0,
            kind: 'drawing',
          });
        }
      }
    }

    for (const [id, crossing] of crossed) {
      const alert = byId.get(id);
      if (!alert || alert.paused || alert.orphaned) continue;
      const isOncePerBar = alert.kind === 'drawing' && alert.frequency === 'once_per_bar';
      if (!isOncePerBar && alert.firedAt) continue;
      if (isOncePerBar && crossing.barTimestamp !== null && alert.lastFiredBarTime === crossing.barTimestamp) continue;

      try {
        const now = clock();
        const fired = isOncePerBar
          ? { ...alert, firedAt: null, lastFiredBarTime: crossing.barTimestamp, lastTriggeredAt: now, triggerPrice: crossing.price, notice: 'pending' }
          : { ...alert, firedAt: now, lastTriggeredAt: now, ...(crossing.barTimestamp !== null ? { lastFiredBarTime: crossing.barTimestamp } : {}), triggerPrice: crossing.price, notice: 'pending' };
        const committed = await updateAlerts([fired], { kind: 'trigger' });
        crossed.delete(id);
        // The server rechecks the alert under its state-write lock; it may have
        // been edited, paused, deleted or fired since the quote/candle was evaluated.
        if (committed === false || (Array.isArray(committed) && !committed.some(item => item.id === id))) continue;
        try { publish?.({ type: 'alert', symbol: fired.symbol, alert: fired }); } catch { /* The persisted alert is already available through the alert stream. */ }
        const key = alertRunKey(fired);
        runs.set(key, fired);
        queueDelivery(key);
      } catch {
        // Keep the crossing and retry even if there are no further quotes.
        retryCrossings();
      }
    }
  }

  function enqueue(events) {
    const run = tail.then(() => consider(events));
    tail = run.catch(() => {});
    return run;
  }

  return {
    onEvent(event) {
      if (event?.type === 'quote' || event?.type === 'candle') void enqueue([event]);
    },
    scan(events) { return enqueue(events || []); },
    async recover() {
      const pending = readPending ? await readPending() : (await readState())?.alerts;
      for (const alert of pending || []) {
        if (alert?.id && (alert.firedAt || alert.lastTriggeredAt) && alert.notice === 'pending') {
          const key = alertRunKey(alert);
          runs.set(key, alert);
          queueDelivery(key);
        }
      }
    },
    close() {
      closed = true;
      clearTimeout(crossingTimer);
      for (const timer of retryTimers.values()) clearTimeout(timer);
      retryTimers.clear();
      deliveryQueue.clear();
    },
  };
}
