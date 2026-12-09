import { marketCategory, usStockLabel } from './market-categories.js';
import { tradingViewInstrument } from './tradingview-symbols.js';
import { cryptoVenueInstrument } from './crypto-venues.js';

const stockCode = /^[A-Z][A-Z0-9.-]{0,13}$/;
const dollarQuotes = /^(USD|USDT|USDC|FDUSD|USD1|U)$/;
const gold = new Set(['PYTH:XAUUSD','BINANCE:XAUUSDT','GC=F','TV:OANDA:XAUUSD','TV:TVC:GOLD','XAUUSD','TV:FOREXCOM:XAUUSD','TV:FX_IDC:XAUUSD','TV:FX:XAUUSD']);
const commodities = new Map(Object.entries({'SI=F':'XAG','PL=F':'XPT','PA=F':'XPD','HG=F':'COPPER','CL=F':'CL','BZ=F':'BZ','NG=F':'NATGAS'}));
const indexCodes=new Map([['TV:SP:SPX','^GSPC'],['TV:NASDAQ:IXIC','^IXIC'],['TV:DJ:DJI','^DJI']]);
const quoteSuffix = /(?:USDT|USDC|FDUSD|USD1|USD|EUR|GBP|JPY|CHF|AUD|NZD|CAD|HKD|BTC|ETH)(?=(?:\.P|=X)?$)/;

export function chartIdentity(item) {
  if (!item) return '';
  const market = marketCategory(item), symbol = item.nativeSymbol || item.symbol;
  const ticker = item.nativeSymbol ? symbol.split(':').at(-1) : item.ticker || symbol.split(':').at(-1);
  if (market === 'us-binance') {
    const region = item.underlyingMarket || 'us';
    const base = item.underlyingSymbol || (item.type === 'perpetual' && /^BINANCE:(.+?)(?:USDT|USDC|USD1)$/.exec(symbol)?.[1]);
    if (region === 'hk' && /^(HK)?\d+$/.test(base)) return 'hk:'+Number(base.replace(/^HK/,''));
    return typeof base === 'string' && stockCode.test(base) ? region+':'+base.replace(/^BRKB$/,'BRK-B') : '';
  }
  if (market === 'us') {
    const code = ticker.replace(/\.US$/,'').replace('.', '-');
    return stockCode.test(code) ? 'us:'+code : '';
  }
  if (market === 'hk' && /^\d+(\.HK)?$/.test(ticker)) return 'hk:'+parseInt(ticker,10);
  if (gold.has(symbol)) return 'commodity:XAU';
  if (commodities.has(symbol)) return 'commodity:'+commodities.get(symbol);
  if (market==='indices') return 'index:'+symbol;
  if (market === 'crypto') {
    const pair = ticker.replace(/\.P$/,'');
    const base = item.baseAsset || /^([A-Z0-9]+?)[/-]?(?:FDUSD|USDT|USDC|USD1|USD|EUR|BTC|ETH|U)$/.exec(pair)?.[1];
    if (base) return 'crypto:'+(base==='XBT'?'BTC':base);
  }
  if (market === 'forex') {
    if (/^[A-Z]{6}(=X)?$/.test(ticker)) return 'fx:'+ticker.slice(0,6);
    if (/^[A-Z]{3}=X$/.test(ticker)) return 'fx:USD'+ticker.slice(0,3);
  }
  if (item.underlyingType==='COMMODITY' && item.underlyingSymbol) return 'commodity:'+item.underlyingSymbol;
  if (market==='futures' && /^\w+(=F|1!)$/.test(ticker)) return 'futures:'+String(item.exchange).replace('_MINI','')+':'+ticker.replace(/(=F|1!)$/,'');
  return '';
}

