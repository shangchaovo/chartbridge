import { candleVolumeProfile, regressionChannel } from '../src/drawing-studies.js';
import {
  analyzeSMC,
  analyzeChan,
  analyzeWyckoff,
  analyzeWave,
  analyzeTrendLevels,
  analyzeChart,
} from '../src/ta-engine/index.js';

const point = (bar, field, text) => ({timestamp:bar.timestamp, value:bar[field], ...(text ? {text} : {})});
const pivotPoint = (pivot, text) => ({timestamp:pivot.timestamp, value:pivot.value, ...(text ? {text} : {})});
export const price = value => Number(value.toPrecision(7)).toString();
export const median = values => {
  const sorted = [...values].sort((a,b) => a-b);
  return sorted.length ? (sorted[Math.floor((sorted.length-1)/2)] + sorted[Math.floor(sorted.length/2)]) / 2 : null;
};
const empty = (id, title, evidence, watch) => ({id, title, state:'待确认', evidence, watch, marks:[]});

function normalizeEngineMark(mark, fallbackLayer) {
  if (!mark || !Array.isArray(mark.points) || !mark.points.length) return null;
  const pts = mark.points.filter(p => p && Number.isFinite(p.timestamp) && Number.isFinite(p.value));
  if (!pts.length) return null;
  const kind = mark.kind === 'segment' ? 'path' : mark.kind === 'marker' ? 'tag' : (mark.kind || 'path');
  return { ...mark, kind, layer: mark.layer || fallbackLayer, points: pts };
}

function safeAnalyze(fn, bars, options = {}) {
  try {
    if (!Array.isArray(bars) || bars.length < 12) return null;
    return fn(bars, options) || null;
  } catch {
    return null;
  }
}

export function smcStudy(bars, options = {}) {
  const res = safeAnalyze(analyzeSMC, bars, options);
  if (!res) {
    return empty('smc', 'SMC 智能资金', '已收盘样本不足，暂无法提取有效 SMC 外部/内部结构与订单块。', '等待至少 12 根已收盘 K 线，观察 BoS/CHoCH、未回补 OB/FVG 与流动性扫荡。');
  }
  const marks = (res.marks || []).map(m => normalizeEngineMark(m, 'smc')).filter(Boolean);
  const invPrice = Number.isFinite(res.invalidation?.price) ? res.invalidation.price : (Number.isFinite(res.invalidation) ? res.invalidation : null);
  const watch = invPrice !== null
    ? `关注结构失效位 ${price(invPrice)} 及未回补 OB/FVG 区域的收盘反应。`
    : '观察后续收盘是否延续 BoS 或反向跌破/升破保护拐点形成 CHoCH。';
  return {
    id: 'smc',
    title: 'SMC 智能资金',
    state: res.headline || (res.bias === 'bullish' ? 'SMC 偏多结构' : res.bias === 'bearish' ? 'SMC 偏空结构' : 'SMC 区间平衡'),
    evidence: res.summary || res.headline || '已完成外部/内部结构、OB、FVG 与流动性池识别。',
    watch,
    marks,
    history: [],
    taEngine: res,
  };
}

// 包含处理后的高、低点分别保留原始 K 线时间，合并后的两端可能来自不同 K 线。
export function chanPivots(bars,onKnownPivot) {
  const merged = [];
  let direction = 0;
  const includes = (a,b) => (a.high >= b.high && a.low <= b.low) || (b.high >= a.high && b.low <= a.low);
  for (const [index,bar] of bars.entries()) {
    const next = {high:bar.high, low:bar.low, highTime:bar.timestamp, lowTime:bar.timestamp,openedAt:index};
    const last = merged.at(-1);
    if (!last || !includes(last,next)) {
      if (last) direction = next.high > last.high ? 1 : -1;
      merged.push(next);
      continue;
    }
    if (!direction) {
      // 样本左端尚无前一段方向，从第一对可定向的 K 线开始。
      merged[merged.length-1] = next;
      continue;
    }
    if ((next.high-last.high)*direction >= 0) { last.high=next.high; last.highTime=next.highTime; }
    if ((next.low-last.low)*direction >= 0) { last.low=next.low; last.lowTime=next.lowTime; }
  }
  const pivots = [];
  for (let i=1; i<merged.length-1; i++) {
    const a=merged[i-1], b=merged[i], c=merged[i+1];
    const top = b.high>a.high && b.high>c.high && b.low>a.low && b.low>c.low;
    const bottom = b.low<a.low && b.low<c.low && b.high<a.high && b.high<c.high;
    if (!top && !bottom) continue;
    const pivot={i, top, value:top?b.high:b.low, timestamp:top?b.highTime:b.lowTime};
    const last=pivots.at(-1);
    if (!last) pivots.push(pivot);
    else if (last.top===top) {
      if (top ? pivot.value<last.value : pivot.value>last.value) continue;
      pivots[pivots.length-1]=pivot;
    } else if (i-last.i>=4 && (top ? b.high>merged[last.i].high && b.low>merged[last.i].low : b.low<merged[last.i].low && b.high<merged[last.i].high)) {
      pivots.push(pivot);
    } else continue;
    // 右邻包含组结束后，其高低点才固定。记录当时可见的笔序，不把后续改笔带回过去。
    if (merged[i+2]) onKnownPivot?.(merged[i+2].openedAt,pivots);
  }
  return pivots;
}

