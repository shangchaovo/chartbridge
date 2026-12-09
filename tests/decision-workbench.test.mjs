import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resolveAssetGraph, symbolMatchesAsset } from '../server/asset-graph.mjs';
import { createSignalHub } from '../server/signal-hub.mjs';
import { evaluateDecision } from '../server/decision-engine.mjs';
import { smcStudy, studyEvidence, unifiedStudyEvidence } from '../server/technical-structures.mjs';

function makeTrendingBars(count = 260, { start = 100, drift = 0.22, amp = 1.6, volBase = 1000, stepMs = 3_600_000 } = {}) {
  const startTs = Date.now() - (count + 5) * stepMs;
  const bars = [];
  let prev = start;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.35) * amp + Math.cos(i * 0.11) * (amp * 0.5);
    const open = prev;
    const close = Math.max(5, open + drift + wave * 0.35);
    const high = Math.max(open, close) + Math.abs(amp * 0.65);
    const low = Math.max(1, Math.min(open, close) - Math.abs(amp * 0.65));
    bars.push({
      timestamp: startTs + i * stepMs,
      open: Number(open.toFixed(4)),
      high: Number(high.toFixed(4)),
      low: Number(low.toFixed(4)),
      close: Number(close.toFixed(4)),
      volume: volBase + ((i % 5) * 180),
      closed: true,
    });
    prev = close;
  }
  return bars;
}

test('asset-graph resolves equities, binance stock perps, legacy aliases, crypto, commodities, HK, and FX canonically', () => {
  const mu = resolveAssetGraph('MU');
  const muPerp = resolveAssetGraph('BINANCE:MUUSDT');
  const mub = resolveAssetGraph('MUBUSDT');
  assert.equal(mu.canonical, 'EQ:MU');
  assert.equal(muPerp.canonical, 'EQ:MU');
  assert.equal(mub.canonical, 'EQ:MU');
  assert.equal(mu.assetClass, 'equity');
  assert.equal(mu.equity, 'MU');
  assert.equal(mu.perp, 'BINANCE:MUUSDT');
  assert.equal(mu.sector, 'semiconductors_memory');
  assert.equal(mu.macroGroup, 'US_TECH_RATES');
  assert.ok(symbolMatchesAsset('MU.US', mu));
  assert.ok(symbolMatchesAsset('BINANCE:MUUSDT', mu));
  assert.ok(symbolMatchesAsset('MUBUSDT', mu));

  const nvda = resolveAssetGraph('TV:NASDAQ:NVDA');
  assert.equal(nvda.canonical, 'EQ:NVDA');
  assert.equal(nvda.sector, 'ai_asic');
  assert.equal(nvda.optionsUnderlying, 'NVDA');

  const btc = resolveAssetGraph('BTCUSDT');
  assert.equal(btc.canonical, 'CRYPTO:BTC');
  assert.equal(btc.assetClass, 'crypto');
  assert.equal(btc.optionsUnderlying, 'BTC');
  assert.equal(btc.fundingSymbol, 'BTC');
  assert.ok(symbolMatchesAsset('LDBTC', btc));
  assert.ok(symbolMatchesAsset('BITGET:BTCUSDT.P', btc));

  const gold = resolveAssetGraph('XAUUSD');
  assert.equal(gold.canonical, 'COMMODITY:XAU');
  assert.equal(gold.perp, 'BINANCE:XAUUSDT');
  assert.ok(symbolMatchesAsset('GC=F', gold));

  const hk = resolveAssetGraph('LONGPORT:00700');
  assert.equal(hk.canonical, 'HK:700');
  assert.equal(hk.assetClass, 'equity');

  const fx = resolveAssetGraph('TV:OANDA:EURUSD');
  assert.equal(fx.canonical, 'FX:EURUSD');
  assert.equal(fx.assetClass, 'forex');
});

