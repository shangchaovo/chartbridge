import { agentCompletion } from './agent-mark.mjs';
import { studyEvidence, unifiedStudyEvidence } from './technical-structures.mjs';
import { screenStructures } from './structure-screen.mjs';
import { SUPPORTED_INTERVALS } from './market-data.mjs';
import { INTERVAL_MS } from '../src/bar-countdown.js';
import { MIN_STUDY_BARS, MAX_STUDY_BARS, LEGACY_STUDY_BARS, studyRequestKey, studyBarClosed } from '../src/agent-study-range.js';

const error=(message,status)=>Object.assign(new Error(message),{status});
const integer=value=>(typeof value==='number' || (typeof value==='string' && /^\d+$/.test(value))) && Number.isSafeInteger(Number(value));

export function studyContext(input) {
  const symbol=input?.symbol, interval=input?.interval;
  if (typeof symbol!=='string' || !/^[A-Za-z0-9.@^=:_/-]{1,50}$/.test(symbol) || symbol.includes('..') || symbol==='.' || symbol.startsWith('/') || symbol.endsWith('/') || !SUPPORTED_INTERVALS.includes(interval)) {
    throw error('请选择有效的行情代码和 K 线周期。',400);
  }
  const ctx={symbol:symbol.startsWith('TQ:')?symbol:symbol.toUpperCase(),interval};
  if (input.lookback!==undefined) {
    if (!integer(input.lookback) || input.lookback<MIN_STUDY_BARS || input.lookback>MAX_STUDY_BARS) throw error('分析范围须为 12 至 5000 根之间的整数。',400);
    ctx.lookback=Number(input.lookback);
  }
  if (input.from!==undefined || input.to!==undefined) {
    const from=Number(input.from), to=Number(input.to);
    if (!ctx.lookback || !integer(input.from) || !integer(input.to) || from<=0 || to<=from || to>Date.now()) throw error('视窗须包含有效的起止时间与根数。',400);
    Object.assign(ctx,{from,to});
  }
  return ctx;
}

export function studyBars(rows, now=Date.now()) {
  const valid=new Map();
  for (const b of rows || []) {
    if (!b || !Number.isSafeInteger(b.timestamp) || b.timestamp<=0 || b.timestamp>now ||
        ![b.open,b.high,b.low,b.close].every(Number.isFinite) ||
        b.high<Math.max(b.open,b.low,b.close) || b.low>Math.min(b.open,b.close)) continue;
    valid.set(b.timestamp,b);
  }
  const sorted=[...valid.values()].sort((a,b)=>a.timestamp-b.timestamp);
  return sorted.filter((bar,index)=>studyBarClosed(bar,index<sorted.length-1,now));
}

const instruction='给学习技术分析的读者做中文讲解。使用指定范围的已收盘数据，以样本末根为观察时点。为 evidence 中每个 id 写一至两句，依据 state、evidence、watch 解释结构和复核条件。另用 screening 键解释筛选事实中的当前状态、还须等待什么和哪种观察会失效。只能依照主机的判定，不把同一组高低点的不同理论名称重复计票，笔间动能衰减仅作背驰线索。不得把候选、历史均值或历史确认当作当前机会，不编造点位、胜率或其他周期的结论。不要给买卖指令。只返回 JSON 对象，每个值是一段简短中文。';

function explanations(content,methods) {
  const raw=typeof content==='string'?content:'';
  const start=raw.indexOf('{'),end=raw.lastIndexOf('}');
  let parsed;
  try { parsed=JSON.parse(raw.slice(start,end+1)); } catch {}
  const required=methods.filter(({id})=>id!=='smc');
  if (!required.every(({id})=>typeof parsed?.[id]==='string' && parsed[id].trim().length>0)) {
    throw error('模型讲解格式不完整，请重新分析。',502);
  }
  const clean=s=>s.replace(/[\u0000-\u001f]/g,' ').trim().slice(0,600);
  return {methods:methods.map(method=>({...method,explanation:clean(typeof parsed[method.id]==='string' && parsed[method.id].trim() ? parsed[method.id] : method.evidence)})),
    reading:typeof parsed.screening==='string'?clean(parsed.screening):''};
}