function chanStudy(pivots) {
  if (pivots.length<2) return empty('chan','缠论','处理相邻 K 线的包含关系后，还没有一对满足间距的顶、底分型。','等待相反分型，两侧分型之间至少留一根独立 K 线。');
  const marks=[{kind:'path',points:pivots.map(p=>pivotPoint(p,p.top?'顶':'底'))}];
  const last=pivots.at(-1);
  let evidence=`相邻有效顶底连接成笔。图中这 ${pivots.length-1} 笔的末端是 ${price(last.value)} 的${last.top?'顶':'底'}分型。`;
  for (let i=pivots.length-4; i>=0; i--) {
    const seq=pivots.slice(i,i+4), prices=seq.map(p=>p.value);
    const lows=prices.slice(1).map((v,j)=>Math.min(v,prices[j]));
    const highs=prices.slice(1).map((v,j)=>Math.max(v,prices[j]));
    const low=Math.max(...lows), high=Math.min(...highs);
    if (low>=high) continue;
    marks.unshift({kind:'zone',label:'三笔重叠',points:[{timestamp:seq[0].timestamp,value:high},{timestamp:seq[3].timestamp,value:low}]});
    evidence+=` 最近一组三笔共有价格区间 ${price(low)}–${price(high)}，可作为中枢候选，级别仍待分段验证。`;
    break;
  }
  return {id:'chan',title:'缠论',state:'笔结构',evidence,watch:`下一笔尚待相反分型。若先出现更${last.top?'高':'低'}的同向分型，末笔端点会随之修订。`,marks};
}

function swings(bars) {
  const result=[], radius=2;
  const spread=median(bars.map((b,i)=>Math.max(b.high-b.low,Math.abs(b.high-(bars[i-1]?.close??b.open)),Math.abs(b.low-(bars[i-1]?.close??b.open)))));
  for (let i=radius; i<bars.length-radius; i++) {
    const b=bars[i], neighbors=bars.slice(i-radius,i+radius+1).filter((_,j)=>j!==radius);
    const top=neighbors.every(n=>b.high>n.high), bottom=neighbors.every(n=>b.low<n.low);
    if (top===bottom) continue; // 外包 K 线内的高低先后无法仅从本周期确定。
    const next={i,top,timestamp:b.timestamp,value:top?b.high:b.low}, last=result.at(-1);
    if (!last) result.push(next);
    else if (last.top===top) {
      if (top ? next.value>last.value : next.value<last.value) result[result.length-1]=next;
    } else if (i-last.i>=2 && (next.value-last.value)*(top?1:-1)>spread) result.push(next);
  }
  return result;
}

function impulse(seq) {
  if (seq.length!==6) return false;
  const d=seq[0].top?-1:1, [a,b,c,e,f,g]=seq.map(p=>p.value*d);
  return c>a && e>b && f>b && g>e && (e-c)>=Math.min(b-a,g-f);
}

