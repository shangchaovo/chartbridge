import {icon} from './icons.js';
import {bindPortfolioPosition} from './portfolio-panel-position.js';
import {FRESH_MS, MAX_AGE_MS, portfolioSnapshot} from './portfolio-snapshot.js';
import {buildPortfolioTechnicals} from './portfolio-technicals.js';
import {PORTFOLIO_METHODS,PORTFOLIO_METHOD_SHORT,heldPositionKey,autoAnalysisEvent,autoRequestId,chartAnalysisPayload,portfolioChartJobs} from './portfolio-analysis.js';
import {drawPortfolioOverlay,PORTFOLIO_TA_GROUP} from './agent-studies.js';
export {portfolioSnapshot} from './portfolio-snapshot.js';

const money = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2,minimumFractionDigits:2});
const amount = value => value==null || !Number.isFinite(Number(value)) ? '—' : money.format(Number(value));
const time = ms => ms ? new Date(ms).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}) : '未知';
const shortTime = ms => ms ? new Date(ms).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}) : '';
const labels={loading:'正在连接',live:'已同步',stale:'上次快照',offline:'重连中',unknown:'待确认',restricted:'访问受限',verifying:'验证中',unmapped:'仅图表',replay:'回放中'};
const text = (tag,content,cls='') => {const n=document.createElement(tag);n.textContent=content;if(cls)n.className=cls;return n;};

const BIAS_LABELS={bullish:'偏多',bearish:'偏空',neutral:'震荡',mixed:'分歧',range:'震荡'};
const AUDIT_LABELS={healthy:'结构合理',warning:'需关注',risk:'风险暴露'};

export function portfolioSymbol(value) {
  const raw = String(value || '').toUpperCase();
  const futures = raw.startsWith('BINANCE:');
  if (raw.includes(':') && !futures) return null;
  const symbol = raw.replace(/^BINANCE:/, '').replace(/\.P$/, '');
  if (!/^[A-Z0-9]+(?:USDT|USDC|USD1)(?:_\d{6})?$/.test(symbol)) return null;
  return { symbol, market:futures?'futures':'spot' };
}

export function portfolioModelSummary(model,cached=false){
  const successful=['已连接','已切换备用'].includes(model?.status);
  // Older snapshots only recorded the model ID for a successful call in "model".
  const actual=model?.active_model || (successful && !Object.hasOwn(model,'active_model')?model.model:null);
  const fallback=!!actual && model?.fallback===true;
  let status=({'已连接':'上次调用成功','账户受限':'访问受限','模型权限受限':'访问受限','需要检查授权':'授权待检查'})[model?.status]||model?.status||'状态待确认';
  if(successful && fallback)status=cached?'上次使用备用':'备用已接管';
  const last=actual?(fallback?'最近成功 · 备用 · ':'最近成功 · ')+actual:'';
  return {status,last,fallback};
}

function formatCooldown(retryAtSecOrMs, now = Date.now()) {
  if (!Number.isFinite(retryAtSecOrMs) || retryAtSecOrMs <= 0) return '';
  const targetMs = retryAtSecOrMs < 1e12 ? retryAtSecOrMs * 1000 : retryAtSecOrMs;
  const remSec = Math.ceil((targetMs - now) / 1000);
  if (remSec <= 0) return '已可重试';
  if (remSec < 60) return `${remSec}s 后重试`;
  if (remSec < 3600) return `${Math.floor(remSec / 60)}m ${remSec % 60}s 后重试`;
  const hours = Math.floor(remSec / 3600);
  const mins = Math.floor((remSec % 3600) / 60);
  return `${hours}h ${mins}m 后重试`;
}

function classifyModelTone(statusText, fallback = false) {
  const s = String(statusText || '');
  if (fallback) return 'fallback';
  if (['已连接', '上次调用成功'].includes(s)) return 'ok';
  if (['网关授权失败', '模型额度不足', '访问受限', '账户受限', '模型权限受限', '模型不可用', '模型回执不匹配', '需要检查授权', '授权待检查'].includes(s)) return 'error';
  if (['等待重试', '模型限流', '网关暂不可用', '正在尝试备用模型'].includes(s)) return 'warn';
  return 'idle';
}

export function portfolioModelDiagnostics(model, cached = false, now = Date.now()) {
  const summary = portfolioModelSummary(model, cached);
  const tone = classifyModelTone(model?.status || summary.status, summary.fallback);
  const gatewayRetry = Number(model?.gateway_retry_at) || 0;
  const rawRoutes = model?.routes && typeof model.routes === 'object' ? Object.entries(model.routes) : [];
  const routes = rawRoutes.map(([name, info]) => {
    const rStatus = info?.status || '尚未调用';
    const rActive = Boolean(model?.active_model && model.active_model === name);
    const rTone = classifyModelTone(rStatus, rActive && summary.fallback);
    const retryText = formatCooldown(info?.retry_at, now);
    return {
      name,
      status: rStatus,
      error: info?.error || '',
      retryText,
      tone: rTone,
      active: rActive,
    };
  });
  const soonestRoute = rawRoutes.map(([, info]) => Number(info?.retry_at) || 0).filter(v => v > 0).sort((a, b) => a - b)[0] || 0;
  const effectiveRetry = Math.max(gatewayRetry, soonestRoute);
  return {
    tone,
    status: summary.status,
    last: summary.last,
    fallback: summary.fallback,
    error: model?.error || '',
    failedModel: tone === 'error' || tone === 'warn' ? (model?.model || '') : '',
    retryText: formatCooldown(effectiveRetry, now),
    routes,
  };
}

export function portfolioAnswerModel(answer){
  if(!answer?.text || !answer.model)return '';
  return '回答模型 · '+answer.model+(answer.fallback===true?'（备用）':'');
}

export function analysisInputFingerprint(input = {}, activeMethod = 'all') {
  const bars = Array.isArray(input?.bars) ? input.bars : [];
  const len = bars.length;
  const first = len ? bars[0] : null;
  const prev = len > 1 ? bars[len - 2] : null;
  const last = len ? bars[len - 1] : null;
  const barSig = b => (b
    ? `${b.timestamp}:${b.open}:${b.high}:${b.low}:${b.close}:${b.volume ?? ''}:${b.closed ?? ''}:${b.receivedAt ?? ''}`
    : '');
  const drawings = Array.isArray(input?.drawings) ? input.drawings : [];
  let drawSig = String(drawings.length);
  for (let i = 0; i < drawings.length; i++) {
    const d = drawings[i];
    if (!d) continue;
    const pts = Array.isArray(d.points) ? d.points : [];
    const p0 = pts[0];
    const pLast = pts[pts.length - 1];
    drawSig += `|${d.id || ''}:${d.name || ''}:${d.visible !== false ? 1 : 0}:${pts.length}:${p0?.timestamp ?? ''}:${p0?.value ?? ''}:${pLast?.timestamp ?? ''}:${pLast?.value ?? ''}`;
  }
  const meta = input?.meta || {};
  return [
    activeMethod,
    input?.symbol || '',
    input?.interval || '',
    input?.replay ? 1 : 0,
    input?.precision ?? '',
    meta.providerName || meta.provider || '',
    meta.historyGap ? 1 : 0,
    meta.gapCount || 0,
    len,
    first?.timestamp ?? '',
    barSig(prev),
    barSig(last),
    drawSig,
  ].join('#');
}

const EQN_CHANNEL_LABELS = {
  main:'快讯', tradfi:'财经', tfmoves:'美股异动', binance:'币安公告', korea:'韩所',
  tier2:'二线所', tier3:'三线所', alpha:'Alpha', hl:'Hyperliquid', earn:'理财',
  pricechange:'价格异动', major:'加密大行情', oi:'OI异动', cz:'CZ/何一', elon:'马斯克',
};

