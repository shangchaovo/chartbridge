import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applySplitAdjustment, detectSwitchTs } from '../server/split-adjust.mjs';

const DAY = 86400e3;
const bar = (timestamp, close, extra = {}) => ({
  timestamp, open: close, high: close * 1.01, low: close * 0.99, close,
  volume: 1000, closeTime: timestamp + DAY - 1, closed: true, ...extra,
});

test('8:1 拆股把切换边界前的价格÷8、成交量×8，成交额守恒', () => {
  const eventDate = Date.UTC(2026, 10, 20, 2, 45); // 11-20 02:45 UTC 为切换后第一根
  const candles = [
    bar(eventDate - 2 * DAY, 800, { volume: 1000, turnover: 800_000 }),
    bar(eventDate - DAY, 760, { volume: 2000, turnover: 1_520_000 }),
    bar(eventDate, 92, { volume: 16000, turnover: 1_472_000 }),
    bar(eventDate + DAY, 90),
  ];
  const { candles: adjusted, applied } = applySplitAdjustment(
    candles, [{ date: eventDate, num: 8, den: 1, ratio: '8:1', switchTs: eventDate }], '1d');
  assert.equal(applied.length, 1);
  assert.equal(adjusted[0].close, 100);
  assert.equal(adjusted[1].close, 95);
  assert.equal(adjusted[0].volume, 8000);
  assert.equal(adjusted[1].volume, 16000);
  // 成交额（价格×数量）不变
  assert.equal(adjusted[0].close * adjusted[0].volume, 800_000);
  assert.equal(adjusted[1].close * adjusted[1].volume, 1_520_000);
  // 切换边界之后不动
  assert.equal(adjusted[2].close, 92);
  assert.equal(adjusted[2].volume, 16000);
  assert.equal(adjusted[3].close, 90);
});

test('1:10 反向拆股把边界前价格×10、成交量÷10', () => {
  const eventDate = Date.UTC(2026, 5, 1);
  const candles = [bar(eventDate - DAY, 5, { volume: 10000 }), bar(eventDate, 50, { volume: 1000 })];
  const { candles: adjusted } = applySplitAdjustment(
    candles, [{ date: eventDate, num: 1, den: 10, ratio: '1:10', switchTs: eventDate }], '1d');
  assert.equal(adjusted[0].close, 50);
  assert.equal(adjusted[0].volume, 1000);
  assert.equal(adjusted[1].close, 50);
});

test('多次拆股按边界复合（先 2:1 后 8:1）', () => {
  const first = Date.UTC(2026, 0, 10), second = Date.UTC(2026, 10, 20);
  const candles = [
    bar(first - DAY, 3200),      // 两次拆股之前：3200 ÷2 ÷8 = 200
    bar(first + DAY, 1500),      // 第一次之后第二次之前：1500 ÷8 ≈ 187.5
    bar(second + DAY, 90),
  ];
  const { candles: adjusted } = applySplitAdjustment(candles, [
    { date: first, num: 2, den: 1, ratio: '2:1', switchTs: first },
    { date: second, num: 8, den: 1, ratio: '8:1', switchTs: second },
  ], '1d');
  assert.equal(adjusted[0].close, 200);
  assert.equal(adjusted[1].close, 187.5);
  assert.equal(adjusted[2].close, 90);
});

