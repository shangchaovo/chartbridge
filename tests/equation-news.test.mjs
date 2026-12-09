import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createEquationNewsService,
  EQUATION_CHANNELS,
  matchNewsForSymbol,
  normalizeEquationItem,
} from '../server/equation-news.mjs';
import { createSignalHub } from '../server/signal-hub.mjs';

class FakeWebSocket extends EventEmitter {
  constructor(url) {
    super();
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    this.closed = false;
    FakeWebSocket.instances.push(this);
  }
  open() {
    this.readyState = 1;
    this.emit('open');
  }
  receive(payload) {
    this.emit('message', payload);
  }
  send(msg) {
    this.sent.push(msg);
  }
  close(code = 1000) {
    this.readyState = 3;
    this.closed = true;
    this.emit('close', code);
  }
}
FakeWebSocket.instances = [];

test('EQUATION_CHANNELS exposes all 15 official api.eqn.news channels', () => {
  const keys = Object.keys(EQUATION_CHANNELS);
  assert.equal(keys.length, 15);
  for (const ch of ['main', 'tradfi', 'tfmoves', 'binance', 'korea', 'tier2', 'tier3', 'alpha', 'hl', 'earn', 'pricechange', 'major', 'oi', 'cz', 'elon']) {
    assert.ok(EQUATION_CHANNELS[ch], `missing channel ${ch}`);
  }
});

test('WS ignores plain-text pong heartbeat, sends ping, and normalizes WS JSON frame with Unix-second timestamp', async () => {
  FakeWebSocket.instances = [];
  const emitted = [];
  const svc = createEquationNewsService({
    WebSocketImpl: FakeWebSocket,
    fetchImpl: async () => ({ ok: true, status: 304, headers: new Map(), json: async () => ({}) }),
    heartbeatIntervalMs: 25,
    pollIntervalMs: 60_000,
  });
  svc.on('news', item => emitted.push(item));
  await svc.start();

  const sock = FakeWebSocket.instances.at(-1);
  assert.equal(sock.url, 'wss://api.eqn.news/public/ws');
  sock.open();
  assert.equal(svc.status().wsState, 'connected');
  assert.equal(svc.status().state, 'connected');

  // Plain-text pong must be ignored before JSON.parse
  sock.receive('pong');
  sock.receive(Buffer.from('pong'));
  assert.equal(emitted.length, 0);

  // Wait for heartbeat ping
  await new Promise(r => setTimeout(r, 40));
  assert.ok(sock.sent.includes('ping'));

  // Valid WS JSON breaking frame (timestamp in Unix seconds!)
  const tsSec = Math.floor(Date.now() / 1000);
  sock.receive(JSON.stringify({
    source_name: 'EquationNews',
    news_title: 'Binance Will List $SOLV Perpetual Contract with 75x Leverage',
    coins_included: ['SOLV'],
    url: 'https://x.com/equation/status/12345',
    timestamp: tsSec,
  }));

  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].source, 'EQUATION');
  assert.equal(emitted[0].primaryChannel, 'main');
  assert.equal(emitted[0].publishedAt, tsSec * 1000);
  assert.ok(emitted[0].coins.includes('SOLV'));
  assert.equal(emitted[0].category, 'listing');
  assert.ok(emitted[0].sentiment > 0);
  assert.equal(emitted[0].severity, 'high');

  await svc.stop();
});

