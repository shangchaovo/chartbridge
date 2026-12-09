import { cryptoVenueInstrument } from '../src/crypto-venues.js';
import { collectPagedCandles, PAGE_GAP_MS, sleep } from './candle-pages.mjs';
import { MarketDataError } from './market-data.mjs';
import { marketFetch, marketRouteStatus, marketHostLabel, checkMarketDevices } from './market-routing.mjs';

const BITGET = 'https://api.bitget.com';
const GATE = 'https://api.gateio.ws/api/v4';
const KUCOIN = 'https://api.kucoin.com';
const KUCOIN_FUTURES = 'https://api-futures.kucoin.com';
const minutes = {'1m':1,'5m':5,'15m':15,'30m':30,'1h':60,'4h':240,'1d':1440,'1w':10080};
const bitgetIntervals = {'1m':'1m','5m':'5m','15m':'15m','30m':'30m','1h':'1H','4h':'4H','1d':'1Dutc','1w':'1Wutc'};
const kucoinIntervals = {'1m':'1min','5m':'5min','15m':'15min','30m':'30min','1h':'1hour','4h':'4hour','1d':'1day','1w':'1week'};
const specs = new Map();
const observations = new Map();
const activeReads = new Map();
export const VENUE_POLL_MS = 5000;

const numeric = value => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) && Number.isFinite(Number(value)) ? Number(value) : null;
const invalid = message => new MarketDataError(message, 'INVALID_UPSTREAM_RESPONSE', 502);

function marketOf(symbol) {
  const item = cryptoVenueInstrument(symbol);
  if (!item) throw new MarketDataError('请输入完整的 USDT 现货或永续代码，例如 GATE:BTCUSDT 或 GATE:BTCUSDT.P。', 'INVALID_SYMBOL', 400);
  const perpetual = item.type === 'perpetual';
  let id = item.baseAsset + 'USDT';
  if (item.provider === 'gate') id = item.baseAsset + '_USDT';
  if (item.provider === 'kucoin') id = perpetual ? (item.baseAsset === 'BTC' ? 'XBT' : item.baseAsset) + 'USDTM' : item.baseAsset + '-USDT';
  return {...item, id, perpetual};
}

async function request(market, host, path, params = {}) {
  const url = host + path + (Object.keys(params).length ? '?' + new URLSearchParams(params) : '');
  let res, body;
  for (let attempt=0;attempt<2;attempt++) {
    try {
      res = await marketFetch(url, {headers:{accept:'application/json'}, signal:AbortSignal.timeout(attempt ? 7000 : 5500)});
      if (!attempt && res.status >= 500) { await res.body?.cancel(); }
      else { body = res.ok ? await res.json() : await res.json().catch(()=>null); break; }
    } catch (error) {
      if (attempt) throw new MarketDataError(`${market.exchange} ${error.name==='TimeoutError'?'行情请求超时。':'行情接口暂时不可用。'}`, 'UPSTREAM_UNAVAILABLE', 502, {sourceUrl:url});
    }
    await sleep(250);
  }
  if (!res.ok || (market.provider === 'bitget' && body?.code !== '00000') || (market.provider === 'kucoin' && body?.code !== '200000')) {
    const reason = String(body?.msg || body?.message || body?.label || '').slice(0,180);
    throw new MarketDataError(`${market.exchange} 行情请求失败（HTTP ${res.status}）${reason ? ' ' + reason : ''}`, 'UPSTREAM_HTTP_ERROR', 502,
      {provider:market.provider, sourceUrl:url, upstreamStatus:res.status, reason});
  }
  return {data:market.provider === 'gate' ? body : body.data, headers:res.headers, url,device:res.marketDevice||marketHostLabel};
}

// Gate、KuCoin 的永续 K 线以张计量。只缓存经产品身份和结算币核对的合约面值。
async function contractMultiplier(market) {
  if (!market.perpetual || market.provider === 'bitget') return 1;
  const saved = specs.get(market.symbol);
  if (saved && saved.until > Date.now()) return saved.value;
  const gate = market.provider === 'gate';
  const pending = request(market, gate ? GATE : KUCOIN_FUTURES, (gate ? '/futures/usdt/contracts/' : '/api/v1/contracts/') + market.id)
    .then(({data}) => {
      const valid = gate ? data?.name === market.id && data.type === 'direct' :
        data?.symbol === market.id && data.quoteCurrency === 'USDT' && data.settleCurrency === 'USDT' && data.isInverse === false && data.expireDate == null;
      const multiplier = numeric(gate ? data?.quanto_multiplier : data?.multiplier);
      if (!valid || !(multiplier > 0)) throw invalid(`${market.exchange} 未确认合约面值，无法核对成交量。`);
      return multiplier;
    });
  specs.set(market.symbol, {value:pending, until:Date.now() + 3600000});
  try { return await pending; }
  catch (error) { if (specs.get(market.symbol)?.value === pending) specs.delete(market.symbol); throw error; }
}

