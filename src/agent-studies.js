import { captureStudyWindow, studyRequestKey, studyScope, DEFAULT_STUDY_BARS, LEGACY_STUDY_BARS, MIN_STUDY_BARS, MAX_STUDY_BARS, SCREENING_VERSION } from './agent-study-range.js';
import { renderStructureScreen, screenMarks, screenSelection } from './structure-screen.js';
import { pointsSpan, collapsedDotFigure, thinRectBorderFigures, clipSegmentToBounds } from './drawing-labels.js';

const COLORS={chan:'#46a5df',wyckoff:'#db963a',wave:'#aa88ed',smc:'#34d399',trend:'#1ba38c',levels:'#1ba38c',dow:'#dd9783',fib:'#cbad62',double:'#df78a0',regression:'#729cec',profile:'#56bdb4',confluence:'#d4a94e'};
const DECISION_COLORS={
  call_wall:'#ef5350',resistance:'#ef5350',supply:'#ef5350',invalidation:'#f43f5e',risk:'#f43f5e',stop:'#ef5350',
  put_wall:'#26a69a',support:'#26a69a',demand:'#26a69a',target:'#26a69a',entry:'#38bdf8',
  gex_flip:'#f59e0b',gamma_flip:'#f59e0b',equilibrium:'#f59e0b',pivot:'#f59e0b',
  max_pain:'#a855f7',research_target:'#a855f7',fair_value:'#a855f7',
};
const GROUP='agent-studies';
export const PORTFOLIO_TA_GROUP='portfolio-ta';
export const DECISION_LEVELS_GROUP='decision-levels';

// Pure helper: nudge colliding label boxes vertically so multi-layer tags never pile on top of each other.
export function avoidLabelCollisions(boxes,minGap=3) {
  const placed=[];
  return boxes.map(box=>{
    const w=Math.max(24,Number(box.width)||44);
    const h=Math.max(12,Number(box.height)||16);
    const x=Number(box.x)||0;
    let y=Number(box.y)||0;
    const dir=box.below?1:-1;
    const overlaps=cy=>placed.some(p=>Math.abs(x-p.x)<(w+p.w)/2+minGap && Math.abs(cy-p.y)<(h+p.h)/2+minGap);
    if (overlaps(y)) {
      const step=h+minGap;
      for (let k=1;k<=10;k++) {
        const primary=y+dir*k*step;
        if (!overlaps(primary)) { y=primary; break; }
        const alt=y-dir*k*step;
        if (!overlaps(alt)) { y=alt; break; }
      }
    }
    const settled={...box,x,y,w,h};
    placed.push(settled);
    return settled;
  });
}

function estimateLabelWidth(value) {
  let units=0;
  for (const ch of String(value||'')) units+=ch.charCodeAt(0)>255?10.5:6.2;
  return Math.max(26,Math.ceil(units+10));
}