export class AgentStudies {
  constructor({candles,charts,complete=agentCompletion,includeSmc=false}) {
    Object.assign(this,{candles,charts,complete,includeSmc});
    this.pending=new Map();
  }
  run(context, config) {
    const normalized=studyContext(context), key=studyRequestKey(normalized);
    if (this.pending.has(key)) return this.pending.get(key);
    if (this.pending.size>=2) throw error('主机正在分析另外两张图表，请稍后重试。',429);
    const request=this.analyze(normalized,config).finally(()=>this.pending.delete(key));
    this.pending.set(key,request);
    return request;
  }
  async analyze({symbol,interval,lookback=LEGACY_STUDY_BARS,from,to},config) {
    const range=from===undefined?{lookback}:{lookback,from,to};
    const now=Date.now(), period=INTERVAL_MS[interval];
    let before=to===undefined?undefined:Math.min(now+1,to+period+1), meta={}, partial='', selected=[];
    let rows=[], oldest=Infinity, limit=Math.min(MAX_STUDY_BARS,lookback+1);
    const sources=new Set();
    // 历史适配器可按不同的上限返回数据。只向更早的时间翻页，合并后再判断收盘。
    for (let page=0;page<12;page++) {
      const query=new URLSearchParams({symbol,interval,limit:String(limit)});
      if (before!==undefined) query.set('before',String(before));
      let payload;
      try { payload=await this.candles(query); }
      catch (err) {
        if (!selected.length) throw err;
        partial='更早的行情暂时无法读取';break;
      }
      if ((payload.symbol && payload.symbol!==symbol) || (payload.interval && payload.interval!==interval)) throw error('行情源返回的标的或周期与当前图表不一致。',502);
      const info=payload.meta||{};
      if (!page) meta={...info};
      if (info.cache==='stale') meta.cache='stale';
      if (info.historyGap) meta.historyGap=true;
      if (info.provider||info.source) sources.add(String(info.provider||info.source));
      const batch=(payload.candles||[]).filter(b=>b && Number.isSafeInteger(b.timestamp) && b.timestamp<=now && (before===undefined || b.timestamp<before));
      const first=batch.reduce((min,b)=>Math.min(min,b.timestamp),Infinity);
      if (first>=oldest) { partial='行情源未返回更早的 K 线';break; }
      oldest=first;
      rows=[...batch,...rows];
      selected=studyBars(rows,now).filter(b=>from===undefined || (b.timestamp>=from && b.timestamp<=to)).slice(-lookback);
      if (selected.length===lookback) break;
      if (from!==undefined && first<=from) { partial='视窗中可确认收盘的有效 K 线较少';break; }
      if (info.exhausted) { partial='已取到行情源可提供的历史起点';break; }
      if (batch.length<limit && !info.historyIncomplete && info.exhausted!==false) { partial='行情源本次返回的历史较少';break; }
      before=first;
      limit=Math.min(MAX_STUDY_BARS,Math.max(2,lookback-selected.length+1));
    }
    // 行情源报告连续交易品种有缺口时，从最后一个缺口之后开始画结构。
    const gapIndices=[];
    if (meta.historyGap || sources.has('binance-perp')) {
      selected.forEach((bar,i)=>{if (i>0 && bar.timestamp-selected[i-1].timestamp>=2*period) gapIndices.push(i);});
    }
    const gap=gapIndices.at(-1);
    const bars=gap>0?selected.slice(gap):selected;
    if (bars.length<MIN_STUDY_BARS) throw error('当前周期的连续样本不足 12 根有效收盘 K 线，暂无法分析。',422);
    const last=bars.at(-1);
    const sample={requested:lookback,bars:bars.length,from:bars[0].timestamp,to:last.timestamp,close:last.close,
      partial:bars.length<lookback?(gap>0?'只取最后一个已知行情缺口之后的连续样本':partial||'行情源在本次查询中返回的有效历史较少'):null,
      assumedClosed:bars.filter(b=>b.closed===undefined && !Number.isFinite(b.closeTime)).length,source:[...sources].join(' / ')||'图表行情',
      cache:meta.cache||null,gaps:gapIndices.length,afterGap:gap>0,
      sourceSymbol:typeof meta.sourceSymbol==='string'?meta.sourceSymbol:null,
      delayMinutes:Number.isFinite(meta.delayMinutes)?meta.delayMinutes:null,tailCurrent:meta.tailCurrent??null};
    const methods=this.includeSmc ? unifiedStudyEvidence(bars,{symbol,interval}).methods : studyEvidence(bars);
    const screening=screenStructures(bars);
    const active=screening.confirmed.filter(e=>e.status==='tracking').map(e=>({title:e.title,side:e.side,trigger:e.trigger,risk:e.risk,
      support:e.support,confirmedAt:e.confirmedAt,priorGate:e.prior.reason}));
    const facts={counts:screening.counts,directionConflict:screening.conflict,active,
      waiting:screening.waiting.map(({title,side,trigger,risk})=>({title,side,trigger,risk})),
      gate:'只有 priorGate=passed 才通过此前同规则同方向的样本检验。其他状态只作观察。'};
    const evidence=methods.map(({id,title,state,evidence,watch})=>({id,title,state,evidence,watch}));
    const recent=bars.slice(-12).map(({timestamp,open,high,low,close,volume})=>[timestamp,open,high,low,close,Number.isFinite(volume)?volume:null]);
    const {content,model}=await this.complete(config,[{role:'system',content:instruction},
      {role:'user',content:JSON.stringify({symbol,interval,range,sample,evidence,screening:facts,fields:['time','open','high','low','close','volume'],recent})}]);
    const explained=explanations(content,methods);
    screening.reading=explained.reading;
    const report={symbol,interval,range,sample,model,requestedModel:config.model,computedAt:Date.now(),methods:explained.methods,screening};
    return this.charts.saveAgentStudy(report);
  }
}
