import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  initCorporateActions,
  seedCorporateActions,
  seedContractClassification,
  resolveCorporateActionTarget,
  isPriceConsistentWithUnderlying,
  parseYahooCorporateActions,
  applySplitAdjustment,
  applyDividendAdjustment,
  detectCryptoRedenomination,
  detectStaleCacheSeam,
  healSplitSeamsInSeries,
  adjustCandlesView,
  runCorporateActionsMigration,
} from '../server/corporate-actions.mjs';
import { createHistoryStore } from '../server/history-store.mjs';
import { fetchLongportCandles, pbFields, pbStr, pbInt } from '../server/longport-feeds.mjs';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

function makeBar(ts, open, high, low, close, volume = 100, turnover = null) {
  return {
    timestamp: ts,
    open,
    high,
    low,
    close,
    volume,
    ...(turnover != null ? { turnover } : {}),
  };
}

test('resolveCorporateActionTarget maps *BUSDT stock tokens, equities, LongPort, TV, perps and excludes crypto/futures/indices', () => {
  // Binance Spot *BUSDT stock tokens
  assert.equal(resolveCorporateActionTarget('SNDKBUSDT').underlying, 'SNDK');
  assert.equal(resolveCorporateActionTarget('SNDKBUSDT').category, 'binance-stock-token');
  assert.equal(resolveCorporateActionTarget('MUBUSDT').underlying, 'MU');
  assert.equal(resolveCorporateActionTarget('CRWDBUSDT').underlying, 'CRWD');
  assert.equal(resolveCorporateActionTarget('KORUBUSDT').underlying, 'KORU');
  assert.equal(resolveCorporateActionTarget('BRKBBUSDT').underlying, 'BRK-B');
  assert.equal(resolveCorporateActionTarget('BBBUSDT').underlying, 'BB');

  // Real crypto coins ending in BUSDT MUST be excluded from stock-token handling
  for (const sym of ['BNBUSDT', 'ARBUSDT', 'CKBUSDT', 'DGBUSDT', 'BBUSDT', 'SHIBUSDT', 'TRBUSDT', 'YBUSDT']) {
    const t = resolveCorporateActionTarget(sym);
    assert.equal(t.category, 'crypto', `${sym} should be crypto`);
    assert.equal(t.underlying, null, `${sym} should have null underlying`);
  }

  // Perps & legacy underscore dirs
  assert.equal(resolveCorporateActionTarget('BINANCE:SNDKUSDT').underlying, 'SNDK');
  assert.equal(resolveCorporateActionTarget('TV:BINANCE:SNDKUSDT.P').underlying, 'SNDK');
  assert.equal(resolveCorporateActionTarget('TV:BINANCE:SKHYNIXUSDT.P').underlying, '000660.KS');
  assert.equal(resolveCorporateActionTarget('BINANCE_CRWDUSDT').underlying, 'CRWD');
  assert.equal(resolveCorporateActionTarget('BINANCE:XAUUSDT').category, 'none');
  assert.equal(resolveCorporateActionTarget('BINANCE:BTCUSDT').category, 'crypto');
  assert.equal(resolveCorporateActionTarget('TV:BINANCE:PENDLEUSDT').category, 'crypto');
  assert.equal(resolveCorporateActionTarget('TV:BINANCE:PUMPUSDT').category, 'crypto');
  assert.equal(resolveCorporateActionTarget('TV:BINANCE:TAOU').category, 'crypto');
  assert.equal(resolveCorporateActionTarget('TV:BINANCE:LTCUSD.P').category, 'crypto');

  // Equities, HK, A-shares, LongPort, TV
  assert.equal(resolveCorporateActionTarget('AAPL', { provider: 'yahoo' }).sourceAdjustment, 'split-adjusted');
  assert.equal(resolveCorporateActionTarget('002594.SZ', { provider: 'sina' }).sourceAdjustment, 'unadjusted');
  assert.equal(resolveCorporateActionTarget('0700.HK', { provider: 'yahoo' }).underlying, '0700.HK');
  assert.equal(resolveCorporateActionTarget('LONGPORT:NVDA', { priceBasis: 'forward-adjusted' }).sourceAdjustment, 'native-forward');
  assert.equal(resolveCorporateActionTarget('LONGPORT:00700').underlying, '0700.HK');
  assert.equal(resolveCorporateActionTarget('TV:NASDAQ:NVDA').underlying, 'NVDA');
  assert.equal(resolveCorporateActionTarget('TV:HKEX:700').underlying, '0700.HK');

  // Non-equity guardrails
  for (const sym of ['BZT_F', '_VIX', '^GSPC', 'GC=F', 'EURUSD=X', 'TV:TVC:USOIL', 'PYTH:XAUUSD', 'SINA:AU0', 'TQ:SHFE.au2506']) {
    assert.equal(resolveCorporateActionTarget(sym).category, 'none', `${sym} should be none`);
  }
});