export function registerAgentStudyOverlay(register) {
  let passAt=0;
  let passSeen=new Set();
  let passBoxes=[];
  function beginPass(overlayId) {
    const now=typeof performance!=='undefined'?performance.now():Date.now();
    if (now-passAt>12 || (overlayId && passSeen.has(overlayId))) {
      passSeen=new Set();
      passBoxes=[];
    }
    passAt=now;
    if (overlayId) passSeen.add(overlayId);
  }
  function placeText(x,y,value,color,below=false,minGap=3) {
    const w=estimateLabelWidth(value), h=16;
    const centerY=below?y+h/2:y-h/2;
    const dir=below?1:-1;
    let cy=centerY;
    const overlaps=testY=>passBoxes.some(p=>Math.abs(x-p.x)<(w+p.w)/2+minGap && Math.abs(testY-p.y)<(h+p.h)/2+minGap);
    if (overlaps(cy)) {
      const step=h+minGap;
      for (let k=1;k<=8;k++) {
        if (!overlaps(centerY+dir*k*step)) { cy=centerY+dir*k*step; break; }
        if (!overlaps(centerY-dir*k*step)) { cy=centerY-dir*k*step; break; }
      }
    }
    passBoxes.push({x,y:cy,w,h});
    const finalY=below?cy-h/2:cy+h/2;
    return {type:'text',attrs:{x,y:finalY,text:value,align:'center',baseline:below?'top':'bottom'},
      styles:{color:'#fff',size:10,backgroundColor:'#273043',borderColor:color,borderSize:1,borderRadius:3,paddingLeft:3,paddingRight:3},ignoreEvent:true};
  }
  register({name:'agentStructure',totalStep:1,needDefaultPointFigure:false,needDefaultXAxisFigure:false,needDefaultYAxisFigure:false,
    createPointFigures:({coordinates,overlay,bounding})=>{
      const {mark,color:baseColor,historical}=overlay.extendData, [a,b]=coordinates;
      if (!a) return [];
      const color=mark?.color||baseColor||'#d4a94e';
      const width=bounding?.width??Infinity;
      if (coordinates.every(p=>p.x< -40) || coordinates.every(p=>p.x>width+40)) return [];
      beginPass(overlay?.id);
      const stroke=historical?color+'99':color;
      const labelX=b?(Math.max(0,Math.min(a.x,b.x))+Math.min(width,Math.max(a.x,b.x)))/2:a.x;
      const text=(x,y,value,below=false)=>placeText(x,y,value,color,below);
      if (mark.kind==='zone' && b) {
        const x=Math.min(a.x,b.x), y=Math.min(a.y,b.y), w=Math.abs(b.x-a.x), h=Math.abs(b.y-a.y);
        const figures=[
          {type:'rect',attrs:{x,y,width:w,height:h},styles:{style:'stroke_fill',color:color+(historical?'0c':'18'),borderColor:stroke,borderSize:1},ignoreEvent:true},
          ...thinRectBorderFigures(x,y,w,h,{color:stroke,size:1}),
        ];
        if (mark.label) figures.push(text(labelX,y-2,mark.label));
        return figures;
      }
      if ((mark.kind==='marker' || mark.kind==='tag') && coordinates.length===1) {
        const label=mark.points?.[0]?.text||mark.label||'';
        const below=Boolean(mark.below) || label.startsWith('Spring') || /^(?:1B|2B|3B|SSL|EQL|HL|LL|SC|ST|LPS)/i.test(label);
        const figures=[{type:'circle',attrs:{x:a.x,y:a.y,r:historical?2.5:3.2},styles:{style:'stroke_fill',color,borderColor:'#0b0f17',borderSize:1},ignoreEvent:true}];
        if (label) figures.push(text(a.x,a.y+(below?6:-6),label,below));
        return figures;
      }
      const lineCoords=coordinates.length===2&&Number.isFinite(bounding?.width)&&Number.isFinite(bounding?.height)&&(Math.abs(a.x)>2000||Math.abs(b.x)>2000||Math.abs(a.y)>2000||Math.abs(b.y)>2000)
        ?(clipSegmentToBounds(a,b,bounding,200)||coordinates):coordinates;
      const strokeSize=historical?1:1.5;
      const figures=b?[{type:'line',attrs:{coordinates:lineCoords},styles:{color:stroke,size:strokeSize,style:mark.dashed||mark.kind==='level'?'dashed':'solid',dashedValue:[5,3]},ignoreEvent:true}]:[];
      if (b) {
        const span=pointsSpan(lineCoords);
        if (span && span.width<2 && span.height<2) figures.push(collapsedDotFigure(span.cx,span.cy,stroke,strokeSize));
      }
      if (mark.label && b) figures.push(text(labelX,a.y+(b.y-a.y)*(b.x===a.x?0:(labelX-a.x)/(b.x-a.x))-3,mark.label));
      let lastLabel=-Infinity;
      coordinates.forEach((p,i)=>{
        const label=mark.points[i]?.text;
        if (!label || p.x< -35 || p.x>width+35 || (historical && p.x-lastLabel<32)) return;
        lastLabel=p.x;
        const other=coordinates[i?i-1:1];
        const below=other?p.y>other.y:label.startsWith('Spring');
        figures.push(text(p.x,p.y+(below?5:-5),label,below));
      });
      return figures;
    }});
}

function normalizeMark(mark,fallbackLayer='all') {
  if (!mark || !Array.isArray(mark.points) || !mark.points.length) return null;
  const pts=mark.points.filter(p=>p && Number.isFinite(p.timestamp) && Number.isFinite(p.value));
  if (!pts.length) return null;
  const kind=mark.kind==='segment'?'path':mark.kind;
  return {...mark,kind,points:pts,layer:mark.layer||fallbackLayer};
}

