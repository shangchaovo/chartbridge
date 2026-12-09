// 币安 U 本位永续历史快照。盘中报价和 K 线使用 MarketHub 的合约推送。
import { MarketDataError } from './market-data.mjs';
import { marketFetch } from './market-routing.mjs';
import { adjustSplitHistory } from './split-adjust.mjs';
import { collectPagedCandles, PAGE_GAP_MS, sleep } from './candle-pages.mjs';
import { isBinPerpSymbol } from '../src/crypto-venues.js';
import { INTERVAL_MS } from '../src/bar-countdown.js';
import { binPerpBucket, binPerpCoverage } from '../src/binance-perp-coverage.js';

const REST = 'https://www.binance.com';
const KLINE_BASE = `${REST}/fapi/v1/klines`;
const TICKER_BASE = `${REST}/fapi/v1/ticker/24hr`;
const TIMEOUT_MS = 12_000;
const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const numberOrNull = value => finite(value) ? Number(value) : null;

export { isBinPerpSymbol };
export const BIN_PERP_STREAM = 'wss://fstream.binance.com/market/stream';
export function binPerpCacheCovers(saved, interval, before, now = Date.now()) {
  if (!saved.complete) return false;
  if (!saved.candles.length) return before != null && saved.exhausted;
  const coverage = binPerpCoverage(saved.candles, interval, before, now);
  return coverage.tailCurrent && !coverage.historyGap;
}
let restLimit = { until: 0, status: 0 };
export const binPerpCode = symbol => isBinPerpSymbol(symbol) ? symbol.slice(8) : null;
export function binPerpSourceName(symbol) {
  const code=binPerpCode(symbol);
  if(code==='XAUUSDT')return 'Binance 黄金永续';
  if(code==='XAGUSDT')return 'Binance 白银永续';
  return `Binance · ${code?.match(/USDT$|USDC$|USD1$/)?.[0] || 'U本位'} 永续`;
}

export async function fetchBinPerpTicker(symbol) {
  const code = binPerpCode(symbol);
  if (!code) return null;
  const row = await fetchJson(`${TICKER_BASE}?${new URLSearchParams({ symbol: code })}`);
  if (!finite(row?.lastPrice) || Number(row.lastPrice) <= 0 || !finite(row.closeTime) ||
      Number(row.closeTime) <= 0 || Number(row.closeTime) > Date.now() + 60000 || (row.symbol && row.symbol !== code)) return null;
  return {
    price: numberOrNull(row?.lastPrice), change: numberOrNull(row?.priceChange),
    changePercent: numberOrNull(row?.priceChangePercent), previousClose: numberOrNull(row?.prevClosePrice),
    open: numberOrNull(row?.openPrice), high: numberOrNull(row?.highPrice), low: numberOrNull(row?.lowPrice),
    volume: numberOrNull(row?.quoteVolume), baseVolume: numberOrNull(row?.volume),
    timestamp: finite(row?.closeTime) ? Number(row.closeTime) : null, changePeriod: 'rolling-24h',
  };
}

