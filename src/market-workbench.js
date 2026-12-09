import { STRATEGIES, LAB_DEFAULTS } from './strategy-lab.js';
import { drawDecisionLevels, clearDecisionLevels } from './agent-studies.js';
import { openEventSource } from './event-source.js';

const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=x=>Number.isFinite(Number(x))?Number(x).toLocaleString('zh-CN',{maximumFractionDigits:3}):'—';
const pct=x=>Number.isFinite(Number(x))?`${(Number(x)*100).toFixed(2)}%`:'—';
const pct1=x=>Number.isFinite(Number(x))?`${(Number(x)*100).toFixed(1)}%`:'—';
const time=x=>x?new Date(x).toLocaleString('zh-CN',{hour12:false}):'—';
const ageText=ms=>{
  if(!Number.isFinite(ms)||ms<=0)return '未同步';
  const sec=Math.max(0,Math.floor((Date.now()-ms)/1000));
  if(sec<30)return '刚刚';
  if(sec<60)return `${sec}s 前`;
  if(sec<3600)return `${Math.floor(sec/60)}m 前`;
  if(sec<86400)return `${Math.floor(sec/3600)}h 前`;
  return `${Math.floor(sec/86400)}d 前`;
};
const periods=['1m','5m','15m','30m','1h','4h','1d','1w'];
const option=(value,label,selected)=>`<option value="${escape(value)}" ${value===selected?'selected':''}>${escape(label)}</option>`;
const field=(name,label,value='',type='text',extra='')=>`<label>${label}<input name="${name}" aria-label="${label}" type="${type}" value="${escape(value)}" ${extra}></label>`;
const select=(name,label,values,selected)=>`<label>${label}<select name="${name}" aria-label="${label}">${values.map(x=>option(...(Array.isArray(x)?x:[x,x]),selected)).join('')}</select></label>`;

const PILLAR_META = [
  { id:'technical', aliases:['ta','structure'], label:'技术结构 (TA)', desc:'SMC / 缠论 / 威科夫 / 波浪 / 趋势' },
  { id:'portfolio_derivatives', aliases:['portfolio','derivatives'], label:'仓位与衍生品', desc:'实盘仓位 / OI / 波动率 (8791/8792)' },
  { id:'sentiment_research', aliases:['sentiment','news'], label:'情绪与事件', desc:'方程式快讯 / 舆情情绪 / 板块计划' },
  { id:'options_positioning', aliases:['options'], label:'期权押注', desc:'Call/Put Walls / GEX / Max Pain' },
  { id:'funding_arb', aliases:['funding'], label:'资金费率与基差', desc:'永续费率拥挤度 / 期现基差' },
  { id:'ib_research', aliases:['research','fresearch','macro'], label:'投行研报与宏观', desc:'FResearch 目标价 / 评级 / 催化' },
];

const EQN_CHANNEL_GROUPS = [
  { id:'all', label:'全部', channels:null },
  { id:'main', label:'快讯', channels:['main'] },
  { id:'tradfi', label:'财经与美股', channels:['tradfi','tfmoves'] },
  { id:'exchange', label:'交易所上币', channels:['binance','korea','tier2','tier3','alpha','hl','earn'] },
  { id:'monitor', label:'OI与异动', channels:['oi','pricechange','major'] },
  { id:'figures', label:'人物', channels:['cz','elon'] },
];

const EQN_CHANNEL_LABELS = {
  main:'快讯', tradfi:'财经', tfmoves:'美股异动', binance:'币安公告', korea:'韩所',
  tier2:'二线所', tier3:'三线所', alpha:'Alpha', hl:'Hyperliquid', earn:'理财',
  pricechange:'价格异动', major:'加密大行情', oi:'OI异动', cz:'CZ/何一', elon:'马斯克',
};

function baseTickerFromSymbol(symbol) {
  const clean = String(symbol || '').toUpperCase().replace(/^(?:BINANCE|TV|NASDAQ|NYSE|AMEX|PYTH|LONGPORT|OKX|BYBIT|TQ):+/g, '').replace(/\.P$/, '');
  const m = /^([A-Z0-9]{1,12}?)(?:USDT|USDC|USD1|FDUSD|BUSD|USD)(?:_\d{6})?$/.exec(clean);
  if (m) return m[1];
  return clean.split(/[:/._-]/)[0] || clean;
}

function extractAiSummaryPoints(aiSummary) {
  if (!aiSummary) return [];
  if (typeof aiSummary === 'string') return aiSummary.trim() ? [aiSummary.trim()] : [];
  if (Array.isArray(aiSummary)) {
    return aiSummary.map(p => (typeof p === 'string' ? p : p?.zh || p?.text || p?.en || '')).map(s => s.trim()).filter(Boolean);
  }
  if (typeof aiSummary === 'object') {
    const pts = [];
    if (Array.isArray(aiSummary.points)) {
      for (const p of aiSummary.points) {
        const line = typeof p === 'string' ? p : (p?.zh || p?.text || p?.en || '');
        if (line.trim()) pts.push(line.trim());
      }
    }
    const overviewParas = aiSummary.overview?.zh?.paragraphs || aiSummary.zh?.paragraphs;
    if (!pts.length && Array.isArray(overviewParas)) {
      for (const p of overviewParas) {
        if (p?.text?.trim()) pts.push(p.text.trim());
      }
    }
    if (!pts.length && typeof aiSummary.zh === 'string' && aiSummary.zh.trim()) pts.push(aiSummary.zh.trim());
    if (!pts.length && typeof aiSummary.text === 'string' && aiSummary.text.trim()) pts.push(aiSummary.text.trim());
    return pts;
  }
  return [];
}

function eqnStatusInfo(status) {
  const s = status || {};
  const wsUp = s.wsState === 'connected' || s.wsState === 'open' || s.state === 'connected';
  const restUp = s.restState === 'ok' || s.restState === 'connected' || s.restState === 'polling';
  if (wsUp && restUp) return { tone:'live', label:'实时 WS+REST' };
  if (wsUp) return { tone:'live', label:'实时 WS' };
  if (restUp || s.state === 'polling' || s.state === 'fallback-rest' || s.state === 'reconnecting') {
    return { tone:'polling', label:'轮询中' };
  }
  return { tone:'offline', label:'未连接' };
}

function eqnSentimentClass(sentiment) {
  if (sentiment === 'bullish') return 'bullish';
  if (sentiment === 'bearish') return 'bearish';
  const v = Number(sentiment);
  if (Number.isFinite(v)) {
    if (v > 0.12) return 'bullish';
    if (v < -0.12) return 'bearish';
  }
  return 'neutral';
}

function matchesEqnItem(item, { scope, symbol, channelGroup }) {
  if (!item) return false;
  if (channelGroup && channelGroup !== 'all') {
    const grp = EQN_CHANNEL_GROUPS.find(g => g.id === channelGroup);
    if (grp?.channels) {
      const chs = Array.isArray(item.channels) && item.channels.length
        ? item.channels
        : item.primaryChannel ? [item.primaryChannel] : [];
      if (!chs.some(ch => grp.channels.includes(ch))) return false;
    }
  }
  if (scope === 'symbol' && symbol) {
    const base = baseTickerFromSymbol(symbol);
    const coins = Array.isArray(item.coins) ? item.coins.map(c => String(c).toUpperCase()) : [];
    if (base && coins.includes(base)) return true;
    const text = `${item.titleZh || ''} ${item.titleEn || ''} ${item.title || ''}`.toUpperCase();
    if (base && base.length >= 2 && new RegExp(`(?:^|[^A-Z0-9])${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^A-Z0-9])`).test(text)) return true;
    return false;
  }
  return true;
}

function mergeEqnItemList(existing, incoming, maxItems = 60) {
  const list = Array.isArray(existing) ? existing.slice() : [];
  const next = Array.isArray(incoming) ? incoming : [incoming];
  for (const item of next) {
    if (!item) continue;
    const idx = list.findIndex(x => (item.id && x.id === item.id) || (item.no != null && x.no === item.no));
    if (idx >= 0) list[idx] = { ...list[idx], ...item };
    else list.unshift(item);
  }
  list.sort((a, b) => (Number(b.publishedAt) || 0) - (Number(a.publishedAt) || 0));
  return list.slice(0, maxItems);
}

let researchTab='decision',integrationTab='workbench';
let eqnScopePref='all',eqnGroupPref='all';

