import { chartIdentity, resolveChart } from '../src/related-charts.js';
import { marketCategory } from '../src/market-categories.js';
import { tradingViewInstrument } from '../src/tradingview-symbols.js';
import { cryptoVenueInstrument } from '../src/crypto-venues.js';

const EQUITY_SECTORS = Object.freeze({
  // Semiconductors & Memory
  MU: { sector: 'semiconductors_memory', sentimentSectorKey: 'semiconductor_supply_chain', macroGroup: 'US_TECH_RATES' },
  WDC: { sector: 'semiconductors_memory', sentimentSectorKey: 'semiconductor_supply_chain', macroGroup: 'US_TECH_RATES' },
  STX: { sector: 'semiconductors_memory', sentimentSectorKey: 'semiconductor_supply_chain', macroGroup: 'US_TECH_RATES' },
  SNDK: { sector: 'semiconductors_memory', sentimentSectorKey: 'semiconductor_supply_chain', macroGroup: 'US_TECH_RATES' },
  KLAC: { sector: 'semiconductors_memory', sentimentSectorKey: 'semiconductor_supply_chain', macroGroup: 'US_TECH_RATES' },
  LRCX: { sector: 'semiconductors_memory', sentimentSectorKey: 'semiconductor_supply_chain', macroGroup: 'US_TECH_RATES' },
  AMAT: { sector: 'semiconductors_memory', sentimentSectorKey: 'semiconductor_supply_chain', macroGroup: 'US_TECH_RATES' },
  ASML: { sector: 'semiconductors_memory', sentimentSectorKey: 'semiconductor_supply_chain', macroGroup: 'US_TECH_RATES' },
  TSM: { sector: 'semiconductors_memory', sentimentSectorKey: 'semiconductor_supply_chain', macroGroup: 'US_TECH_RATES' },
  // AI Silicon / ASIC / CPU
  NVDA: { sector: 'ai_asic', sentimentSectorKey: 'AI_ASIC', macroGroup: 'US_TECH_RATES' },
  AVGO: { sector: 'ai_asic', sentimentSectorKey: 'AI_ASIC', macroGroup: 'US_TECH_RATES' },
  MRVL: { sector: 'ai_asic', sentimentSectorKey: 'AI_ASIC', macroGroup: 'US_TECH_RATES' },
  AMD: { sector: 'ai_asic', sentimentSectorKey: 'AI_ASIC', macroGroup: 'US_TECH_RATES' },
  INTC: { sector: 'ai_asic', sentimentSectorKey: 'AI_ASIC', macroGroup: 'US_TECH_RATES' },
  QCOM: { sector: 'ai_asic', sentimentSectorKey: 'AI_ASIC', macroGroup: 'US_TECH_RATES' },
  ARM: { sector: 'ai_asic', sentimentSectorKey: 'AI_ASIC', macroGroup: 'US_TECH_RATES' },
  AKAM: { sector: 'ai_asic', sentimentSectorKey: 'AI_ASIC', macroGroup: 'US_TECH_RATES' },
  // CPO & Optics
  AAOI: { sector: 'cpo_optics', sentimentSectorKey: 'CPO_transceiver', macroGroup: 'US_TECH_RATES' },
  COHR: { sector: 'cpo_optics', sentimentSectorKey: 'CPO_transceiver', macroGroup: 'US_TECH_RATES' },
  LITE: { sector: 'cpo_optics', sentimentSectorKey: 'CPO_transceiver', macroGroup: 'US_TECH_RATES' },
  FN: { sector: 'cpo_optics', sentimentSectorKey: 'CPO_transceiver', macroGroup: 'US_TECH_RATES' },
  ANET: { sector: 'cpo_optics', sentimentSectorKey: 'CPO_transceiver', macroGroup: 'US_TECH_RATES' },
  // Liquid Cooling & AI Infra
  VRT: { sector: 'liquid_cooling', sentimentSectorKey: 'liquid_cooling', macroGroup: 'AI_INFRA' },
  MOD: { sector: 'liquid_cooling', sentimentSectorKey: 'liquid_cooling', macroGroup: 'AI_INFRA' },
  SMCI: { sector: 'liquid_cooling', sentimentSectorKey: 'liquid_cooling', macroGroup: 'AI_INFRA' },
  DELL: { sector: 'liquid_cooling', sentimentSectorKey: 'AI_capex', macroGroup: 'AI_INFRA' },
  NBIS: { sector: 'ai_infra', sentimentSectorKey: 'AI_capex', macroGroup: 'AI_INFRA' },
  CRWV: { sector: 'ai_infra', sentimentSectorKey: 'AI_capex', macroGroup: 'AI_INFRA' },
  // Data-center Power & Nuclear
  GEV: { sector: 'power_energy', sentimentSectorKey: 'data_center_power', macroGroup: 'AI_INFRA' },
  BE: { sector: 'power_energy', sentimentSectorKey: 'data_center_power', macroGroup: 'AI_INFRA' },
  VST: { sector: 'power_energy', sentimentSectorKey: 'data_center_power', macroGroup: 'AI_INFRA' },
  CEG: { sector: 'power_energy', sentimentSectorKey: 'data_center_power', macroGroup: 'AI_INFRA' },
  SMR: { sector: 'power_energy', sentimentSectorKey: 'data_center_power', macroGroup: 'AI_INFRA' },
  OKLO: { sector: 'power_energy', sentimentSectorKey: 'data_center_power', macroGroup: 'AI_INFRA' },
  IREN: { sector: 'power_energy', sentimentSectorKey: 'data_center_power', macroGroup: 'AI_INFRA' },
  // Cybersecurity
  PANW: { sector: 'cybersecurity', sentimentSectorKey: 'cybersecurity', macroGroup: 'US_SOFTWARE' },
  CRWD: { sector: 'cybersecurity', sentimentSectorKey: 'cybersecurity', macroGroup: 'US_SOFTWARE' },
  FTNT: { sector: 'cybersecurity', sentimentSectorKey: 'cybersecurity', macroGroup: 'US_SOFTWARE' },
  ZS: { sector: 'cybersecurity', sentimentSectorKey: 'cybersecurity', macroGroup: 'US_SOFTWARE' },
  S: { sector: 'cybersecurity', sentimentSectorKey: 'cybersecurity', macroGroup: 'US_SOFTWARE' },
  RBRK: { sector: 'cybersecurity', sentimentSectorKey: 'cybersecurity', macroGroup: 'US_SOFTWARE' },
  OKTA: { sector: 'cybersecurity', sentimentSectorKey: 'cybersecurity', macroGroup: 'US_SOFTWARE' },
  NET: { sector: 'cybersecurity', sentimentSectorKey: 'cybersecurity', macroGroup: 'US_SOFTWARE' },
  CYBR: { sector: 'cybersecurity', sentimentSectorKey: 'cybersecurity', macroGroup: 'US_SOFTWARE' },
  // Healthcare / GLP-1
  NVO: { sector: 'healthcare_glp1', sentimentSectorKey: 'NVO_GLP-1', macroGroup: 'DEFENSIVE' },
  LLY: { sector: 'healthcare_glp1', sentimentSectorKey: 'NVO_GLP-1', macroGroup: 'DEFENSIVE' },
  // Megacap & Broad Tech
  AAPL: { sector: 'us_megacap', sentimentSectorKey: 'AI_capex', macroGroup: 'US_TECH_RATES' },
  MSFT: { sector: 'us_megacap', sentimentSectorKey: 'AI_capex', macroGroup: 'US_TECH_RATES' },
  GOOGL: { sector: 'us_megacap', sentimentSectorKey: 'AI_capex', macroGroup: 'US_TECH_RATES' },
  GOOG: { sector: 'us_megacap', sentimentSectorKey: 'AI_capex', macroGroup: 'US_TECH_RATES' },
  AMZN: { sector: 'us_megacap', sentimentSectorKey: 'AI_capex', macroGroup: 'US_TECH_RATES' },
  META: { sector: 'us_megacap', sentimentSectorKey: 'AI_capex', macroGroup: 'US_TECH_RATES' },
  TSLA: { sector: 'us_megacap', sentimentSectorKey: 'AI_capex', macroGroup: 'US_TECH_RATES' },
  PLTR: { sector: 'us_software', sentimentSectorKey: 'AI_capex', macroGroup: 'US_SOFTWARE' },
  ORCL: { sector: 'us_megacap', sentimentSectorKey: 'AI_capex', macroGroup: 'US_TECH_RATES' },
  NFLX: { sector: 'us_megacap', sentimentSectorKey: 'AI_capex', macroGroup: 'US_TECH_RATES' },
  COIN: { sector: 'crypto_equity', sentimentSectorKey: 'AI_capex', macroGroup: 'GLOBAL_LIQUIDITY' },
  MSTR: { sector: 'crypto_equity', sentimentSectorKey: 'AI_capex', macroGroup: 'GLOBAL_LIQUIDITY' },
  // Major ETFs / Indices
  SPY: { sector: 'us_indices', sentimentSectorKey: null, macroGroup: 'US_EQUITY_BROAD' },
  QQQ: { sector: 'us_indices', sentimentSectorKey: null, macroGroup: 'US_TECH_RATES' },
  SMH: { sector: 'semiconductors_memory', sentimentSectorKey: 'semiconductor_supply_chain', macroGroup: 'US_TECH_RATES' },
  IWM: { sector: 'us_indices', sentimentSectorKey: null, macroGroup: 'US_EQUITY_BROAD' },
});

