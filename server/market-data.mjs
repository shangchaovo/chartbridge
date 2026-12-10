/** Public, read-only feeds. No generated prices, implicit cache, account access, or orders. */
import { FUTURES_CATALOG, isDomesticFuture, fetchSinaCandles } from './public-feeds.mjs';
import { aggregateCandles, FOUR_HOURS_MS } from './aggregate-bars.mjs';
import { isUsEquityFeed, usRegularSession, US_SESSION_ALIGNMENT } from '../src/market-session.js';
import { isOkxSymbol, isKrakenSymbol, fetchOkxCandles, fetchKrakenCandles, fetchOkxPage, fetchKrakenPage } from './exchange-feeds.mjs';
import { isBinPerpSymbol, fetchBinPerpCandles, fetchBinPerpPage, BIN_PERP_CATALOG } from './binance-perp.mjs';
import { EXTRA_SYMBOLS, lookupCode } from './symbol-directory.mjs';
import { collectPagedCandles, PAGE_GAP_MS, sleep } from './candle-pages.mjs';
import { isWatchlistFeed, fetchWatchlistCandles } from './watchlist-feeds.mjs';
import { FREE_GOLD_SOURCES } from './free-gold.mjs';
import { isLongportSymbol, fetchLongportCandles, loadKeys } from './longport-feeds.mjs';
import { CRYPTO_VENUE_CATALOG, hasCryptoVenuePrefix } from '../src/crypto-venues.js';
import { fetchVenueCandles, fetchVenuePage } from './crypto-venue-feeds.mjs';
import { marketFetch } from './market-routing.mjs';
const TIMEOUT_MS = 12_000;
const YAHOO = 'https://query1.finance.yahoo.com';
const BINANCE = 'https://data-api.binance.vision';
const YAHOO_COVERAGE = 'https://help.yahoo.com/kb/SLN2352.html';

export const SUPPORTED_INTERVALS = Object.freeze(['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']);
/** One request, chart page, or research sample. Upstream page size is smaller and is walked until this cap. */
export const MAX_CANDLE_LIMIT = 5000;

const DAY_MS = 86_400_000;
const YAHOO_INTRADAY = {
  '1m': { minutes: 1, days: 30 }, '5m': { minutes: 5, days: 60 },
  '15m': { minutes: 15, days: 60 }, '30m': { minutes: 30, days: 60 }, '1h': { minutes: 60, days: 730 },
};
// Yahoo 收到请求时也会计算滚动边界，给传输时间及两端时钟留出余量。
const YAHOO_BOUNDARY_MARGIN_MS = 5 * 60_000;
function yahooSpanMs(interval, limit) {
  const bars = Math.max(2, Number(limit) || 2);
  const intraday = YAHOO_INTRADAY[interval];
  if (intraday) {
    const windowDays = Math.max(7, Math.ceil(bars * intraday.minutes / 240) + 2);
    return Math.min(interval === '1m' ? 7 : intraday.days, windowDays) * DAY_MS;
  }
  if (interval === '1w') return Math.min(120 * 365 * DAY_MS, Math.ceil(bars * 9) * DAY_MS);
  return Math.min(120 * 365 * DAY_MS, Math.ceil(bars * 1.8) * DAY_MS);
}
const YAHOO_SOURCE_INTERVAL = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '1d': '1d', '1w': '1wk' };

export function candleCursor(before) {
  if (before == null || before === '') return undefined;
  const value = Number(before);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new MarketDataError('历史游标必须是正整数毫秒时间。', 'INVALID_BEFORE', 400);
  }
  return value;
}

