import { INTERVAL_MS } from './bar-countdown.js';

// 币安日线按 UTC 切换，周线按 UTC 周一切换。
export function binPerpBucket(time, interval) {
  const span = INTERVAL_MS[interval], offset = interval === '1w' ? 4 * INTERVAL_MS['1d'] : 0;
  return Math.floor((time - offset) / span) * span + offset;
}

/** 只检查真实记录之间的时间空档。before 是开盘时间的排他上界。 */
export function binPerpCoverage(candles, interval, before, now = Date.now()) {
  const span = INTERVAL_MS[interval];
  const expectedBarTime = binPerpBucket(before == null ? now : Math.min(before - 1, now), interval);
  let gapCount = 0, missingBars = 0;
  for (let i = 1; i < candles.length; i++) {
    const skipped = Math.floor((candles[i].timestamp - candles[i-1].timestamp) / span) - 1;
    if (skipped > 0) { gapCount++; missingBars += skipped; }
  }
  return { expectedBarTime, tailCurrent: candles.length ? candles.at(-1).timestamp === expectedBarTime : null,
    historyGap: gapCount > 0, gapCount, missingBars };
}