function waveStudy(pivots) {
  if (pivots.length<3) return empty('wave','艾略特波浪','已收盘样本尚未形成足够的交替摆动。','等待相邻高低点两侧各有两根 K 线，再核对浪序。');
  const recent=pivots.slice(-9), prior=recent.slice(0,6);
  if (recent.length===9 && impulse(prior)) {
    const d=prior[0].top?-1:1, [five,a,b,c]=recent.slice(5).map(p=>p.value*d);
    if (a<five && b>a && b<five && c<a) {
      return {id:'wave',title:'艾略特波浪',state:'5 浪 + ABC 候选',evidence:'前段五浪通过普通推动浪的价格约束。其后三次反向摆动中，B 未越过五浪终点，C 已越过 A 的终点，符合锯齿形调整的外形。',watch:`若 B 的端点被重划并越过 ${price(prior[5].value)}，需要重新计数。子浪内部细分仍须用更低周期复核。`,marks:[{kind:'path',points:recent.map((p,i)=>pivotPoint(p,['0','1','2','3','4','5','A','B','C'][i]))}]};
    }
  }
  const seq=pivots.slice(-6);
  if (impulse(seq)) return {id:'wave',title:'艾略特波浪',state:'五浪候选',evidence:`最近六个交替拐点构成${seq[0].top?'向下':'向上'}五段。二浪守住起点，三浪推进且不为最短，四浪未进入一浪区间，五浪越过三浪终点。`,watch:`复核子浪细分。若四浪重划后进入一浪终点 ${price(seq[1].value)} 内侧，普通推动浪计数失效。`,marks:[{kind:'path',points:seq.map((p,i)=>pivotPoint(p,String(i)))}]};
  return {id:'wave',title:'艾略特波浪',state:'浪序待定',evidence:'近期摆动尚不满足本级别普通推动浪或其后锯齿形调整的价格约束。虚线连接已观察到的摆动。',watch:'等待新的转折，再检查二浪回撤、三浪长度和四浪重叠。',marks:[{kind:'path',dashed:true,points:seq.map(p=>pivotPoint(p))}]};
}

export function testedTradingRange(base) {
  if (base.length<26) return null;
  const byPrice=(a,b)=>a-b;
  const low=base.map(b=>b.low).sort(byPrice)[1], high=base.map(b=>b.high).sort(byPrice).at(-2);
  const width=high-low;
  if (!(width>0) || Math.abs(base.at(-1).close-base[0].close)>width*0.55) return null;
  function retested(field,edge) {
    const hits=base.map((b,i)=>Math.abs(b[field]-edge)<=width*0.12?i:-1).filter(i=>i>=0);
    return hits.some((i,j)=>j>0 && i-hits[0]>=4);
  }
  return retested('low',low) && retested('high',high)?{low,high}:null;
}

function wyckoffStudy(bars) {
  const tail=bars.slice(-10), base=bars.slice(-58,-10), range=testedTradingRange(base);
  if (!range) return empty('wyckoff','威科夫','样本中尚未找到经多次测试、且有后续 K 线可验证的横盘区间。','观察上下沿是否分别被多次触及，再核对假突破后的收盘与成交量。');
  const {low,high}=range;
  const end=tail.at(-1), marks=[], volumeRef=base.filter(b=>Number.isFinite(b.volume)&&b.volume>0).map(b=>b.volume);
  let event=null, side=0, outside=0, right=end;
  for (const b of tail) {
    const breach=b.close>high?1:b.close<low?-1:0;
    outside=breach && breach===side ? outside+1 : (breach?1:0);
    side=breach;
    if (outside>=2) { right=b; break; }
    if (b.close<=low || b.close>=high || (b.low<low && b.high>high)) continue;
    if (b.low<low) event={bar:b,name:'Spring 候选',field:'low'};
    else if (b.high>high) event={bar:b,name:'UT 候选',field:'high'};
  }
  marks.push({kind:'zone',label:'交易区间',points:[{timestamp:base[0].timestamp,value:high},{timestamp:right.timestamp,value:low}]});
  let evidence=`前序 ${base.length} 根的上下边界均经重复触及，区间约 ${price(low)}–${price(high)}。`;
  if (event) {
    marks.push({kind:'tag',points:[point(event.bar,event.field,event.name)]});
    evidence+=event.field==='low'?' 低点曾刺破下沿，收盘回到区间。':' 高点曾刺破上沿，收盘回到区间。';
    evidence+=volumeRef.length>=8 && Number.isFinite(event.bar.volume) && event.bar.volume>0 ? ` 事件量是区间正成交量中位数的 ${(event.bar.volume/median(volumeRef)).toFixed(2)} 倍。` : ' 该事件缺少可比较的成交量。';
  }
  if (outside>=2) evidence+=` 此后连续两根收在${side>0?'上':'下'}沿外，图框在该处结束。`;
  if (!event && volumeRef.length<8) evidence+=' 成交量样本不足，量价关系待核实。';
  return {id:'wyckoff',title:'威科夫',state:outside>=2?'区间已离开':event?.name||'交易区间',evidence,watch:outside>=2?'观察离开后的回测能否守住原区间边界。':'观察后续回测的成交量与收盘。连续两根收在同一边界外，将结束这段区间假设。',marks};
}