export function drawPortfolioOverlay(chart,marks,{groupId=PORTFOLIO_TA_GROUP,layer='all',enabled=true}={}) {
  if (!chart) return 0;
  chart.removeOverlay({groupId});
  if (!enabled || !Array.isArray(marks) || !marks.length) return 0;
  let count=0;
  for (const raw of marks.slice(0,48)) {
    const mark=normalizeMark(raw,layer);
    if (!mark) continue;
    const color=mark.color||COLORS[mark.layer]||COLORS[layer]||'#d4a94e';
    chart.createOverlay({
      id:`${groupId}-${count}`,
      groupId,
      name:'agentStructure',
      lock:true,
      points:mark.points.map(({timestamp,value})=>({timestamp,value})),
      extendData:{mark,color,historical:Boolean(mark.historical)},
    });
    count++;
  }
  return count;
}

export function clearDecisionLevels(chart,groupId=DECISION_LEVELS_GROUP) {
  chart?.removeOverlay?.({groupId});
}

export function drawDecisionLevels(chart,levels,enabled=true,groupId=DECISION_LEVELS_GROUP) {
  if (!chart) return 0;
  chart.removeOverlay({groupId});
  if (!enabled || !Array.isArray(levels) || !levels.length) return 0;
  const bars=chart.getDataList?.()||[];
  const last=bars.at(-1);
  if (!last || !Number.isFinite(last.timestamp)) return 0;
  const anchorBar=bars[Math.max(0,bars.length-40)]||last;
  let count=0;
  for (const item of levels.slice(0,24)) {
    const val=Number(item?.price??item?.value);
    if (!Number.isFinite(val) || val<=0) continue;
    const roleKey=String(item.role||item.kind||item.type||'').toLowerCase().replace(/[\s-]+/g,'_');
    const color=item.color||DECISION_COLORS[roleKey]||'#38bdf8';
    const labelText=String(item.label||item.name||roleKey||'关键位');
    const formattedPrice=Number(val.toPrecision(6)).toString();
    const textLabel=labelText.includes(formattedPrice)?labelText:`${labelText} ${formattedPrice}`;
    const fromTs=Number.isFinite(item.fromTimestamp)?item.fromTimestamp:anchorBar.timestamp;
    const toTs=Number.isFinite(item.toTimestamp)?item.toTimestamp:last.timestamp;
    const mark={
      kind:'level',
      dashed:item.dashed!==false,
      label:textLabel,
      color,
      points:[{timestamp:fromTs,value:val},{timestamp:toTs===fromTs?fromTs+1:toTs,value:val}],
    };
    chart.createOverlay({
      id:`${groupId}-${count}`,
      groupId,
      name:'agentStructure',
      lock:true,
      points:mark.points,
      extendData:{mark,color,historical:false},
    });
    count++;
  }
  return count;
}

export function drawStudy(chart,report,method,showHistory=true,outdated=false,focusId=null) {
  if (!chart) return;
  chart.removeOverlay({groupId:GROUP});
  function draw(id,mark,color,historical) {
    const normalized=normalizeMark(mark);
    if (!normalized) return;
    chart.createOverlay({id:'agent-study-'+id,groupId:GROUP,name:'agentStructure',lock:true,
      points:normalized.points.map(({timestamp,value})=>({timestamp,value})),extendData:{mark:normalized,color:normalized.color||color,historical}});
  }
  if (method==='validated' || method==='confirmed') {
    const {current,past}=screenSelection(report?.screening,method,showHistory,outdated);
    const selected=[...past,...current];
    for (const e of selected.filter(e=>!focusId || e.id===focusId)) screenMarks(e).forEach((mark,i)=>{
      const risk=mark.role==='risk' || mark.points[0]?.text==='结构失效';
      draw(`screen-${e.id}-${i}`,mark,risk?'#d67980':e.side===1?'#36b8a0':'#db963a',e.status!=='tracking');
    });
    return;
  }
  for (const study of report?.methods||[]) {
    if (method instanceof Set ? !method.has(study.id) : method!=='all' && method!==study.id) continue;
    const seen=new Set(study.marks.map(m=>JSON.stringify(m)));
    if (showHistory) (study.history||[]).forEach((part,n)=>part.marks.forEach((mark,i)=>{
      const signature=JSON.stringify(mark);
      if (!seen.has(signature)) { seen.add(signature);draw(`${study.id}-past-${n}-${i}`,mark,COLORS[study.id],true); }
    }));
    study.marks.forEach((mark,i)=>draw(`${study.id}-${i}`,mark,COLORS[study.id],false));
  }
}

