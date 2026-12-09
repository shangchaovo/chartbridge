import { chanPivots, doubleGeometry, median, price, testedTradingRange } from './technical-structures.mjs';
import { macd } from '../src/technical-indicators.js';
import { LAB_DEFAULTS } from '../src/strategy-lab.js';
import { SCREENING_VERSION } from '../src/agent-study-range.js';

const RULES={
  continuation:'趋势回踩／反抽', neck:'双底／双顶颈线', divergence:'同向笔动能衰减', range:'区间假突破收回',
};
const POLICY=Object.freeze({waitBars:24,horizon:12,minTrials:12,volumeWindow:20,minVolumeBars:10,volumeMultiple:1.2,
  feeBps:LAB_DEFAULTS.feeBps,slippageBps:LAB_DEFAULTS.slippageBps});
const anchor=p=>({timestamp:p.timestamp,value:p.value});
const riskHit=(bar,side,risk)=>side===1?bar.low<=risk:bar.high>=risk;
const bookKey=(rule,side)=>rule+'/'+side;

// 两段已形成的同向笔，各自只累加与运行方向一致的 MACD 柱。指标预热不足时没有面积证据。
function legArea(histogram,start,end,side) {
  let area=0;
  for (let i=start+1;i<=end;i++) {
    if (!Number.isFinite(histogram[i])) return null;
    area+=Math.max(0,side*histogram[i]);
  }
  return area;
}

function pivotSetup(seq,indexByTime,histogram) {
  const [a,b,c,d]=seq, side=d.top?-1:1;
  const form={side,trigger:c.value,risk:d.value,points:seq.map(anchor)};
  if (side*(c.value-a.value)>0 && side*(d.value-b.value)>0) {
    return {...form,rule:'continuation',evidence:side===1?'前高与回踩低点同时抬高。':'前低与反抽高点同时下移。'};
  }
  let weakening='';
  if (side*(d.value-b.value)<0) {
    const [ai,bi,ci,di]=seq.map(p=>indexByTime.get(p.timestamp));
    const first=legArea(histogram,ai,bi,-side), second=legArea(histogram,ci,di,-side);
    if (first>0 && second>0 && second<first) weakening=`价格创出新${side===1?'低':'高'}，两段同向笔的 MACD 同号柱面积从 ${price(first)} 降到 ${price(second)}。`;
  }
  const shape=doubleGeometry(seq);
  if (shape) return {...form,rule:'neck',risk:shape.extreme,evidence:`两侧极值接近，中间摆动形成颈线。${weakening?' 同一组笔也出现动能衰减，只计一次。':''}`};
  if (weakening) return {...form,rule:'divergence',evidence:weakening+' 这是笔间背驰线索，仍需收盘突破中间摆动。'};
  return null;
}

function rangeSetup(base,bar) {
  const range=testedTradingRange(base);
  if (!range || bar.close<=range.low || bar.close>=range.high) return null;
  const spring=bar.low<range.low, upthrust=bar.high>range.high;
  if (spring===upthrust) return null;
  const side=spring?1:-1, risk=spring?bar.low:bar.high;
  return {rule:'range',side,trigger:spring?bar.high:bar.low,risk,points:[],
    zone:[{timestamp:base[0].timestamp,value:range.high},{timestamp:bar.timestamp,value:range.low}],
    evidence:`前 ${base.length} 根重复测试区间 ${price(range.low)}–${price(range.high)}，本根刺破${spring?'下':'上'}沿后收回。`};
}

function candidatesByBar(bars) {
  const indexByTime=new Map(bars.map((b,i)=>[b.timestamp,i]));
  const histogram=macd(bars.map(b=>b.close)).map(v=>v.macd);
  const candidates=bars.map(()=>[]);
  chanPivots(bars,(index,pivots)=>{
    if (pivots.length<4) return;
    const setup=pivotSetup(pivots.slice(-4),indexByTime,histogram);
    if (!setup) return;
    // 端点形成和分型可知之间的 K 线可能已经破坏结构。
    const pivotIndex=indexByTime.get(pivots.at(-1).timestamp);
    if (bars.slice(pivotIndex+1,index+1).some(b=>riskHit(b,setup.side,setup.risk))) return;
    candidates[index].push(setup);
  });
  for (let i=32;i<bars.length;i++) {
    const setup=rangeSetup(bars.slice(i-32,i),bars[i]);
    if (setup) candidates[i].push(setup);
  }
  return candidates;
}