test('signal-hub aggregates parallel local + configurable external adapters, caches TTL, degrades gracefully, and checks health', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tv-wb-test-'));
  try {
    const soonIso = new Date().toISOString().slice(0, 10);
    const stockPlanPath = join(dir, 'data.json');
    const sectorPath = join(dir, 'sector_insights.json');
    const cyberPath = join(dir, 'cyber_verified.json');
    await writeFile(stockPlanPath, JSON.stringify({
      meta: { updated: '2026-12-03' },
      sectors: [{ name: '网络安全 (Cybersecurity)', stocks: [{ ticker: 'PANW', view: '看多', note: '龙头整合' }] }],
    }));
    await writeFile(sectorPath, JSON.stringify({
      updated: '2026-12-03',
      sectors: { '网络安全 (Cybersecurity)': { stance: 'bull', confidence: 'high', core_thesis: '安全预算稳健扩张' } },
    }));
    await writeFile(cyberPath, JSON.stringify({
      updated: '2026-12-03',
      summary: { confirmed: 12 },
      verified_items: [{ claim: `PANW 将于 ${soonIso} 盘后公布财报`, category: '财报', status: 'confirmed' }],
    }));

    let failMode = false;
    const mockFetch = async (url) => {
      if (failMode) throw new Error('ECONNREFUSED');
      const u = String(url);
      const ok = (payload) => ({ ok: true, status: 200, json: async () => payload });
      if (u.includes(':8791/api/live')) {
        return ok({
          ts: Date.now(),
          futures: { account: { margin_balance: 5000, gross_leverage: 1.5 }, positions: [{ symbol: 'PANWUSDT', amt: 10, entry_price: 180, mark_price: 190, notional: 1900, funding_rate: 0.0006 }] },
          spot: { balances: [{ asset: 'LDUSDT', total: 3000, value_usdt: 3000, underlying: 'USDT' }] },
          risk: [{ level: 'info', text: '杠杆健康' }],
        });
      }
      if (u.includes(':8791/api/daily')) return ok({ today: { net_pnl: -120 } });
      if (u.includes(':8792/api/live')) return ok({ ts: Date.now(), account: { list: [{ total_cash: '2000', currency: 'USD' }] }, positions: { list: [{ stock_info: [{ symbol: 'PANW.US', quantity: '10', cost_price: '185', currency: 'USD' }] }] } });
      if (u.includes(':8792/api/intents')) return ok({ ok: true, intents: {} });
      if (u.includes(':8787/ai_insights.json')) {
        return ok({
          generatedAt: new Date().toISOString(),
          market_summary: { stance: 'mixed', score: 20, confidence: 75, summary_zh: '大盘分化修复' },
          sector_briefs: [{ key: 'cybersecurity', name_zh: '网络安全', stance: 'bull', score: 58, confidence: 72, summary_zh: 'AI 安全需求加速' }],
        });
      }
      if (u.includes(':8787/healthz')) return ok({ ok: true, time: new Date().toISOString() });
      if (u.includes(':18767/data/options-data.json')) {
        return ok({
          schemaVersion: 1,
          source: 'Deribit',
          fetchedAt: new Date().toISOString(),
          btc: {
            currency: 'BTC',
            spotPrice: 60000,
            fetchedAt: new Date().toISOString(),
            options: [
              { coin: 'BTC', strike: 65000, type: 'call', openInterestCoin: 500, openInterestUsd: 30_000_000, iv: 52 },
              { coin: 'BTC', strike: 70000, type: 'call', openInterestCoin: 300, openInterestUsd: 18_000_000, iv: 56 },
              { coin: 'BTC', strike: 55000, type: 'put', openInterestCoin: 420, openInterestUsd: 25_200_000, iv: 58 },
              { coin: 'BTC', strike: 50000, type: 'put', openInterestCoin: 250, openInterestUsd: 15_000_000, iv: 64 },
            ],
          },
          eth: { currency: 'ETH', spotPrice: 2600, fetchedAt: new Date().toISOString(), options: [] },
        });
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    const hub = createSignalHub({
      fetchImpl: mockFetch,
      integrationConfig: { read: () => ({ workbench: { optionsUrl: 'http://127.0.0.1:18767' } }) },
      fsPaths: { stockPlanData: stockPlanPath, sectorInsights: sectorPath, cyberVerified: cyberPath, sentimentFallback: '' },
      env: {},
    });

    const bars = makeTrendingBars(120, { start: 165, drift: 0.25 });
    const bundle = await hub.collectSignals({ symbol: 'PANW', interval: '1h', bars });
    assert.equal(bundle.assetGraph.canonical, 'EQ:PANW');
    assert.equal(bundle.pillars.length, 6);

    assert.equal(bundle.byPillar.technical.coverage, 'direct');
    assert.equal(bundle.byPillar.portfolio_derivatives.coverage, 'direct');
    assert.equal(bundle.byPillar.portfolio_derivatives.metrics.positionCount, 2);
    assert.equal(bundle.byPillar.sentiment_research.coverage, 'direct');
    assert.ok(bundle.byPillar.sentiment_research.eventVetoes.length >= 1, 'should detect upcoming PANW earnings veto');

    // Configured Mac Options adapter returns live Call/Put Wall & Max Pain for BTCUSDT
    const btcBundle = await hub.collectSignals({ symbol: 'BTCUSDT', interval: '4h', bars });
    assert.equal(btcBundle.byPillar.options_positioning.coverage, 'direct');
    assert.ok(btcBundle.byPillar.options_positioning.levels.some(l => l.kind === 'gamma_wall' && l.price === 65000));
    assert.ok(btcBundle.byPillar.options_positioning.levels.some(l => l.kind === 'gamma_wall' && l.price === 55000));
    assert.ok(btcBundle.byPillar.options_positioning.levels.some(l => l.kind === 'max_pain'));

    // Unconfigured Mac adapters degrade cleanly with setupHint
    assert.equal(bundle.byPillar.funding_arb.coverage, 'unavailable');
    assert.ok(bundle.byPillar.funding_arb.setupHint);
    assert.equal(bundle.byPillar.ib_research.coverage, 'unavailable');
    assert.ok(bundle.byPillar.ib_research.setupHint);

    // Health check reports online & unconfigured services accurately
    const health = await hub.checkAdaptersHealth();
    assert.equal(health.ok, true);
    assert.equal(health.services.find(s => s.id === 'binance_monitor').status, 'online');
    assert.equal(health.services.find(s => s.id === 'options_analyzer').status, 'online');
    assert.equal(health.services.find(s => s.id === 'funding_arb').status, 'unconfigured');

    // Stale fallback when upstream goes offline after TTL expires
    const staleHub = createSignalHub({
      fetchImpl: mockFetch,
      integrationConfig: { read: () => ({ workbench: { optionsUrl: 'http://127.0.0.1:18767' } }) },
      fsPaths: { stockPlanData: stockPlanPath, sectorInsights: sectorPath, cyberVerified: cyberPath, sentimentFallback: '' },
      ttlMs: { options_positioning: 1 },
      env: {},
    });
    await staleHub.collectSignals({ symbol: 'BTCUSDT', interval: '1h', bars });
    await new Promise(r => setTimeout(r, 15));
    failMode = true;
    const degraded = await staleHub.collectSignals({ symbol: 'BTCUSDT', interval: '1h', bars });
    assert.equal(degraded.byPillar.options_positioning.stale, true);
    assert.equal(degraded.byPillar.options_positioning.status, 'stale');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('decision-engine computes regime, confluence, conflicts, vetoes, net R:R, causal win-rate band, expectancy, Kelly sizing, and overlay levels', () => {
  const bars = makeTrendingBars(320, { start: 100, drift: 0.25, amp: 1.5 });
  const lastClose = bars.at(-1).close;
  const signals = [
    {
      pillar: 'technical', label: '技术结构', coverage: 'direct', status: 'ok', stale: false,
      direction: 0.72, strength: 0.78, confidence: 0.82, regime: 'trending_up',
      levels: [{ price: lastClose - 4, kind: 'ob', label: '看涨 OB', bias: 'support' }],
      eventVetoes: [], evidence: [], metrics: { atrPct: 1.6, adx: 29, close: lastClose, conflicts: [] },
    },
    {
      pillar: 'sentiment_research', label: '情绪与情报', coverage: 'direct', status: 'ok', stale: false,
      direction: 0.55, strength: 0.65, confidence: 0.75, regime: 'neutral',
      levels: [], eventVetoes: [], evidence: [], metrics: {},
    },
    {
      pillar: 'options_positioning', label: '期权定位', coverage: 'direct', status: 'ok', stale: false,
      direction: 0.2, strength: 0.5, confidence: 0.7, regime: 'range',
      levels: [
        { price: lastClose + 12, kind: 'gamma_wall', label: 'Call Wall', bias: 'resistance' },
        { price: lastClose - 10, kind: 'gamma_wall', label: 'Put Wall', bias: 'support' },
        { price: lastClose - 2, kind: 'gex_flip', label: 'GEX Flip', bias: 'neutral' },
      ],
      eventVetoes: [], evidence: [], metrics: { callWall: lastClose + 12, putWall: lastClose - 10, gexSign: 'positive' },
    },
  ];

  const decision = evaluateDecision({
    symbol: 'MU',
    interval: '1h',
    bars,
    signals,
    setup: { direction: 'long', entry: lastClose, stop: lastClose - 4, target: lastClose + 11 },
    accountConfig: { accountSize: 20000, riskMode: 'percent', riskValue: 1, feeBps: 5, slippageBps: 2 },
  });

  assert.equal(decision.confluence.bias, 'bullish');
  assert.ok(decision.confluence.bullishScore > decision.confluence.bearishScore);
  assert.ok(decision.metrics.netRR > 2.0 && decision.metrics.netRR < decision.metrics.grossRR);
  assert.ok(decision.metrics.breakevenWinRate > 0 && decision.metrics.breakevenWinRate < 0.5);
  assert.equal(decision.metrics.winRateBand.sampleInsufficient, false, '320 trending bars should yield >=20 causal analog samples');
  assert.ok(decision.metrics.winRateBand.sampleSize >= 20);
  assert.ok(decision.metrics.winRateBand.low <= decision.metrics.winRateBand.calibrated);
  assert.ok(decision.metrics.winRateBand.calibrated <= decision.metrics.winRateBand.high);
  assert.ok(['A+', 'A', 'B'].includes(decision.grade));
  assert.ok(decision.sizing.suggestedRiskPct > 0 && decision.sizing.suggestedRiskPct <= 1.0);
  assert.ok(decision.overlayLevels.every(l => l.groupId === 'decision-levels'));
  assert.ok(decision.overlayLevels.some(l => l.kind === 'gamma_wall'));
});

test('decision-engine marks sampleInsufficient when n<20 and enforces Avoid grade on hard event/crowding vetoes', () => {
  const shortBars = makeTrendingBars(45, { start: 100, drift: 0.1, amp: 1.2 });
  const lastClose = shortBars.at(-1).close;
  const signals = [
    {
      pillar: 'technical', label: '技术结构', coverage: 'direct', status: 'ok', stale: false,
      direction: 0.7, strength: 0.7, confidence: 0.8, regime: 'trending_up',
      levels: [], eventVetoes: [], evidence: [], metrics: { atrPct: 1.4, adx: 28, close: lastClose },
    },
    {
      pillar: 'sentiment_research', label: '情绪与情报', coverage: 'direct', status: 'ok', stale: false,
      direction: -0.5, strength: 0.6, confidence: 0.75, regime: 'event_risk',
      levels: [],
      eventVetoes: [{ id: 'fomc-24h', severity: 'hard', category: 'event_risk', reason: 'FOMC 利率决议将在 12h 内公布' }],
      evidence: [], metrics: {},
    },
  ];

  const decision = evaluateDecision({
    symbol: 'NVDA',
    interval: '1h',
    bars: shortBars,
    signals,
    setup: { direction: 'long', entry: lastClose, stop: lastClose - 3, target: lastClose + 9 },
  });

  assert.equal(decision.metrics.winRateBand.sampleInsufficient, true);
  assert.match(decision.metrics.winRateBand.baselineLabel, /无足够历史样本/);
  assert.equal(decision.hardVetoCount, 1);
  assert.equal(decision.grade, 'Avoid');
  assert.equal(decision.sizing.suggestedRiskPct, 0);
  assert.ok(decision.confluence.conflicts.some(c => c.includes('技术结构偏多')));
});

test('technical-structures unifies with src/ta-engine adding SMC and upgraded marks while keeping 9-layer backwards compatibility', () => {
  const bars = makeTrendingBars(160, { start: 100, drift: 0.18, amp: 2.2 });
  const legacy = studyEvidence(bars);
  assert.equal(legacy.length, 9);
  assert.deepEqual(legacy.map(m => m.id), ['chan', 'wyckoff', 'wave', 'levels', 'dow', 'fib', 'double', 'regression', 'profile']);
  assert.ok(legacy.find(m => m.id === 'chan').taEngine, 'chan should attach taEngine enrichment');

  const smc = smcStudy(bars);
  assert.equal(smc.id, 'smc');
  assert.ok(smc.taEngine);
  assert.ok(Array.isArray(smc.marks));

  const unified = unifiedStudyEvidence(bars, { symbol: 'BTCUSDT', interval: '1h' });
  assert.equal(unified.methods.length, 10);
  assert.ok(unified.methods.some(m => m.id === 'smc'));
  assert.ok(unified.analysis?.theories?.smc);
  assert.ok(unified.analysis?.confluence);
});

test('end-to-end signalHub -> evaluateDecision consumes live ta-engine + sharedCharts user position drawing', async () => {
  const bars = makeTrendingBars(260, { start: 200, drift: 0.3, amp: 2.0 });
  const last = bars.at(-1);
  const fakeSharedCharts = {
    get: () => ({
      state: {
        drawings: {
          'MU|1h': [{
            id: 'pos-mu-1',
            name: 'longPosition',
            visible: true,
            points: [
              { timestamp: last.timestamp, value: last.close },
              { timestamp: last.timestamp, value: last.close - 5 },
              { timestamp: last.timestamp, value: last.close + 14 },
            ],
            extendData: { accountSize: 15000, riskMode: 'percent', riskValue: 1, feeBps: 5, slippageBps: 2 },
          }],
        },
      },
    }),
  };

  const hub = createSignalHub({
    sharedCharts: fakeSharedCharts,
    fetchImpl: async () => { throw new Error('offline'); },
    fsPaths: { stockPlanData: '', sectorInsights: '', cyberVerified: '', sentimentFallback: '' },
    env: {},
  });

  const bundle = await hub.collectSignals({ symbol: 'MU', interval: '1h', bars });
  assert.equal(bundle.byPillar.technical.coverage, 'direct');
  assert.equal(bundle.byPillar.technical.metrics.drawingCount, 1);
  assert.equal(bundle.drawingAudit.count, 1);

  const decision = evaluateDecision({
    symbol: 'MU',
    interval: '1h',
    bars,
    signals: bundle,
    drawings: fakeSharedCharts.get().state.drawings['MU|1h'],
  });

  assert.equal(decision.canonical, 'EQ:MU');
  assert.equal(decision.setup.source, 'position_drawing');
  assert.equal(decision.setup.drawingId, 'pos-mu-1');
  assert.ok(Number.isFinite(decision.expectancy.netRR));
  assert.ok(Array.isArray(decision.expectancy.winRateBand) && decision.expectancy.winRateBand.length === 2);
  assert.ok(Array.isArray(decision.levels) && decision.levels.every(l => l.groupId === 'decision-levels' && l.role));
  assert.ok(Array.isArray(decision.catalysts));
});

test('signal-hub parses real schemas for all 4 Mac services (Deribit options-data, rates.json + equityOpening, FResearch HTML+ratings, DailyTrade dashboard + crypto_signals)', async () => {
  const fetchCounts = new Map();
  const soonDate = new Date().toISOString().slice(0, 10);
  const mockFetch = async (url) => {
    const u = String(url);
    fetchCounts.set(u, (fetchCounts.get(u) || 0) + 1);
    const okJson = (payload) => ({ ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) });
    const okText = (txt) => ({ ok: true, status: 200, text: async () => txt, json: async () => { throw new Error('html'); } });

    if (u.endsWith('/data/options-data.json')) {
      return okJson({
        schemaVersion: 1,
        source: 'Deribit',
        fetchedAt: new Date().toISOString(),
        btc: {
          currency: 'BTC',
          spotPrice: 56000,
          fetchedAt: new Date().toISOString(),
          options: [
            { coin: 'BTC', strike: 60000, type: 'call', openInterestCoin: 800, openInterestUsd: 44_800_000, iv: 50 },
            { coin: 'BTC', strike: 65000, type: 'call', openInterestCoin: 300, openInterestUsd: 16_800_000, iv: 54 },
            { coin: 'BTC', strike: 52000, type: 'put', openInterestCoin: 650, openInterestUsd: 36_400_000, iv: 59 },
            { coin: 'BTC', strike: 50000, type: 'put', openInterestCoin: 200, openInterestUsd: 11_200_000, iv: 65 },
          ],
        },
        eth: { currency: 'ETH', spotPrice: 2500, fetchedAt: new Date().toISOString(), options: [] },
      });
    }
    if (u.endsWith('/data/rates.json')) {
      return okJson({
        fetchedAt: new Date().toISOString(),
        rates: [
          { symbol: 'BTC', exchange: 'hyperliquid', fundingRate: 0.0001, intervalHours: 1, markPrice: 56020, indexPrice: 56000, openInterest: 40000 },
          { symbol: 'BTC', exchange: 'binance', fundingRate: 0.0006, intervalHours: 8, markPrice: 56030, indexPrice: 56000, openInterest: 90000 },
        ],
        equityOpening: [
          { venue: 'xyz', fetchedAt: Date.now(), quotes: [{ venue: 'xyz', symbol: 'NVDA', rate: 0.0000125, hours: 1, mark: 150.4 }] },
        ],
      });
    }
    if (u === 'https://fresearch.cc.cd/') {
      return okText('<html><script>fetch("/api/ratings/aff88861b73a2159.json")</script></html>');
    }
    if (u === 'https://fresearch.cc.cd/api/ratings/aff88861b73a2159.json') {
      return okJson([
        {
          s: 'NVDA', b: 'JPMorgan', d: '2026-12-02', t: 1, u: '/stocks/nvda/',
          h: '<tr class="rating-row"><td class="cell-dot"><span class="action-dot action-up"></span></td><td class="cell-rating"><span class="tag tag-bull">Overweight</span></td><td class="mono cell-pt">$195.00</td></tr>',
        },
        {
          s: 'NVDA', b: 'Goldman Sachs', d: '2026-12-01', t: 1, u: '/stocks/nvda/',
          h: '<tr class="rating-row"><td class="cell-dot"><span class="action-dot action-up"></span></td><td class="cell-rating"><span class="tag tag-bull">Buy</span></td><td class="mono cell-pt">$205.00</td></tr>',
        },
      ]);
    }
    if (u.endsWith('/dashboard/data/dashboard.json')) {
      return okJson({
        updated_at: new Date().toISOString(),
        sources: {
          coinglass: {
            data: {
              btc: {
                crowded_side: 'LONG', long_short_ratio: 2.35, long_ratio: 0.71, funding_rate: 0.0006, open_interest: 12e9,
                heatmap_bins: [
                  { price: 58400, side: 'upper', density: 420 },
                  { price: 53200, side: 'lower', density: 510 },
                ],
              },
            },
          },
          us_stock: {
            data: {
              vix: { value: 18.4 },
              earnings: { NVDA: soonDate },
              yahoo_upgrades: [{ symbol: 'NVDA', firm: 'Morgan Stanley', action: 'up', from_grade: 'Equal-Weight', to_grade: 'Overweight', pt_current: 210, pt_prior: 175, date: '2026-12-02' }],
              option_alerts: [{ symbol: 'NVDA', call_count: 50, put_count: 20, call_notional_total: 80_000_000, put_notional_total: 20_000_000, top_calls: [{ strike: 165 }], top_puts: [{ strike: 140 }] }],
            },
          },
          ib_research: { data: { summary: { Core_Thesis: 'AI Capex 保持强劲' } } },
          twitter: { data: { latest_tweets: [{ author: 'DeItaone', text: 'NVDA announces new Rubin supply ramp', created_at: new Date().toISOString() }] } },
        },
      });
    }
    if (u.endsWith('/dashboard/data/crypto_signals.json')) {
      return okJson({
        updated_at: new Date().toISOString(),
        signals: [{ symbol: 'BTC', buy_signal: true, sell_signal: false, entry_long: 55800, rsi: 48.2, overall: '偏多买入' }],
        etfs: [{ symbol: 'QQQ', overall: '观察', trends: { '1D': { bias: 'long' }, '4H': { bias: 'range' } } }],
      });
    }
    if (u.endsWith('/dashboard/data/history/index.json')) {
      return okJson({ updated_at: new Date().toISOString(), files: [] });
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const hub = createSignalHub({
    fetchImpl: mockFetch,
    integrationConfig: {
      read: () => ({
        workbenchUrls: {
          optionsUrl: 'http://127.0.0.1:18767',
          fundingUrl: 'http://100.83.152.67:8768',
          fresearchUrl: 'https://fresearch.cc.cd',
          dailytradeUrl: 'https://dailytrade.cc.cd',
        },
      }),
    },
    fsPaths: { stockPlanData: '', sectorInsights: '', cyberVerified: '', sentimentFallback: '' },
    env: {},
  });

  // 1. BTCUSDT: Deribit Call/Put Wall + Max Pain + PCR + Skew, 6-venue normalized Funding Arb, DailyTrade Coinglass heatmap + crowding veto
  const btc = await hub.collectSignals({ symbol: 'BTCUSDT', interval: '4h', bars: [] });
  assert.equal(btc.byPillar.options_positioning.coverage, 'direct');
  assert.equal(btc.byPillar.options_positioning.metrics.callWall, 60000);
  assert.equal(btc.byPillar.options_positioning.metrics.putWall, 52000);
  assert.ok(Number.isFinite(btc.byPillar.options_positioning.metrics.maxPain));
  assert.ok(Number.isFinite(btc.byPillar.options_positioning.metrics.pcr));
  assert.ok(Number.isFinite(btc.byPillar.options_positioning.metrics.skew25));

  assert.equal(btc.byPillar.funding_arb.coverage, 'direct');
  assert.equal(btc.byPillar.funding_arb.metrics.venueCount, 2);
  assert.ok(btc.byPillar.funding_arb.metrics.fundingRate8h > 0.0005, '1h hyperliquid + 8h binance should normalize above 0.05%/8h');
  assert.ok(btc.byPillar.funding_arb.eventVetoes.length >= 1, 'crowded funding should emit veto');

  assert.equal(btc.byPillar.ib_research.coverage, 'direct');
  assert.ok(btc.byPillar.ib_research.levels.some(l => l.kind === 'liq' && l.price === 58400));
  assert.ok(btc.byPillar.ib_research.levels.some(l => l.kind === 'liq' && l.price === 53200));
  assert.ok(btc.byPillar.ib_research.eventVetoes.some(v => v.category === 'crowding'));

  // 2. NVDA: DailyTrade US whale option_alerts, equityOpening on-chain funding, FResearch + Yahoo consensus target price & earnings veto
  const nvda = await hub.collectSignals({ symbol: 'NVDA', interval: '1d', bars: [] });
  assert.equal(nvda.byPillar.options_positioning.coverage, 'direct');
  assert.ok(nvda.byPillar.options_positioning.levels.some(l => l.price === 165));
  assert.equal(nvda.byPillar.funding_arb.coverage, 'direct');
  assert.equal(nvda.byPillar.funding_arb.metrics.venues[0].venue, 'xyz');
  assert.equal(nvda.byPillar.ib_research.coverage, 'direct');
  assert.equal(nvda.byPillar.ib_research.metrics.consensusTargetPrice, 205);
  assert.ok(nvda.byPillar.ib_research.levels.some(l => l.kind === 'research_target' && l.price === 205));
  assert.ok(nvda.byPillar.ib_research.eventVetoes.some(v => v.category === 'event_risk' && v.severity === 'hard'));

  // 3. Raw payload TTL cache deduplication: rates.json & dashboard.json fetched ONLY ONCE across BTC + NVDA!
  assert.equal(fetchCounts.get('http://100.83.152.67:8768/data/rates.json'), 1);
  assert.equal(fetchCounts.get('https://dailytrade.cc.cd/dashboard/data/dashboard.json'), 1);
  assert.equal(fetchCounts.get('https://fresearch.cc.cd/api/ratings/aff88861b73a2159.json'), 1);

  // 4. Health probes use real paths and report all 4 Mac services online!
  const health = await hub.checkAdaptersHealth();
  for (const id of ['options_analyzer', 'funding_arb', 'ib_research', 'dailytrade']) {
    assert.equal(health.services.find(s => s.id === id).status, 'online', `${id} must be online`);
  }
});