function relativeNewsAge(ms, now = Date.now()) {
  const sec = Math.max(0, Math.floor((now - ms) / 1000));
  if (sec < 30) return '刚刚';
  if (sec < 60) return `${sec}s 前`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m 前`;
  return `${Math.floor(sec / 3600)}h 前`;
}

export function pickFreshEquationHeadline(items, now = Date.now(), maxAgeMs = 6 * 3600_000) {
  if (!Array.isArray(items) || !items.length) return null;
  const fresh = items
    .filter(item => item && Number.isFinite(item.publishedAt) && item.publishedAt > 0 && now - item.publishedAt <= maxAgeMs && item.publishedAt <= now + 60_000)
    .sort((a, b) => b.publishedAt - a.publishedAt);
  const top = fresh[0];
  if (!top) return null;
  const title = String(top.titleZh || top.title || top.titleEn || '').trim();
  if (!title) return null;
  const ch = top.primaryChannel || (Array.isArray(top.channels) ? top.channels[0] : 'main') || 'main';
  const sentVal = top.sentiment === 'bullish' ? 'bullish' : top.sentiment === 'bearish' ? 'bearish' : Number(top.sentiment) > 0.12 ? 'bullish' : Number(top.sentiment) < -0.12 ? 'bearish' : 'neutral';
  return {
    id: top.id || String(top.no || top.publishedAt),
    title,
    channel: ch,
    channelLabel: EQN_CHANNEL_LABELS[ch] || ch,
    url: top.url || top.sourceUrl || '',
    publishedAt: top.publishedAt,
    ageText: relativeNewsAge(top.publishedAt, now),
    sentiment: sentVal,
    severity: top.severity === 'high' ? 'high' : 'normal',
    coins: Array.isArray(top.coins) ? top.coins : [],
  };
}

function activeMarksFor(report, methodValue) {
  if (!report) return [];
  if (report.marksByMethod && Array.isArray(report.marksByMethod[methodValue])) {
    return report.marksByMethod[methodValue];
  }
  if (methodValue === 'all') return Array.isArray(report.marks) ? report.marks : [];
  const matched = (report.studies || []).find(s => s.id === methodValue);
  return Array.isArray(matched?.marks) ? matched.marks : [];
}

export function mountPortfolioAssistant({
  getContext,
  getAnalysisInput,
  shortcutLabel=()=>'Shift+I',
  matchesAnalysisShortcut=()=>false,
  getChart,
  registerOverlay,
  onSelectSymbol,
  onOverlayToggle,
  onFocusDrawing,
  api,
  container,
  connection,
}) {
  if(!container || container.querySelector('#portfolio-ai'))return;
  const host=document.createElement('aside');host.id='portfolio-ai';host.setAttribute('aria-label','仓位 AI');
  const pillButtons = Object.entries(PORTFOLIO_METHODS).map(([id, fullLabel]) =>
    `<button type="button" class="portfolio-pill${id==='all'?' active':''}" role="tab" aria-selected="${id==='all'}" data-portfolio-method="${id}" title="${fullLabel}">${PORTFOLIO_METHOD_SHORT[id]||fullLabel}</button>`
  ).join('');
  host.innerHTML=`
    <div id="portfolio-ai-launcher"><button type="button" id="portfolio-ai-toggle" aria-expanded="false" aria-controls="portfolio-ai-panel">
      <span class="portfolio-spark" aria-hidden="true">✦</span><strong>仓位 AI</strong><span id="portfolio-ai-badge">正在连接</span><span class="portfolio-grip-icon">${icon('grip')}</span>
    </button><button type="button" id="portfolio-ai-quick" aria-label="分析当前图表">${icon('indicators')} 分析</button></div>
    <section id="portfolio-ai-panel" hidden aria-label="仓位 AI 面板">
      <header class="portfolio-header">
        <button type="button" id="portfolio-ai-grip" aria-label="移动仓位 AI 面板"><span class="portfolio-grip-icon">${icon('grip')}</span><span class="portfolio-spark" aria-hidden="true">✦</span><strong>仓位 AI</strong></button>
        <div class="portfolio-header-meta"><strong id="portfolio-ai-symbol"></strong><span id="portfolio-ai-interval"></span></div>
        <button type="button" id="portfolio-ai-close" aria-label="收起仓位 AI">${icon('close')}</button>
      </header>
      <div class="portfolio-scroll">
        <section class="portfolio-chart" aria-label="技术分析">
          <div class="portfolio-pills" role="tablist" aria-label="分析视角">${pillButtons}</div>
          <input type="hidden" id="portfolio-ai-method" value="all">
          <div class="portfolio-action-row">
            <button type="button" id="portfolio-ai-overlay-toggle" aria-pressed="false" title="将当前视角的结构位与区域叠加到主图">图上叠加</button>
            <button type="button" id="portfolio-ai-analyze">${icon('indicators')} AI 研判</button>
          </div>
          <div class="portfolio-sources"><span id="portfolio-ai-basis">等待图表 K 线</span></div>
          <div id="portfolio-ai-eqn-ticker" hidden></div>
          <p id="portfolio-ai-analysis-status" role="status"></p>
          <button type="button" id="portfolio-ai-show-answer" hidden>查看本次回答 ↓</button>
          <div id="portfolio-ai-confluence" hidden></div>
          <div id="portfolio-ai-evidence">
            <div id="portfolio-ai-studies"></div>
            <div id="portfolio-ai-drawing-audit" hidden></div>
            <div id="portfolio-ai-warnings"></div>
          </div>
          <div id="portfolio-ai-fallback-reply" hidden></div>
        </section>

        <section class="portfolio-account-card" aria-label="账户与持仓">
          <div class="portfolio-feed-head">
            <span class="portfolio-dot"></span>
            <strong id="portfolio-ai-feed-label">正在连接</strong>
            <span id="portfolio-ai-state" role="status"></span>
            <button type="button" id="portfolio-ai-refresh" aria-label="刷新账户连接" title="刷新账户连接">${icon('refresh')}</button>
          </div>
          <div class="portfolio-controls">
            <label><span>账户</span><select id="portfolio-ai-account"><option value="main">主账户</option><option value="lead">带单账户</option></select></label>
            <label><span>持仓</span><select id="portfolio-ai-held" disabled><option value="">等待读取</option></select></label>
          </div>
          <div id="portfolio-ai-positions"></div>
          <p id="portfolio-ai-note" hidden></p>
          <label class="portfolio-auto" id="portfolio-ai-auto-wrap" hidden title="持有当前合约时，在收盘或仓位变动后自动分析"><input type="checkbox" id="portfolio-ai-auto" checked><span>自动分析当前持仓</span></label>
        </section>

        <section class="portfolio-qa-section" aria-label="图表问答">
          <div class="portfolio-analysis">
            <label for="portfolio-ai-question">图表问答</label>
            <div class="portfolio-model-bar">
              <button type="button" id="portfolio-ai-model" data-tone="idle" aria-expanded="false" title="查看模型路线与状态">模型 · 状态待确认</button>
            </div>
          </div>
          <p id="portfolio-ai-active-model" hidden></p>
          <div id="portfolio-ai-model-diag" hidden></div>
          <div id="portfolio-ai-replies" aria-live="polite"></div>
          <form id="portfolio-ai-form"><textarea id="portfolio-ai-question" rows="2" maxlength="3000" placeholder="询问结构、风险或针对当前画线提问…" required></textarea>
            <div><button type="submit" id="portfolio-ai-send">发送 ↗</button></div></form>
          <div id="portfolio-ai-notice" role="status"></div>
          <a id="portfolio-ai-dashboard" href="http://localhost:8791/#p=assistant" target="_blank" rel="noopener" hidden>打开账户看板 ↗</a>
        </section>
      </div>
    </section>`;
  container.append(host);
  const $=id=>host.querySelector('#'+id);
  const panel=$('portfolio-ai-panel'),toggleButton=$('portfolio-ai-toggle'),grip=$('portfolio-ai-grip');
  const held=$('portfolio-ai-held'),account=$('portfolio-ai-account'),question=$('portfolio-ai-question');
  const method=$('portfolio-ai-method'),auto=$('portfolio-ai-auto'),overlayBtn=$('portfolio-ai-overlay-toggle');
  const pills=[...host.querySelectorAll('[data-portfolio-method]')];
  const autoEvents=new Map(),autoTimes=new Map(),analysisRequests=new Map();
  let nextAuto=0,nextEvidence=0,evidence=null,evidenceSignature='',lastInputFingerprint='',lastEvidenceComputeAt=0,analysisBusy=false,analysisJob='';
  let overlayEnabled=false,diagOpen=false,diagUserToggled=false,lastModelObj=null,fallbackBusy=false;
  let nextEqnFetch=0,eqnSymbolLoaded='',eqnPending=false;
  let lastInteractionAt=0,positionLinesSignature='';
  const drafts=new Map(),submissions=new Map(),recentJobs=new Map();
  let key='',context=null,currency='USDT',generation=0,pending=null,chatPending=false,open=false,next=0,failures=0,mode='loading';
  let blocked=connection?.portfolioAccess===false,verifying=connection?.portfolioAccess===null,checkingAccess=false;
  let livePositions=[], snapshotMs=0, overlayChart=null, lastData=null, lastJobs='', heldSignature=null;
  const overlayIds=new Set();

  try {
    const savedMethod = localStorage.getItem('chartbridge-portfolio-method');
    if (savedMethod && Object.hasOwn(PORTFOLIO_METHODS, savedMethod)) method.value = savedMethod;
    overlayEnabled = localStorage.getItem('chartbridge-portfolio-overlay') === '1';
  } catch {}

  function syncMethodPills() {
    for (const btn of pills) {
      const active = btn.dataset.portfolioMethod === method.value;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    }
  }
  function syncOverlayButton() {
    overlayBtn.setAttribute('aria-pressed', String(overlayEnabled));
    overlayBtn.classList.toggle('active', overlayEnabled);
    overlayBtn.textContent = overlayEnabled ? '已叠加到图' : '图上叠加';
  }
  function syncChartOverlay(report = evidence) {
    const marks = overlayEnabled ? activeMarksFor(report, method.value) : [];
    if (typeof onOverlayToggle === 'function') {
      onOverlayToggle(overlayEnabled, marks, method.value);
    } else {
      drawPortfolioOverlay(getChart?.(), marks, { groupId: PORTFOLIO_TA_GROUP, layer: method.value, enabled: overlayEnabled });
    }
  }
  syncMethodPills();
  syncOverlayButton();

  registerOverlay?.({name:'portfolioLivePrice',totalStep:2,needDefaultPointFigure:false,needDefaultXAxisFigure:false,needDefaultYAxisFigure:true,
    createPointFigures:({coordinates,bounding,overlay})=>{
      if(!coordinates[0])return [];const y=coordinates[0].y,color=overlay.extendData.color;
      return [{type:'line',attrs:{coordinates:[{x:0,y},{x:bounding.width,y}]},styles:{color,size:1,style:'dashed',dashedValue:[5,4]},ignoreEvent:true},
        {type:'text',attrs:{x:10,y:y-5,text:overlay.extendData.label,align:'left',baseline:'bottom'},styles:{color:'#ffffff',backgroundColor:color,size:11,paddingLeft:5,paddingRight:5,paddingTop:2,paddingBottom:2},ignoreEvent:true}];
    }});
  function clearPositionLines(){
    if(overlayIds.size){for(const id of overlayIds)overlayChart?.removeOverlay(id);overlayIds.clear();}
    positionLinesSignature='';
    if(host.dataset.positionLineCount!=='0')host.dataset.positionLineCount='0';
    if('positionSnapshot' in host.dataset)delete host.dataset.positionSnapshot;
  }
  function positionLines(){
    const target=getChart?.(),chartContext=getContext();
    if(target!==overlayChart){clearPositionLines();overlayChart=target;}
    const current=portfolioSymbol(chartContext.symbol);
    if(!target||!context||context.market!=='futures'||current?.symbol!==context.symbol||current.market!==context.market||
       chartContext.replay||mode!=='live'||Date.now()-snapshotMs>FRESH_MS){clearPositionLines();return;}
    const bar=target.getDataList?.().at(-1);if(!bar)return;
    const nextSig=[
      context.account, context.symbol, snapshotMs, bar.timestamp, currency,
      ...livePositions.map(p=>`${p.side}:${p.entry}:${p.liq_price}:${p.abs_amt??p.amt}:${p.upnl}`),
    ].join('|');
    if(nextSig===positionLinesSignature)return;
    positionLinesSignature=nextSig;
    const keep=new Set();
    livePositions.forEach((p,i)=>{
      for(const [kind,value,color] of [['entry',p.entry,p.side==='LONG'?'#26a69a':'#ef5350'],['liquidation',p.liq_price,'#e8ab52']]){
        if(!Number.isFinite(Number(value))||Number(value)<=0)continue;
        const id=`portfolio-live-${context.account}-${context.symbol}-${i}-${kind}`;keep.add(id);
        const label=kind==='entry'?`实盘 · ${context.account==='main'?'主账户':'带单账户'} ${p.side==='LONG'?'多':'空'} ${p.abs_amt ?? Math.abs(p.amt)} · 入场 ${value} · 浮盈亏 ${amount(p.upnl)} ${currency}`:`实盘 · 强平价 ${value}`;
        const options={id,groupId:'portfolio-live',name:'portfolioLivePrice',paneId:'candle_pane',points:[{timestamp:bar.timestamp,value:Number(value)}],lock:true,extendData:{label,color},styles:{text:{color:'#ffffff',backgroundColor:color}}};
        if(target.getOverlayById(id))target.overrideOverlay(options);else target.createOverlay(options);overlayIds.add(id);
      }
    });
    for(const id of overlayIds)if(!keep.has(id)){target.removeOverlay(id);overlayIds.delete(id);}
    const countStr=String([...overlayIds].filter(id=>target.getOverlayById(id)).length);
    if(host.dataset.positionLineCount!==countStr)host.dataset.positionLineCount=countStr;
    const snapStr=String(snapshotMs);
    if(host.dataset.positionSnapshot!==snapStr)host.dataset.positionSnapshot=snapStr;
  }

  const place=bindPortfolioPosition(container,host,[toggleButton,grip],handle=>{
    if(handle===toggleButton && !open)toggle(true);
  });
  try{const saved=localStorage.getItem('chartbridge-portfolio-account');if(['main','lead'].includes(saved))account.value=saved;}catch{}
  try{auto.checked=localStorage.getItem('chartbridge-portfolio-auto-analysis')!=='off';}catch{}
  $('portfolio-ai-dashboard').hidden=!connection?.local || blocked || verifying;

  function setStatus(value,message){
    mode=value;host.dataset.state=mode;
    $('portfolio-ai-badge').textContent=labels[mode];
    $('portfolio-ai-feed-label').textContent=labels[mode];
    $('portfolio-ai-state').textContent=message;
    $('portfolio-ai-send').disabled=blocked || verifying || !context || value==='replay' || chatPending || !navigator.onLine;
    $('portfolio-ai-analyze').disabled=analysisBusy || fallbackBusy;
    question.disabled=blocked || verifying || !context || value==='replay';
    account.disabled=blocked || verifying || value==='replay';
  }
  function resetHeld(message){
    heldSignature=null;held.replaceChildren(new Option(message,''));held.disabled=true;
  }
  function renderHeld(symbols, available){
    const choices=[...new Set((symbols||[]).filter(s=>portfolioSymbol('BINANCE:'+s)))];
    const signature=String(available)+'|'+choices.join(',');
    if(signature===heldSignature)return;
    heldSignature=signature;
    const prompt=!available?'待确认':choices.length?`切换 (${choices.length})`:'无持仓';
    held.replaceChildren(new Option(prompt,''),...choices.map(s=>new Option(s,s)));held.disabled=!choices.length || !available;
  }
  function clearData(){
    clearPositionLines();lastData=null;livePositions=[];snapshotMs=0;lastJobs='';
    resetHeld('等待读取');$('portfolio-ai-positions').replaceChildren();$('portfolio-ai-replies').replaceChildren();
    $('portfolio-ai-auto-wrap').hidden=true;
    modelStatus(null);
  }
  function restrict(temporary=false){
    generation++;pending?.abort();pending=null;chatPending=false;
    blocked=!temporary;verifying=temporary;drafts.clear();submissions.clear();autoEvents.clear();autoTimes.clear();analysisRequests.clear();analysisBusy=false;question.value='';clearData();
    if(!temporary)recentJobs.clear();
    $('portfolio-ai-analysis-status').textContent='';
    analysisJob='';$('portfolio-ai-show-answer').hidden=true;
    resetHeld(temporary?'验证中':'访问受限');$('portfolio-ai-dashboard').hidden=true;$('portfolio-ai-notice').textContent='';
    if(temporary){next=Date.now()+5000;setStatus('verifying','正在恢复账户访问验证，将自动重试。');}
    else setStatus('restricted','当前页面没有账户读取权限。请在图桥主机或已授权的个人连接中打开。');
  }
  function syncContext(){
    const chart=getContext(),mapped=portfolioSymbol(chart.symbol);
    const nextKey=[account.value,chart.symbol,chart.interval,!!chart.replay].join('|');
    if(nextKey===key)return;
    if(key && !blocked && !verifying)drafts.set(key,question.value);
    pending?.abort();pending=null;key=nextKey;generation++;chatPending=false;analysisBusy=false;fallbackBusy=false;failures=0;next=0;
    evidence=null;evidenceSignature='';lastInputFingerprint='';lastEvidenceComputeAt=0;nextEvidence=0;nextEqnFetch=0;eqnSymbolLoaded='';
    $('portfolio-ai-studies').replaceChildren();$('portfolio-ai-confluence').hidden=true;$('portfolio-ai-drawing-audit').hidden=true;
    $('portfolio-ai-eqn-ticker').hidden=true;$('portfolio-ai-eqn-ticker').replaceChildren();
    $('portfolio-ai-warnings').replaceChildren();$('portfolio-ai-basis').textContent='等待图表 K 线';$('portfolio-ai-analysis-status').textContent='';
    $('portfolio-ai-fallback-reply').hidden=true;$('portfolio-ai-fallback-reply').replaceChildren();
    analysisJob='';$('portfolio-ai-show-answer').hidden=true;
    context={...(mapped||{symbol:chart.symbol,market:'chart',chartOnly:true}),account:account.value,interval:chart.interval};
    currency=context?.symbol.match(/(USDT|USDC|USD1)(?:_\d{6})?$/)?.[1]||'USDT';
    clearData();question.value=drafts.get(key)||'';$('portfolio-ai-notice').textContent='';
    $('portfolio-ai-symbol').textContent=mapped?.symbol||chart.symbol;
    $('portfolio-ai-interval').textContent=chart.interval.toUpperCase();
    updateCompactNote(chart.replay);
    if(overlayEnabled) syncChartOverlay(null);
    if(chart.replay){setStatus('replay','回放已暂停实盘分析');return;}
    if(blocked || verifying){restrict(verifying);return;}
    if(context.chartOnly){resetHeld('仅分析图表');setStatus('unmapped','当前标的仅提供图表技术分析');}
    else setStatus('loading','读取账户快照…');
  }
  function updateCompactNote(isReplay = Boolean(getContext()?.replay)) {
    const noteEl = $('portfolio-ai-note');
    if (isReplay) {
      noteEl.textContent = '退出回放后恢复实盘仓位与 AI 研判。';
      noteEl.hidden = false;
      return;
    }
    if (!context || context.chartOnly) {
      noteEl.hidden = true;
      return;
    }
    if (livePositions.length > 0) {
      noteEl.textContent = context.market === 'spot' ? '现货图对照同名合约持仓。' : '';
      noteEl.hidden = !noteEl.textContent;
      return;
    }
    if (snapshotMs) {
      noteEl.textContent = context.market === 'spot'
        ? '无同名合约持仓 · 现货图仅作技术参考'
        : '当前账户无该合约持仓';
      noteEl.hidden = false;
      return;
    }
    noteEl.hidden = true;
  }
  function renderPositions(stale){
    const box=$('portfolio-ai-positions');box.replaceChildren();
    const autoWrap=$('portfolio-ai-auto-wrap');
    if(!snapshotMs || !context){
      autoWrap.hidden=true;
      updateCompactNote();
      return;
    }
    autoWrap.hidden=!(context.market==='futures' && livePositions.length>0);
    updateCompactNote();
    if(!livePositions.length)return;
    for(const p of livePositions){
      const row=text('div','','portfolio-position'),title=text('div','','portfolio-position-head');
      const side=p.side==='LONG'?'多单':p.side==='SHORT'?'空单':'持仓';
      title.append(text('strong',p.symbol),text('span',side+(stale?' · 旧快照':''),'portfolio-side '+(p.side==='LONG'?'long':p.side==='SHORT'?'short':'')));
      const stats=text('dl','','portfolio-position-stats');
      for(const [label,val] of [['数量',p.amt??'—'],['入场价',p.entry??'—'],['浮动盈亏',amount(p.upnl)+' '+currency],['强平价',p.liq_price??'—']]){
        const field=text('div','');
        const tone=label==='浮动盈亏'&&Number(p.upnl)>0?'positive':label==='浮动盈亏'&&Number(p.upnl)<0?'negative':'';
        field.append(text('dt',label),text('dd',String(val),tone));stats.append(field);
      }
      row.append(title,stats);box.append(row);
    }
  }
  function renderJobs(data){
    const jobs=Array.isArray(data.jobs)?data.jobs:[];
    const pinned=recentJobs.get(key)?.id;
    const signature=JSON.stringify([pinned,jobs.map(j=>[j.id,j.updated,j.status,j.answer?.model,j.answer?.fallback])]);
    if(signature===lastJobs)return;
    lastJobs=signature;const replies=$('portfolio-ai-replies');replies.replaceChildren();
    if(!context)return;
    const displayed=portfolioChartJobs(jobs,getContext().symbol,context,pinned,analysisJob);
    const ours=displayed.find(job=>job.id===analysisJob);
    for(const job of displayed){
      const article=document.createElement('article');
      const report=job.request?.chart_analysis;
      article.dataset.jobId=job.id||'';
      const waiting=job.status==='expired'?(job.error||'仓位或 K 线已变化，本次自动解读已结束。'):job.status==='running'?'正在分析…':'等待模型响应。';
      article.append(text('small',time(job.created)+' · '+(report?'图表解读':({fill:'成交复盘',monitor:'仓位分析'}[job.kind]||'问答'))),
        text('p',job.request?.question||''),text('div',job.answer?.text||waiting,'portfolio-answer'));
      if(job.answer){
        const source=portfolioAnswerModel(job.answer);
        if(source)article.append(text('small',source,'portfolio-answer-model'));
        if(job.answer.snapshot_ms)article.append(text('small','仓位快照 '+time(job.answer.snapshot_ms)));
      }
      if(job.id)article.append(text('small','任务 '+job.id,'portfolio-job-id'));
      replies.append(article);
    }
    if(ours?.answer?.text){
      $('portfolio-ai-analysis-status').textContent=(portfolioAnswerModel(ours.answer)||'AI 解读已完成')+' · 任务 '+ours.id;
      $('portfolio-ai-show-answer').hidden=false;
    }else if(ours?.status==='expired'){
      $('portfolio-ai-analysis-status').textContent=(ours.error||'本次自动解读已结束。')+' · 任务 '+ours.id;
      $('portfolio-ai-show-answer').hidden=true;
    }
  }

  async function runHostFallbackAnalysis() {
    if (fallbackBusy || !context) return;
    const chart = getContext();
    const statusEl = $('portfolio-ai-analysis-status');
    const outEl = $('portfolio-ai-fallback-reply');
    fallbackBusy = true;
    $('portfolio-ai-analyze').disabled = true;
    statusEl.textContent = '正在调用图桥本机网关生成结构解读…';
    try {
      const fetchJson = api || (async (url, opts) => {
        const res = await fetch(url, { credentials: 'same-origin', ...opts });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        return data;
      });
      const res = await fetchJson('/api/agent/studies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: chart.symbol, interval: chart.interval, lookback: 360 }),
      });
      const rpt = res?.report;
      outEl.replaceChildren();
      const head = text('div', '', 'portfolio-fallback-head');
      head.append(text('strong', '图桥主机网关解读'), text('small', rpt?.model || rpt?.requestedModel || 'Magpie'));
      outEl.append(head);
      const selectedId = method.value === 'trend' ? 'levels' : method.value;
      const items = (rpt?.methods || []).filter(m => method.value === 'all' || m.id === selectedId);
      for (const m of items.slice(0, 5)) {
        if (!m.explanation) continue;
        const row = text('div', '', 'portfolio-fallback-item');
        row.append(text('strong', `${m.title} · ${m.state}`), text('p', m.explanation));
        outEl.append(row);
      }
      if (rpt?.screening?.reading) {
        const readRow = text('div', '', 'portfolio-fallback-item');
        readRow.append(text('strong', '结构筛选结论'), text('p', rpt.screening.reading));
        outEl.append(readRow);
      }
      outEl.hidden = false;
      statusEl.textContent = `已通过图桥本机网关完成解读（${rpt?.model || 'Magpie'}）。`;
    } catch (err) {
      statusEl.textContent = `图桥本机网关暂不可用：${err.message}（下方本地技术依据仍实时有效）。`;
    } finally {
      fallbackBusy = false;
      $('portfolio-ai-analyze').disabled = analysisBusy;
    }
  }

  function renderModelDiagnostics(diag) {
    const box = $('portfolio-ai-model-diag');
    const tag = $('portfolio-ai-model');
    tag.setAttribute('aria-expanded', String(diagOpen));
    box.hidden = !diagOpen;
    if (!diagOpen) return;
    box.replaceChildren();
    const head = text('div', '', 'portfolio-diag-head');
    head.append(text('strong', diag.error || `状态：${diag.status}`));
    if (diag.retryText) head.append(text('span', diag.retryText, 'portfolio-diag-retry'));
    box.append(head);
    if (diag.failedModel) {
      box.append(text('p', `最近尝试路线：${diag.failedModel}`, 'portfolio-diag-sub'));
    }
    if (diag.routes.length) {
      const list = text('ul', '', 'portfolio-diag-routes');
      for (const r of diag.routes) {
        const li = document.createElement('li');
        li.dataset.tone = r.tone;
        li.append(
          text('span', r.name, 'portfolio-route-name'),
          text('span', r.status + (r.retryText && r.tone !== 'ok' ? ` · ${r.retryText}` : ''), 'portfolio-route-state'),
        );
        if (r.error && r.tone !== 'ok') li.title = r.error;
        list.append(li);
      }
      box.append(list);
    }
    const actions = text('div', '', 'portfolio-diag-actions');
    const retryBtn = text('button', '刷新模型状态', 'portfolio-diag-btn');
    retryBtn.type = 'button';
    retryBtn.onclick = () => { next = 0; void reconnect(); };
    actions.append(retryBtn);
    if (diag.tone === 'error' || diag.tone === 'warn') {
      const fallbackBtn = text('button', '改用图桥主机解读', 'portfolio-diag-btn primary');
      fallbackBtn.type = 'button';
      fallbackBtn.disabled = fallbackBusy;
      fallbackBtn.onclick = () => void runHostFallbackAnalysis();
      actions.append(fallbackBtn);
    }
    box.append(actions);
  }

  function modelStatus(model,cached=false){
    lastModelObj = model;
    const diag = portfolioModelDiagnostics(model, cached);
    const tag=$('portfolio-ai-model'),last=$('portfolio-ai-active-model');
    tag.textContent='模型 · '+diag.status;
    tag.dataset.fallback=String(diag.fallback);
    tag.dataset.tone=diag.tone;
    tag.title=(diag.error ? diag.error + ' · ' : '') + (model?.checked_ms?'上次调用 '+time(model.checked_ms)+' 北京时间':'点击查看模型路线诊断');
    last.hidden=!diag.last;last.textContent=diag.last;
    if (!diagUserToggled) diagOpen = diag.tone === 'error';
    renderModelDiagnostics(diag);
  }

  function showLast(reason){
    clearPositionLines();
    if(context?.chartOnly){resetHeld('仅分析图表');setStatus('offline',reason+' · 将自动重连');return;}
    if(snapshotMs && Date.now()-snapshotMs>MAX_AGE_MS){clearData();}
    const retained=!!snapshotMs;
    if(!retained)resetHeld('待确认');
    setStatus(retained?'stale':'offline',retained?reason+' · '+shortTime(snapshotMs):reason+' · 自动重连');
    if(retained){renderPositions(true);modelStatus(lastData?.model,true);}
  }
  function accept(data){
    if(context?.chartOnly){
      setStatus('unmapped','仅分析图表');modelStatus(data.model);renderJobs(data);return;
    }
    const snapshot=portfolioSnapshot(data);
    // Only replace a usable snapshot with a newer one for this exact account and chart.
    if(snapshot.usable && snapshot.stamp>=snapshotMs){
      snapshotMs=snapshot.stamp;livePositions=context?data.positions:[];lastData=data;
      renderHeld(data.held_symbols,true);
    }
    if(snapshotMs && Date.now()-snapshotMs>MAX_AGE_MS)clearData();
    const live=snapshot.live && snapshot.stamp===snapshotMs;
    if(!context)setStatus('unmapped','可从持仓列表切换合约');
    else if(live)setStatus('live',shortTime(snapshotMs));
    else if(snapshotMs)setStatus('stale',(data.bridge?.state==='cached'?'通道重连中':'等待新快照')+' · '+shortTime(snapshotMs));
    else{setStatus('unknown','尚未取得可确认仓位快照');resetHeld('待确认');}
    modelStatus(data.model,data.bridge?.state==='cached');
    renderPositions(!live);renderJobs(data);positionLines();
  }
  async function request(endpoint,bound,body,controller=new AbortController()){
    const deadline=setTimeout(()=>controller.abort(),18000);
    try{
      const pin=recentJobs.get(key)?.id;
      const path='/api/portfolio-assistant/'+endpoint+(body?'':'?'+new URLSearchParams({acct:bound.account,symbol:bound.symbol,...(bound.chartOnly?{chart_only:'1'}:{}),...(pin?{job_id:pin}:{})}));
      const response=await fetch(path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',signal:controller.signal,...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
      // An intermediary may send HTML, including on an authorization error.
      if(!response.ok){const info=await response.json().catch(()=>({}));throw Object.assign(Error('账户服务请求失败'),{status:response.status,code:info.code,retryAfterMs:info.bridge?.retryAfterMs});}
      const data=await response.json();
      if(data.acct!==bound.account || (endpoint==='chart' && data.symbol!==bound.symbol))throw Error('账户响应不匹配');
      return data;
    }finally{clearTimeout(deadline);}
  }
  async function refresh(){
    syncContext();if(blocked || pending || getContext().replay || document.hidden || Date.now()<next || (!open && (!context || context.chartOnly)))return;
    if(verifying){if(navigator.onLine)void reconnect();return;}
    if(!navigator.onLine){showLast('网络已断开');return;}
    const g=generation,bound=context||{account:account.value,symbol:'BTCUSDT'};
    const controller=new AbortController();pending=controller;
    try{
      const data=await request('chart',bound,null,controller);syncContext();if(g!==generation)return;
      accept(data);failures=0;next=Date.now()+Math.max(5000,Number(data.bridge?.retryAfterMs)||0);
    }catch(error){
      if(g!==generation)return;
      if(error.code==='PORTFOLIO_IDENTITY_UNAVAILABLE'){restrict(true);return;}
      if([401,403].includes(error.status)){restrict();return;}
      failures++;const backoff=Math.min(30000,2000*2**Math.min(4,failures-1));
      next=Date.now()+Math.max(Number(error.retryAfterMs)||0,backoff+Math.random()*700);
      showLast(navigator.onLine?'暂时无法读取账户':'网络已断开');
    }finally{if(pending===controller)pending=null;}
  }
  async function reconnect(){
    if(blocked || verifying){
      if(checkingAccess)return;
      checkingAccess=true;
      try{const r=await fetch('/api/connection',{cache:'no-store',signal:AbortSignal.timeout(10000)});const access=await r.json();
        if(r.status===401||r.status===403||access.portfolioAccess===false){restrict();return;}
        if(!r.ok||access.portfolioAccess!==true){restrict(true);return;}
        blocked=false;verifying=false;$('portfolio-ai-dashboard').hidden=!access.local;
      }catch{if(verifying)next=Date.now()+5000;return;}
      finally{checkingAccess=false;}
    }
    next=0;void refresh();
  }

  function renderConfluence(report) {
    const box = $('portfolio-ai-confluence');
    const c = report?.confluence;
    if (!c || method.value !== 'all' || !report.basis) {
      box.hidden = true;
      box.replaceChildren();
      return;
    }
    box.replaceChildren();
    const head = text('div', '', 'portfolio-conf-head');
    const biasKey = c.bias || (c.direction > 0 ? 'bullish' : c.direction < 0 ? 'bearish' : 'neutral');
    const biasBadge = text('span', BIAS_LABELS[biasKey] || biasKey, `portfolio-bias-badge ${biasKey}`);
    head.append(text('strong', '综合研判共振'), biasBadge);
    if (Number.isFinite(c.confidence)) {
      head.append(text('span', `置信 ${Math.round(c.confidence * 100)}%`, 'portfolio-conf-score'));
    }
    box.append(head);
    if (c.headline || c.summary) {
      box.append(text('p', c.headline || c.summary, 'portfolio-conf-summary'));
    }
    const votes = c.votesCount || c.votes;
    if (votes) {
      const bar = text('div', '', 'portfolio-conf-votes');
      bar.append(
        text('span', `多 ${votes.bullish ?? 0}`, 'vote-bull'),
        text('span', `中 ${votes.neutral ?? 0}`, 'vote-neutral'),
        text('span', `空 ${votes.bearish ?? 0}`, 'vote-bear'),
      );
      const invPrice = typeof c.invalidation === 'object' ? c.invalidation?.price : c.invalidation;
      if (invPrice != null && invPrice !== '') bar.append(text('span', `失效 ${invPrice}`, 'vote-inv'));
      box.append(bar);
    }
    if (Array.isArray(c.conflicts) && c.conflicts.length) {
      const conflictBox = text('div', '', 'portfolio-conf-conflicts');
      conflictBox.append(text('strong', '流派分歧'));
      for (const item of c.conflicts.slice(0, 3)) {
        conflictBox.append(text('p', typeof item === 'string' ? item : item.title || item.message || item.summary || ''));
      }
      box.append(conflictBox);
    }
    const zones = Array.isArray(c.confluenceZones) ? c.confluenceZones : Array.isArray(c.keyZones) ? c.keyZones : [];
    if (zones.length) {
      const chips = text('div', '', 'portfolio-level-chips');
      for (const z of zones.slice(0, 4)) {
        const val = z.price ?? z.mid ?? (z.low != null && z.high != null ? `${z.low}–${z.high}` : '');
        const label = z.label || (z.role === 'support' ? '支撑共振' : z.role === 'resistance' ? '阻力共振' : '共振区');
        const cnt = z.theoryCount ?? z.count ?? 0;
        chips.append(text('small', `${label} ${val}${cnt > 1 ? ` ×${cnt}` : ''}`));
      }
      box.append(chips);
    }
    box.hidden = false;
  }

  function renderDrawingAudit(report) {
    const box = $('portfolio-ai-drawing-audit');
    const audit = report?.drawingAudit;
    if (!audit || !audit.count || !Array.isArray(audit.items) || !audit.items.length) {
      box.hidden = true;
      box.replaceChildren();
      return;
    }
    box.replaceChildren();
    const head = text('div', '', 'portfolio-audit-head');
    head.append(text('strong', `划线体检 · ${audit.count} 项`));
    if (audit.summary) head.append(text('span', audit.summary, 'portfolio-audit-summary'));
    box.append(head);
    const list = text('div', '', 'portfolio-audit-list');
    for (const item of audit.items.slice(0, 8)) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'portfolio-audit-item';
      card.dataset.status = item.status || 'healthy';
      card.dataset.drawingId = item.id || '';
      const rowHead = text('div', '', 'portfolio-audit-item-head');
      rowHead.append(
        text('strong', item.label || item.tool || '画线'),
        text('span', AUDIT_LABELS[item.status] || item.status || '已检', `portfolio-audit-pill ${item.status || 'healthy'}`),
      );
      card.append(rowHead);
      if (item.headline) card.append(text('p', item.headline));
      if (Array.isArray(item.confluence) && item.confluence.length) {
        const tags = text('div', '', 'portfolio-audit-tags');
        for (const tag of item.confluence.slice(0, 3)) {
          tags.append(text('small', typeof tag === 'string' ? tag : tag.label || tag.summary || ''));
        }
        card.append(tags);
      }
      if (Array.isArray(item.issues) && item.issues.length) {
        card.append(text('p', item.issues.slice(0, 2).join('；'), 'portfolio-invalidation'));
      }
      card.onclick = () => { if (item.id) onFocusDrawing?.(item.id); };
      list.append(card);
    }
    box.append(list);
    box.hidden = false;
  }

  function renderEvidence(report){
    renderConfluence(report);
    const out=$('portfolio-ai-studies');
    const fragment=document.createDocumentFragment();
    const studies=report.basis?report.studies.filter(study=>method.value==='all'||study.id===method.value):[];
    for(const study of studies){
      const row=text('div','','portfolio-study');
      row.dataset.theory=study.id;
      const head=text('div','','portfolio-study-head');
      head.append(text('strong',study.label));
      const badges=text('div','','portfolio-study-badges');
      if(study.bias && BIAS_LABELS[study.bias]){
        badges.append(text('span',BIAS_LABELS[study.bias],`portfolio-bias-badge ${study.bias}`));
      }
      badges.append(text('span',({observed:'已观察',candidate:'待确认',insufficient:'证据不足'})[study.status]||'待确认','portfolio-status-tag'));
      head.append(badges);
      row.append(head);
      if(study.headline && study.headline!==study.summary)row.append(text('p',study.headline,'portfolio-study-headline'));
      row.append(text('p',study.summary));
      if(study.levels?.length){
        const chips=text('div','','portfolio-level-chips');
        for(const level of study.levels)chips.append(text('small',level.label+' '+level.price));
        row.append(chips);
      }
      if(study.invalidation)row.append(text('p','失效条件 · '+study.invalidation,'portfolio-invalidation'));
      fragment.append(row);
    }
    out.replaceChildren(fragment);
    renderDrawingAudit(report);
    const warnBox=$('portfolio-ai-warnings');
    warnBox.replaceChildren();
    for(const warning of report.quality?.warnings||[])warnBox.append(text('p',warning,'portfolio-evidence-warning'));
    const parts=[];
    if(report.basis)parts.push('收盘 '+report.basis.close+' · '+shortTime(report.basis.timestamp));
    if(report.forming)parts.push('实时 '+report.forming.close);
    if(report.basis && report.quality?.stale)parts.push('历史快照');
    if(report.basis && report.source)parts.push(report.source);
    $('portfolio-ai-basis').textContent=parts.join(' · ') || (report.state==='replay'?'回放中':'等待图表 K 线');
  }
  const EVIDENCE_STALE_RECHECK_MS = 15_000;
  function readEvidence(force=false){
    const now=Date.now();
    if(!force && now<nextEvidence && evidence)return evidence;
    const input=getAnalysisInput();
    const fingerprint=analysisInputFingerprint(input,method.value);
    if(!force && evidence && fingerprint===lastInputFingerprint && (now-lastEvidenceComputeAt)<EVIDENCE_STALE_RECHECK_MS){
      nextEvidence=now+2000;
      return evidence;
    }
    nextEvidence=now+2000;
    lastInputFingerprint=fingerprint;
    lastEvidenceComputeAt=now;
    const report=buildPortfolioTechnicals(input);
    const signature=JSON.stringify([
      method.value,report.source,report.state,report.basis,report.forming,report.quality,
      report.studies,report.confluence,report.drawingAudit,
    ]);
    if(signature!==evidenceSignature){
      evidenceSignature=signature;
      renderEvidence(report);
      if(overlayEnabled)syncChartOverlay(report);
    }
    evidence=report;return report;
  }
  async function submitAnalysis(trigger,report,autoEvent){
    const status=$('portfolio-ai-analysis-status');
    if(analysisBusy || getContext().replay)return;
    const analysis=chartAnalysisPayload(report,method.value);
    if(!analysis){if(trigger==='manual')status.textContent='等图表取得已收盘 K 线后即可研判。';return;}
    const diag=portfolioModelDiagnostics(lastModelObj);
    if(trigger==='manual' && (diag.tone==='error' || blocked || verifying || !navigator.onLine)){
      if(!navigator.onLine){
        status.textContent='网络已断开，已更新本地技术依据与划线体检。';
        return;
      }
      // 8791 model gateway unavailable on chart-only or manual check → use ChartBridge's local Magpie fallback seamlessly!
      if(diag.tone==='error' && (context?.chartOnly || !livePositions.length)){
        void runHostFallbackAnalysis();
        return;
      }
      if(blocked || verifying){
        status.textContent=blocked?'已更新本地技术依据，账户 AI 研判需要访问权限。':'已更新本地技术依据，连接恢复后可请求 AI 研判。';
        return;
      }
    }
    const g=generation,bound={...context};
    const liveEvent=mode==='live'?autoAnalysisEvent(report,heldPositionKey(bound.symbol,livePositions),analysis.method):null;
    const slot=[key,method.value,analysis.basis.timestamp].join('|');
    const id=trigger==='auto'?autoRequestId(bound.account,autoEvent):(analysisRequests.get(slot)||requestId());
    if(trigger==='manual')analysisRequests.set(slot,id);
    const prompt=(trigger==='auto'?'自动分析当前持仓':'分析当前图表')+' · '+analysis.symbol+' '+analysis.interval+' · '+PORTFOLIO_METHODS[method.value];
    analysisJob='';$('portfolio-ai-show-answer').hidden=true;
    analysisBusy=true;$('portfolio-ai-analyze').disabled=true;
    status.textContent=trigger==='auto'?'正在提交持仓研判…':'正在提交图表研判…';
    try{
      const data=await request('chat',bound,{
        acct:bound.account,question:prompt,request_id:id,chart_symbol:bound.symbol,chart_interval:bound.interval,chart_market:bound.market,
        ...(bound.chartOnly?{chart_only:true}:{}),chart_analysis:analysis,analysis_trigger:trigger,
      });
      if(trigger==='manual')analysisRequests.delete(slot);
      if(g!==generation)return;
      if(trigger==='auto')autoEvents.set(key,autoEvent);
      if(trigger==='manual' && liveEvent){autoEvents.set(key,liveEvent);autoTimes.set(key,Date.now()+120000);}
      rememberJob(data.job_id,trigger==='manual');
      analysisJob=method.value===analysis.method?(data.job_id||''):'';lastJobs='';
      status.textContent=PORTFOLIO_METHODS[analysis.method]+'研判已提交'+(data.job_id?' · 任务 '+data.job_id:'')+'。';
      next=0;void refresh();
    }catch(error){
      if(g!==generation)return;
      if(error.code==='PORTFOLIO_IDENTITY_UNAVAILABLE'){restrict(true);return;}
      if([401,403].includes(error.status)){restrict();return;}
      if(trigger==='auto' && error.status===409)status.textContent='等下一份已确认的持仓快照后自动研判。';
      else if(error.status===429)status.textContent='已有问题等待回答，稍后可再分析。';
      else if(error.status>=400 && error.status<500){
        if(trigger==='auto')autoEvents.set(key,autoEvent);
        status.textContent='本次图表数据未获接受，请查看本地技术依据。';
      }else status.textContent=trigger==='auto'?'持仓研判提交待确认，将用原请求标识自动恢复。':'图表研判提交待确认，连接恢复后会继续查询任务。';
    }finally{if(g===generation){analysisBusy=false;$('portfolio-ai-analyze').disabled=fallbackBusy;}}
  }
  function requestId(){
    return Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
  }
  function rememberJob(id,manual){
    if(!/^[a-f0-9]{32}$/i.test(id||'') || (!manual && recentJobs.get(key)?.manual))return;
    recentJobs.delete(key);
    recentJobs.set(key,{id,manual});
    if(recentJobs.size>64)recentJobs.delete(recentJobs.keys().next().value);
  }
  function selectMethod(nextMethod) {
    if (!Object.hasOwn(PORTFOLIO_METHODS, nextMethod) || method.value === nextMethod) return;
    method.value = nextMethod;
    try { localStorage.setItem('chartbridge-portfolio-method', nextMethod); } catch {}
    syncMethodPills();
    analysisJob='';$('portfolio-ai-show-answer').hidden=true;$('portfolio-ai-analysis-status').textContent='';
    const report = readEvidence(true);
    if (overlayEnabled) syncChartOverlay(report);
  }
  function analyze(){
    syncContext();if(!open)toggle(true);
    const report=readEvidence(true);
    host.querySelector('.portfolio-scroll').scrollTop=0;
    if(report.state==='replay'){$('portfolio-ai-analysis-status').textContent='回放中，实盘 AI 研判已暂停。';return;}
    void submitAnalysis('manual',report);
  }
  function updateAnalyses(){
    const now=Date.now();
    // Avoid colliding with active pan/zoom/drag frames.
    if(now-lastInteractionAt<350)return;
    const canAuto=auto.checked && context?.market==='futures' && mode==='live' && navigator.onLine && now-snapshotMs<=FRESH_MS;
    const holding=canAuto?heldPositionKey(context.symbol,livePositions):'';
    if(!open && !holding)return;
    const report=readEvidence();
    if(!holding || analysisBusy || chatPending || (question===document.activeElement && question.value.trim()) || now<nextAuto || now<(autoTimes.get(key)||0))return;
    const evt=autoAnalysisEvent(report,holding,method.value);
    if(!evt || evt===autoEvents.get(key))return;
    autoTimes.set(key,now+120000);nextAuto=now+60000;
    void submitAnalysis('auto',report,evt);
  }
  async function refreshEquationTicker(force=false) {
    const tickerEl = $('portfolio-ai-eqn-ticker');
    const chart = getContext();
    if (!open || !chart?.symbol || chart.replay || !navigator.onLine) return;
    const now = Date.now();
    if (!force && eqnSymbolLoaded === chart.symbol && now < nextEqnFetch) return;
    if (eqnPending) return;
    const g = generation;
    eqnPending = true;
    nextEqnFetch = now + 60_000;
    try {
      const url = '/api/news/equation?' + new URLSearchParams({ symbol: chart.symbol, limit: '3' });
      const data = api
        ? await api(url)
        : await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(6000) }).then(r => r.ok ? r.json() : null);
      if (g !== generation) return;
      eqnSymbolLoaded = chart.symbol;
      const top = pickFreshEquationHeadline(data?.items);
      tickerEl.replaceChildren();
      if (!top) {
        tickerEl.hidden = true;
        return;
      }
      tickerEl.dataset.severity = top.severity;
      tickerEl.append(
        text('span', '', `portfolio-eqn-dot ${top.sentiment}`),
        text('span', top.channelLabel, 'portfolio-eqn-badge'),
      );
      if (top.url) {
        const a = document.createElement('a');
        a.className = 'portfolio-eqn-title';
        a.href = top.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = top.title;
        a.title = `方程式快讯 · ${top.title}`;
        tickerEl.append(a);
      } else {
        const span = text('span', top.title, 'portfolio-eqn-title');
        span.title = `方程式快讯 · ${top.title}`;
        tickerEl.append(span);
      }
      tickerEl.append(text('time', top.ageText, 'portfolio-eqn-time'));
      tickerEl.hidden = false;
    } catch {
      if (g === generation) {
        tickerEl.hidden = true;
      }
    } finally {
      eqnPending = false;
    }
  }

  function toggle(value){
    open=value;host.dataset.open=String(open);panel.hidden=!open;$('portfolio-ai-launcher').hidden=open;
    toggleButton.setAttribute('aria-expanded',String(open));place();
    (open?grip:toggleButton).focus({preventScroll:true});
    if(open){next=0;syncContext();const rpt=readEvidence(true);if(overlayEnabled)syncChartOverlay(rpt);void refresh();void refreshEquationTicker(true);}
  }
  toggleButton.onclick=()=>toggle(true);$('portfolio-ai-close').onclick=()=>toggle(false);
  for (const btn of pills) btn.onclick = () => selectMethod(btn.dataset.portfolioMethod);
  overlayBtn.onclick = () => {
    overlayEnabled = !overlayEnabled;
    try { localStorage.setItem('chartbridge-portfolio-overlay', overlayEnabled ? '1' : '0'); } catch {}
    syncOverlayButton();
    const rpt = readEvidence(true);
    syncChartOverlay(rpt);
  };
  $('portfolio-ai-model').onclick = () => {
    diagUserToggled = true;
    diagOpen = !diagOpen;
    renderModelDiagnostics(portfolioModelDiagnostics(lastModelObj, lastData?.bridge?.state === 'cached'));
  };
  host.addEventListener('keydown',e=>{
    e.stopPropagation();
    if(open && e.key==='Escape'){e.preventDefault();toggle(false);}
    else if(!e.repeat && matchesAnalysisShortcut(e)){e.preventDefault();analyze();}
  });
  for(const ev of ['pointerdown','pointermove','pointerup','mousedown','click','wheel','dblclick'])host.addEventListener(ev,e=>e.stopPropagation());
  $('portfolio-ai-refresh').onclick=reconnect;
  account.onchange=()=>{try{localStorage.setItem('chartbridge-portfolio-account',account.value);}catch{}syncContext();void refresh();};
  held.onchange=async()=>{const symbol=held.value;if(!symbol || blocked)return;held.value='';try{await onSelectSymbol?.('BINANCE:'+symbol);syncContext();void refresh();}catch{$('portfolio-ai-notice').textContent='打开该合约失败，请重新选择。';}};
  $('portfolio-ai-analyze').onclick=analyze;$('portfolio-ai-quick').onclick=analyze;
  $('portfolio-ai-show-answer').onclick=()=>host.querySelector(`article[data-job-id="${CSS.escape(analysisJob)}"]`)?.scrollIntoView({block:'nearest'});
  method.onchange=()=>selectMethod(method.value);
  auto.onchange=()=>{try{localStorage.setItem('chartbridge-portfolio-auto-analysis',auto.checked?'on':'off');}catch{}};
  $('portfolio-ai-form').onsubmit=async event=>{
    event.preventDefault();syncContext();const prompt=question.value.trim();
    if(!context || getContext().replay || blocked || verifying || chatPending || !prompt)return;
    const g=generation,bound={...context},submissionKey=key+'|'+prompt;
    let id=submissions.get(submissionKey);
    if(!id){id=requestId();submissions.set(submissionKey,id);}
    chatPending=true;$('portfolio-ai-send').disabled=true;$('portfolio-ai-notice').textContent='正在提交…';
    try{
      const analysis=chartAnalysisPayload(readEvidence(true),method.value);
      if(bound.chartOnly && !analysis){$('portfolio-ai-notice').textContent='当前图表尚无可用的已收盘 K 线。';return;}
      const data=await request('chat',bound,{acct:bound.account,question:prompt,request_id:id,chart_symbol:bound.symbol,chart_interval:bound.interval,chart_market:bound.market,
        ...(bound.chartOnly?{chart_only:true}:{}),...(analysis?{chart_analysis:analysis}:{})});
      submissions.delete(submissionKey);if(g!==generation)return;
      rememberJob(data.job_id,true);
      if(question.value.trim()===prompt){question.value='';drafts.delete(key);}
      $('portfolio-ai-notice').textContent='问题已保存'+(data.job_id?' · 任务 '+data.job_id:'')+'。';next=0;void refresh();
    }catch(error){
      if(g!==generation)return;
      if(error.code==='PORTFOLIO_IDENTITY_UNAVAILABLE'){restrict(true);return;}
      if([401,403].includes(error.status)){restrict();return;}
      $('portfolio-ai-notice').textContent=error.status===429?'待处理问题较多，请稍后再试。':'提交待确认，连接恢复后会自动查询回答。';
    }finally{if(g===generation){chatPending=false;$('portfolio-ai-send').disabled=blocked || verifying || !context || !navigator.onLine;}}
  };
  const noteInteraction=()=>{lastInteractionAt=Date.now();};
  container.addEventListener?.('wheel',noteInteraction,{capture:true,passive:true});
  container.addEventListener?.('pointerdown',noteInteraction,{capture:true,passive:true});
  function tick(){
    syncContext();
    if(!document.hidden){
      const hotkey='分析当前图表（'+shortcutLabel()+'）';
      const quickEl=$('portfolio-ai-quick'),analyzeEl=$('portfolio-ai-analyze');
      if(quickEl && quickEl.title!==hotkey)quickEl.title=hotkey;
      if(analyzeEl && analyzeEl.title!==hotkey)analyzeEl.title=hotkey;
      if(snapshotMs && Date.now()-snapshotMs>MAX_AGE_MS){clearData();setStatus('unknown','上一份快照已过期，等待读取新数据。');}
      if(mode==='live' && Date.now()-snapshotMs>FRESH_MS)showLast('快照已延迟');
      if(diagOpen && lastModelObj) renderModelDiagnostics(portfolioModelDiagnostics(lastModelObj, lastData?.bridge?.state==='cached'));
      positionLines();updateAnalyses();void refresh();void refreshEquationTicker();
    }
  }
  function offline(){pending?.abort();if(!blocked && !verifying && !getContext().replay)showLast('网络已断开');}
  window.addEventListener('offline',offline);window.addEventListener('online',reconnect);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void reconnect();});
  let timer=setInterval(tick,1000);tick();
  window.addEventListener('pagehide',()=>{generation++;pending?.abort();pending=null;clearInterval(timer);drafts.clear();submissions.clear();recentJobs.clear();question.value='';clearData();key='';});
  window.addEventListener('pageshow',e=>{if(e.persisted){clearInterval(timer);timer=setInterval(tick,1000);tick();}});
  return {
    analyze,
    refreshEvidence: () => readEvidence(true),
    setMethod: selectMethod,
    setOverlay: (nextOn) => {
      overlayEnabled = Boolean(nextOn);
      syncOverlayButton();
      syncChartOverlay(readEvidence(true));
    },
  };
}
