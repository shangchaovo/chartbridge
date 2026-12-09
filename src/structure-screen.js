const GRADE={passed:'已过历史门槛',few:'已结束的样本不足',negative:'扣费后均值未转正',unstable:'前后两半未同时为正',baseline:'未超过仅突破对照'};
const STATE={tracking:'跟踪中',completed:'观察期结束',invalidated:'确认后触及失效位',waiting:'等待确认',broken:'确认前触及失效位',
  failedBreak:'突破后收回关键位内',expired:'等待超期',replaced:'被较新结构替代',conflict:'同根方向冲突'};
const price=v=>Number(v.toPrecision(7)).toString();
const pct=v=>Number.isFinite(v)?(v>0?'+':'')+v.toFixed(2)+'%':'—';
const side=e=>e.side===1?'上行':'下行';
const eligible=(e,mode)=>mode==='confirmed' || e.prior.reason==='passed';
const lastShown=16;

export function screenSelection(screen,mode,showHistory,outdated=false) {
  if (!screen) return {current:[],past:[],pastTotal:0};
  const kept=screen.confirmed.filter(e=>eligible(e,mode));
  const current=screen.conflict || outdated?[]:kept.filter(e=>e.status==='tracking');
  const allPast=kept.filter(e=>e.status!=='tracking');
  let past=[];
  if (showHistory) {
    past=allPast.length<=lastShown?allPast:Array.from({length:lastShown},(_,i)=>allPast[Math.round(i*(allPast.length-1)/(lastShown-1))]);
  }
  return {current,past,pastTotal:allPast.length};
}

export function screenMarks(e) {
  const marks=[];
  if (e.zone) marks.push({kind:'zone',label:'前序交易区间',points:e.zone});
  if (e.points.length) marks.push({kind:'path',points:e.points,dashed:true});
  const point=(timestamp,value,text)=>({timestamp,value,...(text?{text}:{})});
  marks.push({kind:'tag',points:[point(e.confirmedAt,e.confirmClose,side(e)+'确认')]});
  for (const [name,role,value] of [['结构关键位','trigger',e.trigger],['失效位','risk',e.risk]]) {
    const label=name+' '+price(value);
    if (e.endAt>e.confirmedAt) marks.push({kind:'level',role,label,points:[point(e.confirmedAt,value),point(e.endAt,value)]});
    else marks.push({kind:'tag',role,points:[point(e.confirmedAt,value,label)]});
  }
  if (e.status==='invalidated') marks.push({kind:'tag',points:[point(e.endAt,e.invalidPrice,'结构失效')]});
  return marks;
}

