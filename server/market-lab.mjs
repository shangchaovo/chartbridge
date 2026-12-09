import { z } from 'zod';
import { createHash } from 'node:crypto';
import { strategySeries, validateBars, STRATEGIES, LAB_DEFAULTS } from '../src/strategy-lab.js';
import { executeResearch } from './research.mjs';

const symbol=z.string().regex(/^[A-Za-z0-9.@^=:_/-]{1,60}$/);
const interval=z.enum(['1m','5m','15m','30m','1h','4h','1d','1w']);
const common={symbol,interval:interval.default('1d'),limit:z.number().int().min(50).max(5000).default(800)};
const options=z.object(Object.fromEntries(Object.keys(LAB_DEFAULTS).map(k=>[k,z.number().finite().optional()]))).strict().default({});
const strategies=z.array(z.enum(Object.keys(STRATEGIES))).min(1).max(11).optional();
export const labSchemas={
  overview:z.object(common).strict(),
  multi:z.object({symbol,intervals:z.array(interval).min(1).max(8).default(['15m','1h','4h','1d']),limit:common.limit}).strict(),
  scan:z.object({query:z.string().max(60).default(''),symbols:z.array(symbol).min(1).max(30),interval:interval.default('1d'),sort:z.enum(['change','volume','rsi','trend']).default('change'),direction:z.enum(['desc','asc']).default('desc'),minVolumeRatio:z.number().min(0).max(100).default(0),minRsi:z.number().min(0).max(100).default(0),maxRsi:z.number().min(0).max(100).default(100)}).strict(),
  screener:z.object({interval:interval.default('1d'),market:z.enum(['america','crypto','forex','hongkong','china','cfd','futures']).default('america'),query:z.string().max(60).default(''),limit:z.number().int().min(1).max(100).default(30),sort:z.enum(['change','volume','RSI','Recommend.All']).default('change'),direction:z.enum(['asc','desc']).default('desc'),minVolume:z.number().min(0).max(1e15).default(0)}).strict(),
  compare:z.object({...common,options,strategies}).strict(),
  'walk-forward':z.object({...common,options,strategies,trainBars:z.number().int().min(30).max(4000).default(250),testBars:z.number().int().min(10).max(2000).default(100)}).strict(),
  news:z.object({symbols:z.array(symbol).min(1).max(10),limit:z.number().int().min(1).max(50).default(10),language:z.string().regex(/^[a-z,]{2,20}$/).default('en')}).strict(),
  combined:z.object({symbol,intervals:z.array(interval).min(1).max(8).default(['1h','4h','1d']),limit:common.limit}).strict(),
};
const fail=(code,message,status=400)=>Object.assign(new Error(message),{code,status});
export async function boundedMap(items,task,concurrency=3) {
  const results=new Array(items.length);let next=0;
  await Promise.all(Array.from({length:Math.min(concurrency,items.length)},async()=>{while(next<items.length){const i=next++;try{results[i]={ok:true,value:await task(items[i])};}catch(e){results[i]={ok:false,error:e.message,code:e.code||'SOURCE_FAILED'};}}}));
  return results;
}
export function closedSample(payload,limit=5000) {
  if (!Array.isArray(payload.candles)) throw fail('NO_DATA','数据源未返回 K 线。',502);
  const rows=payload.candles, bars=rows.filter((b,i)=>b.closed===true || (b.closed===undefined && i<rows.length-1)).slice(-limit);
  validateBars(bars);
  const hash=createHash('sha256').update(JSON.stringify(bars)).digest('hex');
  return {bars,data:{symbol:payload.symbol,interval:payload.interval,from:bars[0].timestamp,to:bars.at(-1).timestamp,usedBars:bars.length,excludedBars:rows.length-bars.length,sha256:hash,source:payload.meta||{}},warnings:[...(payload.meta?.warnings||[]),...(bars.some(b=>b.closed===undefined)?['源未标注全部收盘状态，前序柱按历史顺序推定；末根未确认柱已排除。']:[])]};
}
export function overview(sample) {
  const bars=sample.bars,series=strategySeries(bars),last=series.at(-1),close=bars.at(-1).close,previous=bars.at(-2).close;
  const volumes=bars.slice(-21,-1).map(b=>b.volume),average=volumes.length===20?volumes.reduce((s,x)=>s+x,0)/20:null;
  const trend=last.emaFast===null||last.emaSlow===null?null:last.emaFast>last.emaSlow?1:last.emaFast<last.emaSlow?-1:0;
  const votes=[trend,last.macd===null?null:Math.sign(last.macd),last.sma200===null?null:Math.sign(close-last.sma200)].filter(v=>v!==null);
  return {...sample.data,lastClose:close,change:close-previous,changePercent:(close/previous-1)*100,rsi:last.rsi,emaFast:last.emaFast,emaSlow:last.emaSlow,macd:last.macd,atr:last.atr,trend,score:votes.length?votes.reduce((s,x)=>s+x,0)/votes.length:null,components:votes.length,volume:bars.at(-1).volume,volumeRatio:average>0?bars.at(-1).volume/average:null,warnings:sample.warnings};
}
export class MarketLab {
  constructor({candles,config,fetcher=fetch,execute=executeResearch}) {this.candles=candles;this.config=config;this.fetcher=fetcher;this.execute=execute;this.cache=new Map();this.pending=new Map();this.active=0;}
  async sample(symbol,interval,limit) {
    return closedSample(await this.candles(new URLSearchParams({symbol,interval,limit:String(limit)})),limit);
  }
  async json(url,options={}) {
    const response=await this.fetcher(url,{...options,signal:AbortSignal.timeout(15000),redirect:'error'});
    if(!response.ok)throw fail('PROVIDER_HTTP',`外部服务返回 HTTP ${response.status}。`,502);
    return response.json();
  }
  async run(kind,input) {
    const parsed=labSchemas[kind]?.safeParse(input);
    if(!parsed?.success)throw fail('INVALID_LAB_INPUT',`研究参数无效：${parsed?.error?.issues?.[0]?.message||kind}`);
    const a=parsed.data,key=JSON.stringify([kind,a]),cached=this.cache.get(key);
    if(cached&&Date.now()-cached.at<60000)return {...cached.value,cache:'hit'};
    if(this.pending.has(key))return this.pending.get(key);
    if(this.active>=2)throw fail('LAB_BUSY','研究服务忙，请稍后重试。',429);
    this.active++;
    const task=this.compute(kind,a).then(value=>{
      const result={...value,kind,computedAt:Date.now(),cache:'fresh'};
      if(this.cache.size>=50)this.cache.delete(this.cache.keys().next().value);
      this.cache.set(key,{at:Date.now(),value:result});return result;
    }).finally(()=>{this.active--;this.pending.delete(key);});
    this.pending.set(key,task);return task;
  }
  async multi(a) {
    const intervals=[...new Set(a.intervals)],results=await boundedMap(intervals,async i=>overview(await this.sample(a.symbol,i,a.limit)));
    const rows=results.map((r,i)=>r.ok?{ok:true,...r.value}:{ok:false,interval:intervals[i],error:r.error});
    const scored=rows.filter(r=>r.ok&&r.score!==null);
    return {symbol:a.symbol,rows,partial:rows.some(r=>!r.ok),agreement:scored.length?scored.reduce((s,r)=>s+r.score,0)/scored.length:null,coverage:{available:scored.length,requested:intervals.length},warnings:['每个周期独立计算并显示数据时间；综合分数为 EMA、MACD、SMA200 方向均值，不是买卖建议。']};
  }
  async compute(kind,a) {
    if(kind==='overview')return {result:overview(await this.sample(a.symbol,a.interval,a.limit))};
    if(kind==='multi')return this.multi(a);
    if(kind==='scan') {
      if(a.minRsi>a.maxRsi)throw fail('INVALID_FILTER','RSI 下限不能大于上限。');
      const symbols=[...new Set(a.symbols)].filter(s=>s.toLowerCase().includes(a.query.toLowerCase())),results=await boundedMap(symbols,async s=>overview(await this.sample(s,a.interval,300)));
      const key={change:'changePercent',volume:'volumeRatio',rsi:'rsi',trend:'score'}[a.sort];
      const rows=results.filter(r=>r.ok).map(r=>r.value).filter(r=>(a.minVolumeRatio===0||r.volumeRatio!==null&&r.volumeRatio>=a.minVolumeRatio)&&(r.rsi===null?a.minRsi===0&&a.maxRsi===100:r.rsi>=a.minRsi&&r.rsi<=a.maxRsi)).sort((x,y)=>x[key]===null?1:y[key]===null?-1:(a.direction==='asc'?1:-1)*(x[key]-y[key]));
      return {rows,errors:results.flatMap((r,i)=>r.ok?[]:[{symbol:symbols[i],error:r.error}]),total:symbols.length,partial:results.some(r=>!r.ok)};
    }
    if(kind==='screener') {
      const columns=['name','description','close','change','volume','RSI','Recommend.All','exchange','type','currency'];
      const suffix={'1m':'|1','5m':'|5','15m':'|15','30m':'|30','1h':'|60','4h':'|240','1d':'','1w':'|1W'}[a.interval];
      const scoped=k=>['close','change','volume','RSI','Recommend.All'].includes(k)?k+suffix:k;
      const result=await this.json(`https://scanner.tradingview.com/${a.market}/scan`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({filter:[{left:scoped('volume'),operation:'egreater',right:a.minVolume},...(a.query?[{left:'name',operation:'match',right:a.query}]:[])],options:{lang:'en'},markets:[a.market],symbols:{query:{types:[]},tickers:[]},columns:columns.map(scoped),sort:{sortBy:scoped(a.sort),sortOrder:a.direction},range:[0,a.limit]})});
      if(!Array.isArray(result.data))throw fail('INVALID_SCANNER_RESPONSE','筛选器返回格式无效。',502);
      return {total:result.totalCount,source:'TradingView Screener',rows:result.data.map(item=>({symbol:`TV:${item.s}`,interval:a.interval,tradingViewSymbol:item.s,...Object.fromEntries(columns.map((k,i)=>[k,item.d[i]??null]))})),warnings:['全市场筛选使用所选周期的 TradingView 快照；交易所延迟未确认，不同数据源价格可能存在差异。']};
    }
    if(kind==='compare'||kind==='walk-forward') {
      const sample=await this.sample(a.symbol,a.interval,a.limit);
      const result=await this.execute({kind,input:a,candles:sample.bars},{timeoutMs:20000});
      return {...result,data:sample.data,warnings:[...sample.warnings,...result.warnings]};
    }
    if(kind==='news')return this.news(a);
    if(kind==='combined') {
      const results=await Promise.allSettled([this.multi(a),this.news({symbols:[a.symbol],limit:10,language:'en'})]);
      return {symbol:a.symbol,technical:results[0].status==='fulfilled'?results[0].value:null,news:results[1].status==='fulfilled'?results[1].value:null,errors:results.flatMap((r,i)=>r.status==='rejected'?[{part:i?'news':'technical',message:r.reason.message}]:[]),partial:results.some(r=>r.status==='rejected')};
    }
  }
  async news(a) {
    const config=await this.config();
    if(!config.marketauxKey)throw fail('NEWS_KEY_REQUIRED','请先在接入设置中保存 Marketaux API key。',422);
    const url=new URL('https://api.marketaux.com/v1/news/all');
    url.search=new URLSearchParams({api_token:config.marketauxKey,symbols:a.symbols.map(s=>s.split(':').at(-1)).join(','),limit:String(a.limit),language:a.language,filter_entities:'true',group_similar:'true'}).toString();
    let response;
    try {response=await this.json(url);}catch(e){throw fail('NEWS_PROVIDER_FAILED',e.code==='PROVIDER_HTTP'?e.message:'新闻服务连接失败，请检查密钥或网络。',502);}
    if(!Array.isArray(response.data))throw fail('INVALID_NEWS_RESPONSE','新闻服务返回格式无效。',502);
    const articles=response.data.map(x=>({id:x.uuid,title:x.title,url:/^https?:\/\//.test(x.url)?x.url:null,description:x.description,source:x.source,publishedAt:x.published_at,entities:(x.entities||[]).map(e=>({symbol:e.symbol,sentiment:Number.isFinite(e.sentiment_score)?e.sentiment_score:null}))}));
    const scores=articles.flatMap(a=>a.entities.map(e=>e.sentiment)).filter(Number.isFinite);
    return {articles,sentiment:scores.length?scores.reduce((s,x)=>s+x,0)/scores.length:null,sentimentSamples:scores.length,source:'Marketaux',warnings:['情绪分数来自新闻服务的实体分析，不等于价格预测。']};
  }
}