export async function fetchBinPerpPage({ symbol, interval, before, limit = 1500 }) {
  const code = binPerpCode(symbol);
  if (!code) throw new MarketDataError('无效的币安永续符号。', 'INVALID_SYMBOL', 400, { provider: 'binance-perp' });
  const params = new URLSearchParams({ symbol: code, interval, limit: String(limit) });
  if (before != null) params.set('endTime', String(before - 1));
  const sourceUrl = `${KLINE_BASE}?${params}`;
  const bars = await fetchJson(sourceUrl);
  if (!Array.isArray(bars)) throw new MarketDataError('币安永续未返回 K 线数组。', 'INVALID_UPSTREAM_RESPONSE', 502, { provider: 'binance-perp', sourceUrl });
  const now = Date.now();
  const candles = bars.filter(row => Array.isArray(row) && row.length >= 7 && row.slice(0, 7).every(finite)).map(row => ({
    timestamp: Number(row[0]), open: Number(row[1]), high: Number(row[2]), low: Number(row[3]), close: Number(row[4]),
    volume: Number(row[5]), closeTime: Number(row[6]), closed: Number(row[6]) < now, ...(finite(row[7]) ? { turnover: Number(row[7]) } : {}),
  })).filter(c => c.timestamp > 0 && c.timestamp <= now && c.closeTime >= c.timestamp && c.volume >= 0 &&
    c.low > 0 && c.high >= Math.max(c.open,c.close) && c.low <= Math.min(c.open,c.close)).sort((a, b) => a.timestamp - b.timestamp);
  if (bars.length && !candles.length) throw new MarketDataError('币安永续未返回有效 K 线。','INVALID_UPSTREAM_RESPONSE',502,{provider:'binance-perp'});
  // 币安股票永续不回溯正股拆股，跨拆股日的原始K线在这里统一回溯（详见 split-adjust.mjs）。
  const split = await adjustSplitHistory(symbol, candles, interval).catch(() => ({ candles, meta: null }));
  return { candles: split.candles, exhausted: bars.length < limit, meta: { provider: 'binance-perp', providerName: binPerpSourceName(symbol), sourceUrl, exhausted: bars.length < limit,
    ...(split.meta ? { splitAdjusted: split.meta.splitAdjusted, warnings: [split.meta.warning] } : {}) } };
}

export function binPerpCloseQuote(bar, observedAt) {
  return { price: bar.close, timestamp: Math.min(bar.closeTime ?? bar.timestamp, observedAt),
    change: null, changePercent: null, volume: bar.volume, fallback: true };
}

export async function fetchBinPerpCandles({ symbol, interval, limit, before }) {
  const code = binPerpCode(symbol);
  if (!code) throw new MarketDataError('无效的币安永续符号。', 'INVALID_SYMBOL', 400, { provider: 'binance-perp' });
  const params = new URLSearchParams({ symbol: code, interval, limit: String(Math.min(limit, 1500)) });
  if (before != null) params.set('endTime', String(before - 1));
  const sourceUrl = `${KLINE_BASE}?${params}`;
  const warnings = ['币安 TradFi 永续公共 K 线；最后一根 K 线可能仍在形成。',
    ...(['XAUUSDT','XAGUSDT'].includes(code)?['这是币安 USDT 计价的贵金属永续合约，价格不等同于现货黄金/白银或 PYTH 预言机。']:[])];
  let exhausted = false;
  const paged = await collectPagedCandles({
    limit, pageSize: Math.min(limit, 1500), before, stopOnShortPage: false, pause: () => exhausted ? undefined : sleep(PAGE_GAP_MS),
    fetchPage: async ({ limit: pageLimit, endTime }) => {
      if (exhausted) return [];
      const page = await fetchBinPerpPage({symbol, interval, limit: pageLimit, before: endTime == null ? undefined : endTime + 1});
      exhausted = page.exhausted;
      return page.candles;
    },
  });
  const candles = paged.rows;
  if (!candles.length) throw new MarketDataError('币安永续未返回有效 K 线。', 'NO_DATA', 404, { provider: 'binance-perp' });
  const ticker = before == null ? await fetchBinPerpTicker(symbol).catch(() => null) : null;
  const last = candles.at(-1);
  // 历史收盘价使用该根的时间，形成中的快照最多取本次观察时间。
  return {
    symbol, interval, candles,
    quote: ticker || binPerpCloseQuote(last, Date.now()),
    meta: {
      provider: 'binance-perp', providerName: binPerpSourceName(symbol), sourceUrl, exchange: 'BINANCE',
      currency: code.match(/USDT$|USDC$|USD1$/)[0], name: SYMBOL_NAME.get(symbol) || symbol, timezone: 'UTC', delayMinutes: 0,
      feedType: 'snapshot', priceBasis: 'perpetual', fetchedAt: Date.now(), lastCandleTime: last.timestamp,
      requestedLimit: limit, returnedCount: candles.length, exhausted: paged.exhausted,
      warnings: [...warnings, ...(!ticker ? ['使用本页最后一根 K 线的收盘价，24 小时涨跌幅留空。'] : [])],
    },
  };
}