const KNOWN_CRYPTO_BASES = new Set([
  'BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'SUI', 'TON',
  'DOT', 'LTC', 'BCH', 'UNI', 'AAVE', 'ARB', 'OP', 'APT', 'NEAR', 'ATOM', 'TRX',
  'HYPE', 'PEPE', 'WIF', 'SHIB', 'FIL', 'INJ', 'TIA', 'SEI', 'RENDER', 'FET', 'TAO',
  'ENA', 'PENDLE', 'JUP', 'WLD', 'ONDO', 'ORDI', 'STX', 'IMX', 'RUNE', 'MKR', 'ETC',
  'XLM', 'HBAR', 'ICP', 'VET', 'ALGO', 'CRV', 'LDO', 'SNX', 'COMP', 'SUSHI', 'DYDX',
  'GMX', 'CFX', 'KAS', 'BONK', 'FLOKI', 'TRUMP', 'PAXG', 'USDC', 'USDT', 'FDUSD',
]);

// Known Binance equity perp / legacy stock-token shorthand aliases (e.g. MUBUSDT -> MU)
const STOCK_PERP_ALIASES = Object.freeze({
  MUB: 'MU',
  BRKB: 'BRK-B',
});

const GOLD_SYMBOLS = new Set([
  'XAUUSD', 'XAUUSDT', 'PYTH:XAUUSD', 'BINANCE:XAUUSDT', 'GC=F',
  'TV:OANDA:XAUUSD', 'TV:TVC:GOLD', 'TV:FOREXCOM:XAUUSD', 'TV:FX_IDC:XAUUSD', 'TV:FX:XAUUSD',
]);

