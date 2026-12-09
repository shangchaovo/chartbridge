import { openEventSource } from './event-source.js';

export function buildLiveFeedStreamPlans(symbol, interval, symbols = [], secondaryInterval = null, secondarySymbol = null) {
  const secSym = typeof secondarySymbol === 'string' && secondarySymbol.trim() && !secondarySymbol.startsWith('CSV:')
    ? secondarySymbol.trim()
    : symbol;
  const needSecondaryCandle = Boolean(secondaryInterval && (secSym !== symbol || secondaryInterval !== interval));
  const needSecondaryQuote = Boolean(secondaryInterval && secSym !== symbol);
  const watch = [...new Set(symbols)].filter(s => s && s !== symbol && (!needSecondaryQuote || s !== secSym) && !s.startsWith('CSV:'));
  const reserved = 1 + (needSecondaryCandle ? 1 : 0) + (needSecondaryQuote ? 1 : 0);
  const primaryCap = Math.max(0, 50 - reserved);
  const primaryParams = {
    symbol,
    interval,
    ...(needSecondaryCandle ? { secondaryInterval } : {}),
    ...(needSecondaryQuote ? { secondarySymbol: secSym } : {}),
    symbols: watch.splice(0, primaryCap).join(','),
  };
  const extraPlans = [];
  while (watch.length) {
    extraPlans.push({ quotesOnly: '1', symbols: watch.splice(0, 50).join(',') });
  }
  return { primaryParams, extraPlans, reserved, secondarySymbol: secSym };
}

export class LiveFeed {
  constructor({ event, status }) { this.event = event; this.status = status; this.watchSources = []; this.generation = 0; }
  connect(symbol, interval, symbols = [], secondaryInterval = null, secondarySymbol = null) {
    const secSym = typeof secondarySymbol === 'string' && secondarySymbol.trim() ? secondarySymbol.trim() : symbol;
    const key = JSON.stringify([symbol, interval, symbols, secondaryInterval, secSym]);
    if (this.key === key && this.source) return;
    this.close();
    this.key = key;
    const generation = this.generation, active = () => generation === this.generation;
    const { primaryParams, extraPlans } = buildLiveFeedStreamPlans(symbol, interval, symbols, secondaryInterval, secSym);
    const open = (params, types) => {
      const source = openEventSource(`/api/stream?${new URLSearchParams(params)}`, types);
      for (const type of types) {
        source.addEventListener(type, message => {
          if (!active()) return;
          try {
            const data = JSON.parse(message.data);
            if (type === 'status') this.status(data);
            else this.event(data);
          } catch { /* Ignore invalid records. */ }
        });
      }
      return source;
    };
    this.source = open(primaryParams, ['candle', 'quote', 'status', 'alert']);
    for (const extra of extraPlans) this.watchSources.push(open(extra, ['quote']));
    this.source.onopen = () => { if (active()) this.status({ provider: 'connection', status: 'connected' }); };
    this.source.onerror = () => { if (active()) this.status({ provider: 'connection', status: 'reconnecting', message: '连接中断，正在重新连接。' }); };
  }
  close() {
    this.generation++;
    this.source?.close();
    for (const source of this.watchSources) source.close();
    this.watchSources = [];
    this.source = null;
    this.key = null;
  }
}