export function renderStructureScreen(parent,screen,{mode,history,outdated,formatTime,add,addLocate,canRun,focus}) {
  if (!screen) {
    add(parent,'p',canRun?'这份旧报告尚未做证据筛选。点击「让 Agent 标注」按所选范围重新分析。':'这份旧报告尚未做证据筛选。主机或编辑设备可重新分析，原报告可在「原始理论」中查看。','agent-sample');
    return;
  }
  const {current,past,pastTotal}=screenSelection(screen,mode,history,outdated), {counts,policy}=screen;
  const panel=add(parent,'section','','agent-screen-result');
  const title=outdated?'样本已落后，需更新分析后再跟踪':screen.conflict?'样本末根上下行结构冲突，等待分歧解除':current.length?`截至样本末根，有 ${current.length} 项结构在跟踪`:
    mode==='validated'?'截至样本末根，没有通过历史筛选的跟踪结构':'截至样本末根，没有仍在跟踪的确认结构';
  add(panel,'h3',title);
  add(panel,'p',`所选范围出现 ${counts.candidates} 个候选，${counts.confirmed} 个得到收盘与佐证确认，其中 ${counts.passed} 个在确认当时通过历史检验。结构确认后触及失效位 ${counts.invalidated||0} 例。`);
  const grades={};
  for (const e of screen.confirmed) grades[e.prior.reason]=(grades[e.prior.reason]||0)+1;
  if (mode==='validated' && counts.confirmed>0 && grades.few===counts.confirmed) {
    add(panel,'p','这些结构出现时，同方向的同类历史样本全部不足门槛。可在「结构确认」中复盘它们后来的走势。');
  }
  const wait=screen.waiting.at(-1);
  if (!outdated && !current.length && wait) {
    const condition=wait.crossAt?'已越过关键位，等待另一次回测收盘守住':`等待后续收盘${wait.side===1?'上破':'下破'}`;
    add(panel,'p',`最近待观察的是${side(wait)}「${wait.title}」，${condition} ${price(wait.trigger)}。触及 ${price(wait.risk)} 时失效。`,'agent-watch');
  }
  const active=screen.confirmed.filter(e=>e.status==='tracking');
  if (!outdated && !current.length && !screen.conflict && mode==='validated' && active.length) {
    const e=active.at(-1);
    add(panel,'p',`最近一次${side(e)}结构已确认，筛除原因是${GRADE[e.prior.reason]}。当时同方向的已结束佐证样本有 ${e.prior.checked.count} 个。`);
  }
  function eventCard(container,e,isPast) {
    const card=add(container,'article','','agent-card agent-screen-card');card.dataset.status=e.status;
    const heading=add(card,'h3',side(e)+' · '+e.title);
    add(heading,'small',STATE[e.status]);
    add(card,'p',e.evidence+' '+e.support);
    add(card,'p',`结构在 ${formatTime(e.observedAt)} 这根 K 线收盘后可知，${formatTime(e.confirmedAt)} 这根收盘后得到确认。关键位 ${price(e.trigger)}，结构失效位 ${price(e.risk)}。`);
    if (e.status==='invalidated') add(card,'p',`${formatTime(e.endAt)} 这根 K 线触及失效条件，记录价 ${price(e.invalidPrice)}。`,'agent-watch');
    if (e.forward) add(card,'p',e.forward.cancelled?'次根开盘已失效或没有可计量的正价格，本次模拟观察取消。':`确认后的实际历史路径 · 按本页成本假设计量，单次净变动 ${pct(e.forward.net)}。`);
    const {checked,base,reason}=e.prior;
    add(card,'p',`确认当时 · ${GRADE[reason]}。此前佐证组 ${checked.count} 例，净均值 ${pct(checked.mean)}。仅突破组 ${base.count} 例，净均值 ${pct(base.mean)}。`,'agent-sample');
    const origin=e.points[0]?.timestamp??e.zone?.[0].timestamp??e.observedAt;
    addLocate(card,origin,e.endAt,isPast,'只看并定位此例',true,()=>focus(e.id));
  }
  if (current.length) {
    const grid=add(panel,'div','','agent-cards');
    for (const e of current) eventCard(grid,e,false);
  }
  // 只将模型文字放在相应证据可见的视图，主机判定控制图形和状态。
  if (!outdated && screen.reading && (mode==='confirmed' || current.length) && !screen.conflict) {
    const reading=add(panel,'p','','agent-reading');add(reading,'strong','模型解读');reading.append(document.createTextNode(screen.reading));
  }
  if (pastTotal && history) {
    const list=add(panel,'details','','agent-history-list');
    add(list,'summary',`历史确认与失效 · 图上 ${past.length} / ${pastTotal} 例`);
    const grid=add(list,'div','','agent-cards');
    for (const e of [...past].reverse()) eventCard(grid,e,true);
  }
  const audit=add(panel,'details','','agent-screen-audit');
  add(audit,'summary','筛除原因与待确认结构');
  if (counts.confirmed) add(audit,'p','确认时的历史检验 · '+Object.entries(grades).map(([key,n])=>GRADE[key]+' '+n+' 例').join('，')+'。');
  add(audit,'p','缠论笔和道氏高低点共用一组价格结构。波浪编号、斐波那契比例、通道边界或 POC 单独出现时只作位置参考。动能衰减需要后续收盘破位，并由突破量能或另一根 K 线回测佐证。');
  add(audit,'p',`从结构可知时起最多等待 ${policy.waitBars} 根。突破量须达此前 ${policy.volumeWindow} 根中正成交量中位数的 ${policy.volumeMultiple} 倍，至少要有 ${policy.minVolumeBars} 根有效正量。另一种佐证是后续 K 线触及关键位并收在突破方向一侧。盘中先触及结构失效位，该结构即结束。`);
  add(audit,'p',`确认前触及失效位 ${counts.broken||0} 例，突破收回 ${counts.failedBreak||0} 例，等待超期 ${counts.expired||0} 例，被较新结构替代 ${counts.replaced||0} 例，同根方向冲突 ${counts.conflict||0} 例。`);
  for (const e of [...screen.waiting].reverse()) add(audit,'p',`待确认 · ${side(e)}${e.title} · ${formatTime(e.observedAt)} · 关键位 ${price(e.trigger)} / 失效位 ${price(e.risk)}。`);
  for (const e of screen.rejected) add(audit,'p',`${STATE[e.status]} · ${side(e)}${e.title} · ${formatTime(e.endAt)} · 关键位 ${price(e.trigger)} / 失效位 ${price(e.risk)}。`);
  const review=add(panel,'details','','agent-screen-audit');
  add(review,'summary','历史检验与仅突破对照');
  add(review,'p',`按当前标的、周期及所选范围逐根复核。每次确认只看当时已走完的 ${policy.horizon} 根观察。每种形态、方向两组各至少 ${policy.minTrials} 例，佐证组前后两半的净均值均为正，且整体超过仅突破组，才进入历史筛选。`);
  add(review,'p',`下一根开盘开始观察，最多 ${policy.horizon} 根，先触失效位则提前结束。每边手续费 ${policy.feeBps} 基点、滑点 ${policy.slippageBps} 基点，两组各自剔除重叠观察。净均值按单次价格变动计，未计资金费与借贷费。`);
  const table=add(review,'div','','agent-metrics');
  for (const rule of screen.rules) {
    const row=add(table,'div','','agent-metric');
    add(row,'strong',side(rule)+' '+rule.title);
    add(row,'span',GRADE[rule.reason]);
    add(row,'p',`佐证 ${rule.checked.count} 例 · ${pct(rule.checked.mean)}　仅突破 ${rule.base.count} 例 · ${pct(rule.base.mean)}`);
    if (rule.checked.count || rule.checked.cancelled) add(row,'p',`前半 ${pct(rule.checked.first)} / 后半 ${pct(rule.checked.recent)} · 盈利 ${rule.checked.wins} / 亏损 ${rule.checked.losses} · 触及失效位 ${rule.checked.stops} · 入场观察取消 ${rule.checked.cancelled}`);
    if (rule.forward) add(row,'p',`当时通过历史门槛、随后走完的观察 ${rule.forward.count} 例 · 净均值 ${pct(rule.forward.mean)} · 亏损 ${rule.forward.losses} 例`);
  }
}