const BASE_SYMBOL_CATALOG = Object.freeze([
  ['BTCUSDT', '比特币 Bitcoin / USDT', 'crypto', 'BINANCE', 'USDT', 'crypto'],
  ['ETHUSDT', '以太坊 Ethereum / USDT', 'crypto', 'BINANCE', 'USDT', 'crypto'],
  ['SOLUSDT', 'Solana / USDT', 'crypto', 'BINANCE', 'USDT', 'crypto'],
  ['BNBUSDT', 'BNB / USDT', 'crypto', 'BINANCE', 'USDT', 'crypto'],
  ['XRPUSDT', 'XRP / USDT', 'crypto', 'BINANCE', 'USDT', 'crypto'],
  ['DOGEUSDT', '狗狗币 Dogecoin / USDT', 'crypto', 'BINANCE', 'USDT', 'crypto'],
  ['ADAUSDT', 'Cardano / USDT', 'crypto', 'BINANCE', 'USDT', 'crypto'],
  ['AAPL', '苹果 Apple', 'us', 'NASDAQ', 'USD', 'stock'],
  ['NVDA', '英伟达 NVIDIA', 'us', 'NASDAQ', 'USD', 'stock'],
  ['MSFT', '微软 Microsoft', 'us', 'NASDAQ', 'USD', 'stock'],
  ['TSLA', '特斯拉 Tesla', 'us', 'NASDAQ', 'USD', 'stock'],
  ['AMZN', '亚马逊 Amazon', 'us', 'NASDAQ', 'USD', 'stock'],
  ['GOOGL', '谷歌 Alphabet', 'us', 'NASDAQ', 'USD', 'stock'],
  ['META', 'Meta Platforms', 'us', 'NASDAQ', 'USD', 'stock'],
  ['AMD', '超微半导体 AMD', 'us', 'NASDAQ', 'USD', 'stock'],
  ['SPY', 'SPDR 标普 500 ETF', 'us', 'NYSE ARCA', 'USD', 'etf'],
  ['QQQ', 'Invesco 纳斯达克 100 ETF', 'us', 'NASDAQ', 'USD', 'etf'],
  ['0700.HK', '腾讯控股 Tencent', 'hk', 'HKEX', 'HKD', 'stock'],
  ['9988.HK', '阿里巴巴 Alibaba', 'hk', 'HKEX', 'HKD', 'stock'],
  ['3690.HK', '美团 Meituan', 'hk', 'HKEX', 'HKD', 'stock'],
  ['1810.HK', '小米集团 Xiaomi', 'hk', 'HKEX', 'HKD', 'stock'],
  ['9618.HK', '京东集团 JD.com', 'hk', 'HKEX', 'HKD', 'stock'],
  ['0005.HK', '汇丰控股 HSBC', 'hk', 'HKEX', 'HKD', 'stock'],
  ['EURUSD=X', '欧元 / 美元 EUR/USD', 'forex', 'FX', 'USD', 'forex'],
  ['GBPUSD=X', '英镑 / 美元 GBP/USD', 'forex', 'FX', 'USD', 'forex'],
  ['JPY=X', '美元 / 日元 USD/JPY', 'forex', 'FX', 'JPY', 'forex'],
  ['AUDUSD=X', '澳元 / 美元 AUD/USD', 'forex', 'FX', 'USD', 'forex'],
  ['CNY=X', '美元 / 人民币 USD/CNY', 'forex', 'FX', 'CNY', 'forex'],
  ['CHF=X', '美元 / 瑞士法郎 USD/CHF', 'forex', 'FX', 'CHF', 'forex'],
  ['GC=F', 'COMEX 黄金 Gold', 'futures', 'COMEX', 'USD', 'futures'],
  ['CL=F', 'WTI 原油 Crude Oil', 'futures', 'NYMEX', 'USD', 'futures'],
  ['ES=F', '标普 500 E-mini', 'futures', 'CME', 'USD', 'futures'],
  ['NQ=F', '纳斯达克 100 E-mini', 'futures', 'CME', 'USD', 'futures'],
  ['SI=F', 'COMEX 白银 Silver', 'futures', 'COMEX', 'USD', 'futures'],
  ['HG=F', 'COMEX 铜 Copper', 'futures', 'COMEX', 'USD', 'futures'],
  ['^GSPC', '标普 500 指数 S&P 500', 'indices', 'SNP', 'USD', 'index'],
  ['^IXIC', '纳斯达克综合指数 Nasdaq', 'indices', 'NASDAQ', 'USD', 'index'],
  ['^DJI', '道琼斯工业指数 Dow Jones', 'indices', 'DJI', 'USD', 'index'],
  ['^HSI', '恒生指数 Hang Seng', 'indices', 'HKEX', 'HKD', 'index'],
].map(([symbol, name, market, exchange, currency, type]) => Object.freeze({
  symbol, name, market, exchange, currency, type, provider: market === 'crypto' ? 'binance' : 'yahoo',
})));

// OKX / Kraken 现货补充：Binance 未收录的平台币，以及以 USD 法币计价的 Kraken 现货对（与 USDT 对口径不同）。
const EXTENDED_CRYPTO_CATALOG = [
  ['OKX:OKB-USDT', 'OKB 平台币 / USDT (OKX)', 'crypto', 'OKX', 'USDT', 'crypto'],
  ['OKX:DOT-USDT', 'Polkadot / USDT (OKX)', 'crypto', 'OKX', 'USDT', 'crypto'],
  ['OKX:LTC-USDT', '莱特币 Litecoin / USDT (OKX)', 'crypto', 'OKX', 'USDT', 'crypto'],
  ['OKX:AVAX-USDT', 'Avalanche / USDT (OKX)', 'crypto', 'OKX', 'USDT', 'crypto'],
  ['OKX:LINK-USDT', 'Chainlink / USDT (OKX)', 'crypto', 'OKX', 'USDT', 'crypto'],
  ['OKX:TON-USDT', 'Toncoin / USDT (OKX)', 'crypto', 'OKX', 'USDT', 'crypto'],
  ['OKX:SUI-USDT', 'Sui / USDT (OKX)', 'crypto', 'OKX', 'USDT', 'crypto'],
  ['OKX:PEPE-USDT', 'Pepe / USDT (OKX)', 'crypto', 'OKX', 'USDT', 'crypto'],
  ['KRAKEN:BTC/USD', '比特币 Bitcoin / USD', 'crypto', 'KRAKEN', 'USD', 'crypto'],
  ['KRAKEN:ETH/USD', '以太坊 Ethereum / USD', 'crypto', 'KRAKEN', 'USD', 'crypto'],
  ['KRAKEN:SOL/USD', 'Solana / USD', 'crypto', 'KRAKEN', 'USD', 'crypto'],
  ['KRAKEN:XRP/USD', 'XRP / USD', 'crypto', 'KRAKEN', 'USD', 'crypto'],
  ['KRAKEN:ADA/USD', 'Cardano / USD', 'crypto', 'KRAKEN', 'USD', 'crypto'],
  ['KRAKEN:DOGE/USD', '狗狗币 Dogecoin / USD', 'crypto', 'KRAKEN', 'USD', 'crypto'],
  ['KRAKEN:LTC/USD', '莱特币 Litecoin / USD', 'crypto', 'KRAKEN', 'USD', 'crypto'],
].map(([symbol, name, market, exchange, currency, type]) => Object.freeze({
  symbol, name, market, exchange, currency, type, provider: exchange.toLowerCase(),
}));
// 长桥通道目录:同一批港美股核心标的的备选数据源(实时推送 + 原生 K 线)。
// 不并入 SYMBOL_CATALOG——搜索结果里的"AAPL"是一个标的,不是每个数据通道一个条目;
// 图表按 LONGPORT: 前缀显式路由到长桥,默认符号仍走既有源。
export const LONGPORT_CATALOG = Object.freeze([
  ['LONGPORT:AAPL', '苹果 Apple · 长桥实时', 'us', 'USD'],
  ['LONGPORT:NVDA', '英伟达 NVIDIA · 长桥实时', 'us', 'USD'],
  ['LONGPORT:MSFT', '微软 Microsoft · 长桥实时', 'us', 'USD'],
  ['LONGPORT:TSLA', '特斯拉 Tesla · 长桥实时', 'us', 'USD'],
  ['LONGPORT:AMZN', '亚马逊 Amazon · 长桥实时', 'us', 'USD'],
  ['LONGPORT:GOOGL', '谷歌 Alphabet · 长桥实时', 'us', 'USD'],
  ['LONGPORT:META', 'Meta Platforms · 长桥实时', 'us', 'USD'],
  ['LONGPORT:AMD', '超微半导体 AMD · 长桥实时', 'us', 'USD'],
  ['LONGPORT:COIN', 'Coinbase · 长桥实时', 'us', 'USD'],
  ['LONGPORT:MSTR', '微策略 Strategy · 长桥实时', 'us', 'USD'],
  ['LONGPORT:PLTR', '帕兰提尔 Palantir · 长桥实时', 'us', 'USD'],
  ['LONGPORT:HOOD', 'Robinhood · 长桥实时', 'us', 'USD'],
  ['LONGPORT:TSM', '台积电 TSMC · 长桥实时', 'us', 'USD'],
  ['LONGPORT:BABA', '阿里巴巴 Alibaba · 长桥实时', 'us', 'USD'],
  ['LONGPORT:MU', '美光 Micron · 长桥实时', 'us', 'USD'],
  ['LONGPORT:INTC', '英特尔 Intel · 长桥实时', 'us', 'USD'],
  ['LONGPORT:00700', '腾讯控股 Tencent · 长桥实时', 'hk', 'HKD'],
].map(([symbol, name, market, currency]) => Object.freeze({
  symbol, name, market, exchange: 'LONGPORT', currency, type: 'stock', provider: 'longport',
})));

