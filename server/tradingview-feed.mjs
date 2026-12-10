import * as tv from '@mathieuc/tradingview';
import { z } from 'zod';

export const TV_INTERVALS=Object.freeze({'1m':'1','5m':'5','15m':'15','30m':'30','1h':'60','4h':'240','1d':'D','1w':'W'});
const TVC_BOND_YIELD_RE=/^TVC:(?:US|DE|JP|GB|CN|FR|IT|ES|CA|AU|KR|HK|SG|IN|NZ)(?:0[12357]|10|20|30)$/;
/** TVC 国债代码（如 TVC:US30、TVC:US10）的 K 线是收益率，而 qsd 实时报价返回约 100 的净价；报价需映射到 *Y 收益率代码。 */
export function tvQuoteSymbol(symbol,info=null){
  const clean=String(symbol||'').trim().replace(/^TV:/,'');
  if(!clean||clean.endsWith('Y'))return clean;
  if(TVC_BOND_YIELD_RE.test(clean)||(clean.startsWith('TVC:')&&String(info?.type||'').toLowerCase()==='bond'))return `${clean}Y`;
  return clean;
}
/** 跨口径报价守卫：若报价与同品种最新 K 线收盘价偏离超 maxRatio 倍（默认 2.5×），判为跨口径脏报价。 */
export function isCrossBasisQuote(price,refClose,maxRatio=2.5){
  if(!(Number.isFinite(price)&&price>0&&Number.isFinite(refClose)&&refClose>0))return false;
  return Math.max(price/refClose,refClose/price)>maxRatio;
}
const sym=z.string().regex(/^(?:TV:)?[A-Z0-9_]+:[A-Z0-9.!^=_/-]{1,40}$/);
const schema=z.object({symbol:sym,interval:z.enum(Object.keys(TV_INTERVALS)).default('1d'),limit:z.number().int().min(2).max(5000).default(500),before:z.number().int().positive().optional()}).strict();
const fail=(msg,status=422)=>Object.assign(new Error(msg),{status});
export function tvBars(rows) {
  if(!Array.isArray(rows)||!rows.length)throw fail('TradingView 未返回 K 线。',502);
  const map=new Map();
  for(const r of rows){const b={timestamp:r.time*1000,open:r.open,high:r.high,low:r.low,close:r.close,volume:r.volume??0};
    if(![b.timestamp,b.open,b.high,b.low,b.close,b.volume].every(Number.isFinite)||b.timestamp<=0||b.low>b.high||b.high<Math.max(b.open,b.close)||b.low>Math.min(b.open,b.close)||b.volume<0)throw fail('TradingView 返回无效 K 线。',502);
    map.set(b.timestamp,b);
  }
  const bars=[...map.values()].sort((a,b)=>a.timestamp-b.timestamp);
  return bars.map((b,i)=>({...b,...(i<bars.length-1?{closed:true}:{} )}));
}
export class TradingViewFeed {
  constructor({config,api=tv,publish=()=>{}}){this.config=config;this.api=api;this.publish=publish;this.sessions=new Map();this.info=new Map();this.lastBarClose=new Map();this.suppressedQuoteSymbols=new Set();this.closed=false;
    const proxy=process.env.HTTPS_PROXY||process.env.https_proxy||process.env.HTTP_PROXY||process.env.http_proxy;
    this.proxy=proxy&&/^https?:\/\//.test(proxy)?tv.createProxy(proxy,{connectTimeoutMs:10000}):null;
  }
  options(){const c=this.config();return {timeoutMs:15000,...(this.proxy?{clientOptions:this.proxy,fetch:this.proxy.fetch}:{}),...(c.tvSession&&c.tvSignature?{credentials:{session:c.tvSession,signature:c.tvSignature}}:{})};}
  async candles(input){const p=schema.safeParse(input);if(!p.success)throw fail('TradingView 行情参数无效。',400);const a=p.data,symbol=a.symbol.replace(/^TV:/,''),opts=this.options();
    const query={...opts,symbol,timeframe:TV_INTERVALS[a.interval],count:a.limit,...(a.before?{to:Math.floor((a.before-1)/1000)}:{})};
    let rows;for(let attempt=0;attempt<2;attempt++){try{rows=await this.api.getCandles(query);break;}catch(e){if(attempt||!/timeout|socket|TLS|ECONN|network/i.test(`${e.code} ${e.message}`))throw e;await new Promise(r=>setTimeout(r,500));}}
    let info=this.info.get(symbol);
    if(!info){try{info=await this.api.getSymbolInfo({...opts,symbol});this.info.set(symbol,info);if(this.info.size>100)this.info.delete(this.info.keys().next().value);}catch{info={};}}
    const raw=tvBars(rows).filter(b=>!a.before||b.timestamp<a.before).slice(-a.limit);
    if(!raw.length)throw fail('该时间之前没有可用行情；可能已达到数据权限或历史边界。',404);
    // 保留 TradingView 原始 K 线入库；前复权与不复权统一在读视图层 corporate-actions.mjs 执行，根绝分页二次复权。
    const candles=raw;
    const last=candles.at(-1),prev=candles.at(-2),actual=info.full_name||symbol;
    if(!a.before&&last?.close>0)this.rememberBarClose(symbol,last.close);
    return {symbol:`TV:${symbol}`,interval:a.interval,candles,quote:{price:last.close,previousClose:prev?.close??null,change:prev?last.close-prev.close:null,changePercent:prev?(last.close/prev.close-1)*100:null,timestamp:last.timestamp,changePeriod:'bar'},
      meta:{provider:'tradingview',providerName:'TradingView',sourceSymbol:actual,requestedSymbol:symbol,instrumentType:info.type||'',description:info.description||'',currency:info.currency_code||info.currency||'',exchange:info.exchange||symbol.split(':')[0],timezone:info.timezone,session:info.session,priceScale:info.pricescale,feedType:'snapshot',delayMinutes:null,sourceTime:last.timestamp,receivedAt:Date.now(),cache:'network',
      warnings:[...(actual!==symbol?[`数据源返回 ${actual}，请求为 ${symbol}。`]:[]),'交易所实时权限取决于账户订阅；未确认报价延迟，末根收盘状态不作推定。']}};
  }
  async operation(kind,input={}){try{return await this.query(kind,input);}catch(e){if(e instanceof z.ZodError)throw fail('TradingView 查询参数无效。',400);throw e;}}
  async query(kind,input={}){
    const o=this.options();
    if(kind==='search'){const q=z.string().max(100).parse(input.query||'');return {results:await this.api.searchMarkets(q,{...o})};}
    if(kind==='search-indicators')return {results:await this.api.searchIndicators(z.string().max(100).parse(input.query||''),o)};
    if(kind==='quote'){const symbol=sym.parse(input.symbol).replace(/^TV:/,'');const quoteSym=tvQuoteSymbol(symbol,this.info.get(symbol));return {symbol,quote:await this.api.getQuote({...o,symbol:quoteSym})};}
    if(kind==='indicators'){
      const a=z.object({symbol:sym,interval:z.enum(Object.keys(TV_INTERVALS)).default('1d'),indicator:z.string().min(1).max(150),limit:z.number().int().min(2).max(1000).default(300),inputs:z.record(z.string().max(100),z.union([z.number().finite(),z.boolean(),z.string().max(500)])).default({})}).strict().parse(input);
      const value=await this.api.getIndicatorData({...o,symbol:a.symbol.replace(/^TV:/,''),timeframe:TV_INTERVALS[a.interval],count:a.limit,indicator:a.indicator,inputs:a.inputs});
      const candles=tvBars(value.candles),from=candles[0].timestamp,to=candles.at(-1).timestamp;
      const values=value.values.filter(v=>Number.isFinite(v.$time)&&v.$time*1000>=from&&v.$time*1000<=to).sort((a,b)=>a.$time-b.$time);
      return {values,graphics:value.graphics,strategyReport:value.strategyReport,candles,source:'TradingView'};
    }
    if(kind==='private-indicators'){if(!o.credentials)throw fail('请先保存 TradingView 会话凭据，或使用 Desktop 连接。');return {results:await this.api.getPrivateIndicators(o.credentials,o)};}
    if(kind==='layout'){
      const id=z.string().regex(/^[A-Za-z0-9_-]{1,60}$/).parse(input.id);let userId;
      if(o.credentials)userId=(await this.api.getUser(o.credentials,o)).id;
      return {id,drawings:await this.api.getDrawings(id,{...o,userId})};
    }
    throw fail('不支持的 TradingView 查询。',400);
  }
  reconcile(requests){
    const wanted=new Map();for(const r of requests)if(r.symbol.startsWith('TV:'))wanted.set(`${r.symbol}|${r.interval||'quote'}`,r);
    for(const [key,s]of this.sessions)if(!wanted.has(key)){s.stopped=true;s.watcher?.stop();clearTimeout(s.timer);this.sessions.delete(key);}
    for(const [key,r]of [...wanted].slice(0,30))if(!this.sessions.has(key)){const s={...r,attempt:0,stopped:false};this.sessions.set(key,s);void this.start(s);}
  }
  rememberBarClose(symbol,close){
    if(!(Number.isFinite(close)&&close>0))return;
    this.lastBarClose.set(symbol,close);
    if(this.lastBarClose.size>500)this.lastBarClose.delete(this.lastBarClose.keys().next().value);
  }
  async start(s){
    if(s.stopped||this.closed)return;
    const symbol=s.symbol.replace(/^TV:/,''),options={...this.options(),symbol};
    const quoteSymbol=tvQuoteSymbol(symbol,this.info.get(symbol));
    const emit=event=>{if(!s.stopped&&!this.closed)this.publish(event);};
    const meta={provider:'tradingview',providerName:'TradingView',feedType:'push',delayMinutes:null};
    try{
      const onError=()=>emit({type:'status',symbol:s.symbol,provider:'tradingview',status:'error',message:'TradingView 订阅中断，正在重连。',at:Date.now()});
      const watcher=s.interval?await this.api.watchCandles({...options,timeframe:TV_INTERVALS[s.interval],count:3},{onError,onData:rows=>{
        const bars=tvBars(rows);
        const last=bars.at(-1),prev=bars.at(-2);
        if(last?.close>0)this.rememberBarClose(symbol,last.close);
        for(const candle of bars.slice(-2))emit({type:'candle',symbol:s.symbol,interval:s.interval,candle,meta:{...meta,receivedAt:Date.now()}});
        if(last&&this.suppressedQuoteSymbols.has(symbol)){
          emit({type:'quote',symbol:s.symbol,quote:{price:last.close,previousClose:prev?.close??null,change:prev?last.close-prev.close:null,changePercent:prev?(last.close/prev.close-1)*100:null,timestamp:last.timestamp,volume:last.volume,changePeriod:'bar'},meta:{...meta,sourceTime:last.timestamp,receivedAt:Date.now()}});
        }
      }}):await this.api.watchQuotes({...this.options(),symbols:[quoteSymbol]},{onError,onData:(name,q)=>{
        if(!Number.isFinite(q.lp))return;
        const refClose=this.lastBarClose.get(symbol);
        if(isCrossBasisQuote(q.lp,refClose,2.5)){
          this.suppressedQuoteSymbols.add(symbol);
          return;
        }
        emit({type:'quote',symbol:s.symbol,quote:{price:q.lp,previousClose:q.prev_close_price??null,change:q.ch??null,changePercent:q.chp??null,timestamp:Number.isFinite(q.lp_time)?q.lp_time*1000:0,volume:q.volume,changePeriod:'session'},meta:{...meta,sourceTime:Number.isFinite(q.lp_time)?q.lp_time*1000:null,receivedAt:Date.now()}});
      }});
      if(s.stopped||this.closed){await watcher.stop();return;}s.watcher=watcher;s.attempt=0;
      emit({type:'status',symbol:s.symbol,provider:'tradingview',status:'live',message:'TradingView 订阅已收到数据；交易所延迟取决于账户。',at:Date.now()});
      await watcher.closed;
    }catch{emit({type:'status',symbol:s.symbol,provider:'tradingview',status:'error',message:'TradingView 连接失败或无数据权限，将退避重试。',at:Date.now()});}
    if(!s.stopped&&!this.closed){s.timer=setTimeout(()=>void this.start(s),Math.min(60000,2000*2**Math.min(5,s.attempt++)));s.timer.unref();}
  }
  close(){this.closed=true;this.reconcile([]);}
  reset(){const requests=[...this.sessions.values()].map(s=>({symbol:s.symbol,interval:s.interval}));this.reconcile([]);this.info.clear();this.suppressedQuoteSymbols.clear();this.reconcile(requests);}
}
