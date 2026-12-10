/**
 * 通用前复权（拆股 + 现金分红）与加密面额重算引擎。
 *
 * 设计原则：
 * 1. 原始交易所源（Binance Spot *BUSDT、Binance Perp、TV:BINANCE:*、Sina A 股）在 historyStore 中保留原始未修改 K 线；
 *    前复权/不复权统一在读视图层 adjustCandlesView() 中按 ?adjust=forward|none 确定性计算，
 *    从数学上根绝分页 before 拉取时的二次复权（如 1/8×）和切模式污染缓存问题。
 * 2. Yahoo / TradingView 正股已含上游拆股回溯：forward 模式下自动修复陈旧缓存拆股断层并叠加 CRSP/TradingView 乘法现金分红前复权；
 *    none 模式下可还原上游拆股并去除分红调整。
 * 3. LongPort 原生支持 ForwardAdjust=1（含拆股+分红）与 NoAdjust=0，视图层不二次复权，仅附带 corporateActions 元数据。
 * 4. 加密币种面额重算（STRAX 10:1、SUN 1000:1、QUICK 1000:1）带严格守卫：
 *    仅匹配经典倍率 {2,4,5,10,20,50,100,1000} (±4%)、开收盘跳空吻合、停牌间隔 <= 14 天、前后 5 根中位数持续阶跃，
 *    严格排除 LUNAUSDT、期货/指数（BZT_F、_VIX、USOIL）与数月下架重上空档（DOGEUSDC、SOLUSDC）。
 */