function pageSize(market, before) {
  if (market.provider === 'bitget') return before == null ? 1000 : 100;
  // 该接口在实测中按起点返回最早 200 根，即使查询范围更长。
  if (market.provider === 'kucoin' && market.perpetual) return 200;
  return 1000;
}

async function candleResponse(market, interval, limit, before) {
  const span = minutes[interval] * 60000;
  if (!span) throw new MarketDataError('不支持此 K 线周期。','INVALID_INTERVAL',400);
  if (market.provider === 'bitget') {
    const params = {category:market.perpetual ? 'USDT-FUTURES' : 'SPOT', symbol:market.id, interval:bitgetIntervals[interval], limit};
    // 历史接口以周期边界为排他上界；再减 1ms 会漏掉游标前一根。
    if (before != null) params.endTime = before;
    return request(market, BITGET, before == null ? '/api/v3/market/candles' : '/api/v3/market/history-candles', params);
  }
  const end = before == null ? Date.now() : before - 1;
  const start = Math.max(0, end - span * limit + 1);
  if (market.provider === 'gate') {
    const params = market.perpetual ? {contract:market.id} : {currency_pair:market.id};
    params.interval = interval === '1w' && !market.perpetual ? '7d' : interval;
    const path=market.perpetual?'/futures/usdt/candlesticks':'/spot/candlesticks';
    if (before == null) params.limit = limit;
    else {
      // Gate 现货按周期最多回看最近 10000 个时段，边界页仍可拿到剩余记录。
      const floor=market.perpetual?0:Date.now()-10000*span+5000;
      params.from=Math.ceil(Math.max(start,floor)/1000);params.to=Math.floor(end/1000);
      if(params.from>params.to)return {data:[],url:GATE+path};
    }
    return request(market, GATE, path, params);
  }
  if (market.perpetual) return request(market, KUCOIN_FUTURES, '/api/v1/kline/query', {symbol:market.id, granularity:minutes[interval], from:start, to:end});
  return request(market, KUCOIN, '/api/v1/market/candles', {symbol:market.id, type:kucoinIntervals[interval], startAt:Math.ceil(start/1000), endAt:Math.floor(end/1000)});
}

function decodeBar(market, row, multiplier, interval) {
  let t,o,h,l,c,v,amount,closed;
  if (market.provider === 'gate' && market.perpetual) {
    if (!row || typeof row !== 'object') return null;
    ({t,o,h,l,c,v,sum:amount} = row);
  } else {
    if (!Array.isArray(row)) return null;
    if (market.provider === 'gate') [t,amount,c,h,l,o,v,closed] = row;
    else if (market.provider === 'kucoin' && !market.perpetual) [t,o,c,h,l,v,amount] = row;
    else [t,o,h,l,c,v,amount] = row;
  }
  const seconds = market.provider === 'gate' || (market.provider === 'kucoin' && !market.perpetual);
  const timestamp = numeric(t) * (seconds ? 1000 : 1);
  const [open,high,low,close,sourceVolume,turnover] = [o,h,l,c,v,amount].map(numeric);
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp > Date.now() + 60000 ||
      !(low > 0) || open === null || high === null || close === null || low > Math.min(open,close) || high < Math.max(open,close) ||
      sourceVolume === null || sourceVolume < 0 || (turnover !== null && turnover < 0)) return null;
  const closeTime = timestamp + minutes[interval] * 60000 - 1;
  return {timestamp,open,high,low,close,volume:sourceVolume*multiplier,...(turnover === null ? {} : {turnover}),closeTime,
    closed:closed === undefined ? closeTime < Date.now() : closed === true || closed === 'true'};
}

function feedMeta(market, url) {
  return {provider:market.provider, providerName:`${market.exchange} · ${market.perpetual ? 'USDT 永续' : '现货'}`, exchange:market.exchange,
    symbol:market.symbol, name:market.name, sourceUrl:url, currency:'USDT', timezone:'UTC', priceBasis:'last-trade',
    volumeUnit:market.baseAsset, turnoverUnit:'USDT', delayMinutes:null, delayVerified:false, feedType:'snapshot', fetchedAt:Date.now()};
}

