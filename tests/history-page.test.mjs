import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_BARS, canLoadOlder, historyRequest, mergeOlderBars, historyHasMore, mergeRefresh, mergeChartSnapshot, canUpdateChartTail } from '../src/history-page.js';

test('a stale or delayed same-contract snapshot cannot rewind a newer streamed candle',()=>{
  const live={timestamp:100,close:330.23,sourceTime:135,receivedAt:140};
  const snapshot={candles:[{timestamp:100,close:328}],meta:{cache:'stale'}};
  assert.deepEqual(mergeChartSnapshot([live],snapshot,150),[live]);
  snapshot.meta={provider:'tradingview',sourceTime:100};
  assert.deepEqual(mergeChartSnapshot([live],snapshot,150),[live]);
  snapshot.candles=[{timestamp:100,closed:true,close:331},{timestamp:200,close:332}];
  assert.deepEqual(mergeChartSnapshot([live],snapshot,150),snapshot.candles);
});

test('history requests stay bounded per scroll and keep walking past the old total cap', () => {
  assert.equal(INITIAL_BARS, 800);
  assert.equal(canLoadOlder(Array.from({ length: 799 }, (_, i) => ({ timestamp: i }))), false);
  assert.equal(canLoadOlder(Array.from({ length: 800 }, (_, i) => ({ timestamp: i }))), true);
  assert.equal(canLoadOlder(Array.from({ length: 8000 }, (_, i) => ({ timestamp: i }))), true);
  assert.equal(canLoadOlder(Array.from({ length: 800 }, (_, i) => ({ timestamp: i })), { imported: true }), false);
  assert.equal(historyRequest({ symbol: 'BTCUSDT', interval: '1d', before: 0 }), null);
  const path = historyRequest({ symbol: 'BTCUSDT', interval: '1d', before: 1_700_000_000_000 });
  const params = new URL(path, 'http://local').searchParams;
  assert.equal(params.get('limit'), '1000');
  assert.equal(params.get('before'), '1700000000000');
  const merged = mergeOlderBars([{ timestamp: 30, close: 3 }], [{ timestamp: 10, close: 1 }, { timestamp: 30, close: 9 }], 30);
  assert.deepEqual(merged.added.map(bar => bar.timestamp), [10]);
  assert.equal(historyHasMore({ addedCount: 1, received: 1000, requested: 1000, exhausted: false }), true);
  assert.equal(historyHasMore({ addedCount: 1, received: 1000, requested: 1000, exhausted: true }), false);
  assert.equal(historyHasMore({ addedCount: 1, received: 40, requested: 1000, exhausted: false }), false);
  assert.equal(historyHasMore({ addedCount: 1, received: 40, requested: 1000, exhausted: false, historyIncomplete:true }), true);
  assert.equal(canLoadOlder([{timestamp:1}], {historyIncomplete:true}), true);
  const refreshed = mergeRefresh(
    [{ timestamp: 10, close: 1 }, { timestamp: 20, close: 2 }, { timestamp: 30, close: 3 }],
    [{ timestamp: 20, close: 4 }, { timestamp: 30, close: 5 }],
    [{ timestamp: 30, close: 6, sourceTime: 9 }],
  );
  assert.deepEqual(refreshed.map(bar => [bar.timestamp, bar.close]), [[10, 1], [20, 4], [30, 6]]);
});

test('a delayed refresh cannot delete newer streamed bars or overwrite ticks received during its request', () => {
  const existing = [{ timestamp: 10, close: 1 }, { timestamp: 20, close: 2 }, { timestamp: 30, close: 3 }];
  const stale = [{ timestamp: 10, close: 1 }, { timestamp: 20, close: 2.1 }];
  assert.deepEqual(mergeRefresh(existing, stale).map(bar => [bar.timestamp, bar.close]), [[10, 1], [20, 2.1], [30, 3]]);
  const recent = { timestamp: 30, close: 4, sourceTime: 95, receivedAt: 105 };
  assert.equal(mergeRefresh(existing, [{ timestamp: 30, close: 3.5 }], [recent]).at(-1).close, 4);
});

test('refresh updates only the tail when all historical OHLCV still agree', () => {
  const bars = [10, 20, 30].map(timestamp => ({ timestamp, open: 1, high: 3, low: 1, close: 2, volume: 10 }));
  assert.equal(canUpdateChartTail(bars, [...bars.slice(0, -1), { ...bars[2], close: 3 }]), true);
  assert.equal(canUpdateChartTail(bars, [...bars, { ...bars[2], timestamp: 40 }]), true);
  for (const key of ['open', 'high', 'low', 'close', 'volume', 'turnover', 'timestamp']) {
    const changed = structuredClone(bars); changed[1][key]=(changed[1][key]||0)+1;
    assert.equal(canUpdateChartTail(bars, changed), false, `${key} corrections must recalculate indicators`);
  }
  assert.equal(canUpdateChartTail(bars, bars.slice(1)), false);
  assert.equal(canUpdateChartTail(bars, [{ ...bars[0], timestamp: 5 }, ...bars]), false);
});
