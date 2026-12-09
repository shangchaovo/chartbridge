// Yahoo US cash equities use the exchange's local session, including DST.
// This policy is deliberately scoped; futures and FX have different sessions.
const zone = 'America/New_York';
const formatter = new Intl.DateTimeFormat('en-CA', {timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const sessions = new Map();
export const US_SESSION_ALIGNMENT = 'us-regular-session-v1';
export function isUsEquityFeed(meta = {}) {
  const timezone = meta.timezone || meta.exchangeTimezoneName;
  const exchange = meta.exchange || meta.fullExchangeName || meta.exchangeName || '';
  return timezone === zone && !/FUTURE|CURRENCY|CRYPTO/i.test(meta.instrumentType || '') &&
    /NASDAQ|NYSE|NYQ|NMS|NGM|NCM|PCX|BATS|CBOE|AMEX|ASE|SNP|DJI/i.test(exchange);
}
export function usRegularSession(timestamp) {
  const p = Object.fromEntries(formatter.formatToParts(timestamp).map(x => [x.type,x.value]));
  const key = `${p.year}-${p.month}-${p.day}`;
  if (sessions.has(key)) return sessions.get(key);
  const wall = Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute);
  const offset = wall - Math.floor(timestamp / 60000) * 60000;
  const midnight = Date.UTC(+p.year,+p.month-1,+p.day);
  const result = {start:midnight + 570*60000 - offset,end:midnight + 960*60000 - offset,day:key};
  if (sessions.size > 4096) sessions.clear();
  sessions.set(key,result);
  return result;
}