export function mountAgentStudies({root,api,context,getChart,locateTime,storage,formatTime}) {
  const el=id=>root.querySelector('#agent-'+id), choices=[...el('methods').querySelectorAll('[data-study]')];
  const ids=choices.map(b=>b.dataset.study).filter(id=>id!=='all');
  let method=storage.getItem('chartbridge-agent-method')||'chan';
  if (!choices.some(b=>b.dataset.study===method)) method='chan';
  const visible=el('visible'), follow=el('follow'), button=el('run'), settings=el('settings');
  const history=el('history'), multi=el('multi'), mode=el('range'), custom=el('custom'), savedSelect=el('windows');
  const screenMode=el('screen-mode');
  screenMode.value=storage.getItem('chartbridge-agent-screen-mode')||'validated';
  if (!screenMode.value) screenMode.value='validated';
  function storedJson(name) { try {return JSON.parse(storage.getItem('chartbridge-agent-'+name));} catch {return null;} }
  const savedLayers=storedJson('layers');
  let layers=new Set(Array.isArray(savedLayers)?savedLayers.filter(id=>ids.includes(id)):method==='all'?ids:[method]);
  multi.checked=storage.getItem('chartbridge-agent-multi')==='1';
  history.checked=storage.getItem('chartbridge-agent-history')!=='0';
  mode.value=storage.getItem('chartbridge-agent-range')||String(DEFAULT_STUDY_BARS);
  if (!mode.value) mode.value=String(DEFAULT_STUDY_BARS);
  custom.value=storage.getItem('chartbridge-agent-custom')||'1000';
  let frozen=storedJson('window'), activePair='', range=null, windows=[], wasReady=false, locating=0;
  visible.checked=storage.getItem('chartbridge-agent-visible')!=='0';
  follow.checked=storage.getItem('chartbridge-agent-follow')==='1';
  let status=null, report=null, key=null, loadedKey=null, lastFollow='', message='', loading=0,outdated=false,focusId=null;
  const pending=new Set();

  function isSelected(id) { return multi.checked?layers.has(id):method==='all'||method===id; }
  function selected() { return (report?.methods||[]).filter(s=>isSelected(s.id)); }
  function paint() {
    const view=screenMode.value==='theory'?(multi.checked?layers:method):screenMode.value;
    if (focusId) {
      const chosen=screenSelection(report?.screening,screenMode.value,history.checked,outdated);
      if (![...chosen.current,...chosen.past].some(e=>e.id===focusId)) focusId=null;
    }
    el('clear-focus').hidden=!focusId;
    drawStudy(getChart(),visible.checked && key?report:null,view,history.checked,outdated,focusId);
  }
  function rememberWindow(r) {
    const {symbol,interval}=context();
    frozen={symbol,interval,range:r};
    storage.setItem('chartbridge-agent-window',JSON.stringify(frozen));
  }
  function capture() { rememberWindow(captureStudyWindow(getChart(),context().closedThrough)); }
  function selection(ctx) {
    if (mode.value==='view') {
      if (frozen?.symbol!==ctx.symbol || frozen.interval!==ctx.interval) capture();
      return frozen?.range||null;
    }
    const n=mode.value==='custom'?custom.valueAsNumber:Number(mode.value);
    return Number.isInteger(n) && n>=MIN_STUDY_BARS && n<=MAX_STUDY_BARS ? {lookback:n} : null;
  }
  const span=r=>formatTime(r.from)+' – '+formatTime(r.to);
  function updateWindows(items) {
    windows=items||[];
    savedSelect.replaceChildren(new Option('选择已分析的时段',''),...windows.map(r=>new Option(span(r)+' · '+r.lookback+' 根',studyScope(r))));
    el('windows-wrap').hidden=!windows.length;
  }
  function add(parent,tag,value,className) {
    const node=document.createElement(tag);node.textContent=value;
    if (className) node.className=className;
    parent.append(node);
    return node;
  }
  function render() {
    const ctx=context(), busy=pending.has(key);
    el('context').textContent=ctx.symbol+' · '+ctx.interval;
    const theories=screenMode.value==='theory';
    el('methods').hidden=!theories;el('multi-wrap').hidden=!theories;
    choices.forEach(b=>{
      const id=b.dataset.study;
      const pressed=multi.checked?(id==='all'?layers.size===ids.length:layers.has(id)):id===method;
      b.setAttribute('aria-pressed',String(pressed));
    });
    el('custom-wrap').hidden=mode.value!=='custom';el('capture').hidden=mode.value!=='view';
    el('locate-window').hidden=mode.value!=='view' || !range;
    el('windows-wrap').hidden=!windows.length || !ctx.ready || Boolean(ctx.blocked);
    el('range-note').textContent=mode.value==='view'?(range?`已锁定 ${span(range)} · ${range.lookback} 根（北京时间）`:'请缩放到可见 12 至 5000 根已收盘 K 线，再重取视窗。'):mode.value==='custom'?'可选 12 至 5000 根':'';
    button.disabled=!key || !status?.configured || !status?.canRun || busy;
    follow.disabled=!status?.canRun || !status?.configured || mode.value==='view';
    button.textContent=busy?'正在分析…':'让 Agent 标注';
    el('hint').textContent=ctx.blocked || (busy?'正在通过主机网关分析当前周期…':message) ||
      (!status?.configured?'请在主机配置模型网关。':!status.canRun?'当前设备可查看标注。发起分析需要主机所有者身份或图桥编辑凭据。':!report && key?'点击「让 Agent 标注」，筛选当前范围的交易结构。':'');
    const output=el('report');output.replaceChildren();
    if (!report || !key) return;
    const s=report.sample;
    const notes=[s.assumedClosed?`${s.assumedClosed} 根按历史顺序推定收盘`:'',s.cache==='stale'?'使用历史缓存':'',s.tailCurrent===false?'行情末端滞后':'',s.delayMinutes>0?`行情延迟 ${s.delayMinutes} 分钟`:'',s.gaps?`行情有 ${s.gaps} 处缺口`:''].filter(Boolean);
    const requested=s.requested??report.range?.lookback??LEGACY_STUDY_BARS;
    add(output,'p',`请求 ${requested} 根 · 实际 ${s.bars} 根 · ${span(s)}（北京时间） · ${s.source}${s.partial?' · '+s.partial:''}${notes.length?' · '+notes.join(' · '):''}`,'agent-sample');
    if (!theories) renderStructureScreen(output,report.screening,{mode:screenMode.value,history:history.checked,outdated,formatTime,add,addLocate,canRun:status?.canRun,
      focus:id=>{focusId=id;paint();}});
    else renderTheories(output);
    const meta=add(output,'details','','agent-meta');
    add(meta,'summary','样本与模型');
    add(meta,'p',`样本起点 ${formatTime(s.from)} · 生成时间 ${formatTime(report.computedAt)}（北京时间）`);
    addLocate(meta,s.from,s.to,false,'定位样本起点');
    if (s.sourceSymbol) add(meta,'p',`行情源代码 ${s.sourceSymbol}`);
    add(meta,'p',`请求路线 ${report.requestedModel} · 网关回执 ${report.model||'未返回模型名'}`);
  }
  function renderTheories(output) {
    if (report.methods.length<ids.length) add(output,'p',`此历史报告含 ${report.methods.length} 种分析。点击「让 Agent 标注」可补齐新图层。`,'agent-sample');
    if (multi.checked && !layers.size) add(output,'p','点选上方的方法，组合要查看的图层。','agent-sample');
    const grid=add(output,'div','','agent-cards');
    for (const s of selected()) {
      const card=add(grid,'article','','agent-card');card.dataset.method=s.id;
      card.style.borderColor=COLORS[s.id];
      const heading=add(card,'h3',s.title);add(heading,'small',s.state);
      add(card,'p',s.evidence);
      const note=add(card,'p','','agent-reading');add(note,'strong','模型解读');note.append(document.createTextNode(s.explanation));
      const watch=add(card,'p','','agent-watch');add(watch,'strong','复核条件');watch.append(document.createTextNode(s.watch));
      if (s.history?.length) {
        const list=add(card,'details','','agent-history-list');
        add(list,'summary',`历史结构 · ${s.history.length} 段`);
        for (const part of [...s.history].reverse()) {
          const row=add(list,'div','','agent-past');
          add(row,'strong',part.state);
          add(row,'span',span(part));
          const times=part.marks.flatMap(mark=>mark.points.map(p=>p.timestamp));
          addLocate(row,Math.min(...times),Math.max(...times),true);
          add(row,'p',part.evidence);add(row,'p',part.watch,'agent-watch');
        }
      }
    }
  }
  async function position(from,to) {
    const original=key,id=++locating;
    try {
      const note=await locateTime(from,to,()=>key===original && id===locating);
      if (key===original && id===locating) { message=note||'';if (!pending.has(key)) el('hint').textContent=message; }
    }
    catch (err) { if (key===original && id===locating) { message=err.message;el('hint').textContent=message; } }
  }
  function addLocate(parent,from,to,isPast,label='图上定位',fit=isPast,onLocate) {
    const b=add(parent,'button',label);
    b.type='button';
    b.onclick=async ()=>{
      b.disabled=true;b.textContent='定位中…';
      try {
        if (isPast && !history.checked) { history.checked=true;history.onchange(); }
        if (!visible.checked) { visible.checked=true;visible.onchange(); }
        onLocate?.();
        await position(from,fit?to:from);
      }
      finally { b.disabled=false;b.textContent=label; }
    };
  }
  function outOfDate() {
    return Boolean(report && range && range.from===undefined && (context().closedThrough>report.sample.to || report.sample.tailCurrent===false));
  }
  function marketChanged() {
    const next=outOfDate();
    if (outdated===next) return;
    outdated=next;
    if (screenMode.value!=='theory') {paint();render();}
  }
  function accept(incoming) {
    if (incoming && key===studyRequestKey({symbol:incoming.symbol,interval:incoming.interval,...incoming.range}) && (!report || incoming.computedAt>=report.computedAt)) {
      report=incoming;outdated=outOfDate();
      paint();
    }
  }
  async function refresh() {
    if (!context().ready || context().blocked) return;
    const requestKey=key, id=++loading, {symbol,interval}=context();
    try {
      const {report:incoming,windows:saved}=await api('/api/agent/studies?'+new URLSearchParams({symbol,interval,...(range||{lookback:LEGACY_STUDY_BARS})}));
      if (id!==loading || key!==requestKey) return;
      updateWindows(saved);loadedKey=key;accept(incoming);
    } catch(error) { if (id===loading && key===requestKey) message='共享标注读取失败，'+error.message; }
    if (id===loading && key===requestKey) { render();maybeFollow(); }
  }
  function chartChanged(manual=false) {
    const ctx=context(), pair=ctx.symbol+'|'+ctx.interval, pairChanged=activePair!==pair;
    const ready=ctx.ready && !ctx.blocked, readyChanged=ready!==wasReady;
    wasReady=ready;
    range=ready?selection(ctx):null;
    const next=range?studyRequestKey({...ctx,...range}):null;
    if (pairChanged) { activePair=pair;updateWindows([]); }
    if (manual && next) lastFollow=next+'|'+ctx.closedThrough;
    if (next!==key || pairChanged || readyChanged) {
      key=next;loadedKey=null;report=null;outdated=false;focusId=null;message='';loading++;paint();void refresh();
    }
    render();
  }
  async function loadStatus() {
    try {
      status=await api('/api/agent/status');
      el('key-state').textContent=`${status.gateway} · ${status.model}`;
      settings.hidden=!status.canConfigure;
      if (status.canConfigure && !settings.open) {
        el('base').value=status.baseUrl;el('model').value=status.model;
        el('models').replaceChildren(...status.models.map(model=>new Option(model,model)));
      }
    } catch(error) { status=null;settings.hidden=true;el('key-state').textContent='网关状态暂不可用';message=error.message; }
    render();maybeFollow();
  }
  for (const choice of choices) choice.onclick=()=>{
    const id=choice.dataset.study;
    if (multi.checked) {
      if (id==='all') layers=layers.size===ids.length?new Set():new Set(ids);
      else if (layers.has(id)) layers.delete(id);else layers.add(id);
      storage.setItem('chartbridge-agent-layers',JSON.stringify([...layers]));
    } else { method=id;storage.setItem('chartbridge-agent-method',method); }
    paint();render();
  };
  multi.onchange=()=>{
    storage.setItem('chartbridge-agent-multi',multi.checked?'1':'0');
    if (multi.checked && !storedJson('layers')) layers=new Set(method==='all'?ids:[method]);
    paint();render();
  };
  screenMode.onchange=()=>{focusId=null;storage.setItem('chartbridge-agent-screen-mode',screenMode.value);paint();render();};
  el('clear-focus').onclick=()=>{focusId=null;paint();};
  history.onchange=()=>{storage.setItem('chartbridge-agent-history',history.checked?'1':'0');paint();if(screenMode.value!=='theory')render();};
  mode.onchange=()=>{
    storage.setItem('chartbridge-agent-range',mode.value);
    if (mode.value==='view') capture();
    chartChanged(true);
  };
  custom.oninput=()=>{
    if (custom.value && custom.validity.valid) storage.setItem('chartbridge-agent-custom',custom.value);
    chartChanged(true);
  };
  el('capture').onclick=()=>{capture();chartChanged(true);};
  el('locate-window').onclick=()=>{if (range?.from) void position(range.from,range.to);};
  savedSelect.onchange=()=>{
    const picked=windows.find(r=>studyScope(r)===savedSelect.value);
    if (!picked) return;
    rememberWindow(picked);mode.value='view';storage.setItem('chartbridge-agent-range','view');
    savedSelect.value='';chartChanged(true);void position(picked.from,picked.to);
  };
  visible.onchange=()=>{storage.setItem('chartbridge-agent-visible',visible.checked?'1':'0');paint();};
  follow.onchange=()=>{
    storage.setItem('chartbridge-agent-follow',follow.checked?'1':'0');lastFollow='';maybeFollow();
  };
  function maybeFollow() {
    if (!follow.checked || mode.value==='view' || !key || loadedKey!==key || !status?.canRun || !status.configured || pending.has(key)) return;
    const through=context().closedThrough, stamp=key+'|'+through;
    if (!through || lastFollow===stamp || (report && report.sample.to>=through && (screenMode.value==='theory' || report.screening?.version>=SCREENING_VERSION))) return;
    lastFollow=stamp;
    void analyze();
  }
  async function analyze() {
    if (!key || !status?.canRun || !status.configured || pending.has(key)) return;
    const requestKey=key, {symbol,interval}=context();
    pending.add(requestKey);message='';render();
    try {
      const {report:incoming}=await api('/api/agent/studies',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({symbol,interval,...range})});
      accept(incoming);
      if (key===requestKey && incoming.range?.from) updateWindows([incoming.range,...windows.filter(r=>studyScope(r)!==studyScope(incoming.range))].slice(0,12));
    } catch(error) { if (key===requestKey) message='分析未完成。'+error.message; }
    finally { pending.delete(requestKey);render(); }
  }
  button.onclick=analyze;
  el('form').onsubmit=async event=>{
    event.preventDefault();
    const submit=event.submitter||el('form').querySelector('button'), typed=el('key').value.trim();
    submit.disabled=true;
    try {
      await api('/api/agent/config',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({baseUrl:el('base').value.trim(),model:el('model').value.trim(),...(typed?{apiKey:typed}:{})})});
      el('key').value='';settings.open=false;message='主机网关已保存。';await loadStatus();
    } catch(error) { message=error.message;render(); }
    finally { submit.disabled=false; }
  };
  function remoteChange(event) {
    if (!event || (event.symbol+'|'+event.interval===activePair && event.computedAt!==report?.computedAt && (event.range?.from || key===studyRequestKey({symbol:event.symbol,interval:event.interval,...event.range})))) void refresh();
  }
  function transferLevels() {
    if (!report || !key || report.symbol!==context().symbol || report.interval!==context().interval) return [];
    const study=report.methods.find(method=>method.id==='levels');
    const marks=[...(study?.marks||[]),...(study?.history||[]).flatMap(part=>part.marks||[])];
    return marks.filter(mark=>mark.kind==='level' && mark.points[0]).map(mark=>{
      const p=mark.points[0];
      return {id:'study-'+p.timestamp+'-'+p.value,price:p.value,timestamp:p.timestamp,kind:'study'};
    });
  }
  return {chartChanged,loadStatus,remoteChange,marketChanged,transferLevels};
}