async function readPage({symbol,interval,before,limit}) {
  const market = marketOf(symbol);
  const count = Math.min(limit ?? pageSize(market,before), pageSize(market,before));
  const [reply,multiplier] = await Promise.all([candleResponse(market,interval,count,before), contractMultiplier(market)]);
  if (!Array.isArray(reply.data)) throw invalid(`${market.exchange} 返回的 K 线格式无效。`);
  const byTime = new Map();
  let dropped = 0;
  for (const row of reply.data) {
    const bar = decodeBar(market,row,multiplier,interval);
    if (!bar) { dropped++; continue; }
    if (before == null || bar.timestamp < before) byTime.set(bar.timestamp,bar);
  }
  if (dropped && dropped === reply.data.length) throw invalid(`${market.exchange} 未返回可校验的 OHLCV。`);
  const candles = [...byTime.values()].sort((a,b)=>a.timestamp-b.timestamp).slice(-count);
  const warnings = dropped ? [`已略过 ${dropped} 根无效源记录。`] : [];
  const meta = {...feedMeta(market,reply.url),device:reply.device,warnings};
  return {candles,meta,exhausted:reply.data.length === 0};
}

async function readQuote(symbol) {
  const market = marketOf(symbol);
  let reply,row,price,timestamp,open,volume,change,changePercent;
  if (market.provider === 'bitget') {
    const category=market.perpetual?'USDT-FUTURES':'SPOT';
    reply=await request(market,BITGET,'/api/v3/market/tickers',{category,symbol:market.id});
    row=reply.data?.find(item=>item.symbol===market.id && item.category===category);
    price=numeric(row?.lastPrice); timestamp=numeric(row?.ts); open=numeric(row?.openPrice24h); volume=numeric(row?.volume24h);
  } else if (market.provider === 'gate') {
    reply=await request(market,GATE,market.perpetual?'/futures/usdt/tickers':'/spot/tickers',market.perpetual?{contract:market.id}:{currency_pair:market.id});
    row=reply.data?.find(item=>(market.perpetual?item.contract:item.currency_pair)===market.id);
    price=numeric(row?.last); volume=numeric(market.perpetual?row?.volume_24h_base:row?.base_volume);
    change=numeric(row?.change_price); changePercent=numeric(row?.change_percentage);
    timestamp=Math.floor(numeric(reply.headers.get('x-out-time'))/1000);
  } else {
    const tradeType=market.perpetual?'FUTURES':'SPOT';
    reply=await request(market,KUCOIN,'/api/ua/v1/market/ticker',{tradeType,symbol:market.id});
    if(reply.data?.tradeType===tradeType)row=reply.data.list?.find(item=>item.symbol===market.id);
    price=numeric(row?.lastPrice); timestamp=Math.floor(numeric(reply.data?.ts)/1e6); open=numeric(row?.open); volume=numeric(row?.baseVolume);
  }
  if (!(price > 0) || !Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp > Date.now()+60000) throw invalid(`${market.exchange} 报价缺少有效的价格或交易所快照时间。`);
  if (open > 0) { change=price-open; changePercent=100*change/open; }
  const meta={...feedMeta(market,reply.url),device:reply.device,feedType:'poll',pollIntervalMs:VENUE_POLL_MS,sourceTime:timestamp,receivedAt:Date.now(),
    sourceTimeNote:market.provider==='gate'?'交易所响应时间（X-Out-Time）。':'交易所行情快照时间。'};
  return {type:'quote',symbol,quote:{price,timestamp,open:open??null,volume:volume??null,change:change??null,changePercent:changePercent??null,changePeriod:'rolling-24h'},meta};
}

async function observe(key, read, valueTime, validThrough) {
  const previous=observations.get(key), startedAt=Date.now();
  const status={startedAt,lastSuccessAt:previous?.lastSuccessAt??null,sourceTime:previous?.sourceTime??null,sourceUrl:previous?.sourceUrl};
  const pending=read();
  activeReads.set(key,pending);
  try {
    const value=await pending;
    status.sourceTime=valueTime(value);
    if(status.sourceTime==null) { status.state='empty'; }
    else { status.state=Date.now()-validThrough(value)>60000?'delayed':'ok'; status.lastSuccessAt=Date.now(); }
    status.sourceUrl=value.meta.sourceUrl;status.device=value.meta.device;
    return value;
  } catch(error) {
    Object.assign(status,{state:'error',error:error.message,sourceUrl:error.details?.sourceUrl||status.sourceUrl});
    throw error;
  } finally {
    status.checkedAt=Date.now();status.latencyMs=status.checkedAt-startedAt;
    if(activeReads.get(key)===pending){
      activeReads.delete(key);
      observations.delete(key);observations.set(key,status);
      if(observations.size>1024)observations.delete(observations.keys().next().value);
    }
  }
}