function volumeRatio(bars,index) {
  const current=bars[index].volume;
  if (!Number.isFinite(current) || current<=0) return null;
  const prior=bars.slice(Math.max(0,index-POLICY.volumeWindow),index).map(b=>b.volume).filter(v=>Number.isFinite(v) && v>0);
  return prior.length>=POLICY.minVolumeBars?current/median(prior):null;
}

// 每根先处理先前已知的候选，再登记本根新发现的结构；触及失效位优先于收盘确认。
function observe(bars,seeds) {
  const events=[],pending=new Map();
  for (const [i,bar] of bars.entries()) {
    const ready=[];
    for (const [key,e] of pending) {
      if (riskHit(bar,e.side,e.risk)) e.status='broken';
      else if (i-e.known>POLICY.waitBars) e.status='expired';
      else {
        const beyond=(bar.close-e.trigger)*e.side>0;
        if (e.cross==null && beyond && (bars[i-1].close-e.trigger)*e.side<=0) {
          e.cross=i;
          const ratio=volumeRatio(bars,i);
          if (ratio!==null && ratio>=POLICY.volumeMultiple) {
            e.support=`突破根成交量为此前有效正成交量中位数的 ${ratio.toFixed(2)} 倍。`;
            e.supportKind='volume';
          }
        } else if (e.cross!=null && (bar.close-e.trigger)*e.side<0) {
          e.status='failedBreak';e.end=i;pending.delete(key);continue;
        } else if (e.cross!=null && beyond && bar.low<=e.trigger && bar.high>=e.trigger) {
          e.support='突破后的另一根 K 线重新测试关键位，并收在确认方向一侧。';
          e.supportKind='retest';
        }
        if (!e.support) continue;
        ready.push(e);
      }
      e.end=i;pending.delete(key);
    }
    const conflict=ready.some(e=>e.side!==ready[0].side);
    for (const e of ready) {
      e.status=conflict?'conflict':'tracking';
      if (!conflict) e.confirm=i;
    }
    for (const seed of seeds[i]) {
      if (!Number.isFinite(seed.trigger) || !Number.isFinite(seed.risk) || (seed.trigger-seed.risk)*seed.side<=0) continue;
      if ([...pending.values()].some(v=>v.side===seed.side && v.trigger===seed.trigger && v.risk===seed.risk)) continue;
      const key=bookKey(seed.rule,seed.side), old=pending.get(key);
      // 同一类已突破的结构保留到回测或失效，避免下一根相似线索将其重置。
      if (old?.cross!=null) continue;
      if (old) {old.status='replaced';old.end=i;}
      const e={...seed,known:i,status:'waiting'};
      events.push(e);pending.set(key,e);
    }
  }
  return events;
}

// 收盘产生观察，下一根开盘开始计量。跳空越过失效位时取消新观察，持有中的缺口按开盘价计。
export function screenTrial(bars,index,side,risk) {
  const last=index+POLICY.horizon;
  if (last>=bars.length) return null;
  const open=bars[index+1].open;
  if (open<=0 || side*(open-risk)<=0) return {cancelled:true};
  let exit=bars[last].close, stopped=false;
  for (let j=index+1;j<=last;j++) {
    const bar=bars[j];
    if (!riskHit(bar,side,risk)) continue;
    exit=side*(bar.open-risk)<0?bar.open:risk;stopped=true;break;
  }
  if (exit<=0) return {cancelled:true};
  const slip=POLICY.slippageBps/10000, fee=POLICY.feeBps/10000;
  const entryPrice=open*(1+side*slip), exitPrice=exit*(1-side*slip);
  const net=100*(side*(exitPrice-entryPrice)-fee*(exitPrice+entryPrice))/entryPrice;
  return {net,stopped};
}

function stats() {return {sum:[0],wins:0,losses:0,stops:0,cancelled:0,reserved:-1};}
function addTrial(s,result) {
  if (result.cancelled) {s.cancelled++;return;}
  s.sum.push(s.sum.at(-1)+result.net);
  if (result.net>0) s.wins++;
  if (result.net<0) s.losses++;
  if (result.stopped) s.stops++;
}
function performance(s) {
  const count=s.sum.length-1, half=Math.floor(count/2);
  return {count,mean:count?s.sum[count]/count:null,first:half?s.sum[half]/half:null,
    recent:count>half?(s.sum[count]-s.sum[half])/(count-half):null,wins:s.wins,losses:s.losses,stops:s.stops,cancelled:s.cancelled};
}