// 仅在行情接口暂时不可用时采用相同交易所、相同结算币的 .P 合约。双源均失败时由调用方回退到旧缓存。
export async function binPerpHistoryBackup(args, error, tvCandles, savedBars = []) {
  const {symbol, interval, before, limit} = args;
  const status = error.details?.upstreamStatus;
  if (!isBinPerpSymbol(symbol) || !(['UPSTREAM_TIMEOUT','UPSTREAM_UNAVAILABLE','UPSTREAM_STALE'].includes(error.code) ||
      [418,429].includes(status) || status >= 500)) throw error;
  const exact = symbol + '.P', currency = symbol.match(/USDT$|USDC$|USD1$/)[0];
  try {
    const data = await tvCandles({...args, symbol: exact});
    if (data.meta.sourceSymbol !== exact || data.meta.exchange?.toUpperCase() !== 'BINANCE' ||
        data.meta.instrumentType !== 'swap' || data.meta.currency !== currency) throw Error('备用源未确认同一币安永续合约');
    const known = new Map(savedBars.map(bar => [bar.timestamp,bar]));
    const candles = data.candles.map(bar => {
      const old = known.get(bar.timestamp);
      // 备用源缺成交额。仅在同一根 OHLCV 完全吻合时沿用交易所原值。
      const turnover = Number.isFinite(old?.turnover) && ['open','high','low','close','volume'].every(k => old[k] === bar[k])
        ? {turnover: old.turnover} : {};
      return {...bar, ...turnover, closeTime: bar.timestamp + INTERVAL_MS[interval] - 1};
    });
    const last = candles.at(-1);
    if (!last || candles.some(bar=>bar.timestamp!==binPerpBucket(bar.timestamp,interval)) ||
        (before == null && !binPerpCoverage(candles,interval,before).tailCurrent) || last.timestamp > Date.now() ||
        (before != null && last.timestamp >= before)) throw Error('备用源未返回所需时段的 K 线');
    return { symbol, interval, candles, quote: binPerpCloseQuote(last, last.closed ? last.closeTime : last.timestamp),
      meta: {...data.meta, providerName: 'TradingView · 币安永续', exchange: 'BINANCE', priceBasis: 'perpetual',
        sourceUrl: 'https://www.tradingview.com/chart/?symbol=' + encodeURIComponent(exact), lastCandleTime: last.timestamp,
        fetchedAt: Date.now(), requestedLimit: limit, returnedCount: candles.length, historyIncomplete: candles.length < limit,
        warnings: [`币安历史接口未完整返回请求的数据（${error.message}）。已核对备用源 TradingView 的 ${exact}。`, ...data.meta.warnings]} };
  } catch (backupError) {
    throw new MarketDataError(`${error.message} 同合约备用历史不可用：${backupError.message}`, error.code, error.status, error.details);
  }
}

// 本地记录仅补在线返回区间内部的已收盘空档，不替换在线记录。
function withCachedGapBars(data,savedBars,args) {
  const first = data.candles[0].timestamp, last = data.candles.at(-1).timestamp;
  const byTime = new Map(data.candles.map(bar => [bar.timestamp,bar]));
  for (const bar of savedBars) {
    if (bar.closed === true && bar.timestamp > first && bar.timestamp < last &&
        bar.timestamp === binPerpBucket(bar.timestamp,args.interval) && !byTime.has(bar.timestamp)) byTime.set(bar.timestamp,bar);
  }
  if (byTime.size === data.candles.length) return data;
  const candles = [...byTime.values()].sort((a,b)=>a.timestamp-b.timestamp).slice(-args.limit);
  return {...data,candles,meta:{...data.meta,returnedCount:candles.length,historyIncomplete:candles.length<args.limit && data.meta.historyIncomplete===true,
    warnings:[...data.meta.warnings,'已用本机保存的同合约已收盘 K 线补入缺少的时间段。']}};
}

