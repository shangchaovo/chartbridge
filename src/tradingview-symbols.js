// Retain the TV namespace for data and drawings; it must never fall back to Yahoo.
export function tradingViewInstrument(symbol,meta) {
  const match=/^TV:([A-Z0-9_]+):(.+)$/.exec(symbol);
  if(!match)return null;
  const info=meta&&typeof meta==='object'?meta:{};
  const [,exchange,ticker]=match,type=String(info.instrumentType||'').toLowerCase();
  let market='global';
  if(type==='crypto'||/^(BINANCE|COINBASE|KRAKEN|BITSTAMP|BYBIT|OKX|BITGET|KUCOIN|GATEIO)$/.test(exchange))market='crypto';
  else if(type==='forex')market='forex';
  else if(type==='futures')market='futures';
  else if(type==='index')market='indices';
  else if(/^(NASDAQ|NYSE|AMEX|ARCA|BATS)$/.test(exchange))market='us';
  else if(exchange==='HKEX')market='hk';
  return {symbol,ticker,name:info.description||symbol,market,exchange:info.exchange||exchange,currency:info.currency||'',type:type==='fund'?'etf':type,provider:'tradingview'};
}