function grade(book) {
  const checked=performance(book.checked), base=performance(book.base);
  let reason='passed';
  if (Math.min(checked.count,base.count)<POLICY.minTrials) reason='few';
  else if (checked.mean<=0) reason='negative';
  else if (checked.first<=0 || checked.recent<=0) reason='unstable';
  else if (checked.mean<=base.mean) reason='baseline';
  return {reason,checked,base};
}

function asOfValidation(bars,events) {
  const books=new Map();
  for (const rule of Object.keys(RULES)) for (const side of [1,-1]) books.set(bookKey(rule,side),{rule,side,base:stats(),checked:stats(),released:stats()});
  const signals=bars.map(()=>[]), settled=bars.map(()=>[]);
  for (const e of events) {
    if (e.cross!=null) signals[e.cross].push({event:e,arm:'base'});
    if (e.confirm!=null) signals[e.confirm].push({event:e,arm:'checked'});
  }
  for (let i=0;i<bars.length;i++) {
    for (const {event,arm} of signals[i]) {
      const book=books.get(bookKey(event.rule,event.side));
      if (arm==='checked') event.prior=grade(book);
      const histories=[book[arm]];
      if (arm==='checked' && event.prior.reason==='passed') histories.push(book.released);
      // 各规则、方向及对照组分别去重。前一观察的全部 12 根成熟后才纳入下一次判定。
      for (const history of histories) {
        if (i<history.reserved) continue;
        history.reserved=i+POLICY.horizon;
        const result=screenTrial(bars,i,event.side,event.risk);
        if (result) settled[i+POLICY.horizon].push({history,result});
      }
    }
    for (const {history,result} of settled[i]) addTrial(history,result);
  }
  return [...books.values()].map(book=>({rule:book.rule,title:RULES[book.rule],side:book.side,...grade(book),forward:performance(book.released)}));
}

function record(bars,e) {
  const stamp=i=>i==null?null:bars[i].timestamp;
  let end=e.end??bars.length-1,status=e.status;
  if (e.confirm!=null) {
    end=Math.min(bars.length-1,e.confirm+POLICY.horizon);
    status=end===e.confirm+POLICY.horizon?'completed':'tracking';
    for (let i=e.confirm+1;i<=end;i++) {
      if (riskHit(bars[i],e.side,e.risk)) {end=i;status='invalidated';break;}
    }
  }
  return {id:`${e.rule}-${e.side}-${stamp(e.known)}`,rule:e.rule,title:RULES[e.rule],side:e.side,status,
    observedAt:stamp(e.known),crossAt:stamp(e.cross),confirmedAt:stamp(e.confirm),endAt:stamp(end),
    trigger:e.trigger,risk:e.risk,points:e.points,zone:e.zone??null,evidence:e.evidence,support:e.support??null,supportKind:e.supportKind??null,
    confirmClose:e.confirm==null?null:bars[e.confirm].close,
    invalidPrice:status==='invalidated'?(e.side*(bars[end].open-e.risk)<0?bars[end].open:e.risk):null,prior:e.prior??null,
    forward:e.confirm==null?null:screenTrial(bars,e.confirm,e.side,e.risk)};
}

export function screenStructures(bars,seeds=candidatesByBar(bars)) {
  const events=observe(bars,seeds),rules=asOfValidation(bars,events);
  const confirmed=events.filter(e=>e.confirm!=null).map(e=>record(bars,e)).sort((a,b)=>a.confirmedAt-b.confirmedAt);
  const waiting=events.filter(e=>e.status==='waiting').map(e=>record(bars,e));
  const rejected=events.filter(e=>e.confirm==null && e.status!=='waiting');
  const counts={candidates:events.length,confirmed:confirmed.length,passed:confirmed.filter(e=>e.prior.reason==='passed').length,
    invalidated:confirmed.filter(e=>e.status==='invalidated').length};
  for (const e of rejected) counts[e.status]=(counts[e.status]||0)+1;
  const active=confirmed.filter(e=>e.status==='tracking');
  const conflict=active.some(e=>e.side!==active[0].side);
  return {version:SCREENING_VERSION,policy:POLICY,counts,conflict,rules,confirmed,waiting,
    rejected:rejected.sort((a,b)=>b.end-a.end).slice(0,6).map(e=>record(bars,e))};
}
