export const MIN_STUDY_BARS=12;
export const MAX_STUDY_BARS=5000;
export const DEFAULT_STUDY_BARS=720;
export const SCREENING_VERSION=2;
// 旧版客户端固定分析最近 180 根。
export const LEGACY_STUDY_BARS=180;

export function studyScope({lookback=LEGACY_STUDY_BARS,from,to}={}) {
  return from===undefined ? 'bars:'+lookback : ['view',from,to,lookback].join(':');
}

export function studyRequestKey({symbol,interval,...range}) {
  return [symbol,interval,studyScope(range)].join('|');
}

export function studyBarClosed(bar,hasLater,now=Date.now()) {
  if (!bar || !Number.isSafeInteger(bar.timestamp) || bar.timestamp<=0 || bar.timestamp>now) return false;
  const timed=Number.isFinite(bar.closeTime);
  if (timed && (bar.closeTime<bar.timestamp || bar.closeTime>now)) return false;
  return bar.closed===true || (bar.closed===undefined && (timed || hasLater));
}

export function captureStudyWindow(chart,closedThrough) {
  const rows=chart?.getDataList(), bounds=chart?.getVisibleRange();
  if (!bounds || !rows?.length || !Number.isFinite(closedThrough)) return null;
  const first=Math.max(0,Math.floor(bounds.from)), end=Math.min(rows.length,Math.ceil(bounds.to));
  const now=Date.now();
  const visible=rows.slice(first,end).filter((b,i)=>b.timestamp<=closedThrough && studyBarClosed(b,first+i<rows.length-1,now));
  if (visible.length<MIN_STUDY_BARS || visible.length>MAX_STUDY_BARS) return null;
  return {lookback:visible.length,from:visible[0].timestamp,to:visible.at(-1).timestamp};
}