test('isPriceConsistentWithUnderlying accepts live price OR pre-split cumulative factor (fixes MSTR/NVDA mismatchAt)', () => {
  const nvdaSplits = [
    { date: Date.UTC(2021, 6, 20), num: 4, den: 1, ratio: '4:1' },
    { date: Date.UTC(2024, 5, 10), num: 10, den: 1, ratio: '10:1' },
  ];
  assert.equal(isPriceConsistentWithUnderlying(132.82, 132.82, nvdaSplits), true);
  assert.equal(isPriceConsistentWithUnderlying(1320, 132.82, nvdaSplits), true); // 10× pre-split
  assert.equal(isPriceConsistentWithUnderlying(5300, 132.82, nvdaSplits), true); // 40× cumulative
  assert.equal(isPriceConsistentWithUnderlying(0.00001, 15.0, []), false); // SHIBUSDT vs SHI rejected
});

test('SNDKBUSDT 8:1 delayed halt split adjusts cleanly in forward mode and stays raw in none mode', async () => {
  await initCorporateActions(null);
  const splitDate = Date.UTC(2026, 10, 20, 14, 30); // 2026-11-20T14:30Z Yahoo open
  seedCorporateActions('SNDK', {
    quoteType: 'EQUITY',
    price: 93.725,
    splits: [{ date: splitDate, num: 8, den: 1, ratio: '8:1' }],
    dividends: [],
  });

  // 复现真实 SNDKBUSDT 4h 停牌切换：00:00Z 747.36 -> 12:00Z 88.00
  const rawBars = [
    makeBar(Date.UTC(2026, 10, 19, 16, 0), 740, 752, 738, 745, 10, 7450),
    makeBar(Date.UTC(2026, 10, 19, 20, 0), 745, 750, 741, 748, 12, 8976),
    makeBar(Date.UTC(2026, 10, 20, 0, 0), 748, 755, 744, 747.36, 15, 11210.4),
    makeBar(Date.UTC(2026, 10, 20, 12, 0), 88.0, 90.8, 79.61, 81.55, 200, 16310),
    makeBar(Date.UTC(2026, 10, 20, 16, 0), 81.55, 92.0, 81.0, 90.5, 180, 16290),
  ];

  const forward = await adjustCandlesView({
    symbol: 'SNDKBUSDT',
    interval: '4h',
    candles: rawBars,
    meta: { provider: 'binance', priceBasis: 'spot' },
    adjust: 'forward',
    allowNetwork: false,
  });

  assert.equal(forward.meta.adjustMode, 'forward');
  assert.equal(forward.meta.splitAdjusted, true);
  assert.equal(forward.meta.dividendAdjusted, false);
  assert.equal(forward.meta.corporateActions.underlying, 'SNDK');
  assert.equal(forward.meta.corporateActions.splitsCount, 1);
  assert.equal(forward.meta.corporateActions.cumulativeSplitFactor, 8);

  // Pre-split close 747.36 / 8 = 93.42, volume 15 * 8 = 120, turnover unchanged
  assert.ok(Math.abs(forward.candles[2].close - 93.42) < 1e-6);
  assert.equal(forward.candles[2].volume, 120);
  assert.equal(forward.candles[2].turnover, 11210.4);
  // Post-split bars untouched
  assert.equal(forward.candles[3].open, 88.0);
  assert.equal(forward.candles[4].close, 90.5);

  // Max adjacent close jump must be < 15% (no 747 -> 88 cliff!)
  for (let i = 1; i < forward.candles.length; i += 1) {
    const jump = Math.abs(forward.candles[i].close / forward.candles[i - 1].close - 1);
    assert.ok(jump < 0.15, `unexpected jump ${(jump * 100).toFixed(1)}% at idx ${i}`);
  }

  // adjust=none returns exact raw unadjusted bars
  const rawView = await adjustCandlesView({
    symbol: 'SNDKBUSDT',
    interval: '4h',
    candles: rawBars,
    meta: { provider: 'binance', priceBasis: 'spot' },
    adjust: 'none',
    allowNetwork: false,
  });
  assert.equal(rawView.meta.adjustMode, 'none');
  assert.equal(rawView.meta.splitAdjusted, false);
  assert.equal(rawView.candles[2].close, 747.36);
  assert.equal(rawView.candles[3].open, 88.0);
});