test('REST poller sends If-None-Match ETag, handles 304 Not Modified, and honors 429 Retry-After', async () => {
  FakeWebSocket.instances = [];
  const calls = [];
  let step = 0;

  const mockFetch = async (url, opts) => {
    calls.push({ url, ifNoneMatch: opts?.headers?.['If-None-Match'] || null });
    step++;
    if (step === 1) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ etag: '"v1-abc"' }),
        json: async () => ({
          items: [{
            no: 19305,
            time: new Date().toISOString(),
            channels: ['oi'],
            source: '价格与OI异动',
            zh: '🟢 [ALGOUSDT] 多头进场：币安未平仓合约量 +22.0%',
            en: '🟢 [ALGOUSDT] Longs building: Binance OI +22.0%',
            coins: ['ALGO'],
            url: 'https://eqn.news/monitor/19305',
            source_url: null,
            ai: { summary: { type: 'other', points: [{ zh: '未平仓合约激增 22%', en: 'OI jumped 22%' }] } },
          }],
        }),
      };
    }
    if (step === 2) {
      return { ok: false, status: 304, headers: new Headers(), json: async () => ({}) };
    }
    return { ok: false, status: 429, headers: new Headers({ 'retry-after': '12' }), json: async () => ({}) };
  };

  const svc = createEquationNewsService({
    WebSocketImpl: FakeWebSocket,
    fetchImpl: mockFetch,
    pollIntervalMs: 60_000,
  });

  const r1 = await svc.pollOnce();
  assert.equal(r1.ok, true);
  assert.equal(r1.added, 1);
  assert.equal(calls[0].ifNoneMatch, null);

  const items = svc.list();
  assert.equal(items.length, 1);
  assert.equal(items[0].no, 19305);
  assert.equal(items[0].primaryChannel, 'oi');
  assert.equal(items[0].titleZh, '🟢 [ALGOUSDT] 多头进场：币安未平仓合约量 +22.0%');
  assert.deepEqual(items[0].aiSummary, ['未平仓合约激增 22%']);
  assert.equal(items[0].severity, 'high');

  // Second poll must send If-None-Match and cleanly process 304
  const r2 = await svc.pollOnce();
  assert.equal(r2.ok, true);
  assert.equal(r2.notModified, true);
  assert.equal(calls[1].ifNoneMatch, '"v1-abc"');
  assert.equal(svc.status().restState, 'ok');

  // Third poll receives 429 with Retry-After: 12s -> enters rate_limited & skips immediate retry
  const r3 = await svc.pollOnce();
  assert.equal(r3.ok, false);
  assert.equal(r3.status, 429);
  assert.equal(svc.status().restState, 'rate_limited');
  const r4 = await svc.pollOnce();
  assert.equal(r4.rateLimited, true);
});

test('WS -> REST deduplication enriches existing story in-place with bilingual zh, no, channels, and aiSummary without duplicating', () => {
  const svc = createEquationNewsService({ enabled: true });
  const nowSec = Math.floor(Date.now() / 1000);

  const wsRes = svc.ingestItem({
    source_name: 'EquationNews',
    news_title: 'Fed Powell signals potential rate cut as inflation cools',
    coins_included: ['BTC'],
    url: 'https://x.com/equation/status/999',
    timestamp: nowSec,
  }, 'ws');

  assert.equal(wsRes.created, true);
  const originalId = wsRes.item.id;
  assert.equal(wsRes.item.titleZh, null);
  assert.equal(wsRes.item.no, null);

  // REST delivers same story 4 seconds later with bilingual zh + no + ai summary + tradfi channel
  const restRes = svc.ingestItem({
    no: 20401,
    time: new Date((nowSec + 4) * 1000).toISOString(),
    channels: ['main', 'tradfi'],
    source: '方程式新闻',
    zh: '美联储鲍威尔暗示通胀降温后可能降息',
    en: 'Fed Powell signals potential rate cut as inflation cools',
    coins: ['BTC', 'ETH'],
    url: 'https://eqn.news/news/20401',
    source_url: 'https://x.com/equation/status/999',
    ai: { summary: { type: 'other', points: [{ zh: '鲍威尔释放鸽派信号，利好风险资产' }] } },
  }, 'rest');

  assert.equal(restRes.created, false);
  assert.equal(restRes.updated, true);
  const all = svc.list();
  assert.equal(all.length, 1, 'WS + REST duplicate must merge into a single item');
  assert.equal(all[0].id, originalId, 'must preserve original id for SSE clients');
  assert.equal(all[0].no, 20401);
  assert.equal(all[0].titleZh, '美联储鲍威尔暗示通胀降温后可能降息');
  assert.deepEqual(all[0].aiSummary, ['鲍威尔释放鸽派信号，利好风险资产']);
  assert.ok(all[0].channels.includes('tradfi'));
  assert.ok(all[0].coins.includes('ETH'));
});