function levelStudy(bars,pivots) {
  const last=bars.at(-1);
  const levels=nearestLevels(pivots,last.close);
  if (!levels.length) return empty('levels','支撑与阻力','当前收盘两侧尚未找到可用的历史摆动价位。','等待已收盘的摆动高点或低点。');
  const label=p=>p.top?'阻力':'支撑';
  return {id:'levels',title:'支撑与阻力',state:'历史摆动位',evidence:`相对最近收盘 ${price(last.close)}，最近的已观察摆动价位为${levels.map(p=>label(p)+' '+price(p.value)).join('、')}。`,watch:'观察价格回测时的收盘位置。持续收在水平线另一侧时，原有支撑或阻力的解释需要重估。',marks:levels.map(p=>({kind:'level',label:label(p),points:[pivotPoint(p),{timestamp:last.timestamp,value:p.value}]}))};
}

export function historicalLevels(bars, reference = bars.at(-1)?.close) {
  if (bars.length < 5) return [];
  return nearestLevels(swings(bars),reference).map(p=>({price:p.value,timestamp:p.timestamp,role:p.top?'压力':'支撑'}));
}
function nearestLevels(points,reference) {
  return [false,true].flatMap(top => {
    const candidates = points.filter(p => p.top===top && (top ? p.value>reference : p.value<reference));
    const point = candidates.sort((a,b)=>Math.abs(a.value-reference)-Math.abs(b.value-reference) || b.timestamp-a.timestamp)[0];
    return point ? [point] : [];
  });
}

function horizontal(label,from,to,value) {
  return {kind:'level',label,points:[{timestamp:from,value},{timestamp:to,value}]};
}

function dowStudy(pivots) {
  const recent=pivots.slice(-4);
  if (recent.length<4) return empty('dow','道氏趋势','尚未找到可比较的两组摆动高低点。','等待两组交替高低点形成。');
  const high=recent.filter(p=>p.top), low=recent.filter(p=>!p.top);
  const dh=Math.sign(high[1].value-high[0].value), dl=Math.sign(low[1].value-low[0].value);
  const state=dh===1 && dl===1?'高低点抬高':dh===-1 && dl===-1?'高低点下移':'高低点分歧或持平';
  const labels=recent.map((p,i)=>i<2?(p.top?'前高':'前低'):p.top?({1:'更高高点',0:'等高','-1':'更低高点'}[dh]):({1:'更高低点',0:'等低','-1':'更低低点'}[dl]));
  return {id:'dow',title:'道氏趋势',state,evidence:`本标的两次摆动高点为 ${price(high[0].value)}、${price(high[1].value)}，两次低点为 ${price(low[0].value)}、${price(low[1].value)}。`,watch:'观察下一组高低点能否延续。此层只使用当前标的，跨指数确认需另行比较。',marks:[{kind:'path',points:recent.map((p,i)=>pivotPoint(p,labels[i]))}]};
}

function fibStudy(bars,pivots) {
  const pair=pivots.slice(-2);
  if (pair.length<2) return empty('fib','斐波那契回撤','当前范围尚缺少一对已观察到的相反摆动端点。','等待高低点两侧各有两根 K 线。');
  const [a,b]=pair, end=bars.at(-1).timestamp, levels=[0.382,0.5,0.618].map(r=>b.value+(a.value-b.value)*r);
  const labels=['38.2%','50%','61.8%'];
  return {id:'fib',title:'斐波那契回撤',state:a.top?'下跌段回撤':'上涨段回撤',
    evidence:`以 ${price(a.value)} 至 ${price(b.value)} 的最近一段摆动为锚。${labels.map((r,i)=>r+' 对应 '+price(levels[i])).join('，')}。`,
    watch:`用后续收盘观察这些参考位。若越过摆动起点 ${price(a.value)}，这段摆动已经全部回吐。`,
    marks:[{kind:'path',dashed:true,points:[pivotPoint(a,'起点'),pivotPoint(b,'终点')]},...levels.map((p,i)=>horizontal(labels[i],b.timestamp,end,p))]};
}

export function doubleGeometry(seq) {
  const [entry,first,neck,second]=seq, d=first.top?1:-1;
  const depth=Math.min((first.value-neck.value)*d,(second.value-neck.value)*d);
  if (depth<=0 || (entry.value-neck.value)*d>=0 || Math.abs(first.value-second.value)>0.25*depth) return null;
  return {first,neck,second,d,extreme:d>0?Math.max(first.value,second.value):Math.min(first.value,second.value)};
}