test('TV:BINANCE:SNDKUSDT.P paged before fetches never double-adjust (1/8x bug permanently eliminated)', async () => {
  await initCorporateActions(null);
  seedContractClassification('SNDKUSDT', { base: 'SNDK', equity: true });
  const splitDate = Date.UTC(2026, 10, 20, 14, 30);
  seedCorporateActions('SNDK', {
    quoteType: 'EQUITY',
    price: 93.725,
    splits: [{ date: splitDate, num: 8, den: 1, ratio: '8:1' }],
    dividends: [],
  });

  // Page 1 (latest window crossing split): raw stored bars
  const page1Raw = [
    makeBar(Date.UTC(2026, 10, 19, 20, 0), 740, 750, 735, 747, 10),
    makeBar(Date.UTC(2026, 10, 20, 12, 0), 93.0, 95.0, 91.0, 93.5, 80),
  ];
  // Page 2 (older before window strictly earlier than switchTs): raw stored bars
  const page2Raw = [
    makeBar(Date.UTC(2026, 6, 28, 4, 0), 720, 730, 710, 728, 12),
    makeBar(Date.UTC(2026, 6, 28, 8, 0), 728, 744, 725, 736, 14),
  ];

  const v1 = await adjustCandlesView({ symbol: 'TV:BINANCE:SNDKUSDT.P', interval: '4h', candles: page1Raw, meta: { provider: 'tradingview' }, adjust: 'forward', allowNetwork: false });
  assert.ok(Math.abs(v1.candles[0].close - 747 / 8) < 1e-6);

  // Calling page2 repeatedly on raw storage always yields 1/8 (91.0, 92.0), NEVER 1/64 (11.375)
  const v2a = await adjustCandlesView({ symbol: 'TV:BINANCE:SNDKUSDT.P', interval: '4h', candles: page2Raw, meta: { provider: 'tradingview' }, adjust: 'forward', allowNetwork: false });
  const v2b = await adjustCandlesView({ symbol: 'TV:BINANCE:SNDKUSDT.P', interval: '4h', candles: page2Raw, meta: { provider: 'tradingview' }, adjust: 'forward', allowNetwork: false });

  assert.ok(Math.abs(v2a.candles[0].close - 91.0) < 1e-6);
  assert.ok(Math.abs(v2a.candles[1].close - 92.0) < 1e-6);
  assert.deepEqual(v2a.candles, v2b.candles);

  // If upstream TradingView ALREADY returns split-adjusted bars across the boundary,
  // older before pages MUST ALSO be skipped (no 1/8x second adjustment!).
  await initCorporateActions(null);
  seedContractClassification('SNDKUSDT', { base: 'SNDK', equity: true });
  seedCorporateActions('SNDK', {
    quoteType: 'EQUITY',
    price: 93.725,
    splits: [{ date: splitDate, num: 8, den: 1, ratio: '8:1' }],
    dividends: [],
  });
  const tvAlreadyAdjLatest = [
    makeBar(Date.UTC(2026, 10, 19, 20, 0), 92.5, 94.0, 91.5, 93.4, 80),
    makeBar(Date.UTC(2026, 10, 20, 12, 0), 93.0, 95.0, 91.0, 93.5, 80),
  ];
  const tvAlreadyAdjOlder = [
    makeBar(Date.UTC(2026, 10, 5, 4, 0), 124.0, 126.0, 123.0, 125.17, 100),
    makeBar(Date.UTC(2026, 10, 5, 8, 0), 125.0, 125.5, 103.5, 104.14, 120),
  ];
  const tvLatest = await adjustCandlesView({ symbol: 'TV:BINANCE:SNDKUSDT.P', interval: '4h', candles: tvAlreadyAdjLatest, meta: { provider: 'tradingview' }, adjust: 'forward', allowNetwork: false });
  assert.equal(tvLatest.meta.splitAdjusted, true);
  assert.equal(tvLatest.candles[0].close, 93.4);
  const tvOlder = await adjustCandlesView({ symbol: 'TV:BINANCE:SNDKUSDT.P', interval: '4h', candles: tvAlreadyAdjOlder, meta: { provider: 'tradingview' }, adjust: 'forward', allowNetwork: false });
  assert.equal(tvOlder.meta.splitAdjusted, true);
  assert.equal(tvOlder.candles[0].close, 125.17);
  // adjust=none on upstream-adjusted TV:BINANCE:SNDKUSDT.P reverses split for parity with TV:NASDAQ:*
  const tvNone = await adjustCandlesView({ symbol: 'TV:BINANCE:SNDKUSDT.P', interval: '4h', candles: tvAlreadyAdjLatest, meta: { provider: 'tradingview' }, adjust: 'none', allowNetwork: false });
  assert.equal(tvNone.meta.splitAdjusted, false);
  assert.ok(Math.abs(tvNone.candles[0].close - 93.4 * 8) < 1e-6);
  assert.equal(tvNone.candles[1].close, 93.5);
});

