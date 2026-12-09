import { isUsEquityFeed, usRegularSession } from '../src/market-session.js';
export const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;

// Bucket public 1h bars on Unix UTC boundaries. This is not an exchange session.
export function aggregateCandles(candles, bucketMs = FOUR_HOURS_MS, feed = {}) {
  if (!Number.isInteger(bucketMs) || bucketMs <= 0) throw new Error('聚合周期无效。');
  const groups = new Map(), sessionAligned = isUsEquityFeed(feed);
  const ordered = [...candles].filter(bar => ['timestamp', 'open', 'high', 'low', 'close'].every(key => Number.isFinite(bar?.[key])) && bar.high >= Math.max(bar.open, bar.close) && bar.low <= Math.min(bar.open, bar.close) && bar.low <= bar.high);
  ordered.sort((a, b) => a.timestamp - b.timestamp);
  for (const bar of ordered) {
    const session = sessionAligned ? usRegularSession(bar.timestamp) : null;
    // Off-grid intraday rows from Yahoo are quote snapshots, not hourly bars.
    if (session && (bar.timestamp < session.start || bar.timestamp >= session.end || (bar.timestamp-session.start)%3600000 !== 0)) continue;
    const timestamp = session ? session.start + Math.floor((bar.timestamp-session.start)/bucketMs)*bucketMs : Math.floor(bar.timestamp / bucketMs) * bucketMs;
    const closeTime = session ? Math.min(timestamp+bucketMs,session.end,Number.isFinite(bar.sessionEnd)?bar.sessionEnd:Infinity)-1 : undefined;
    const volume = Number.isFinite(bar.volume) && bar.volume >= 0 ? bar.volume : 0;
    const existing = groups.get(timestamp);
    if (!existing) {
      groups.set(timestamp, { timestamp, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume, sourceBars: 1, ...(session ? {closeTime,closed:closeTime<Date.now()} : {}) });
      continue;
    }
    existing.high = Math.max(existing.high, bar.high);
    existing.low = Math.min(existing.low, bar.low);
    existing.close = bar.close;
    existing.volume += volume;
    existing.sourceBars += 1;
  }
  return [...groups.values()];
}