function doubleStudy(bars,pivots) {
  for (let i=pivots.length-1;i>=3;i--) {
    const geometry=doubleGeometry(pivots.slice(i-3,i+1));
    if (!geometry) continue;
    const {first,neck,second,d,extreme}=geometry, name=first.top?'双顶':'双底';
    let breakout=null, invalid=null;
    for (let j=second.i+1;j<bars.length;j++) {
      const bar=bars[j];
      if ((bar.close-extreme)*d>0) { invalid=bar;break; }
      if (!breakout && (bar.close-neck.value)*d<0) breakout=bar;
    }
    const state=invalid?(breakout?'确认后失效':'候选失效'):breakout?'收盘确认':'等待颈线';
    const marks=[{kind:'path',points:[pivotPoint(first,first.top?'左顶':'左底'),pivotPoint(neck,'颈线'),pivotPoint(second,first.top?'右顶':'右底')]},
      horizontal('颈线',neck.timestamp,(invalid||bars.at(-1)).timestamp,neck.value)];
    if (breakout) marks.push({kind:'tag',points:[point(breakout,'close','颈线确认')]});
    if (invalid) marks.push({kind:'tag',points:[point(invalid,'close','失效')]});
    let evidence=`两侧极值为 ${price(first.value)} 与 ${price(second.value)}，中间摆动形成颈线 ${price(neck.value)}。`;
    if (breakout) evidence+=` 其后收盘 ${price(breakout.close)} 穿越颈线。`;
    if (invalid) evidence+=` 随后收盘 ${price(invalid.close)} 超过形态外侧极值。`;
    return {id:'double',title:'双顶与双底',state:name+' · '+state,evidence,watch:invalid?'等待新的摆动序列。':breakout?'观察回测颈线的收盘，并留意是否越过形态外侧极值。':`等待收盘${d>0?'跌破':'升破'}颈线。收盘越过外侧极值 ${price(extreme)} 时，候选失效。`,marks};
  }
  return empty('double','双顶与双底','此段未找到有前序趋势、两侧高度相近且由颈线隔开的双顶或双底。','等待第二个极值形成，并检查其后的收盘是否越过颈线。');
}

function regressionStudy(bars) {
  const fit=regressionChannel(bars), from=bars[0].timestamp, to=bars.at(-1).timestamp;
  const line=(name,offset)=>({kind:'path',label:name,dashed:offset!==0,points:[{timestamp:from,value:fit.start+offset},{timestamp:to,value:fit.end+offset}]});
  const marks=[line('回归中线',0)];
  const band=2*fit.deviation;
  if (band>Math.max(1,Math.abs(fit.end))*1e-12) marks.push(line('上轨 +2σ',band),line('下轨 −2σ',-band));
  return {id:'regression',title:'线性回归通道',state:fit.slope>0?'中线上倾':fit.slope<0?'中线下倾':'中线水平',
    evidence:`用所选 ${bars.length} 根收盘价拟合，中线每根变化 ${price(fit.slope)}，R² 为 ${fit.rSquared.toFixed(2)}。末端中线 ${price(fit.end)}，两倍残差标准差为 ${price(band)}。`,
    watch:'比较收盘与中线、两侧轨道的位置。重选样本会改变斜率和通道宽度。',marks};
}

function profileStudy(bars) {
  const valid=bars.filter(b=>Number.isFinite(b.volume) && b.volume>=0);
  const rows=valid.filter(b=>b.volume>0), from=bars[0].timestamp,to=bars.at(-1).timestamp;
  if (!rows.length) return empty('profile','成交量分布','所选范围没有可用的正成交量，无法估算价格分布。','等待行情源提供成交量。');
  const range=Math.max(...rows.map(b=>b.high))-Math.min(...rows.map(b=>b.low));
  const coverage=`${valid.length}/${bars.length} 根提供有效成交量，${rows.length} 根有成交。`;
  if (!range) return {id:'profile',title:'成交量分布',state:'单一成交价',evidence:coverage+` 有量 K 线均位于 ${price(rows[0].close)}。`,watch:'出现其他有成交的价格后再观察分布宽度。',marks:[horizontal('成交价',from,to,rows[0].close)]};
  const p=candleVolumeProfile(rows);
  return {id:'profile',title:'成交量分布',state:'固定范围量价分布',
    evidence:`${coverage} 按每根高低区间均摊成交量到 24 个价位箱，最大量价位 POC 为 ${price(p.pocPrice)}。从 POC 向外累计至少 70% 的价值区为 ${price(p.val)}–${price(p.vah)}。`,
    watch:'观察收盘在价值区内外的位置。这里的分布由 K 线估算，精度取决于周期及成交量覆盖率。',
    marks:[{kind:'zone',label:'70% 价值区',points:[{timestamp:from,value:p.vah},{timestamp:to,value:p.val}]},horizontal('POC',from,to,p.pocPrice)]};
}

