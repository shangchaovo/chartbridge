export const PORTFOLIO_METHODS = {
  all:'综合研判', trend:'趋势与关键位', wyckoff:'威科夫', chan:'缠论', wave:'波浪理论', smc:'SMC',
};
export const PORTFOLIO_METHOD_SHORT = {
  all:'综合', trend:'趋势', wyckoff:'威科夫', chan:'缠论', wave:'波浪', smc:'SMC',
};

// Ignore mark price and unrealized P&L, which change on ordinary quote ticks.
export function heldPositionKey(symbol, positions) {
  return positions.filter(p=>p.symbol===symbol && Number.isFinite(Number(p.amt)) && Number(p.amt)!==0)
    .map(p=>[p.side,p.position_side,Number(p.amt),Number(p.entry),Number(p.lev)||0,p.margin_type,Number(p.liq_price)||0].join('/')).sort().join('|');
}

export function autoAnalysisEvent(report, holding, method) {
  if(!holding || report?.state!=='ready' || !report.basis?.timestamp || report.quality?.stale ||
     report.quality?.confirmedCount<21)return null;
  return [report.symbol,report.interval,method,report.basis.timestamp,holding].join('|');
}

// Stable across tabs even on HTTP tailnet origins where SubtleCrypto may be unavailable.
export function autoRequestId(account, event) {
  let left=2166136261, right=5381;
  for(const char of [account,event].join('|')){
    const n=char.charCodeAt(0);
    left=Math.imul(left ^ n,16777619);
    right=(Math.imul(right,33) ^ n);
  }
  return 'chart-auto-'+(left>>>0).toString(16).padStart(8,'0')+(right>>>0).toString(16).padStart(8,'0');
}

function wireStudy(study, basisTs) {
  const out = { id: study.id };
  if (study.label !== undefined) out.label = String(study.label).slice(0, 32);
  if (study.status !== undefined) out.status = study.status;
  if (study.summary !== undefined) out.summary = String(study.summary).slice(0, 300);
  if (Array.isArray(study.levels)) {
    out.levels = study.levels
      .filter(l => l && Number.isFinite(l.price) && Number.isSafeInteger(l.time) && l.time > 0 && (!basisTs || l.time <= basisTs))
      .slice(0, 6)
      .map(l => ({ label: String(l.label || '').slice(0, 28), price: l.price, time: l.time }));
  }
  if (study.invalidation !== undefined) out.invalidation = String(study.invalidation).slice(0, 180);
  return out;
}

export function chartAnalysisPayload(report, method) {
  if(!report?.basis || !['ready','limited'].includes(report.state))return null;
  const basisTs = Number.isSafeInteger(report.basis?.timestamp) ? report.basis.timestamp : null;
  const studies=(report.studies||[])
    .filter(study=>method==='all' || study.id===method)
    .map(study=>wireStudy(study, basisTs));
  const { confluence, drawingAudit, marks, marksByMethod, engine, ...base } = report;
  return {...base,version:1,method,studies};
}

export function portfolioChartJobs(jobs,displaySymbol,context,pinned,analysisJob) {
  const current=jobs.filter(job=>{
    const report=job.request?.chart_analysis;
    if(report)return report.symbol===displaySymbol && report.interval===context.interval;
    const chart=job.request?.chart_context;
    return !chart || ((!chart.interval || chart.interval===context.interval) &&
      (!chart.symbol || chart.symbol===context.symbol) && (!chart.chart_market || chart.chart_market===context.market));
  });
  const displayed=current.slice(0,6);
  for(const id of [pinned,analysisJob]){
    const job=current.find(item=>item.id===id);
    if(job && !displayed.includes(job))displayed.push(job);
  }
  return displayed.reverse();
}
