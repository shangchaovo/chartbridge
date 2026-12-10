import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { TradingViewFeed, tvQuoteSymbol, isCrossBasisQuote } from '../server/tradingview-feed.mjs';
import { MarketHub } from '../server/market-hub.mjs';

test('tvQuoteSymbol maps TVC sovereign bond codes to *Y yield tickers while leaving indices/stocks untouched', () => {
  assert.equal(tvQuoteSymbol('TVC:US30'), 'TVC:US30Y');
  assert.equal(tvQuoteSymbol('TV:TVC:US10'), 'TVC:US10Y');
  assert.equal(tvQuoteSymbol('TVC:US02'), 'TVC:US02Y');
  assert.equal(tvQuoteSymbol('TVC:US05'), 'TVC:US05Y');
  assert.equal(tvQuoteSymbol('TVC:US20'), 'TVC:US20Y');
  assert.equal(tvQuoteSymbol('TVC:DE10'), 'TVC:DE10Y');
  assert.equal(tvQuoteSymbol('TVC:JP10'), 'TVC:JP10Y');
  assert.equal(tvQuoteSymbol('TVC:GB10'), 'TVC:GB10Y');
  assert.equal(tvQuoteSymbol('TVC:CN10'), 'TVC:CN10Y');
  assert.equal(tvQuoteSymbol('TVC:FOOBOND', { type: 'bond' }), 'TVC:FOOBONDY');

  // Already suffixed or non-bond symbols stay untouched
  assert.equal(tvQuoteSymbol('TVC:US30Y'), 'TVC:US30Y');
  assert.equal(tvQuoteSymbol('TVC:DXY'), 'TVC:DXY');
  assert.equal(tvQuoteSymbol('TVC:USOIL'), 'TVC:USOIL');
  assert.equal(tvQuoteSymbol('TVC:DE40'), 'TVC:DE40');
  assert.equal(tvQuoteSymbol('TVC:EU50'), 'TVC:EU50');
  assert.equal(tvQuoteSymbol('TV:NASDAQ:NVDA'), 'NASDAQ:NVDA');
  assert.equal(tvQuoteSymbol('TV:BINANCE:BTCUSDT.P'), 'BINANCE:BTCUSDT.P');
});

test('isCrossBasisQuote flags >2.5x bond-price vs yield mismatch and allows normal ticks', () => {
  assert.equal(isCrossBasisQuote(100.86, 5.32), true);
  assert.equal(isCrossBasisQuote(5.32, 100.86), true);
  assert.equal(isCrossBasisQuote(5.35, 5.32), false);
  assert.equal(isCrossBasisQuote(5.35, null), false);
});