const COMMODITY_MAP = Object.freeze({
  'SI=F': { code: 'XAG', name: 'silver', macroGroup: 'RATES_USD_GOLD' },
  'XAGUSD': { code: 'XAG', name: 'silver', macroGroup: 'RATES_USD_GOLD' },
  'BINANCE:XAGUSDT': { code: 'XAG', name: 'silver', macroGroup: 'RATES_USD_GOLD' },
  'PL=F': { code: 'XPT', name: 'platinum', macroGroup: 'RATES_USD_GOLD' },
  'PA=F': { code: 'XPD', name: 'palladium', macroGroup: 'RATES_USD_GOLD' },
  'HG=F': { code: 'COPPER', name: 'copper', macroGroup: 'GLOBAL_GROWTH' },
  'CL=F': { code: 'CL', name: 'crude_oil', macroGroup: 'ENERGY_INFLATION' },
  'BZ=F': { code: 'BZ', name: 'brent_oil', macroGroup: 'ENERGY_INFLATION' },
  'NG=F': { code: 'NATGAS', name: 'natural_gas', macroGroup: 'ENERGY_INFLATION' },
});

const INDEX_ALIASES = Object.freeze({
  '^GSPC': { code: 'SPX', macroGroup: 'US_EQUITY_BROAD' },
  'TV:SP:SPX': { code: 'SPX', macroGroup: 'US_EQUITY_BROAD' },
  'SPX': { code: 'SPX', macroGroup: 'US_EQUITY_BROAD' },
  '^IXIC': { code: 'IXIC', macroGroup: 'US_TECH_RATES' },
  'TV:NASDAQ:IXIC': { code: 'IXIC', macroGroup: 'US_TECH_RATES' },
  'IXIC': { code: 'IXIC', macroGroup: 'US_TECH_RATES' },
  '^NDX': { code: 'NDX', macroGroup: 'US_TECH_RATES' },
  'NDX': { code: 'NDX', macroGroup: 'US_TECH_RATES' },
  '^DJI': { code: 'DJI', macroGroup: 'US_EQUITY_BROAD' },
  'TV:DJ:DJI': { code: 'DJI', macroGroup: 'US_EQUITY_BROAD' },
  'DJI': { code: 'DJI', macroGroup: 'US_EQUITY_BROAD' },
  '^VIX': { code: 'VIX', macroGroup: 'VOLATILITY' },
  'VIX': { code: 'VIX', macroGroup: 'VOLATILITY' },
});

