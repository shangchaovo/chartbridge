import test from 'node:test';
import assert from 'node:assert/strict';
import {portfolioSnapshot, portfolioSymbol, portfolioModelSummary, portfolioModelDiagnostics, portfolioAnswerModel, pickFreshEquationHeadline, analysisInputFingerprint} from '../src/portfolio-assistant.js';
import {avoidChartLegendOverlap} from '../src/portfolio-panel-position.js';
import {heldPositionKey,autoAnalysisEvent,autoRequestId,chartAnalysisPayload,portfolioChartJobs} from '../src/portfolio-analysis.js';
import {matchShortcut} from '../src/shortcuts.js';

test('automatic position analysis has stable per-account IDs and ignores quote ticks',()=>{
  const side={symbol:'PANWUSDT',side:'LONG',amt:'0.25',entry:312,liq_price:100,upnl:1,mark:316};
  const report={symbol:'BINANCE:PANWUSDT',interval:'1m',basis:{timestamp:120000},quality:{confirmedCount:30},state:'ready'};
  const holding=heldPositionKey('PANWUSDT',[side]);
  const event=autoAnalysisEvent(report,holding,'smc');
  assert.ok(event);
  assert.equal(heldPositionKey('PANWUSDT',[{...side,upnl:3,mark:324}]),holding);
  assert.notEqual(heldPositionKey('PANWUSDT',[{...side,amt:0.5}]),holding);
  assert.notEqual(heldPositionKey('PANWUSDT',[{...side,lev:5}]),holding);
  assert.notEqual(heldPositionKey('PANWUSDT',[{...side,liq_price:101}]),holding);
  assert.notEqual(autoRequestId('main',event),autoRequestId('lead',event));
  assert.notEqual(autoRequestId('main',event),autoRequestId('main',autoAnalysisEvent({...report,basis:{timestamp:180000}},holding,'smc')));
  for(const invalid of [{state:'replay'},{quality:{stale:true}},{quality:{confirmedCount:2}}]){
    assert.equal(autoAnalysisEvent({...report,...invalid},holding,'smc'),null);
  }
  assert.equal(heldPositionKey('BEUSDT',[side]),'');
  assert.equal(autoAnalysisEvent(report,'','smc'),null);
});

test('manual chart analysis uses selected evidence even without a position, and preserves typing',()=>{
  const report={symbol:'BINANCE:PANWUSDT',interval:'1h',basis:{timestamp:123},studies:[{id:'smc'},{id:'chan'}],state:'limited'};
  assert.deepEqual(chartAnalysisPayload(report,'chan').studies,[{id:'chan'}]);
  assert.equal(chartAnalysisPayload(report,'all').version,1);
  assert.equal(chartAnalysisPayload({...report,state:'replay'},'all'),null);
  assert.equal(matchShortcut({key:'I',shiftKey:true}),'portfolio-analysis');
  assert.equal(matchShortcut({key:'I',shiftKey:true,target:{closest:()=>true}}),null);
});

test('the six-reply window keeps the requested task after a long outage and isolates chart intervals',()=>{
  const context={symbol:'PANWUSDT',interval:'1h',market:'futures'};
  const report={symbol:'BINANCE:PANWUSDT',interval:'1h'};
  const jobs=Array.from({length:14},(_,i)=>({id:String(i),request:{chart_analysis:report}}));
  jobs.unshift({id:'another-period',request:{chart_context:{...context,interval:'1m'}}});
  const shown=portfolioChartJobs(jobs,report.symbol,context,'13','0').map(job=>job.id);
  assert.deepEqual(shown,['13','5','4','3','2','1','0']);
});

test('a confirmed empty snapshot differs from an unavailable or failed positions query',()=>{
  const now=Date.UTC(2026,10,6,12),data={positions:[],snapshot_ms:now};
  assert.equal(portfolioSnapshot(data,now).live,true);
  for(const bad of [{positions_available:false},{snapshot_state:'unavailable'},{positions:null},{positions_ms:null},
    {positions_ms:now+60000},{snapshot_errors:['合约刷新失败']}]){
    assert.equal(portfolioSnapshot({...data,...bad},now).usable,false);
  }
  assert.equal(portfolioSnapshot({...data,snapshot_errors:['现货刷新失败']},now).live,true);
  const last=portfolioSnapshot({...data,snapshot_state:'stale',snapshot_source:'disk',snapshot_errors:['合约网络中断']},now);
  assert.equal(last.usable,true,'a confirmed disk snapshot remains visible in a newly opened tab');
  assert.equal(last.live,false);
});