export function fetchVenuePage(params) {
  if(params.before!=null)return readPage(params);
  return observe(params.symbol+'|'+params.interval,()=>readPage(params),page=>page.candles.at(-1)?.timestamp??null,page=>page.candles.at(-1)?.closeTime);
}
export function fetchVenueQuote(symbol) {
  return observe(symbol+'|quote',()=>readQuote(symbol),event=>event.quote.timestamp,event=>event.quote.timestamp);
}

const checks=new Map();
export async function venueSourceStatus(base,interval,check=false) {
  if(!/^[A-Z0-9]{1,20}$/.test(base)||!Object.hasOwn(minutes,interval))throw new MarketDataError('行情源检测参数无效。','INVALID_PARAMS',400);
  const symbols=['BITGET','GATE','KUCOIN'].flatMap(venue=>[`${venue}:${base}USDT`,`${venue}:${base}USDT.P`]);
  if(check){
    const checkKey=base+'|'+interval;
    if(!checks.has(checkKey)) {
      if(checks.size>=3)throw new MarketDataError('其他行情检测正在进行，请稍后重试。','PROBE_BUSY',429);
      const probe=async symbol=>{
        const sample=(key,read)=>activeReads.get(key) || (Date.now()-(observations.get(key)?.checkedAt||0)>15000 && read());
        await Promise.allSettled([sample(symbol+'|quote',()=>fetchVenueQuote(symbol)),sample(symbol+'|'+interval,()=>fetchVenuePage({symbol,interval,limit:2}))]);
      };
      // 每轮每家交易所仅检查一个市场，同时供重复打开面板的客户端复用。
      const run=async()=>{const devices=checkMarketDevices();for(const offset of [0,1])await Promise.all([0,2,4].map(i=>probe(symbols[i+offset])));await devices;};
      checks.set(checkKey,run().finally(()=>checks.delete(checkKey)));
    }
    await checks.get(checkKey);
  }
  const status=key=>observations.get(key)??{state:activeReads.has(key)?'checking':'untested'};
  return {base,interval,at:Date.now(),devices:marketRouteStatus(),sources:symbols.map(symbol=>({...cryptoVenueInstrument(symbol),
    candles:status(symbol+'|'+interval),quote:status(symbol+'|quote')}))};
}

export async function fetchVenueCandles({symbol,interval,limit,before}) {
  const market=marketOf(symbol);
  // Bitget 的较早页上限 100；首次图表加载可单次取回最多 1000 根。
  const size=Math.min(limit,pageSize(market,before));
  let meta;
  const warnings=new Set();
  const [history,latest]=await Promise.all([collectPagedCandles({limit,pageSize:size,before,stopOnShortPage:false,pause:()=>sleep(PAGE_GAP_MS),
    fetchPage:async({limit:count,endTime})=>{
      const page=await fetchVenuePage({symbol,interval,limit:count,before:endTime==null?undefined:endTime+1});
      meta??=page.meta;
      for(const warning of page.meta.warnings)warnings.add(warning);
      return page.candles;
    }}),before==null?fetchVenueQuote(symbol).catch(()=>null):null]);
  const candles=history.rows,last=candles.at(-1);
  if(!last)throw new MarketDataError(`${market.exchange} 在该范围内没有返回 K 线。`,'NO_DATA',404);
  if(before==null&&!latest)warnings.add('本次报价未取回，显示最后一根 K 线的收盘价与 K 线时间。');
  return {symbol,interval,candles,quote:latest?.quote??{price:last.close,timestamp:last.timestamp,change:null,changePercent:null,volume:null},
    meta:{...meta,quoteSource:latest?.meta??{...meta,feedType:'candle-close'},sourceTime:latest?.quote.timestamp??last.timestamp,lastCandleTime:last.timestamp,lastBarClosed:last.closed,
      requestedLimit:limit,returnedCount:candles.length,exhausted:history.exhausted,warnings:[...warnings]}};
}