export function resolveChart(symbol, catalog) {
  const known = catalog.find(row => row.symbol === symbol);
  const tv = tradingViewInstrument(symbol);
  if (tv) {
    // TradingView 的币安股票永续与加密合约同样带 .P，沿用原生目录的底层资产分类。
    const ticker=tv.ticker, exchange=tv.exchange;
    let native;
    const indexCode=indexCodes.get(symbol) || '^'+ticker;
    const index=catalog.find(row=>row.symbol===indexCode && row.market==='indices' && (indexCodes.has(symbol) || row.exchange===exchange));
    if (index) native=index;
    else if (['COMEX','NYMEX','CBOT','CME','CME_MINI'].includes(exchange) && /^\w+1!$/.test(ticker)) {
      native=catalog.find(row=>row.symbol===ticker.slice(0,-2)+'=F' && row.exchange===exchange.replace('_MINI',''));
    } else if (exchange==='BINANCE') {
      const venueCode=ticker.endsWith('.P')?'BINANCE:'+ticker.slice(0,-2):ticker;
      native=catalog.find(row=>row.symbol===venueCode);
    } else if (['NASDAQ','NYSE','AMEX','ARCA','BATS'].includes(exchange)) {
      native=catalog.find(row=>row.market==='us' && row.symbol===ticker.replace('.','-'));
    } else if (exchange==='HKEX' && /^\d+$/.test(ticker)) {
      native=catalog.find(row=>row.market==='hk' && chartIdentity(row)==='hk:'+Number(ticker));
    } else if (['FX','FX_IDC','OANDA','FOREXCOM'].includes(exchange) && /^[A-Z]{6}$/.test(ticker)) {
      native=catalog.find(row=>row.market==='forex' && chartIdentity(row)==='fx:'+ticker);
    }
    return native ? {...native,symbol,nativeSymbol:native.symbol,ticker,provider:'tradingview',exchange} : known || tv;
  }
  if (known) return known;
  const crypto = cryptoVenueInstrument(symbol);
  if (crypto) return crypto;
  if (/^LONGPORT:[A-Z]{1,8}(\.US)?$/.test(symbol)) return {symbol,name:symbol,market:'us',exchange:'LONGPORT',currency:'USD',type:'stock'};
  if (/^LONGPORT:\d{1,5}(\.HK)?$/.test(symbol)) return {symbol,name:symbol,market:'hk',exchange:'LONGPORT',currency:'HKD',type:'stock'};
  if (stockCode.test(symbol) && catalog.some(row => marketCategory(row)==='us-binance' && chartIdentity(row)==='us:'+symbol))
    return {symbol,market:'us',exchange:'券商行情',currency:'USD',type:'stock'};
  return null;
}

export function relatedCharts(item, catalog, watchlist = []) {
  const key = chartIdentity(item);
  if (!key) return [];
  const rows = catalog.map(row=>row.symbol.startsWith('TV:')?resolveChart(row.symbol,catalog):row)
    .filter(row => row.symbol !== item.symbol && chartIdentity(row) === key);
  const extra = [...watchlist];
  if (key.startsWith('us:')) {
    const ticker=key.slice(3), broker=catalog.find(row=>row.symbol===ticker && row.market==='us');
    extra.push(ticker);
    if (broker && /^[A-Z]{1,8}$/.test(ticker)) extra.push('LONGPORT:'+ticker);
    if (broker && ['NASDAQ','NYSE','AMEX','ARCA','BATS'].includes(broker.exchange)) extra.push('TV:'+broker.exchange+':'+ticker.replace('-','.'));
  }
  if (key.startsWith('hk:') && /^\d+$/.test(key.slice(3))) extra.push('LONGPORT:'+key.slice(3).padStart(5,'0'));
  const unique = new Map(rows.map(row=>[row.symbol,row]));
  for (const symbol of extra) {
    if (symbol===item.symbol || unique.has(symbol)) continue;
    const other=resolveChart(symbol,catalog);
    if (chartIdentity(other)===key) unique.set(symbol,other);
  }
  return [...unique.values()].sort((a,b)=>a.symbol.localeCompare(b.symbol));
}

export function chartMarketLabel(item) {
  if (item.provider==='tradingview') return 'TradingView · '+item.exchange;
  if (item.exchange==='LONGPORT') return '长桥 · '+(item.market==='hk'?'港股':'券商美股');
  return usStockLabel(item) || [item.exchange,({perpetual:'永续',crypto:'现货',spot:'现货'})[item.type] || item.currency].filter(Boolean).join(' · ');
}

function inferredQuoteCurrency(row) {
  if (!row) return '';
  if (row.currency) return String(row.currency).toUpperCase();
  const market = marketCategory(row);
  if (market === 'us') return 'USD';
  if (market === 'hk') return 'HKD';
  const symbol = row.nativeSymbol || row.symbol || '';
  if (gold.has(symbol) || gold.has(row.symbol || '')) return 'USD';
  const ticker = String(row.ticker || symbol.split(':').at(-1) || '').toUpperCase();
  if (/^[A-Z]{3}=X$/.test(ticker)) return ticker.slice(0, 3);
  const match = quoteSuffix.exec(ticker);
  if (match && match.index >= 2) return match[0];
  return '';
}

export function comparableQuotes(a,b) {
  if (!a || !b) return false;
  if (marketCategory(a) === 'indices' && marketCategory(b) === 'indices') {
    const idA = chartIdentity(a);
    return Boolean(idA && idA === chartIdentity(b));
  }
  const x = inferredQuoteCurrency(a), y = inferredQuoteCurrency(b);
  return Boolean(x && y && (x===y || dollarQuotes.test(x) && dollarQuotes.test(y)));
}