test('Yahoo splits + multiplicative cash dividends work identically across 15m, 4h, 1d and Sina A-shares', async () => {
  await initCorporateActions(null);
  const t1 = Date.UTC(2025, 6, 28, 1, 30);
  const tEx = Date.UTC(2025, 6, 29, 1, 30);
  const t2 = Date.UTC(2025, 6, 30, 1, 30);

  // Verify parseYahooCorporateActions computes prevClose & divFactor cleanly
  const parsed = parseYahooCorporateActions({
    chart: {
      result: [{
        meta: { instrumentType: 'EQUITY', regularMarketPrice: 100 },
        timestamp: [t1 / 1000, tEx / 1000, t2 / 1000],
        indicators: { quote: [{ close: [100, 98, 99] }] },
        events: {
          splits: { s1: { date: tEx / 1000, numerator: 3, denominator: 1, splitRatio: '3:1' } },
          dividends: { d1: { date: tEx / 1000, amount: 2.0 } },
        },
      }],
    },
  });
  assert.equal(parsed.splits.length, 1);
  assert.equal(parsed.dividends.length, 1);
  assert.equal(parsed.dividends[0].prevClose, 100);
  assert.ok(Math.abs(parsed.dividends[0].factor - 0.98) < 1e-6);

  seedCorporateActions('002594.SZ', parsed);

  // 1. Yahoo split-adjusted bars across 15m, 4h, 1d -> dividend multiplier 0.98 applied before tEx, volume untouched
  for (const iv of ['15m', '4h', '1d']) {
    const yahooBars = [
      makeBar(t1, 99, 101, 98, 100, 500),
      makeBar(tEx, 98, 99, 97, 98, 600),
      makeBar(t2, 98, 100, 97, 99, 550),
    ];
    const fwd = await adjustCandlesView({ symbol: '002594.SZ', interval: iv, candles: yahooBars, meta: { provider: 'yahoo' }, adjust: 'forward', allowNetwork: false });
    assert.equal(fwd.meta.dividendAdjusted, true, `${iv} dividendAdjusted`);
    assert.ok(Math.abs(fwd.candles[0].close - 98.0) < 1e-6, `${iv} pre-exDate scaled by 0.98`);
    assert.equal(fwd.candles[0].volume, 500, `${iv} volume unchanged by dividend`);
    assert.equal(fwd.candles[1].close, 98, `${iv} exDate untouched`);
    assert.equal(fwd.candles[2].close, 99, `${iv} post-exDate untouched`);

    // adjust=none on Yahoo reverses split (3×) and omits dividend
    const none = await adjustCandlesView({ symbol: '002594.SZ', interval: iv, candles: yahooBars, meta: { provider: 'yahoo' }, adjust: 'none', allowNetwork: false });
    assert.equal(none.meta.adjustMode, 'none');
    assert.equal(none.meta.splitAdjusted, false);
    assert.equal(none.meta.dividendAdjusted, false);
    assert.ok(Math.abs(none.candles[0].close - 300.0) < 1e-6);
    assert.equal(none.candles[1].close, 98);
  }

  // 2. Sina raw A-share bars (300 -> 98): forward mode applies BOTH 3:1 split AND 0.98 dividend
  const sinaRaw = [
    makeBar(t1, 297, 303, 294, 300, 100),
    makeBar(tEx, 98, 99, 97, 98, 300),
  ];
  const sinaFwd = await adjustCandlesView({ symbol: '002594.SZ', interval: '1d', candles: sinaRaw, meta: { provider: 'sina' }, adjust: 'forward', allowNetwork: false });
  assert.equal(sinaFwd.meta.splitAdjusted, true);
  assert.equal(sinaFwd.meta.dividendAdjusted, true);
  assert.ok(Math.abs(sinaFwd.candles[0].close - 98.0) < 1e-6); // 300 / 3 * 0.98 = 98
  assert.equal(sinaFwd.candles[0].volume, 300); // 100 * 3, dividend keeps volume unchanged
});