export function mountMarketWorkbench({
  container,
  api,
  context,
  openChart,
  download,
  toast,
  mode='research',
  pineCode,
  acceptPine,
  getChart,
  getDrawings,
  onDecisionLevelsToggle,
  onFocusDrawing,
}){
  const tabs=mode==='research'
    ?[['decision','决策工作台'],['scan','市场筛选'],['multi','多周期分析'],['compare','策略比较'],['walk-forward','样本外测试'],['news','新闻与情绪']]
    :[['workbench','工作台服务'],['tradingview','TradingView 行情'],['desktop','Desktop 与 Pine'],['notifications','警报分发'],['config','接入设置']];
  container._closeEqnStream?.();
  let tab=mode==='research'?researchTab:integrationTab,serial=0,report=null;
  let decisionLevelsOn=false, lastDecisionLevels=[], eqnSource=null;
  function closeEqnStream() {
    if (eqnSource) { try { eqnSource.close(); } catch {} eqnSource = null; }
  }
  container._closeEqnStream = closeEqnStream;
  const post=(path,value)=>api(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});
  container.innerHTML=`<div class="market-workbench"><nav class="workbench-tabs" aria-label="${mode==='research'?'市场研究':'外部接入'}">${tabs.map(([id,label])=>`<button type="button" data-workbench="${id}" class="${id===tab?'selected':''}">${label}</button>`).join('')}</nav><div class="workbench-body"></div></div>`;
  const body=container.querySelector('.workbench-body');
  const alive=id=>id===serial&&body.isConnected;
  const tone=x=>Number(x)>0?' positive':Number(x)<0?' negative':'';
  const table=(columns,rows)=>!rows.length?'<p class="lab-note">暂无记录。</p>':`<div class="lab-table-wrap"><table class="lab-table"><thead><tr>${columns.map(c=>typeof c==='object'?`<th class="${c.cls||''}">${c.label}</th>`:`<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
  const warnings=items=>items?.length?`<p class="lab-note">${items.map(escape).join(' · ')}</p>`:'';
  const symbolCell=(s,i)=>`<button type="button" class="lab-symbol" data-open-symbol="${escape(s)}" data-open-interval="${escape(i||context.interval)}">${escape(s)}</button>`;
  function bindOpen(){body.querySelectorAll('[data-open-symbol]').forEach(b=>b.onclick=()=>openChart(b.dataset.openSymbol,b.dataset.openInterval));}
  function resultShell(){return '<div class="lab-result" aria-live="polite"></div><button type="button" class="quiet lab-export hidden">导出完整结果 JSON</button>';}
  function bindExport(){const b=body.querySelector('.lab-export');if(b)b.onclick=()=>{if(report)download(`chartbridge-${tab}-${Date.now()}.json`,JSON.stringify(report,null,2),'application/json');};}
  function loading(out,label){
    out.innerHTML=`<p role="status">${escape(label)}</p><div class="loading-skeleton" aria-hidden="true"></div>`;
  }
  function showError(out,message,retry){
    out.innerHTML=`<p class="lab-error" role="alert">${escape(message)} <button type="button" class="secondary">重试</button></p>`;
    out.querySelector('button').onclick=retry;
  }
  function toggleDecisionLevels(enabled, levels = lastDecisionLevels) {
    decisionLevelsOn = Boolean(enabled);
    lastDecisionLevels = Array.isArray(levels) ? levels : [];
    if (typeof onDecisionLevelsToggle === 'function') {
      onDecisionLevelsToggle(decisionLevelsOn, lastDecisionLevels);
    } else if (decisionLevelsOn) {
      drawDecisionLevels(getChart?.(), lastDecisionLevels, true);
    } else {
      clearDecisionLevels(getChart?.());
    }
    body.querySelectorAll('[data-dw-overlay]').forEach(btn => {
      btn.setAttribute('aria-pressed', String(decisionLevelsOn));
      btn.classList.toggle('active', decisionLevelsOn);
      btn.textContent = decisionLevelsOn ? '已叠加关键位' : '图上叠加关键位';
    });
  }
  async function request(button,task,render){
    if(button.disabled)return;
    const id=serial,out=body.querySelector('.lab-result'),exportButton=body.querySelector('.lab-export');
    button.disabled=true;report=null;exportButton?.classList.add('hidden');
    out.className='lab-result';loading(out,'正在读取数据…');
    try{
      const result=await task();if(!alive(id))return;
      render(result,out);report=result;
      exportButton?.classList.remove('hidden');bindOpen();
    }catch(error){
      if(alive(id))showError(out,error.message,()=>button.form?.requestSubmit ? button.form.requestSubmit(button) : button.click());
    }finally{if(alive(id))button.disabled=false;}
  }

  function normalizeSignalList(rawSignals) {
    const list = Array.isArray(rawSignals)
      ? rawSignals
      : rawSignals && typeof rawSignals === 'object'
        ? Object.entries(rawSignals).map(([k, v]) => ({ pillar: k, ...(v || {}) }))
        : [];
    return PILLAR_META.map(meta => {
      const found = list.find(item => {
        const key = String(item?.pillar || item?.id || '').toLowerCase();
        return key === meta.id || meta.aliases.includes(key);
      });
      if (!found) {
        return {
          pillar: meta.id, label: meta.label, desc: meta.desc,
          coverage: 'unavailable', stale: false, direction: 0, strength: 0, confidence: 0,
          asOf: null, evidence: ['暂未配置或服务离线'], levels: [],
        };
      }
      return {
        label: meta.label,
        desc: meta.desc,
        ...found,
        pillar: meta.id,
        coverage: found.coverage || (found.stale ? 'stale' : 'live'),
      };
    });
  }

  function renderDecisionResult(data, out) {
    const decision = data?.decision || data || {};
    const signals = normalizeSignalList(decision.pillars || data?.pillars || data?.signals || decision.signals);
    const metricsObj = decision.metrics || decision.expectancy || {};
    const band = metricsObj.winRateBand || {};
    const sizing = decision.sizing || decision.suggestedSize || decision.positionSizing || {};
    const setup = decision.setup || {};
    const grade = String(decision.grade || metricsObj.grade || 'C');
    const gradeClass = grade.startsWith('A') ? 'grade-a' : grade === 'B' ? 'grade-b' : grade === 'C' ? 'grade-c' : 'grade-avoid';
    const regime = decision.regime?.label || decision.regime?.name || (typeof decision.regime === 'string' ? decision.regime : '常规状态');
    const dirNum = Number(decision.direction ?? decision.confluence?.direction ?? decision.confluence?.netDirection ?? 0);
    const dirLabel = decision.actionLabel || (dirNum > 0.15 ? '偏多' : dirNum < -0.15 ? '偏空' : '观望 / 中性');
    const dirClass = dirNum > 0.15 ? 'bullish' : dirNum < -0.15 ? 'bearish' : 'neutral';

    const netRR = metricsObj.netRR ?? metricsObj.net_rr ?? decision.netRR ?? setup.netRR;
    const breakeven = metricsObj.breakevenWinRate ?? metricsObj.p_be ?? decision.breakevenWinRate;
    const bandLow = Array.isArray(band) ? band[0] : (band.low ?? metricsObj.pLow ?? metricsObj.p_low);
    const bandHigh = Array.isArray(band) ? band[1] : (band.high ?? metricsObj.pHigh ?? metricsObj.p_high);
    const sampleN = band.sampleSize ?? metricsObj.sampleCount ?? metricsObj.n ?? 0;
    const sampleInsufficient = Boolean(band.sampleInsufficient || metricsObj.sampleInsufficient || sampleN < 20);
    const expVal = metricsObj.expectancyR ?? metricsObj.E ?? metricsObj.expectancy;
    const suggestedRisk = sizing.suggestedRiskPct ?? decision.suggestedRiskPct ?? sizing.riskPct;

    const vetoes = Array.isArray(decision.vetoes) ? decision.vetoes : Array.isArray(decision.vetoGates) ? decision.vetoGates : [];
    const conflicts = Array.isArray(decision.conflicts) ? decision.conflicts : Array.isArray(decision.confluence?.conflicts) ? decision.confluence.conflicts : [];
    const overlayLevels = Array.isArray(decision.overlayLevels) ? decision.overlayLevels
      : Array.isArray(decision.levels) ? decision.levels
      : Array.isArray(data?.levels) ? data.levels
      : signals.flatMap(s => Array.isArray(s.levels) ? s.levels : []);
    lastDecisionLevels = overlayLevels;
    if (decisionLevelsOn) toggleDecisionLevels(true, overlayLevels);

    const drawingAudit = data?.drawingAudit || decision.drawingAudit || null;
    const catalysts = Array.isArray(decision.catalysts) ? decision.catalysts
      : signals.flatMap(s => (s.eventVetoes || []).map(v => ({
        title: typeof v === 'string' ? v : (v.title || v.label || v.reason || '风险事件'),
        pillar: s.label,
        severity: typeof v === 'object' ? (v.severity || 'warn') : 'warn',
        at: typeof v === 'object' ? (v.at || v.time || null) : null,
      })));

    const pillarHtml = signals.map(s => {
      const cov = s.coverage === 'ok' || s.coverage === 'full' ? 'live' : s.coverage;
      const dotCls = cov === 'unavailable' ? 'offline' : s.stale || cov === 'stale' || cov === 'partial' ? 'stale' : 'live';
      const dirVal = Number(s.direction) || 0;
      const strVal = Math.min(1, Math.max(0, Number(s.strength ?? Math.abs(dirVal)) || 0));
      const barPct = Math.round(Math.min(1, Math.abs(dirVal) || strVal) * 50);
      const barSide = dirVal >= 0 ? `left:50%;width:${barPct}%` : `right:50%;width:${barPct}%`;
      const barColor = dirVal > 0.08 ? 'bull' : dirVal < -0.08 ? 'bear' : 'flat';
      const bullets = (Array.isArray(s.evidence) ? s.evidence : s.summary ? [s.summary] : [])
        .slice(0, 3)
        .map(item => `<li>${escape(typeof item === 'string' ? item : item.text || item.summary || item.label || '')}</li>`)
        .join('');
      const linkHtml = s.url ? `<a class="dw-pillar-link" href="${escape(s.url)}" target="_blank" rel="noopener">详情 ↗</a>` : '';
      return `<article class="dw-pillar-card" data-coverage="${escape(dotCls)}">
        <div class="dw-pillar-head">
          <span class="dw-dot ${dotCls}" aria-hidden="true"></span>
          <strong>${escape(s.label)}</strong>
          <span class="dw-pillar-age">${cov === 'unavailable' ? '未接入' : ageText(s.asOf)}</span>
        </div>
        <div class="dw-dir-bar" title="方向 ${num(dirVal)} · 置信 ${pct1(s.confidence)}">
          <span class="dw-dir-mid"></span>
          <span class="dw-dir-fill ${barColor}" style="${barSide}"></span>
        </div>
        <ul class="dw-evidence-list">${bullets || '<li>无额外信号</li>'}</ul>
        ${linkHtml}
      </article>`;
    }).join('');

    const vetoHtml = vetoes.length
      ? vetoes.map(v => {
        const sev = (typeof v === 'object' ? v.severity || v.level : 'hard') === 'soft' ? 'soft' : 'hard';
        const msg = typeof v === 'string' ? v : (v.reason || v.message || v.label || '风控触发');
        return `<li class="dw-veto ${sev}"><span>${sev === 'hard' ? '硬否决' : '软提醒'}</span>${escape(msg)}</li>`;
      }).join('')
      : '<li class="dw-veto pass"><span>通过</span>未触发事件或结构风控否决门</li>';

    const conflictHtml = conflicts.length
      ? `<div class="dw-conflicts"><h4>跨维度分歧 (${conflicts.length})</h4><ul>${conflicts.slice(0, 4).map(c => `<li>${escape(typeof c === 'string' ? c : c.message || c.summary || '')}</li>`).join('')}</ul></div>`
      : '';

    const auditItems = Array.isArray(drawingAudit?.items) ? drawingAudit.items : [];
    const auditHtml = auditItems.length
      ? `<div class="dw-audit-list">${auditItems.slice(0, 6).map(item => `<button type="button" class="dw-audit-card" data-focus-drawing="${escape(item.id || '')}">
          <div class="dw-audit-head"><strong>${escape(item.label || item.tool || '画线')}</strong><span class="dw-pill ${escape(item.status || 'healthy')}">${escape(({healthy:'合理',warning:'注意',risk:'风险'})[item.status] || item.status || '已检')}</span></div>
          <p>${escape(item.headline || '')}</p>
          ${item.issues?.length ? `<small class="dw-issue">${escape(item.issues.slice(0, 2).join('；'))}</small>` : ''}
        </button>`).join('')}</div>`
      : '<p class="lab-note">当前标的暂无手绘画线。可在主图绘制支撑/压力、趋势线或多空仓位工具后再次体检。</p>';

    const levelRows = overlayLevels.slice(0, 8).map(lv => {
      const p = Number(lv.price ?? lv.value);
      const dist = Number.isFinite(lv.distancePct) ? `${(lv.distancePct * 100).toFixed(2)}%` : '—';
      return `<tr><td>${escape(lv.label || lv.role || '关键位')}</td><td class="num-col">${num(p)}</td><td class="num-col">${dist}</td><td>${escape(lv.source || lv.pillar || '')}</td></tr>`;
    }).join('');

    out.className = 'lab-result dw-shell';
    out.innerHTML = `<div class="dw-grid">
      <section class="dw-col dw-pillars">
        <h3>六维信号矩阵</h3>
        <div class="dw-pillar-grid">${pillarHtml}</div>
      </section>
      <section class="dw-col dw-verdict">
        <div class="dw-grade-head">
          <div class="dw-grade-badge ${gradeClass}">${escape(grade)}</div>
          <div>
            <div class="dw-verdict-title">
              <strong>${escape(data?.canonical || context.symbol)}</strong>
              <span class="dw-dir-tag ${dirClass}">${dirLabel}</span>
              <span class="dw-regime-tag">${escape(regime)}</span>
            </div>
            <p class="dw-verdict-sub">${escape(decision.headline || decision.summary || '基于已接入多维证据与历史样本的校准评估（非预测承诺）')}</p>
          </div>
        </div>
        <dl class="dw-kpi-grid">
          <div><dt>净盈亏比 (Net R:R)</dt><dd>${Number.isFinite(Number(netRR)) ? `${Number(netRR).toFixed(2)}R` : '—'}</dd></div>
          <div><dt>盈亏平衡胜率 p_be</dt><dd>${pct1(breakeven)}</dd></div>
          <div><dt>校准胜率区间 ${sampleInsufficient ? '<span class="dw-sample-warn">样本不足</span>' : ''}</dt><dd>${Number.isFinite(Number(bandLow)) && Number.isFinite(Number(bandHigh)) ? `${pct1(bandLow)}–${pct1(bandHigh)}` : '—'} <small>n=${escape(sampleN)}</small></dd></div>
          <div><dt>数学期望 E</dt><dd class="${tone(expVal).trim()}">${Number.isFinite(Number(expVal)) ? `${Number(expVal) >= 0 ? '+' : ''}${Number(expVal).toFixed(2)}R` : '—'}</dd></div>
          <div><dt>建议单笔风险</dt><dd>${Number.isFinite(Number(suggestedRisk)) ? `${Number(suggestedRisk).toFixed(2)}%` : '—'}</dd></div>
          <div><dt>入场 / 止损 / 目标</dt><dd>${setup.entry ? `${num(setup.entry)} / ${num(setup.stop)} / ${num(setup.target)}` : '自动结构估算'}</dd></div>
        </dl>
        <div class="dw-veto-box"><h4>风控否决门</h4><ul>${vetoHtml}</ul></div>
        ${conflictHtml}
        <div class="dw-actions">
          <button type="button" class="${decisionLevelsOn ? 'active' : ''}" data-dw-overlay aria-pressed="${decisionLevelsOn}">${decisionLevelsOn ? '已叠加关键位' : '图上叠加关键位'}</button>
          <button type="button" data-dw-audit>审视当前仓位画线</button>
        </div>
      </section>
      <section class="dw-col dw-context">
        <div class="dw-card-block">
          <h3>事件与催化</h3>
          ${catalysts.length ? `<ul class="dw-catalysts">${catalysts.slice(0, 6).map(c => `<li class="${escape(c.severity || 'info')}"><strong>${escape(c.title)}</strong><small>${escape(c.pillar || '')}${c.at ? ' · ' + time(c.at) : ''}</small></li>`).join('')}</ul>` : '<p class="lab-note">当前窗口未检出 24h 内高危事件否决项。</p>'}
        </div>
        <div class="dw-card-block" id="dw-drawing-audit-block">
          <h3>用户划线体检 ${drawingAudit?.count ? `<small>${drawingAudit.count} 项</small>` : ''}</h3>
          ${auditHtml}
        </div>
        ${levelRows ? `<div class="dw-card-block"><h3>多维关键价位 (${overlayLevels.length})</h3>${table(['价位名称',{label:'价格',cls:'num-col'},{label:'距现价',cls:'num-col'},'来源'], [levelRows])}</div>` : ''}
      </section>
    </div>${warnings(decision.warnings || data?.warnings)}`;

    out.querySelectorAll('[data-dw-overlay]').forEach(btn => {
      btn.onclick = () => toggleDecisionLevels(!decisionLevelsOn, overlayLevels);
    });
    out.querySelectorAll('[data-dw-audit]').forEach(btn => {
      btn.onclick = () => out.querySelector('#dw-drawing-audit-block')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    out.querySelectorAll('[data-focus-drawing]').forEach(btn => {
      btn.onclick = () => { if (btn.dataset.focusDrawing) onFocusDrawing?.(btn.dataset.focusDrawing); };
    });
  }

  function decisionWorkbench() {
    const drawings = typeof getDrawings === 'function' ? (getDrawings() || []) : [];
    const activePos = drawings.find(d => d && (d.name === 'longPosition' || d.name === 'shortPosition'));
    const defaultDir = activePos ? (activePos.name === 'longPosition' ? 'long' : 'short') : 'auto';
    const defaultEntry = activePos?.points?.[0]?.value ?? '';
    const defaultStop = activePos?.points?.[1]?.value ?? '';
    const defaultTarget = activePos?.points?.[2]?.value ?? '';
    body.innerHTML = `<form class="lab-form dw-bar">
      <span class="dw-symbol-pill">${escape(context.symbol)} · ${escape(context.interval.toUpperCase())}</span>
      ${select('direction', '交易方向', [['auto','自动判断'],['long','做多 (Long)'],['short','做空 (Short)']], defaultDir)}
      ${field('entry', '入场价 (可选)', defaultEntry, 'number', 'step="any" placeholder="自动"')}
      ${field('stop', '止损价 (可选)', defaultStop, 'number', 'step="any" placeholder="结构位"')}
      ${field('target', '目标价 (可选)', defaultTarget, 'number', 'step="any" placeholder="关键阻力/支撑"')}
      <button type="submit" class="primary">运行综合决策</button>
      <button type="button" data-dw-overlay aria-pressed="${decisionLevelsOn}" class="${decisionLevelsOn ? 'active' : ''}">${decisionLevelsOn ? '已叠加关键位' : '图上叠加关键位'}</button>
    </form>${resultShell()}`;
    bindExport();
    const form = body.querySelector('form');
    const submitBtn = form.querySelector('[type=submit]');
    body.querySelector('[data-dw-overlay]').onclick = () => toggleDecisionLevels(!decisionLevelsOn, lastDecisionLevels);
    form.onsubmit = e => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(form));
      const latestDrawings = typeof getDrawings === 'function' ? (getDrawings() || []) : [];
      const setup = {};
      if (v.direction && v.direction !== 'auto') setup.direction = v.direction;
      if (v.entry !== '' && Number.isFinite(Number(v.entry))) setup.entry = Number(v.entry);
      if (v.stop !== '' && Number.isFinite(Number(v.stop))) setup.stop = Number(v.stop);
      if (v.target !== '' && Number.isFinite(Number(v.target))) setup.target = Number(v.target);
      const payload = {
        symbol: context.symbol,
        interval: context.interval,
        drawings: latestDrawings,
        ...(Object.keys(setup).length ? { setup } : {}),
      };
      request(submitBtn, () => post('/api/workbench/decision', payload), renderDecisionResult);
    };
    form.requestSubmit(submitBtn);
  }

  async function workbenchServices() {
    const id = serial;
    loading(body, '检查 6 维工作台外部服务连通性…');
    try {
      const [health, cfg] = await Promise.all([
        api('/api/workbench/health').catch(err => ({ ok: false, error: err.message, adapters: [] })),
        api('/api/integrations/config').catch(() => ({})),
      ]);
      if (!alive(id)) return;
      const adapters = Array.isArray(health.services)
        ? health.services
        : Array.isArray(health.adapters)
        ? health.adapters
        : health.services && typeof health.services === 'object'
          ? Object.entries(health.services).map(([k, v]) => ({ id: k, ...(v || {}) }))
          : [];
      const urls = cfg.workbenchUrls || {};
      const rows = adapters.map(a => {
        const st = a.status || (a.ok ? 'online' : a.configured === false ? 'unconfigured' : 'offline');
        const dotCls = st === 'online' || st === 'ok' || st === 'live' || st === 'connected' ? 'live' : st === 'degraded' || st === 'stale' || st === 'polling' || st === 'reconnecting' ? 'stale' : 'offline';
        const statusMap = {online:'在线',ok:'在线',live:'在线',connected:'实时在线',polling:'轮询中',reconnecting:'重连中',degraded:'降级',stale:'缓存过期',unconfigured:'未配置',offline:'离线',disabled:'已停用'};
        const extra = [
          a.wsState ? `WS:${a.wsState}` : '',
          a.restState ? `REST:${a.restState}` : '',
          Number.isFinite(a.buffered) ? `缓存 ${a.buffered} 条` : '',
        ].filter(Boolean).join(' · ');
        const detailText = a.lastMessageAt
          ? `${ageText(a.lastMessageAt)}${extra ? ' · ' + extra : ''}`
          : a.asOf ? ageText(a.asOf) : (extra || a.detail || a.error || '—');
        return `<tr>
          <td><span class="dw-dot ${dotCls}"></span> ${escape(a.label || a.name || a.id)}</td>
          <td>${escape(statusMap[st] || st)}</td>
          <td class="num-col">${Number.isFinite(a.latencyMs) ? `${Math.round(a.latencyMs)} ms` : '—'}</td>
          <td>${escape(detailText)}</td>
          <td><small>${escape(a.url || a.source || '本机 / 环境变量')}</small></td>
        </tr>`;
      });
      body.innerHTML = `<div class="lab-toolbar">
        <strong>多维决策工作台服务健康</strong>
        <button type="button" data-wb-refresh>刷新健康检查</button>
      </div>
      ${health.error ? `<p class="lab-error">${escape(health.error)}</p>` : ''}
      ${table(['服务模块','状态',{label:'延迟',cls:'num-col'},'数据时效 / 说明','端点来源'], rows)}
      <form class="lab-form dw-url-form">
        ${field('optionsUrl','期权服务 URL (Mac / Tailscale)', urls.optionsUrl || cfg.optionsUrl || '', 'url', 'placeholder="http://mac:xxxx"')}
        ${field('fundingUrl','资金费率服务 URL', urls.fundingUrl || cfg.fundingUrl || '', 'url', 'placeholder="http://mac:xxxx"')}
        ${field('fresearchUrl','FResearch 研报服务 URL', urls.fresearchUrl || cfg.fresearchUrl || '', 'url', 'placeholder="http://127.0.0.1:8081"')}
        ${field('dailytradeUrl','DailyTrade 服务 URL', urls.dailytradeUrl || cfg.dailytradeUrl || '', 'url', 'placeholder="http://mac:xxxx"')}
        ${field('equationNewsWsUrl','方程式快讯 WS URL', urls.equationNewsWsUrl || cfg.equationNewsWsUrl || '', 'text', 'placeholder="wss://api.eqn.news/public/ws"')}
        ${field('equationNewsRestUrl','方程式快讯 REST URL', urls.equationNewsRestUrl || cfg.equationNewsRestUrl || '', 'url', 'placeholder="https://api.eqn.news/public/v1/news"')}
        <button type="submit" class="primary">保存工作台地址</button>
      </form>
      <p class="lab-note">本机 Windows 服务（8791 币安监控 / 8792 长桥 / 8787 情绪面板 / stock_plan）及方程式实时快讯（api.eqn.news）默认自动发现；Mac 端服务通过 Tailscale 地址或主机环境变量接入，未配置时自动降级，不影响其余维度运行。</p>`;
      body.querySelector('[data-wb-refresh]').onclick = () => void workbenchServices();
      body.querySelector('.dw-url-form').onsubmit = async e => {
        e.preventDefault();
        const f = e.currentTarget, v = Object.fromEntries(new FormData(f)), btn = f.querySelector('[type=submit]');
        btn.disabled = true;
        try {
          const workbenchUrls = {
            optionsUrl: v.optionsUrl.trim(),
            fundingUrl: v.fundingUrl.trim(),
            fresearchUrl: v.fresearchUrl.trim(),
            dailytradeUrl: v.dailytradeUrl.trim(),
            equationNewsWsUrl: v.equationNewsWsUrl.trim(),
            equationNewsRestUrl: v.equationNewsRestUrl.trim(),
          };
          await api('/api/integrations/config', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ workbenchUrls }),
          });
          toast('工作台服务地址已保存。');
          await workbenchServices();
        } catch (err) {
          toast(err.message);
          btn.disabled = false;
        }
      };
    } catch (e) {
      if (alive(id)) showError(body, e.message, workbenchServices);
    }
  }

  const metrics=r=>`<strong class="${tone(r.totalReturn).trim()}">${pct(r.totalReturn)}</strong> · 最大回撤 <span class="${r.maxDrawdown>0?'negative':''}">${pct(r.maxDrawdown)}</span> · ${r.tradeCount} 笔 · 费用 ${num(r.totalFees)}`;
  function renderRows(r,out){
    const rows=r.rows||[r.result];
    const screener=r.kind==='screener';
    const columns=['品种 / 周期',...['收盘价','涨跌幅','RSI',screener?'成交量':'量比','趋势分数','数据时间'].map(label=>({label,cls:'num-col'}))];
    const cells=rows.map(row=>{
      if(row.ok===false)return `<tr><td>${escape(row.interval)}</td><td colspan="6" class="lab-error">${escape(row.error)}</td></tr>`;
      const change=screener?row.change:row.changePercent;
      const volume=screener?row.volume:row.volumeRatio;
      const score=screener?row['Recommend.All']:row.score;
      const source=row.source?.providerName||row.source?.provider||r.source||'';
      return `<tr><td>${symbolCell(row.symbol||context.symbol,row.interval)} <small>${escape(row.interval||'')}</small></td>
        <td class="num-col">${num(screener?row.close:row.lastClose)}</td>
        <td class="num-col${tone(change)}">${Number.isFinite(change)?num(change)+'%':'—'}</td>
        <td class="num-col">${num(screener?row.RSI:row.rsi)}</td>
        <td class="num-col">${num(volume)}</td>
        <td class="num-col${tone(score)}">${num(score)}</td>
        <td class="num-col">${time(row.to)}<small>${escape(source)}</small></td></tr>`;
    });
    out.className='lab-result';
    out.innerHTML=table(columns,cells)+warnings([...(r.warnings||[]),...rows.flatMap(row=>row.warnings||[]),...(r.errors||[]).map(e=>`${e.symbol||e.part}：${e.error||e.message}`)]);
    if(r.coverage)out.innerHTML+=`<p class="lab-note">有效周期 ${r.coverage.available} / ${r.coverage.requested} · 综合方向 ${num(r.agreement)} · ${r.partial?'部分周期取数失败':'各周期已返回'}</p>`;
  }
  function renderNews(r,out){out.className='lab-result';out.innerHTML=`<p>实体情绪均值 <strong class="${tone(r.sentiment).trim()}">${num(r.sentiment)}</strong> · ${r.sentimentSamples} 个有效实体样本</p>`+(r.articles?.map(a=>`<article class="lab-news"><a href="${escape(a.url||'#')}" target="_blank" rel="noopener noreferrer">${escape(a.title)}</a><small>${escape(a.source)} · ${time(a.publishedAt)}</small><p>${escape(a.description||'')}</p></article>`).join('')||'<p>此查询没有返回新闻。</p>')+warnings(r.warnings);}
  function renderCompare(r,out){out.className='lab-result';out.innerHTML=table([`策略 · ${escape(r.data.symbol)} · ${escape(r.data.interval.toUpperCase())}`,{label:'收益',cls:'num-col'},{label:'最大回撤',cls:'num-col'},{label:'交易数',cls:'num-col'},{label:'胜率',cls:'num-col'},{label:'费用',cls:'num-col'},'明细'],r.results.map((x,i)=>`<tr><td>${escape(x.label)}</td><td class="num-col${tone(x.metrics.totalReturn)}">${pct(x.metrics.totalReturn)}</td><td class="num-col${x.metrics.maxDrawdown>0?' negative':''}">${pct(x.metrics.maxDrawdown)}</td><td class="num-col">${x.metrics.tradeCount}</td><td class="num-col">${pct(x.metrics.winRate)}</td><td class="num-col">${num(x.metrics.totalFees)}</td><td><button type="button" data-trades="${i}">查看</button></td></tr>`))+warnings([`样本 ${time(r.data.from)} 至 ${time(r.data.to)}，${r.data.usedBars} 根，${r.data.source.providerName||r.data.source.provider||'历史数据'}。`,...r.warnings])+`<div class="lab-trades"></div>`;out.querySelectorAll('[data-trades]').forEach(b=>b.onclick=()=>{const x=r.results[Number(b.dataset.trades)];out.querySelector('.lab-trades').innerHTML=`<p>${escape(x.label)} · ${metrics(x.metrics)}</p>`+table(['入场时间','出场时间',{label:'入场价',cls:'num-col'},{label:'出场价',cls:'num-col'},{label:'净盈亏',cls:'num-col'},'退出原因'],x.trades.map(t=>`<tr><td>${time(t.entryTimestamp)}</td><td>${time(t.exitTimestamp)}</td><td class="num-col">${num(t.entryPrice)}</td><td class="num-col">${num(t.exitPrice)}</td><td class="num-col${tone(t.pnl)}">${num(t.pnl)}</td><td>${escape(t.exitReason)}</td></tr>`))+warnings(x.warnings);});}
  function renderForward(r,out){out.className='lab-result';out.innerHTML=`<p>${escape(r.data.symbol)} · ${escape(r.data.interval.toUpperCase())} · 连续样本外收益 <strong class="${tone(r.totalReturn).trim()}">${pct(r.totalReturn)}</strong> · 期末权益 ${num(r.finalEquity)} · 未纳入尾部 ${r.unusedBars} 根</p>`+table(['训练截止','测试区间','训练选出的策略',{label:'训练收益',cls:'num-col'},{label:'样本外收益',cls:'num-col'},{label:'测试交易',cls:'num-col'}],r.windows.map(w=>`<tr><td>${time(w.trainTo)}</td><td>${time(w.testFrom)}<small>${time(w.testTo)}</small></td><td>${escape(w.skipped?w.reason:STRATEGIES[w.selected])}</td><td class="num-col${tone(w.trainingReturn)}">${pct(w.trainingReturn)}</td><td class="num-col${tone(w.testReturn)}">${pct(w.testReturn)}</td><td class="num-col">${w.result?.metrics.tradeCount??'—'}</td></tr>`))+warnings(r.warnings);}
  function equationNewsView() {
    const id = serial;
    let scope = eqnScopePref;
    let channelGroup = eqnGroupPref;
    let eqnItems = [];
    let eqnStatus = null;
    let freshIds = new Set();

    const groupPills = EQN_CHANNEL_GROUPS.map(g =>
      `<button type="button" class="eqn-pill${g.id === channelGroup ? ' selected' : ''}" data-eqn-group="${g.id}" aria-pressed="${g.id === channelGroup}">${escape(g.label)}</button>`
    ).join('');

    body.innerHTML = `<section class="eqn-section" aria-label="方程式实时快讯">
      <div class="eqn-header">
        <div class="eqn-title-group">
          <h3>方程式实时快讯 <small>Equation News</small></h3>
          <span class="eqn-status-pill" data-tone="offline" data-eqn-status>连接中…</span>
        </div>
        <div class="eqn-controls">
          <div class="eqn-scope" role="group" aria-label="快讯范围">
            <button type="button" data-eqn-scope="symbol" class="${scope === 'symbol' ? 'selected' : ''}" aria-pressed="${scope === 'symbol'}">当前品种 (${escape(baseTickerFromSymbol(context.symbol))})</button>
            <button type="button" data-eqn-scope="all" class="${scope === 'all' ? 'selected' : ''}" aria-pressed="${scope === 'all'}">全部快讯</button>
          </div>
          <button type="button" class="secondary eqn-refresh-btn" data-eqn-refresh>刷新</button>
        </div>
      </div>
      <div class="eqn-filters" role="group" aria-label="频道筛选">${groupPills}</div>
      <div class="eqn-feed" aria-live="polite"><p class="lab-note">正在读取方程式实时快讯…</p></div>
    </section>
    <details class="eqn-legacy-marketaux">
      <summary>Marketaux 历史新闻与实体情绪检索</summary>
      <form class="lab-form">${field('symbols','新闻品种',context.symbol)}${field('language','语言','en')}${field('limit','新闻条数',10,'number','min="1" max="50"')}<button class="primary" type="submit">查询 Marketaux</button></form>
      ${resultShell()}
    </details>`;
    bindExport();

    const statusEl = body.querySelector('[data-eqn-status]');
    const feedEl = body.querySelector('.eqn-feed');

    function renderStatus(st) {
      eqnStatus = st || eqnStatus;
      const info = eqnStatusInfo(eqnStatus);
      statusEl.dataset.tone = info.tone;
      statusEl.textContent = info.label;
      const parts = [];
      if (eqnStatus?.wsState) parts.push(`WS: ${eqnStatus.wsState}`);
      if (eqnStatus?.restState) parts.push(`REST: ${eqnStatus.restState}`);
      if (Number.isFinite(eqnStatus?.buffered)) parts.push(`缓存 ${eqnStatus.buffered} 条`);
      if (eqnStatus?.lastMessageAt) parts.push(`最近 ${ageText(eqnStatus.lastMessageAt)}`);
      if (eqnStatus?.lastError) parts.push(`错误: ${eqnStatus.lastError}`);
      statusEl.title = parts.join(' · ') || info.label;
    }

    function renderFeed() {
      if (!eqnItems.length) {
        feedEl.innerHTML = `<p class="lab-note">${scope === 'symbol' ? `暂无与 ${escape(context.symbol)} 相关的方程式快讯，可切换至「全部快讯」查看全市场实时动态。` : '当前筛选条件下暂无快讯。'}</p>`;
        return;
      }
      feedEl.innerHTML = eqnItems.map(item => {
        const ch = item.primaryChannel || (Array.isArray(item.channels) ? item.channels[0] : 'main') || 'main';
        const chLabel = EQN_CHANNEL_LABELS[ch] || ch;
        const sentCls = eqnSentimentClass(item.sentiment);
        const isHigh = item.severity === 'high';
        const isFresh = item.id && freshIds.has(item.id);
        const titleText = item.titleZh || item.title || item.titleEn || '';
        const link = item.url || item.sourceUrl || '';
        const coins = (Array.isArray(item.coins) ? item.coins : []).slice(0, 6);
        const aiPts = extractAiSummaryPoints(item.aiSummary);
        const titleHtml = link
          ? `<a class="eqn-card-title" href="${escape(link)}" target="_blank" rel="noopener noreferrer">${escape(titleText)}</a>`
          : `<span class="eqn-card-title">${escape(titleText)}</span>`;
        const coinsHtml = coins.length
          ? `<div class="eqn-coins">${coins.map(c => `<span class="eqn-coin">${escape(c)}</span>`).join('')}</div>`
          : '';
        const aiHtml = aiPts.length
          ? `<details class="eqn-ai-summary"><summary>AI 要点 (${aiPts.length})</summary><ul>${aiPts.slice(0, 5).map(p => `<li>${escape(p)}</li>`).join('')}</ul></details>`
          : '';
        return `<article class="eqn-card${isHigh ? ' high' : ''}${isFresh ? ' fresh' : ''}" data-eqn-id="${escape(item.id || '')}">
          <div class="eqn-card-meta">
            <span class="eqn-sent-dot ${sentCls}" title="情绪：${sentCls === 'bullish' ? '偏多' : sentCls === 'bearish' ? '偏空' : '中性'}"></span>
            <span class="eqn-channel-badge" data-channel="${escape(ch)}">${escape(chLabel)}</span>
            ${isHigh ? '<span class="eqn-high-badge">高影响</span>' : ''}
            ${item.sourceName && item.sourceName !== chLabel ? `<span class="eqn-source">${escape(item.sourceName)}</span>` : ''}
            <time class="eqn-time" title="${escape(time(item.publishedAt))}">${escape(ageText(item.publishedAt))}</time>
          </div>
          ${titleHtml}
          ${coinsHtml}
          ${aiHtml}
        </article>`;
      }).join('');
    }

    async function fetchRest() {
      const params = new URLSearchParams({ limit: '40' });
      if (scope === 'symbol' && context.symbol) params.set('symbol', context.symbol);
      if (channelGroup && channelGroup !== 'all') params.set('channelGroup', channelGroup);
      try {
        const res = await api('/api/news/equation?' + params.toString());
        if (!alive(id)) return;
        if (res?.status) renderStatus(res.status);
        eqnItems = Array.isArray(res?.items) ? res.items : [];
        freshIds = new Set();
        renderFeed();
      } catch (err) {
        if (!alive(id)) return;
        renderStatus({ state: 'offline', lastError: err.message });
        feedEl.innerHTML = `<p class="lab-error" role="alert">方程式快讯暂不可用：${escape(err.message)} <button type="button" class="secondary" data-eqn-retry>重试</button></p>`;
        feedEl.querySelector('[data-eqn-retry]')?.addEventListener('click', () => void fetchRest());
      }
    }

    function connectStream() {
      closeEqnStream();
      try {
        const src = openEventSource('/api/news/equation/events', ['snapshot', 'news', 'status']);
        eqnSource = src;
        const guard = () => {
          if (!alive(id)) {
            src.close();
            if (eqnSource === src) eqnSource = null;
            return false;
          }
          return true;
        };
        src.addEventListener('status', ev => {
          if (!guard()) return;
          try {
            const payload = JSON.parse(ev.data);
            renderStatus(payload?.status || payload);
          } catch {}
        });
        src.addEventListener('snapshot', ev => {
          if (!guard()) return;
          try {
            const payload = JSON.parse(ev.data);
            if (payload?.status) renderStatus(payload.status);
            if (Array.isArray(payload?.items) && !eqnItems.length) {
              eqnItems = payload.items.filter(it => matchesEqnItem(it, { scope, symbol: context.symbol, channelGroup })).slice(0, 40);
              renderFeed();
            }
          } catch {}
        });
        src.addEventListener('news', ev => {
          if (!guard()) return;
          try {
            const payload = JSON.parse(ev.data);
            const item = payload?.item || payload;
            if (!item || !matchesEqnItem(item, { scope, symbol: context.symbol, channelGroup })) return;
            if (item.id) freshIds.add(item.id);
            eqnItems = mergeEqnItemList(eqnItems, item, 60);
            renderFeed();
          } catch {}
        });
      } catch {}
    }

    body.querySelectorAll('[data-eqn-scope]').forEach(btn => {
      btn.onclick = () => {
        scope = btn.dataset.eqnScope;
        eqnScopePref = scope;
        body.querySelectorAll('[data-eqn-scope]').forEach(b => {
          const active = b.dataset.eqnScope === scope;
          b.classList.toggle('selected', active);
          b.setAttribute('aria-pressed', String(active));
        });
        void fetchRest();
      };
    });
    body.querySelectorAll('[data-eqn-group]').forEach(btn => {
      btn.onclick = () => {
        channelGroup = btn.dataset.eqnGroup;
        eqnGroupPref = channelGroup;
        body.querySelectorAll('[data-eqn-group]').forEach(b => {
          const active = b.dataset.eqnGroup === channelGroup;
          b.classList.toggle('selected', active);
          b.setAttribute('aria-pressed', String(active));
        });
        void fetchRest();
      };
    });
    body.querySelector('[data-eqn-refresh]').onclick = () => void fetchRest();

    // Preserve legacy Marketaux search inside the collapsible details block
    const marketauxForm = body.querySelector('.eqn-legacy-marketaux form');
    marketauxForm.onsubmit = e => {
      e.preventDefault();
      const form = e.currentTarget, v = Object.fromEntries(new FormData(form)), button = form.querySelector('button');
      const input = { symbols: v.symbols.split(',').map(s => s.trim()).filter(Boolean), language: v.language, limit: Number(v.limit) };
      request(button, () => post('/api/lab/news', input), renderNews);
    };

    void fetchRest();
    connectStream();
  }

  function research(){
    if(tab==='decision'){decisionWorkbench();return;}
    if(tab==='news'){equationNewsView();return;}
    const current=field('symbol','品种',context.symbol),period=select('interval','周期',periods,context.interval),limit=field('limit','历史根数',800,'number','min="50" max="5000"');
    let html='';
    if(tab==='scan')html=`${select('universe','筛选范围',[['watchlist','当前自选'],['america','美股全市场'],['crypto','加密全市场'],['forex','外汇'],['hongkong','港股'],['china','A 股'],['futures','期货']], 'watchlist')}${period}${select('sort','排序',[['change','涨跌幅'],['volume','成交量 / 量比'],['rsi','RSI'],['trend','趋势分数']],'change')}${select('direction','顺序',[['desc','从高到低'],['asc','从低到高']],'desc')}${field('query','名称筛选','')}${field('minVolumeRatio','自选最低量比',0,'number','min="0" max="100" step="0.1"')}`;
    if(tab==='multi')html=`${current}${field('intervals','比较周期','15m,1h,4h,1d')}${limit}<label class="lab-check"><input type="checkbox" name="combined">同时读取新闻</label>`;
    if(tab==='compare'||tab==='walk-forward')html=`${current}${period}${limit}${field('initialCapital','本金',100000,'number','min="1"')}${field('feeBps','单边费率 bp',10,'number','min="0" max="999" step="0.1"')}${field('slippageBps','单边滑点 bp',5,'number','min="0" max="999" step="0.1"')}${field('stopPct','止损 %',0,'number','min="0" max="99" step="0.1"')}${field('targetPct','止盈 %',0,'number','min="0" max="99" step="0.1"')}${field('trailingPct','跟踪止损 %',0,'number','min="0" max="99" step="0.1"')}${field('atrStop','ATR 止损倍数',0,'number','min="0" max="100" step="0.1"')}${field('maxHoldBars','最多持仓柱数',0,'number','min="0" max="5000"')}${tab==='walk-forward'?field('trainBars','初始训练根数',250,'number','min="30"')+field('testBars','每段测试根数',100,'number','min="10"'):''}<details><summary>信号参数</summary><div class="lab-form">${[['fast','快速 EMA'],['slow','慢速 EMA'],['period','通道周期'],['rsiPeriod','RSI 周期'],['oversold','超卖阈值'],['overbought','超买阈值'],['multiplier','通道倍数']].map(([k,label])=>field(k,label,LAB_DEFAULTS[k],'number','step="any"')).join('')}</div></details><fieldset class="lab-strategies"><legend>参与策略</legend>${Object.entries(STRATEGIES).map(([id,label])=>`<label><input name="strategy" type="checkbox" value="${id}" checked>${escape(label)}</label>`).join('')}</fieldset>`;
    body.innerHTML=`<form class="lab-form">${html}<button class="primary" type="submit">${tab==='scan'?'开始筛选':tab==='compare'?'比较策略':tab==='walk-forward'?'运行样本外测试':'查询分析'}</button></form>${tab==='compare'||tab==='walk-forward'?'<p class="lab-note">0 表示不启用该退出条件。信号在收盘确认、下一根开盘成交；同时命中止盈止损时先按止损。策略比较为同区间研究，样本外测试按此前数据选策略。</p>':''}${resultShell()}`;bindExport();
    body.querySelector('form').onsubmit=e=>{e.preventDefault();const form=e.currentTarget,v=Object.fromEntries(new FormData(form)),button=form.querySelector('button'),kind=tab==='multi'&&v.combined?'combined':tab;let input;
      if(tab==='scan')input=v.universe==='watchlist'?{symbols:context.watchlist.filter(s=>!s.startsWith('CSV:')).slice(0,30),query:v.query,interval:v.interval,sort:v.sort,direction:v.direction,minVolumeRatio:Number(v.minVolumeRatio)}:{market:v.universe,interval:v.interval,sort:{rsi:'RSI',trend:'Recommend.All'}[v.sort]||v.sort,direction:v.direction,query:v.query};
      else if(tab==='multi')input={symbol:v.symbol,intervals:v.intervals.split(',').map(s=>s.trim()).filter(Boolean),limit:Number(v.limit)};
      else input={symbol:v.symbol,interval:v.interval,limit:Number(v.limit),strategies:new FormData(form).getAll('strategy'),options:Object.fromEntries(['initialCapital','feeBps','slippageBps','stopPct','targetPct','trailingPct','atrStop','maxHoldBars','fast','slow','period','rsiPeriod','oversold','overbought','multiplier'].map(k=>[k,Number(v[k])])),...(tab==='walk-forward'?{trainBars:Number(v.trainBars),testBars:Number(v.testBars)}:{})};
      request(button,()=>post(`/api/lab/${tab==='scan'&&v.universe!=='watchlist'?'screener':kind}`,input),(r,out)=>{
        if(kind==='combined'){out.innerHTML='<div class="lab-technical"></div><div class="lab-news-result"></div>';if(r.technical)renderRows(r.technical,out.firstElementChild);if(r.news)renderNews(r.news,out.lastElementChild);out.innerHTML+=warnings(r.errors.map(e=>e.message));}
        else (tab==='compare'?renderCompare:tab==='walk-forward'?renderForward:renderRows)(r,out);
      });
    };
  }
  function tradingview(){
    body.innerHTML=`<form class="lab-form">${select('kind','功能',[['search','查找品种'],['quote','当前报价'],['indicators','指标与策略报告'],['search-indicators','搜索指标'],['private-indicators','我的私有指标'],['layout','读取布局图形']],'search')}${field('query','搜索词','TSLA')}${field('symbol','交易所代码','NASDAQ:TSLA')}${select('interval','周期',periods,context.interval)}${field('indicator','指标 ID','Volume@tv-basicstudies-241')}${field('id','布局 ID','')}<button type="submit" class="primary">查询 TradingView</button><button type="button" data-tv-open>在主图打开</button></form><p class="lab-note">市场代码保留 TV: 前缀，主图、行情更新和本地行情分别标明来源。私有指标与部分策略需要账户权限。</p>${resultShell()}`;bindExport();
    body.querySelector('[data-tv-open]').onclick=()=>{const f=body.querySelector('form');openChart('TV:'+f.elements.symbol.value.replace(/^TV:/,''),f.elements.interval.value);};
    body.querySelector('form').onsubmit=e=>{e.preventDefault();const v=Object.fromEntries(new FormData(e.currentTarget)),button=e.currentTarget.querySelector('[type=submit]');let a=v.kind==='search'||v.kind==='search-indicators'?{query:v.query}:v.kind==='layout'?{id:v.id}:v.kind==='private-indicators'?{}:v.kind==='quote'?{symbol:v.symbol}:{symbol:v.symbol,interval:v.interval,indicator:v.indicator};
      request(button,()=>post(`/api/integrations/tradingview/${v.kind}`,a),(r,out)=>{out.className='lab-result';if(r.results)out.innerHTML=table(['代码 / ID','名称'],r.results.map(x=>`<tr><td>${v.kind==='search'?symbolCell(`TV:${x.id||x.full_name||[x.exchange,x.symbol].filter(Boolean).join(':')}`):escape(x.id||x.scriptIdPart||x.name)}</td><td>${escape(x.description||x.name||x.title)}</td></tr>`));else if(r.quote)out.innerHTML=`<p>${symbolCell('TV:'+r.symbol)} · 最新价 ${num(r.quote.lp)} · 涨跌 <span class="${tone(r.quote.chp).trim()}">${num(r.quote.chp)}%</span> · 时间 ${time(r.quote.lp_time*1000)}</p>`;else if(r.values){const keys=[...new Set(r.values.slice(-50).flatMap(x=>Object.keys(x)))].slice(0,12);out.innerHTML=table(keys.map(k=>k==='$time'?escape(k):{label:escape(k),cls:'num-col'}),r.values.slice(-50).map(x=>`<tr>${keys.map(k=>`<td${k==='$time'?'':' class="num-col"'}>${k==='$time'?time(x[k]*1000):num(x[k])}</td>`).join('')}</tr>`))+`<details><summary>策略报告与绘图</summary><pre>${escape(JSON.stringify({strategy:r.strategyReport,graphics:r.graphics},null,2))}</pre></details>`;}else out.innerHTML=`<pre>${escape(JSON.stringify(r,null,2))}</pre>`;});};
  }
  async function desktop(){const id=serial;loading(body,'检查本机 TradingView Desktop…');try{const data=await api('/api/integrations/desktop');if(!alive(id))return;
    body.innerHTML=`<p class="${data.connected?'':'lab-note'}">${escape(data.message)}</p><form class="lab-form">${select('targetId','目标图表',data.tabs.map(t=>[t.id,t.title]),data.tabs[0]?.id)}${select('action','操作',data.actions.map(a=>[a.id,a.label]),'state')}<div class="desktop-fields"></div><button type="submit" class="primary">执行操作</button></form><p class="lab-note">操作作用于所选 TradingView 窗口。写入 Pine 后可独立编译、检查错误和读取策略报告。</p>${resultShell()}`;bindExport();
    const form=body.querySelector('form');function fields(){const entry=data.actions.find(a=>a.id===form.elements.action.value);body.querySelector('.desktop-fields').innerHTML=entry.fields.map(f=>f.type==='source'?`<label>Pine 源码<textarea name="source" aria-label="Desktop Pine 源码" spellcheck="false">${escape(pineCode())}</textarea></label>`:field(f.name,({symbol:'品种',timeframe:'周期代码',date:'回放起点',speed:'每步毫秒',name:'名称',index:'标签序号',layout:'布局代码',entity_id:'图形 ID',region:'截图范围 chart / full',count:'K 线条数',max_trades:'交易条数'}[f.name]||f.name),f.name==='symbol'?'NASDAQ:TSLA':f.name==='date'?new Date().toISOString().slice(0,10):f.type==='number'?(f.name==='index'?0:100):f.name==='region'?'chart':f.name==='speed'?'1000':f.name==='timeframe'?'D':f.name==='layout'?'s':'',f.type==='number'?'number':'text')).join('');}form.elements.action.onchange=fields;fields();
    form.onsubmit=e=>{e.preventDefault();const v=Object.fromEntries(new FormData(form)),action=v.action,entry=data.actions.find(a=>a.id===action),input=Object.fromEntries(entry.fields.map(f=>[f.name,f.type==='number'?Number(v[f.name]):v[f.name]]));request(form.querySelector('button'),()=>post('/api/integrations/desktop',{action,input,...(v.targetId?{targetId:v.targetId}:{})}),(r,out)=>{out.className='lab-result';out.innerHTML=`<pre>${escape(JSON.stringify(r,null,2))}</pre>`;if(action==='capture'&&r.image){out.replaceChildren();const img=document.createElement('img');img.alt='TradingView 当前图表截图';img.src='data:image/png;base64,'+r.image.data;img.style.maxWidth='100%';out.append(img);}if(action==='pine-compile')out.insertAdjacentHTML('afterbegin',`<p>${escape(r.message)} · 编译：${r.compiled===true?'通过':r.compiled===false?'失败':'未确认'} · 图表应用：${r.chart_applied===true?'已确认':r.chart_applied===false?'未添加':'未确认'}</p>`);if(action==='pine-save'||action==='pane-layout')out.insertAdjacentHTML('afterbegin',`<p>${escape(r.message)}</p>`);if(action==='pine-read'||action==='pine-source'){const code=r.source||r.code;if(code){const b=document.createElement('button');b.textContent='载入图桥 Pine 编辑器';b.onclick=()=>acceptPine(code);out.prepend(b);}}});};
  }catch(e){if(alive(id))showError(body,e.message,desktop);}}
  async function notifications(){const id=serial;loading(body,'读取警报分发记录…');try{const [log,hook]=await Promise.all([api('/api/integrations/log'),api('/api/integrations/webhook')]);if(!alive(id))return;
    body.innerHTML=`<div class="lab-toolbar"><strong>外部警报 ${hook.enabled?'已启用':'未启用'}</strong><button type="button" data-refresh>刷新记录</button></div><details><summary>TradingView Webhook 配置</summary><p>${escape(hook.notice)}</p><label>接收路径<input readonly aria-label="Webhook 接收路径" value="${escape(hook.path)}"></label><pre>${escape(JSON.stringify({...hook.example,price:undefined},null,2))}</pre><p class="lab-note">将路径接到你已有的公开 HTTPS 域名后。id 应唯一标识一次触发；同 ID 重试不会重复分发。可在 JSON 中加入数字 price 或渠道 ID 数组 channels。不填写渠道时使用所有已启用渠道。</p></details>`+table(['时间 / 来源','品种 / 消息','分发状态'],log.events.map(event=>`<tr><td>${time(event.created)}<small>${escape(event.source)}</small></td><td>${escape(event.symbol)}<small>${escape(event.message)}</small></td><td>${event.deliveries.length?event.deliveries.map(d=>`<div>${escape(d.channelId)}：${escape(({pending:'排队',retry:'等待重试',sending:'发送中',sent:'已收到回执',uncertain:'结果未确认',failed:'发送失败',blocked:'配置待核对'})[d.state]||d.state)} ${['failed','uncertain','blocked'].includes(d.state)?`<button type="button" data-retry-id="${escape(event.id)}" data-channel="${escape(d.channelId)}">核对未收到后重试</button>`:''}<small>${escape(d.error||d.receipt||'')}</small></div>`).join(''):'已记录，本轮没有启用的外部渠道'}</td></tr>`));
    body.querySelector('[data-refresh]').onclick=notifications;body.querySelectorAll('[data-retry-id]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{await post('/api/integrations/retry',{id:b.dataset.retryId,channelId:b.dataset.channel});await notifications();}catch(e){toast(e.message);b.disabled=false;}});
  }catch(e){if(alive(id))showError(body,e.message,notifications);}}
  async function config(){const id=serial;loading(body,'读取接入设置…');try{const data=await api('/api/integrations/config');if(!alive(id))return;
    body.innerHTML=`<form class="lab-form integration-settings">${field('marketauxKey','Marketaux API key','','password',`autocomplete="off" placeholder="${data.marketauxKeyConfigured?'已保存；留空保留':'尚未配置'}"`)}${field('tvSession','TradingView sessionid','','password',`autocomplete="off" placeholder="${data.tvSessionConfigured?'已保存；留空保留':'可选：私有指标需账户权限'}"`)}${field('tvSignature','TradingView sessionid_sign','','password',`autocomplete="off" placeholder="${data.tvSignatureConfigured?'已保存；留空保留':'可选'}"`)}${field('desktopPort','Desktop 调试端口',data.desktopPort,'number','min="1024" max="65535"')}<label class="lab-check"><input name="webhookEnabled" type="checkbox" ${data.webhookEnabled?'checked':''}>启用外部 Webhook</label><button class="primary" type="submit">保存接入设置</button></form><p class="lab-note">密钥只保存在图桥主机；不会进入工作区同步、导出或 MCP 返回。留空保留现有值。</p><div class="lab-toolbar"><button type="button" data-clear-key="marketauxKey">清除新闻密钥</button><button type="button" data-clear-key="tvSession,tvSignature">清除 TradingView 凭据</button></div><div class="channel-editor"></div><div class="lab-toolbar"><button type="button" data-add-channel>添加通知渠道</button><button type="button" data-save-channels class="primary">保存通知渠道</button></div><p class="lab-note">本地警报与外部 Webhook 共用已启用渠道。Telegram / Discord / Slack / X / 邮件各自保存回执；结果不明时先核对收件端。</p>`;
    body.querySelectorAll('[data-clear-key]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{await api('/api/integrations/config',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({clear:b.dataset.clearKey.split(',')})});toast('所选凭据已清除。');await config();}catch(e){toast(e.message);b.disabled=false;}});
    const channels=data.channels.map(c=>({...c}));
    function drawChannels(){body.querySelector('.channel-editor').innerHTML=channels.map((c,i)=>`<form class="channel-form" data-channel-index="${i}"><div class="lab-form">${field('id','渠道 ID',c.id,'text','required pattern="[a-z0-9_-]{1,40}"')}${field('name','名称',c.name)}${select('type','平台',[['telegram','Telegram'],['discord','Discord'],['slack','Slack'],['twitter','X / Twitter'],['email','电子邮件']],c.type)}<label class="lab-check"><input type="checkbox" name="enabled" ${c.enabled?'checked':''}>启用</label><button type="button" data-remove-channel="${i}">删除渠道</button></div><div class="lab-form">${c.type==='telegram'?field('token','Bot token','','password',`placeholder="${c.tokenConfigured?'已保存':'bot token'}" autocomplete="off"`)+field('chatId','Chat ID',c.chatId):c.type==='discord'||c.type==='slack'?field('url','Webhook URL','','password',`placeholder="${c.urlConfigured?'已保存':'https://…'}" autocomplete="off"`):c.type==='twitter'?field('token','用户访问令牌','','password','autocomplete="off"'):field('host','SMTP 主机',c.host)+field('port','SMTP 端口',c.port||465,'number')+field('user','SMTP 用户',c.user)+field('password','SMTP 密码','','password','autocomplete="off"')+field('from','发件地址',c.from)+field('to','收件地址',c.to)+`<label class="lab-check"><input name="secure" type="checkbox" ${c.secure!==false?'checked':''}>隐式 TLS（通常 465）</label>`}</div></form>`).join('');
      body.querySelectorAll('[data-remove-channel]').forEach(b=>b.onclick=()=>{collect();channels.splice(Number(b.dataset.removeChannel),1);drawChannels();});body.querySelectorAll('.channel-form select[name=type]').forEach(s=>s.onchange=()=>{collect();drawChannels();});}
    function collect(){body.querySelectorAll('.channel-form').forEach(f=>{const i=Number(f.dataset.channelIndex),v=Object.fromEntries(new FormData(f)),old=channels[i];channels[i]={...old,...v,enabled:f.elements.enabled.checked,...(v.port?{port:Number(v.port),secure:f.elements.secure.checked}:{})};});}
    drawChannels();body.querySelector('[data-add-channel]').onclick=()=>{collect();channels.push({id:'channel-'+(Date.now().toString(36)),type:'telegram',name:'',enabled:false});drawChannels();};
    body.querySelector('[data-save-channels]').onclick=async e=>{collect();const allowed=['id','type','name','enabled','token','chatId','url','host','port','secure','user','password','from','to'];e.target.disabled=true;try{await api('/api/integrations/config',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({channels:channels.map(c=>Object.fromEntries(Object.entries(c).filter(([k])=>allowed.includes(k))))})});toast('通知渠道已保存。');await config();}catch(error){toast(error.message);}finally{e.target.disabled=false;}};
    body.querySelector('.integration-settings').onsubmit=async e=>{e.preventDefault();const f=e.currentTarget,v=Object.fromEntries(new FormData(f)),b=f.querySelector('button');b.disabled=true;try{await api('/api/integrations/config',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({...v,desktopPort:Number(v.desktopPort),webhookEnabled:f.elements.webhookEnabled.checked})});for(const input of f.querySelectorAll('[type=password]'))input.value='';toast('接入设置已保存。');}catch(error){toast(error.message);}finally{b.disabled=false;}};
  }catch(e){if(alive(id))showError(body,e.message,config);}}
  function render(){
    serial++;report=null;closeEqnStream();
    container.querySelectorAll('[data-workbench]').forEach(b=>b.classList.toggle('selected',b.dataset.workbench===tab));
    if(mode==='research')research();
    else if(tab==='workbench')void workbenchServices();
    else if(tab==='tradingview')tradingview();
    else if(tab==='desktop')void desktop();
    else if(tab==='notifications')void notifications();
    else void config();
  }
  container.querySelectorAll('[data-workbench]').forEach(b=>b.onclick=()=>{tab=b.dataset.workbench;if(mode==='research')researchTab=tab;else integrationTab=tab;render();});
  render();
}