test('matchNewsForSymbol matches BTCUSDT, BINANCE:MUUSDT/MU equities, tfmoves, sector, and tradfi macro', () => {
  const now = Date.now();
  const items = [
    normalizeEquationItem({ no: 1, time: now, channels: ['main'], zh: '比特币现货 ETF 单日净流入 5 亿美元', en: 'Bitcoin Spot ETF sees $500M inflow', coins: ['BTC'] }, 'rest'),
    normalizeEquationItem({ no: 2, time: now, channels: ['tfmoves'], zh: '美光科技 (MU) 受 HBM 需求爆发盘前大涨 +9%', en: 'Micron ($MU) surges +9% premarket on HBM memory demand', coins: ['MU'] }, 'rest'),
    normalizeEquationItem({ no: 3, time: now, channels: ['tradfi'], zh: 'FOMC 美联储利率决议将在今晚公布，通胀仍是核心焦点', en: 'Fed FOMC rate decision tonight, inflation remains key', coins: [] }, 'rest'),
    normalizeEquationItem({ no: 4, time: now, channels: ['binance'], zh: '币安上线 DOGE 新理财活动', en: 'Binance Earn launches DOGE promo', coins: ['DOGE'] }, 'rest'),
  ];

  const btcMatches = matchNewsForSymbol(items, 'BTCUSDT');
  assert.ok(btcMatches.some(it => it.no === 1 && it.matchKind === 'direct'));
  assert.ok(btcMatches.some(it => it.no === 3 && it.matchKind === 'macro'));
  assert.ok(!btcMatches.some(it => it.no === 4));

  const muPerpMatches = matchNewsForSymbol(items, 'BINANCE:MUUSDT');
  const muEquityMatches = matchNewsForSymbol(items, 'MU');
  assert.ok(muPerpMatches.some(it => it.no === 2 && it.matchKind === 'direct'));
  assert.ok(muEquityMatches.some(it => it.no === 2 && it.matchKind === 'direct'));
  assert.ok(muEquityMatches.some(it => it.no === 3 && it.matchKind === 'macro'));
  assert.ok(!muEquityMatches.some(it => it.no === 4));
});

test('persistence round-trips buffered items atomically via dataDir/equation-news.json', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tv-eqn-persist-'));
  try {
    const svc1 = createEquationNewsService({ dataDir: dir });
    svc1.ingestItem({
      no: 30001,
      time: new Date().toISOString(),
      channels: ['tfmoves'],
      zh: '英伟达 NVDA 发布新一代 AI 芯片',
      en: 'Nvidia NVDA unveils next-gen AI chip',
      coins: ['NVDA'],
    }, 'rest');
    await svc1.flush();

    const raw = JSON.parse(await readFile(join(dir, 'equation-news.json'), 'utf8'));
    assert.equal(raw.items.length, 1);
    assert.equal(raw.items[0].no, 30001);

    const svc2 = createEquationNewsService({ dataDir: dir });
    const loaded = await svc2.loadPersisted();
    assert.equal(loaded, 1);
    assert.equal(svc2.list()[0].titleZh, '英伟达 NVDA 发布新一代 AI 芯片');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('signal-hub integrates equationNews evidence, sentiment blend, breaking high-severity vetoes, and health status', async () => {
  const eqSvc = createEquationNewsService({ enabled: true });
  const now = Date.now();
  eqSvc.ingestItem({
    no: 40001,
    time: new Date(now - 10 * 60_000).toISOString(),
    channels: ['main'],
    zh: '某主流跨链桥遭黑客攻击被盗 5000 万美元，涉及 ETH 资产',
    en: 'Major bridge hacked and drained $50M in ETH exploit',
    coins: ['ETH'],
    url: 'https://eqn.news/news/40001',
    ai: { summary: { type: 'other', points: [{ zh: '突发安全漏洞导致资金外流' }] } },
  }, 'rest');

  const hub = createSignalHub({
    equationNews: eqSvc,
    fetchImpl: async () => { throw new Error('offline'); },
    fsPaths: { stockPlanData: '', sectorInsights: '', cyberVerified: '', sentimentFallback: '' },
    env: {},
  });

  const bundle = await hub.collectSignals({ symbol: 'ETHUSDT', interval: '1h', bars: [] });
  const sent = bundle.byPillar.sentiment_research;
  assert.equal(sent.coverage, 'direct');
  assert.equal(sent.status, 'ok');
  assert.ok(sent.direction < 0, 'negative hack headline should tilt sentiment bearish');
  assert.equal(sent.evidence[0].source, '方程式新闻');
  assert.equal(sent.evidence[0].channel, 'main');
  assert.deepEqual(sent.evidence[0].aiSummary, ['突发安全漏洞导致资金外流']);
  assert.ok(sent.eventVetoes.some(v => v.severity === 'hard' && v.source === '方程式新闻'), 'recent high-severity hack must emit hard veto');

  const health = await hub.checkAdaptersHealth();
  const eqRow = health.services.find(s => s.id === 'equation_news');
  assert.ok(eqRow, 'checkAdaptersHealth must include equation_news row');
  assert.equal(eqRow.buffered, 1);
  assert.equal(eqRow.pillar, 'sentiment_research');
});