test('日/周K边界取切换K线所在 UTC 日零点，混合日K只换算拆股前字段', () => {
  const switchTs = Date.UTC(2026, 10, 20, 2, 45);
  const candles = [
    bar(Date.UTC(2026, 10, 19), 760),
    // 拆股当日真实混合K线：开/高为拆股前成交，低/收为拆股后成交
    { timestamp: Date.UTC(2026, 10, 20), open: 749.1, high: 753.14, low: 78.37, close: 81.09, volume: 19753246, closed: true },
    bar(Date.UTC(2026, 10, 21), 81),
  ];
  const { candles: adjusted } = applySplitAdjustment(
    candles, [{ date: switchTs, num: 8, den: 1, ratio: '8:1', switchTs }], '1d');
  assert.equal(adjusted[0].close, 95);
  assert.equal(adjusted[1].open, 749.1 / 8);
  assert.equal(adjusted[1].high, 753.14 / 8);
  assert.equal(adjusted[1].low, 78.37);
  assert.equal(adjusted[1].close, 81.09);
  assert.equal(adjusted[2].close, 81);
  // 同样的切换在小时级：停牌后整根只有拆股后成交（开≈收）的K线不动
  const intraday = applySplitAdjustment(
    [bar(switchTs - 3600e3, 736.99), { timestamp: switchTs - 45 * 60000, open: 91.74, high: 93, low: 90.27, close: 92.11, volume: 239212, closed: true }],
    [{ date: switchTs, num: 8, den: 1, ratio: '8:1', switchTs }], '1h');
  assert.ok(Math.abs(intraday.candles[0].close - 736.99 / 8) < 1e-9);
  assert.equal(intraday.candles[1].open, 91.74);
  assert.equal(intraday.candles[1].close, 92.11);
  // 若停牌没发生、K线内跨拆股时刻（开=拆股前、收=拆股后），开/高被换算
  const crossed = applySplitAdjustment(
    [bar(switchTs - 3600e3, 736.99), { timestamp: switchTs - 1800000, open: 738, high: 740, low: 90.5, close: 92.11, volume: 239212, closed: true }],
    [{ date: switchTs, num: 8, den: 1, ratio: '8:1', switchTs }], '1h');
  assert.equal(crossed.candles[1].open, 738 / 8);
  assert.equal(crossed.candles[1].high, 740 / 8);
  assert.equal(crossed.candles[1].low, 90.5);
  assert.equal(crossed.candles[1].close, 92.11);
});

test('序列里定位切换K线：取贴近事件时间且比例吻合的位置', () => {
  const eventDate = Date.UTC(2026, 10, 20, 14, 30); // Yahoo 事件时间与实际切换有偏差
  const switchTs = Date.UTC(2026, 10, 20, 2, 45);
  const candles = [
    bar(switchTs - 3600e3, 736.99),
    bar(switchTs, 91.74),
    bar(switchTs + 3600e3, 92.11),
  ];
  assert.equal(detectSwitchTs(candles, 8, 1, eventDate), switchTs);
  // 无吻合位置时返回 null
  assert.equal(detectSwitchTs([bar(0, 100), bar(DAY, 99)], 8, 1, eventDate), null);
});

test('序列不含拆股（整体在拆股后）时不产生调整', () => {
  const eventDate = Date.UTC(2026, 10, 20);
  const candles = [bar(eventDate + DAY, 90), bar(eventDate + 2 * DAY, 91)];
  const { candles: adjusted, applied } = applySplitAdjustment(
    candles, [{ date: eventDate, num: 8, den: 1, ratio: '8:1', switchTs: eventDate }], '1d');
  assert.equal(applied.length, 0);
  assert.equal(adjusted, candles);
});

test('上游已自行回溯（边界处无跳变）时固定边界也不再生效', async () => {
  const root = await mkdtemp(join(tmpdir(), 'split-adjust-upstream-'));
  const dataDir = join(root, 'candles');
  const switchTs = Date.UTC(2026, 10, 20, 2, 0);
  // 模拟上游已回溯：整段连续，无 8 倍跳变，但固定边界仍指向 11-20 02:00
  const candles = [
    bar(switchTs - 2 * 3600e3, 92.5), bar(switchTs - 3600e3, 92.1),
    bar(switchTs, 91.74), bar(switchTs + 3600e3, 92.11),
  ];
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(dataDir, 'split-adjust-state.json'), JSON.stringify({
    contracts: { SNDKUSDT: { base: 'SNDK', equity: true, checkedAt: Date.now() } },
    splits: { SNDK: { checkedAt: Date.now(), splits: [{ date: switchTs, num: 8, den: 1, ratio: '8:1' }] } },
    resolved: { [`SNDKUSDT:${switchTs}`]: { '1h': switchTs, day: Math.floor(switchTs / 86400e3) * 86400e3 } },
    applied: {},
  }));
  const { initSplitAdjust, adjustSplitHistory } = await import('../server/split-adjust.mjs');
  await initSplitAdjust(dataDir);
  const out = await adjustSplitHistory('BINANCE:SNDKUSDT.P', candles, '1h');
  assert.equal(out.meta, null);
  assert.equal(out.candles[0].close, 92.5);
  await rm(root, { recursive: true, force: true });
});