test('only current, confirmed account data can drive live position lines',()=>{
  const now=Date.UTC(2026,10,6,12),data={positions:[],positions_available:true,snapshot_ms:now,positions_ms:now-10000};
  for(const delayed of [{bridge:{state:'cached'}},{snapshot_state:'stale'},{positions_ms:now-61000}]){
    const result=portfolioSnapshot({...data,...delayed},now);
    assert.equal(result.usable,true);assert.equal(result.live,false);
  }
  assert.equal(portfolioSnapshot({...data,positions_ms:now-610000},now).usable,false);
  assert.equal(portfolioSnapshot({...data,model:{status:'账户受限'},bridge:{state:'live'},snapshot_state:'live'},now).live,true);
});

test('USD1 and USDT contracts stay distinct',()=>{
  assert.deepEqual(portfolioSymbol('BINANCE:SPCXUSD1'),{symbol:'SPCXUSD1',market:'futures'});
  assert.deepEqual(portfolioSymbol('BINANCE:SPCXUSDT'),{symbol:'SPCXUSDT',market:'futures'});
});

test('model status identifies an actual fallback and never labels a denied attempt as a successful answer',()=>{
  const active={status:'已切换备用',configured_model:'preferred',active_model:'alternative',model:'alternative',fallback:true};
  assert.deepEqual(portfolioModelSummary(active),{status:'备用已接管',last:'最近成功 · 备用 · alternative',fallback:true});
  assert.equal(portfolioModelSummary(active,true).status,'上次使用备用');
  const denied=portfolioModelSummary({status:'模型权限受限',model:'attempted',active_model:null,error:'HTTP 403'});
  assert.deepEqual(denied,{status:'访问受限',last:'',fallback:false});
  assert.equal(portfolioModelSummary({status:'已连接',model:'candidate',active_model:null}).last,'');
  assert.equal(portfolioModelSummary({status:'已连接',model:'legacy'}).last,'最近成功 · legacy');
});

test('answer provenance only uses the metadata from that completed job',()=>{
  assert.equal(portfolioAnswerModel({text:'回答',model:'alternative',fallback:true}),'回答模型 · alternative（备用）');
  assert.equal(portfolioAnswerModel({text:'回答',model:'old-primary'}),'回答模型 · old-primary');
  assert.equal(portfolioAnswerModel({text:'回答'}),'');
  assert.equal(portfolioAnswerModel({model:'attempted',fallback:true}),'');
});

test('model diagnostics exposes error tone, per-route breakdown, and cooldown countdown without altering summary shape',()=>{
  const now = 1_700_000_000_000;
  const broken = {
    status: '网关授权失败',
    error: '本机 Magpie 网关鉴权失败（HTTP 401），任务已保存',
    model: 'trae-cn/glm-5.3-flash',
    active_model: null,
    gateway_retry_at: now / 1000 + 185,
    routes: {
      'workbuddy/glm-5.3-flash': { status: '模型额度不足', error: 'HTTP 429', retry_at: now / 1000 + 3600 },
      'trae-cn/glm-5.3-flash': { status: '网关授权失败', error: 'HTTP 401', retry_at: now / 1000 + 185 },
    },
  };
  const diag = portfolioModelDiagnostics(broken, false, now);
  assert.equal(diag.tone, 'error');
  assert.equal(diag.failedModel, 'trae-cn/glm-5.3-flash');
  assert.match(diag.error, /HTTP 401/);
  assert.match(diag.retryText, /3m 5s/);
  assert.equal(diag.routes.length, 2);
  assert.equal(diag.routes[0].tone, 'error');
  assert.equal(portfolioModelDiagnostics({ status: '已连接', active_model: 'workbuddy/glm-5.3-flash', model: 'workbuddy/glm-5.3-flash' }, false, now).tone, 'ok');
  assert.equal(portfolioModelDiagnostics({ status: '等待重试', model: 'trae-cn/glm-5.3-flash' }, false, now).tone, 'warn');
});

test('chartAnalysisPayload strips UI-only heavy fields and clamps study wire limits for 8791 schema',()=>{
  const rich = {
    symbol: 'BINANCE:BTCUSDT',
    interval: '1h',
    state: 'ready',
    basis: { timestamp: 1000, open: 100, high: 105, low: 98, close: 103 },
    confluence: { bias: 'bullish', votes: { bullish: 4, neutral: 1, bearish: 0 } },
    drawingAudit: { count: 2, items: [{ id: 'd1', status: 'healthy' }] },
    marks: [{ kind: 'zone', points: [] }],
    marksByMethod: { smc: [] },
    engine: 'unified-ta-v2',
    studies: [
      {
        id: 'smc',
        label: 'SMC',
        status: 'candidate',
        bias: 'bullish',
        headline: '看涨结构',
        summary: 'x'.repeat(420),
        invalidation: 'y'.repeat(240),
        marks: [{ kind: 'zone', points: [] }],
        levels: Array.from({ length: 10 }, (_, i) => ({ label: `L${i}`, price: 100 + i, time: 1000 - i * 10 })),
      },
    ],
  };
  const wire = chartAnalysisPayload(rich, 'smc');
  assert.equal(wire.confluence, undefined);
  assert.equal(wire.drawingAudit, undefined);
  assert.equal(wire.marks, undefined);
  assert.equal(wire.studies.length, 1);
  assert.equal(wire.studies[0].summary.length, 300);
  assert.equal(wire.studies[0].invalidation.length, 180);
  assert.equal(wire.studies[0].levels.length, 6);
  assert.equal(wire.studies[0].marks, undefined);
  assert.equal(wire.studies[0].bias, undefined);
});

