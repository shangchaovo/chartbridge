const venues = { BITGET: 'Bitget', GATE: 'Gate', KUCOIN: 'KuCoin' };

export function hasCryptoVenuePrefix(symbol) {
  return /^(BITGET|GATE|KUCOIN):/i.test(symbol);
}

export function cryptoVenueInstrument(symbol) {
  const match = /^(BITGET|GATE|KUCOIN):([A-Z0-9]{1,20})USDT(\.P)?$/.exec(symbol);
  if (!match) return null;
  const [, venue, baseAsset, perpetual] = match;
  const exchange = venues[venue];
  return { symbol, name: `${baseAsset} / USDT · ${exchange} ${perpetual ? 'USDT 永续' : '现货'}`,
    market: 'crypto', exchange, currency: 'USDT', baseAsset, type: perpetual ? 'perpetual' : 'spot', provider: venue.toLowerCase() };
}

export const CRYPTO_VENUE_CATALOG = ['BTC','ETH','SOL','XRP','DOGE'].flatMap(base =>
  Object.keys(venues).flatMap(venue => ['', '.P'].map(suffix => cryptoVenueInstrument(`${venue}:${base}USDT${suffix}`))));

export function standbyCryptoMarkets(item) {
  if(item?.market!=='crypto'||item.currency!=='USDT')return [];
  const pair=item.symbol.split(':').at(-1);
  const base=item.baseAsset||/^([A-Z0-9]+?)[-/]?USDT(?:\.P)?$/.exec(pair)?.[1];
  if(!/^[A-Z0-9]{1,20}$/.test(base||''))return [];
  return Object.keys(venues).map(venue=>cryptoVenueInstrument(`${venue}:${base}USDT${item.type==='perpetual'?'.P':''}`)).filter(v=>v.symbol!==item.symbol);
}

// 只列出目录中相同计价币、相同市场类型的产品。切换后沿用各自独立的图表代码。
export function alternativeCryptoMarkets(item, catalog) {
  if (item?.market !== 'crypto' || item.currency !== 'USDT') return [];
  const base = item.baseAsset || /^([A-Z0-9]+)USDT$/.exec(item.symbol)?.[1];
  if (!base) return [];
  const perpetual = item.type === 'perpetual';
  return catalog.filter(other => other.market === 'crypto' && other.currency === 'USDT' &&
    (other.baseAsset === base || other.symbol === base + 'USDT') && (other.type === 'perpetual') === perpetual &&
    (cryptoVenueInstrument(other.symbol) || other.symbol === base + 'USDT' || other.symbol === 'BINANCE:' + base + 'USDT'));
}
export const isBinPerpSymbol = symbol => /^BINANCE:[A-Z0-9]{1,24}(?:USDT|USDC|USD1)$/.test(symbol);