export const SYMBOL_CATALOG = Object.freeze([...BASE_SYMBOL_CATALOG, ...EXTENDED_CRYPTO_CATALOG, ...CRYPTO_VENUE_CATALOG, ...BIN_PERP_CATALOG, ...EXTRA_SYMBOLS, ...FREE_GOLD_SOURCES]);

export class MarketDataError extends Error {
  constructor(message, code, status = 502, details = {}) {
    super(message);
    this.name = 'MarketDataError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const numberOrNull = value => finite(value) ? Number(value) : null;
const isBinanceSymbol = symbol => /^[A-Z0-9]{1,24}(?:USDT|USDC|FDUSD|USD1)$/.test(symbol);

async function fetchJson(url, provider, timeoutMs = TIMEOUT_MS) {
  let response;
  try {
    response = await marketFetch(url, {
      headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 LocalChart/1.0' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const timeout = error.name === 'TimeoutError' || error.name === 'AbortError';
    throw new MarketDataError(`${provider} ${timeout ? '行情请求超时' : '行情网络请求失败'}。`,
      timeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE', timeout ? 504 : 502, { provider, sourceUrl: url });
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new MarketDataError(`${provider} 行情请求失败（HTTP ${response.status}）。`, 'UPSTREAM_HTTP_ERROR', 502,
      { provider, sourceUrl: url, upstreamStatus: response.status });
  }
  try { return await response.json(); }
  catch { throw new MarketDataError(`${provider} 返回非 JSON 响应。`, 'INVALID_UPSTREAM_RESPONSE', 502, { provider }); }
}

function normalizeCandles(rows, limit, warnings, allowEmpty = false) {
  const candles = new Map();
  let invalid = 0;
  let missingVolume = false;
  for (const row of rows) {
    if (![row.timestamp, row.open, row.high, row.low, row.close].every(finite)) { invalid++; continue; }
    const candle = Object.fromEntries(['timestamp', 'open', 'high', 'low', 'close'].map(key => [key, Number(row[key])]));
    if (candle.timestamp <= 0 || candle.high < Math.max(candle.open, candle.close) ||
        candle.low > Math.min(candle.open, candle.close) || candle.high < candle.low) { invalid++; continue; }
    candle.volume = finite(row.volume) && Number(row.volume) >= 0 ? Number(row.volume) : 0;
    if (finite(row.turnover) && Number(row.turnover) >= 0) candle.turnover = Number(row.turnover);
    if(finite(row.closeTime)&&Number(row.closeTime)>=candle.timestamp){candle.closeTime=Number(row.closeTime);candle.closed=candle.closeTime<Date.now();}
    if(finite(row.sessionEnd))candle.sessionEnd=Number(row.sessionEnd);
    if (!finite(row.volume) || Number(row.volume) < 0) missingVolume = true;
    candles.set(candle.timestamp, candle);
  }
  if (invalid) warnings.push(`已略过 ${invalid} 根字段缺失或无效的源数据 K 线，未补造 OHLC。`);
  if (missingVolume) warnings.push('部分源数据缺少成交量，图表以 0 表示缺失成交量。');
  const result = [...candles.values()].sort((a, b) => a.timestamp - b.timestamp).slice(-limit);
  if (!result.length && !allowEmpty) throw new MarketDataError('数据源未返回有效 K 线。', 'NO_DATA', 404);
  return result;
}

function yahooDelay(meta) {
  if (/\.HK$/.test(meta.symbol) || meta.symbol === '^HSI') return 15;
  if (['CMX', 'NYM', 'COMEX', 'NYMEX'].includes(meta.exchangeName)) return 30;
  if (['CME', 'CBT', 'CBOT'].includes(meta.exchangeName)) return 10;
  if (['NMS', 'NGM', 'NCM', 'NAS', 'CCY', 'SNP', 'DJI'].includes(meta.exchangeName)) return 0;
  return null;
}

function yahooRows(payload, interval, warnings) {
  if (payload.chart?.error) {
    const error = new MarketDataError(payload.chart.error.description || 'Yahoo 无此品种的数据。',
      'NO_DATA', 404, { provider: 'yahoo', upstreamCode: payload.chart.error.code });
    error.yahoo = true;
    throw error;
  }
  const result = payload.chart?.result?.[0];
  if (!result?.timestamp || !result.indicators?.quote?.[0]) return { rows: [], meta: result?.meta || {} };
  const meta = result.meta || {};
  const raw = result.indicators.quote[0];
  let rows = result.timestamp.map((time, i) => ({
    timestamp: time * 1000, open: raw.open?.[i], high: raw.high?.[i], low: raw.low?.[i], close: raw.close?.[i], volume: raw.volume?.[i],
  }));
  const periodMs = { '1m': 60_000, '5m': 300_000, '15m': 900_000, '30m': 1_800_000, '1h': 3_600_000, '1w': 604_800_000 }[interval];
  if (isUsEquityFeed(meta) && periodMs && periodMs < DAY_MS) {
    const periods = (Array.isArray(meta.tradingPeriods) ? meta.tradingPeriods : meta.tradingPeriods?.regular || []).flat(3);
    const current = meta.currentTradingPeriod?.regular;
    if (current) periods.push(current);
    rows = rows.filter(row => {
      const session = usRegularSession(row.timestamp);
      const declared = periods.find(p => Number.isFinite(p?.start) && row.timestamp >= p.start*1000 && row.timestamp < p.end*1000);
      const end = declared ? declared.end*1000 : session.end;
      if (row.timestamp < session.start || row.timestamp >= end || (row.timestamp-session.start)%periodMs !== 0) return false;
      row.sessionEnd=end;row.closeTime=Math.min(row.timestamp+periodMs,end)-1;
      return true;
    });
  }
  const trailing = rows.at(-1);
  const preceding = rows.at(-2);
  if (periodMs && preceding && trailing && trailing.timestamp > preceding.timestamp &&
      trailing.timestamp - preceding.timestamp < periodMs &&
      Math.abs(trailing.timestamp - Number(meta.regularMarketTime) * 1000) < 60_000) {
    rows.pop();
    if (warnings && !warnings.includes('已忽略数据源附加的同周期报价快照，避免把它计作独立 K 线。')) {
      warnings.push('已忽略数据源附加的同周期报价快照，避免把它计作独立 K 线。');
    }
  }
  return { rows, meta };
}

async function fetchYahooWindow(symbol, interval, startMs, endMs, warnings = null) {
  const sourceInterval = YAHOO_SOURCE_INTERVAL[interval];
  const policy = YAHOO_INTRADAY[interval];
  const floor = policy ? Date.now() - policy.days * DAY_MS + YAHOO_BOUNDARY_MARGIN_MS : 0;
  const period1 = Math.ceil(Math.max(0, startMs, floor) / 1000);
  const period2 = Math.max(1, Math.floor(endMs / 1000));
  const atFloor = startMs <= floor;
  if (period1 >= period2) return { rows: [], meta: {}, sourceUrl: '', atFloor: true };
  const params = new URLSearchParams({
    interval: sourceInterval, includePrePost: 'false',
    period1: String(period1), period2: String(period2),
  });
  const path = `/v8/finance/chart/${encodeURIComponent(symbol)}?${params}`;
  let sourceUrl = YAHOO + path, payload;
  try { payload = await fetchJson(sourceUrl, 'Yahoo Finance', TIMEOUT_MS / 2); }
  catch (error) {
    const transient = ['UPSTREAM_TIMEOUT', 'UPSTREAM_UNAVAILABLE', 'INVALID_UPSTREAM_RESPONSE'].includes(error.code)
      || error.details?.upstreamStatus >= 500;
    if (!transient) throw error;
    sourceUrl = 'https://query2.finance.yahoo.com' + path;
    payload = await fetchJson(sourceUrl, 'Yahoo Finance', TIMEOUT_MS / 2);
    const message = 'Yahoo 主端点暂不可用，本页数据取自 Yahoo 备用端点。';
    if (warnings && !warnings.includes(message)) warnings.push(message);
  }
  return { sourceUrl, atFloor, ...yahooRows(payload, interval, warnings) };
}

export async function fetchYahoo(symbol, interval, limit, before) {
  if (!YAHOO_SOURCE_INTERVAL[interval]) throw new MarketDataError('Yahoo 不提供原生 4 小时 K 线；请改用 1 小时或日线。',
    'UNSUPPORTED_INTERVAL', 422, { provider: 'yahoo', supportedIntervals: Object.keys(YAHOO_SOURCE_INTERVAL) });
  const warnings = ['Yahoo 网页行情端点未承诺稳定开放；报价、历史数据和复权口径以数据源为准。'];
  const intraday = YAHOO_INTRADAY[interval];
  if (intraday) warnings.push(`Yahoo 为此周期提供最近 ${intraday.days} 天内的行情。${interval === '1m' ? '每次最多请求 7 天。' : ''}`);
  let span = yahooSpanMs(interval, limit);
  const seen = new Set();
  let end = before ?? Date.now() + 1;
  let sourceUrl = '';
  let meta = {};
  let exhausted = false;
  let historyIncomplete = false;
  const merged = new Map();
  while (merged.size < limit) {
    if (seen.has(end)) { exhausted = true; break; }
    seen.add(end);
    const start = Math.max(0, end - span);
    let window;
    try { window = await fetchYahooWindow(symbol, interval, start, end, warnings); }
    catch (error) {
      if (!merged.size) throw error;
      historyIncomplete = true;
      warnings.push(`更早一页暂未取回，可重试：${error.message}`);
      break;
    }
    sourceUrl = sourceUrl || window.sourceUrl;
    if (!Object.keys(meta).length) meta = window.meta || {};
    const older = window.rows.filter(row => row.timestamp < end && (before == null || row.timestamp < before));
    const valid = normalizeCandles(older, older.length, warnings, true);
    for (const row of valid) merged.set(row.timestamp, row);
    if (merged.size >= limit) break;
    if (window.atFloor || (!older.length && !intraday)) { exhausted = true; break; }
    // 节假日、停牌或源端空值可能占据整个盘中窗口，越过该窗口继续找真实成交。
    end = older.length ? Math.min(...older.map(row => row.timestamp)) : start;
    if (!older.length && intraday) span = Math.min(span * 2, (interval === '1m' ? 7 : intraday.days) * DAY_MS);
    await sleep(PAGE_GAP_MS);
  }
  if (meta.instrumentType === 'CURRENCY') warnings.push('外汇成交量通常为 0，不代表全市场成交量。');
  if (meta.instrumentType === 'FUTURE') warnings.push('Yahoo 通用期货代码可能随主力/近月合约切换；不是固定交割合约的连续可交易价格。');
  const candles = [...merged.values()].sort((a, b) => a.timestamp - b.timestamp).slice(-limit);
  if (!candles.length) throw new MarketDataError('该范围内没有可用的 Yahoo K 线。', 'NO_DATA', 404, {provider: 'yahoo'});
  if (exhausted && candles.length < limit) warnings.push('Yahoo 公开 K 线已到该源更早数据的尽头。');
  const last = candles.at(-1);
  const regularPrice = numberOrNull(meta.regularMarketPrice);
  const previousClose = numberOrNull(meta.previousClose); // chartPreviousClose belongs to the range start, not the preceding day.
  const change = numberOrNull(meta.regularMarketChange) ?? (regularPrice === null || previousClose === null ? null : regularPrice - previousClose);
  const changePercent = numberOrNull(meta.regularMarketChangePercent) ?? (previousClose && change !== null ? change / previousClose * 100 : null);
  const quote = regularPrice === null
    ? {price: last.close, timestamp: last.timestamp, previousClose: null, change: null, changePercent: null, volume: null}
    : {price: regularPrice, timestamp: finite(meta.regularMarketTime) ? Number(meta.regularMarketTime) * 1000 : null,
      previousClose, change, changePercent, volume: numberOrNull(meta.regularMarketVolume)};
  if (regularPrice === null) warnings.push('Yahoo 缺少常规时段报价，显示最后一根 K 线的收盘价和 K 线时间。');
  return {
    symbol, interval, candles, quote,
    meta: {
      provider: 'yahoo', providerName: 'Yahoo Finance', sourceUrl, coverageUrl: YAHOO_COVERAGE,
      exchange: meta.fullExchangeName || meta.exchangeName || null, currency: meta.currency || null, instrumentType:meta.instrumentType || null,
      name: meta.longName || meta.shortName || symbol, timezone: meta.exchangeTimezoneName || 'UTC',
      ...(Number.isFinite(meta.currentTradingPeriod?.regular?.start)&&Number.isFinite(meta.currentTradingPeriod?.regular?.end)&&meta.currentTradingPeriod.regular.end>meta.currentTradingPeriod.regular.start?{currentSession:{start:meta.currentTradingPeriod.regular.start*1000,end:meta.currentTradingPeriod.regular.end*1000}}:{}),
      delayMinutes: yahooDelay({ ...meta, symbol }), feedType: 'snapshot', priceBasis: 'provider-ohlc',
      fetchedAt: Date.now(), lastCandleTime: last.timestamp, requestedLimit: limit, returnedCount: candles.length,
      exhausted, ...(historyIncomplete ? {historyIncomplete: true} : {}), warnings,
    },
  };
}

async function fetchBinancePage(symbol, interval, before) {
  const sourceInterval = interval === '1w' ? '1w' : interval;
  const params = new URLSearchParams({ symbol, interval: sourceInterval, limit: '1000' });
  if (before != null) params.set('endTime', String(before - 1));
  const sourceUrl = `${BINANCE}/api/v3/klines?${params}`;
  const payload = await fetchJson(sourceUrl, 'Binance');
  if (!Array.isArray(payload)) throw new MarketDataError(payload?.msg || 'Binance 未返回 K 线数组。',
    'INVALID_UPSTREAM_RESPONSE', 502, { provider: 'binance' });
  const candles = payload.map(row => ({
    timestamp: Number(row[0]), open: Number(row[1]), high: Number(row[2]), low: Number(row[3]), close: Number(row[4]),
    volume: Number(row[5]), closeTime: Number(row[6]), ...(finite(row[7]) ? { turnover: Number(row[7]) } : {}),
  })).filter(candle => Number.isFinite(candle.timestamp)).sort((a, b) => a.timestamp - b.timestamp);
  return { candles, exhausted: payload.length < 1000, meta: { provider: 'binance', sourceUrl, exhausted: payload.length < 1000 } };
}

async function fetchBinance(symbol, interval, limit, before) {
  const sourceInterval = interval === '1w' ? '1w' : interval;
  const sourceUrl = `${BINANCE}/api/v3/klines?${new URLSearchParams({ symbol, interval: sourceInterval, limit: String(Math.min(limit, 1000)) })}`;
  const tickerUrl = `${BINANCE}/api/v3/ticker/24hr?${new URLSearchParams({ symbol })}`;
  const warnings = ['Binance 现货公共行情快照；最后一根 K 线可能仍在形成。'];
  const [bars, tickerResult] = await Promise.allSettled([
    collectPagedCandles({
      limit, pageSize: Math.min(limit,1000), before, pause: () => sleep(PAGE_GAP_MS),
      fetchPage: async ({ limit: pageLimit, endTime }) => {
        const params = new URLSearchParams({ symbol, interval: sourceInterval, limit: String(pageLimit) });
        if (endTime != null) params.set('endTime', String(endTime));
        const payload = await fetchJson(`${BINANCE}/api/v3/klines?${params}`, 'Binance');
        if (!Array.isArray(payload)) throw new MarketDataError(payload?.msg || 'Binance 未返回 K 线数组。',
          'INVALID_UPSTREAM_RESPONSE', 502, { provider: 'binance' });
        return payload.map(row => ({
          timestamp: row[0], open: row[1], high: row[2], low: row[3], close: row[4], volume: row[5], closeTime: row[6], turnover: row[7],
        }));
      },
    }),
    fetchJson(tickerUrl, 'Binance'),
  ]);
  if (bars.status === 'rejected') throw bars.reason;
  const exhausted = bars.value.exhausted;
  const candles = normalizeCandles(bars.value.rows, limit, warnings);
  if (exhausted && candles.length < limit) warnings.push('Binance 公开 K 线已到该源更早数据的尽头。');
  const ticker = tickerResult.status === 'fulfilled' && !tickerResult.value.code ? tickerResult.value : null;
  if (!ticker) warnings.push('24 小时报价端点不可用，涨跌幅留空；K 线仍来自真实行情。');
  const last = candles.at(-1);
  return {
    symbol, interval, candles,
    quote: { price: numberOrNull(ticker?.lastPrice) ?? last.close, previousClose: numberOrNull(ticker?.prevClosePrice),
      change: numberOrNull(ticker?.priceChange), changePercent: numberOrNull(ticker?.priceChangePercent),
      timestamp: numberOrNull(ticker?.closeTime), volume: numberOrNull(ticker?.volume), changePeriod: 'rolling-24h' },
    meta: {
      provider: 'binance', providerName: 'Binance Spot', sourceUrl, exchange: 'BINANCE',
      currency: symbol.match(/(?:USDT|USDC|FDUSD|USD1|U)$/)?.[0] || null, name: SYMBOL_CATALOG.find(item => item.symbol === symbol)?.name || symbol,
      timezone: 'UTC', delayMinutes: 0, feedType: 'snapshot', priceBasis: 'spot',
      fetchedAt: Date.now(), lastCandleTime: last.timestamp, requestedLimit: limit, returnedCount: candles.length,
      exhausted, warnings,
    },
  };
}

const FOUR_HOUR_NOTE = '4 小时不是该来源的原生周期。按 Unix UTC 整 4 小时边界聚合公开 1 小时 K 线：开盘取桶内第一根，收盘取最后一根，高取最高，低取最低，成交量相加。不补造缺失小时，也不按交易所交易时段对齐。';

export async function fetchAggregated4h(symbol, limit, before) {
  // A cursor inside a bucket must not truncate that bucket and overwrite a
  // previously complete historical OHLC. Fetch through its possible end.
  const source = await fetchYahoo(symbol, '1h', 4 * limit + 8, before == null ? undefined : Math.min(Date.now()+1,before+FOUR_HOURS_MS));
  const aligned = isUsEquityFeed(source.meta);
  const grouped = aggregateCandles(source.candles, FOUR_HOURS_MS, source.meta);
  if (grouped[0]?.timestamp < source.candles[0]?.timestamp) grouped.shift();
  const partial = grouped.filter(bar => bar.sourceBars < (aligned ? Math.ceil((bar.closeTime+1-bar.timestamp)/3600000) : 4)).length;
  const windowed = before == null ? grouped : grouped.filter(bar => bar.timestamp < before);
  const candles = windowed.slice(-Number(limit)).map(({sourceBars,...bar}) => bar);
  if (!candles.length) throw new MarketDataError('公开 1 小时 K 线不足以聚合成 4 小时。', 'NO_DATA', 404, { provider: source.meta.provider });
  const last = candles.at(-1);
  const sourceName = 'Yahoo Finance 公开 1 小时';
  return {
    symbol, interval: '4h', candles,
    quote: source.quote,
    meta: {
      ...source.meta,
      aggregation: {
        sourceProvider: source.meta.provider,
        sourceInterval: '1h',
        bucket: '4h',
        timezone: aligned ? 'America/New_York' : 'UTC',
        alignment: aligned ? US_SESSION_ALIGNMENT : 'unix-epoch-floor',
        sourceBars: source.candles.length,
        partialBuckets: partial,
      },
      returnedCount: candles.length,
      exhausted: Boolean(source.meta.exhausted) && windowed.length <= limit,
      lastCandleTime: last.timestamp,
      warnings: [
        `${aligned ? '4 小时 K 线从纽约常规开盘 09:30 分组，下一组 13:30，按交易日处理夏令时；尾组在收盘时结束。' : FOUR_HOUR_NOTE} 来源：${sourceName}。`,
        ...(partial ? [`有 ${partial} 个聚合周期的小时数据尚未齐全，只保留实际返回的行情。`] : []),
        ...(source.meta.warnings || []),
      ],
    },
  };
}

/** Sina's public K-line call has no earlier-page parameter. Return the window it actually sent. */
async function fetchSinaBounded(symbol, interval, limit, before) {
  const full = await fetchSinaCandles(symbol, interval, 1023);
  const windowed = before == null ? full.candles : full.candles.filter(bar => bar.timestamp < before);
  if (!windowed.length) throw new MarketDataError('该位置没有更早的公开 K 线。', 'NO_DATA', 404, { provider: 'sina' });
  const candles = windowed.slice(-limit);
  const exhausted = candles[0].timestamp === full.candles[0].timestamp;
  const warnings = [...(full.meta.warnings || [])];
  if (exhausted) warnings.push('该公开接口没有更早的分页参数，不能取到这一次响应之前的 K 线。');
  return { ...full, candles, meta: { ...full.meta, returnedCount: candles.length, exhausted, warnings } };
}

/** One public page for on-disk backfill. Does not accumulate older pages. */
export async function fetchHistoryPage({ symbol, interval, before, adjust = 'forward' } = {}) {
  symbol = typeof symbol === 'string' ? symbol.trim().toUpperCase() : '';
  if (!/^[A-Z0-9.^=:_/-]{1,40}$/.test(symbol) || symbol.includes('..') || symbol.startsWith('/') || symbol.endsWith('/')) throw new MarketDataError('请输入有效的行情代码。', 'INVALID_SYMBOL', 400);
  if (!SUPPORTED_INTERVALS.includes(interval)) throw new MarketDataError('不支持此 K 线周期。', 'INVALID_INTERVAL', 400, { supportedIntervals: SUPPORTED_INTERVALS });
  if (symbol.startsWith('TQ:')) throw new MarketDataError('账户行情的历史长度由天勤订阅决定，公开补齐不能再往前取。', 'UNSUPPORTED_HISTORY', 422);
  const cursor = candleCursor(before);
  if (hasCryptoVenuePrefix(symbol)) return fetchVenuePage({symbol, interval, before:cursor});
  if (isWatchlistFeed(symbol)) {
    const data = await fetchWatchlistCandles({ symbol, interval, limit: 300, before: cursor });
    return { candles: data.candles, quote: data.quote, meta: data.meta, exhausted: data.meta.exhausted };
  }
  if (/^BINANCE-SPOT:[A-Z0-9]+U$/.test(symbol)) return fetchBinancePage(symbol.slice(13), interval, cursor);
  if (isDomesticFuture(symbol)) return fetchSinaBounded(symbol, interval, 1023, cursor);
  if (isBinPerpSymbol(symbol)) return fetchBinPerpPage({ symbol, interval, before: cursor });
  if (isOkxSymbol(symbol)) return fetchOkxPage({ symbol, interval, before: cursor });
  if (isKrakenSymbol(symbol)) return fetchKrakenPage({ symbol, interval, before: cursor });
  if (isLongportSymbol(symbol)) {
    const keys = await loadKeys();
    if (!keys) throw new MarketDataError('长桥凭据未配置，LONGPORT: 行情不可用。', 'CREDENTIALS_MISSING', 422, { provider: 'longport' });
    const data = await fetchLongportCandles({ symbol, interval, limit: 300, before: cursor, adjust }, keys);
    return { candles: data.candles, quote: data.quote, meta: data.meta, exhausted: data.meta.exhausted };
  }
  if (isBinanceSymbol(symbol)) return fetchBinancePage(symbol, interval, cursor);
  const page = interval === '4h'
    ? await fetchAggregated4h(symbol, MAX_CANDLE_LIMIT, cursor)
    : await fetchYahoo(symbol, interval, MAX_CANDLE_LIMIT, cursor);
  return { candles: page.candles, quote: page.quote, meta: page.meta, exhausted: page.meta.exhausted };
}

export async function fetchCandles({ symbol, interval = '1d', limit = 500, before, adjust = 'forward' } = {}) {
  symbol = typeof symbol === 'string' ? symbol.trim().toUpperCase() : '';
  if (!/^[A-Z0-9.^=:_/-]{1,40}$/.test(symbol) || symbol.includes('..') || symbol.startsWith('/') || symbol.endsWith('/')) throw new MarketDataError('请输入有效的行情代码。', 'INVALID_SYMBOL', 400);
  if (!SUPPORTED_INTERVALS.includes(interval)) throw new MarketDataError('不支持此 K 线周期。', 'INVALID_INTERVAL', 400,
    { supportedIntervals: SUPPORTED_INTERVALS });
  if (!Number.isInteger(Number(limit)) || Number(limit) < 2 || Number(limit) > MAX_CANDLE_LIMIT) {
    throw new MarketDataError(`K 线数量必须是 2 至 ${MAX_CANDLE_LIMIT} 的整数。`, 'INVALID_LIMIT', 400);
  }
  const cursor = candleCursor(before);
  const count = Number(limit);
  if (hasCryptoVenuePrefix(symbol)) return fetchVenueCandles({symbol, interval, limit:count, before:cursor});
  if(isWatchlistFeed(symbol))return fetchWatchlistCandles({symbol,interval,limit:count,before:cursor});
  if(/^BINANCE-SPOT:[A-Z0-9]+U$/.test(symbol)){const data=await fetchBinance(symbol.slice(13),interval,count,cursor);return {...data,symbol};}
  if(isDomesticFuture(symbol))return fetchSinaBounded(symbol,interval,count,cursor);
  if(isBinPerpSymbol(symbol))return fetchBinPerpCandles({symbol,interval,limit:count,before:cursor});
  if(isOkxSymbol(symbol))return fetchOkxCandles({symbol,interval,limit:count,before:cursor});
  if(isKrakenSymbol(symbol))return fetchKrakenCandles({symbol,interval,limit:count,before:cursor});
  if(isLongportSymbol(symbol)){
    const keys=await loadKeys();
    if(!keys)throw new MarketDataError('长桥凭据未配置，LONGPORT: 行情不可用。','CREDENTIALS_MISSING',422,{provider:'longport'});
    return fetchLongportCandles({symbol,interval,limit:count,before:cursor,adjust},keys);
  }
  if(interval==='4h'&&!isBinanceSymbol(symbol))return fetchAggregated4h(symbol,count,cursor);
  return isBinanceSymbol(symbol) ? fetchBinance(symbol, interval, count, cursor) : fetchYahoo(symbol, interval, count, cursor);
}

function yahooSearchItem(item, catalog = SYMBOL_CATALOG) {
  const symbol = item.symbol;
  const catalogItem = catalog.find(known => known.symbol === symbol);
  if (catalogItem) return catalogItem;
  const type = { EQUITY: 'stock', ETF: 'etf', CURRENCY: 'forex', FUTURE: 'futures', CRYPTOCURRENCY: 'crypto', INDEX: 'index' }[item.quoteType];
  if (!symbol || !type) return null;
  const market = type === 'index' ? 'indices' : type === 'crypto' ? 'crypto' : type === 'forex' ? 'forex' : type === 'futures' ? 'futures' :
    /\.HK$/.test(symbol) ? 'hk' : /^[A-Z]+$/.test(symbol) ? 'us' : 'global';
  return { symbol, name: item.shortname || item.longname || symbol, market, type, provider: 'yahoo',
    exchange: item.exchDisp || item.exchange || null, currency: null };
}

/** Catalog entries are symbol metadata, never price fixtures. Remote search failures are disclosed. */
export async function searchSymbols(query = '', { includeDomestic = false, catalog: publicCatalog = SYMBOL_CATALOG } = {}) {
  const trimmed = String(query).trim().slice(0, 100);
  const catalog = includeDomestic ? [...publicCatalog, ...FUTURES_CATALOG] : publicCatalog;
  if (!trimmed) return { results: [...catalog], meta: { provider: 'catalog', warnings: [] } };
  if (!includeDomestic && /^(SINA:|TQ:)/i.test(trimmed)) return { results: [], meta: { provider: 'catalog', warnings: ['国内期货已停用，保留原有配置和研究数据。'] } };
  const codeText = trimmed.toUpperCase();
  const stockPerpetual = catalog.find(item => item.symbol === codeText && item.provider === 'binance-perp') ||
    (!catalog.some(item => item.symbol === codeText) && catalog.find(item => item.symbol === `BINANCE:${codeText}` && item.market === 'us-binance'));
  if (stockPerpetual) return { results: [stockPerpetual], meta: { provider: 'binance-perp', warnings: [] } };
  const normalized = trimmed.toLocaleLowerCase();
  const code = lookupCode(trimmed);
  const local = catalog.filter(item => item.symbol === code?.symbol || `${item.symbol} ${item.name} ${item.exchange}`.toLocaleLowerCase().includes(normalized))
    .sort((a,b) => Number(b.symbol === code?.symbol) - Number(a.symbol === code?.symbol));
  if (code && code.provider !== 'yahoo') {
    const known = catalog.find(item => item.symbol === code.symbol);
    return { results: known ? [known, ...local.filter(item => item !== known)] : [{...code, name:code.name || code.symbol, direct:true}],
      meta: {provider:code.provider, warnings:known ? [] : ['代码直达：是否上市及可用历史由行情源验证。']} };
  }
  if (hasCryptoVenuePrefix(codeText) || /^(BITGET|GATE|KUCOIN)$/.test(codeText)) {
    return {results:local,meta:{provider:'catalog',warnings:[]}};
  }
  const futureCode=trimmed.toUpperCase().replace(/^SINA:/,'');
  if(includeDomestic&&/^[A-Z]{1,3}\d{1,4}$/.test(futureCode)&&!local.length)return {results:[{symbol:`SINA:${futureCode}`,name:`国内期货 ${futureCode}`,market:'cn-futures',type:'futures',exchange:'SINA',currency:'CNY',provider:'sina'}],meta:{provider:'sina-code',warnings:['代码有效性由在线行情源验证。']}};
  if (/[^\x00-\x7F]/.test(trimmed)) {
    return { results: local, meta: { provider: 'catalog', warnings: ['中文名称检索使用本地目录；更多品种请使用代码或英文名称搜索。'] } };
  }
  const params = new URLSearchParams({ q: code?.symbol || trimmed, quotesCount: '50', newsCount: '0', enableFuzzyQuery: 'false' });
  const warnings = [];
  let remote = [];
  try {
    const payload = await fetchJson(`${YAHOO}/v1/finance/search?${params}`, 'Yahoo Finance');
    remote = (payload.quotes || []).map(item => yahooSearchItem(item, catalog)).filter(Boolean);
  } catch (error) { warnings.push(`${error.message} 当前仅显示本地品种目录匹配结果。`); }
  const unique = new Map([...local, ...remote].map(item => [item.symbol, item]));
  if (code && !unique.has(code.symbol)) {
    unique.set(code.symbol, {...code, name:code.symbol, direct:true});
    warnings.push('代码直达：是否上市及可用历史由行情源验证。');
  }
  return { results: [...unique.values()], meta: { provider: 'catalog+yahoo', warnings } };
}