test('LongPort sends ForwardAdjust=1 for forward mode and NoAdjust=0 for none mode without double-adjusting', async () => {
  await initCorporateActions(null);
  seedCorporateActions('NVDA', {
    quoteType: 'EQUITY',
    price: 132.82,
    splits: [{ date: Date.UTC(2024, 5, 10), num: 10, den: 1, ratio: '10:1' }],
    dividends: [{ date: Date.UTC(2026, 2, 10), amount: 0.01, prevClose: 130, factor: 0.999923 }],
  });

  const seenAdjust = [];
  const makeSession = () => ({
    ensureConnected: async () => {},
    request: async (cmd, body) => {
      const root = pbFields(body);
      // CMD_CANDLE (19): field 4 is adjust_type; CMD_HISTORY_CANDLE (27): field 3 is adjust_type
      seenAdjust.push({ cmd, adjustType: cmd === 19 ? root.get(4)[0] : root.get(3)[0] });
      const ts1 = Math.floor(Date.UTC(2026, 10, 10) / 1000);
      const ts2 = Math.floor(Date.UTC(2026, 10, 11) / 1000);
      return Buffer.concat([[130, 129, 128, 131, 1000, ts1], [132, 130, 129, 133, 1200, ts2]].map(([c, o, l, h, v, ts]) => {
        const bar = Buffer.concat([pbStr(1, String(c)), pbStr(2, String(o)), pbStr(3, String(l)), pbStr(4, String(h)), pbInt(5, v), pbInt(7, ts)]);
        return Buffer.concat([Buffer.from([18, bar.length]), bar]);
      }));
    },
  });

  const fwd = await fetchLongportCandles({ symbol: 'LONGPORT:NVDA', interval: '1d', limit: 2, adjust: 'forward' }, { appKey: 'k', appSecret: 's', token: 't' }, makeSession());
  assert.equal(seenAdjust.at(-1).cmd, 19);
  assert.equal(seenAdjust.at(-1).adjustType, 1);
  assert.equal(fwd.meta.priceBasis, 'forward-adjusted');

  const none = await fetchLongportCandles({ symbol: 'LONGPORT:NVDA', interval: '1d', limit: 2, adjust: 'none' }, { appKey: 'k', appSecret: 's', token: 't' }, makeSession());
  assert.equal(seenAdjust.at(-1).adjustType, 0);
  assert.equal(none.meta.priceBasis, 'unadjusted');

  // Historical cursor (CMD 27) also transmits adjustType=1 / 0
  await fetchLongportCandles({ symbol: 'LONGPORT:NVDA', interval: '1d', limit: 2, before: Date.UTC(2026, 10, 12), adjust: 'forward' }, { appKey: 'k', appSecret: 's', token: 't' }, makeSession());
  assert.equal(seenAdjust.at(-1).cmd, 27);
  assert.equal(seenAdjust.at(-1).adjustType, 1);

  // adjustCandlesView MUST NOT re-apply dividends/splits onto native LongPort forward-adjusted bars
  const view = await adjustCandlesView({ symbol: 'LONGPORT:NVDA', interval: '1d', candles: fwd.candles, meta: fwd.meta, adjust: 'forward', allowNetwork: false });
  assert.equal(view.candles[0].close, fwd.candles[0].close);
  assert.equal(view.meta.adjustMode, 'forward');
  assert.equal(view.meta.corporateActions.underlying, 'NVDA');
});