import { readFile, writeFile, rename, mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { marketFetch } from './market-routing.mjs';
import { INTERVAL_MS } from '../src/bar-countdown.js';

export const CORPORATE_ACTIONS_VERSION = 3;

const DAY_MS = 86_400_000;
const CA_TTL_MS = 24 * 3600_000;
const CA_FAIL_TTL_MS = 3600_000;
const FAPI_TTL_MS = 24 * 3600_000;
const FAPI_FAIL_TTL_MS = 3600_000;
const FETCH_TIMEOUT_MS = 6_000;

const CANONICAL_REDENOM_FACTORS = Object.freeze([2, 4, 5, 10, 20, 50, 100, 1000]);

/** 真实加密货币中恰好以 BUSDT 结尾的交易对，绝不能当作美股代币拆股处理。 */
export const CRYPTO_BUSDT_EXCLUSIONS = new Set([
  'ARBUSDT', 'BNBUSDT', 'BBUSDT', 'CKBUSDT', 'DGBUSDT', 'SHIBUSDT', 'TRBUSDT', 'YBUSDT',
  'VIBUSDT', 'MOBUSDT', 'SUBUSDT', 'NUBUSDT', 'HUBUSDT', 'PUBUSDT', 'CLUBUSDT', 'SCBUSDT',
  'KNCBUSDT', 'BUBUSDT', 'NEBUSDT', 'USDEBUSDT', 'MUBARAKBUSDT', 'BABYBUSDT',
]);

/** 真实加密货币或贵金属的永续合约基础代码（不查正股公司行为）。 */
const KNOWN_NON_EQUITY_PERP_BASES = new Set([
  'BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'ADA', 'DOGE', 'AVAX', 'LINK', 'DOT', 'TRX', 'MATIC', 'POL',
  'LTC', 'BCH', 'SHIB', 'UNI', 'ATOM', 'XLM', 'ETC', 'FIL', 'NEAR', 'APT', 'ARB', 'OP', 'SUI',
  'PEPE', 'WIF', 'AAVE', 'MKR', 'INJ', 'RENDER', 'FET', 'STX', 'IMX', 'HBAR', 'VET', 'ALGO',
  'ICP', 'GRT', 'THETA', 'FTM', 'S', 'RUNE', 'LDO', 'SEI', 'TIA', 'JUP', 'PYTH', 'WLD', 'ENA',
  'BONK', 'FLOKI', 'ORDI', 'TON', 'HYPE', 'TRUMP', 'ZEC', 'XMR', 'EOS', 'NEO', 'IOTA', 'XTZ',
  'SAND', 'MANA', 'AXS', 'GALA', 'APE', 'CRV', 'SNX', 'COMP', 'SUSHI', 'YFI', '1INCH', 'ENS',
  'CKB', 'DGB', 'TRB', 'BB', 'STRAX', 'SUN', 'QUICK', 'LUNA', 'LUNC', 'UST', 'FTT', 'PAXG',
  'PENDLE', 'PUMP', 'TAO',
  'XAU', 'XAG', 'WTI', 'BRENT', 'NATGAS', 'COPPER', 'USOIL', 'UKOIL', 'DXY', 'VIX',
]);

/** 崩盘归零币种（真实市场暴跌，严禁误判为面额重算）。 */
const REDENOM_CRASH_EXCLUSIONS = new Set([
  'LUNAUSDT', 'LUNABUSD', 'LUNAUSDC', 'LUNCUSDT', 'USTUSDT', 'USTCUSDT', 'FTTUSDT', 'FTTUSDC',
  'BINANCE:LUNAUSDT', 'BINANCE:LUNCUSDT', 'BINANCE:FTTUSDT', 'TV:BINANCE:LUNAUSDT.P',
]);

/** 单字母美股白名单（仅允许明确已知的单字母股票代币，排除 B/Y 等误匹配）。 */
const SINGLE_LETTER_EQUITY_ALLOWLIST = new Set(['F', 'C', 'V', 'M', 'T', 'O', 'K', 'X']);

/** 特殊股票代币代码 → Yahoo 正股代码映射。 */
const SPECIAL_TOKEN_TICKER_MAP = Object.freeze({
  BRKB: 'BRK-B',
  BRKA: 'BRK-A',
  BFB: 'BF-B',
  BFA: 'BF-A',
  SKHY: '000660.KS',
  SKHYNIX: '000660.KS',
  SECZ: '005930.KS',
});

/** TradingView 交易所前缀 → Yahoo 后缀映射。 */
const TV_EQUITY_EXCHANGES = Object.freeze({
  NASDAQ: '',
  NYSE: '',
  AMEX: '',
  ARCA: '',
  BATS: '',
  HKEX: '.HK',
  SSE: '.SS',
  SZSE: '.SZ',
  TSE: '.T',
  LSE: '.L',
  TSX: '.TO',
});

const NON_EQUITY_TV_EXCHANGES = new Set([
  'TVC', 'COMEX', 'NYMEX', 'CME', 'CBOT', 'ICEUS', 'ICE', 'FX', 'FX_IDC', 'OANDA',
  'FOREXCOM', 'CAPITALCOM', 'CFD', 'SP', 'DJ', 'INDEX', 'CRYPTO', 'COINBASE', 'OKX',
  'BYBIT', 'BITGET', 'GATEIO', 'KUCOIN', 'KRAKEN', 'BITSTAMP', 'BITFINEX', 'MEXC',
]);

const VALID_EQUITY_QUOTE_TYPES = new Set(['EQUITY', 'ETF', 'MUTUALFUND']);

const emptyState = () => ({
  version: CORPORATE_ACTIONS_VERSION,
  tickers: {},
  contracts: {},
  switchPins: {},
  upstreamAdjusted: {},
  redenominations: {},
  migrations: {},
});

let statePath = null;
let state = emptyState();
let dirty = false;
let saveQueue = Promise.resolve();
let customFetcher = null;
let customFapiFetcher = null;
const inflightTickers = new Map();
let fapiInflight = null;
let fapiFetchedAt = 0;

function persist() {
  if (!statePath || !dirty) return saveQueue;
  dirty = false;
  const snapshot = JSON.stringify(state);
  saveQueue = saveQueue.then(async () => {
    const tmp = `${statePath}.${randomUUID()}.tmp`;
    await writeFile(tmp, snapshot);
    await rename(tmp, statePath);
  }).catch(() => {});
  return saveQueue;
}

export async function initCorporateActions(dir, { fetcher = null, fapiFetcher = null } = {}) {
  customFetcher = fetcher;
  customFapiFetcher = fapiFetcher;
  inflightTickers.clear();
  fapiInflight = null;
  fapiFetchedAt = 0;
  if (!dir) {
    statePath = null;
    state = emptyState();
    dirty = false;
    return;
  }
  await mkdir(dir, { recursive: true });
  statePath = join(dir, 'corporate-actions-state.json');
  try {
    const loaded = JSON.parse(await readFile(statePath, 'utf8'));
    state = {
      ...emptyState(),
      ...(loaded && typeof loaded === 'object' ? loaded : {}),
      tickers: { ...(loaded?.tickers || {}) },
      contracts: { ...(loaded?.contracts || {}) },
      switchPins: { ...(loaded?.switchPins || {}) },
      upstreamAdjusted: { ...(loaded?.upstreamAdjusted || {}) },
      redenominations: { ...(loaded?.redenominations || {}) },
      migrations: { ...(loaded?.migrations || {}) },
    };
  } catch {
    state = emptyState();
  }
  dirty = false;
}

export function getCorporateActionsState() {
  return state;
}

/** 供测试或离线环境直接注入某标的的公司行为数据。 */
export function seedCorporateActions(underlying, record) {
  const key = String(underlying || '').trim().toUpperCase();
  if (!key) return;
  state.tickers[key] = {
    checkedAt: Date.now(),
    quoteType: 'EQUITY',
    price: null,
    splits: [],
    dividends: [],
    ...record,
  };
  dirty = true;
}

export function seedContractClassification(code, info) {
  const key = String(code || '').trim().toUpperCase();
  if (!key) return;
  state.contracts[key] = { checkedAt: Date.now(), ...info };
  dirty = true;
}

function normalizeEquityTicker(raw) {
  const upper = String(raw || '').trim().toUpperCase();
  if (!upper) return null;
  if (SPECIAL_TOKEN_TICKER_MAP[upper]) return SPECIAL_TOKEN_TICKER_MAP[upper];
  // BRK.B → BRK-B（保留 .HK / .SS / .SZ / .T / .L / .TO / .KS 等交易所后缀）
  if (/^[A-Z]{1,5}\.[A-Z]$/.test(upper)) return upper.replace('.', '-');
  return upper;
}

function isCnEtfSymbol(symbol) {
  const upper = String(symbol || '').trim().toUpperCase();
  return /^(?:5[168]\d{4}\.SS|159\d{3}\.SZ)$/.test(upper);
}

/**
 * 解析任意 ChartBridge 符号的公司行为归属、正股代码及上游复权口径。
 */
export function resolveCorporateActionTarget(symbol, meta = null) {
  const raw = String(symbol || '').trim().toUpperCase();
  if (!raw) return { category: 'none', underlying: null, sourceAdjustment: 'none', isCrypto: false };

  const provider = String(meta?.provider || '').toLowerCase();
  const instType = String(meta?.instrumentType || '').toUpperCase();

  // 1. 明确非股票资产：指数、期货、外汇、大宗、国内期货、PYTH、TV 宏观/大宗/外汇
  if (
    raw.startsWith('^') ||
    raw.startsWith('_') ||
    raw.endsWith('=F') ||
    raw.endsWith('_F') ||
    raw.endsWith('=X') ||
    raw.startsWith('SINA:') ||
    raw.startsWith('TQ:') ||
    raw.startsWith('PYTH:') ||
    ['INDEX', 'FUTURE', 'CURRENCY', 'OPTION'].includes(instType)
  ) {
    return { category: 'none', underlying: null, sourceAdjustment: 'none', isCrypto: false };
  }

  // 2. LONGPORT:* 原生支持 ForwardAdjust=1（含拆股+分红）
  if (raw.startsWith('LONGPORT:')) {
    const code = raw.slice(9);
    let underlying = null;
    if (/^\d{1,5}$/.test(code)) {
      underlying = `${String(Number(code)).padStart(4, '0')}.HK`;
    } else if (/^\d{1,5}\.HK$/.test(code)) {
      underlying = `${String(Number(code.replace(/\.HK$/, ''))).padStart(4, '0')}.HK`;
    } else if (/^[A-Z][A-Z0-9.-]{0,9}$/.test(code)) {
      underlying = normalizeEquityTicker(code.replace(/\.US$/, ''));
    }
    const sourceAdjustment = meta?.priceBasis === 'forward-adjusted' ? 'native-forward' : 'unadjusted';
    return { category: 'longport-equity', underlying, sourceAdjustment, isCrypto: false };
  }

  // 3. Binance 永续 / TV Binance 镜像 / 历史下划线 BINANCE_*
  const perpMatch = /^(?:TV:)?BINANCE[:_]([A-Z0-9]+)(USDT|USDC|USD1)(?:\.P)?$/.exec(raw);
  if (perpMatch) {
    const base = perpMatch[1];
    const quote = perpMatch[2];
    const code = `${base}${quote}`;
    if (KNOWN_NON_EQUITY_PERP_BASES.has(base)) {
      const isMetal = base === 'XAU' || base === 'XAG' || base === 'PAXG';
      return { category: isMetal ? 'none' : 'crypto', underlying: null, sourceAdjustment: 'unadjusted', isCrypto: !isMetal };
    }
    // 兼容 BINANCE:SNDKBUSDT / BINANCE:MUBUSDT 形式
    const stripped = base.endsWith('B') && base.length >= 3 && !CRYPTO_BUSDT_EXCLUSIONS.has(code)
      ? base.slice(0, -1) : base;
    const cached = state.contracts[code];
    if (cached && cached.equity === false) {
      return { category: 'crypto', underlying: null, sourceAdjustment: 'unadjusted', isCrypto: true };
    }
    const underlying = normalizeEquityTicker(cached?.base || stripped);
    const explicitMapping = Boolean(SPECIAL_TOKEN_TICKER_MAP[stripped]);
    return {
      category: 'binance-stock-token',
      underlying,
      explicitMapping,
      contractCode: code,
      needsContractVerify: !cached?.equity && !explicitMapping,
      sourceAdjustment: 'unadjusted',
      isCrypto: false,
    };
  }
  // 3b. Binance Coin-M 永续（如 TV:BINANCE:LTCUSD.P）与 U 计价加密现货（如 TV:BINANCE:TAOU）
  const binAltCrypto = /^(?:TV:)?BINANCE[:_]([A-Z0-9]+)(?:USD\.P|U)$/.exec(raw);
  if (binAltCrypto) {
    const base = binAltCrypto[1];
    const isMetal = base === 'XAU' || base === 'XAG' || base === 'PAXG';
    if (raw.endsWith('USD.P') || KNOWN_NON_EQUITY_PERP_BASES.has(base)) {
      return { category: isMetal ? 'none' : 'crypto', underlying: null, sourceAdjustment: 'unadjusted', isCrypto: !isMetal };
    }
  }

  // 4. TradingView 前缀符号（TV:EXCHANGE:TICKER）
  if (raw.startsWith('TV:')) {
    const parts = raw.slice(3).split(':');
    if (parts.length >= 2) {
      const exch = parts[0];
      const ticker = parts.slice(1).join(':');
      if (NON_EQUITY_TV_EXCHANGES.has(exch)) {
        const isCrypto = ['CRYPTO', 'COINBASE', 'OKX', 'BYBIT', 'BITGET', 'GATEIO', 'KUCOIN', 'KRAKEN', 'BITSTAMP', 'BITFINEX', 'MEXC'].includes(exch);
        return { category: isCrypto ? 'crypto' : 'none', underlying: null, sourceAdjustment: isCrypto ? 'unadjusted' : 'none', isCrypto };
      }
      if (Object.prototype.hasOwnProperty.call(TV_EQUITY_EXCHANGES, exch)) {
        const suffix = TV_EQUITY_EXCHANGES[exch];
        let underlying;
        if (exch === 'HKEX' && /^\d{1,5}$/.test(ticker)) {
          underlying = `${String(Number(ticker)).padStart(4, '0')}.HK`;
        } else {
          underlying = `${normalizeEquityTicker(ticker)}${suffix}`;
        }
        return { category: 'tv-equity', underlying, sourceAdjustment: 'split-adjusted', isCrypto: false };
      }
    }
    return { category: 'none', underlying: null, sourceAdjustment: 'none', isCrypto: false };
  }

  // 5. 其他加密交易所前缀（OKX: / KRAKEN: / BITGET: / GATE: / KUCOIN: / BYBIT: / HYPERLIQUID:）
  if (/^(?:OKX|KRAKEN|BITGET|GATE|KUCOIN|BYBIT|HYPERLIQUID|COINBASE|BINANCE-SPOT):/.test(raw)) {
    const inner = raw.replace(/^BINANCE-SPOT:/, '');
    if (raw.startsWith('BINANCE-SPOT:') && inner.endsWith('BU')) {
      const base = inner.slice(0, -2);
      if (base.length >= 2 || SINGLE_LETTER_EQUITY_ALLOWLIST.has(base)) {
        return {
          category: 'binance-stock-token',
          underlying: normalizeEquityTicker(base),
          isSpotStockToken: true,
          sourceAdjustment: 'unadjusted',
          isCrypto: false,
        };
      }
    }
    return { category: 'crypto', underlying: null, sourceAdjustment: 'unadjusted', isCrypto: true };
  }

  // 6. Binance Spot *BUSDT 股票代币（如 SNDKBUSDT → SNDK、MUBUSDT → MU、KORUBUSDT → KORU、BRKBBUSDT → BRK-B）
  if (/^[A-Z0-9]+(?:USDT|USDC|FDUSD|USD1)$/.test(raw)) {
    if (raw.endsWith('BUSDT') && !CRYPTO_BUSDT_EXCLUSIONS.has(raw)) {
      const candidate = raw.slice(0, -5);
      if (/^[A-Z]{2,6}$/.test(candidate) || SINGLE_LETTER_EQUITY_ALLOWLIST.has(candidate)) {
        return {
          category: 'binance-stock-token',
          underlying: normalizeEquityTicker(candidate),
          explicitMapping: Boolean(SPECIAL_TOKEN_TICKER_MAP[candidate]),
          isSpotStockToken: true,
          sourceAdjustment: 'unadjusted',
          isCrypto: false,
        };
      }
    }
    return { category: 'crypto', underlying: null, sourceAdjustment: 'unadjusted', isCrypto: true };
  }

  // 7. 直接股票/ETF 代码：美股（AAPL、SNDK、KORU、BRK-B）、港股（0700.HK）、A 股（002594.SZ、512480.SS）、韩日英加等
  if (
    /^\d{6}\.(?:SS|SZ|BJ)$/.test(raw) ||
    /^\d{4,5}\.HK$/.test(raw) ||
    /^\d{4,6}\.(?:KS|KQ|T|TW|TWO)$/.test(raw) ||
    /^[A-Z]{1,6}(?:-[A-Z])?(?:\.(?:L|TO|DE|PA|AS|SW|AX|SI))?$/.test(raw)
  ) {
    // Sina 提供的 A 股/ETF K 线为原始未复权价；Yahoo 提供的股票 K 线已做拆股回溯但未含现金分红前复权。
    const sourceAdjustment = provider === 'sina' ? 'unadjusted' : 'split-adjusted';
    return { category: 'equity-direct', underlying: normalizeEquityTicker(raw), sourceAdjustment, isCrypto: false };
  }

  return { category: 'none', underlying: null, sourceAdjustment: 'none', isCrypto: false };
}

/**
 * 校验合约/现货价格是否与 Yahoo 正股现价一致（修复旧版 MSTR/NVDA 误判 mismatchAt 的 bug）：
 * 允许价格匹配当前复权后正股价，或匹配任意历史拆股累积倍率对应的拆前价（±45% 容差）。
 */
export function isPriceConsistentWithUnderlying(refPrice, yahooPrice, splits = []) {
  if (!Number.isFinite(refPrice) || refPrice <= 0 || !Number.isFinite(yahooPrice) || yahooPrice <= 0) return true;
  const candidateFactors = [1];
  let cum = 1;
  // 从最新到最旧累乘拆股因子（含单次及多次拆股的未复权价量级）
  const sortedDesc = [...(splits || [])].sort((a, b) => b.date - a.date);
  for (const s of sortedDesc) {
    if (s?.num > 0 && s?.den > 0) {
      const f = s.num / s.den;
      cum *= f;
      candidateFactors.push(f, cum);
    }
  }
  for (const factor of candidateFactors) {
    const ratio = refPrice / (yahooPrice * factor);
    if (ratio >= 0.55 && ratio <= 1.45) return true;
  }
  return false;
}

async function fetchJsonWithTimeout(url) {
  if (customFetcher) return customFetcher(url);
  const res = await marketFetch(url, {
    headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 ChartBridge/1.0' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** 刷新币安 FAPI 合约分类（识别 TradFi EQUITY 股票永续）。 */
export async function refreshFapiContracts({ force = false } = {}) {
  const now = Date.now();
  if (!force && fapiFetchedAt && now - fapiFetchedAt < FAPI_TTL_MS) return state.contracts;
  if (fapiInflight) return fapiInflight;
  fapiInflight = (async () => {
    try {
      const url = 'https://fapi.binance.com/fapi/v1/exchangeInfo';
      const data = customFapiFetcher ? await customFapiFetcher(url) : await fetchJsonWithTimeout(url);
      for (const s of data?.symbols || []) {
        if (!s?.symbol) continue;
        const sub = Array.isArray(s.underlyingSubType) ? s.underlyingSubType : [];
        const isEq = sub.includes('EQUITY') || sub.includes('STOCK') || s.underlyingType === 'EQUITY';
        state.contracts[s.symbol] = {
          base: s.baseAsset,
          equity: Boolean(isEq),
          checkedAt: now,
        };
      }
      fapiFetchedAt = now;
      dirty = true;
      await persist();
    } catch {
      fapiFetchedAt = now - FAPI_TTL_MS + FAPI_FAIL_TTL_MS;
    } finally {
      fapiInflight = null;
    }
    return state.contracts;
  })();
  return fapiInflight;
}

/**
 * 解析 Yahoo v8/finance/chart 响应中的 splits 和 dividends（附带除息前一日收盘价 prevClose 及乘法因子 factor）。
 */
export function parseYahooCorporateActions(payload) {
  const result = payload?.chart?.result?.[0];
  if (!result) return null;
  const meta = result.meta || {};
  const quoteType = String(meta.instrumentType || meta.quoteType || '').toUpperCase() || null;
  const price = Number.isFinite(Number(meta.regularMarketPrice)) ? Number(meta.regularMarketPrice) : null;

  const splits = Object.values(result.events?.splits || {})
    .map(s => ({
      date: Number(s.date) * 1000,
      num: Number(s.numerator),
      den: Number(s.denominator),
      ratio: s.splitRatio || `${s.numerator}:${s.denominator}`,
    }))
    .filter(s => Number.isFinite(s.date) && s.num > 0 && s.den > 0 && s.num !== s.den)
    .sort((a, b) => a.date - b.date);

  const tsList = Array.isArray(result.timestamp) ? result.timestamp : [];
  const closes = result.indicators?.quote?.[0]?.close || [];
  const validDaily = [];
  for (let i = 0; i < tsList.length; i += 1) {
    const t = Number(tsList[i]) * 1000;
    const c = Number(closes[i]);
    if (Number.isFinite(t) && Number.isFinite(c) && c > 0) validDaily.push({ t, c });
  }

  const rawDivs = Object.values(result.events?.dividends || {})
    .map(d => ({ date: Number(d.date) * 1000, amount: Number(d.amount) }))
    .filter(d => Number.isFinite(d.date) && Number.isFinite(d.amount) && d.amount > 0)
    .sort((a, b) => a.date - b.date);

  const dividends = [];
  for (const d of rawDivs) {
    // 找除息日前最近一个有效收盘价（Yahoo quote[0].close 与 events.dividends.amount 均为最新拆股后同口径）
    let prevClose = null;
    for (let i = validDaily.length - 1; i >= 0; i -= 1) {
      if (validDaily[i].t < d.date) {
        prevClose = validDaily[i].c;
        break;
      }
    }
    if (!Number.isFinite(prevClose) || prevClose <= 0 || d.amount >= prevClose * 0.99) continue;
    const factor = Math.min(1, Math.max(0.01, (prevClose - d.amount) / prevClose));
    dividends.push({
      date: d.date,
      amount: d.amount,
      prevClose,
      factor: Number(factor.toFixed(8)),
    });
  }

  return { quoteType, price, splits, dividends };
}

/**
 * 获取并磁盘缓存（24h TTL + 失败 1h 重试 + 离线 fail-open）某正股的拆股与分红数据。
 */
export async function getCorporateActions(underlying, { allowNetwork = true } = {}) {
  const ticker = String(underlying || '').trim().toUpperCase();
  if (!ticker) return null;
  const now = Date.now();
  const cached = state.tickers[ticker];
  if (cached) {
    const ttl = cached.failed ? CA_FAIL_TTL_MS : CA_TTL_MS;
    if (now - cached.checkedAt < ttl) return cached.failed ? null : cached;
  }
  if (!allowNetwork) return cached && !cached.failed ? cached : null;
  if (inflightTickers.has(ticker)) return inflightTickers.get(ticker);

  const task = (async () => {
    const path = `/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=20y&events=div,splits`;
    let payload = null;
    try {
      payload = await fetchJsonWithTimeout(`https://query1.finance.yahoo.com${path}`);
    } catch {
      try {
        payload = await fetchJsonWithTimeout(`https://query2.finance.yahoo.com${path}`);
      } catch {
        // 离线或限流时保留旧缓存（stale-on-error），否则写入短重试标记
        if (cached && !cached.failed) {
          state.tickers[ticker] = { ...cached, checkedAt: now - CA_TTL_MS + CA_FAIL_TTL_MS };
          dirty = true;
          await persist();
          return cached;
        }
        state.tickers[ticker] = { checkedAt: now, failed: true, splits: [], dividends: [] };
        dirty = true;
        await persist();
        return null;
      }
    }
    const parsed = parseYahooCorporateActions(payload);
    if (!parsed) {
      state.tickers[ticker] = { checkedAt: now, failed: true, splits: [], dividends: [] };
      dirty = true;
      await persist();
      return null;
    }
    const record = { checkedAt: now, failed: false, ...parsed };
    state.tickers[ticker] = record;
    dirty = true;
    await persist();
    return record;
  })().finally(() => inflightTickers.delete(ticker));

  inflightTickers.set(ticker, task);
  return task;
}

/**
 * 精确定位某次拆股在某品种/周期 K 线上的实际切换根时间（兼容股票代币停牌延迟生效，如 SNDKBUSDT 00:00Z → 12:00Z）。
 */
export function detectSwitchTs(candles, split, interval) {
  const { date, num, den } = split;
  const f = num / den;
  const expected = 1 / f;
  const step = INTERVAL_MS[interval] || DAY_MS;
  const lo = date - 3 * DAY_MS;
  const hi = date + 7 * DAY_MS;
  const range = candles.filter(c => c.timestamp >= lo && c.timestamp <= hi);
  if (range.length < 2) return date;

  let best = null;
  let bestScore = Infinity;

  // 1. 先检查单根跨界（open 拆前、close 拆后）
  for (const c of range) {
    if (!(c.open > 0 && c.close > 0)) continue;
    const score = Math.abs(Math.log((c.close / c.open) / expected));
    if (score < 0.35 && score < bestScore) {
      bestScore = score;
      best = c.timestamp;
    }
  }

  // 2. 再检查相邻两根之间跳变（前收 → 后开 或 前收 → 后收）
  for (let i = 1; i < range.length; i += 1) {
    const prev = range[i - 1];
    const curr = range[i];
    if (!(prev.close > 0 && curr.open > 0 && curr.close > 0)) continue;
    const scoreOpen = Math.abs(Math.log((curr.open / prev.close) / expected));
    const scoreClose = Math.abs(Math.log((curr.close / prev.close) / expected));
    const score = Math.min(scoreOpen, scoreClose);
    if (score < 0.35 && score < bestScore) {
      bestScore = score;
      best = curr.timestamp;
    }
  }

  // 3. 大周期兜底：对齐到包含 split.date 的那根 K 线起点
  if (best != null) return best;
  const containing = candles.find(c => c.timestamp <= date && date < (c.closeTime ? c.closeTime + 1 : c.timestamp + step));
  return containing ? containing.timestamp : date;
}

/**
 * 修复单根跨拆股点的混合 K 线（如日线/小时线 open 为拆前价、close 为拆后价导致巨幅假影线）。
 */
export function repairMixedBar(candles, switchIdx, num, den) {
  if (switchIdx < 0 || switchIdx >= candles.length) return;
  const c = candles[switchIdx];
  const f = num / den;
  const k = den / num;
  if (!(c.open > 0 && c.close > 0)) return;
  const ratio = c.open / c.close;
  if (Math.abs(Math.log(ratio / f)) >= 0.35) return;
  const scaledOpen = c.open * k;
  const prevClose = switchIdx > 0 ? candles[switchIdx - 1].close : scaledOpen;
  const scaledHigh = c.high * k;
  const scaledLow = c.low * k;
  const newHigh = f > 1
    ? Math.max(scaledOpen, c.close, scaledHigh, prevClose)
    : Math.max(scaledOpen, c.close, c.high);
  const newLow = f > 1
    ? Math.min(scaledOpen, c.close, c.low)
    : Math.min(scaledOpen, c.close, scaledLow, prevClose);
  candles[switchIdx] = {
    ...c,
    open: scaledOpen,
    high: Math.max(newHigh, scaledOpen, c.close),
    low: Math.min(newLow, scaledOpen, c.close),
  };
}

/**
 * 检测边界处是否实际存在未复权拆股跳变。
 * 返回 true（确有跳变需调整）、false（边界平滑说明上游已复权）、null（窗口不跨边界）。
 */
export function boundaryHasJump(candles, split, switchTs) {
  let idx = -1;
  for (let i = 0; i < candles.length; i += 1) {
    if (candles[i].timestamp >= switchTs) {
      idx = i;
      break;
    }
  }
  if (idx <= 0) return null;
  const prev = candles[idx - 1];
  const curr = candles[idx];
  if (!(prev.close > 0 && curr.open > 0 && curr.close > 0)) return null;
  const expected = split.den / split.num;
  const scoreOpen = Math.abs(Math.log((curr.open / prev.close) / expected));
  const scoreClose = Math.abs(Math.log((curr.close / prev.close) / expected));
  const scoreMixed = Math.abs(Math.log((curr.close / curr.open) / expected));
  return Math.min(scoreOpen, scoreClose, scoreMixed) < 0.4;
}

/**
 * 纯函数：按拆股列表将 K 线前复权（OHLC *= den/num，volume *= num/den，turnover 保持不变）。
 */
export function applySplitAdjustment(candles, splits, interval) {
  if (!Array.isArray(candles) || !candles.length || !Array.isArray(splits) || !splits.length) {
    return { candles: candles || [], adjusted: false, applied: [] };
  }
  const ordered = [...splits].sort((a, b) => a.date - b.date);
  const firstTs = candles[0].timestamp;
  const lastTs = candles[candles.length - 1].timestamp;
  const relevant = ordered.filter(s => s.num > 0 && s.den > 0 && s.num !== s.den && firstTs < s.date + 7 * DAY_MS);
  if (!relevant.length) return { candles, adjusted: false, applied: [] };

  const switchTimes = relevant.map(s => (typeof s.switchTs === 'number' ? s.switchTs : detectSwitchTs(candles, s, interval)));
  const out = candles.map(bar => {
    let priceK = 1;
    let volK = 1;
    for (let i = 0; i < relevant.length; i += 1) {
      if (bar.timestamp < switchTimes[i]) {
        priceK *= relevant[i].den / relevant[i].num;
        volK *= relevant[i].num / relevant[i].den;
      }
    }
    if (priceK === 1) return bar;
    const adjusted = {
      ...bar,
      open: bar.open * priceK,
      high: bar.high * priceK,
      low: bar.low * priceK,
      close: bar.close * priceK,
    };
    if (Number.isFinite(bar.volume)) adjusted.volume = bar.volume * volK;
    return adjusted;
  });

  for (let i = 0; i < relevant.length; i += 1) {
    const sw = switchTimes[i];
    if (sw < firstTs || sw > lastTs) continue;
    const idx = out.findIndex(c => c.timestamp === sw);
    if (idx >= 0) repairMixedBar(out, idx, relevant[i].num, relevant[i].den);
  }

  const applied = relevant
    .map((s, i) => ({ ...s, switchTs: switchTimes[i] }))
    .filter(s => firstTs < s.switchTs);

  return { candles: out, adjusted: applied.length > 0, applied };
}

/**
 * 纯函数：按现金分红列表执行 CRSP / TradingView 乘法前复权（timestamp < exDate 的 OHLC *= factor，volume 不变）。
 */
export function applyDividendAdjustment(candles, dividends) {
  if (!Array.isArray(candles) || !candles.length || !Array.isArray(dividends) || !dividends.length) {
    return { candles: candles || [], adjusted: false, applied: [], cumulativeFactor: 1 };
  }
  const firstTs = candles[0].timestamp;
  const relevant = [...dividends]
    .filter(d => Number.isFinite(d?.date) && Number.isFinite(d?.factor) && d.factor > 0 && d.factor < 1 && firstTs < d.date)
    .sort((a, b) => a.date - b.date);
  if (!relevant.length) return { candles, adjusted: false, applied: [], cumulativeFactor: 1 };

  const out = candles.map(bar => {
    let factor = 1;
    for (const d of relevant) {
      if (bar.timestamp < d.date) factor *= d.factor;
    }
    if (factor === 1) return bar;
    return {
      ...bar,
      open: bar.open * factor,
      high: bar.high * factor,
      low: bar.low * factor,
      close: bar.close * factor,
    };
  });

  const cumulativeFactor = relevant.reduce((acc, d) => acc * d.factor, 1);
  return { candles: out, adjusted: true, applied: relevant, cumulativeFactor };
}

/**
 * 纯函数：对 Yahoo/TV 等上游已拆股回溯的序列执行逆向拆股还原（用于 adjust=none 展示历史真实未复权价）。
 */
export function reverseSplitAdjustment(candles, splits) {
  if (!Array.isArray(candles) || !candles.length || !Array.isArray(splits) || !splits.length) {
    return { candles: candles || [], reversed: false };
  }
  const firstTs = candles[0].timestamp;
  const relevant = [...splits]
    .map(s => ({ ...s, boundaryTs: typeof s?.switchTs === 'number' ? s.switchTs : s?.date }))
    .filter(s => s?.num > 0 && s?.den > 0 && s.num !== s.den && Number.isFinite(s.boundaryTs) && firstTs < s.boundaryTs)
    .sort((a, b) => a.boundaryTs - b.boundaryTs);
  if (!relevant.length) return { candles, reversed: false };

  const out = candles.map(bar => {
    let priceK = 1;
    let volK = 1;
    for (const s of relevant) {
      if (bar.timestamp < s.boundaryTs) {
        priceK *= s.num / s.den;
        volK *= s.den / s.num;
      }
    }
    if (priceK === 1) return bar;
    const restored = {
      ...bar,
      open: bar.open * priceK,
      high: bar.high * priceK,
      low: bar.low * priceK,
      close: bar.close * priceK,
    };
    if (Number.isFinite(bar.volume)) restored.volume = bar.volume * volK;
    return restored;
  });
  return { candles: out, reversed: true };
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * 严格守卫的加密货币面额重算检测器（仅用于 crypto 交易对）：
 * - 排除 LUNA/LUNC/UST/FTT 崩盘、指数、期货、正股
 * - 相邻 K 线时间间隔 <= 14 天（排除 DOGEUSDC/SOLUSDC 数月/数年下架重上空档）
 * - 开盘跳空比 open[i]/close[i-1] 命中经典倍率 {2,4,5,10,20,50,100,1000} (±4%)
 * - 前后 5 根中位数价格阶跃与该倍率吻合 (±25%)，排除单日暴涨暴跌（如 STRAX 2025-04-16）
 */
export function detectCryptoRedenomination(symbol, candles, meta = null) {
  const upper = String(symbol || '').trim().toUpperCase();
  if (!upper || REDENOM_CRASH_EXCLUSIONS.has(upper)) return [];
  const target = resolveCorporateActionTarget(upper, meta);
  if (!target.isCrypto || !Array.isArray(candles) || candles.length < 10) return [];

  const maxGapMs = 14 * DAY_MS;
  const detected = [];
  for (let i = 1; i < candles.length; i += 1) {
    const prev = candles[i - 1];
    const curr = candles[i];
    if (!(prev.close > 0 && curr.open > 0 && curr.close > 0)) continue;
    const dt = curr.timestamp - prev.timestamp;
    if (dt <= 0 || dt > maxGapMs) continue;

    const openRatio = curr.open / prev.close;
    const closeRatio = curr.close / prev.close;
    // 开盘必须真实跳空，过滤正常日内暴涨暴跌（open[i] ≈ close[i-1]）
    const invOpen = openRatio < 1 ? 1 / openRatio : openRatio;
    if (invOpen < 1.9) continue;

    let matchedFactor = null;
    for (const f of CANONICAL_REDENOM_FACTORS) {
      if (Math.abs(invOpen / f - 1) <= 0.04) {
        matchedFactor = f;
        break;
      }
    }
    if (!matchedFactor) continue;

    const isForwardSplit = openRatio < 1; // 价格变小（如 1.423 → 0.1423 = 10:1 拆分）
    const expectedStep = isForwardSplit ? 1 / matchedFactor : matchedFactor;

    // 确认收盘价也在新量级附近（±35% 容差，允许复牌首日剧烈波动）
    if (Math.abs(Math.log(closeRatio / expectedStep)) > 0.35) continue;

    // 确认前后窗口中位数确实发生持续量级阶跃（±25% 容差）
    const preSlice = candles.slice(Math.max(0, i - 5), i).map(b => b.close).filter(v => v > 0);
    const postSlice = candles.slice(i, Math.min(candles.length, i + 5)).map(b => b.close).filter(v => v > 0);
    if (preSlice.length < 2 || postSlice.length < 2) continue;
    const preMed = median(preSlice);
    const postMed = median(postSlice);
    const medRatio = postMed / preMed;
    if (Math.abs(Math.log(medRatio / expectedStep)) > 0.25) continue;

    detected.push({
      date: curr.timestamp,
      switchTs: curr.timestamp,
      num: isForwardSplit ? matchedFactor : 1,
      den: isForwardSplit ? 1 : matchedFactor,
      ratio: isForwardSplit ? `${matchedFactor}:1` : `1:${matchedFactor}`,
      source: 'crypto-redenomination',
    });
  }
  return detected;
}

/**
 * 针对新浪 A 股 ETF（如 512100.SS 中证1000 ETF 份额合并）的兜底拆分/合并检测器：
 * A 股 ETF 有 ±10% 涨跌幅限制，单日隔夜开盘跳空 >= 1.40× 或 <= 0.72× 且前后 3 根中位数持续阶跃必为份额拆分/合并。
 */
export function detectCnEtfConsolidation(symbol, candles, meta = null, existingSplits = []) {
  if (!isCnEtfSymbol(symbol) || String(meta?.provider || '').toLowerCase() !== 'sina') return [];
  if (!Array.isArray(candles) || candles.length < 8) return [];
  const detected = [];
  for (let i = 1; i < candles.length; i += 1) {
    const prev = candles[i - 1];
    const curr = candles[i];
    if (!(prev.close > 0 && curr.open > 0 && curr.close > 0)) continue;
    const dt = curr.timestamp - prev.timestamp;
    if (dt <= 0 || dt > 14 * DAY_MS) continue;
    // 若该时间点附近已有 Yahoo 官方 split 记录则不重复推断
    if (existingSplits.some(s => Math.abs(s.date - curr.timestamp) <= 5 * DAY_MS)) continue;

    const ro = curr.open / prev.close;
    if (ro > 0.72 && ro < 1.40) continue;
    const rc = curr.close / prev.close;
    if (Math.abs(Math.log(rc / ro)) > 0.15) continue;

    const preSlice = candles.slice(Math.max(0, i - 3), i).map(b => b.close).filter(v => v > 0);
    const postSlice = candles.slice(i, Math.min(candles.length, i + 3)).map(b => b.close).filter(v => v > 0);
    if (preSlice.length < 2 || postSlice.length < 2) continue;
    const medRatio = median(postSlice) / median(preSlice);
    if (Math.abs(Math.log(medRatio / ro)) > 0.20) continue;

    const isForward = ro < 1;
    const factor = Number((isForward ? 1 / ro : ro).toFixed(4));
    detected.push({
      date: curr.timestamp,
      switchTs: curr.timestamp,
      num: isForward ? factor : 1,
      den: isForward ? 1 : factor,
      ratio: isForward ? `${factor}:1` : `1:${factor}`,
      source: 'cn-etf-consolidation',
    });
  }
  return detected;
}

/**
 * 检测已拆股回溯的股票缓存中是否混入了拆前旧块导致的拆股断层（如 SNDK 15m/4h、KORU 4h）。
 * 支持检测已知 split 倍率或任意经典拆股倍率（±18%）。
 */
export function detectStaleCacheSeam(candles, splits = []) {
  if (!Array.isArray(candles) || candles.length < 2) return null;
  const knownFactors = new Set();
  for (const s of splits || []) {
    if (s?.num > 0 && s?.den > 0 && s.num !== s.den) {
      knownFactors.add(s.num / s.den);
      knownFactors.add(s.den / s.num);
    }
  }
  // 常见股票拆股/合股倍率
  const fallbackFactors = [1.5, 1.8, 2, 3, 4, 5, 7, 8, 10, 15, 20, 25, 50];
  const candidateFactors = knownFactors.size ? [...knownFactors] : fallbackFactors;

  for (let i = 1; i < candles.length; i += 1) {
    const prev = candles[i - 1];
    const curr = candles[i];
    if (!(prev.close > 0 && curr.open > 0 && curr.close > 0)) continue;
    const r = curr.close / prev.close;
    const ro = curr.open / prev.close;
    const big = Math.max(r, 1 / r);
    const bigOpen = Math.max(ro, 1 / ro);
    if (big < 1.45 || bigOpen < 1.38) continue;

    for (const f of candidateFactors) {
      const target = Math.max(f, 1 / f);
      if (target < 1.4) continue;
      if (Math.abs(Math.log(big / target)) <= 0.18 || Math.abs(Math.log(bigOpen / target)) <= 0.18) {
        return {
          index: i,
          timestamp: curr.timestamp,
          prevClose: prev.close,
          currOpen: curr.open,
          currClose: curr.close,
          ratio: r,
          matchedFactor: f,
        };
      }
    }
  }
  return null;
}

/**
 * 从最新一根 K 线向历史回溯修复上游拆股序列中的陈旧缓存断层（含块边界断层和孤立拆前毒 K 线）。
 * 仅在命中已知权威 splits 倍率 (±20%) 时缩放，绝不修改正常行情波动。
 */
export function healSplitSeamsInSeries(candles, splits = []) {
  if (!Array.isArray(candles) || candles.length < 2 || !Array.isArray(splits) || !splits.length) {
    return { candles: candles || [], healed: false };
  }
  const factors = [];
  for (const s of splits) {
    if (s?.num > 0 && s?.den > 0 && s.num !== s.den) {
      factors.push(s.num / s.den);
      factors.push(s.den / s.num);
    }
  }
  if (!factors.length) return { candles, healed: false };

  // 快速预检：无大跳变直接返回原数组（零拷贝）
  let hasJump = false;
  for (let i = 1; i < candles.length; i += 1) {
    const r = candles[i].close / candles[i - 1].close;
    if (r >= 1.4 || r <= 0.72) { hasJump = true; break; }
  }
  if (!hasJump) return { candles, healed: false };

  const out = [...candles];
  let healed = false;
  let activeScale = 1; // 当前向历史回溯所处的缩放系数（最新段恒为 1）

  for (let i = out.length - 2; i >= 0; i -= 1) {
    const nextBar = out[i + 1];
    const bar = out[i];
    if (!(bar.close > 0 && nextBar.open > 0 && nextBar.close > 0)) continue;
    const scaledClose = bar.close * activeScale;
    const ratioToNext = scaledClose / nextBar.open;
    const ratioToNextClose = scaledClose / nextBar.close;

    // 若已与后一根连续，则沿用当前 activeScale
    if (Math.abs(Math.log(ratioToNext)) > 0.30 && Math.abs(Math.log(ratioToNextClose)) > 0.30) {
      // 检查是否命中某个权威拆股倍率（如 8:1 或 1:8）
      let bestFactor = null;
      let bestErr = Infinity;
      for (const f of factors) {
        const err = Math.min(
          Math.abs(Math.log(ratioToNext / f)),
          Math.abs(Math.log(ratioToNextClose / f)),
        );
        if (err < 0.20 && err < bestErr) {
          bestErr = err;
          bestFactor = f;
        }
      }
      if (bestFactor != null) {
        activeScale = activeScale / bestFactor;
        // 归一到接近 1 时消除浮点误差
        if (Math.abs(activeScale - 1) < 1e-4) activeScale = 1;
      }
    }

    if (activeScale !== 1) {
      healed = true;
      const adjusted = {
        ...bar,
        open: bar.open * activeScale,
        high: bar.high * activeScale,
        low: bar.low * activeScale,
        close: bar.close * activeScale,
      };
      if (Number.isFinite(bar.volume)) adjusted.volume = bar.volume / activeScale;
      out[i] = adjusted;
    }
  }

  return { candles: healed ? out : candles, healed };
}

function pinKey(symbol, interval, splitDate) {
  return `${symbol}|${interval}|${splitDate}`;
}
function pinFallbackKey(symbol, splitDate) {
  return `${symbol}|${splitDate}`;
}

function buildCorporateActionsMeta({ underlying, splitsCount = 0, dividendsCount = 0, cumulativeSplitFactor = 1, cumulativeDividendFactor = 1 }) {
  return {
    underlying: underlying || null,
    splitsCount,
    dividendsCount,
    cumulativeSplitFactor: Number(cumulativeSplitFactor.toFixed(6)),
    cumulativeDividendFactor: Number(cumulativeDividendFactor.toFixed(6)),
  };
}

/**
 * 视图层统一复权入口（被 /api/candles、decision-engine、agent-studies 共同复用）。
 *
 * - 始终返回 { candles, meta }，且 meta 必含：
 *   adjustMode ('forward'|'none'), splitAdjusted (boolean), dividendAdjusted (boolean),
 *   corporateActions: { underlying, splitsCount, dividendsCount, cumulativeSplitFactor, cumulativeDividendFactor }
 */
export async function adjustCandlesView({ symbol, interval = '1d', candles = [], meta = {}, adjust = 'forward', allowNetwork = true } = {}) {
  const mode = adjust === 'none' ? 'none' : 'forward';
  const baseMeta = { ...(meta || {}) };
  const warnings = [...(baseMeta.warnings || [])];
  const emptyCa = buildCorporateActionsMeta({ underlying: null });

  if (!Array.isArray(candles) || !candles.length) {
    return {
      candles: candles || [],
      meta: { ...baseMeta, adjustMode: mode, splitAdjusted: false, dividendAdjusted: false, corporateActions: emptyCa, warnings },
    };
  }

  const target = resolveCorporateActionTarget(symbol, baseMeta);

  // 1. 非股票/非加密（指数、期货、外汇、贵金属）直接原样透传
  if (target.category === 'none') {
    return {
      candles,
      meta: { ...baseMeta, adjustMode: mode, splitAdjusted: false, dividendAdjusted: false, corporateActions: emptyCa, warnings },
    };
  }

  // 2. 加密货币：仅执行严格守卫的面额重算检测
  if (target.category === 'crypto') {
    const upperSym = String(symbol || '').trim().toUpperCase();
    const detected = detectCryptoRedenomination(upperSym, candles, baseMeta);
    if (detected.length) {
      const existing = state.redenominations[upperSym] || [];
      const merged = [...existing];
      for (const item of detected) {
        if (!merged.some(e => Math.abs(e.date - item.date) <= 2 * DAY_MS)) merged.push(item);
      }
      if (merged.length !== existing.length) {
        state.redenominations[upperSym] = merged;
        dirty = true;
        void persist();
      }
    }
    const events = detected.length ? detected : (state.redenominations[upperSym] || []);
    const relevant = events.filter(e => candles[0].timestamp < e.date);
    const cumSplit = relevant.reduce((acc, s) => acc * (s.num / s.den), 1);

    if (mode === 'none' || !relevant.length) {
      return {
        candles,
        meta: {
          ...baseMeta,
          adjustMode: mode,
          splitAdjusted: false,
          dividendAdjusted: false,
          corporateActions: buildCorporateActionsMeta({
            underlying: null,
            splitsCount: events.length,
            cumulativeSplitFactor: cumSplit,
          }),
          warnings,
        },
      };
    }

    const res = applySplitAdjustment(candles, relevant, interval);
    if (res.adjusted) {
      const desc = res.applied.map(s => `${new Date(s.date).toISOString().slice(0, 10)} ${s.ratio}`).join('、');
      warnings.push(`已按币种面额重算（${desc}）前复权。`);
    }
    return {
      candles: res.candles,
      meta: {
        ...baseMeta,
        adjustMode: mode,
        splitAdjusted: res.adjusted,
        dividendAdjusted: false,
        corporateActions: buildCorporateActionsMeta({
          underlying: null,
          splitsCount: events.length,
          cumulativeSplitFactor: res.applied.reduce((acc, s) => acc * (s.num / s.den), 1),
        }),
        warnings,
      },
    };
  }

  // 3. LongPort：原生 ForwardAdjust=1（已含拆股+分红）与 NoAdjust=0
  if (target.category === 'longport-equity') {
    const ca = target.underlying ? await getCorporateActions(target.underlying, { allowNetwork }).catch(() => null) : null;
    const splits = ca?.splits || [];
    const dividends = ca?.dividends || [];
    const firstTs = candles[0].timestamp;
    const splitsInRange = splits.filter(s => firstTs < s.date);
    const divsInRange = dividends.filter(d => firstTs < d.date);
    const isForward = mode === 'forward' && baseMeta.priceBasis === 'forward-adjusted';
    return {
      candles,
      meta: {
        ...baseMeta,
        adjustMode: mode,
        splitAdjusted: isForward && (splitsInRange.length > 0 || baseMeta.priceBasis === 'forward-adjusted'),
        dividendAdjusted: isForward && (divsInRange.length > 0 || baseMeta.priceBasis === 'forward-adjusted'),
        corporateActions: buildCorporateActionsMeta({
          underlying: target.underlying,
          splitsCount: splits.length,
          dividendsCount: dividends.length,
          cumulativeSplitFactor: splitsInRange.reduce((a, s) => a * (s.num / s.den), 1),
          cumulativeDividendFactor: divsInRange.reduce((a, d) => a * d.factor, 1),
        }),
        warnings,
      },
    };
  }

  // 4. Binance 股票永续 / *BUSDT 股票代币：先校验是否真为股票标的
  if (target.category === 'binance-stock-token') {
    if (target.contractCode && target.needsContractVerify && allowNetwork) {
      await refreshFapiContracts().catch(() => {});
      const info = state.contracts[target.contractCode];
      if (info && info.equity === false) {
        // 经 FAPI 确认为加密合约，转走 crypto 路径
        return adjustCandlesView({
          symbol,
          interval,
          candles,
          meta: { ...baseMeta, instrumentType: 'CRYPTOCURRENCY' },
          adjust: mode,
          allowNetwork: false,
        });
      }
    }
  }

  // 5. 拉取权威公司行为（Yahoo splits + dividends）
  const ca = target.underlying ? await getCorporateActions(target.underlying, { allowNetwork }).catch(() => null) : null;

  // 对 Binance 股票代币（*BUSDT / 永续），严格校验 Yahoo quoteType 与价格量级一致性
  if (target.category === 'binance-stock-token') {
    if (!ca || (ca.quoteType && !VALID_EQUITY_QUOTE_TYPES.has(ca.quoteType))) {
      return {
        candles,
        meta: { ...baseMeta, adjustMode: mode, splitAdjusted: false, dividendAdjusted: false, corporateActions: emptyCa, warnings },
      };
    }
    const refPrice = candles[candles.length - 1]?.close;
    if (!target.explicitMapping && !isPriceConsistentWithUnderlying(refPrice, ca.price, ca.splits)) {
      return {
        candles,
        meta: { ...baseMeta, adjustMode: mode, splitAdjusted: false, dividendAdjusted: false, corporateActions: emptyCa, warnings },
      };
    }
  }

  const yahooSplits = ca?.splits || [];
  const dividends = ca?.dividends || [];
  // Sina A 股 ETF 兜底份额拆分/合并（如 512100.SS）
  const cnEtfSplits = detectCnEtfConsolidation(symbol, candles, baseMeta, yahooSplits);
  const splits = [...yahooSplits, ...cnEtfSplits].sort((a, b) => a.date - b.date);

  const firstTs = candles[0].timestamp;
  const splitsInRange = splits.filter(s => firstTs < s.date + 7 * DAY_MS);
  const divsInRange = dividends.filter(d => firstTs < d.date);
  const totalSplitFactor = splitsInRange.reduce((acc, s) => acc * (s.num / s.den), 1);
  const totalDivFactor = divsInRange.reduce((acc, d) => acc * d.factor, 1);

  // 6. adjust === 'none'（不复权模式）
  if (mode === 'none') {
    const symKey = String(symbol || '').trim().toUpperCase();
    // 上游（Yahoo/TV 正股，或 TradingView 已自行拆股回溯的 TV:BINANCE:* 永续）在不复权模式下还原拆股
    const upstreamSplitsForNone = target.sourceAdjustment === 'split-adjusted'
      ? splits
      : splitsInRange.map(s => {
          const adjKey = pinFallbackKey(symKey, s.date);
          const sw = state.switchPins[pinKey(symKey, interval, s.date)] ?? state.switchPins[adjKey] ?? detectSwitchTs(candles, s, interval);
          const isUpstreamAdj = state.upstreamAdjusted[adjKey] === true || boundaryHasJump(candles, s, sw) === false;
          return isUpstreamAdj ? { ...s, switchTs: sw } : null;
        }).filter(Boolean);
    if (upstreamSplitsForNone.length) {
      const seam = detectStaleCacheSeam(candles, upstreamSplitsForNone);
      const rev = !seam ? reverseSplitAdjustment(candles, upstreamSplitsForNone) : { candles, reversed: false };
      return {
        candles: rev.candles,
        meta: {
          ...baseMeta,
          adjustMode: 'none',
          splitAdjusted: false,
          dividendAdjusted: false,
          corporateActions: buildCorporateActionsMeta({
            underlying: target.underlying,
            splitsCount: splits.length,
            dividendsCount: dividends.length,
            cumulativeSplitFactor: 1,
            cumulativeDividendFactor: 1,
          }),
          warnings,
        },
      };
    }
    // 原始存储源（Binance Spot *BUSDT / Perp / Sina A 股）直接原样返回原始价格
    return {
      candles,
      meta: {
        ...baseMeta,
        adjustMode: 'none',
        splitAdjusted: false,
        dividendAdjusted: false,
        corporateActions: buildCorporateActionsMeta({
          underlying: target.underlying,
          splitsCount: splits.length,
          dividendsCount: dividends.length,
          cumulativeSplitFactor: 1,
          cumulativeDividendFactor: 1,
        }),
        warnings,
      },
    };
  }

  // 7. adjust === 'forward'（前复权模式）
  let work = candles;
  let splitAdjusted = false;
  let appliedSplits = [];
  let upstreamSplitApplied = false;

  if (target.sourceAdjustment === 'unadjusted') {
    // 原始未复权源：先定位每笔拆股的精确 switchTs（并持久化供分页 before 复用），再一次性前复权
    const symKey = String(symbol || '').trim().toUpperCase();
    const activeSplits = [];
    for (const s of splitsInRange) {
      const kInterval = pinKey(symKey, interval, s.date);
      const kSym = pinFallbackKey(symKey, s.date);
      let sw = typeof s.switchTs === 'number' ? s.switchTs : null;
      const spansEvent = candles[0].timestamp <= s.date + 7 * DAY_MS && candles[candles.length - 1].timestamp >= s.date - 3 * DAY_MS;

      if (sw == null && spansEvent) {
        sw = detectSwitchTs(candles, s, interval);
        state.switchPins[kInterval] = sw;
        state.switchPins[kSym] = sw;
        dirty = true;
      } else if (sw == null) {
        sw = state.switchPins[kInterval] ?? state.switchPins[kSym] ?? s.date;
      }

      const jump = boundaryHasJump(candles, s, sw);
      const adjKey = pinFallbackKey(symKey, s.date);
      // 跨边界时记录上游是否已自行复权（如 TradingView 已回溯 TV:BINANCE:SNDKUSDT.P），
      // 供后续更早分页 before（不跨边界）直接复用，防止二次除 8！
      if (jump === false) {
        if (state.upstreamAdjusted[adjKey] !== true) {
          state.upstreamAdjusted[adjKey] = true;
          dirty = true;
        }
        if (candles[0].timestamp < sw) upstreamSplitApplied = true;
        continue;
      }
      if (jump === true && state.upstreamAdjusted[adjKey] !== false) {
        state.upstreamAdjusted[adjKey] = false;
        dirty = true;
      }
      if (jump === null) {
        if (state.upstreamAdjusted[adjKey] === true) {
          if (candles[0].timestamp < sw) upstreamSplitApplied = true;
          continue;
        }
        // 冷启动直接请求拆股前 90 天内分页时，若 TradingView 价格已落在正股拆后现价量级（而非拆前倍率量级），跳过防二次复权
        const lastBar = candles[candles.length - 1];
        if (
          state.upstreamAdjusted[adjKey] === undefined &&
          String(baseMeta.provider || '').toLowerCase() === 'tradingview' &&
          ca?.price > 0 &&
          lastBar?.close > 0 &&
          lastBar.timestamp >= s.date - 90 * DAY_MS
        ) {
          const distRaw = Math.abs(Math.log(lastBar.close / ca.price));
          const distScaled = Math.abs(Math.log((lastBar.close * (s.den / s.num)) / ca.price));
          if (distRaw + 0.7 < distScaled) {
            if (candles[0].timestamp < sw) upstreamSplitApplied = true;
            continue;
          }
        }
      }
      if (candles[0].timestamp < sw) {
        activeSplits.push({ ...s, switchTs: sw });
      }
    }
    if (dirty) void persist();

    if (activeSplits.length) {
      const res = applySplitAdjustment(work, activeSplits, interval);
      work = res.candles;
      splitAdjusted = res.adjusted;
      appliedSplits = res.applied;
    } else if (upstreamSplitApplied) {
      splitAdjusted = true;
    }
  } else if (target.sourceAdjustment === 'split-adjusted') {
    // Yahoo / TV 正股上游已拆股回溯：若检测到陈旧缓存拆股断层，先向历史回溯修复断层
    const healed = healSplitSeamsInSeries(work, splits);
    if (healed.healed) {
      work = healed.candles;
      warnings.push(`已自动修复 ${target.underlying || symbol} 本地缓存中的拆股断层。`);
    }
    splitAdjusted = splitsInRange.length > 0 || healed.healed;
    appliedSplits = splitsInRange;
  }

  // 叠加乘法现金分红前复权（所有股票/股票代币/A股/港股/美股统一适用，且对所有周期 1m..1w 数学一致）
  const divRes = applyDividendAdjustment(work, dividends);
  work = divRes.candles;
  const dividendAdjusted = divRes.adjusted;

  if (splitAdjusted && target.sourceAdjustment === 'unadjusted' && appliedSplits.length) {
    const desc = appliedSplits.map(s => `${new Date(s.date).toISOString().slice(0, 10)} ${s.ratio}`).join('、');
    warnings.push(`已按正股 ${target.underlying} 拆股（${desc}）前复权。`);
  }

  return {
    candles: work,
    meta: {
      ...baseMeta,
      adjustMode: 'forward',
      splitAdjusted,
      dividendAdjusted,
      corporateActions: buildCorporateActionsMeta({
        underlying: target.underlying,
        splitsCount: splits.length,
        dividendsCount: dividends.length,
        cumulativeSplitFactor: appliedSplits.length
          ? appliedSplits.reduce((acc, s) => acc * (s.num / s.den), 1)
          : totalSplitFactor,
        cumulativeDividendFactor: dividendAdjusted ? divRes.cumulativeFactor : 1,
      }),
      warnings,
    },
  };
}

/**
 * 递归枚举 historyStore 根目录下的所有序列文件夹（兼容 .symbols/ 隔离目录、us-session-v1 及历史下划线 BINANCE_* 目录）。
 */
async function collectSeriesFolders(rootDir, maxDepth = 4, depth = 0, out = []) {
  let entries;
  try {
    entries = await readdir(rootDir, { withFileTypes: true });
  } catch {
    return out;
  }
  const hasMeta = entries.some(e => e.isFile() && e.name === 'meta.json');
  if (hasMeta) out.push(rootDir);
  if (depth >= maxDepth) return out;
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    await collectSeriesFolders(join(rootDir, e.name), maxDepth, depth + 1, out);
  }
  return out;
}

/**
 * 启动期 v3 缓存自愈迁移（幂等、快速、安全）：
 * 清理 #177 审计发现的四类脏缓存，令其下次请求干净拉取原始/最新数据：
 * 1. 旧版已就地改写过的 BINANCE:* / TV:BINANCE:* / BINANCE_* 合约缓存（根治 TV:BINANCE:SNDKUSDT.P 1/8× 二次复权）
 * 2. 旧版未复权（priceBasis !== 'forward-adjusted'）的 LONGPORT:* 缓存
 * 3. Yahoo/正股缓存中存在陈旧拆股断层的序列（如 SNDK 15m/4h、KORU 4h）
 * 4. 历史下划线命名的 BINANCE_CRWDUSDT / BINANCE_KORUUSDT 脏目录
 */
export async function runCorporateActionsMigration(seriesRoot, { force = false } = {}) {
  if (!seriesRoot) return { purged: [], skipped: true };
  if (!force && state.migrations?.v3?.completedAt) {
    return { purged: [], skipped: true };
  }

  const folders = await collectSeriesFolders(seriesRoot);
  const purged = [];

  for (const folder of folders) {
    let meta;
    try {
      meta = JSON.parse(await readFile(join(folder, 'meta.json'), 'utf8'));
    } catch {
      continue;
    }
    const sym = String(meta?.symbol || '').toUpperCase();
    const provider = String(meta?.feed?.provider || '').toLowerCase();
    let reason = null;

    // 1. 历史下划线 BINANCE_* 脏目录（如 BINANCE_CRWDUSDT、BINANCE_KORUUSDT）
    const relFolder = folder.slice(seriesRoot.length).replace(/\\/g, '/');
    if (/\/BINANCE_[A-Z0-9]+(?:USDT|USDC|USD1)\//i.test(relFolder)) {
      reason = 'legacy-underscore-binance-dir';
    }

    // 2. 旧版曾就地改写过的 BINANCE / TV:BINANCE 股票永续（或 meta.splitAdjusted 残留 / 1/8× 断层）
    if (!reason && /^(?:TV:)?BINANCE[:_]/.test(sym)) {
      if (meta.splitAdjusted || meta.feed?.splitAdjusted) {
        reason = 'legacy-mutated-perp';
      } else {
        const target = resolveCorporateActionTarget(sym, meta.feed);
        if (target.category === 'binance-stock-token' && Array.isArray(meta.chunks) && meta.chunks.length) {
          // 抽查最旧和最新块是否存在二次复权或残留异常跳变
          const bars = [];
          for (const chunk of meta.chunks) {
            try {
              bars.push(...JSON.parse(await readFile(join(folder, chunk.file), 'utf8')));
            } catch {}
          }
          bars.sort((a, b) => a.timestamp - b.timestamp);
          const seam = detectStaleCacheSeam(bars);
          if (seam) reason = `perp-seam(${seam.ratio.toFixed(3)})`;
        }
      }
    }

    // 3. 未开启原生前复权的 LONGPORT:* 缓存
    if (!reason && sym.startsWith('LONGPORT:') && meta.feed?.priceBasis !== 'forward-adjusted') {
      reason = 'longport-unadjusted';
    }

    // 4. Yahoo / 正股缓存中的陈旧拆股断层（SNDK 15m/4h、KORU 4h 等）
    if (!reason && provider === 'yahoo') {
      const target = resolveCorporateActionTarget(sym, meta.feed);
      if (target.category === 'equity-direct' && Array.isArray(meta.chunks) && meta.chunks.length) {
        const bars = [];
        for (const chunk of meta.chunks) {
          try {
            bars.push(...JSON.parse(await readFile(join(folder, chunk.file), 'utf8')));
          } catch {}
        }
        bars.sort((a, b) => a.timestamp - b.timestamp);
        const seam = detectStaleCacheSeam(bars);
        if (seam) reason = `yahoo-split-seam(${seam.ratio.toFixed(3)})`;
      }
    }

    if (reason) {
      try {
        await rm(folder, { recursive: true, force: true });
        purged.push(`${sym || relFolder} ${meta?.interval || ''} [${reason}]`);
      } catch {}
    }
  }

  state.migrations.v3 = { completedAt: Date.now(), purgedCount: purged.length };
  dirty = true;
  await persist();
  return { purged, skipped: false };
}