function mergePerpSources(primary,backup,args) {
  // 按时间合并后再截取请求的大小。主源在重叠时间上优先，保留交易所给出的 OHLCV 和成交额。
  const byTime = new Map(backup.candles.map(bar=>[bar.timestamp,bar]));
  for (const bar of primary.candles) byTime.set(bar.timestamp,bar);
  const candles=[...byTime.values()].sort((a,b)=>a.timestamp-b.timestamp).slice(-args.limit);
  const nativeBars=new Set(primary.candles);
  const fromPrimary=candles.filter(bar=>nativeBars.has(bar)).length;
  if (fromPrimary === candles.length) return primary;
  const last=candles.at(-1),tailSource=nativeBars.has(last)?primary:backup;
  const result={...tailSource,candles,meta:{...tailSource.meta,lastCandleTime:last.timestamp,returnedCount:candles.length,
    historyIncomplete:candles.length<args.limit,exhausted:false,
    warnings:[...new Set([...primary.meta.warnings,...backup.meta.warnings]),
      `同一时间的记录优先采用币安历史，备用记录来自同合约 TradingView 历史。末根来自 ${tailSource.meta.providerName}。`]}};
  if (tailSource===backup && !primary.quote?.fallback && primary.quote?.timestamp >= backup.quote.timestamp) {
    result.quote=primary.quote;
    result.meta.quoteSource=primary.meta.quoteSource||{...primary.meta,sourceUrl:`${TICKER_BASE}?symbol=${binPerpCode(args.symbol)}`};
  }
  return result;
}

export async function binPerpChartHistory(args,savedBars,primaryCandles,tvCandles) {
  let primary;
  try { primary = await primaryCandles(args); }
  catch (error) {
    const backup=await binPerpHistoryBackup(args,error,tvCandles,savedBars);
    return withCachedGapBars(backup,savedBars,args);
  }
  const cached=withCachedGapBars(primary,savedBars,args);
  const coverage = binPerpCoverage(cached.candles,args.interval,args.before);
  if (coverage.tailCurrent && !coverage.historyGap) return cached;
  // 源曾停盘或近期成交稀疏时，保留确实取到的 K 线，并披露仍未覆盖的时段。
  const error = Object.assign(new Error('币安历史未覆盖请求时段。'),{code:'UPSTREAM_STALE',status:502});
  try {
    const backup = await binPerpHistoryBackup(args,error,tvCandles,savedBars);
    return withCachedGapBars(mergePerpSources(primary,backup,args),savedBars,args);
  } catch (failure) {
    return {...cached,meta:{...cached.meta,warnings:[...cached.meta.warnings,failure.message]}};
  }
}