test('guarded crypto redenomination heals STRAX 10:1 & SUN 1000:1 while never false-triggering on DOGEUSDC, LUNAUSDT, BZT_F or rallies', async () => {
  await initCorporateActions(null);
  const t0 = Date.UTC(2024, 2, 15);

  // 1. STRAXUSDT: 10:1 redenomination after 8-day halt + a real +90% daily rally (open == prevClose)
  const straxBars = [
    makeBar(t0 + 0 * DAY_MS, 1.40, 1.45, 1.38, 1.41, 100),
    makeBar(t0 + 1 * DAY_MS, 1.41, 1.46, 1.39, 1.42, 100),
    makeBar(t0 + 2 * DAY_MS, 1.42, 1.47, 1.40, 1.43, 100),
    makeBar(t0 + 3 * DAY_MS, 1.43, 1.48, 1.41, 1.42, 100),
    makeBar(t0 + 4 * DAY_MS, 1.42, 1.46, 1.40, 1.423, 100),
    // 8-day swap halt -> 10:1 redenomination
    makeBar(t0 + 12 * DAY_MS, 0.1423, 0.150, 0.138, 0.146, 1000),
    makeBar(t0 + 13 * DAY_MS, 0.146, 0.152, 0.141, 0.148, 1000),
    makeBar(t0 + 14 * DAY_MS, 0.148, 0.155, 0.144, 0.145, 1000),
    makeBar(t0 + 15 * DAY_MS, 0.145, 0.149, 0.140, 0.143, 1000),
    makeBar(t0 + 16 * DAY_MS, 0.143, 0.147, 0.139, 0.142, 1000),
    // Real +90% daily rally (open equals prevClose -> NOT a redenomination)
    makeBar(t0 + 17 * DAY_MS, 0.142, 0.280, 0.141, 0.270, 5000),
  ];
  const straxEvents = detectCryptoRedenomination('STRAXUSDT', straxBars);
  assert.equal(straxEvents.length, 1);
  assert.equal(straxEvents[0].num, 10);
  assert.equal(straxEvents[0].den, 1);

  const straxView = await adjustCandlesView({ symbol: 'STRAXUSDT', interval: '1d', candles: straxBars, meta: { provider: 'binance' }, adjust: 'forward', allowNetwork: false });
  assert.equal(straxView.meta.splitAdjusted, true);
  assert.ok(Math.abs(straxView.candles[4].close - 0.1423) < 1e-6);
  assert.equal(straxView.candles[5].open, 0.1423);
  assert.equal(straxView.candles[10].close, 0.270);

  // 2. SUNUSDT: 1000:1 redenomination after 4-day halt
  const sunBars = [];
  for (let i = 0; i < 5; i += 1) sunBars.push(makeBar(t0 + i * DAY_MS, 27.5, 28.0, 27.0, 27.572, 10));
  for (let i = 0; i < 5; i += 1) sunBars.push(makeBar(t0 + (8 + i) * DAY_MS, 0.02757, 0.033, 0.027, 0.030, 10000));
  const sunEvents = detectCryptoRedenomination('SUNUSDT', sunBars);
  assert.equal(sunEvents.length, 1);
  assert.equal(sunEvents[0].num, 1000);

  // 3. DOGEUSDC: multi-month delist/relist gap (>14d) MUST NOT trigger
  const dogeBars = [];
  for (let i = 0; i < 5; i += 1) dogeBars.push(makeBar(t0 + i * DAY_MS, 0.002, 0.0021, 0.0019, 0.002, 1000));
  for (let i = 0; i < 5; i += 1) dogeBars.push(makeBar(t0 + (400 + i) * DAY_MS, 0.20, 0.21, 0.19, 0.20, 1000));
  assert.equal(detectCryptoRedenomination('DOGEUSDC', dogeBars).length, 0);

  // 4. LUNAUSDT crash & non-crypto (BZT_F, _VIX) MUST NOT trigger
  const lunaBars = [];
  for (let i = 0; i < 5; i += 1) lunaBars.push(makeBar(t0 + i * DAY_MS, 80, 82, 78, 80, 100));
  for (let i = 0; i < 5; i += 1) lunaBars.push(makeBar(t0 + (5 + i) * DAY_MS, 8, 9, 7, 8, 1000));
  assert.equal(detectCryptoRedenomination('LUNAUSDT', lunaBars).length, 0);
  assert.equal(detectCryptoRedenomination('BZT_F', lunaBars).length, 0);
  assert.equal(detectCryptoRedenomination('_VIX', lunaBars).length, 0);
});

