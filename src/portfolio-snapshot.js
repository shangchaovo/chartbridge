export const FRESH_MS = 60000, MAX_AGE_MS = 10*60000;

export function portfolioSnapshot(data, now=Date.now()){
  const stamp=data?.positions_ms===undefined?data?.snapshot_ms:data.positions_ms;
  const errors=Array.isArray(data?.snapshot_errors)?data.snapshot_errors:[];
  const state=data?.snapshot_state;
  const legacyKnown=state==null && (data?.positions_available===true ||
    errors.every(e=>/现货|spot/i.test(String(e)) && !/合约|持仓|futures|position/i.test(String(e))));
  const confirmed=data?.positions_available!==false && data?.bridge?.state!=='unavailable' &&
    (['live','stale'].includes(state) || legacyKnown);
  const usable=confirmed && Array.isArray(data?.positions) && Number.isFinite(stamp) && stamp>0 && stamp<=now+5000 && now-stamp<=MAX_AGE_MS;
  return {stamp,usable,live:usable && now-stamp<=FRESH_MS && data.snapshot_state!=='stale' &&
    !['cached','unavailable'].includes(data.bridge?.state)};
}