test('pickFreshEquationHeadline selects freshest headline under 6h, prefers Chinese title, and hides stale items',()=>{
  const now = 1_796_286_000_000;
  const stale = { id: 'old', primaryChannel: 'main', title: 'Old news', titleZh: '旧快讯', publishedAt: now - 7 * 3600_000, sentiment: 0 };
  assert.equal(pickFreshEquationHeadline([stale], now), null);
  assert.equal(pickFreshEquationHeadline([], now), null);

  const older = { id: 'a', primaryChannel: 'tradfi', title: 'Earlier', titleZh: '较早财经', publishedAt: now - 45 * 60_000, sentiment: -0.5, severity: 'normal', url: 'https://eqn.news/1' };
  const newest = { id: 'b', primaryChannel: 'tfmoves', title: 'MU surges 6%', titleZh: '美光科技 MU 盘中拉升 6%', publishedAt: now - 120_000, sentiment: 0.7, severity: 'high', url: 'https://eqn.news/2', coins: ['MU'] };
  const picked = pickFreshEquationHeadline([stale, older, newest], now);
  assert.equal(picked.id, 'b');
  assert.equal(picked.title, '美光科技 MU 盘中拉升 6%');
  assert.equal(picked.channelLabel, '美股异动');
  assert.equal(picked.sentiment, 'bullish');
  assert.equal(picked.severity, 'high');
  assert.equal(picked.ageText, '2m 前');
  assert.equal(picked.url, 'https://eqn.news/2');
});

test('analysisInputFingerprint stays stable on unchanged candles/drawings and updates on tick or drawing edits', () => {
  const base = {
    symbol: 'BINANCE:BTCUSDT',
    interval: '15m',
    replay: false,
    meta: { provider: 'binance' },
    bars: [
      { timestamp: 1000, open: 100, high: 105, low: 98, close: 103, volume: 10, closed: true },
      { timestamp: 2000, open: 103, high: 106, low: 101, close: 104, volume: 8, closed: false }
    ],
    drawings: [
      { id: 'd1', name: 'horizontalStraightLine', visible: true, points: [{ timestamp: 1000, value: 102 }] }
    ]
  };
  const fp1 = analysisInputFingerprint(base, 'all');
  const fp2 = analysisInputFingerprint({ ...base, bars: [...base.bars] }, 'all');
  assert.equal(fp1, fp2);

  // Changes when live bar close changes
  const fpTick = analysisInputFingerprint({
    ...base,
    bars: [base.bars[0], { ...base.bars[1], close: 104.5 }]
  }, 'all');
  assert.notEqual(fp1, fpTick);

  // Changes when drawing moves
  const fpDraw = analysisInputFingerprint({
    ...base,
    drawings: [{ ...base.drawings[0], points: [{ timestamp: 1000, value: 105 }] }]
  }, 'all');
  assert.notEqual(fp1, fpDraw);

  // Changes when analysis method changes
  assert.notEqual(fp1, analysisInputFingerprint(base, 'smc'));
});

test('avoidChartLegendOverlap nudges saved top-left positions clear of #chart-legend without moving valid positions', () => {
  const wideBounds = { minX: 8, minY: 8, maxX: 900, maxY: 600 };
  const nudgedWide = avoidChartLegendOverlap({ x: 120, y: 20 }, wideBounds);
  assert.ok(nudgedWide.x >= 680, `Expected wide nudge right past legend, got x=${nudgedWide.x}`);

  // Regression (#147): legacy saved position {x: 424, y: 46} inside wide legend {54..665, 46..124}
  const nudgedLegacy = avoidChartLegendOverlap({ x: 424, y: 46 }, wideBounds);
  assert.ok(nudgedLegacy.x >= 680, `Expected legacy {424,46} nudged past 680, got x=${nudgedLegacy.x}`);

  const narrowBounds = { minX: 8, minY: 8, maxX: 520, maxY: 600 };
  const nudgedNarrow = avoidChartLegendOverlap({ x: 424, y: 46 }, narrowBounds);
  assert.ok(nudgedNarrow.y >= 96, `Expected narrow nudge down below legend, got y=${nudgedNarrow.y}`);

  // Already clear of legend -> untouched
  const clear = avoidChartLegendOverlap({ x: 720, y: 24 }, wideBounds);
  assert.deepEqual(clear, { x: 720, y: 24 });
});