test('stale Yahoo cache seams auto-heal in historyStore.merge, healSplitSeamsInSeries, and v3 startup migration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ca-heal-'));
  try {
    const seriesRoot = join(root, 'series');
    await initCorporateActions(root);

    // 1. historyStore.merge drops stale pre-split Yahoo chunks when post-split tail arrives
    const store = createHistoryStore(seriesRoot, { chunkSize: 10 });
    const t0 = Date.UTC(2026, 9, 1);
    const oldBars = [
      makeBar(t0 + 0 * DAY_MS, 720, 740, 710, 730, 100),
      makeBar(t0 + 1 * DAY_MS, 730, 750, 720, 740, 100),
      makeBar(t0 + 2 * DAY_MS, 740, 760, 730, 750, 100),
    ];
    await store.merge({ symbol: 'SNDK', interval: '1d', bars: oldBars, feed: { provider: 'yahoo' } });
    // Now post-split tail arrives overlapping t0+2 at 1/8 price (93.75 vs 750)
    const freshBars = [
      makeBar(t0 + 2 * DAY_MS, 92.5, 95, 91.25, 93.75, 800),
      makeBar(t0 + 3 * DAY_MS, 93.75, 96, 93, 95.0, 820),
    ];
    await store.merge({ symbol: 'SNDK', interval: '1d', bars: freshBars, feed: { provider: 'yahoo' } });
    const afterMerge = await store.read({ symbol: 'SNDK', interval: '1d', limit: 20 });
    assert.equal(afterMerge.candles.length, 2, 'stale pre-split Yahoo bars must be purged on basis mismatch');
    assert.equal(afterMerge.candles[0].close, 93.75);

    // 2. healSplitSeamsInSeries heals both boundary cliff AND isolated pre-split spike bar (SNDK 15m pattern)
    const seamSeries = [
      makeBar(t0 + 0 * HOUR_MS, 1340, 1360, 1330, 1352, 10), // pre-split 8x
      makeBar(t0 + 1 * HOUR_MS, 169, 172, 168, 170, 80),     // post-split
      makeBar(t0 + 2 * HOUR_MS, 120, 124, 119, 122, 80),     // post-split
      makeBar(t0 + 3 * HOUR_MS, 976, 980, 970, 977.6, 10),   // isolated pre-split poison bar!
      makeBar(t0 + 4 * HOUR_MS, 118, 122, 114, 116, 80),     // post-split
    ];
    const healed = healSplitSeamsInSeries(seamSeries, [{ date: t0 + 10 * DAY_MS, num: 8, den: 1, ratio: '8:1' }]);
    assert.equal(healed.healed, true);
    assert.ok(Math.abs(healed.candles[0].close - 169) < 0.5);
    assert.ok(Math.abs(healed.candles[3].close - 122.2) < 0.5);
    assert.equal(healed.candles[4].close, 116);

    // 3. v3 startup migration purges mutated TV:BINANCE, unadjusted LONGPORT, Yahoo seam, legacy BINANCE_* while preserving BTCUSDT
    const mkSeries = async (relDir, meta, bars) => {
      const d = join(seriesRoot, relDir);
      await mkdir(d, { recursive: true });
      await writeFile(join(d, 'c-1.json'), JSON.stringify(bars));
      await writeFile(join(d, 'meta.json'), JSON.stringify({ ...meta, chunks: [{ file: 'c-1.json', from: bars[0].timestamp, to: bars.at(-1).timestamp, count: bars.length }] }));
    };
    await mkSeries('TV%3ABINANCE%3ASNDKUSDT.P/4h', { symbol: 'TV:BINANCE:SNDKUSDT.P', interval: '4h', splitAdjusted: true, feed: { provider: 'tradingview' } }, [makeBar(t0, 16, 17, 15, 16), makeBar(t0 + 4 * HOUR_MS, 130, 135, 128, 132)]);
    await mkSeries('LONGPORT%3ANVDA/1d', { symbol: 'LONGPORT:NVDA', interval: '1d', feed: { provider: 'longport', priceBasis: 'unadjusted' } }, [makeBar(t0, 130, 132, 129, 131)]);
    await mkSeries('BINANCE_CRWDUSDT/4h', { symbol: 'BINANCE:CRWDUSDT', interval: '4h', feed: { provider: 'binance-perp' } }, [makeBar(t0, 1000, 1010, 990, 1000), makeBar(t0 + 4 * HOUR_MS, 250, 255, 245, 251)]);
    await mkSeries('KORU/4h/us-session-v1', { symbol: 'KORU', interval: '4h', feed: { provider: 'yahoo' } }, [makeBar(t0, 36, 37, 35, 36.25), makeBar(t0 + 4 * HOUR_MS, 1.7, 1.8, 1.6, 1.75)]);
    await mkSeries('BTCUSDT/1d', { symbol: 'BTCUSDT', interval: '1d', feed: { provider: 'binance' } }, [makeBar(t0, 90000, 91000, 89000, 90500)]);

    const m1 = await runCorporateActionsMigration(seriesRoot);
    assert.equal(m1.skipped, false);
    assert.equal(m1.purged.length, 4);

    // Clean BTCUSDT preserved
    await access(join(seriesRoot, 'BTCUSDT/1d/meta.json'));
    // Corrupted folders removed
    await assert.rejects(access(join(seriesRoot, 'TV%3ABINANCE%3ASNDKUSDT.P/4h/meta.json')));
    await assert.rejects(access(join(seriesRoot, 'LONGPORT%3ANVDA/1d/meta.json')));
    await assert.rejects(access(join(seriesRoot, 'BINANCE_CRWDUSDT/4h/meta.json')));
    await assert.rejects(access(join(seriesRoot, 'KORU/4h/us-session-v1/meta.json')));

    // Idempotent second run skips immediately
    const m2 = await runCorporateActionsMigration(seriesRoot);
    assert.equal(m2.skipped, true);
    assert.equal(m2.purged.length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
