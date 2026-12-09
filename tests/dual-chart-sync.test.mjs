import test from 'node:test';
import assert from 'node:assert/strict';

import {
  WORKSPACE_SETTING_FIELDS,
  validateSetting,
  settingsOperations,
} from '../src/workspace-settings.js';
import { LiveFeed, buildLiveFeedStreamPlans } from '../src/live-feed.js';
import { symbolMark, activateSymbolMarks } from '../src/symbol-mark.js';
import { tradingViewInstrument } from '../src/tradingview-symbols.js';

test('workspace-settings includes and validates secondarySymbol cleanly', () => {
  assert.ok(WORKSPACE_SETTING_FIELDS.includes('secondarySymbol'));

  for (const ok of ['', null, 'XAUUSD', 'TV:TVC:DXY', 'BINANCE:MUUSDT', 'TV:NASDAQ:NVDA', '0700.HK', '^GSPC']) {
    assert.doesNotThrow(() => validateSetting('field', 'secondarySymbol', ok), `expected valid: ${ok}`);
  }

  for (const bad of [' BTCUSDT', 'BTCUSDT ', 'BTC|ETH', 'BTC\nUSDT', '../etc', 'A'.repeat(81), 123, { symbol: 'BTC' }]) {
    assert.throws(() => validateSetting('field', 'secondarySymbol', bad), /对照图标的代码无效/, `expected invalid: ${String(bad)}`);
  }

  const ops = settingsOperations(
    { fields: { secondarySymbol: '' }, preferences: {} },
    { fields: { secondarySymbol: 'TV:NASDAQ:NVDA' }, preferences: {} },
  );
  assert.equal(ops.length, 1);
  assert.equal(ops[0].key, 'secondarySymbol');
  assert.equal(ops[0].value, 'TV:NASDAQ:NVDA');
});

test('buildLiveFeedStreamPlans handles linked vs independent secondarySymbol and enforces 50-slot cap', () => {
  const manySymbols = Array.from({ length: 65 }, (_, i) => `SYM${i}USDT`);

  // 1. Single chart (no secondary) -> reserves 1 slot (49 watch slots on primary)
  const single = buildLiveFeedStreamPlans('BTCUSDT', '1h', manySymbols, null, null);
  assert.equal(single.reserved, 1);
  assert.equal(single.primaryParams.secondaryInterval, undefined);
  assert.equal(single.primaryParams.secondarySymbol, undefined);
  assert.equal(single.primaryParams.symbols.split(',').length, 49);
  assert.equal(single.extraPlans.length, 1);
  assert.equal(single.extraPlans[0].symbols.split(',').length, 16);

  // 2. Linked dual chart (same symbol, different interval) -> reserves 2 slots (48 watch slots)
  const linked = buildLiveFeedStreamPlans('BTCUSDT', '1h', manySymbols, '4h', 'BTCUSDT');
  assert.equal(linked.reserved, 2);
  assert.equal(linked.primaryParams.secondaryInterval, '4h');
  assert.equal(linked.primaryParams.secondarySymbol, undefined);
  assert.equal(linked.primaryParams.symbols.split(',').length, 48);

  // 3. Independent dual chart (different symbol, EVEN WITH SAME INTERVAL 4h!) -> reserves 3 slots (47 watch slots) & deduplicates secSym from watch
  const indep = buildLiveFeedStreamPlans('TV:TVC:DXY', '4h', ['NVDA', 'XAUUSD', ...manySymbols], '4h', 'NVDA');
  assert.equal(indep.reserved, 3);
  assert.equal(indep.primaryParams.secondaryInterval, '4h');
  assert.equal(indep.primaryParams.secondarySymbol, 'NVDA');
  const primaryWatch = indep.primaryParams.symbols.split(',').filter(Boolean);
  assert.equal(primaryWatch.length, 47);
  assert.ok(!primaryWatch.includes('NVDA'), 'secondarySymbol must not be duplicated in watch symbols');
  assert.ok(indep.reserved + primaryWatch.length <= 50, 'total primary /api/stream requests must never exceed 50');
});

test('LiveFeed.connect passes secondarySymbol in EventSource URL and reconnects when secondarySymbol changes', () => {
  const opened = [];
  const origEventSource = globalThis.EventSource;
  const origWebSocket = globalThis.WebSocket;
  class StubEventSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
      opened.push(this);
    }
    addEventListener() {}
    close() { this.closed = true; }
  }
  globalThis.EventSource = StubEventSource;
  globalThis.WebSocket = undefined;
  try {
    const feed = new LiveFeed({ event() {}, status() {} });
    feed.connect('BTCUSDT', '4h', ['ETHUSDT', 'NVDA'], '4h', 'NVDA');
    assert.equal(opened.length, 1);
    const params1 = new URLSearchParams(opened[0].url.split('?')[1]);
    assert.equal(params1.get('symbol'), 'BTCUSDT');
    assert.equal(params1.get('interval'), '4h');
    assert.equal(params1.get('secondarySymbol'), 'NVDA');
    assert.equal(params1.get('secondaryInterval'), '4h');
    assert.equal(params1.get('symbols'), 'ETHUSDT');

    // Same arguments -> idempotent no reconnect
    feed.connect('BTCUSDT', '4h', ['ETHUSDT', 'NVDA'], '4h', 'NVDA');
    assert.equal(opened.length, 1);

    // Change secondarySymbol -> closes previous and reconnects with new symbol
    feed.connect('BTCUSDT', '4h', ['ETHUSDT', 'NVDA'], '4h', 'XAUUSD');
    assert.equal(opened.length, 2);
    assert.equal(opened[0].closed, true);
    const params2 = new URLSearchParams(opened[1].url.split('?')[1]);
    assert.equal(params2.get('secondarySymbol'), 'XAUUSD');
    assert.equal(params2.get('symbols'), 'ETHUSDT,NVDA');

    feed.close();
  } finally {
    globalThis.EventSource = origEventSource;
    globalThis.WebSocket = origWebSocket;
  }
});

test('symbolMark provides crisp bordered monograms and activateSymbolMarks drops empty/broken images idempotently', () => {
  const mark = symbolMark('NOICON');
  assert.match(mark, /generated-mark/);
  assert.match(mark, /stroke="rgba\(15,23,42,\.22\)"/);
  assert.match(mark, />NO<\/text>/);

  // Verify activateSymbolMarks drops images with naturalWidth === 0 on load and is idempotent on repeated calls
  const listeners = {};
  let bindCount = 0;
  const img = {
    complete: false,
    naturalWidth: 0,
    naturalHeight: 0,
    removed: false,
    addEventListener(type, fn) { bindCount++; listeners[type] = fn; },
    remove() { this.removed = true; },
  };
  const root = { querySelectorAll: () => [img] };
  activateSymbolMarks(root);
  activateSymbolMarks(root); // Second call must not duplicate listeners
  assert.equal(bindCount, 2);
  assert.equal(img.removed, false);
  listeners.load();
  assert.equal(img.removed, true);
});

test('tradingViewInstrument safely handles null/undefined metadata without throwing', () => {
  const gold = tradingViewInstrument('TV:TVC:GOLD', null);
  assert.equal(gold.symbol, 'TV:TVC:GOLD');
  assert.equal(gold.ticker, 'GOLD');
  assert.equal(gold.exchange, 'TVC');
  assert.equal(tradingViewInstrument('TV:COINBASE:BTCUSD', undefined).market, 'crypto');
});