const QUOTE_RE = /^([A-Z0-9]+?)[/-]?(USDT|USDC|FDUSD|USD1|USD|BUSD|EUR)(?:\.P)?$/;
const FX_RE = /^(?:TV:(?:OANDA|FX_IDC|FX|FOREXCOM):)?([A-Z]{6})(?:=X)?$/;
const FX_CURRENCIES = new Set(['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'NZD', 'CAD', 'HKD', 'CNH', 'CNY', 'SGD']);

function dedupe(items) {
  return [...new Set(items.filter(Boolean).map(v => String(v).trim().toUpperCase()))];
}

function equityProfile(code) {
  const clean = String(code || '').toUpperCase().replace(/\.US$/, '').replace('.', '-');
  const mapped = EQUITY_SECTORS[clean] || { sector: 'us_equity', sentimentSectorKey: null, macroGroup: 'US_EQUITY_BROAD' };
  const binCode = clean.replace('-', '');
  const aliases = dedupe([
    clean,
    `${clean}.US`,
    `LONGPORT:${clean}`,
    `LONGPORT:${clean}.US`,
    `BINANCE:${binCode}USDT`,
    `${binCode}USDT`,
    `TV:NASDAQ:${clean.replace('-', '.')}`,
    `TV:NYSE:${clean.replace('-', '.')}`,
    `TV:BINANCE:${binCode}USDT.P`,
    ...(clean === 'MU' ? ['MUBUSDT', 'BINANCE:MUBUSDT'] : []),
  ]);
  return {
    canonical: `EQ:${clean}`,
    assetClass: 'equity',
    ticker: clean,
    equity: clean,
    perp: `BINANCE:${binCode}USDT`,
    spot: null,
    sector: mapped.sector,
    sentimentSectorKey: mapped.sentimentSectorKey,
    macroGroup: mapped.macroGroup,
    optionsUnderlying: clean,
    fundingSymbol: `${binCode}USDT`,
    aliases,
  };
}

function hkEquityProfile(numStr) {
  const num = parseInt(String(numStr).replace(/^HK/i, ''), 10);
  const padded = String(num).padStart(5, '0');
  const four = String(num).padStart(4, '0');
  return {
    canonical: `HK:${num}`,
    assetClass: 'equity',
    ticker: `${four}.HK`,
    equity: `${four}.HK`,
    perp: `BINANCE:HK${four}USDT`,
    spot: null,
    sector: 'hk_equity',
    sentimentSectorKey: null,
    macroGroup: 'CHINA_HK_EQUITY',
    optionsUnderlying: `${four}.HK`,
    fundingSymbol: `HK${four}USDT`,
    aliases: dedupe([`${four}.HK`, `${padded}.HK`, `${num}.HK`, `LONGPORT:${padded}`, `LONGPORT:${padded}.HK`, `TV:HKEX:${num}`]),
  };
}

function cryptoProfile(baseRaw) {
  const base = baseRaw === 'XBT' ? 'BTC' : String(baseRaw).toUpperCase();
  const isMajor = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE'].includes(base);
  const aliases = dedupe([
    base,
    `${base}USDT`,
    `${base}USDC`,
    `${base}USD`,
    `${base}-USD`,
    `${base}/USDT`,
    `BINANCE:${base}USDT`,
    `TV:BINANCE:${base}USDT.P`,
    `TV:BINANCE:${base}USDT`,
    `BITGET:${base}USDT.P`,
    `GATE:${base}USDT.P`,
    `KUCOIN:${base}USDT.P`,
    `LD${base}`,
  ]);
  return {
    canonical: `CRYPTO:${base}`,
    assetClass: 'crypto',
    ticker: base,
    equity: null,
    perp: `${base}USDT`,
    spot: `${base}USDT`,
    sector: isMajor ? 'crypto_major' : 'crypto_alt',
    sentimentSectorKey: null,
    macroGroup: 'GLOBAL_LIQUIDITY',
    optionsUnderlying: base,
    fundingSymbol: base,
    aliases,
  };
}

/**
 * Resolve any ChartBridge symbol into a canonical asset graph record.
 */
export function resolveAssetGraph(symbol, catalog = []) {
  const raw = String(symbol || '').trim();
  const upper = raw.toUpperCase();
  if (!upper) {
    return {
      input: raw,
      canonical: 'UNKNOWN:',
      assetClass: 'unknown',
      ticker: '',
      equity: null,
      perp: null,
      spot: null,
      sector: 'unknown',
      sentimentSectorKey: null,
      macroGroup: 'UNKNOWN',
      optionsUnderlying: null,
      fundingSymbol: null,
      aliases: [],
    };
  }

  // 1. Gold / Commodities
  if (GOLD_SYMBOLS.has(upper)) {
    return {
      input: raw,
      canonical: 'COMMODITY:XAU',
      assetClass: 'commodity',
      ticker: 'XAUUSD',
      equity: null,
      perp: 'BINANCE:XAUUSDT',
      spot: 'PYTH:XAUUSD',
      sector: 'precious_metals',
      sentimentSectorKey: null,
      macroGroup: 'RATES_USD_GOLD',
      optionsUnderlying: 'XAU',
      fundingSymbol: 'XAUUSDT',
      aliases: dedupe([...GOLD_SYMBOLS, 'XAU', 'GOLD', 'PAXGUSDT']),
    };
  }
  if (COMMODITY_MAP[upper]) {
    const c = COMMODITY_MAP[upper];
    return {
      input: raw,
      canonical: `COMMODITY:${c.code}`,
      assetClass: 'commodity',
      ticker: c.code,
      equity: null,
      perp: null,
      spot: upper,
      sector: c.name,
      sentimentSectorKey: null,
      macroGroup: c.macroGroup,
      optionsUnderlying: c.code,
      fundingSymbol: null,
      aliases: dedupe([upper, c.code]),
    };
  }

  // 2. Indices
  if (INDEX_ALIASES[upper]) {
    const idx = INDEX_ALIASES[upper];
    return {
      input: raw,
      canonical: `INDEX:${idx.code}`,
      assetClass: 'index',
      ticker: idx.code,
      equity: idx.code === 'SPX' ? 'SPY' : idx.code === 'IXIC' || idx.code === 'NDX' ? 'QQQ' : null,
      perp: null,
      spot: upper,
      sector: 'us_indices',
      sentimentSectorKey: null,
      macroGroup: idx.macroGroup,
      optionsUnderlying: idx.code,
      fundingSymbol: null,
      aliases: dedupe([upper, idx.code, `^${idx.code}`]),
    };
  }

  // 3. Catalog + related-charts resolution (exact alignment with ChartBridge conventions)
  if (Array.isArray(catalog) && catalog.length) {
    const resolved = resolveChart(upper, catalog);
    if (resolved) {
      const id = chartIdentity(resolved);
      if (id.startsWith('us:')) return { input: raw, ...equityProfile(id.slice(3)) };
      if (id.startsWith('hk:')) return { input: raw, ...hkEquityProfile(id.slice(3)) };
      if (id.startsWith('crypto:')) return { input: raw, ...cryptoProfile(id.slice(7)) };
      if (id === 'commodity:XAU') return resolveAssetGraph('XAUUSD');
      if (id.startsWith('fx:')) {
        const pair = id.slice(3);
        return {
          input: raw,
          canonical: `FX:${pair}`,
          assetClass: 'forex',
          ticker: pair,
          equity: null,
          perp: null,
          spot: pair,
          sector: 'forex',
          sentimentSectorKey: null,
          macroGroup: 'FX_RATES',
          optionsUnderlying: pair,
          fundingSymbol: null,
          aliases: dedupe([upper, pair, `${pair}=X`, `TV:OANDA:${pair}`, `TV:FX_IDC:${pair}`]),
        };
      }
      if (marketCategory(resolved) === 'us-binance' && resolved.underlyingSymbol) {
        return { input: raw, ...equityProfile(resolved.underlyingSymbol) };
      }
    }
  }

  // 4. LongPort symbols
  const lpUs = /^LONGPORT:([A-Z][A-Z0-9.-]{0,12})(?:\.US)?$/.exec(upper);
  if (lpUs) return { input: raw, ...equityProfile(lpUs[1]) };
  const lpHk = /^LONGPORT:(\d{1,5})(?:\.HK)?$/.exec(upper);
  if (lpHk) return { input: raw, ...hkEquityProfile(lpHk[1]) };

  // 5. TradingView namespace
  const tv = tradingViewInstrument(upper);
  if (tv) {
    if (['NASDAQ', 'NYSE', 'AMEX', 'ARCA', 'BATS'].includes(tv.exchange)) {
      return { input: raw, ...equityProfile(tv.ticker) };
    }
    if (tv.exchange === 'HKEX' && /^\d+$/.test(tv.ticker)) {
      return { input: raw, ...hkEquityProfile(tv.ticker) };
    }
    if (tv.exchange === 'BINANCE') {
      const stripped = tv.ticker.replace(/\.P$/, '');
      return { ...resolveAssetGraph(`BINANCE:${stripped}`), input: raw };
    }
  }

  // 6. Forex pairs (before equity/crypto suffix checks)
  const fxMatch = FX_RE.exec(upper);
  if (fxMatch) {
    const pair = fxMatch[1];
    const base = pair.slice(0, 3), quote = pair.slice(3, 6);
    if (FX_CURRENCIES.has(base) && FX_CURRENCIES.has(quote) && base !== quote) {
      return {
        input: raw,
        canonical: `FX:${pair}`,
        assetClass: 'forex',
        ticker: pair,
        equity: null,
        perp: null,
        spot: pair,
        sector: 'forex',
        sentimentSectorKey: null,
        macroGroup: 'FX_RATES',
        optionsUnderlying: pair,
        fundingSymbol: null,
        aliases: dedupe([upper, pair, `${pair}=X`, `TV:OANDA:${pair}`, `TV:FX_IDC:${pair}`]),
      };
    }
  }

  // 7. Crypto venue prefix (BITGET:, GATE:, KUCOIN:)
  const cv = cryptoVenueInstrument(upper);
  if (cv && cv.baseAsset) {
    return { input: raw, ...cryptoProfile(cv.baseAsset) };
  }

  // 8. BINANCE:<BASE><QUOTE> (distinguish Binance US-stock perps vs Crypto perps!)
  const binMatch = /^BINANCE:([A-Z0-9]+?)(USDT|USDC|USD1|FDUSD|BUSD)(?:\.P)?$/.exec(upper);
  if (binMatch) {
    const rawBase = binMatch[1];
    if (/^HK\d{3,5}$/.test(rawBase)) return { input: raw, ...hkEquityProfile(rawBase) };
    const aliasedEquity = STOCK_PERP_ALIASES[rawBase];
    if (aliasedEquity) return { input: raw, ...equityProfile(aliasedEquity) };
    if (EQUITY_SECTORS[rawBase] && !KNOWN_CRYPTO_BASES.has(rawBase)) {
      return { input: raw, ...equityProfile(rawBase) };
    }
    if (KNOWN_CRYPTO_BASES.has(rawBase) || rawBase === 'XBT') {
      return { input: raw, ...cryptoProfile(rawBase) };
    }
    // Heuristic: unknown BINANCE:XXXUSDT defaults to crypto perp unless explicitly in equity map
    return { input: raw, ...cryptoProfile(rawBase) };
  }

  // 9. Bare quote pair (e.g. BTCUSDT, MUBUSDT, ETH-USD, SOL/USDT)
  const pairMatch = QUOTE_RE.exec(upper);
  if (pairMatch) {
    const rawBase = pairMatch[1];
    const aliasedEquity = STOCK_PERP_ALIASES[rawBase];
    if (aliasedEquity) return { input: raw, ...equityProfile(aliasedEquity) };
    if (EQUITY_SECTORS[rawBase] && !KNOWN_CRYPTO_BASES.has(rawBase) && pairMatch[2] === 'USDT') {
      return { input: raw, ...equityProfile(rawBase) };
    }
    return { input: raw, ...cryptoProfile(rawBase) };
  }

  // 10. HK numeric stock (e.g. 0700.HK, 9988.HK)
  const hkMatch = /^(\d{1,5})\.HK$/.exec(upper);
  if (hkMatch) return { input: raw, ...hkEquityProfile(hkMatch[1]) };

  // 11. Bare US stock ticker (e.g. MU, NVDA, PANW, BRK-B, TRON.US)
  const usMatch = /^([A-Z][A-Z0-9.-]{0,11})(?:\.US)?$/.exec(upper);
  if (usMatch) {
    const ticker = usMatch[1];
    if (KNOWN_CRYPTO_BASES.has(ticker) && !EQUITY_SECTORS[ticker]) {
      return { input: raw, ...cryptoProfile(ticker) };
    }
    return { input: raw, ...equityProfile(ticker) };
  }

  return {
    input: raw,
    canonical: `OTHER:${upper}`,
    assetClass: 'unknown',
    ticker: upper,
    equity: null,
    perp: null,
    spot: null,
    sector: 'unknown',
    sentimentSectorKey: null,
    macroGroup: 'UNKNOWN',
    optionsUnderlying: upper,
    fundingSymbol: null,
    aliases: dedupe([upper]),
  };
}

/**
 * Check whether an external symbol/asset string matches the resolved AssetGraph.
 */
export function symbolMatchesAsset(candidate, assetGraph) {
  if (!candidate || !assetGraph) return false;
  const norm = String(candidate).trim().toUpperCase();
  if (!norm) return false;
  if (assetGraph.aliases?.includes(norm)) return true;
  if (norm === assetGraph.ticker || norm === assetGraph.equity || norm === assetGraph.perp || norm === assetGraph.spot) return true;
  // Strip Binance earn prefix (e.g. LDBTC -> BTC)
  if (norm.startsWith('LD') && norm.length > 3 && assetGraph.aliases?.includes(norm.slice(2))) return true;
  const resolved = resolveAssetGraph(norm);
  return Boolean(resolved.canonical && resolved.canonical === assetGraph.canonical);
}