test('TradingViewFeed maps TV:TVC:US30 quotes to TVC:US30Y and suppresses cross-basis 100.86 ticks with candle fallback', async () => {
  const watchedQuoteSymbols = [];
  const getQuoteCalls = [];
  let emitQuote = null;
  let emitCandles = null;
  const published = [];

  const mockApi = {
    getCandles: async () => [
      { time: 1796800000, open: 5.30, high: 5.33, low: 5.29, close: 5.31, volume: 0 },
      { time: 1796800900, open: 5.31, high: 5.34, low: 5.30, close: 5.32, volume: 0 },
    ],
    getSymbolInfo: async () => ({ full_name: 'TVC:US30', type: 'bond', exchange: 'TVC' }),
    getQuote: async ({ symbol }) => {
      getQuoteCalls.push(symbol);
      return { lp: 5.318, ch: -0.017, chp: -0.32 };
    },
    watchQuotes: async ({ symbols }, { onData }) => {
      watchedQuoteSymbols.push(symbols);
      emitQuote = onData;
      return { stop: async () => {}, closed: new Promise(() => {}) };
    },
    watchCandles: async (_opts, { onData }) => {
      emitCandles = onData;
      return { stop: async () => {}, closed: new Promise(() => {}) };
    },
  };

  const feed = new TradingViewFeed({ config: () => ({}), api: mockApi, publish: e => published.push(e) });
  try {
    // 1. candles() records lastBarClose = 5.32
    const snap = await feed.candles({ symbol: 'TV:TVC:US30', interval: '15m', limit: 2 });
    assert.equal(snap.candles.at(-1).close, 5.32);

    // 2. query('quote') queries TVC:US30Y upstream while preserving original symbol
    const qRes = await feed.query('quote', { symbol: 'TV:TVC:US30' });
    assert.deepEqual(getQuoteCalls, ['TVC:US30Y']);
    assert.equal(qRes.symbol, 'TVC:US30');
    assert.equal(qRes.quote.lp, 5.318);

    // 3. reconcile subscribes watchQuotes to TVC:US30Y and watchCandles to TVC:US30
    feed.reconcile([
      { symbol: 'TV:TVC:US30' },
      { symbol: 'TV:TVC:US30', interval: '15m' },
    ]);
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(watchedQuoteSymbols, [['TVC:US30Y']]);

    // Valid yield tick passes through under original symbol TV:TVC:US30
    emitQuote('TVC:US30Y', { lp: 5.318, prev_close_price: 5.335, ch: -0.017, chp: -0.32, lp_time: 1796801000 });
    const goodQuotes = published.filter(e => e.type === 'quote');
    assert.equal(goodQuotes.length, 1);
    assert.equal(goodQuotes[0].symbol, 'TV:TVC:US30');
    assert.equal(goodQuotes[0].quote.price, 5.318);

    // Poisoned cross-basis 100.86 tick MUST be suppressed
    emitQuote('TVC:US30', { lp: 100.86, prev_close_price: 100.59, ch: 0.27, chp: 0.27, lp_time: 1796801060 });
    assert.equal(published.filter(e => e.type === 'quote').length, 1, '100.86 cross-basis quote must be dropped');

    // Once suppressed, watchCandles emits a consistent bar-derived yield quote
    emitCandles([
      { time: 1796800000, open: 5.30, high: 5.33, low: 5.29, close: 5.32, volume: 0 },
      { time: 1796800900, open: 5.32, high: 5.35, low: 5.31, close: 5.335, volume: 0 },
    ]);
    const afterCandleQuotes = published.filter(e => e.type === 'quote');
    assert.equal(afterCandleQuotes.length, 2);
    assert.equal(afterCandleQuotes[1].quote.price, 5.335);
    assert.equal(afterCandleQuotes[1].quote.changePeriod, 'bar');
  } finally {
    feed.close();
  }
});

test('MarketHub blocks >2.5x cross-basis quote from reaching quotes cache, SSE subscribers, and priceAlerts', () => {
  const clientEvents = [];
  const alertEvents = [];
  const hub = new MarketHub({
    socketFactory: () => new EventEmitter(),
    publicQuotes: async () => [],
    longportKeys: null,
    onEvent: e => alertEvents.push(e),
  });
  try {
    hub.subscribe([{ symbol: 'TV:TVC:US30', interval: '15m' }], e => clientEvents.push(e));
    // First establish yield candle close (~5.32)
    hub.publish({
      type: 'candle',
      symbol: 'TV:TVC:US30',
      interval: '15m',
      candle: { timestamp: 1796800900000, open: 5.31, high: 5.34, low: 5.30, close: 5.32, volume: 0 },
      meta: { provider: 'tradingview', sourceTime: 1796800900000 },
    });

    // Poisoned 100.86 bond clean-price quote MUST be dropped before cache, SSE clients, and priceAlerts
    hub.publish({
      type: 'quote',
      symbol: 'TV:TVC:US30',
      quote: { price: 100.86, change: 0.27, changePercent: 0.27, timestamp: 1796801000000 },
      meta: { provider: 'tradingview', sourceTime: 1796801000000 },
    });
    assert.equal(hub.quotes.has('TV:TVC:US30'), false);
    assert.equal(clientEvents.filter(e => e.type === 'quote').length, 0);
    assert.equal(alertEvents.filter(e => e.type === 'quote').length, 0);

    // Valid yield quote (5.35) passes through to cache, SSE clients, and priceAlerts
    hub.publish({
      type: 'quote',
      symbol: 'TV:TVC:US30',
      quote: { price: 5.35, change: 0.03, changePercent: 0.56, timestamp: 1796801060000 },
      meta: { provider: 'tradingview', sourceTime: 1796801060000 },
    });
    assert.equal(hub.quotes.get('TV:TVC:US30')?.quote.price, 5.35);
    assert.equal(clientEvents.filter(e => e.type === 'quote').length, 1);
    assert.equal(alertEvents.filter(e => e.type === 'quote').length, 1);
  } finally {
    hub.close();
  }
});
