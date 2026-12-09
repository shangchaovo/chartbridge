/** First paint stays on the recent window. Scrolling left asks for the next bounded chunk until the source is exhausted. */
export const INITIAL_BARS = 800;
export const HISTORY_PAGE = 1000;

export function canLoadOlder(candles, { imported = false, historyIncomplete = false } = {}) {
  return !imported && Array.isArray(candles) && candles.length > 0 && (candles.length >= INITIAL_BARS || historyIncomplete);
}

export function historyRequest({ symbol, interval, before }) {
  if (!Number.isFinite(before) || before <= 0) return null;
  const params = new URLSearchParams({
    symbol,
    interval,
    limit: String(HISTORY_PAGE),
    before: String(before),
  });
  return `/api/candles?${params}`;
}

export function mergeOlderBars(existing, older, before) {
  const incoming = (Array.isArray(older) ? older : []).filter(bar => Number(bar?.timestamp) < before);
  const seen = new Set((existing || []).map(bar => bar.timestamp));
  const added = incoming.filter(bar => !seen.has(bar.timestamp));
  const candles = [...added, ...(existing || [])].sort((a, b) => a.timestamp - b.timestamp);
  return { candles, added };
}

export function historyHasMore({ addedCount, received, requested, exhausted, historyIncomplete = false }) {
  if (exhausted) return false;
  return addedCount > 0 && (received >= requested || historyIncomplete);
}

/** Keep bars older than the refreshed window when a live refresh only returns the latest page. */
export function mergeRefresh(existing, fresh, recent = []) {
  // A stale/short snapshot must not remove newer bars already received over the stream.
  return [...new Map([...(existing || []), ...(fresh || []), ...recent].map(bar => [bar.timestamp, bar])).values()]
    .sort((a, b) => a.timestamp - b.timestamp);
}

export function mergeChartSnapshot(existing, snapshot, startedAt) {
  const tail = snapshot.candles.at(-1);
  const recent = existing.filter(bar => bar.receivedAt >= startedAt || (Number.isFinite(bar.sourceTime) &&
    (snapshot.meta.cache === 'stale' || (bar.timestamp === tail?.timestamp && !tail.closed &&
      (bar.closed || (snapshot.meta.provider === 'tradingview' && bar.sourceTime >= snapshot.meta.sourceTime))))));
  return mergeRefresh(existing, snapshot.candles, recent);
}

/** updateData can only replace the last bar or append; historical corrections require a full recalculation. */
export function canUpdateChartTail(previous, next) {
  if (!previous?.length || next.length < previous.length) return false;
  const keys = ['timestamp', 'open', 'high', 'low', 'close', 'volume', 'turnover', 'closeTime', 'closed'];
  for (let i = 0; i < previous.length - 1; i++) {
    if (keys.some(key => previous[i][key] !== next[i]?.[key])) return false;
  }
  return previous.at(-1).timestamp === next[previous.length - 1]?.timestamp;
}