test('迁移：存量分块被回溯重写，applied 标记保证幂等', async () => {
  const root = await mkdtemp(join(tmpdir(), 'split-adjust-'));
  const dataDir = join(root, 'candles');
  const series = join(dataDir, 'series');
  const folder = join(series, encodeURIComponent('BINANCE:SNDKUSDT.P'), '1d');
  await mkdir(folder, { recursive: true });
  const switchTs = Date.UTC(2026, 10, 20, 2, 45);
  const bars = [
    bar(Date.UTC(2026, 10, 18), 840),
    bar(Date.UTC(2026, 10, 19), 749.14),
    { timestamp: Date.UTC(2026, 10, 20), open: 749.1, high: 753.14, low: 78.37, close: 81.09, volume: 19753246, closed: true },
    bar(Date.UTC(2026, 10, 21), 81.11),
  ];
  await writeFile(join(folder, 'c-0-0-abc.json'), JSON.stringify(bars));
  await writeFile(join(folder, 'meta.json'), JSON.stringify({ symbol: 'BINANCE:SNDKUSDT.P', interval: '1d' }));
  // 预置状态：合约已判定为 EQUITY、拆股事件与切换边界已解析（不触网）
  await writeFile(join(dataDir, 'split-adjust-state.json'), JSON.stringify({
    contracts: { SNDKUSDT: { base: 'SNDK', equity: true, checkedAt: Date.now() } },
    splits: { SNDK: { checkedAt: Date.now(), splits: [{ date: switchTs, num: 8, den: 1, ratio: '8:1' }] } },
    resolved: { [`SNDKUSDT:${switchTs}`]: switchTs },
    applied: {},
  }));
  const { initSplitAdjust, migrateSplitHistory } = await import('../server/split-adjust.mjs');
  await initSplitAdjust(dataDir);
  const migrated = await migrateSplitHistory(series);
  assert.deepEqual(migrated, ['BINANCE:SNDKUSDT.P|1d']);
  const stored = JSON.parse(await readFile(join(folder, 'c-0-0-abc.json'), 'utf8'));
  assert.equal(stored[0].close, 105);
  assert.ok(Math.abs(stored[1].close - 749.14 / 8) < 1e-9);
  // 拆股当日的混合K线：开/高换算为拆股后口径，低/收不动
  assert.ok(Math.abs(stored[2].open - 749.1 / 8) < 1e-9);
  assert.ok(Math.abs(stored[2].high - 753.14 / 8) < 1e-9);
  assert.equal(stored[2].low, 78.37);
  assert.equal(stored[2].close, 81.09);
  assert.equal(stored[3].close, 81.11);
  // 第二次运行：applied 已覆盖，不再改动
  const again = await migrateSplitHistory(series);
  assert.deepEqual(again, []);
  const unchanged = JSON.parse(await readFile(join(folder, 'c-0-0-abc.json'), 'utf8'));
  assert.ok(Math.abs(unchanged[1].close - 749.14 / 8) < 1e-9);
  await rm(root, { recursive: true, force: true });
});

test('legacy v1 标记的序列被删除重建，标记升级 v:2 防止二次调整', async () => {
  const root = await mkdtemp(join(tmpdir(), 'split-adjust-legacy-'));
  const dataDir = join(root, 'candles');
  const series = join(dataDir, 'series');
  const folder = join(series, encodeURIComponent('BINANCE:SNDKUSDT.P'), '1d');
  await mkdir(folder, { recursive: true });
  const switchTs = Date.UTC(2026, 10, 20, 2, 45);
  // 旧版迁移产物：边界前被 ÷8
  await writeFile(join(folder, 'c-0-0-abc.json'), JSON.stringify([
    bar(Date.UTC(2026, 10, 19), 93.64), bar(Date.UTC(2026, 10, 20), 81.09),
  ]));
  await writeFile(join(dataDir, 'split-adjust-state.json'), JSON.stringify({
    contracts: { SNDKUSDT: { base: 'SNDK', equity: true, checkedAt: Date.now() } },
    splits: { SNDK: { checkedAt: Date.now(), splits: [{ date: switchTs, num: 8, den: 1, ratio: '8:1' }] } },
    resolved: { [`SNDKUSDT:${switchTs}`]: switchTs },
    applied: { 'BINANCE:SNDKUSDT.P|1d': [{ date: switchTs, num: 8, den: 1 }] },
  }));
  const { initSplitAdjust, migrateSplitHistory } = await import('../server/split-adjust.mjs');
  await initSplitAdjust(dataDir);
  await migrateSplitHistory(series);
  const state = JSON.parse(await readFile(join(dataDir, 'split-adjust-state.json'), 'utf8'));
  assert.equal(state.fix, 2);
  assert.equal(state.applied['BINANCE:SNDKUSDT.P|1d'][0].v, 2);
  // 缓存已删除，等待取数路径用修正后的逻辑重建
  await assert.rejects(readFile(join(folder, 'c-0-0-abc.json')));
  await rm(root, { recursive: true, force: true });
});