function swingStudies(bars) {
  const pivots=swings(bars);
  return [wyckoffStudy(bars),waveStudy(pivots),levelStudy(bars,pivots),dowStudy(pivots),fibStudy(bars,pivots),doubleStudy(bars,pivots)];
}

function historyPart(from,to,{state,evidence,watch,marks}) { return {from,to,state,evidence,watch,marks}; }

function enrichMethodFromEngine(method, engineResult, upgradeMarks) {
  if (!engineResult) return method;
  const enriched = { ...method, taEngine: engineResult };
  if (upgradeMarks && Array.isArray(engineResult.marks) && engineResult.marks.length) {
    const normalized = engineResult.marks.map(m => normalizeEngineMark(m, method.id)).filter(Boolean);
    if (normalized.length) {
      enriched.marks = normalized;
      if (engineResult.headline) enriched.state = engineResult.headline;
      if (engineResult.summary) enriched.evidence = engineResult.summary;
    }
  }
  return enriched;
}

export function studyEvidence(bars, options = {}) {
  const { includeSmc = false, upgradedMarks = false } = options;
  const pivots=chanPivots(bars), chan=chanStudy(pivots.slice(-7)), local=swingStudies(bars);
  // 历史笔共用相邻组的端点，整段保持连续，也能逐组定位。
  const older=pivots.slice(0,Math.max(0,pivots.length-6));
  const stride=Math.max(6,Math.ceil((older.length-1)/10));
  chan.history=[];
  for (let i=0;i<older.length-1;i+=stride) {
    const piece=older.slice(i,i+stride+1);
    chan.history.push(historyPart(piece[0].timestamp,piece.at(-1).timestamp,chanStudy(piece)));
  }
  // 较早区段分别计算，只使用截至各段末尾的行情。
  const count=Math.min(10,Math.floor(bars.length/60));
  for (const method of local) method.history=[];
  for (let i=0;i<count-1;i++) {
    const start=Math.floor(i*bars.length/count), end=Math.floor((i+1)*bars.length/count);
    const part=bars.slice(start,end);
    for (const [index,study] of swingStudies(part).entries()) {
      if (study.marks.length) local[index].history.push(historyPart(part[0].timestamp,part.at(-1).timestamp,study));
    }
  }

  // Enrich with unified src/ta-engine/ analyzers while preserving 100% backwards compatibility
  const chanEngine = safeAnalyze(analyzeChan, bars, options);
  const wyckoffEngine = safeAnalyze(analyzeWyckoff, bars, options);
  const waveEngine = safeAnalyze(analyzeWave, bars, options);
  const trendEngine = safeAnalyze(analyzeTrendLevels, bars, options);

  const enrichedChan = enrichMethodFromEngine(chan, chanEngine, upgradedMarks);
  const enrichedLocal = local.map(m => {
    if (m.id === 'wyckoff') return enrichMethodFromEngine(m, wyckoffEngine, upgradedMarks);
    if (m.id === 'wave') return enrichMethodFromEngine(m, waveEngine, upgradedMarks);
    if (m.id === 'levels') return enrichMethodFromEngine(m, trendEngine, false);
    return m;
  });

  const methods = [enrichedChan, ...enrichedLocal, regressionStudy(bars), profileStudy(bars)];
  if (includeSmc) {
    methods.push(smcStudy(bars, options));
  }
  return methods;
}

/**
 * Full unified 10-layer study evidence including authentic SMC + upgraded Chan/Wyckoff/Wave marks
 * sourced directly from src/ta-engine/.
 */
export function unifiedStudyEvidence(bars, options = {}) {
  const methods = studyEvidence(bars, { ...options, includeSmc: true, upgradedMarks: true });
  const chartAnalysis = safeAnalyze(
    (b, o) => analyzeChart({ bars: b, interval: o.interval || '', symbol: o.symbol || '', method: 'all', drawings: o.drawings || [], precision: o.precision }),
    bars,
    options,
  );
  return { methods, analysis: chartAnalysis };
}