export const BIN_PERP_CATALOG = Object.freeze([
  ['BINANCE:TSLAUSDT', '特斯拉 USDT 美股永续', 'binance-perp', 'BINANCE', 'USDT', 'perpetual'],
  ['BINANCE:AAPLUSDT', '苹果 USDT 美股永续', 'binance-perp', 'BINANCE', 'USDT', 'perpetual'],
  ['BINANCE:NVDAUSDT', '英伟达 USDT 美股永续', 'binance-perp', 'BINANCE', 'USDT', 'perpetual'],
  ['BINANCE:MSTRUSDT', '微策略 USDT 美股永续', 'binance-perp', 'BINANCE', 'USDT', 'perpetual'],
  ['BINANCE:COINUSDT', 'Coinbase USDT 美股永续', 'binance-perp', 'BINANCE', 'USDT', 'perpetual'],
  ['BINANCE:HOODUSDT', 'Robinhood USDT 美股永续', 'binance-perp', 'BINANCE', 'USDT', 'perpetual'],
  ['BINANCE:CRCLUSDT', 'Circl USDT 美股永续', 'binance-perp', 'BINANCE', 'USDT', 'perpetual'],
  ['BINANCE:PLTRUSDT', 'Palantir USDT 美股永续', 'binance-perp', 'BINANCE', 'USDT', 'perpetual'],
  ['BINANCE:QQQUSDT', '纳指100ETF USDT 永续', 'binance-perp', 'BINANCE', 'USDT', 'perpetual'],
  ['BINANCE:SPYUSDT', '标普500ETF USDT 永续', 'binance-perp', 'BINANCE', 'USDT', 'perpetual'],
  ['BINANCE:INTCUSDT', '英特尔 USDT 美股永续', 'binance-perp', 'BINANCE', 'USDT', 'perpetual'],
  ['BINANCE:AMDUSDT', 'AMD USDT 美股永续', 'binance-perp', 'BINANCE', 'USDT', 'perpetual'],
  ['BINANCE:METAUSDT', 'Meta USDT 美股永续', 'binance-perp', 'BINANCE', 'USDT', 'perpetual'],
  ['BINANCE:MSFTUSDT', '微软 USDT 美股永续', 'binance-perp', 'BINANCE', 'USDT', 'perpetual'],
  ['BINANCE:AMZNUSDT', '亚马逊 USDT 美股永续', 'binance-perp', 'BINANCE', 'USDT', 'perpetual'],
  ['BINANCE:GOOGLUSDT', '谷歌 USDT 美股永续', 'binance-perp', 'BINANCE', 'USDT', 'perpetual'],
].map(([symbol, name, market, exchange, currency, type]) => Object.freeze({
  symbol, name, market: 'us-binance', exchange, currency, type, provider: 'binance-perp',
})));
const SYMBOL_NAME = new Map(BIN_PERP_CATALOG.map(item => [item.symbol, item.name]));

async function fetchJson(url) {
  if (Date.now() < restLimit.until) throw rateLimitError(url);
  let response;
  try {
    response = await marketFetch(url, {
      headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 LocalChart/1.0' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const timeout = error.name === 'TimeoutError' || error.name === 'AbortError';
    throw new MarketDataError(`币安永续 ${timeout ? '行情请求超时' : '行情网络请求失败'}。`,
      timeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE', timeout ? 504 : 502, { provider: 'binance-perp', sourceUrl: url });
  }
  if (!response.ok) {
    if ([418, 429].includes(response.status)) {
      const now = Date.now(), retry = response.headers.get('retry-after');
      const reset = retry && (finite(retry) ? now + Number(retry) * 1000 : Date.parse(retry));
      const body = await response.json().catch(() => null);
      const bannedUntil = Number(/banned until (\d{13})/i.exec(body?.msg || '')?.[1]) || 0;
      const announced = Math.max(reset || 0, bannedUntil);
      const until = announced > now ? announced : now + (response.status === 418 ? 300000 : 60000);
      if (until >= restLimit.until) restLimit = { until, status: response.status };
      throw rateLimitError(url);
    }
    throw new MarketDataError(`币安永续请求失败（HTTP ${response.status}）。`, 'UPSTREAM_HTTP_ERROR', 502,
      { provider: 'binance-perp', sourceUrl: url, upstreamStatus: response.status });
  }
  try { return await response.json(); }
  catch { throw new MarketDataError('币安永续返回非 JSON 响应。', 'INVALID_UPSTREAM_RESPONSE', 502, { provider: 'binance-perp' }); }
}

function rateLimitError(url) {
  return new MarketDataError(`币安永续接口限流（HTTP ${restLimit.status}），已暂停请求。`, 'UPSTREAM_RATE_LIMIT', 503,
    {provider:'binance-perp', sourceUrl:url, upstreamStatus:restLimit.status, retryAt:restLimit.until});
}
