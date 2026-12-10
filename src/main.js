import { tradingViewInstrument } from './tradingview-symbols.js';
import './style.css';
import { init, dispose, registerIndicator, registerOverlay, getOverlayClass, getSupportedIndicators, getSupportedOverlays } from 'klinecharts';
import { runBacktest } from './backtest.js';
import { parseCandlesCsv, exportCandlesCsv } from './csv-data.js';
import { icon } from './icons.js';
import { ChartCollaboration, newId } from './collaboration.js';
import { CHART_FIELDS, chartStateFromWorkspace, diffChartStates, mergeChartStates, MAX_SHARED_DRAWINGS } from './collab-state.js';
import { LiveFeed } from './live-feed.js';
import { mountAlertNotifications } from './alert-notifications.js';
import { collectPineRequests,canonicalSymbol } from './pine-data.js';
import { mountAccountSettings } from './account-settings.js';
import { mountAgentResearch } from './agent-research.js';
import { mountAgentStudies, registerAgentStudyOverlay, drawPortfolioOverlay, drawDecisionLevels } from './agent-studies.js';
import { studyBarClosed } from './agent-study-range.js';
import { mountMarketWorkbench } from './market-workbench.js';
import { mountPythSettings } from './pyth-settings.js';
import { bindSmoothPriceAxis } from './price-axis.js';
import { attachSmoothNavigation, smoothFitChart, smoothZoomChart, smoothScrollToRange, cancelChartAnimation } from './chart-smooth.js';
import { activateSymbolMarks, symbolMark } from './symbol-mark.js';
import { importTradingViewConfig } from './tv-import.js';
import { initPanelLayout } from './panel-layout.js';
import { DRAWING_NAMES, DRAWING_TOOLS } from './drawing-catalog.js';
import { DrawingHistory } from './drawing-history.js';
import { symbolDrawings, replaceSymbolDrawings, timestampDrawing, sharedDrawingEntries, saveDrawingEntries, installDrawingTimeScale, drawingTimeAxis, DrawingProjection, resolveDrawingPoints, hydrateDrawingPoints } from './drawing-state.js';
import {candleChange} from './candle-change.js';
import { isTrendLine, TREND_SESSION_GRID } from './trend-lines.js';
import { drawingSelectionCallbacks } from './drawing-selection.js';
import { registerChartOverlays, isChannelOverlay, expandChannelPoints, channelDragSnapshot, channelApplyDrag } from './chart-overlays.js';
import { registerPositionOverlays } from './position-overlays.js';
import { positionCursor } from './position-geometry.js';
import { registerRectangleOverlay, rectangleCursor } from './rectangle-overlays.js';
import { isPosition, positionSettings } from './position-risk.js';
import { mountPositionEditor } from './position-editor.js';
import { registerStudyOverlays } from './study-overlays.js';
import { renderDrawingToolbar, closeDrawingMenu, drawingChoice } from './drawing-toolbar.js';
import { readDrawingFavorites, writeDrawingFavorites, mountDrawingFavorites } from './drawing-favorites.js';
import { SHORTCUTS, MEASURE_GESTURE, matchShortcut, chordFromEvent, formatChord, shortcutConflict, loadShortcutOverrides, shortcutDisplay, toolShortcutLabel, eventMatches, SHORTCUT_STORAGE_KEY } from './shortcuts.js';
import { INITIAL_BARS, HISTORY_PAGE, canLoadOlder, historyRequest, mergeOlderBars, historyHasMore, mergeChartSnapshot, canUpdateChartTail } from './history-page.js';
import { chartMarketLabel, comparableQuotes, relatedCharts, resolveChart } from './related-charts.js';
import { applyTransferToState, canTransferDrawing, exportAllDrawings, exportDestinations, openRelatedCharts, openQuickTransfer, prepareDrawingExport, transferChartPair } from './level-transfer.js';
import { thumbnailFeed } from './transfer-thumbnails.js';
import { DEFAULT_CHART_PREFERENCES, loadChartPreferences, normalizeChartPreferences } from './chart-preferences.js';
import { barCountdown, registerCountdownOverlay, INTERVAL_MS } from './bar-countdown.js';
import { isFreehand, simplifyStroke, registerFreehandOverlays } from './freehand.js';
import { finalizePathPoints, isPath, pathSettings, registerPathOverlays } from './path-drawing.js';
import { curveSettings, isCurve, registerCurveOverlays } from './curve-drawing.js';
import { mountDrawingEditor } from './drawing-editor.js';
import { DEFAULT_DRAWING_COLOR, readDrawingColors, rememberDrawingColor, rememberDrawingWidth, rememberDrawingLineStyle, rememberedDrawingStyles, drawingColorStyles } from './drawing-colors.js';
import { mountDrawingColorControl } from './color-picker.js';
import { CHART_TIMEZONES, chartTimezone, timezoneLabel, chartDateTime, findChartBar } from './chart-time.js';
import { alertStatus, isReachDirection, normalizePriceAlert } from './alerts.js';
import {
  isAlertableDrawing,
  DRAWING_ALERT_CONDITIONS,
  DRAWING_CONDITION_LABELS,
  DRAWING_ALERT_FREQUENCIES,
  DRAWING_FREQUENCY_LABELS,
  DRAWING_ALERT_RAILS,
  DRAWING_RAIL_LABELS,
  defaultDrawingAlertOptions,
  drawingLevelAt,
  formatDrawingAlertSummary,
  buildDrawingAlert,
  syncAlertsWithDrawings,
} from './drawing-alerts.js';
import { clampBox, readLegendPosition, writeLegendPosition, DRAWING_PANEL_STORAGE_KEY } from './chart-legend.js';
import { replayDelay, replayStartCount, stepReplayCount } from './replay.js';
import { MARKET_NAMES, MARKET_FILTERS, marketCategory, matchesMarket, usStockLabel, usStockPair, mergeWatchlist } from './market-categories.js';
import { cryptoVenueInstrument, isBinPerpSymbol, standbyCryptoMarkets } from './crypto-venues.js';
import { binPerpCoverage } from './binance-perp-coverage.js';
import { createStandbyMarket } from './standby-market.js';
import { openMarketSources, candleSourceState } from './market-sources.js';
import { mergeSavedWatchlist, validWatchlist, readWatchlistBackup, writeWatchlistBackup } from './watchlist-state.js';
import {WorkspaceSync} from './workspace-sync.js';
import {SYNCED_STORAGE_KEYS,syncedStorage,storageSettings,workspaceSettings,sameSetting,validateSetting} from './workspace-settings.js';
import { createUIMotion } from './ui-motion.js';
import { createChartLayout } from './chart-layout.js';
import { bindChartSwipeGuard } from './chart-swipe.js';
import { registerChartIndicators } from './chart-indicators.js';
import { mountPortfolioAssistant } from './portfolio-assistant.js';

registerChartIndicators(registerIndicator);

let workspaceSync=null;
let alertNotifications=null;
const alertNotificationsStartedAt=Date.now();
const uiMotion = createUIMotion();
const settingsStorage=syncedStorage(globalThis.localStorage,key=>workspaceSync?.schedule({preferenceKey:key}));
const chartLayout=createChartLayout({storage:settingsStorage,enabled:()=>!replay&&!replaySelecting});
const storedChoice=(key,choices,fallback)=>{const value=settingsStorage.getItem(key);return choices.includes(value)?value:fallback;};

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const fmt = (value, precision) => Number.isFinite(value) ? value.toLocaleString('en-US', { minimumFractionDigits: precision ?? (Math.abs(value) < 1 ? 4 : 2), maximumFractionDigits: precision ?? (Math.abs(value) < 1 ? 6 : 2) }) : '—';
const fractionalVolume = new Intl.NumberFormat('en-US',{maximumFractionDigits:8});
const candleVolumeText = value => isBinPerpSymbol(state.symbol) && Number.isFinite(value) ? fractionalVolume.format(value) : fmt(value,0);
const pct = value => Number.isFinite(value) ? `${value >= 0 ? '+' : ''}${(value * 100).toFixed(2)}%` : '—';
const quotePct = value => Number.isFinite(value) ? pct(value / 100) : '—';
// 报价时间戳明显来自未来（上游把形成中 K 线的收盘时间当报价时间）视为失真，永不采信。
const believableQuote = quote => Number.isFinite(quote?.timestamp) && quote.timestamp <= Date.now() + 60000;
const sign = value => value > 0 ? 'positive' : value < 0 ? 'negative' : '';
const date = value => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—';
const shortDate = value => new Date(value).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit' });
const marketNames = MARKET_NAMES;
const examples = {
  ema: '//@version=6\nindicator("双均线 EMA", overlay=true)\nfast = input.int(12, "快线")\nslow = input.int(26, "慢线")\nplot(ta.ema(close, fast), "EMA 快线", color=color.aqua, linewidth=2)\nplot(ta.ema(close, slow), "EMA 慢线", color=color.orange, linewidth=2)\nplotshape(ta.crossover(ta.ema(close, fast), ta.ema(close, slow)), title="上穿", style=shape.triangleup, location=location.belowbar, color=color.lime, text="上穿")',
  rsi: '//@version=6\nindicator("RSI 动量", overlay=false)\nlength = input.int(14, "周期")\nplot(ta.rsi(close, length), "RSI", color=color.aqua, linewidth=2)\nhline(70, "超买", color=color.red)\nhline(30, "超卖", color=color.green)',
  macd: '//@version=5\nindicator("MACD", overlay=false)\n[macdLine, signalLine, hist] = ta.macd(close, 12, 26, 9)\nplot(macdLine, "MACD", color=color.aqua)\nplot(signalLine, "Signal", color=color.orange)\nplot(hist, "Histogram", style=plot.style_histogram, color=color.teal)',
  strategy: '//@version=6\nstrategy("均线策略 · 实验", overlay=true)\nfast = ta.sma(close, 10)\nslow = ta.sma(close, 30)\nif ta.crossover(fast, slow)\n    strategy.entry("Long", strategy.long)\nif ta.crossunder(fast, slow)\n    strategy.close("Long")\nplot(fast, "快线", color=color.aqua)\nplot(slow, "慢线", color=color.orange)',
};
const defaults = {
  schemaVersion: 1, symbol: 'BTCUSDT', interval: '1d', theme: 'dark', chartType: 'candle_solid', dual: false,
  secondarySymbol: '', secondaryInterval: '1h', watchlist: ['BTCUSDT','ETHUSDT','AAPL','NVDA','0700.HK','EURUSD=X','GC=F'],
  indicators: ['EMA','VOL'], indicatorParams: { MA:[5,10,20], EMA:[12,26], BOLL:[20,2], RSI:[14] }, drawings:{},
  alerts:[], pineCode:examples.ema, scripts:{}, imports:{}, notes:{}, autoRefresh:true,
  backtestOptions:{strategy:'ema-cross',fast:12,slow:26,initialCapital:100000,feeBps:10,slippageBps:5},
};
let state = structuredClone(defaults);
let workspaceWatchlistBase=[...defaults.watchlist],stateSave=Promise.resolve();
let catalog = [], chart, secondaryChart, payload, allCandles = [], activeTab = storedChoice('shanhai-active-tab',['backtest','pine','data','collab','accounts','lab','integrations'],'backtest'), marketFilter = settingsStorage.getItem('shanhai-market-filter')||'all';
let tradingViewLibrary={lists:[],charts:[]},tradingViewWatchlist=settingsStorage.getItem('chartbridge-tradingview-watchlist'),tradingViewChartId=settingsStorage.getItem('chartbridge-tradingview-chart');
let tradingViewImporting=false;
let secondaryPayload=null,secondaryLoadingId=0,activeChartPane='primary';
const secondarySubPanes=new Map(),secondaryDrawingProjection=new DrawingProjection(),secondaryDrawingIds=new Set();
let secondaryOhlcNodes=null,lastSecondaryOhlcSig='',pendingSecondaryOhlcBar=undefined,secondaryOhlcRafId=null;
const secondaryHeaderCache={symbol:'',linked:null,interval:'',priceText:'',priceClass:'',changeText:'',changeClass:'',watermark:''};
let freehandDrag=null,freehandFrame=null;
let refreshPanelLayout = () => {};
let loadingId = 0, backtestResult = null, pineResult = null, replay = false, replaySelecting = false, replayCount = 0, replayTimer = null, replaySpeed = 1;
let pineWorker = null, saveTimer = null, toastTimer, autoBusy = false, currentTool = '', magnet = storedChoice('shanhai-magnet',['normal','weak_magnet','strong_magnet'],'normal'), drawingsLocked = false, selectedDrawing = '';
let pendingDrawing='',keepDrawing=settingsStorage.getItem('shanhai-keep-drawing')==='1',drawingsHidden=settingsStorage.getItem('shanhai-hide-drawings')==='1';
const drawingHistory=new DrawingHistory(),drawingVisibility=new Map(),toolChoices={};
const drawingFavorites=readDrawingFavorites(settingsStorage);
let drawingColors=readDrawingColors(settingsStorage),drawingColorControl=null;
let favoritesToolbar=null;
const chartPreferences=loadChartPreferences(settingsStorage);
try{Object.assign(toolChoices,JSON.parse(settingsStorage.getItem('shanhai-drawing-tools')||'{}'));}catch{}
let collaboration=null,connection=null,restoringDrawings=false,sharedApplying=false,liveMeta=null,streamState='connecting',gapRepair=null;
let actorId=settingsStorage.getItem('shanhai-actor-id');if(!actorId){actorId=newId();settingsStorage.setItem('shanhai-actor-id',actorId);}
const actor={id:actorId,name:settingsStorage.getItem('shanhai-actor-name')||'图表研究者'};
const liveFeed=new LiveFeed({event:applyLiveEvent,status:updateLiveStatus});
const quotes = new Map(), drawingIds = new Set(), subPanes = new Map();
const watchRowIdentities = new WeakMap();
let chartClipboard=null,chartPointer={price:null,timestamp:null},plusCrosshairX=null,plusCrosshairPinned=false;
let shortcutOverrides=loadShortcutOverrides(typeof settingsStorage==='undefined'?{getItem:()=>null}:settingsStorage);
let rebindingId=null;
let portfolioAssistant=null;
let agentPanel=null;
let historyNote='', relationCache=null;
const SHIFT_MEASURE_ID='shift-measure';
const MEASURE_TOOL_NAMES=Object.freeze(['priceRange','dateRange','datePriceRange']);
let measureArmed=false,measurePhase='off',measureAnchor=null,measureResultId='',liveCrosshair=null;const indicatorDescriptions = {MA:'简单移动均线',EMA:'指数移动均线',BOLL:'布林带',SAR:'抛物线转向',BBI:'多空指标',VOL:'成交量',MACD:'平滑异同均线',RSI:'相对强弱',KDJ:'随机指标',ATR:'平均真实波幅',CCI:'顺势指标',DMI:'趋向指标',OBV:'能量潮',WR:'威廉指标',ROC:'变动率',MTM:'动量',TRIX:'三重指数平滑',VR:'成交量比率',BRAR:'情绪指标',EMV:'简易波动',DMA:'平行线差',PSY:'心理线'};
const onPricePane = new Set(['MA','EMA','BOLL','SAR','BBI']);
Object.assign(indicatorDescriptions,{AVP:'成交均价（需要完整的真实成交额）',CR:'能量指标',PVT:'价量趋势'});
const supportedIndicators = getSupportedIndicators();

let toastKind = '';
function dismissToast(kind = null) {
  if (kind && toastKind !== kind) return;
  clearTimeout(toastTimer);
  toastTimer = null;
  toastKind = '';
  const el = $('#toast');
  if (!el) return;
  el.classList.remove('show');
  el.style.pointerEvents = '';
  el.style.display = '';
  el.style.alignItems = '';
  el.style.gap = '';
}
function toast(message, { kind = '', action = null, duration = action ? 6500 : 4200 } = {}) {
  const el = $('#toast');
  if (!el) return;
  toastKind = kind;
  if (action?.label && typeof action.onClick === 'function') {
    el.replaceChildren();
    const span = document.createElement('span');
    span.textContent = message;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'secondary toast-action';
    btn.textContent = action.label;
    btn.style.padding = '3px 9px';
    btn.style.fontSize = '11px';
    btn.style.pointerEvents = 'auto';
    btn.onclick = () => { dismissToast(); action.onClick(); };
    el.append(span, btn);
    el.style.pointerEvents = 'auto';
    el.style.display = 'inline-flex';
    el.style.alignItems = 'center';
    el.style.gap = '10px';
  } else {
    el.textContent = message;
    el.style.pointerEvents = '';
    el.style.display = '';
    el.style.alignItems = '';
    el.style.gap = '';
  }
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => dismissToast(), duration);
}
async function api(path, options) {
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || `请求失败 (${response.status})`),{status:response.status,code:result.code,details:result.details});
  return result;
}
function enabledSymbol(symbol){return connection?.features?.domesticFutures||!/^(SINA:|TQ:)/i.test(symbol);}
function activeSecondarySymbol() {
  return state.secondarySymbol && enabledSymbol(state.secondarySymbol) ? state.secondarySymbol : state.symbol;
}
function instrumentFor(symbol, meta) {
  const safeMeta = meta && typeof meta === 'object' ? meta : undefined;
  return catalog.find(item => item.symbol === symbol) || cryptoVenueInstrument(symbol) || tradingViewInstrument(symbol, safeMeta) || (symbol.startsWith('LONGPORT:') && resolveChart(symbol, catalog)) || { symbol, name: symbol, market: state.imports[symbol] ? 'local' : 'us', exchange: safeMeta?.exchange || '' };
}
function currentInstrument() { return instrumentFor(state.symbol, payload?.meta); }
function setActiveChartPane(pane) {
  activeChartPane = state.dual && pane === 'secondary' ? 'secondary' : 'primary';
  $('#chart')?.classList.toggle('pane-focused', Boolean(state.dual && activeChartPane === 'primary'));
  $('#chart-secondary')?.classList.toggle('pane-focused', Boolean(state.dual && activeChartPane === 'secondary'));
  const area = $('#chart-area');
  if (area) area.dataset.activePane = activeChartPane;
}
function chartRelations() {
  const key=[state.symbol,state.watchlist.join('|'),catalog.length].join('/');
  if (relationCache?.key!==key || relationCache.catalog!==catalog) {
    const item=resolveChart(state.symbol,catalog) || currentInstrument();
    relationCache={key,catalog,item,targets:state.imports[state.symbol]?[]:relatedCharts(item,catalog,state.watchlist)};
  }
  return relationCache;
}
function canCopyChartDrawings(){
  const {item,targets}=chartRelations();
  return Boolean(payload && !replay && !standby?.active && connection?.role!=='reader' && targets.some(target=>comparableQuotes(item,target)));
}
const thumbnailPage=thumbnailFeed(api,(symbol,interval)=>symbol===state.symbol && interval===state.interval && payload?
  {candles:visibleCandles().slice(-32),meta:payload.meta}:null);
function createTransferContext({quickId='',anchor,exportTarget}={}) {
  const {item,targets}=chartRelations(), interval=state.interval, id=loadingId;
  const jump=symbol=>selectSymbol(symbol,{addToWatchlist:false});
  const drawingsFor=symbol=>sharedDrawingEntries(state.drawings,symbol,interval).map(entry=>entry.drawing);
  async function sourceData(symbol,signal,selectedId,drawingsOnly=false) {
    if (!drawingsOnly && symbol===state.symbol) serializeDrawings();
    const groups=Object.entries(symbolDrawings(state.drawings,symbol));
    const resolved=Object.fromEntries(await Promise.all(groups.map(async ([key,values])=>{
      const saved=structuredClone(selectedId?values.filter(d=>d.id===selectedId):drawingsOnly?values.filter(canTransferDrawing):values);
      if (saved.every(d=>d.points.every(p=>Number.isFinite(p.timestamp)))) return [key,saved];
      const frame=key.slice(key.lastIndexOf('|')+1);
      const bars=symbol===state.symbol && frame===interval ? allCandles :
        (await api('/api/candles?'+new URLSearchParams({symbol,interval:frame,limit:String(INITIAL_BARS),adjust:currentAdjustMode()}),{signal})).candles;
      return [key,saved.map(d=>timestampDrawing(d,bars,frame))];
    })));
    const drawings=sharedDrawingEntries(resolved,symbol,interval).map(({key,drawing})=>({
      ...drawing,
      sourceInterval:key.slice(key.lastIndexOf('|')+1),
    }));
    return {drawings,studies:!selectedId && !drawingsOnly && symbol===state.symbol ? agentPanel?.transferLevels() || [] : []};
  }
  return {item,targets,interval,thumbnailPage,readOnly:connection?.role==='reader',ready:Boolean(payload && !replay && !standby?.active),
    current:()=>id===loadingId && (!quickId || (canCopyChartDrawings() && anchor.isConnected &&
      (anchor.dataset.objectTransfer===quickId || quickId===selectedDrawing))),api,openModal,esc,jump,drawingsFor,sourceData,storage:settingsStorage,
    apply:async(report,shapes,unavailable=0,options={})=>{
      if (!payload || replay || standby?.active || !canEditDrawings()) return null;
      const result=applyTransferToState({
        drawings:state.drawings,
        report,
        shapes,
        unavailable,
        maxPerKey:200,
        maxTotal:MAX_SHARED_DRAWINGS,
        fallbackTimestamp:allCandles.at(-1)?.timestamp,
      });
      if (!result.ok) { toast(result.error); return result; }
      if (!result.changed) { toast(result.message); return result; }
      state.drawings=result.nextDrawings;
      if (report.target===state.symbol) {
        restoreDrawings();
        drawingHistory.observe(state.symbol,drawingSnapshot());
      }
      scheduleSave();
      if ($('#drawing-object-list')) renderDrawingObjects();
      const action=report.target!==state.symbol && options?.stayOnChart!==false
        ? { label:`打开 ${report.target} ↗`, onClick:()=>{ void jump(report.target); } }
        : null;
      toast(result.message, action ? { action, duration:6500 } : undefined);
      return result;
    }};
}
function showRelatedCharts({quickId='',anchor,incoming}={}){
  if(quickId && !canCopyChartDrawings())return;
  serializeDrawings();
  const context=createTransferContext({quickId,anchor});
  if(quickId)openQuickTransfer(context,context.drawingsFor(context.item.symbol).find(d=>d.id===quickId),anchor);
  else openRelatedCharts(context,{incoming});
}
function visibleCandles() { return replay && !replaySelecting ? allCandles.slice(0,replayCount) : allCandles; }
function closedCandles() { const values = visibleCandles(); return state.imports[state.symbol]||replay ? values : values.filter((bar,index)=>bar.closed===true||(bar.closed===undefined&&index<values.length-1)); }
let cachedChartColors=null,cachedChartColorsTheme=null;
function invalidateChartColors(){cachedChartColors=null;cachedChartColorsTheme=null;}
function chartColors() {
  if (cachedChartColors && cachedChartColorsTheme===state.theme) return cachedChartColors;
  const css = getComputedStyle(document.body);
  cachedChartColors = Object.fromEntries(['bg','line','grid','text','muted','faint','accent','up','down','blue'].map(key => [key,css.getPropertyValue(`--${key}`).trim()]));
  cachedChartColorsTheme = state.theme;
  return cachedChartColors;
}
function styleChart(target) {
  const c = chartColors();
  const priceAxis=target.getDrawPaneById?.('candle_pane')?.getAxisComponent();
  const manualRange=priceAxis?.getAutoCalcTickFlag()===false&&target.getStyles().yAxis.type===chartPreferences.scale?{...priceAxis.getRange()}:null;
  target.setStyles(state.theme === 'light' ? 'light' : 'dark');
  target.setStyles({
    grid:{show:chartPreferences.grid,horizontal:{show:chartPreferences.grid,color:c.grid,style:'solid'},vertical:{show:chartPreferences.grid,color:c.grid,style:'solid'}},
    candle:{type:state.chartType==='line'?'area':state.chartType,bar:{upColor:c.up,downColor:c.down,noChangeColor:c.muted,upBorderColor:c.up,downBorderColor:c.down,noChangeBorderColor:c.muted,upWickColor:c.up,downWickColor:c.down,noChangeWickColor:c.muted},area:{lineSize:2,lineColor:'#2962ff',backgroundColor:[{offset:0,color:state.chartType==='line'?'rgba(41,98,255,0)':state.theme==='light'?'rgba(41,98,255,.16)':'rgba(41,98,255,.28)'},{offset:1,color:'rgba(41,98,255,0)'}]},tooltip:{showRule:'none',offsetTop:72,offsetLeft:8},priceMark:{last:{upColor:c.up,downColor:c.down,noChangeColor:c.muted,text:{color:'#ffffff'}}}},
    indicator:{tooltip:{showRule:'always',offsetLeft:8,offsetTop:4,text:{color:c.muted,size:11}},lines:[{color:'#2962ff',size:1.2},{color:'#ff9800',size:1.2},{color:'#e040fb',size:1.2}]},
    xAxis:{axisLine:{color:c.line},tickLine:{show:false},tickText:{color:c.muted,size:11}},
    yAxis:{type:chartPreferences.scale,reverse:chartPreferences.reverse,axisLine:{show:false},tickLine:{show:false},tickText:{color:c.muted,size:11}},
    separator:{size:1,color:c.line,fill:true,activeBackgroundColor:state.theme==='light'?'rgba(212,169,78,0.28)':'rgba(212,169,78,0.22)'},
    crosshair:{show:chartPreferences.crosshair,horizontal:{line:{show:true,style:'dashed',dashedValue:[4,3],size:1,color:state.theme==='light'?'#9598a1':'#758696'},text:{color:'#ffffff',backgroundColor:state.theme==='light'?'#131722':'#363a45'}},vertical:{line:{show:true,style:'dashed',dashedValue:[4,3],size:1,color:state.theme==='light'?'#9598a1':'#758696'},text:{color:'#ffffff',backgroundColor:state.theme==='light'?'#131722':'#363a45'}}},
    overlay:{line:{color:'#2962ff',size:1},point:{color:c.bg,borderColor:'#2962ff',borderSize:1},text:{color:'#ffffff',backgroundColor:'#2962ff',size:11},rectText:{color:'#ffffff',backgroundColor:'#2962ff',size:11},rect:{color:'rgba(41,98,255,.12)',borderColor:'#2962ff'}},
  });
  target.setLocale('zh-CN'); target.setTimezone(chartTimezone(chartPreferences.timezone,(target===secondaryChart?secondaryPayload:payload)?.meta.timezone));
  target.setStyles({candle:{priceMark:{last:{show:chartPreferences.lastPrice||chartPreferences.lastPriceLine,text:{show:chartPreferences.lastPrice},line:{show:chartPreferences.lastPriceLine}}}}});
  $$('.chart-watermark').forEach(el=>el.classList.toggle('hidden',!chartPreferences.watermark));
  $$('[data-price-scale]').forEach(button=>button.classList.toggle('selected',button.dataset.priceScale===chartPreferences.scale));
  syncAdjustButton();
  // Reapplying unchanged styles for a collaboration receipt must retain a user's price zoom.
  if(manualRange){priceAxis.setRange(manualRange);target.adjustPaneViewport(false,true,true,true,true);}
}
function currentAdjustMode(){
  return chartPreferences.adjust==='none'?'none':'forward';
}
function withAdjustParam(url){
  if(!url)return url;
  const sep=url.includes('?')?'&':'?';
  return `${url}${sep}adjust=${encodeURIComponent(currentAdjustMode())}`;
}
function syncAdjustButton(){
  const btn=$('#adjust-toggle');if(!btn)return;
  const mode=currentAdjustMode(),active=mode==='forward';
  btn.classList.toggle('active',active);
  btn.setAttribute('aria-pressed',String(active));
  btn.dataset.adjust=mode;
  const ca=payload?.meta?.corporateActions;
  const details=[];
  if(active&&payload?.meta?.splitAdjusted&&ca?.splitsCount>0)details.push(`${ca.splitsCount} 次拆股`);
  if(active&&payload?.meta?.dividendAdjusted&&ca?.dividendsCount>0)details.push(`${ca.dividendsCount} 次分红`);
  btn.title=active
    ?(details.length?`前复权已开启 · 已修正 ${details.join(' / ')}（点击切换不复权）`:'前复权：消除拆股与分红断层（点击切换不复权）')
    :'不复权（原始价格）· 点击开启前复权';
  btn.setAttribute('aria-label',btn.title);
}
function rememberAxis(target){
  const host=target.getDom?.()?.parentElement;if(!host)return;
  host.dataset.barSpace=String(target.getBarSpace());
  const range=target.getDrawPaneById?.('candle_pane')?.getAxisComponent?.().getRange?.();
  if(Number.isFinite(range?.realRange))host.dataset.priceSpan=String(range.realRange);
}
function resetPriceScale(target){
  for(const pane of target.getAllDrawPanes?.()||[])pane.getAxisComponent?.().setAutoCalcTickFlag?.(true);
  target.adjustPaneViewport?.(false,true,true,true,true);
  syncSubPaneAutoScaleStates(target);
}
const priceAxisCleanups=new WeakMap();
const smoothNavCleanups=new WeakMap();
function unbindPriceAxis(target){
  if(!target)return;
  priceAxisCleanups.get(target)?.();
  priceAxisCleanups.delete(target);
}
function detachSmoothNavigation(target){
  if(!target)return;
  cancelChartAnimation(target);
  smoothNavCleanups.get(target)?.destroy?.();
  smoothNavCleanups.delete(target);
}
function bindPriceAxisWheel(target){
  const root=target.getDom?.();if(!root||root.dataset.priceWheel==='1')return;
  root.dataset.priceWheel='1';
  chartLayout.bind(target);
  const host=root.parentElement||root;
  const unbind=bindSmoothPriceAxis(target,{onUpdate:()=>{markPriceAxes(target);syncSubPaneAutoScaleStates(target);rememberAxis(target);}});
  priceAxisCleanups.set(target,unbind);
  let zoomMetaRaf=null;
  target.subscribeAction('onZoom',()=>{
    if(target===chart)hidePricePlus();
    if(zoomMetaRaf===null){
      zoomMetaRaf=requestAnimationFrame(()=>{
        zoomMetaRaf=null;
        host.dataset.timeZoom=String(target.getBarSpace());
        rememberAxis(target);
      });
    }
  });
  target.subscribeAction('onScroll',()=>{if(host.dataset.scrolled!=='1')host.dataset.scrolled='1';if(target===chart)hidePricePlus();});
  markPriceAxes(target);
}
function markPriceAxes(target){
  for(const pane of target.getAllDrawPanes?.()||[]){
    const el=target.getDom?.(pane.getId(),'yAxis');if(!el)continue;
    el.dataset.axis='price';el.dataset.pane=pane.getId();el.title='滚轮缩放价格，双击恢复自动范围';
  }
}
let crosshairDatasetIndex='',crosshairDatasetPrice='',crosshairMetaRaf=null,pendingCrosshairIdx='',pendingCrosshairPrice='',hoveredCandleBar=null;
function syncChartCursor(){
  const host=$('#chart');
  if(host)host.classList.toggle('tool-armed',Boolean(currentTool||pendingDrawing||measureArmed||measurePhase==='live'));
}
function setupChart() {
  bindChartSwipeGuard($('#chart-area'));
  registerLocalOverlays();
  registerCountdownOverlay(registerOverlay);
  registerFreehandOverlays(registerOverlay);
  chart = init('chart'); styleChart(chart); bindPriceAxisWheel(chart);
  const isToolActive=()=>Boolean(currentTool || pendingDrawing || freehandDrag || measureArmed || measurePhase==='live');
  smoothNavCleanups.set(chart, attachSmoothNavigation(chart, $('#chart'), {
    isToolActive,
    shouldIgnoreDrag: isToolActive,
  }));
  chart.setOffsetRightDistance(55);
  chart.subscribeAction('onCrosshairChange', data => {
    if(data?.paneId==='candle_pane'&&Number.isFinite(data.x))plusCrosshairX=data.x;
    hoveredCandleTime=data?.kLineData?.timestamp??null;
    hoveredCandleBar=data?.kLineData||null;
    scheduleOhlcRender(hoveredCandleBar||visibleCandles().at(-1));
    if (data?.paneId==='candle_pane' && Number.isFinite(data.y)) {
      const price=chart.getDrawPaneById?.('candle_pane')?.getAxisComponent?.()?.convertFromPixel?.(data.y);
      if (Number.isFinite(price)&&price>0) chartPointer.price=price;
      const rawIndex=Number.isInteger(data.realDataIndex)?data.realDataIndex:data.dataIndex;
      const axis=Number.isInteger(rawIndex)?currentDrawingAxis():null;
      const rawTs=Number.isInteger(rawIndex)?(axis?.timeAt?.(rawIndex)??data.kLineData?.timestamp):data.kLineData?.timestamp;
      if (Number.isFinite(rawTs)) chartPointer.timestamp=rawTs;
      if (Number.isInteger(rawIndex) && Number.isFinite(rawTs) && Number.isFinite(price) && price>0) {
        liveCrosshair={value:price,timestamp:rawTs,dataIndex:rawIndex};
        pendingCrosshairIdx=String(rawIndex);
        pendingCrosshairPrice=String(price);
        if(crosshairMetaRaf===null){
          crosshairMetaRaf=requestAnimationFrame(()=>{
            crosshairMetaRaf=null;
            const host=$('#chart');
            if(!host)return;
            if(crosshairDatasetIndex!==pendingCrosshairIdx){crosshairDatasetIndex=pendingCrosshairIdx;host.dataset.crosshairIndex=pendingCrosshairIdx;}
            if(crosshairDatasetPrice!==pendingCrosshairPrice){crosshairDatasetPrice=pendingCrosshairPrice;host.dataset.crosshairPrice=pendingCrosshairPrice;}
          });
        }
      }
    }
  });
  chart.getDom()?.addEventListener('mouseleave',event=>{
    hoveredCandleTime=null;hoveredCandleBar=null;scheduleOhlcRender(visibleCandles().at(-1));
    if(!event.relatedTarget?.closest?.('#price-plus'))return;
    const y=Number($('#price-plus')?.dataset.clientY);
    if(!Number.isFinite(y))return;
    pinPlusCrosshair(y);
    requestAnimationFrame(()=>{if($('#price-plus-button')?.matches(':hover'))pinPlusCrosshair(Number($('#price-plus')?.dataset.clientY));});
  });
  bindHistory(chart, 'chart');
  chart.subscribeAction('onCandleBarClick', data => {
    if (!replay || !replaySelecting) return;
    const start = replayStartCount(data?.dataIndex, allCandles.length);
    if (start == null) return;
    replaySelecting = false;
    replayCount = start;
    applyReplay();
  });
  new ResizeObserver(() => {invalidatePricePlusGeom();chart.resize();secondaryChart?.resize();applyDrawingPanelPosition();}).observe($('#chart-area'));
  syncIndicators();
}
const lastCountdownKey=new WeakMap();
function renderCountdown(target,value,interval,main=false){
  if(!target)return;
  const host=target.getDom(),meta=main&&liveMeta?{...value?.meta,...liveMeta,cache:liveMeta.cache}:value?.meta;
  const bar=target.getDataList().at(-1);
  const result=barCountdown({bar: value?bar:null,interval,meta,enabled:chartPreferences.countdown&&chartPreferences.lastPrice,replay,paused:!state.autoRefresh,imported:Boolean(state.imports[state.symbol]),continuous:['binance','binance-perp','okx','kraken','bitget','gate','kucoin'].includes(meta?.provider)});
  const nextText=result.visible?result.text:'',nextState=result.visible?'running':result.reason;
  if(host.dataset.countdown!==nextText)host.dataset.countdown=nextText;
  if(host.dataset.countdownState!==nextState)host.dataset.countdownState=nextState;
  const id='bar-close-countdown';
  if(!result.visible){
    lastCountdownKey.delete(target);
    if(target.getOverlayById(id))target.removeOverlay({id});
    return;
  }
  const c=chartColors(),color=bar.close>bar.open?c.up:bar.close<bar.open?c.down:c.muted;
  const sig=`${bar.timestamp}|${bar.close}|${result.text}|${color}`;
  const existing=target.getOverlayById(id);
  if(existing && lastCountdownKey.get(target)===sig)return;
  lastCountdownKey.set(target,sig);
  const config={id,points:[{timestamp:bar.timestamp,value:bar.close}],extendData:{text:result.text,color}};
  if(existing)target.overrideOverlay(config);
  else target.createOverlay({...config,name:'localBarCountdown',groupId:'chart-countdown',lock:true,zLevel:-1});
}
function renderChartTime(){
  const zone=chartTimezone(chartPreferences.timezone,payload?.meta.timezone);
  const label=$('#timezone-label');if(label){label.textContent=timezoneLabel(zone);label.title='切换图表时区';}
  renderCountdown(chart,payload,state.interval,true);renderCountdown(secondaryChart,secondaryPayload,state.secondaryInterval);
  const secondaryNotice=$('#secondary-history-status');
  if(secondaryNotice)secondaryNotice.textContent=chartHistoryNotice(activeSecondarySymbol(),state.secondaryInterval,secondaryPayload?.meta,secondaryChart?.getDataList().at(-1));
}

function chartHistoryNotice(symbol,interval,meta,last){
  if(!meta||!last)return '';
  const notes=[];
  if(meta.cache==='stale')notes.push('历史缓存');
  if(meta.historyGap)notes.push('历史有时间缺口');
  if(isBinPerpSymbol(symbol) && last.timestamp+INTERVAL_MS[interval]<=Date.now())notes.push('等待本周期 K 线');
  if(notes.length)notes.push('最近开盘 '+chartDateTime(last.timestamp,'Asia/Shanghai').slice(5).replace('T',' ')+' 北京时间');
  return notes.join(' · ');
}
function bindHistory(target, kind) {
  target.setLoadDataCallback(({ type, data, callback }) => {
    const symbolNow = () => kind === 'chart' ? state.symbol : activeSecondarySymbol();
    const intervalNow = () => kind === 'chart' ? state.interval : state.secondaryInterval;
    const reqIdNow = () => kind === 'chart' ? loadingId : secondaryLoadingId;
    const symbol = symbolNow();
    if (type !== 'forward' || replay || state.imports[symbol] || !Number.isFinite(data?.timestamp)) {
      callback([], false);
      return;
    }
    const interval = intervalNow();
    const path = withAdjustParam(historyRequest({ symbol, interval, before: data.timestamp }));
    if (!path) { callback([], false); return; }
    const requestId = reqIdNow();
    api(path).then(value => {
      if (requestId !== reqIdNow() || symbol !== symbolNow() || interval !== intervalNow()) { callback([], false); return; }
      const existing = kind === 'chart' ? allCandles : (target.getDataList?.() || []);
      const merged = mergeOlderBars(existing, value.candles, Math.min(data.timestamp,existing[0]?.timestamp ?? data.timestamp));
      const targetPayload=kind==='chart'?payload:secondaryPayload;
      if(targetPayload && isBinPerpSymbol(symbol))Object.assign(targetPayload.meta,binPerpCoverage(merged.candles,interval));
      if (kind === 'chart') {
        allCandles = merged.candles;
        if (payload) payload = { ...payload, candles: allCandles };
        renderHeader();
      } else if (secondaryPayload) {
        secondaryPayload = { ...secondaryPayload, candles: merged.candles };
      }
      const alreadyPrepended=existing[0]?.timestamp<data.timestamp && !merged.added.length;
      callback(merged.added, alreadyPrepended || historyHasMore({
        addedCount: merged.added.length,
        received: Array.isArray(value.candles) ? value.candles.length : 0,
        requested: HISTORY_PAGE,
        exhausted: value.meta?.exhausted === true,
        historyIncomplete: value.meta?.historyIncomplete,
      }));
      if (kind === 'secondary' && merged.added.length) restoreSecondaryDrawings();
    }).catch(error => callback([], requestId === reqIdNow() && (!error.status || error.status >= 500)));
  });
}
async function locateStudyTime(from,to,stillSelected) {
  const symbol=state.symbol, interval=state.interval, target=chart, requestId=loadingId;
  const current=()=>stillSelected() && target===chart && symbol===state.symbol && interval===state.interval && requestId===loadingId && !replay;
  // 先把目标附近的历史补到主图，再移动视窗。每次合并都与滚动加载共用去重规则。
  for (let i=0;i<12 && current() && allCandles.length && allCandles[0].timestamp>from;i++) {
    const before=allCandles[0].timestamp;
    const value=await api(withAdjustParam(historyRequest({symbol,interval,before})));
    if (!current()) return;
    const merged=mergeOlderBars(allCandles,value.candles,before);
    if (!merged.added.length) {
      if (allCandles[0].timestamp<before) continue;
      break;
    }
    allCandles=merged.candles;
    payload={...payload,candles:allCandles};
    if (isBinPerpSymbol(symbol)) Object.assign(payload.meta,binPerpCoverage(allCandles,interval));
    const more=historyHasMore({addedCount:merged.added.length,received:value.candles.length,requested:HISTORY_PAGE,exhausted:value.meta?.exhausted,historyIncomplete:value.meta?.historyIncomplete});
    await new Promise(resolve=>target.applyMoreData(merged.added,more,resolve));
    if (!more) break;
  }
  if (!current()) return;
  const rows=target.getDataList();
  if (!rows.length || rows[0].timestamp>from || rows.at(-1).timestamp<to) throw new Error('主图尚未加载到这个时段，可继续向左翻页后再定位。');
  const start=rows.findIndex(b=>b.timestamp>=from), end=rows.findLastIndex(b=>b.timestamp<=to);
  if (start<0 || end<start) throw new Error('这段时间内没有可定位的主图 K 线。');
  const width=target.getDrawPaneById('candle_pane')?.getMainWidget()?.getBounding()?.width;
  // 两端留出标签空间，缩放后价格轴宽度也可能随数值位数改变。
  if (width && end>start) target.setBarSpace(Math.max(1,Math.min(50,width/((end-start+1)*1.08+4))));
  const dataIndex=Math.round((start+end)/2);
  const center=target.convertToPixel({dataIndex},{paneId:'candle_pane'});
  if (width && Number.isFinite(center.x)) target.scrollByDistance(width/2-center.x);
  else target.scrollToDataIndex(dataIndex);
  renderHeader();
  if (width && end-start+1>width) return `此段共 ${end-start+1} 根，已定位到中部。可向两侧平移查看完整区段。`;
}
function subPaneIndicatorNames() {
  return state.indicators.filter(name => supportedIndicators.includes(name) && !onPricePane.has(name));
}
function moveSubPaneIndicator(name, delta) {
  if (connection?.role === 'reader') { toast('当前为只读访问；编辑图表需要编辑凭据。'); return; }
  const subs = subPaneIndicatorNames();
  const idx = subs.indexOf(name);
  const nextIdx = idx + delta;
  if (idx < 0 || nextIdx < 0 || nextIdx >= subs.length) return;
  [subs[idx], subs[nextIdx]] = [subs[nextIdx], subs[idx]];
  let cursor = 0;
  state.indicators = state.indicators.map(item =>
    (supportedIndicators.includes(item) && !onPricePane.has(item)) ? subs[cursor++] : item
  );
  syncIndicators();
  scheduleSave();
}
function syncSubPaneAutoScaleStates(target = chart) {
  if (!target || target !== chart) return;
  for (const pane of target.getAllDrawPanes?.() || []) {
    const id = pane.getId?.();
    if (!id || id === 'candle_pane' || id === 'x_axis_pane') continue;
    const btn = target.getDom?.(id, 'main')?.querySelector?.('.subpane-auto-btn');
    if (!btn) continue;
    const auto = pane.getAxisComponent?.()?.getAutoCalcTickFlag?.() !== false;
    btn.classList.toggle('active', auto);
    btn.setAttribute('aria-pressed', String(auto));
  }
}
function autoFitSubPane(paneId) {
  if (!chart || !paneId) return;
  const pane = chart.getDrawPaneById?.(paneId);
  const yAxis = pane?.getAxisComponent?.();
  if (!yAxis) return;
  yAxis.setAutoCalcTickFlag?.(true);
  if (typeof chart.adjustPaneViewport === 'function') {
    chart.adjustPaneViewport(false, true, true, true, true);
  } else {
    chart.getChartStore?.()?.adjustPaneViewport?.(false, true, true, true);
  }
  syncSubPaneAutoScaleStates(chart);
  rememberAxis(chart);
}
function syncSubPaneOrderControls(subNames) {
  if (!chart) return;
  for (const pane of chart.getAllDrawPanes?.() || []) {
    const id = pane.getId?.();
    if (!id || id === 'candle_pane' || id === 'x_axis_pane') continue;
    const mainEl = chart.getDom?.(id, 'main');
    if (!mainEl) continue;
    mainEl.querySelector('.subpane-order-controls')?.remove();
  }
  if (!subNames.length) return;
  const canReorder = subNames.length >= 2;
  subNames.forEach((name, idx) => {
    const paneId = subPanes.get(name);
    if (!paneId || paneId === 'candle_pane') return;
    const mainEl = chart.getDom?.(paneId, 'main');
    if (!mainEl) return;
    const auto = chart.getDrawPaneById?.(paneId)?.getAxisComponent?.()?.getAutoCalcTickFlag?.() !== false;
    const bar = document.createElement('div');
    bar.className = 'subpane-order-controls';
    bar.dataset.subpaneControls = name;
    const autoBtn = `<button type="button" class="subpane-auto-btn${auto ? ' active' : ''}" data-pane-auto="${esc(paneId)}" title="自适应纵轴 (Auto)" aria-label="自适应纵轴" aria-pressed="${auto ? 'true' : 'false'}">A</button>`;
    const moveBtns = canReorder
      ? `<button type="button" data-pane-move="${esc(name)}" data-move-dir="-1" title="上移 ${esc(name)} 窗格" aria-label="上移 ${esc(name)} 窗格" ${idx === 0 ? 'disabled' : ''}>↑</button><button type="button" data-pane-move="${esc(name)}" data-move-dir="1" title="下移 ${esc(name)} 窗格" aria-label="下移 ${esc(name)} 窗格" ${idx === subNames.length - 1 ? 'disabled' : ''}>↓</button>`
      : '';
    bar.innerHTML = `${autoBtn}${moveBtns}`;
    for (const evt of ['pointerdown', 'mousedown', 'dblclick']) {
      bar.addEventListener(evt, event => event.stopPropagation());
    }
    const autoEl = bar.querySelector('[data-pane-auto]');
    if (autoEl) {
      autoEl.onclick = event => {
        event.stopPropagation();
        autoFitSubPane(autoEl.dataset.paneAuto);
      };
    }
    bar.querySelectorAll('[data-pane-move]').forEach(btn => {
      btn.onclick = event => {
        event.stopPropagation();
        moveSubPaneIndicator(btn.dataset.paneMove, Number(btn.dataset.moveDir));
      };
    });
    mainEl.append(bar);
  });
  syncSubPaneAutoScaleStates(chart);
}
function syncIndicators() {
  const wantedSubs = subPaneIndicatorNames();
  const mountedSubs = [...subPanes.entries()].filter(([, pane]) => pane !== 'candle_pane').map(([name]) => name);
  const subOrderChanged = mountedSubs.length === wantedSubs.length
    ? mountedSubs.some((name, i) => name !== wantedSubs[i])
    : mountedSubs.some(name => wantedSubs.includes(name)) && wantedSubs.some((name, i) => mountedSubs[i] !== name);
  const preservedHeights = new Map();
  if (subOrderChanged) {
    for (const name of mountedSubs) {
      const paneId = subPanes.get(name);
      const h = chart.getDrawPaneById?.(paneId)?.getBounding?.()?.height;
      if (Number.isFinite(h) && h >= 40) preservedHeights.set(name, Math.round(h));
      chart.removeIndicator(paneId, name);
      subPanes.delete(name);
    }
  } else {
    for (const [name, pane] of subPanes) {
      if (!state.indicators.includes(name)) { chart.removeIndicator(pane, name); subPanes.delete(name); }
    }
  }
  for (const name of state.indicators) {
    if (!supportedIndicators.includes(name) || subPanes.has(name)) continue;
    const isMainPane = onPricePane.has(name);
    const config = {
      name,
      ...(state.indicatorParams[name]?{calcParams:state.indicatorParams[name]}:{}),
      ...(isMainPane ? { createTooltipDataSource: ({ crosshair }) => typeof crosshair?.paneId === 'string' ? {} : { name: '', calcParamsText: '', values: [], icons: [] } } : {}),
    };
    const height = preservedHeights.get(name) ?? (name === 'VOL' ? 75 : 95);
    const pane = chart.createIndicator(config,true,isMainPane?{id:'candle_pane'}:{id:`indicator_${name}`,height,minHeight:40});
    subPanes.set(name,pane || 'candle_pane');
  }
  const chipsHost = $('#indicator-chips');
  if (chipsHost) {
    chipsHost.dataset.subpaneOrder = wantedSubs.join(',');
    chipsHost.innerHTML = state.indicators.map(name => {
      const subIdx = wantedSubs.indexOf(name);
      const moveButtons = subIdx >= 0 && wantedSubs.length >= 2
        ? `<button type="button" class="indicator-move" data-move-indicator="${esc(name)}" data-move-dir="-1" title="上移 ${esc(name)} 窗格" aria-label="上移 ${esc(name)} 窗格" ${subIdx === 0 ? 'disabled' : ''}>↑</button><button type="button" class="indicator-move" data-move-indicator="${esc(name)}" data-move-dir="1" title="下移 ${esc(name)} 窗格" aria-label="下移 ${esc(name)} 窗格" ${subIdx === wantedSubs.length - 1 ? 'disabled' : ''}>↓</button>`
        : '';
      return `<span class="indicator-chip" data-indicator-chip="${esc(name)}"><i></i><button data-edit-indicator="${esc(name)}" title="调整参数">${esc(name)} ${esc((state.indicatorParams[name]||[]).join(' / '))}</button>${moveButtons}<button data-remove-indicator="${esc(name)}" aria-label="移除 ${esc(name)}">×</button></span>`;
    }).join('');
    $$('[data-remove-indicator]').forEach(button => button.onclick = () => toggleIndicator(button.dataset.removeIndicator));
    $$('[data-edit-indicator]').forEach(button => button.onclick = () => indicatorParameters(button.dataset.editIndicator));
    $$('[data-move-indicator]').forEach(button => button.onclick = () => moveSubPaneIndicator(button.dataset.moveIndicator, Number(button.dataset.moveDir)));
  }
  syncSubPaneOrderControls(wantedSubs);
  invalidatePricePlusGeom();
  if(chart)markPriceAxes(chart);
  syncSecondaryIndicators();
}
function syncSecondaryIndicators() {
  if (!state.dual || !secondaryChart) return;
  const wantedSubs = subPaneIndicatorNames();
  const mountedSubs = [...secondarySubPanes.entries()].filter(([, pane]) => pane !== 'candle_pane').map(([name]) => name);
  const subOrderChanged = mountedSubs.length === wantedSubs.length
    ? mountedSubs.some((name, i) => name !== wantedSubs[i])
    : mountedSubs.some(name => wantedSubs.includes(name)) && wantedSubs.some((name, i) => mountedSubs[i] !== name);
  if (subOrderChanged) {
    for (const name of mountedSubs) {
      secondaryChart.removeIndicator(secondarySubPanes.get(name), name);
      secondarySubPanes.delete(name);
    }
  } else {
    for (const [name, pane] of secondarySubPanes) {
      if (!state.indicators.includes(name)) {
        secondaryChart.removeIndicator(pane, name);
        secondarySubPanes.delete(name);
      }
    }
  }
  for (const name of state.indicators) {
    if (!supportedIndicators.includes(name)) continue;
    const isMainPane = onPricePane.has(name);
    if (secondarySubPanes.has(name)) {
      if (state.indicatorParams[name]) secondaryChart.overrideIndicator({ name, calcParams: state.indicatorParams[name] }, secondarySubPanes.get(name));
      continue;
    }
    const config = {
      name,
      ...(state.indicatorParams[name] ? { calcParams: state.indicatorParams[name] } : {}),
      ...(isMainPane ? { createTooltipDataSource: ({ crosshair }) => typeof crosshair?.paneId === 'string' ? {} : { name: '', calcParamsText: '', values: [], icons: [] } } : {}),
    };
    const height = name === 'VOL' ? 75 : 95;
    const pane = secondaryChart.createIndicator(config, true, isMainPane ? { id: 'candle_pane' } : { id: `indicator_${name}`, height, minHeight: 40 });
    secondarySubPanes.set(name, pane || 'candle_pane');
  }
  markPriceAxes(secondaryChart);
}
function refreshIndicatorsModal() {
  for (const button of $$('#modal [data-indicator]')) {
    const active = state.indicators.includes(button.dataset.indicator);
    button.classList.toggle('active', active);
    const badge = button.querySelector('span');
    if (badge) badge.textContent = active ? '✓' : '+';
  }
}
function toggleIndicator(name) {
  if (connection?.role === 'reader') { toast('当前为只读访问；编辑图表需要编辑凭据。'); return; }
  state.indicators = state.indicators.includes(name)?state.indicators.filter(value=>value!==name):[...state.indicators,name];
  syncIndicators(); refreshIndicatorsModal(); scheduleSave();
}
function applyTheme() {
  document.body.classList.toggle('light',state.theme==='light');
  invalidateChartColors();
  lastCountdownKey.delete(chart);
  if(secondaryChart)lastCountdownKey.delete(secondaryChart);
  $('#theme-button').innerHTML = icon(state.theme==='light'?'moon':'sun');
  if(chart)styleChart(chart);if(secondaryChart)styleChart(secondaryChart);
  if($('#drawing-object-list'))renderDrawingObjects();
}
let hoveredCandleTime=null;
let ohlcNodes=null,lastOhlcSig='',pendingOhlcBar=undefined,ohlcRafId=null;
function ensureOhlcNodes(host){
  if(ohlcNodes && ohlcNodes.host===host && ohlcNodes.open.isConnected)return ohlcNodes;
  host.innerHTML='<span>开<b></b></span><span>高<b></b></span><span>低<b></b></span><span>收<b></b></span><span>量<b></b></span><span class="candle-change" title="相对前一根 K 线收盘价">涨跌<b></b></span>';
  const bs=host.querySelectorAll('b');
  ohlcNodes={host,open:bs[0],high:bs[1],low:bs[2],close:bs[3],volume:bs[4],change:bs[5]};
  return ohlcNodes;
}
function scheduleOhlcRender(bar){
  pendingOhlcBar=bar||null;
  if(ohlcRafId!==null)return;
  ohlcRafId=requestAnimationFrame(()=>{
    ohlcRafId=null;
    const next=pendingOhlcBar;
    pendingOhlcBar=undefined;
    renderOhlc(next);
  });
}
function renderOhlc(bar) {
  const host=$('#ohlc-row');
  if(!host)return;
  if (!bar) {
    if(lastOhlcSig!=='empty'){
      lastOhlcSig='empty';
      ohlcNodes=null;
      host.textContent='开 —　高 —　低 —　收 —　量 —　涨跌 —';
      delete host.dataset.timestamp;
    }
    return;
  }
  const precision=chart?.getPriceVolumePrecision?.().price??2;
  const change=candleChange(visibleCandles(),bar);
  const sig=`${bar.timestamp}|${bar.open}|${bar.high}|${bar.low}|${bar.close}|${bar.volume}|${change.change}|${change.percent}|${precision}|${state.symbol}`;
  if(lastOhlcSig===sig)return;
  lastOhlcSig=sig;
  const nodes=ensureOhlcNodes(host);
  const ts=String(bar.timestamp);
  if(host.dataset.timestamp!==ts)host.dataset.timestamp=ts;
  const barSign=sign(bar.close-bar.open);
  const openText=fmt(bar.open),highText=fmt(bar.high),lowText=fmt(bar.low),closeText=fmt(bar.close);
  if(nodes.open.textContent!==openText)nodes.open.textContent=openText;
  if(nodes.open.className!==barSign)nodes.open.className=barSign;
  if(nodes.high.textContent!==highText)nodes.high.textContent=highText;
  if(nodes.high.className!==barSign)nodes.high.className=barSign;
  if(nodes.low.textContent!==lowText)nodes.low.textContent=lowText;
  if(nodes.low.className!==barSign)nodes.low.className=barSign;
  if(nodes.close.textContent!==closeText)nodes.close.textContent=closeText;
  if(nodes.close.className!==barSign)nodes.close.className=barSign;
  const volText=candleVolumeText(bar.volume);
  if(nodes.volume.textContent!==volText)nodes.volume.textContent=volText;
  const changeSign=sign(change.change);
  const changeText=`${Number.isFinite(change.change)?(change.change>0?'+':'')+fmt(change.change,precision):'—'} (${quotePct(change.percent)})`;
  if(nodes.change.textContent!==changeText)nodes.change.textContent=changeText;
  if(nodes.change.className!==changeSign)nodes.change.className=changeSign;
}
function delayLabel(meta) {if(!state.autoRefresh&&meta?.provider!=='csv')return '暂停更新';if(meta?.cache==='stale')return '离线缓存';if(meta?.provider==='csv')return '本地 CSV';if(meta?.feedType==='push')return meta.sourceTime>Date.now()+5000?'源时间待核对':Date.now()-meta.sourceTime>15000?'推送未更新':streamState==='live'?(meta.provider==='tradingview'&&meta.delayMinutes==null?'推送已连接 · 延迟未确认':'实时推送'):streamState==='reconnecting'?'推送重连中':'等待推送';if(meta?.feedType==='poll')return `公开报价 · ${Math.round((meta.pollIntervalMs||3000)/1000)}秒轮询`;return meta?.delayMinutes>0?`延迟 ${meta.delayMinutes} 分钟`:meta?.delayMinutes===0?'在线快照':'延迟未确认'; }
let quoteSource=null,quoteFailure='',candleFailure='',standby=null,standbyRetrying=false;
function checkPrimaryMarket(value){
  if(!standby)return;
  const fresh=value && value.meta.cache!=='stale' && !(Date.now()-value.candles.at(-1)?.closeTime>60000);
  if(fresh||!state.autoRefresh||replay||state.imports[state.symbol]){standby.stop();return;}
  if(standbyCryptoMarkets(currentInstrument()).length)standby.start(state.symbol,state.interval);
}
function standbyFooter(){
  const s=standby?.active;if(!s)return;
  const data=s.value;
  $('#data-status').textContent=data?`备用K线 · ${data.meta.providerName} · ${data.meta.device||'设备未记录'} · ${data.candles.length} 根`:'正在查询备用行情';
  $('#connection-status').textContent=data?`备用报价 · ${data.symbol} · ${s.live?'已取得行情':'上次快照'}`:'原市场暂不可用';
}
function snapshotQuoteSource(value){
  if(!value?.meta)return null;
  const source={...value.meta,...value.meta.quoteSource,cache:value.meta.quoteSource?.cache??value.meta.cache};
  if(value.quote?.fallback||!believableQuote(value.quote))source.feedType='candle-close';
  return source;
}
function quoteStatusText(){
  if(quoteFailure)return '更新失败 · '+quoteFailure;
  if(!quoteSource)return '等待报价';
  if(!state.autoRefresh&&quoteSource.provider!=='csv')return '暂停自动更新';
  if(quoteSource.feedType==='candle-close')return '使用 K 线收盘价';
  if(quoteSource.cache==='stale')return '离线缓存';
  if(quoteSource.cache==='hub')return '上次收到的报价';
  if(quoteSource.cache==='fresh')return '近期缓存';
  if(streamState==='reconnecting'&&state.autoRefresh)return '重连中';
  if(cryptoVenueInstrument(state.symbol)&&quoteSource.feedType==='poll')return Date.now()-payload?.quote?.timestamp>60000?'源时间较早':'交易所轮询 · 目标 5 秒';
  return delayLabel(quoteSource);
}
function showMarketSources(){
  openMarketSources({openModal,api,esc,catalog,selectSymbol,current:()=>{
    const s=standby?.active,d=s?.value;
    if(d)return {symbol:d.symbol,original:s.symbol,interval:d.interval,item:cryptoVenueInstrument(d.symbol),barMeta:d.meta,quoteMeta:snapshotQuoteSource(d),
      lastBar:d.candles.at(-1)?.timestamp,quoteTime:d.quote.timestamp,quoteStatus:s.live?'备用快照':'上次备用快照',barError:s.live?'':'备用更新失败'};
    return {symbol:state.symbol,interval:state.interval,item:currentInstrument(),
    barMeta:payload?.meta,quoteMeta:quoteSource,lastBar:allCandles.at(-1)?.timestamp,quoteTime:payload?.quote?.timestamp,
    quoteStatus:quoteStatusText(),barError:candleFailure||($('#chart-message').dataset.state==='error'?$('#connection-status').textContent:''),loading:$('#chart-area').getAttribute('aria-busy')==='true'};}});
}
const headerCache={symbol:'',name:'',meta:'',interval:'',watermark:'',priceText:'',priceClass:'',changeText:'',changeClass:'',conn:'',dot:'',data:''};
function ensureSecondaryOhlcNodes(host){
  if(secondaryOhlcNodes && secondaryOhlcNodes.host===host && secondaryOhlcNodes.open.isConnected)return secondaryOhlcNodes;
  host.innerHTML='<span>开<b></b></span><span>高<b></b></span><span>低<b></b></span><span>收<b></b></span><span>量<b></b></span>';
  const bs=host.querySelectorAll('b');
  secondaryOhlcNodes={host,open:bs[0],high:bs[1],low:bs[2],close:bs[3],volume:bs[4]};
  return secondaryOhlcNodes;
}
function renderSecondaryOhlc(bar){
  const host=$('#secondary-ohlc');
  if(!host)return;
  if(!bar){
    if(lastSecondaryOhlcSig!=='empty'){lastSecondaryOhlcSig='empty';secondaryOhlcNodes=null;host.textContent='等待 K 线…';}
    return;
  }
  const secSym=activeSecondarySymbol();
  const volText=isBinPerpSymbol(secSym)&&Number.isFinite(bar.volume)?fractionalVolume.format(bar.volume):fmt(bar.volume,0);
  const sig=`${bar.timestamp}|${bar.open}|${bar.high}|${bar.low}|${bar.close}|${bar.volume}`;
  if(sig===lastSecondaryOhlcSig)return;
  lastSecondaryOhlcSig=sig;
  const nodes=ensureSecondaryOhlcNodes(host);
  const cls=bar.close>=bar.open?'positive':'negative';
  nodes.open.textContent=fmt(bar.open);
  nodes.high.textContent=fmt(bar.high);
  nodes.low.textContent=fmt(bar.low);
  nodes.close.textContent=fmt(bar.close);
  nodes.close.className=cls;
  nodes.volume.textContent=volText;
}
function scheduleSecondaryOhlcRender(bar){
  pendingSecondaryOhlcBar=bar;
  if(secondaryOhlcRafId!==null)return;
  secondaryOhlcRafId=requestAnimationFrame(()=>{
    secondaryOhlcRafId=null;
    const next=pendingSecondaryOhlcBar;
    pendingSecondaryOhlcBar=undefined;
    renderSecondaryOhlc(next);
  });
}
function renderSecondaryHeader(){
  if(!state.dual)return;
  const secSym=activeSecondarySymbol();
  const linked=!state.secondarySymbol;
  const secMeta=secondaryPayload?.symbol===secSym?secondaryPayload.meta:undefined;
  const item=instrumentFor(secSym,secMeta);
  const bars=secondaryPayload?.symbol===secSym?(secondaryChart?.getDataList?.()||secondaryPayload?.candles||[]):[];
  const last=bars.at(-1);
  const quote=quotes.get(secSym)||(secondaryPayload?.symbol===secSym?secondaryPayload?.quote:null)||(last?{price:last.close,change:bars.length>1?last.close-bars.at(-2).close:null,changePercent:bars.length>1&&bars.at(-2).close?(last.close/bars.at(-2).close-1)*100:null}:null);
  const symBtn=$('#secondary-symbol-button');
  const displayTicker=marketCategory(item)==='us-binance'?item.baseAsset||secSym.replace(/^BINANCE:/,'').replace(/(?:USDT|USDC|USD1)$/,''):item.ticker||secSym;
  const shortName=item.name&&item.name!==secSym&&item.name!==displayTicker?item.name:'';
  const symKey=`${secSym}\0${displayTicker}\0${shortName}`;
  if(symBtn&&secondaryHeaderCache.symbol!==symKey){
    secondaryHeaderCache.symbol=symKey;
    symBtn.innerHTML=`${symbolMark(secSym)}<span class="secondary-symbol-ticker">${esc(displayTicker)}</span>${shortName?`<span class="secondary-symbol-name">${esc(shortName)}</span>`:''}<span class="secondary-caret" aria-hidden="true">▾</span>`;
    symBtn.title=`${secSym}${shortName?' · '+shortName:''}（点击切换右图品种）`;
    activateSymbolMarks(symBtn);
  }
  const linkBtn=$('#secondary-link-button');
  if(linkBtn&&secondaryHeaderCache.linked!==linked){
    secondaryHeaderCache.linked=linked;
    linkBtn.textContent=linked?'联动':'独立';
    linkBtn.classList.toggle('active',linked);
    linkBtn.setAttribute('aria-pressed',String(linked));
    linkBtn.title=linked?'当前与左图品种联动；点击切为独立品种':'当前为独立品种；点击恢复与左图联动';
  }
  const intervalSel=$('#secondary-interval');
  if(intervalSel&&secondaryHeaderCache.interval!==state.secondaryInterval){
    secondaryHeaderCache.interval=state.secondaryInterval;
    intervalSel.value=state.secondaryInterval;
  }
  const priceText=fmt(quote?.price),priceClass=sign(quote?.change);
  const priceEl=$('#secondary-price');
  if(priceEl){
    if(secondaryHeaderCache.priceText!==priceText){secondaryHeaderCache.priceText=priceText;priceEl.textContent=priceText;}
    if(secondaryHeaderCache.priceClass!==priceClass){secondaryHeaderCache.priceClass=priceClass;priceEl.className=priceClass;}
  }
  const changeText=Number.isFinite(quote?.changePercent)?quotePct(quote.changePercent):'';
  const changeEl=$('#secondary-change');
  if(changeEl){
    if(secondaryHeaderCache.changeText!==changeText){secondaryHeaderCache.changeText=changeText;changeEl.textContent=changeText;}
    if(secondaryHeaderCache.changeClass!==priceClass){secondaryHeaderCache.changeClass=priceClass;changeEl.className=priceClass;}
  }
  const wm=$('#secondary-watermark');
  const wmSub=`${state.secondaryInterval.toUpperCase()}${secMeta?.exchange||item.exchange?' · '+(secMeta?.exchange||item.exchange):''}`;
  const wmKey=`${secSym}\0${wmSub}`;
  if(wm){
    wm.classList.toggle('hidden',!chartPreferences.watermark);
    if(secondaryHeaderCache.watermark!==wmKey){
      secondaryHeaderCache.watermark=wmKey;
      wm.innerHTML=`${esc(secSym)}<span>${esc(wmSub)}</span>`;
    }
  }
  renderSecondaryOhlc(last);
}
function selectSecondarySymbol(symbol,{addToWatchlist=false}={}){
  if(!symbol||!enabledSymbol(symbol))return;
  if(addToWatchlist){
    try{state.watchlist=mergeWatchlist(state.watchlist,[symbol]).watchlist;}catch(error){toast(error.message);return;}
  }
  state.secondarySymbol=symbol;
  secondaryPayload=null;
  secondaryHeaderCache.symbol='';secondaryHeaderCache.linked=null;secondaryHeaderCache.watermark='';
  renderSecondaryHeader();
  renderWatchlist();
  if(state.dual){loadSecondary();connectMarket();}
  scheduleSave();
}
function renderHeader() {
  renderChartTime();
  syncAdjustButton();
  const item = currentInstrument(), bars = visibleCandles(), last = bars.at(-1);
  const relatedBtn=$('#related-charts');
  const hideRelated=!chartRelations().targets.length;
  if(relatedBtn && relatedBtn.hidden!==hideRelated)relatedBtn.hidden=hideRelated;
  if($('#drawing-object-list')){
    const panel=$('#drawing-objects-panel'),ready=canCopyChartDrawings();
    if(ready!==panel.hasAttribute('data-can-transfer')){
      panel.toggleAttribute('data-can-transfer',ready);
      if(ready)renderDrawingObjects();else clearDrawingExportPreview();
    }
  }
  const quote = replay ? {price:last?.close,change:last?.close-bars[0]?.close,changePercent:bars.length?(last.close/bars[0].close-1)*100:null} : payload?.quote;
  if(headerCache.symbol!==state.symbol){
    headerCache.symbol=state.symbol;
    $('#symbol-label').textContent=state.symbol;
    const markHtml=symbolMark(state.symbol);
    $('#symbol-mark').innerHTML=markHtml;
    $('#instrument-badge').innerHTML=markHtml;
    activateSymbolMarks($('#symbol-mark'));
    activateSymbolMarks($('#instrument-badge'));
  }
  if(headerCache.name!==item.name){
    headerCache.name=item.name;
    $('#instrument-name').textContent=item.name;
  }
  const barNotice=replay?'':chartHistoryNotice(state.symbol,state.interval,payload?.meta,last);
  const metaText=`${usStockLabel(item)?usStockLabel(item)+' · ':''}${payload?.meta.exchange||item.exchange||marketNames[item.market]||'本地'} · ${payload?.meta.currency||item.currency||''} · K线 ${payload?.meta.providerName||'待确认'}${barNotice?' · '+barNotice:''}`;
  if(headerCache.meta!==metaText){headerCache.meta=metaText;$('#instrument-meta').textContent=metaText;}
  if(headerCache.interval!==state.interval){
    headerCache.interval=state.interval;
    $('#interval-label').textContent=state.interval.toUpperCase();
    $$('#periods button').forEach(button=>{const selected=button.dataset.interval===state.interval;button.classList.toggle('selected',selected);button.setAttribute('aria-pressed',String(selected));});
  }
  const watermarkSub=payload?.meta.exchange||item.exchange||marketNames[item.market]||'';
  const watermarkKey=`${state.symbol}\0${watermarkSub}`;
  if(headerCache.watermark!==watermarkKey){
    headerCache.watermark=watermarkKey;
    const watermark=document.querySelector('.chart-watermark');
    if(watermark)watermark.innerHTML=`${esc(state.symbol)}<span>${esc(watermarkSub)}</span>`;
  }
  const priceText=fmt(quote?.price),priceClass=sign(quote?.change);
  if(headerCache.priceText!==priceText){headerCache.priceText=priceText;$('#last-price').textContent=priceText;}
  if(headerCache.priceClass!==priceClass){headerCache.priceClass=priceClass;$('#last-price').className=priceClass;}
  uiMotion.price($('#last-price'),quote?.price,`header:${state.symbol}:${state.interval}:${replay}`);
  const changeText=`${Number.isFinite(quote?.change)?(quote.change>=0?'+':'')+fmt(quote.change):'—'}  ${quotePct(quote?.changePercent)}`;
  if(headerCache.changeText!==changeText){headerCache.changeText=changeText;$('#price-change').textContent=changeText;}
  if(headerCache.changeClass!==priceClass){headerCache.changeClass=priceClass;$('#price-change').className=priceClass;}
  const ohlcBar=(hoveredCandleTime!=null && hoveredCandleBar?.timestamp===hoveredCandleTime) ? hoveredCandleBar : last;
  renderOhlc(ohlcBar);
  const age=payload?.quote?.timestamp?Math.max(0,Date.now()-payload.quote.timestamp):null;
  const sessionEnd=payload?.meta.currentSession?.end,quoteTime=payload?.quote?.timestamp;
  const atClose=['us','hk'].includes(item.market)&&payload?.meta.provider==='yahoo'&&Number.isFinite(sessionEnd)&&Date.now()>=sessionEnd&&quoteTime>=sessionEnd&&quoteTime<sessionEnd+60000;
  let timing='';
  if(atClose)timing=` · 常规收盘 ${chartDateTime(quoteTime,chartTimezone('exchange',payload.meta.timezone)).slice(5).replace('T',' ')}（交易所时间）`;
  else if(age!==null)timing=quoteTime>Date.now()+5000?' · 源时间晚于本机':` · 报价距今 ${age<60000?Math.floor(age/1000)+'秒':Math.floor(age/60000)+'分钟'}`;
  const connText=replay?'历史回放':`报价 · ${quoteSource?.providerName||'待确认'}${quoteSource?.device?' · '+quoteSource.device:''} · ${quoteStatusText()}${timing}`;
  if(headerCache.conn!==connText){headerCache.conn=connText;$('#connection-status').textContent=connText;}
  const dotBg=payload?.meta.cache==='stale'||(age>20000&&!atClose)||streamState==='reconnecting'?'#d5aa62':'';
  if(headerCache.dot!==dotBg){headerCache.dot=dotBg;$('#connection-dot').style.background=dotBg;}
  const dataText=`K线 · ${payload?.meta.providerName||'待确认'}${payload?.meta.device?' · '+payload.meta.device:''} · ${candleFailure?'更新失败':candleSourceState(payload?.meta)} · ${bars.length} 根 · ${state.interval.toUpperCase()}${historyNote && !replay ? ' · '+historyNote : ''}`;
  if(headerCache.data!==dataText){headerCache.data=dataText;$('#data-status').textContent=dataText;}
  standbyFooter();
  const detail=$('#instrument-detail');
  if(detail && !detail.hidden){
    const first=bars[0];
    let min=null,max=null;
    for(const b of bars){if(min===null||b.low<min)min=b.low;if(max===null||b.high>max)max=b.high;}
    detail.innerHTML=`<h3>${esc(item.name)}</h3><div class="detail-price ${priceClass}">${priceText}</div><div class="detail-change ${priceClass}">${quotePct(quote?.changePercent)} <span class="muted">${replay?'回放区间':quote?.changePeriod==='rolling-24h'?'24 小时':'源报价涨跌幅'}</span></div><div class="detail-stats"><div><label>区间最高</label><strong>${fmt(max)}</strong></div><div><label>区间最低</label><strong>${fmt(min)}</strong></div><div><label>载入 K 线</label><strong>${bars.length}</strong></div><div><label>起始交易日</label><strong>${first?shortDate(first.timestamp):'—'}</strong></div></div><p class="detail-source">${esc(quoteSource?.providerName||'—')} · ${esc(quoteStatusText())}<br>报价时间 ${esc(date(quote?.timestamp||last?.timestamp))}</p>`;
  }
}
const watchRowsBySymbol=new Map();
function updateWatchRowQuote(row,quote){
  const priceText=fmt(quote?.price);
  const deltaText=Number.isFinite(quote?.change)?(quote.change>0?'+':'')+fmt(quote.change,quote.price<1?6:quote.price<10?4:2):'—';
  const changeText=quotePct(quote?.changePercent);
  const pos=quote?.change>0,neg=quote?.change<0;
  for(const [selector,value] of [['.watch-price',priceText],['.watch-delta',deltaText],['.watch-change',changeText]]){
    const cell=row.querySelector(selector);if(!cell)continue;
    if(cell.textContent!==value)cell.textContent=value;
    cell.classList.toggle('positive',pos);cell.classList.toggle('negative',neg);
  }
}
function patchWatchlistQuote(symbol){
  const rows=watchRowsBySymbol.get(symbol);
  if(!rows?.length)return;
  const quote=quotes.get(symbol);
  for(const row of rows)if(row.isConnected)updateWatchRowQuote(row,quote);
}
function renderWatchlist() {
  const source=selectedTradingViewWatchlist(),host=$('#watchlist'),sourceKey=source?tradingViewWatchlist:'native';
  if(host.dataset.source!==sourceKey){host.replaceChildren();host.dataset.source=sourceKey;}
  const focusedKey=document.activeElement?.closest('[data-watch]')?.dataset.watchKey;
  const focusedRemove=document.activeElement?.hasAttribute('data-remove-watch');
  for(const button of $$('[data-market], [data-tv-watchlist]')){
    const selected=source?button.dataset.tvWatchlist===tradingViewWatchlist:button.dataset.market===marketFilter;
    button.classList.toggle('selected',selected);button.setAttribute('aria-pressed',String(selected));
  }
  $('#add-watchlist').classList.toggle('hidden',Boolean(source));
  const instrument=symbol=>catalog.find(item=>item.symbol===symbol)||cryptoVenueInstrument(symbol)||tradingViewInstrument(symbol,symbol===state.symbol?payload?.meta:undefined)||{symbol,name:symbol,market:state.imports[symbol]?'local':'us'};
  const rows=[];
  if(source?.charts){
    for(const layout of source.charts)if(enabledSymbol(layout.symbol))rows.push({key:`chart:${layout.id}`,item:instrument(layout.symbol),layout});
  }else if(source){
    const layouts=new Map();
    for(const layout of tradingViewLibrary.charts)if(!layouts.has(layout.symbol))layouts.set(layout.symbol,layout);
    source.sections.forEach((section,index)=>{
      const symbols=section.symbols.filter(enabledSymbol);
      if(section.name)rows.push({key:`section:${index}`,heading:section.name});
      symbols.forEach((symbol,position)=>rows.push({key:`${index}:${position}:${symbol}`,item:instrument(symbol),layout:layouts.get(symbol)}));
    });
  }else{
    for(const item of state.watchlist.filter(enabledSymbol).map(instrument).filter(item=>matchesMarket(item,marketFilter)))rows.push({key:item.symbol,item});
  }
  $('#watchlist-count').textContent=String(rows.filter(row=>row.item).length);
  const title=$('#watchlist-title');title.textContent=source?`TradingView · ${source.name}`:marketFilter==='all'?'自选表':(marketNames[marketFilter]||'自选表');title.title=title.textContent;
  const existing=new Map([...host.querySelectorAll('[data-watch-key]')].map(row=>[row.dataset.watchKey,row]));
  const wanted=new Set(rows.map(row=>row.key));
  for(const [key,row] of existing)if(!wanted.has(key))row.remove();
  if(rows.length)host.querySelector('.watchlist-empty')?.remove();
  else if(!host.querySelector('.watchlist-empty')){
    const empty=document.createElement('p');empty.className='search-hint watchlist-empty';empty.textContent=source?'这个 TradingView 列表没有可显示的品种。':'这个市场还没有自选，点右上角 + 添加。';host.append(empty);
  }
  watchRowsBySymbol.clear();
  rows.forEach(({key,item,layout,heading},index)=>{
    let row=existing.get(key);
    if(heading){
      if(!row){row=document.createElement('div');row.className='watchlist-section-heading';row.dataset.watchKey=key;}
      if(row.textContent!==heading)row.textContent=heading;
      if(host.children[index]!==row)host.insertBefore(row,host.children[index]||null);
      return;
    }
    const quote=quotes.get(item.symbol),label=usStockLabel(item),ticker=marketCategory(item)==='us-binance'?item.baseAsset||item.symbol.replace(/^BINANCE:/,'').replace(/(?:USDT|USDC|USD1)$/,''):item.ticker||item.symbol;
    const name=source?.charts?layout.name:item.name;
    const drawingStatus=layout?.drawingCount?`${layout.drawingCount} 个标注`:layout?.drawingsRead===false?'标注未读取':'';
    const description=source?.charts?[item.symbol.replace(/^TV:/,''),layout.interval?.toUpperCase(),drawingStatus].filter(Boolean).join(' · '):[label,name].filter(Boolean).join(' · ');
    const isNew=!row;
    if(isNew){
      row=document.createElement('div');row.className='watch-row';row.setAttribute('role','button');row.tabIndex=0;row.draggable=!source;row.dataset.watch=item.symbol;row.dataset.watchKey=key;
      row.innerHTML=`<span class="watch-name"></span><span class="watch-price"></span><span class="watch-delta"></span><span class="watch-change"></span>${source?'':`<button class="remove-watch" data-remove-watch="${esc(item.symbol)}" aria-label="从自选移除 ${esc(item.symbol)}">×</button>`}`;
    }
    let list=watchRowsBySymbol.get(item.symbol);
    if(!list){list=[];watchRowsBySymbol.set(item.symbol,list);}
    list.push(row);
    const headline=source?.charts?name||ticker:ticker;
    const identity=JSON.stringify([headline,description]);
    if(watchRowIdentities.get(row)!==identity){
      row.querySelector('.watch-name').innerHTML=`${symbolMark(item.symbol)}<span><span class="ticker">${esc(headline)}</span><span class="company">${source?.charts?esc(description):`${label?`<span class="watch-market">${esc(label)}</span> · `:''}${esc(name)}`}</span></span>`;
      row.title=[headline,description].filter(Boolean).join(' · ');watchRowIdentities.set(row,identity);activateSymbolMarks(row);
    }
    const selected=item.symbol===state.symbol&&(!source?.charts||layout.id===tradingViewChartId);
    const secondarySelected=Boolean(state.dual&&item.symbol===activeSecondarySymbol()&&item.symbol!==state.symbol);
    row.classList.toggle('selected',selected);row.classList.toggle('secondary-selected',secondarySelected);row.setAttribute('aria-pressed',String(selected||secondarySelected));
    updateWatchRowQuote(row,quote);
    // Keep hovered rows, logos and controls mounted across every quote update.
    if(host.children[index]!==row)host.insertBefore(row,host.children[index]||null);
    if(key===focusedKey&&!row.contains(document.activeElement))(focusedRemove?row.querySelector('[data-remove-watch]'):row)?.focus({preventScroll:true});
    row._watchMeta={symbol:item.symbol,layout,imported:Boolean(source)};
    if(isNew){
      const openRow=()=>{
        const m=row._watchMeta;
        if(state.dual&&activeChartPane==='secondary')return selectSecondarySymbol(m.symbol);
        return m.imported?openTradingViewChart(m.symbol,m.layout):selectSymbol(m.symbol);
      };
      row.onclick=event=>{if(event.target.closest('[data-remove-watch]')||row.classList.contains('dragging'))return;void openRow();};
      row.onkeydown=event=>{if(event.target===row&&(event.key==='Enter'||event.key===' ')){event.preventDefault();void openRow();}};
      row.oncontextmenu=event=>{event.preventDefault();event.stopPropagation();const m=row._watchMeta;openWatchMenu(event.clientX,event.clientY,m.symbol,{open:openRow,imported:m.imported});};
      if(!source){
        row.ondragstart=event=>{row.classList.add('dragging');event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',row.dataset.watch);};
        row.ondragover=event=>{event.preventDefault();row.classList.add('drag-over');};
        row.ondragleave=()=>row.classList.remove('drag-over');
        row.ondrop=event=>{
          event.preventDefault();row.classList.remove('drag-over');
          const from=event.dataTransfer.getData('text/plain');const to=row.dataset.watch;
          if(!from||from===to)return;
          const next=state.watchlist.filter(symbol=>symbol!==from);const idx=next.indexOf(to);if(idx<0)return;
          next.splice(idx,0,from);state.watchlist=next;renderWatchlist();scheduleSave();
        };
        row.ondragend=()=>row.classList.remove('dragging');
        const removeBtn=row.querySelector('[data-remove-watch]');
        if(removeBtn)removeBtn.onclick=event=>{event.stopPropagation();const sym=row._watchMeta.symbol;state.watchlist=state.watchlist.filter(symbol=>symbol!==sym);renderWatchlist();scheduleSave();};
      }
    }
  });
}
async function refreshWatchlist({force=false}={}){
  // 前 47 个自选随共享 SSE 推送/轮询更新（服务端已含轮询兜底）；这里只补流没覆盖的尾部，
  // 避免定时对全部自选拉 1d 快照、与 hub 实时轮询抢同一批上游（尤其 binance-perp 镜像）。
  const symbols=watchlistQuoteSymbols();
  const streamCovered=new Set([state.symbol,...symbols.slice(0,47)]);
  const queue=symbols.filter(symbol=>!state.imports[symbol]&&(force||!streamCovered.has(symbol)));
  if(!queue.length)return;
  await Promise.all(Array.from({length:3},async()=>{
    while(queue.length){const symbol=queue.shift();try{const value=await api(`/api/candles?${new URLSearchParams({symbol,interval:'1d',limit:2})}`);const old=quotes.get(symbol);if(believableQuote(value.quote)&&(!old?.timestamp||value.quote.timestamp>=old.timestamp))quotes.set(symbol,value.quote);patchWatchlistQuote(symbol);}catch{/* A missing quote stays explicitly blank. */}}
  }));
}
const currentDrawingAxis=()=>drawingTimeAxis(chart?.getDataList?.()||[],state.interval,payload?.meta);
function registerLocalOverlays(){
  // KLineCharts draws trend lines, rays and extended lines directly through their two handles.
  registerChartOverlays(registerOverlay,getOverlayClass);
  registerAgentStudyOverlay(registerOverlay);
  const drawingDragContext={
    mark:()=>payload?.quote?.price,selected:()=>selectedDrawing,select:showSelection,precision:()=>chart?.getPriceVolumePrecision().price??2,
    hovered:()=>chart?.getChartStore?.().getOverlayStore().getHoverInstanceInfo().instance?.id,
    reverse:()=>chartPreferences.reverse,
    repaint:()=>chart?.updatePane(1,'candle_pane'),cursor:value=>{if($('#chart'))$('#chart').style.cursor=value;},
    point:event=>chart?.convertFromPixel({x:event.x,y:event.y},{paneId:'candle_pane'}),
    axis:currentDrawingAxis,
    timeAt:idx=>currentDrawingAxis()?.timeAt(idx),
    resolvePoints:points=>resolveDrawingPoints(points,currentDrawingAxis()),
    updatePoints:(id,points)=>chart.overrideOverlay({id,points:hydrateDrawingPoints(points,currentDrawingAxis(),chart.getDataList())}),
  };
  registerRectangleOverlay(registerOverlay,drawingDragContext);
  registerPositionOverlays(registerOverlay,{
    ...drawingDragContext,
    resolvePoints:points=>resolveDrawingPoints(points,currentDrawingAxis(),{orderSpan:true}),
    initialGeometry:(point,direction,settings)=>{
      const coordinate=chart.convertToPixel(point,{paneId:'candle_pane'}),pane=chart.getDrawPaneById('candle_pane'),axis=pane.getAxisComponent(),bounds=pane.getMainWidget().getBounding();
      const half=Math.min(70,Math.max(12,Math.min(coordinate.y-28,bounds.height-coordinate.y-28)));
      const distance=Math.abs(axis.convertFromPixel(coordinate.y+half)-point.value);
      const end=chart.convertFromPixel({x:coordinate.x+Math.min(180,Math.max(32,bounds.width-coordinate.x-12))},{paneId:'candle_pane'});
      return {distance:Math.max(settings.tickSize,distance),end};
    },
  });
  registerStudyOverlays(registerOverlay,{candles:visibleCandles});
  registerPathOverlays(registerOverlay,{toPixel:point=>chart?.convertToPixel(point,{paneId:'candle_pane'})});
  registerCurveOverlays(registerOverlay);
  registerOverlay({name:'localNote',totalStep:2,needDefaultPointFigure:true,createPointFigures:({overlay,coordinates})=>{
    const point=coordinates[0];if(!point)return [];
    const text=typeof overlay.extendData==='string'&&overlay.extendData?overlay.extendData:'标注';
    return [{type:'line',attrs:{coordinates:[{x:point.x,y:point.y},{x:point.x,y:point.y-36}]}},{type:'text',attrs:{x:point.x,y:point.y-40,text,align:'center',baseline:'bottom'}}];
  }});
}
function drawingKey(){return `${state.symbol}|${state.interval}`;}
function drawingSnapshot(){return symbolDrawings(state.drawings,state.symbol);}
function displayedDrawingEntries(drawings,symbol,interval){
  const entries=sharedDrawingEntries(drawings,symbol,interval);
  const layout=symbol===state.symbol&&tradingViewChartId
    ? tradingViewLibrary.charts.find(item=>item.id===tradingViewChartId&&item.symbol===symbol)
    : null;
  if(!layout)return entries;
  const ids=new Set(layout.drawingIds);
  return entries.filter(({drawing})=>!drawing.id.startsWith('tv-import-')||ids.has(drawing.id));
}
async function repairLegacyDrawingTimes(symbol,interval,candles,requestId){
  const groups=Object.entries(symbolDrawings(state.drawings,symbol)).filter(([,items])=>items.some(item=>item.points.some(point=>!Number.isFinite(point.timestamp))));
  if(!groups.length)return;
  const backup=Object.fromEntries(groups.map(([key,items])=>[key,structuredClone(items)]));
  try{if(!localStorage.getItem('shanhai-drawing-time-backup'))localStorage.setItem('shanhai-drawing-time-backup',JSON.stringify({at:Date.now(),drawings:backup}));}catch{}
  await Promise.all(groups.map(async([key,items])=>{
    const sourceInterval=key.slice(key.lastIndexOf('|')+1);
    try{
      const source=sourceInterval===interval?candles:(await api(`/api/candles?${new URLSearchParams({symbol,interval:sourceInterval,limit:String(INITIAL_BARS),adjust:currentAdjustMode()})}`)).candles;
      if(requestId!==loadingId||symbol!==state.symbol||!source?.length)return;
      for(const before of items){
        const values=state.drawings[key],index=values?.findIndex(item=>item.id===before.id);
        // Do not replace a remote edit or deletion received while fetching data.
        if(index>=0&&JSON.stringify(values[index])===JSON.stringify(before))values[index]=timestampDrawing(before,source,sourceInterval);
      }
    }catch{/* Keep the original anchors; a later visit can retry the source. */}
  }));
  if(requestId===loadingId&&symbol===state.symbol){restoreDrawings();drawingHistory.observe(symbol,drawingSnapshot());scheduleSave();}
}
function serializeDrawings(){
  if(!chart||!payload||restoringDrawings||connection?.role==='reader')return;
  const entries=[...drawingIds].map(id=>chart.getOverlayById(id)).filter(overlay=>overlay&&overlay.id!==pendingDrawing&&!overlay.isDrawing?.()).map(overlay=>timestampDrawing({id:overlay.id,name:overlay.name,points:overlay.points.map(({timestamp,dataIndex,value,xOffset})=>({...Number.isFinite(timestamp)?{timestamp}:{dataIndex},value,...(isFreehand(overlay.name)&&Number.isFinite(xOffset)?{xOffset}:{})})),...(overlay.styles?{styles:overlay.styles}:{}),...(overlay.extendData!==undefined?{extendData:overlay.extendData}:{}),visible:drawingVisibility.get(overlay.id)!==false,lock:overlay.lock,...(Number.isFinite(overlay.zLevel)?{zLevel:overlay.zLevel}:{})},chart.getDataList(),state.interval));
  const axis=drawingTimeAxis(chart.getDataList(),state.interval,payload?.meta);
  const canonical=entries.map(entry=>{
    const saved=drawingProjection.capture(entry,axis),display=drawingProjection.project(saved,axis);
    if(JSON.stringify(display.points)!==JSON.stringify(entry.points))chart.overrideOverlay({id:entry.id,points:display.points});
    return saved;
  });
  saveDrawingEntries(state.drawings,drawingKey(),canonical,drawingHomeKeys);
  const host=$('#chart');if(host)host.dataset.drawingCount=String(entries.length);
}
const drawingNames={...DRAWING_NAMES,simpleAnnotation:'文字'};
const drawingIcons={...Object.fromEntries(DRAWING_TOOLS.map(tool=>[tool.name,tool.icon])),simpleAnnotation:'text'};
function alertsForDrawing(drawingId){
  if(!drawingId)return [];
  return (state.alerts||[]).filter(a=>a&&a.kind==='drawing'&&a.drawingId===drawingId);
}
function updateDrawingAlertButton(overlay=chart?.getOverlayById?.(selectedDrawing)){
  const btn=$('#drawing-alert');if(!btn)return;
  if(!overlay||!isAlertableDrawing(overlay.name)){
    btn.classList.add('hidden');
    btn.classList.remove('has-alert');
    btn.setAttribute('aria-pressed','false');
    return;
  }
  const linked=alertsForDrawing(overlay.id);
  const activeCount=linked.filter(a=>!a.paused&&(!a.firedAt||a.frequency==='once_per_bar')).length;
  btn.classList.remove('hidden');
  btn.classList.toggle('has-alert',activeCount>0);
  btn.innerHTML=icon('alert')+(activeCount>0?`<span class="drawing-alert-badge">${activeCount}</span>`:'');
  const title=activeCount>0?`管理 K 线触碰警报 (${activeCount} 条运行中)`:linked.length?`管理 K 线触碰警报 (${linked.length} 条)`:'设置 K 线触碰警报';
  btn.title=title;
  btn.setAttribute('aria-label',title);
  btn.setAttribute('aria-pressed',String(activeCount>0));
  btn.disabled=connection?.role==='reader';
}
function showSelection(overlay,syncCanvas=true){
  if(!overlay||overlay.id===pendingDrawing||overlay.isDrawing?.()||MEASURE_TOOL_NAMES.includes(overlay.name)||overlay.id===SHIFT_MEASURE_ID||overlay.id===measureResultId){
    return;
  }
  if(syncCanvas&&(isPosition(overlay?.name)||overlay?.name==='rect')){
    // A drag can finish without a native click. Keep canvas and toolbar selection
    // together so clicking empty chart space also dismisses the position labels.
    const overlays=chart?.getChartStore?.().getOverlayStore();
    if(overlays?.getClickInstanceInfo().instance?.id!==overlay.id)overlays?.setClickInstanceInfo({paneId:'candle_pane',instance:overlay,figureType:2,figureKey:overlay.name==='rect'?'rectangle-body':'position-body',figureIndex:-1,attrsIndex:0},{});
  }
  if(selectedDrawing!==overlay?.id){closeInlineNoteEditor();drawingColorControl?.close();$('#drawing-transfer')?.popoverTargetElement?.hidePopover();}
  selectedDrawing=overlay?.id||'';
  const bar=$('#drawing-selection');if(!bar)return;
  bar.classList.toggle('position-selection',isPosition(overlay?.name));
  bar.classList.toggle('hidden',!selectedDrawing);
  if(!selectedDrawing)return;
  const label=$('#drawing-selection-label');
  const drawingName=drawingNames[overlay.name]||overlay.name;
  label.innerHTML=icon(drawingIcons[overlay.name]||'rectangle');
  label.title=drawingName;label.setAttribute('aria-label',drawingName);
  const locked=overlay.lock===true;
  $('#drawing-transfer').hidden=!canTransferDrawing(overlay) || !canCopyChartDrawings();
  updateDrawingAlertButton(overlay);
  $('#drawing-lock').innerHTML=icon(locked?'lock':'unlock')+(locked?'<span>解锁后调整</span>':'');
  $('#drawing-lock').classList.toggle('drawing-unlock-action',locked);
  $('#drawing-lock').title=locked?'解锁这条画线':'锁定这条画线';
  $('#drawing-lock').setAttribute('aria-label',$('#drawing-lock').title);
  $('#drawing-lock').setAttribute('aria-pressed',String(locked));
  const color=overlay.styles?.line?.color||chart?.getStyles()?.overlay?.line?.color||DEFAULT_DRAWING_COLOR;
  drawingColorControl?.setColor(color);
  drawingColorControl?.setDisabled(connection?.role==='reader');
  $('#drawing-width').max=isFreehand(overlay.name)?'24':String(Math.max(4,overlay.styles?.line?.size||1));$('#drawing-width').value=String(overlay.styles?.line?.size||1);
  $('#drawing-line-style').value=overlay.styles?.line?.style||'solid';
  syncDrawingStyleButton();
  $('#drawing-edit-text').classList.toggle('hidden',!['localNote','simpleAnnotation','simpleTag'].includes(overlay.name));
  $('#position-settings-button').classList.add('hidden');
  $('#position-settings-button').disabled=connection?.role==='reader';
  const host=$('#chart');if(host)host.dataset.selectedDrawing=selectedDrawing;
  if(isPosition(overlay.name)||overlay.name==='rect')chart?.updatePane(1,'candle_pane');
  applyDrawingPanelPosition();
}
function hideSelection(id){
  if(id&&id!==selectedDrawing)return;
  closeInlineNoteEditor();
  flushDrawingNudge();
  drawingColorControl?.close();
  $('#drawing-transfer')?.popoverTargetElement?.hidePopover();
  selectedDrawing='';$('#drawing-selection')?.classList.add('hidden');
  const host=$('#chart');if(host)host.dataset.selectedDrawing='';
  chart?.updatePane(1,'candle_pane');
}
function focusDrawingOnChart(drawingId){
  if(!drawingId||!chart)return false;
  if(drawingsHidden){
    drawingsHidden=false;
    settingsStorage.setItem('shanhai-hide-drawings','0');
    restoreDrawings();
  }
  const overlay=chart.getOverlayById?.(drawingId);
  if(!overlay){toast?.('未在当前图表中找到该画线');return false;}
  showSelection(overlay,true);
  const overlays=chart.getChartStore?.().getOverlayStore?.();
  if(overlays&&overlays.getClickInstanceInfo?.().instance?.id!==overlay.id){
    overlays.setClickInstanceInfo({paneId:'candle_pane',instance:overlay,figureType:2,figureKey:'',figureIndex:-1,attrsIndex:0},{});
  }
  const ts=overlay.points?.find(p=>Number.isFinite(p?.timestamp))?.timestamp;
  if(Number.isFinite(ts)){
    const visible=chart.getVisibleRange?.(), bars=chart.getDataList?.()||[];
    const fromTs=bars[Math.max(0,visible?.from??0)]?.timestamp, toTs=bars[Math.min(bars.length-1,visible?.to??bars.length-1)]?.timestamp;
    if(Number.isFinite(fromTs)&&Number.isFinite(toTs)&&(ts<fromTs||ts>toTs))chart.scrollToTimestamp?.(ts,220);
  }
  chart.updatePane?.(1,'candle_pane');
  return true;
}
function overlayMagnetMode(name){
  if(MEASURE_TOOL_NAMES.includes(name)||isPosition(name))return magnet==='strong_magnet'?'weak_magnet':magnet;
  return magnet;
}
function applyMagnetToDrawings(){
  if(!chart)return;
  for(const id of drawingIds){
    const overlay=chart.getOverlayById?.(id);
    if(overlay)chart.overrideOverlay({id,mode:overlayMagnetMode(overlay.name)});
  }
}
function placeOverlay(config){
  // A new drawing inherits only what was explicitly chosen (color/width/line style);
  // tools never touched keep their own initial look.
  const styles=config.styles??rememberedDrawingStyles(drawingColors);
  const created=chart.createOverlay({groupId:'user-drawings',mode:overlayMagnetMode(config.name),...config,...(styles?{styles}:{}),...drawingCallbacks(config.name)});
  const id=Array.isArray(created)?created[0]:created;
  if(id){drawingIds.add(id);drawingVisibility.set(id,config.visible!==false);if(drawingsHidden)chart.overrideOverlay({id,visible:false});}
  return id;
}
function commitFinishedDrawing(overlay){
  if(restoringDrawings)return;
  dismissToast('drawing-hint');
  pendingDrawing='';drawingIds.add(overlay.id);const again=currentTool;
  // The lock-all action applies to existing drawings. A newly drawn shape stays
  // editable even when every older drawing happens to be locked.
  currentTool='';$('#chart')?.classList.remove('freehand-ready');syncChartCursor();commitDrawings();
  const savedOverlay=chart.getOverlayById(overlay.id)||overlay;
  if(isPosition(overlay.name)||overlay.name==='localNote'||selectedDrawing===overlay.id)showSelection(savedOverlay);
  if(overlay.name==='localNote')openInlineNoteEditor(overlay.id);
  renderDrawingTools();
  if(keepDrawing&&again&&again!=='localNote')setTimeout(()=>beginDrawing(again,false),0);
}
// Ruler tools measure and then clear, like the Shift gesture: the finished
// box is never stored as a drawing. The latest result lingers for reference
// until the next click or Esc, then disappears.
function clearMeasureResult(){
  if(!measureResultId)return;
  const id=measureResultId;measureResultId='';
  drawingIds.delete(id);drawingVisibility.delete(id);
  if(!chart?.getOverlayById?.(id))return;
  restoringDrawings=true;
  try{chart.removeOverlay(id);}finally{restoringDrawings=false;}
}
function finishMeasureToolDrawing(overlay){
  dismissToast('drawing-hint');
  pendingDrawing='';currentTool='';
  $('#chart')?.classList.remove('freehand-ready');syncChartCursor();
  drawingIds.delete(overlay.id);drawingVisibility.delete(overlay.id);
  measureResultId=overlay.id;measureArmed=false;measureAnchor=null;measurePhase='done';
  hideSelection();renderDrawingTools();updateDrawingActions();
  syncMeasureReady();
}
function normalizeFinishedPath(overlay){
  const settings=overlay.name==='localPolyline'?pathSettings(overlay.extendData):null;
  const finalized=finalizePathPoints(overlay.points,{closed:Boolean(settings?.closed),dropLast:overlay._pathSnap===true});
  overlay._pathSnap=false;
  if(!finalized){
    pendingDrawing='';currentTool='';
    restoringDrawings=true;
    try{chart.removeOverlay(overlay.id);drawingIds.delete(overlay.id);drawingVisibility.delete(overlay.id);}finally{restoringDrawings=false;}
    renderDrawingTools();toast(`${drawingNames[overlay.name]||'图形'}至少需要两个节点。`);
    return false;
  }
  const extendData=overlay.name==='localPolyline'?pathSettings({closed:finalized.closed,fill:settings.fill}):undefined;
  chart.overrideOverlay({id:overlay.id,points:finalized.points,...(extendData?{extendData}:{})});
  return true;
}
function finishActivePath(){
  const overlay=pendingDrawing&&chart?.getOverlayById(pendingDrawing);
  if(!overlay||!isPath(overlay.name)||!overlay.isDrawing?.())return false;
  const drafted=finalizePathPoints(overlay.points.slice(0,Math.max(0,overlay.currentStep-1)));
  if(!drafted)return false;
  const extendData=overlay.name==='localPolyline'?pathSettings({closed:false,fill:pathSettings(overlay.extendData).fill}):undefined;
  chart.overrideOverlay({id:overlay.id,points:drafted.points,...(extendData?{extendData}:{})});
  chart.getChartStore().getOverlayStore().progressInstanceComplete();
  commitFinishedDrawing(overlay);
  return true;
}
function drawingCallbacks(name){return {
  ...drawingSelectionCallbacks(showSelection,hideSelection),
  onDrawEnd:({overlay})=>{
    if(restoringDrawings)return false;
    if(isPath(overlay.name)&&!normalizeFinishedPath(overlay))return false;
    // Channels expand from 3 drawing anchors to the full six-handle set the
    // moment the width click lands, matching TradingView's six handles.
    if(isChannelOverlay(overlay.name)){
      if(!expandChannelPoints(overlay,currentDrawingAxis())){
        pendingDrawing='';restoringDrawings=true;
        try{chart.removeOverlay(overlay.id);}finally{restoringDrawings=false;}
        dismissToast('drawing-hint');renderDrawingTools();return false;
      }
      chart.overrideOverlay({id:overlay.id,points:plainClone(overlay.points)});
    }
    // Ruler tools are measuring instruments, not saved drawings.
    if(MEASURE_TOOL_NAMES.includes(overlay.name)){finishMeasureToolDrawing(overlay);return false;}
    commitFinishedDrawing(overlay);return false;
  },
  // 实例回调会覆盖模板回调；通道单独接管，保留仓位和矩形的手柄初始化。
  ...(isChannelOverlay(name)?{
    onPressedMoveStart:event=>{
      const axis=currentDrawingAxis();
      const point=chart.convertFromPixel({x:event.x,y:event.y},{paneId:'candle_pane'});
      if(!Number.isFinite(point?.timestamp)&&Number.isFinite(point?.dataIndex)){
        const ts=axis?.timeAt?.(point.dataIndex);
        if(Number.isFinite(ts))point.timestamp=ts;
      }
      const snapshot=channelDragSnapshot(event.overlay,{axis,bodyPoint:point});
      if(!snapshot)return false;
      event.overlay._dragSnapshot=snapshot;
      return false;
    },
    onPressedMoving:event=>{
      const overlay=event.overlay,snapshot=overlay._dragSnapshot;
      if(!snapshot||overlay.points?.length!==6)return true;
      const axis=currentDrawingAxis();
      const point=chart.convertFromPixel({x:event.x,y:event.y},{paneId:'candle_pane'});
      if(!Number.isFinite(point?.timestamp)&&Number.isFinite(point?.dataIndex)){
        const ts=axis?.timeAt?.(point.dataIndex);
        if(Number.isFinite(ts))point.timestamp=ts;
      }
      if(!Number.isFinite(point?.value)||(!Number.isFinite(point?.timestamp)&&!Number.isFinite(point?.dataIndex)))return true;
      // 只有引擎点位是手柄；边线和色带都移动整个通道。
      const grip=/^overlay_figure_point_([0-5])$/.exec(event.figureKey||'');
      const index=grip?Number(grip[1]):-1;
      if(channelApplyDrag({snapshot,points:overlay.points,performPointIndex:index,performPoint:point,axis}))
        chart.overrideOverlay({id:overlay.id,points:plainClone(overlay.points)});
      return true;
    },
  }:{}),
  onPressedMoveEnd:event=>{
    if(isChannelOverlay(event.overlay?.name))event.overlay._dragSnapshot=null;
    commitDrawings();return false;
  },
  onRemoved:({overlay})=>{
    if(restoringDrawings)return false;
    drawingIds.delete(overlay.id);drawingVisibility.delete(overlay.id);hideSelection(overlay.id);
    // Deleting a sibling-interval mark must remove it from its home key, or it
    // reappears there on the next restore.
    const home=drawingHomeKeys.get(overlay.id);
    const id=overlay.id;
    if(home)state.drawings[home]=(state.drawings[home]||[]).filter(d=>d.id!==id);
    drawingHomeKeys.delete(id);
    queueMicrotask(()=>{commitDrawings();renderDrawingTools();});
    return false;
  },
  onRightClick:event=>{if(isPath(event.overlay?.name)&&event.overlay.isDrawing?.()){drawingMenuFromOverlay=true;queueMicrotask(()=>{drawingMenuFromOverlay=false;});if(!finishActivePath())cancelDrawing();return true;}showSelection(event.overlay);drawingMenuFromOverlay=true;openChartMenu(event.pageX??event.x??0,event.pageY??event.y??0,'drawing');queueMicrotask(()=>{drawingMenuFromOverlay=false;});return true;},
  onDoubleClick:({overlay})=>{if(!overlay.isDrawing?.()){showSelection(overlay);openDrawingSettings();return true;}return false;},
};}
function restoreDrawings(){
  const saved=structuredClone(displayedDrawingEntries(state.drawings,state.symbol,state.interval)),wanted=new Set(saved.map(({drawing})=>drawing.id));restoringDrawings=true;
  drawingHomeKeys=new Map();drawingProjection.clear();
  const axis=currentDrawingAxis();
  try{
    for(const id of [...drawingIds])if(!wanted.has(id)&&id!==pendingDrawing){chart.removeOverlay(id);drawingIds.delete(id);drawingVisibility.delete(id);}
    for(const {key,drawing:overlay} of saved){
      drawingHomeKeys.set(overlay.id,key);
      drawingVisibility.set(overlay.id,overlay.visible!==false);
      if(!getSupportedOverlays().includes(overlay.name))continue;
      // Legacy three-point channels upgrade to the six-handle form on load.
      expandChannelPoints(overlay,axis);
      const config={...drawingProjection.project(overlay,axis),groupId:'user-drawings',mode:overlayMagnetMode(overlay.name),...drawingCallbacks(overlay.name),lock:connection?.role==='reader'||overlay.lock,visible:!drawingsHidden&&overlay.visible!==false};
      const current=chart.getOverlayById(overlay.id);
      if(current&&current.name!==overlay.name)chart.removeOverlay(overlay.id);
      if(chart.getOverlayById(overlay.id))chart.overrideOverlay(config);else{const id=chart.createOverlay(config);if(id)drawingIds.add(id);}
    }
  }finally{restoringDrawings=false;}
  drawSharedNotes();
  updateDrawingActions();
  renderDrawingTools();
  if(selectedDrawing){const selected=chart.getOverlayById(selectedDrawing);if(selected)showSelection(selected,false);else hideSelection();}
  if($('#drawing-object-list'))renderDrawingObjects();
  if(state.dual&&secondaryChart&&secondaryPayload)restoreSecondaryDrawings();
}
function secondaryDrawingAxis(){
  if(!secondaryChart)return null;
  return drawingTimeAxis(secondaryChart.getDataList(),state.secondaryInterval,secondaryPayload?.meta);
}
function restoreSecondaryDrawings(){
  if(!state.dual||!secondaryChart||!secondaryPayload)return;
  const secSym=activeSecondarySymbol(),secInt=state.secondaryInterval;
  const saved=structuredClone(displayedDrawingEntries(state.drawings,secSym,secInt));
  const wanted=new Set(saved.map(({drawing})=>`sec-${drawing.id}`));
  secondaryDrawingProjection.clear();
  const axis=secondaryDrawingAxis();
  for(const id of [...secondaryDrawingIds]){
    if(!wanted.has(id)){secondaryChart.removeOverlay(id);secondaryDrawingIds.delete(id);}
  }
  for(const {drawing:overlay} of saved){
    if(!getSupportedOverlays().includes(overlay.name))continue;
    expandChannelPoints(overlay,axis);
    const projected=secondaryDrawingProjection.project(overlay,axis);
    const secId=`sec-${overlay.id}`;
    const config={...projected,id:secId,groupId:'secondary-user-drawings',mode:'normal',lock:true,visible:!drawingsHidden&&overlay.visible!==false};
    const current=secondaryChart.getOverlayById(secId);
    if(current&&current.name!==overlay.name)secondaryChart.removeOverlay(secId);
    if(secondaryChart.getOverlayById(secId))secondaryChart.overrideOverlay(config);
    else{const id=secondaryChart.createOverlay(config);if(id)secondaryDrawingIds.add(id);}
  }
  const host=$('#chart-secondary');
  if(host)host.dataset.drawingCount=String(secondaryDrawingIds.size);
}
function backupWatchlist(){writeWatchlistBackup(settingsStorage,state.watchlist,{pending:Boolean(connection?.local)&&JSON.stringify(state.watchlist)!==JSON.stringify(workspaceWatchlistBase),base:workspaceWatchlistBase});}
function scheduleSave(){if(sharedApplying)return;backupWatchlist();collaboration?.schedule();workspaceSync?.schedule();connectMarket();clearTimeout(saveTimer);saveTimer=setTimeout(()=>saveState(false),800);}
async function saveState(show=true){
  flushDrawingNudge();
  chartLayout.flush();
  serializeDrawings();backupWatchlist();
  const snapshot=structuredClone(state),watchlistBase=[...workspaceWatchlistBase];
  stateSave=stateSave.then(async()=>{
    try{
      if(workspaceSync?.base?.initialized){
        if(!await workspaceSync.flush())throw new Error('多端配置尚未同步，已保留本地修改并自动重试。');
      }else if(connection?.local){
        const result=await api('/api/state',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({...snapshot,watchlistBase})});
        if(validWatchlist(result.watchlist)){
          state.watchlist=mergeSavedWatchlist(snapshot.watchlist,state.watchlist,result.watchlist);workspaceWatchlistBase=[...result.watchlist];backupWatchlist();renderWatchlist();
        }
      }else settingsStorage.setItem('shanhai-workspace',JSON.stringify(snapshot));
      await collaboration?.flush();if(show)toast(collaboration?.conflicts.length?'本地草稿已保存，请在协作面板处理冲突。':collaboration?.retryBatch?'本地草稿已保存，共享修改正在重试。':'工作区与协作图表已保存。');return true;
    }catch(error){toast(`保存失败：${error.message}`);return false;}
  });
  return stateSave;
}
function removeComputed(){
  chart.removeOverlay({groupId:'backtest-signals'});chart.removeOverlay({groupId:'pine-signals'});
  chart.removeIndicator('candle_pane','LOCAL_PINE_OVERLAY');chart.removeIndicator('pine_pane','LOCAL_PINE_PANE');
  pineResult=null;backtestResult=null;
}
function applyInitialViewport(target,candles,hasMore,defaultBarSpace,layoutKey){
  cancelChartAnimation(target);
  for(const pane of target.getAllDrawPanes?.()||[])pane.getAxisComponent?.().setAutoCalcTickFlag?.(true);
  if(Math.abs((target.getBarSpace?.()??0)-defaultBarSpace)>1e-6)target.setBarSpace(defaultBarSpace);
  target.applyNewData(candles,hasMore);
  chartLayout.restore(target,layoutKey);
}
async function loadSymbol({refresh=false}={}){
  flushDrawingNudge();
  drawingExportJob?.abort();
  clearDrawingExportPreview();
  $('#drawing-transfer-picker')?.hidePopover();
  const linkedSecondary=state.dual&&!state.secondarySymbol;
  cancelChartAnimation(chart);if(linkedSecondary&&secondaryChart)cancelChartAnimation(secondaryChart);
  hidePricePlus();invalidatePricePlusGeom();
  chartLayout.suspend(chart);if(linkedSecondary&&secondaryChart)chartLayout.suspend(secondaryChart);
  cancelDrawing();hideSelection();
  const id=++loadingId;const symbol=state.symbol,interval=state.interval;
  if(standby?.active&&(standby.active.symbol!==symbol||standby.active.interval!==interval))standby.stop();
  quoteSource=null;quoteFailure='';candleFailure='';historyNote='';
  $('#connection-status').textContent='正在获取行情…';headerCache.conn='正在获取行情…';$('#chart-message').classList.remove('hidden');$('#chart-message').textContent=`正在获取 ${symbol} · ${interval.toUpperCase()} 的真实行情…`;
  $('#chart-message').dataset.state='loading';$('#chart-area').setAttribute('aria-busy','true');
  payload=null;if(linkedSecondary){secondaryPayload=null;secondaryChart?.applyNewData([],false);}liveMeta=null;allCandles=[];liveFeed.close();removeComputed();chart.applyNewData([],false);hoveredCandleTime=null;hoveredCandleBar=null;renderHeader();if(['backtest','data','collab'].includes(activeTab))renderPanel();
  agentPanel?.chartChanged();
  try{
    const value=state.imports[symbol]||await api(`/api/candles?${new URLSearchParams({symbol,interval,limit:String(INITIAL_BARS),adjust:currentAdjustMode(),...(refresh?{refresh:'1'}:{})})}`);
    if(id!==loadingId)return;
    if(Array.isArray(value.candles)&&!value.candles.length){
      $('#chart-message').dataset.state='empty';
      $('#chart-message').textContent='当前周期暂无 K 线。';
      $('#data-status').textContent=`${symbol} · ${interval.toUpperCase()} · 暂无 K 线`;headerCache.data=$('#data-status').textContent;
      checkPrimaryMarket(null);
      return;
    }
    payload=value;quoteSource=snapshotQuoteSource(value);allCandles=value.candles;const lastBar=allCandles.at(-1);
    // 上游兜底报价可能带未来时间戳；消毒成最后一根 K 线的诚实快照，避免压住后续实时推送。
    payload.quote=believableQuote(value.quote)?value.quote:{...value.quote,price:lastBar?.close??value.quote?.price,timestamp:lastBar?.timestamp};
    if(believableQuote(payload.quote))quotes.set(symbol,payload.quote);else quotes.delete(symbol);
    chart.setTimezone(chartTimezone(chartPreferences.timezone,value.meta.timezone));chart.setPriceVolumePrecision(allCandles.at(-1).close<1?6:allCandles.at(-1).close<10?4:2,0);
    installDrawingTimeScale(chart,interval,value.meta);
    applyInitialViewport(chart,allCandles.slice(),canPageHistory(allCandles,value),7.5,`main:${symbol}|${interval}`);
    rememberAxis(chart);restoreDrawings();
    serializeDrawings();drawingHistory.observe(state.symbol,drawingSnapshot());updateDrawingActions();syncAlertLines();
    $('#chart-message').classList.add('hidden');$('#chart-message').dataset.state='ready';renderHeader();renderWatchlist();agentPanel?.chartChanged();if(activeTab!=='accounts')renderPanel();
    if(state.dual&&!state.secondarySymbol)loadSecondary();connectMarket();scheduleSave();
    checkPrimaryMarket(value);
    void repairLegacyDrawingTimes(symbol,interval,allCandles,id);
    if (currentInstrument().market==='us' && !state.imports[symbol] && !value.meta.exhausted) void extendBrokerHistory(symbol,interval,id);
  }catch(error){
    if(id!==loadingId)return;
    candleFailure=error.message;$('#chart-message').dataset.state='error';
    $('#chart-message').innerHTML=`${esc(error.message)}<br><button class="secondary" id="retry-feed">重试</button> <button class="secondary" id="import-feed">导入 CSV</button>${symbol.startsWith('PYTH:')?'<button class="primary" id="configure-pyth">配置 PYTH 授权</button>':''}`;
    $('#retry-feed').onclick=()=>loadSymbol({refresh:true});$('#import-feed').onclick=()=>$('#csv-file').click();
    $('#configure-pyth')?.addEventListener('click',openPythSettings);
    $('#connection-status').textContent='行情暂不可用';headerCache.conn='行情暂不可用';$('#instrument-meta').textContent=error.message;headerCache.meta=error.message;
    $('#last-price').textContent='—';headerCache.priceText='—';$('#price-change').textContent='—';headerCache.changeText='—';$('#data-status').textContent=`${symbol} · ${interval.toUpperCase()} · 暂无数据`;headerCache.data=$('#data-status').textContent;
    checkPrimaryMarket(null);
    if(activeTab!=='accounts')renderPanel();
  }finally{
    if(id===loadingId)$('#chart-area').setAttribute('aria-busy','false');
  }
}
async function extendBrokerHistory(symbol,interval,id){
  const limit=5000-allCandles.length;
  if(limit<2 || !allCandles.length) return;
  historyNote='正在补券商历史';renderHeader();
  try {
    const page=await api('/api/candles?'+new URLSearchParams({symbol,interval,limit:String(limit),before:String(allCandles[0].timestamp),adjust:currentAdjustMode()}));
    if (id!==loadingId || replay || !payload) return;
    const merged=mergeOlderBars(allCandles,page.candles,allCandles[0].timestamp);
    if (merged.added.length) {
      allCandles=merged.candles;payload={...payload,candles:allCandles};
      chart.applyMoreData(merged.added,!page.meta.exhausted);
    }
    historyNote=page.meta.cache==='stale'?'更早数据来自缓存':page.meta.exhausted?'已到可用历史起点':page.meta.historyIncomplete?'历史暂未取全，可向左续载':'';
  } catch (error) {
    if (id!==loadingId) return;
    historyNote=error.code==='NO_DATA'?'已到可用历史起点':'历史补载失败，可向左重试';
  } finally { if (id===loadingId) {if(replay)historyNote='';renderHeader();} }
}
async function selectSymbol(symbol,{addToWatchlist=true,interval=state.interval,chartType=state.chartType,keepTradingViewLayout=false}={}){
  const symbolChanged=symbol!==state.symbol,intervalChanged=interval!==state.interval;
  const leaveLayout=tradingViewChartId&&!keepTradingViewLayout;
  if(!symbolChanged&&!intervalChanged){
    if(leaveLayout){serializeDrawings();cancelDrawing();exitReplay();rememberTradingViewChart(null);if(payload)restoreDrawings();renderWatchlist();}
    if(chartType!==state.chartType)setChartType(chartType);
    return;
  }
  let watchlist=state.watchlist;if(addToWatchlist)try{watchlist=mergeWatchlist(watchlist,[symbol]).watchlist;}catch(error){toast(error.message);return;}
  if(replay||replaySelecting)toast('切换标的，已退出 K 线回放。');flushDrawingNudge();serializeDrawings();exitReplay(false);stopPine();
  if(leaveLayout)rememberTradingViewChart(null);
  state.symbol=symbol;state.interval=interval;state.watchlist=watchlist;
  $('#symbol-label').textContent=symbol;headerCache.symbol='';
  if(chartType!==state.chartType)setChartType(chartType);
  renderWatchlist();const loading=loadSymbol();scheduleSave();await loading;
}
async function selectInterval(interval){
  if(interval===state.interval)return;
  if(state.imports[state.symbol]){toast('CSV 数据按导入周期显示；需要其他周期时请导入对应数据。');return;}
  if(replay||replaySelecting)toast('切换周期，已退出 K 线回放。');flushDrawingNudge();serializeDrawings();exitReplay(false);stopPine();state.interval=interval;await loadSymbol();
}
async function loadSecondary({refresh=false}={}){
  if(!state.dual||!secondaryChart)return;
  const symbol=activeSecondarySymbol(),interval=state.secondaryInterval;
  const target=secondaryChart,requestId=++secondaryLoadingId,startedAt=Date.now();
  if(!refresh){
    cancelChartAnimation(target);chartLayout.suspend(target);secondaryPayload=null;
    target.applyNewData([],false);
    for(const id of [...secondaryDrawingIds]){target.removeOverlay(id);secondaryDrawingIds.delete(id);}
    secondaryDrawingProjection.clear();
    renderSecondaryHeader();renderChartTime();
  }
  try{
    const value=state.imports[symbol]||await api(`/api/candles?${new URLSearchParams({symbol,interval,limit:String(INITIAL_BARS),adjust:currentAdjustMode(),...(refresh?{refresh:'1'}:{})})}`);
    if(!state.dual||requestId!==secondaryLoadingId||target!==secondaryChart||symbol!==activeSecondarySymbol()||interval!==state.secondaryInterval)return;
    secondaryPayload=value;
    const lastBar=value.candles?.at(-1);
    secondaryPayload.quote=believableQuote(value.quote)?value.quote:{...value.quote,price:lastBar?.close??value.quote?.price,timestamp:lastBar?.timestamp};
    if(believableQuote(secondaryPayload.quote))quotes.set(symbol,secondaryPayload.quote);
    secondaryChart.setTimezone(chartTimezone(chartPreferences.timezone,value.meta.timezone));
    if(Number.isFinite(lastBar?.close))secondaryChart.setPriceVolumePrecision(lastBar.close<1?6:lastBar.close<10?4:2,0);
    installDrawingTimeScale(secondaryChart,interval,value.meta);
    if(refresh){
      const current=secondaryChart.getDataList();
      const merged=mergeChartSnapshot(current,value,startedAt);
      if(isBinPerpSymbol(symbol))Object.assign(secondaryPayload.meta,binPerpCoverage(merged,interval));
      secondaryPayload.candles=merged;refreshChartData(target,merged,`secondary:${symbol}|${interval}`);
    }else{
      applyInitialViewport(secondaryChart,value.candles,canPageHistory(value.candles,value),5,`secondary:${symbol}|${interval}`);
    }
    restoreSecondaryDrawings();
    secondaryHeaderCache.symbol='';secondaryHeaderCache.watermark='';
    renderSecondaryHeader();
    renderChartTime();
    connectMarket();
  }catch(error){
    if(requestId!==secondaryLoadingId||target!==secondaryChart||symbol!==activeSecondarySymbol()||interval!==state.secondaryInterval)return;
    if(refresh && secondaryPayload)secondaryPayload.meta={...secondaryPayload.meta,cache:'stale'};
    else{secondaryPayload=null;secondaryChart?.applyNewData([],false);}
    toast(`对照图：${error.message}`);renderSecondaryHeader();renderChartTime();
  }
}
function toggleLayout(){
  if(replay){toast('请先退出回放，再切换双图布局。');return;}
  state.dual=!state.dual;$('#chart-area').classList.toggle('dual',state.dual);$('#chart-secondary').classList.toggle('hidden',!state.dual);
  invalidatePricePlusGeom();
  if(state.dual){
    secondaryChart=init('chart-secondary');styleChart(secondaryChart);secondaryChart.setOffsetRightDistance(55);bindPriceAxisWheel(secondaryChart);
    smoothNavCleanups.set(secondaryChart, attachSmoothNavigation(secondaryChart, $('#chart-secondary')));
    bindHistory(secondaryChart,'secondary');
    secondarySubPanes.clear();secondaryDrawingIds.clear();secondaryDrawingProjection.clear();
    secondaryOhlcNodes=null;lastSecondaryOhlcSig='';
    Object.assign(secondaryHeaderCache,{symbol:'',linked:null,interval:'',priceText:'',priceClass:'',changeText:'',changeClass:'',watermark:''});
    syncSecondaryIndicators();
    secondaryChart.subscribeAction('onCrosshairChange',data=>{
      scheduleSecondaryOhlcRender(data?.kLineData||secondaryChart?.getDataList?.()?.at(-1));
    });
    secondaryChart.getDom()?.addEventListener('mouseleave',()=>{
      scheduleSecondaryOhlcRender(secondaryChart?.getDataList?.()?.at(-1));
    });
    const controls=document.createElement('div');controls.id='secondary-controls';controls.className='secondary-controls secondary-legend';
    controls.innerHTML=`<div class="secondary-legend-top"><button type="button" id="secondary-symbol-button" class="secondary-symbol-btn" title="切换右图品种"></button><select id="secondary-interval" aria-label="对照图周期">${Object.keys(INTERVAL_MS).map(value=>`<option value="${value}" ${value===state.secondaryInterval?'selected':''}>${value.toUpperCase()}</option>`).join('')}</select><button type="button" id="secondary-link-button" class="secondary-link-btn" aria-pressed="true">联动</button><span class="secondary-quote"><strong id="secondary-price">—</strong><span id="secondary-change"></span></span><span id="secondary-history-status"></span><button type="button" id="secondary-close" class="secondary-close-btn" title="关闭双图布局" aria-label="关闭双图布局">×</button></div><div id="secondary-ohlc" class="secondary-ohlc"></div>`;
    $('#chart-area').append(controls);
    const wm=document.createElement('div');wm.id='secondary-watermark';wm.className='chart-watermark secondary-watermark';
    $('#chart-area').append(wm);
    for(const evt of ['pointerdown','mousedown'])controls.addEventListener(evt,e=>e.stopPropagation());
    $('#secondary-symbol-button').onclick=()=>{setActiveChartPane('secondary');openSearch({title:'选择右图品种',onSelect:sym=>selectSecondarySymbol(sym)});};
    $('#secondary-interval').onchange=event=>{state.secondaryInterval=event.target.value;secondaryHeaderCache.interval='';secondaryHeaderCache.watermark='';renderSecondaryHeader();loadSecondary();scheduleSave();};
    $('#secondary-link-button').onclick=()=>{
      if(state.secondarySymbol){state.secondarySymbol='';}
      else{state.secondarySymbol=state.symbol;}
      secondaryHeaderCache.symbol='';secondaryHeaderCache.linked=null;secondaryHeaderCache.watermark='';
      renderSecondaryHeader();renderWatchlist();loadSecondary();connectMarket();scheduleSave();
    };
    $('#secondary-close').onclick=()=>toggleLayout();
    setActiveChartPane('primary');
    renderSecondaryHeader();
    renderDrawingTools();
    renderWatchlist();
    loadSecondary();
  }else{
    if(secondaryOhlcRafId!==null){cancelAnimationFrame(secondaryOhlcRafId);secondaryOhlcRafId=null;}
    secondaryOhlcNodes=null;lastSecondaryOhlcSig='';
    secondarySubPanes.clear();secondaryDrawingIds.clear();secondaryDrawingProjection.clear();
    detachSmoothNavigation(secondaryChart);unbindPriceAxis(secondaryChart);lastCountdownKey.delete(secondaryChart);
    chartLayout.unbind(secondaryChart);dispose('chart-secondary');secondaryChart=null;secondaryPayload=null;
    $('#secondary-controls')?.remove();$('#secondary-watermark')?.remove();
    setActiveChartPane('primary');
    renderWatchlist();
  }
  $('#layout-button').classList.toggle('active',state.dual);chart.resize();scheduleSave();
}

function userDrawingOverlays(){
  return [...drawingIds].map(id=>chart?.getOverlayById?.(id)).filter(overlay=>overlay&&overlay.id!==pendingDrawing&&!overlay.isDrawing?.());
}
function allDrawingsLocked(){
  const overlays=userDrawingOverlays();
  return overlays.length>0&&overlays.every(overlay=>overlay.lock===true);
}
function updateDrawingActions(){
  drawingsLocked=allDrawingsLocked();
  const host=$('#chart');if(host)host.dataset.lockedDrawings=String(userDrawingOverlays().filter(overlay=>overlay.lock===true).length);
  if($('#undo-drawing'))$('#undo-drawing').disabled=connection?.role==='reader'||!drawingHistory.canUndo(state.symbol);
  if($('#redo-drawing'))$('#redo-drawing').disabled=connection?.role==='reader'||!drawingHistory.canRedo(state.symbol);
}
function toggleAllDrawingLocks(){
  const next=!allDrawingsLocked();
  mutateDrawings(()=>{for(const overlay of userDrawingOverlays())chart.overrideOverlay({id:overlay.id,lock:next});});
  const selected=selectedDrawing&&chart.getOverlayById(selectedDrawing);
  if(selected)showSelection(selected);
}
function toggleDrawingLock(id){
  const overlay=chart?.getOverlayById(id);if(!overlay)return;
  mutateDrawings(()=>chart.overrideOverlay({id,lock:overlay.lock!==true}));
  const next=chart.getOverlayById(id);
  if(next&&next.id===selectedDrawing)showSelection(next);
}
let drawingNudgeTimer=null;
function flushDrawingNudge(){
  if(drawingNudgeTimer===null)return;
  clearTimeout(drawingNudgeTimer);drawingNudgeTimer=null;
  commitDrawings();
}
function nudgeSelectedDrawing(key,large=false){
  if(!selectedDrawing||!chart||!payload||!canEditDrawings())return false;
  const overlay=chart.getOverlayById(selectedDrawing);
  if(!overlay||overlay.isDrawing?.()||!overlay.points?.length)return false;
  if(overlay.lock){toast('该图形已锁定，请先解锁再微调。');return true;}
  const axis=currentDrawingAxis(),data=chart.getDataList()||[];
  const horizontal=key==='ArrowLeft'||key==='ArrowRight';
  const vertical=key==='ArrowUp'||key==='ArrowDown';
  let nextPoints;
  if(horizontal){
    if(overlay.name==='horizontalStraightLine')return true;
    const step=(key==='ArrowRight'?1:-1)*(large?5:1);
    const resolved=resolveDrawingPoints(overlay.points,axis);
    nextPoints=hydrateDrawingPoints(resolved.map(pt=>{
      const next={...pt};
      if(Number.isFinite(next.dataIndex)){
        const nextIdx=next.dataIndex+step;
        next.dataIndex=nextIdx;
        const ts=axis?.timeAt?.(nextIdx);
        if(Number.isFinite(ts))next.timestamp=ts;
        else delete next.timestamp;
      }else if(Number.isFinite(next.timestamp)){
        next.timestamp+=step*(INTERVAL_MS[state.interval]||60000);
      }
      return next;
    }),axis,data);
  }else if(vertical){
    if(overlay.name==='verticalStraightLine')return true;
    const yAxis=chart.getDrawPaneById?.('candle_pane')?.getAxisComponent?.();
    const pxStep=(key==='ArrowUp'?-1:1)*(large?10:2);
    const fallbackRatio=1+(key==='ArrowUp'?1:-1)*(large?0.01:0.002);
    nextPoints=overlay.points.map(pt=>{
      if(!Number.isFinite(pt?.value))return {...pt};
      let nextVal=pt.value*fallbackRatio;
      if(yAxis?.convertToPixel && yAxis?.convertFromPixel){
        const py=yAxis.convertToPixel(pt.value);
        if(Number.isFinite(py)){
          const candidate=yAxis.convertFromPixel(py+pxStep);
          if(Number.isFinite(candidate))nextVal=candidate;
        }
      }
      return {...pt,value:nextVal};
    });
  }else return false;
  chart.overrideOverlay({id:overlay.id,points:nextPoints});
  clearTimeout(drawingNudgeTimer);
  drawingNudgeTimer=setTimeout(()=>{drawingNudgeTimer=null;commitDrawings();},220);
  return true;
}
function commitDrawings(){
  if(restoringDrawings||!payload)return;
  serializeDrawings();drawingHistory.record(state.symbol,drawingSnapshot());
  const synced=syncAlertsWithDrawings(state.alerts,state.drawings,{symbol:state.symbol,interval:state.interval,currentTimestamp:allCandles.at(-1)?.timestamp??Date.now()});
  if(synced.changed){state.alerts=synced.alerts;syncAlertLines();refreshAlertsForEvent();}
  updateDrawingActions();
  if(selectedDrawing)updateDrawingAlertButton();
  if($('#drawing-object-list')&&$('#watchlist-panel')?.classList.contains('objects-open'))renderDrawingObjects();
  if(state.dual&&secondaryChart&&secondaryPayload)restoreSecondaryDrawings();
  scheduleSave();
}
function canEditDrawings(){
  if(connection?.role==='reader'){toast('当前为只读访问；编辑图表需要编辑凭据。');return false;}
  return true;
}
function cancelDrawing(){
  dismissToast('drawing-hint');
  closeDrawingMenu();
  exitMeasurePrep();
  if(freehandDrag){const pointerId=freehandDrag.pointerId;freehandDrag=null;const host=$('#chart');if(host?.hasPointerCapture(pointerId))host.releasePointerCapture(pointerId);}
  if(freehandFrame!==null){cancelAnimationFrame(freehandFrame);freehandFrame=null;}
  if(pendingDrawing){const id=pendingDrawing;pendingDrawing='';restoringDrawings=true;try{chart.removeOverlay(id);drawingIds.delete(id);drawingVisibility.delete(id);}finally{restoringDrawings=false;}}
  currentTool='';$('#chart')?.classList.remove('freehand-ready');syncChartCursor();renderDrawingTools();
}
function beginDrawing(name,announce=true){
  cancelDrawing();hideSelection();if(!name)return;
  if(!canEditDrawings())return;
  if(!allCandles.length){toast('请先载入行情。');return;}
  if(!getSupportedOverlays().includes(name)){toast('当前画图引擎不支持这个工具。');return;}
  if((state.drawings[drawingKey()]||[]).length>=200){toast('当前图表最多保存 200 个图形。');return;}
  let extendData;
  if(isTrendLine(name))extendData=TREND_SESSION_GRID;
  if(name==='localNote')extendData='标注';
  if(isCurve(name))extendData=curveSettings(undefined,name);
  if(isPosition(name)){
    try{extendData=positionSettings(JSON.parse(settingsStorage.getItem('shanhai-position-defaults')||'{}'));}catch{extendData=positionSettings();}
    if(!settingsStorage.getItem('shanhai-position-defaults'))extendData={...extendData,lotSize:currentInstrument().market==='crypto'?.001:1,tickSize:10**-(allCandles.at(-1).close<1?6:2)};
  }
  if(drawingsHidden)toggleDrawingVisibility();
  const choice=drawingChoice(name);if(choice){toolChoices[choice.group]=name;settingsStorage.setItem('shanhai-drawing-tools',JSON.stringify(toolChoices));}
  currentTool=name;pendingDrawing=isFreehand(name)?'':placeOverlay({name,...(extendData?{extendData}:{})});$('#chart').classList.toggle('freehand-ready',isFreehand(name));syncChartCursor();hidePricePlus();renderDrawingTools();
  const hint={kind:'drawing-hint'};
  if(isFreehand(name)){if(announce)toast(`${drawingNames[name]}：按住鼠标拖动绘制，松开完成；Esc 取消。`,hint);return;}
  if(isPath(name)){if(announce)toast(name==='localPolyline'?'折线：依次点击节点。点回起点闭合；双击、右键或 Esc 结束为开口。不足两个节点时取消。':'路径：依次点击节点，双击、右键或 Esc 结束。不足两个节点时取消。',hint);return;}
  if(MEASURE_TOOL_NAMES.includes(name)){if(announce)toast('测量：点击定起点，再点击定终点；结果不保存，点击空白处或按 Esc 清除。',hint);return;}
  if(isCurve(name)){if(announce)toast({localArc:'弧线：点击起点、终点，再点击弧线经过的位置；Esc 取消。',localCurve:'曲线：点击起点、终点，再点击控制点设定弯曲；Esc 取消。',localDoubleCurve:'双曲线：点击起点、终点，再依次点击两个控制点；Esc 取消。'}[name],hint);return;}
  if(name==='localNote'){if(announce)toast('文字标注：点击图表放置标注，放置后可直接编辑文字；Esc 取消。',hint);return;}
  if(announce)toast(isPosition(name)?'点击入场位置放置仓位；拖左侧手柄调止盈止损，右侧手柄调宽度，双击打开设置。':`${drawingNames[name]||name}：在图上点击放置锚点，Esc 取消。`,hint);
}
function freehandSample(event){
  const root=chart?.getDom(),pane=chart?.getDrawPaneById('candle_pane'),bounds=pane?.getMainWidget().getBounding();if(!root||!bounds)return null;
  const rect=root.getBoundingClientRect(),x=event.clientX-rect.left-(bounds.left||0),y=event.clientY-rect.top-(bounds.top||0);
  if(x<0||y<0||x>bounds.width||y>bounds.height)return null;
  const converted=chart.convertFromPixel({x,y},{paneId:'candle_pane'}),dataIndex=converted.dataIndex,value=pane.getAxisComponent().convertFromPixel(y);
  if(!Number.isInteger(dataIndex)||!Number.isFinite(value))return null;
  const timestamp=chart.getDataList()[dataIndex]?.timestamp,center=chart.convertToPixel({dataIndex,value},{paneId:'candle_pane'}).x;
  return {x,y,point:{...(Number.isFinite(timestamp)?{timestamp}:{dataIndex}),value,xOffset:Math.max(-1,Math.min(1,(x-center)/chart.getBarSpace()))}};
}
function onFreehandDown(event){
  if(event.button!==0||!isFreehand(currentTool)||!payload||connection?.role==='reader')return;
  const sample=freehandSample(event);if(!sample)return;
  event.preventDefault();event.stopImmediatePropagation();hideSelection();
  const name=currentTool,id=placeOverlay({name,points:[sample.point],lock:false});if(!id)return;
  pendingDrawing=id;freehandDrag={id,name,pointerId:event.pointerId,samples:[sample]};$('#chart').setPointerCapture(event.pointerId);
}
function onFreehandMove(event){
  const drag=freehandDrag;if(!drag||drag.pointerId!==event.pointerId)return;
  event.preventDefault();event.stopImmediatePropagation();
  const sample=freehandSample(event),last=drag.samples.at(-1);if(!sample||Math.hypot(sample.x-last.x,sample.y-last.y)<1.5)return;
  drag.samples.push(sample);if(drag.samples.length>1024)drag.samples=simplifyStroke(drag.samples,.8,512);
  if(freehandFrame===null)freehandFrame=requestAnimationFrame(()=>{freehandFrame=null;if(freehandDrag===drag)chart.overrideOverlay({id:drag.id,points:simplifyStroke(drag.samples).map(sample=>sample.point)});});
}
function onFreehandUp(event){
  const drag=freehandDrag;if(!drag||drag.pointerId!==event.pointerId)return;
  event.preventDefault();event.stopImmediatePropagation();
  if(event.type==='pointercancel'){cancelDrawing();return;}
  dismissToast('drawing-hint');
  const sample=freehandSample(event);if(sample&&Math.hypot(sample.x-drag.samples.at(-1).x,sample.y-drag.samples.at(-1).y)>.2)drag.samples.push(sample);
  freehandDrag=null;pendingDrawing='';currentTool='';$('#chart').classList.remove('freehand-ready');
  if($('#chart').hasPointerCapture(event.pointerId))$('#chart').releasePointerCapture(event.pointerId);
  chart.overrideOverlay({id:drag.id,points:simplifyStroke(drag.samples).map(sample=>sample.point),lock:false});
  const completed=chart.getOverlayById(drag.id);
  chart.getChartStore().getOverlayStore().setClickInstanceInfo({paneId:'candle_pane',instance:completed,figureType:2,figureKey:'freehand-stroke',figureIndex:0,attrsIndex:0},{});
  commitDrawings();showSelection(completed);renderDrawingTools();
  if(keepDrawing)setTimeout(()=>beginDrawing(drag.name,false),0);
}
function mutateDrawings(action){
  if(!canEditDrawings()||!payload)return;
  flushDrawingNudge();
  cancelDrawing();restoringDrawings=true;
  try{action();}finally{
    // The engine suppresses onRemoved while restoringDrawings — sweep sibling
    // deletions here: any tracing whose home is another interval but no longer
    // exists on the chart must be dropped from that home key.
    for(const [id,home] of [...drawingHomeKeys]){
      if(!drawingIds.has(id)){
        drawingHomeKeys.delete(id);
        if(home)state.drawings[home]=(state.drawings[home]||[]).filter(d=>d.id!==id);
      }
    }
    restoringDrawings=false;
  }
  commitDrawings();renderDrawingTools();
}
function undoDrawings(redo=false){
  if(!canEditDrawings()||!payload)return;
  flushDrawingNudge();
  cancelDrawing();const next=redo?drawingHistory.redo(state.symbol):drawingHistory.undo(state.symbol);if(!next)return;
  replaceSymbolDrawings(state.drawings,state.symbol,next);hideSelection();restoreDrawings();serializeDrawings();renderDrawingTools();
  if($('#drawing-object-list'))renderDrawingObjects();scheduleSave();
}
function toggleDrawingVisibility(){
  drawingsHidden=!drawingsHidden;settingsStorage.setItem('shanhai-hide-drawings',drawingsHidden?'1':'0');
  for(const id of drawingIds)chart.overrideOverlay({id,visible:!drawingsHidden&&drawingVisibility.get(id)!==false});
  if(state.dual&&secondaryChart&&secondaryPayload)restoreSecondaryDrawings();
  if(drawingsHidden)hideSelection();renderDrawingTools();
}
function removeSelectedDrawing(){
  if(!selectedDrawing)return;const id=selectedDrawing;
  mutateDrawings(()=>{
    chart.removeOverlay(id);drawingIds.delete(id);drawingVisibility.delete(id);hideSelection();
    // A sibling-interval mark shown here lives under the interval it was drawn
    // on; deleting it must remove it there, or it returns on the next restore.
    const home=homeKeyOf(id);
    if(home&&home!==drawingKey()){const list=state.drawings[home];const next=(list||[]).filter(d=>d.id!==id);state.drawings[home]=next;}
  });
}
// The interval key a drawing was originally saved under. Sibling-interval marks
// restored onto this chart keep their home key from the last-known snapshot.
const drawingProjection=new DrawingProjection();
let drawingHomeKeys=new Map();
function homeKeyOf(id){return drawingHomeKeys.get(id)||null;}
function copySelectedDrawing(){cloneSelectedDrawing();}
function cloneSelectedDrawing(){
  closeDrawingToolbarMenus();
  const overlay=chart?.getOverlayById(selectedDrawing);if(!overlay||!canEditDrawings())return;
  if(userDrawingCount()>=200){toast('当前图表最多保存 200 个图形。');return;}
  const shift=({ '1m':60000,'5m':300000,'15m':900000,'30m':1800000,'1h':3600000,'4h':14400000,'1d':86400000,'1w':604800000 })[state.interval]||86400000;
  const points=overlay.points.map(point=>{
    const next={...point};
    if(Number.isFinite(point.dataIndex))next.dataIndex=point.dataIndex+3;
    if(Number.isFinite(point.timestamp))next.timestamp=point.timestamp+shift*3;
    if(Number.isFinite(point.value))next.value=point.value*(point.value<0?0.997:1.004);
    return next;
  });
  let id='';
  mutateDrawings(()=>{id=placeOverlay({name:overlay.name,points,styles:plainClone(overlay.styles),...(overlay.extendData!==undefined?{extendData:plainClone(overlay.extendData)}:{}),lock:false,visible:true});});
  const created=id&&chart.getOverlayById(id);
  if(!created){toast('没有克隆成功。');return;}
  chart.getChartStore?.().getOverlayStore?.().setClickInstanceInfo?.({paneId:'candle_pane',instance:created,figureType:2,figureKey:'',figureIndex:-1,attrsIndex:-1},{});
  showSelection(created);toast('已克隆这条画线，并选中副本。');
}
function drawingZExtremes(){
  const levels=[...drawingIds].map(id=>chart.getOverlayById(id)?.zLevel).filter(Number.isFinite);
  return {min:levels.length?Math.min(...levels):0,max:levels.length?Math.max(...levels):0};
}
function restackSelectedDrawing(direction){
  closeDrawingToolbarMenus();
  const overlay=chart?.getOverlayById(selectedDrawing);if(!overlay||!canEditDrawings())return;
  const {min,max}=drawingZExtremes();
  const zLevel=direction==='front'?max+1:min-1;
  mutateDrawings(()=>chart.overrideOverlay({id:overlay.id,zLevel}));
  showSelection(chart.getOverlayById(overlay.id)||overlay);
  toast(direction==='front'?'已置于顶层。':'已置于底层。');
}
let inlineNotePopover=null;
function closeInlineNoteEditor(){
  inlineNotePopover?.remove();
  inlineNotePopover=null;
}
function openInlineNoteEditor(id=selectedDrawing){
  closeInlineNoteEditor();
  const overlay=chart?.getOverlayById?.(id);
  if(!overlay||!canEditDrawings())return;
  const pop=document.createElement('form');
  pop.id='inline-note-editor';
  pop.className='inline-note-editor';
  pop.setAttribute('role','dialog');
  pop.setAttribute('aria-label','编辑标注文字');
  const currentText=typeof overlay.extendData==='string'?overlay.extendData:'标注';
  pop.innerHTML=`<input type="text" name="text" maxlength="1000" placeholder="输入标注文字" aria-label="标注文字" autocomplete="off"><button type="submit" class="primary small">确定</button><button type="button" class="quiet" data-note-cancel>取消</button>`;
  const input=pop.querySelector('input');
  input.value=currentText;
  document.body.append(pop);
  inlineNotePopover=pop;
  const anchor=$('#drawing-edit-text')?.getClientRects().length?$('#drawing-edit-text'):$('#drawing-selection');
  if(anchor&&anchor.getClientRects().length){
    const rect=anchor.getBoundingClientRect();
    const w=pop.offsetWidth||260,h=pop.offsetHeight||42;
    pop.style.left=`${Math.max(8,Math.min(rect.left,innerWidth-w-8))}px`;
    pop.style.top=`${rect.bottom+6+h>innerHeight-8?Math.max(8,rect.top-h-6):rect.bottom+6}px`;
  }else{
    pop.style.left='50%';pop.style.top='96px';pop.style.transform='translateX(-50%)';
  }
  const commit=()=>{
    const next=input.value.trim().slice(0,1000);
    closeInlineNoteEditor();
    if(!next||!chart?.getOverlayById?.(overlay.id))return;
    mutateDrawings(()=>chart.overrideOverlay({id:overlay.id,extendData:next}));
    const updated=chart.getOverlayById(overlay.id);
    if(updated)showSelection(updated,false);
  };
  pop.onsubmit=event=>{event.preventDefault();commit();};
  pop.querySelector('[data-note-cancel]').onclick=()=>closeInlineNoteEditor();
  input.onkeydown=event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeInlineNoteEditor();}
  };
  for(const evt of ['pointerdown','mousedown','click'])pop.addEventListener(evt,event=>event.stopPropagation());
  input.focus();input.select();
}
function editDrawingText(){
  openInlineNoteEditor(selectedDrawing);
}
function openPositionEditor(id=selectedDrawing){
  const overlay=chart.getOverlayById(id);if(!overlay||!isPosition(overlay.name))return;
  cancelDrawing();closeChartMenu();
  openModal(overlay.name==='longPosition'?'多头仓位':'空头仓位',`<div id="position-editor"></div>`);
  const currency=payload?.meta.currency||currentInstrument().currency||'';
  const apply=value=>{
    if(!canEditDrawings())return false;
    const current=chart.getOverlayById(id);if(!current){toast('该仓位图形已被移除。');return false;}
    const name=value.direction==='long'?'longPosition':'shortPosition',prices=[value.entry,value.stop,value.target];
    const points=current.points.map((point,index)=>({...point,value:prices[index]}));
    mutateDrawings(()=>{
      if(current.name===name)chart.overrideOverlay({id,points,extendData:value.settings});
      else{const styles=structuredClone(current.styles);chart.removeOverlay(id);drawingIds.delete(id);placeOverlay({id,name,points,styles,extendData:value.settings,lock:current.lock,visible:drawingVisibility.get(id)!==false});}
    });
    settingsStorage.setItem('shanhai-position-defaults',JSON.stringify(value.settings));
    showSelection(chart.getOverlayById(id));return true;
  };
  mountPositionEditor({container:$('#position-editor'),plan:overlay,mark:payload?.quote?.price,currency,
    onCancel:()=>closeModal(),onDefaults:settings=>{settingsStorage.setItem('shanhai-position-defaults',JSON.stringify(settings));toast('已保存为新建仓位的默认设置。');},
    onSave:value=>{if(apply(value)){closeModal();toast('仓位计划已更新，盈亏比和数量按当前参数重算。');}},
    onExport:value=>downloadJson(`${state.symbol}-${value.direction}-仓位计划.json`,{schemaVersion:1,kind:'position-plan',symbol:state.symbol,interval:state.interval,currency,createdAt:new Date().toISOString(),...value,source:'chart-plan'}),
    onCopy:value=>copyText(`${state.symbol} ${value.direction==='long'?'多头':'空头'}仓位计划\n入场 ${value.entry} · 止损 ${value.stop} · 止盈 ${value.target}\n毛盈亏比 1:${value.metrics.grossRatio.toFixed(4)} · 净盈亏比 1:${value.metrics.netRatio.toFixed(4)}\n数量 ${value.metrics.quantity} · 风险 ${fmt(value.metrics.risk)} ${currency} · 收益 ${fmt(value.metrics.reward)} ${currency}\n费用 ${value.settings.feeBps} bp · 滑点 ${value.settings.slippageBps} bp · 乘数 ${value.settings.multiplier}`),
    onAlerts:value=>{
      if(!apply(value))return;let added=0;
      for(const price of [value.stop,value.target]){
        if(state.alerts.some(alert=>alert.symbol===state.symbol&&alert.price===price&&!alert.firedAt))continue;
        state.alerts.push({id:newId(),symbol:state.symbol,price,direction:'reach',message:`达到 ${fmt(price)}`,createdAt:Date.now(),firedAt:null,paused:false});added++;
      }
      scheduleSave();closeModal();showAlertsWidget('list');toast(`已添加 ${added} 条止盈 / 止损警报。价格达到目标价才会通知。`);
    },
  });
}
function renderFavoriteDrawings(){
  favoritesToolbar??=mountDrawingFavorites({host:$('#chart-area'),onSelect:beginDrawing,onPosition:position=>{drawingFavorites.position=position;writeDrawingFavorites(settingsStorage,drawingFavorites);}});
  favoritesToolbar.update({preferences:drawingFavorites,active:currentTool,readonly:connection?.role==='reader',shortcutFor:name=>toolShortcutLabel(name,shortcutOverrides)});
  const button=$('#favorite-drawings-tool'),visible=drawingFavorites.visible&&drawingFavorites.tools.length>0;
  if(button){const label=visible?'隐藏收藏工具栏':'显示收藏工具栏';button.classList.toggle('active',visible);button.setAttribute('aria-pressed',String(visible));button.setAttribute('aria-label',label);button.title=label;}
}
function toggleFavoriteDrawing(name){
  if(drawingFavorites.tools.includes(name))drawingFavorites.tools=drawingFavorites.tools.filter(tool=>tool!==name);
  else{drawingFavorites.tools.push(name);drawingFavorites.visible=true;}
  writeDrawingFavorites(settingsStorage,drawingFavorites);renderFavoriteDrawings();return drawingFavorites.tools;
}
function renderDrawingTools(){
  renderDrawingToolbar({host:$('#drawing-tools'),active:currentTool,choices:toolChoices,magnet,keepDrawing,locked:drawingsLocked,hidden:drawingsHidden,readonly:connection?.role==='reader',favorites:drawingFavorites.tools,favoritesVisible:drawingFavorites.visible&&drawingFavorites.tools.length>0,onFavorite:toggleFavoriteDrawing,shortcutFor:name=>toolShortcutLabel(name,shortcutOverrides),onSelect:beginDrawing,onAction:id=>{
    if(id==='magnet-tool'){magnet={normal:'weak_magnet',weak_magnet:'strong_magnet',strong_magnet:'normal'}[magnet];settingsStorage.setItem('shanhai-magnet',magnet);applyMagnetToDrawings();renderDrawingTools();}
    else if(id==='keep-drawing-tool'){keepDrawing=!keepDrawing;settingsStorage.setItem('shanhai-keep-drawing',keepDrawing?'1':'0');renderDrawingTools();}
    else if(id==='lock-tool')toggleAllDrawingLocks();
    else if(id==='hide-drawings-tool')toggleDrawingVisibility();
    else if(id==='drawing-manager-tool')openDrawingManager();
    else if(id==='favorite-drawings-tool'){
      if(!drawingFavorites.tools.length){toast('在绘图工具菜单中点击名称右侧的星标，即可添加到收藏工具栏。');return;}
      drawingFavorites.visible=!drawingFavorites.visible;writeDrawingFavorites(settingsStorage,drawingFavorites);renderFavoriteDrawings();
    }
    else if(id==='shortcuts-tool')openShortcuts();
    else if(id==='alert-tool')openAlerts();
    else if(id==='delete-drawings')mutateDrawings(()=>{chart.removeOverlay({groupId:'user-drawings'});drawingIds.clear();drawingVisibility.clear();hideSelection();});
  }});
  renderFavoriteDrawings();updateDrawingActions();
}
let drawingObjectMarkup='';
let drawingExportJob=null;
let drawingExportPreview=null;
function clearDrawingExportPreview(){
  if(!drawingExportPreview)return;
  clearTimeout(drawingExportPreview.timer);
  drawingExportPreview.controller.abort();
  drawingExportPreview=null;
}
function refreshDrawingExportPreview(host,target,values){
  if(drawingExportJob)return;
  if(document.hidden || !canCopyChartDrawings() || !host.getClientRects().length){clearDrawingExportPreview();return;}
  const ctx=createTransferContext({exportTarget:target});
  const key=JSON.stringify([loadingId,target,state.theme,values.filter(canTransferDrawing),ctx.drawingsFor(target).filter(canTransferDrawing)]);
  if(drawingExportPreview?.key===key && Date.now()-drawingExportPreview.at<60000)return;
  clearDrawingExportPreview();
  const view={key,at:Date.now(),controller:new AbortController()};
  const update=transferChartPair(host,ctx,ctx.item.symbol,target,{signal:view.controller.signal});
  update(null,'换算中');
  drawingExportPreview=view;
  view.request=prepareDrawingExport(ctx,target,view.controller.signal);
  view.request.then(({shapes})=>{
    if(drawingExportPreview===view)update(shapes,'',true);
  }).catch(error=>{
    if(drawingExportPreview===view){view.failed=true;update(null,'暂无法换算');host.title=error.message;}
  });
  host.removeAttribute('title');
  view.timer=setTimeout(()=>{if(drawingExportPreview===view && !drawingExportJob)renderDrawingObjects();},61000);
}
function renderDrawingExport(values){
  const group=$('#drawing-object-export'),select=$('#drawing-export-target'),button=$('#drawing-export-all');
  const {item,targets}=chartRelations();
  const {peers,target,remember}=exportDestinations(item,targets,settingsStorage);
  const count=values.filter(canTransferDrawing).length;
  group.hidden=!target || !count;
  if(group.hidden){if(!drawingExportJob)clearDrawingExportPreview();return;}
  refreshDrawingExportPreview($('#drawing-export-charts'),target.symbol,values);
  if(select.options.length!==peers.length || peers.some((row,i)=>select.options[i].value!==row.symbol)){
    select.replaceChildren(...peers.map(row=>new Option(chartMarketLabel(row)+' · '+row.symbol,row.symbol)));
  }
  select.value=target.symbol;
  select.onchange=()=>{remember(select.value);renderDrawingObjects();};
  button.disabled=select.disabled=Boolean(drawingExportJob);
  button.setAttribute('aria-busy',String(Boolean(drawingExportJob)));
  $('#drawing-export-label').textContent=(drawingExportJob?'正在导出到':'一键导出到')+' '+chartMarketLabel(target);
  $('#drawing-export-route').textContent=`${item.symbol} → ${target.symbol} · ${count} 个标注`;
  button.onclick=async()=>{
    if(drawingExportJob || item.symbol!==state.symbol || !canCopyChartDrawings())return;
    serializeDrawings();renderDrawingObjects();
    const prepared=drawingExportPreview?.failed?null:drawingExportPreview?.request;
    const controller=new AbortController();
    drawingExportJob=controller;
    remember(target.symbol);renderDrawingObjects();
    try{await exportAllDrawings(createTransferContext({exportTarget:target.symbol}),target.symbol,controller.signal,prepared);}
    catch(error){if(!controller.signal.aborted)toast(error.message || '导出失败，请重试。');}
    finally{drawingExportJob=null;renderDrawingObjects();}
  };
}
function openDrawingManager(){
  cancelDrawing();serializeDrawings();
  setModule('watchlist',true);hideAlertsWidget();$('#watchlist-panel').classList.add('objects-open');
  if(!$('#drawing-object-list')){
    $('#drawing-objects-panel').innerHTML=`<header class="sidebar-section-heading">图形对象<button type="button" id="drawing-object-import" aria-haspopup="dialog">从其他图导入</button></header>
      <div id="drawing-object-export" hidden><div id="drawing-export-charts"></div><div class="drawing-export-actions"><button type="button" id="drawing-export-all"><strong id="drawing-export-label"></strong><small id="drawing-export-route"></small></button>
      <label class="drawing-export-switch" title="更换导出目标"><span aria-hidden="true">▾</span><select id="drawing-export-target" aria-label="更换导出目标"></select></label></div></div>
      <p id="drawing-manager-caption" class="drawing-manager-caption"></p><div id="drawing-object-list"></div>`;
    $('#drawing-object-import').onclick=()=>showRelatedCharts({incoming:true});
  }
  settingsStorage.setItem('chartbridge-sidebar-tab','objects');syncSidebarButtons();
  renderDrawingObjects();
}
function renderDrawingObjects(){
  $('#drawing-objects-panel').toggleAttribute('data-can-transfer',canCopyChartDrawings());
  if($('#drawing-manager-caption'))$('#drawing-manager-caption').textContent=`${state.symbol} · ${state.interval.toUpperCase()} · 点击名称定位`;
  const values=displayedDrawingEntries(state.drawings,state.symbol,state.interval).map(({drawing})=>drawing),readonly=connection?.role==='reader';
  renderDrawingExport(values);
  const description=item=>item.styles?.label?.text || (typeof item.extendData==='string'&&!(isTrendLine(item.name)&&item.extendData===TREND_SESSION_GRID)
    ? item.extendData : item.points.map(point=>fmt(point.value)).join(' → '));
  const list=$('#drawing-object-list');
  const markup=values.length?values.map(item=>{
    const id=esc(item.id),name=esc(drawingNames[item.name]||item.name);
    return `<div class="drawing-object">
      <button class="object-name" data-object-focus="${id}"><strong>${name}</strong><small>${esc(description(item))}</small></button>
      ${canTransferDrawing(item)?`<button type="button" class="object-transfer" data-object-transfer="${id}" aria-haspopup="dialog" aria-expanded="false" aria-label="复制此${name}到其他图表">复制到…</button>`:''}
      <button class="icon-button" data-object-visible="${id}" title="${item.visible===false?'显示':'隐藏'}图形" aria-label="${item.visible===false?'显示':'隐藏'}图形" ${readonly?'disabled':''}>${icon(item.visible===false?'eyeOff':'eye')}</button>
      <button class="icon-button" data-object-lock="${id}" title="${item.lock?'解锁':'锁定'}图形" aria-label="${item.lock?'解锁':'锁定'}图形" aria-pressed="${item.lock?'true':'false'}" ${readonly?'disabled':''}>${icon(item.lock?'lock':'unlock')}</button>
      <button class="icon-button" data-object-remove="${id}" aria-label="删除图形" title="删除图形" ${readonly?'disabled':''}>${icon('trash')}</button></div>`;
  }).join(''):'<p class="search-hint object-empty">当前图表还没有图形。使用左侧工具开始绘图。</p>';
  if(drawingObjectMarkup===markup && list.childElementCount)return;
  list.querySelector('[data-object-transfer][aria-expanded="true"]')?.popoverTargetElement?.hidePopover();
  drawingObjectMarkup=markup;list.innerHTML=markup;
  list.querySelectorAll('[data-object-transfer]').forEach(button=>button.onclick=event=>{
    event.preventDefault();
    showRelatedCharts({quickId:button.dataset.objectTransfer,anchor:button});
  });
  $$('[data-object-focus]').forEach(button=>button.onclick=()=>{
    const overlay=chart.getOverlayById(button.dataset.objectFocus);if(!overlay)return;
    if(overlay.points[0]?.timestamp){
      chart.scrollToTimestamp(overlay.points[0].timestamp);
      const pixels=chart.convertToPixel(overlay.points,{paneId:'candle_pane'}),xs=pixels.map(point=>point.x).filter(Number.isFinite);
      const width=chart.getDrawPaneById?.('candle_pane')?.getMainWidget?.()?.getBounding?.()?.width;
      if(xs.length&&width)chart.scrollByDistance(width/2-(Math.min(...xs)+Math.max(...xs))/2);
    }
    closeModal();if(overlay.visible)showSelection(overlay);else toast('该图形已隐藏，可在对象管理中显示。');
  });
  $$('[data-object-visible]').forEach(button=>button.onclick=()=>mutateDrawings(()=>{const id=button.dataset.objectVisible,visible=drawingVisibility.get(id)===false;drawingVisibility.set(id,visible);chart.overrideOverlay({id,visible:!drawingsHidden&&visible});if(!visible)hideSelection(id);}));
  $$('[data-object-lock]').forEach(button=>button.onclick=()=>toggleDrawingLock(button.dataset.objectLock));
  $$('[data-object-remove]').forEach(button=>button.onclick=()=>mutateDrawings(()=>{const id=button.dataset.objectRemove;chart.removeOverlay(id);drawingIds.delete(id);drawingVisibility.delete(id);hideSelection(id);}));
}
function openShortcuts(){
  const rows=[`<div class="gesture"><span>${esc(MEASURE_GESTURE.label)}</span><kbd title="测量手势，不能改为键盘快捷键">${esc(MEASURE_GESTURE.display)}</kbd></div>`].concat(SHORTCUTS.map(item=>`<div class="${rebindingId===item.id?'capturing':''}"><span>${esc(item.label)}</span><button type="button" class="shortcut-key" data-rebind="${esc(item.id)}" title="点击后按下新的快捷键">${esc(shortcutDisplay(item.id,shortcutOverrides))}</button></div>`));
  openModal('快捷键',`<div class="shortcut-list">${rows.join('')}</div><div class="shortcut-actions"><button type="button" class="quiet" id="reset-shortcuts">恢复默认</button><p class="search-hint" id="shortcut-capture" style="margin:0">${rebindingId?'请按新的快捷键':'点击键位后按下新的组合。Esc 取消修改。冲突时会提示，不会覆盖另一条。'}</p></div><p class="search-hint">输入框和编辑器保留原生编辑快捷键。Shift，再点两下是测量手势：按一次 Shift 后松手，在图上点起点，移动鼠标，再点终点。它不在键盘映射里。方向键平移，加号减号缩放，逗号和句号切换周期。</p>`);
  $$('[data-rebind]').forEach(button=>button.onclick=()=>{rebindingId=button.dataset.rebind;openShortcuts();});
  $('#reset-shortcuts').onclick=()=>{shortcutOverrides={};rebindingId=null;settingsStorage.removeItem(SHORTCUT_STORAGE_KEY);renderDrawingTools();openShortcuts();toast('快捷键已恢复默认。');};
  if(rebindingId)$('#shortcut-capture')?.focus?.();
}
function saveShortcutOverride(id,chord){
  shortcutOverrides={...shortcutOverrides,[id]:chord};
  settingsStorage.setItem(SHORTCUT_STORAGE_KEY,JSON.stringify(shortcutOverrides));
}
function pointAtClient(clientX,clientY){
  const root=chart?.getDom?.();
  const pane=chart?.getDrawPaneById?.('candle_pane');
  const bounding=pane?.getMainWidget?.()?.getBounding?.();
  const axis=pane?.getAxisComponent?.();
  if(!chart||!root||!bounding||!axis)return null;
  const box=root.getBoundingClientRect();
  const x=clientX-box.left-(bounding.left||0);
  const y=clientY-box.top-(bounding.top||0);
  if(x<-1||y<-1||x>(bounding.width||0)+1||y>(bounding.height||0)+1)return null;
  const converted=chart.convertFromPixel?.({x,y},{paneId:'candle_pane'})||{};
  const list=chart.getDataList?.()||[];
  const rawIdx=Number(converted.dataIndex);
  if(!Number.isFinite(rawIdx))return null;
  const index=Math.round(rawIdx);
  let timestamp=Number.isFinite(converted.timestamp)?converted.timestamp:null;
  if(timestamp===null&&index>=0&&index<list.length&&Number.isFinite(list[index]?.timestamp)){
    timestamp=list[index].timestamp;
  }
  if(timestamp===null){
    const timeAxis=currentDrawingAxis();
    const mapped=timeAxis?.timeAt?.(index);
    if(Number.isFinite(mapped))timestamp=mapped;
  }
  if(timestamp===null&&list.length){
    const step=INTERVAL_MS[state.interval]||86400000;
    const refIdx=index<0?0:list.length-1;
    const refTs=list[refIdx]?.timestamp;
    if(Number.isFinite(refTs))timestamp=refTs+(index-refIdx)*step;
  }
  const value=axis.convertFromPixel?.(y);
  if(!Number.isFinite(timestamp)||!Number.isFinite(value)||value<=0)return null;
  return {value,timestamp,dataIndex:index};
}
function copyMeasurePoint(point){return point?{value:point.value,timestamp:point.timestamp,dataIndex:point.dataIndex}:null;}
function markShiftMeasure(){const host=$('#chart');if(!host)return;if(chart?.getOverlayById?.(SHIFT_MEASURE_ID))host.dataset.shiftMeasure='1';else delete host.dataset.shiftMeasure;}
function measureHintText(){
  if(measurePhase==='live')return '测量：移动鼠标拉伸区间，点击定终点。Esc 取消';
  if(measurePhase==='done')return '测量：点击图表或按 Esc 清除';
  return '测量：点击定起点，再点击定终点；Esc 退出';
}
function syncMeasureReady(){
  const ready=measureArmed||measurePhase==='live'||measurePhase==='done';
  document.body.classList.toggle('measure-ready',ready);
  const host=$('#chart');
  if(host){if(ready){host.dataset.measureReady='1';host.dataset.measurePhase=measurePhase;}else{delete host.dataset.measureReady;delete host.dataset.measurePhase;}}
  let hint=$('#measure-hint');
  if(!hint&&ready&&$('#chart-area')){hint=document.createElement('div');hint.id='measure-hint';hint.className='measure-hint';$('#chart-area').append(hint);}
  if(hint){hint.textContent=measureHintText();hint.classList.toggle('hidden',!ready);}
  syncChartCursor();
}
function setMeasureArmed(on){
  measureArmed=on;
  if(!on){measureAnchor=null;if(measurePhase!=='live'&&measurePhase!=='done')measurePhase='off';}
  else{
    // Re-arming after a finished measurement dismisses it and starts fresh.
    if(measurePhase==='done'){clearShiftMeasure();clearMeasureResult();measurePhase='ready';}
    else if(measurePhase==='off')measurePhase='ready';
  }
  syncMeasureReady();
}
function clearShiftMeasure(){
  if(!chart?.getOverlayById?.(SHIFT_MEASURE_ID)){markShiftMeasure();return;}
  restoringDrawings=true;
  try{chart.removeOverlay(SHIFT_MEASURE_ID);}finally{restoringDrawings=false;}
  markShiftMeasure();
}
function exitMeasurePrep(){
  measureArmed=false;measureAnchor=null;measurePhase='off';
  clearShiftMeasure();clearMeasureResult();syncMeasureReady();
}
function measureKeyBlocked(event){
  if(currentTool||pendingDrawing||rebindingId||$('#modal')?.open)return true;
  return Boolean(event.target?.closest?.('input,textarea,select,[contenteditable="true"]'));
}
let shiftTapCandidate=false;
function onMeasureKeyDown(event){
  if(event.key==='Shift'&&!event.altKey&&!event.ctrlKey&&!event.metaKey){
    if(!event.repeat&&!measureKeyBlocked(event)&&!measureArmed&&measurePhase!=='live'){
      shiftTapCandidate=true;
    }
    return;
  }
  // Any non-Shift key while Shift is held (Shift+Arrow nudge, Shift+I, Alt+Shift+R, etc.)
  // cancels the solo Shift-tap candidate so the ruler never arms accidentally.
  shiftTapCandidate=false;
  if(event.repeat||measureKeyBlocked(event))return;
  if(event.key==='Escape'){
    // Esc clears the ruler only; it never cancels a selected drawing.
    if(measurePhase==='done'||measurePhase==='live'||measureArmed){
      exitMeasurePrep();event.stopImmediatePropagation();
    }
    return;
  }
}
function onMeasureKeyUp(event){
  if(event.key==='Shift'&&shiftTapCandidate){
    shiftTapCandidate=false;
    if(!measureKeyBlocked(event)&&!measureArmed&&measurePhase!=='live'){
      hideSelection();
      setMeasureArmed(true);
    }
  }
}
function showShiftMeasure(start,end){
  if(!chart||!start||!end)return;
  const points=[copyMeasurePoint(start),copyMeasurePoint(end)];
  if(chart.getOverlayById(SHIFT_MEASURE_ID))chart.overrideOverlay({id:SHIFT_MEASURE_ID,points,lock:true});
  else chart.createOverlay({id:SHIFT_MEASURE_ID,name:'datePriceRange',groupId:'shift-measure',lock:true,points});
  const host=$('#chart');
  if(host){host.dataset.measureStart=`${points[0].dataIndex}|${points[0].value}`;host.dataset.measureEnd=`${points[1].dataIndex}|${points[1].value}`;}
  markShiftMeasure();
}
function onMeasurePointerMove(event){
  if(measurePhase!=='live'||!measureAnchor)return;
  const end=pointAtClient(event.clientX,event.clientY);
  if(end)showShiftMeasure(measureAnchor,end);
}
function onShiftMeasureDown(event){
  shiftTapCandidate=false;
  if(event.button!==0||!chart||currentTool||pendingDrawing)return;
  if(event.target?.closest?.('input,textarea,select,[contenteditable="true"]'))return;
  // The click that dismisses a finished measurement is consumed: it clears
  // both the Shift ruler and a lingering tool-ruler result, and nothing else.
  if(measurePhase==='done'&&!measureArmed){
    event.preventDefault();event.stopPropagation();
    exitMeasurePrep();return;
  }
  if(!measureArmed)return;
  hideSelection();
  const point=pointAtClient(event.clientX,event.clientY);
  if(!point)return;
  event.preventDefault();event.stopPropagation();
  if(measurePhase==='live'){
    // Second click: pin the end point and keep the result on the chart.
    const end=pointAtClient(event.clientX,event.clientY);
    if(end)showShiftMeasure(measureAnchor,end);
    measureAnchor=null;measureArmed=false;measurePhase='done';
    syncMeasureReady();
    return;
  }
  // First click: anchor the start; the ruler now follows the mouse.
  measureAnchor=copyMeasurePoint(point);measurePhase='live';
  showShiftMeasure(measureAnchor,measureAnchor);
  syncMeasureReady();
}
function onShiftMeasureUp(event){
  // Measurement is click-driven; button release does nothing.
}
function applyChartPreferences(next){
  const prevAdjust=currentAdjustMode();
  const resetScale=('scale' in next&&next.scale!==chartPreferences.scale)||('reverse' in next&&next.reverse!==chartPreferences.reverse);
  Object.assign(chartPreferences,normalizeChartPreferences({...chartPreferences,...next}));
  settingsStorage.setItem('shanhai-chart-preferences',JSON.stringify(chartPreferences));
  for(const target of [chart,secondaryChart])if(target){styleChart(target);if(resetScale)resetPriceScale(target);}
  syncAdjustButton();
  renderChartTime();
  if(prevAdjust!==currentAdjustMode()&&!replay){
    void loadSymbol();
    if(state.dual&&state.secondarySymbol)void loadSecondary();
  }
}
function timezoneOptions(){
  const options=[...CHART_TIMEZONES];if(!options.some(([zone])=>zone===chartPreferences.timezone))options.push([chartPreferences.timezone,chartPreferences.timezone]);
  return options.map(([zone,label])=>`<option value="${esc(zone)}" ${chartPreferences.timezone===zone?'selected':''}>${esc(label)}</option>`).join('');
}
function openTimezoneSettings(){
  closeChartMenu();
  openModal('图表时区',`<form id="timezone-form" class="chart-settings"><label>时区<select name="timezone" aria-label="图表时区">${timezoneOptions()}</select></label><p class="search-hint">时间轴与十字光标使用所选时区，自动处理夏令时。交易所时区以行情源元数据为准。</p><div class="settings-actions"><button class="primary">应用时区</button></div></form>`);
  $('#timezone-form').onsubmit=event=>{event.preventDefault();applyChartPreferences({timezone:new FormData(event.target).get('timezone')});closeModal();};
}
function openGoToDate(){
  closeChartMenu();const bars=visibleCandles();if(!bars.length){toast('请先加载行情。');return;}
  const zone=chartTimezone(chartPreferences.timezone,payload?.meta.timezone),first=chartDateTime(bars[0].timestamp,zone),last=chartDateTime(bars.at(-1).timestamp,zone);
  openModal('跳转到日期',`<form id="go-to-date-form" class="chart-settings"><label>日期和时间<input type="datetime-local" name="datetime" aria-label="跳转日期和时间" value="${last}" required></label><p class="search-hint">${esc(timezoneLabel(zone))}<br>已加载范围：${esc(first.replace('T',' '))} — ${esc(last.replace('T',' '))}<br>选择休市时段时定位到下一根已加载 K 线；更早历史可先向左拖动图表加载。</p><p id="go-to-date-error" class="negative" role="status"></p><div class="settings-actions"><button type="button" class="secondary" id="go-to-date-cancel">取消</button><button class="primary">跳转</button></div></form>`);
  $('#go-to-date-cancel').onclick=()=>closeModal();
  $('#go-to-date-form').onsubmit=event=>{event.preventDefault();const value=new FormData(event.target).get('datetime'),index=findChartBar(bars,value,zone);if(index===null||index<0){$('#go-to-date-error').textContent='所选日期超出已加载范围，请先加载该时段的行情。';return;}chart.scrollToDataIndex(index);$('#chart').dataset.goToIndex=String(index);closeModal();};
}
function openChartSettings(){
  closeChartMenu();
  const p=chartPreferences;
  openModal('图表设置',`<form id="chart-settings-form" class="chart-settings"><label>价格刻度<select name="scale" aria-label="价格刻度类型"><option value="normal" ${p.scale==='normal'?'selected':''}>线性</option><option value="log" ${p.scale==='log'?'selected':''}>对数</option><option value="percentage" ${p.scale==='percentage'?'selected':''}>百分比</option></select></label><label>图表时区<select name="timezone" aria-label="图表时区">${timezoneOptions()}</select></label><label class="setting-switch"><span>前复权（消除拆股与分红断层）</span><input type="checkbox" name="adjust" ${p.adjust!=='none'?'checked':''}></label>${[['grid','显示网格线'],['crosshair','显示十字光标'],['lastPrice','显示最新价标记'],['lastPriceLine','显示最新价线'],['countdown','当前 K 线结束倒计时'],['reverse','反转价格轴'],['watermark','显示图表水印']].map(([key,label])=>`<label class="setting-switch"><span>${label}</span><input type="checkbox" name="${key}" ${p[key]?'checked':''}></label>`).join('')}<div class="settings-actions"><button type="button" class="quiet" id="reset-chart-settings">恢复默认</button><button class="primary">应用设置</button></div></form><p class="search-hint">设置保存在本机，适用于主图和对照图。倒计时附在最新价标记下；回放、离线缓存、暂停更新或当前 K 线已结束时隐藏。延迟行情仅在周期大于延迟时显示；日线和周线需有已知收盘时间。</p>`);
  $('#chart-settings-form').onsubmit=event=>{event.preventDefault();const values=new FormData(event.target);applyChartPreferences({scale:values.get('scale'),timezone:values.get('timezone'),adjust:values.has('adjust')?'forward':'none',...Object.fromEntries(['grid','crosshair','lastPrice','lastPriceLine','countdown','reverse','watermark'].map(key=>[key,values.has(key)]))});closeModal();};
  $('#reset-chart-settings').onclick=()=>{applyChartPreferences(DEFAULT_CHART_PREFERENCES);openChartSettings();};
  $('#modal .search-hint').textContent='设置应用于主图和对照图。任意终端修改颜色、工具图标、自选、图表设置和布局后，都会同步到其他终端；同一项以最后保存的修改为准。';
  $('#modal .modal-body').insertAdjacentHTML('afterbegin',workspaceSyncControls());
  bindWorkspaceSyncControl();
}
async function toggleFullscreen(){
  closeChartMenu();
  try{if(document.fullscreenElement)await document.exitFullscreen();else if($('#app').requestFullscreen)await $('#app').requestFullscreen();else toast('当前浏览器不支持全屏。');}catch(error){toast(`全屏未开启：${error.message}`);}
}
let chartContextMenu=null,drawingMenuFromOverlay=false;
function closeChartMenu(){chartContextMenu?.remove();chartContextMenu=null;}
function fitChart(){
  if(!chart)return;
  smoothFitChart(chart,{barCount:visibleCandles().length||1,width:$('#chart')?.clientWidth,rightOffset:55,resetPriceScale:true});
}
let pricePlusGeom=null,pricePlusRafId=null,pendingPricePlusEvent=null,lastPricePlusLabel='',lastPricePlusLeft='',lastPricePlusTop='';
function invalidatePricePlusGeom(){pricePlusGeom=null;}
function getPricePlusGeom(){
  if(pricePlusGeom)return pricePlusGeom;
  const main=chart?.getDom?.('candle_pane','main'),area=$('#chart-area');
  if(!main||!area)return null;
  const box=main.getBoundingClientRect(),areaBox=area.getBoundingClientRect();
  if(!(box.width>0)||!(box.height>0))return null;
  pricePlusGeom={
    mainTop:box.top,mainLeft:box.left,mainRight:box.right,mainBottom:box.bottom,
    mainWidth:box.width,mainHeight:box.height,
    areaTop:areaBox.top,areaLeft:areaBox.left,
  };
  return pricePlusGeom;
}
function priceAtClientY(clientY){
  const main=chart?.getDom?.('candle_pane','main');
  const axis=chart?.getDrawPaneById?.('candle_pane')?.getAxisComponent?.();
  if(!axis||!main||!Number.isFinite(clientY))return null;
  const geom=getPricePlusGeom();
  const top=geom?geom.mainTop:main.getBoundingClientRect().top;
  const value=axis.convertFromPixel?.(clientY-top);
  return Number.isFinite(value)&&value>0?value:null;
}
function latestPrice(){
  const price=Number(payload?.quote?.price??allCandles.at(-1)?.close);
  return Number.isFinite(price)&&price>0?price:null;
}
function timePointAtClientX(clientX){
  const main=chart?.getDom?.('candle_pane','main');
  if(!chart?.convertFromPixel||!main||!Number.isFinite(clientX))return null;
  const geom=getPricePlusGeom();
  const left=geom?geom.mainLeft:main.getBoundingClientRect().left;
  const point=chart.convertFromPixel({x:clientX-left},{paneId:'candle_pane'});
  const rawIdx=Number(point?.dataIndex);
  if(!Number.isFinite(rawIdx))return null;
  const index=Math.round(rawIdx);
  const list=chart.getDataList?.()||[];
  const bar=index>=0&&index<list.length?list[index]:null;
  let timestamp=Number.isFinite(point?.timestamp)?point.timestamp:(Number.isFinite(bar?.timestamp)?bar.timestamp:null);
  if(timestamp===null){
    const mapped=currentDrawingAxis()?.timeAt?.(index);
    if(Number.isFinite(mapped))timestamp=mapped;
  }
  if(timestamp===null&&list.length){
    const step=INTERVAL_MS[state.interval]||86400000;
    const refIdx=index<0?0:list.length-1;
    const refTs=list[refIdx]?.timestamp;
    if(Number.isFinite(refTs))timestamp=refTs+(index-refIdx)*step;
  }
  return {index,timestamp,bar};
}
function barAtClientX(clientX){
  return timePointAtClientX(clientX)?.bar||null;
}
function rememberPointer(clientX,clientY){
  const yPrice=priceAtClientY(clientY);
  const tp=timePointAtClientX(clientX);
  if(Number.isFinite(yPrice))chartPointer.price=yPrice;
  if(Number.isFinite(tp?.timestamp))chartPointer.timestamp=tp.timestamp;
  return {
    price:Number.isFinite(yPrice)?yPrice:latestPrice(),
    timestamp:Number.isFinite(tp?.timestamp)?tp.timestamp:(Number.isFinite(chartPointer.timestamp)?chartPointer.timestamp:null),
    index:Number.isFinite(tp?.index)?tp.index:null,
  };
}
function resetChartView(){if(!chart)return;cancelChartAnimation(chart);resetPriceScale(chart);chart.setBarSpace(7.5);chart.scrollToRealTime();}
function tooltipStore(){return chart?.getChartStore?.()?.getTooltipStore?.();}
function pinPlusCrosshair(clientY){
  const main=chart?.getDom?.('candle_pane','main'),store=tooltipStore();
  if(!main||!store||!chartPreferences.crosshair)return;
  const geom=getPricePlusGeom();
  const top=geom?geom.mainTop:main.getBoundingClientRect().top;
  const y=clientY-top;
  if(!Number.isFinite(y))return;
  let x=plusCrosshairX;
  if(!Number.isFinite(x)){
    const count=chart.getDataList?.().length||0;
    const pixel=count?chart.convertToPixel?.({dataIndex:count-1},{paneId:'candle_pane'}):null;
    x=Number.isFinite(pixel?.x)?pixel.x:Math.max(0,(geom?.mainWidth||main.clientWidth||1)-1);
  }
  plusCrosshairPinned=true;
  store.setCrosshair({x,y,paneId:'candle_pane'});
  $('#price-plus')?.classList.add('aligning');
}
function releasePlusCrosshair(){
  if(!plusCrosshairPinned)return;
  plusCrosshairPinned=false;
  $('#price-plus')?.classList.remove('aligning');
  tooltipStore()?.setCrosshair?.();
}
function hidePricePlus(){
  if(pricePlusRafId!==null){cancelAnimationFrame(pricePlusRafId);pricePlusRafId=null;}
  pendingPricePlusEvent=null;
  const plus=$('#price-plus');
  if(plus && !plus.classList.contains('hidden'))plus.classList.add('hidden');
  plus?.classList.remove('aligning');
  releasePlusCrosshair();
}
function flushPricePlus(ev){
  const plus=$('#price-plus');
  if(!plus||!chart||chartContextMenu||currentTool||pendingDrawing||ev.buttons){hidePricePlus();return;}
  const geom=getPricePlusGeom();if(!geom){hidePricePlus();return;}
  const overPlus=ev.overPlus;
  const inside=ev.clientX>=geom.mainLeft&&ev.clientX<=geom.mainRight&&ev.clientY>=geom.mainTop&&ev.clientY<=geom.mainBottom;
  if(!inside&&!overPlus){hidePricePlus();return;}
  const raw=overPlus?Number(plus.dataset.clientY):ev.clientY;
  if(!Number.isFinite(raw)){hidePricePlus();return;}
  const localY=Math.min(geom.mainHeight,Math.max(0,raw-geom.mainTop));
  const axis=chart.getDrawPaneById?.('candle_pane')?.getAxisComponent?.();
  const price=axis?.convertFromPixel?.(localY);
  if(!Number.isFinite(price)||price<=0){hidePricePlus();return;}
  const clientY=geom.mainTop+localY;
  const visualY=Math.min(geom.mainBottom-12,Math.max(geom.mainTop+12,clientY));
  plus.dataset.clientY=String(clientY);
  if(plus.classList.contains('hidden'))plus.classList.remove('hidden');
  const labelText=fmt(price);
  if(lastPricePlusLabel!==labelText){
    lastPricePlusLabel=labelText;
    const label=$('#price-plus-label');if(label)label.textContent=labelText;
  }
  const leftPx=`${Math.max(0,geom.mainRight-geom.areaLeft-1)}px`;
  if(lastPricePlusLeft!==leftPx){lastPricePlusLeft=leftPx;plus.style.left=leftPx;plus.style.top='0px';}
  const topPx=`${Math.round(visualY-geom.areaTop)}px`;
  if(lastPricePlusTop!==topPx){lastPricePlusTop=topPx;plus.style.transform=`translate3d(-100%, ${topPx}, 0) translateY(-50%)`;}
  chartPointer.price=price;
  const bar=barAtClientX(Math.min(Math.max(ev.clientX,geom.mainLeft+1),geom.mainRight-1));
  if(Number.isFinite(bar?.timestamp))chartPointer.timestamp=bar.timestamp;
  if(overPlus)pinPlusCrosshair(clientY);
  else{plusCrosshairPinned=false;plus.classList.remove('aligning');const localX=ev.clientX-geom.mainLeft;if(Number.isFinite(localX))plusCrosshairX=localX;}
}
function movePricePlus(event){
  if(event.buttons||chartContextMenu||currentTool||pendingDrawing){hidePricePlus();return;}
  pendingPricePlusEvent={
    clientX:event.clientX,
    clientY:event.clientY,
    buttons:event.buttons,
    overPlus:Boolean(event.target?.closest?.('#price-plus')),
  };
  if(pricePlusRafId!==null)return;
  pricePlusRafId=requestAnimationFrame(()=>{
    pricePlusRafId=null;
    const ev=pendingPricePlusEvent;
    pendingPricePlusEvent=null;
    if(ev)flushPricePlus(ev);
  });
}
function plainClone(value){try{return JSON.parse(JSON.stringify(value));}catch{return value;}}
function snapshotOverlay(overlay){
  if(!overlay?.name)return null;
  return {name:overlay.name,points:(overlay.points||[]).map(({timestamp,dataIndex,value,xOffset})=>({...(Number.isFinite(timestamp)?{timestamp}:{dataIndex}),...(Number.isFinite(value)?{value}:{}),...(Number.isFinite(xOffset)?{xOffset}:{})})),...(overlay.styles?{styles:plainClone(overlay.styles)}:{}),...(overlay.extendData!==undefined?{extendData:plainClone(overlay.extendData)}:{}),lock:false,visible:true};
}
function copyMenuPrice(price){
  if(!Number.isFinite(price)){toast('没有可复制的内容。');return;}
  const text=fmt(price);
  chartClipboard={kind:'price',price};
  toast(`已复制 ${text}`);
  navigator.clipboard?.writeText(text).catch(()=>{});
}
function placeHorizontalLine(price){
  if(!canEditDrawings())return;
  const value=Number(price);
  if(!Number.isFinite(value)||value<=0||!allCandles.length){toast('当前没有可标注的价格。');return;}
  if(userDrawingCount()>=200){toast('当前图表最多保存 200 个图形。');return;}
  let id='';
  mutateDrawings(()=>{id=placeOverlay({name:'horizontalStraightLine',points:[{timestamp:allCandles.at(-1).timestamp,value}]});});
  const created=id&&chart?.getOverlayById?.(id);
  if(created)showSelection(created,true);
  toast(`已在 ${fmt(value)} 添加水平线。`);
}
function placeHorizontalRay(price,timestamp,barIndex){
  if(!canEditDrawings())return;
  const value=Number(price);
  if(!Number.isFinite(value)||value<=0||!allCandles.length){toast('当前没有可标注的价格。');return;}
  if(userDrawingCount()>=200){toast('当前图表最多保存 200 个图形。');return;}
  const axis=currentDrawingAxis();
  const list=chart?.getDataList?.()||allCandles;
  const idx=Number.isFinite(barIndex)?Math.round(barIndex):list.length-1;
  const step=INTERVAL_MS[state.interval]||86400000;
  const t0=Number.isFinite(timestamp)?timestamp:(axis?.timeAt?.(idx)??list.at(-1).timestamp);
  const t1=axis?.timeAt?.(idx+24)??(t0+24*step);
  let id='';
  mutateDrawings(()=>{id=placeOverlay({name:'horizontalRayLine',points:[{timestamp:t0,value},{timestamp:t1,value}]});});
  const created=id&&chart?.getOverlayById?.(id);
  if(created)showSelection(created,true);
  toast(`已在 ${fmt(value)} 添加水平射线。`);
}
function pasteChartClipboard(){
  if(!chartClipboard)return;
  if(chartClipboard.kind==='price'){placeHorizontalLine(chartClipboard.price);return;}
  const drawing=plainClone(chartClipboard.drawing);
  if(!drawing?.name||!canEditDrawings())return;
  if(userDrawingCount()>=200){toast('当前图表最多保存 200 个图形。');return;}
  const axis=currentDrawingAxis(),data=chart?.getDataList?.()||[];
  const resolved=resolveDrawingPoints(drawing.points||[],axis);
  const shift=INTERVAL_MS[state.interval]||86400000;
  drawing.points=hydrateDrawingPoints(resolved.map(point=>{
    const next={...point};
    if(Number.isFinite(next.dataIndex)){
      const nextIdx=next.dataIndex+3;
      next.dataIndex=nextIdx;
      const ts=axis?.timeAt?.(nextIdx);
      if(Number.isFinite(ts))next.timestamp=ts;
      else if(Number.isFinite(next.timestamp))next.timestamp+=shift*3;
    }else if(Number.isFinite(next.timestamp)){
      next.timestamp+=shift*3;
    }
    if(Number.isFinite(next.value))next.value=next.value*(next.value<0?0.997:1.003);
    return next;
  }),axis,data);
  drawing.lock=false;
  let id='';
  mutateDrawings(()=>{id=placeOverlay(drawing);});
  const created=id&&chart?.getOverlayById?.(id);
  if(created){
    chart.getChartStore?.().getOverlayStore?.().setClickInstanceInfo?.({paneId:'candle_pane',instance:created,figureType:2,figureKey:'',figureIndex:-1,attrsIndex:-1},{});
    showSelection(created);
  }
  toast('已粘贴画线。');
}
function addPriceAlert(price){openCreateAlert(price);}
function userDrawingCount(){return [...drawingIds].filter(id=>id&&id!==pendingDrawing&&chart?.getOverlayById?.(id)).length;}
function removeAllDrawings(){mutateDrawings(()=>{chart.removeOverlay({groupId:'user-drawings'});drawingIds.clear();drawingVisibility.clear();hideSelection();});}
function removeAllIndicators(){
  if(connection?.role==='reader'){toast('当前为只读访问；编辑图表需要编辑凭据。');return;}
  state.indicators=[];syncIndicators();scheduleSave();toast('已移除全部指标。');
}
function toggleCursorLock(timestamp){
  if(!canEditDrawings()||!chart)return;
  if(chart.getOverlayById('cursor-time-lock')){
    mutateDrawings(()=>{chart.removeOverlay('cursor-time-lock');drawingIds.delete('cursor-time-lock');drawingVisibility.delete('cursor-time-lock');hideSelection('cursor-time-lock');});
    toast('已解除垂直光标线。');return;
  }
  const time=Number(timestamp);
  if(!Number.isFinite(time)||!allCandles.length){toast('没有可锁定的 K 线时间。');return;}
  const anchor=allCandles.find(bar=>bar.timestamp===time)||allCandles.at(-1);
  mutateDrawings(()=>placeOverlay({id:'cursor-time-lock',name:'verticalStraightLine',lock:true,points:[{timestamp:time,value:anchor?.close??latestPrice()??1}],styles:{line:{color:'#8aa0c8',size:1,style:'dashed'}}}));
  toast('已按时间锁定垂直光标线。');
}
const CHART_TEMPLATE_KEY='shanhai-chart-templates';
function chartTemplates(){try{const value=JSON.parse(settingsStorage.getItem(CHART_TEMPLATE_KEY)||'[]');return Array.isArray(value)?value.filter(item=>item&&typeof item==='object'):[];}catch{return [];}}
function saveChartTemplate(){
  const template={savedAt:Date.now(),interval:state.interval,chartType:state.chartType,indicators:[...state.indicators],indicatorParams:plainClone(state.indicatorParams)||{},scale:chartPreferences.scale};
  settingsStorage.setItem(CHART_TEMPLATE_KEY,JSON.stringify([template,...chartTemplates()].slice(0,12)));
  toast('已把当前周期、图表类型、指标和价格刻度存为本机模板。');
}
async function applyLatestChartTemplate(){
  const template=chartTemplates()[0];
  if(!template){toast('还没有可应用的本机模板。');return;}
  if(['normal','log','percentage'].includes(template.scale))applyChartPreferences({scale:template.scale});
  if(['candle_solid','line','area','ohlc','candle_hollow'].includes(template.chartType)){state.chartType=template.chartType;if($('#chart-type'))$('#chart-type').value=state.chartType;if(chart)styleChart(chart);if(secondaryChart)styleChart(secondaryChart);}
  if(Array.isArray(template.indicators))state.indicators=template.indicators.filter(name=>supportedIndicators.includes(name));
  if(template.indicatorParams&&typeof template.indicatorParams==='object'){for(const [name,params] of Object.entries(template.indicatorParams))if(Array.isArray(params))state.indicatorParams[name]=params.map(Number);}
  syncIndicators();
  for(const name of state.indicators)if(subPanes.has(name)&&state.indicatorParams[name])chart?.overrideIndicator({name,calcParams:state.indicatorParams[name]},subPanes.get(name));
  toast('已应用最近一个图表模板。');
  if(template.interval&&template.interval!==state.interval&&['1m','5m','15m','30m','1h','4h','1d','1w'].includes(template.interval))await selectInterval(template.interval);
  else scheduleSave();
}
function openCandleTable(){
  closeChartMenu();
  const range=chart?.getVisibleRange?.(),list=chart?.getDataList?.()||[];
  const from=Math.max(0,Number.isFinite(range?.from)?range.from:0),to=Math.min(list.length,Number.isFinite(range?.to)?range.to:list.length);
  const rows=list.slice(from,Math.max(from,to)).filter(bar=>bar&&Number.isFinite(bar.timestamp));
  openModal('表格视图',`<p class="search-hint">当前可见 ${rows.length} 根 K 线 · ${esc(state.symbol)} · ${esc(state.interval.toUpperCase())}</p><div class="candle-table-wrap"><table class="trade-table candle-table"><thead><tr><th>时间</th><th>开</th><th>高</th><th>低</th><th>收</th><th>量</th></tr></thead><tbody>${rows.map(bar=>`<tr><td>${esc(date(bar.timestamp))}</td><td>${fmt(bar.open)}</td><td>${fmt(bar.high)}</td><td>${fmt(bar.low)}</td><td>${fmt(bar.close)}</td><td>${candleVolumeText(bar.volume)}</td></tr>`).join('')||'<tr><td colspan="6">当前没有可见 K 线。</td></tr>'}</tbody></table></div>`);
}
function menuItems(kind,pointerY,pointerX){
  const selected=chart?.getOverlayById(selectedDrawing),readonly=connection?.role==='reader';
  const sep=()=>({sep:true});
  const item=(id,glyph,label,action,extra={})=>({id,glyph,label,action,...extra});
  const chartTypes=[['candle_solid','蜡烛图','candle'],['candle_hollow','空心蜡烛','candle'],['ohlc','美国线','linear'],['line','折线图','trend'],['area','面积图','trend']];
  if(kind==='type')return chartTypes.map(([value,label,glyph])=>item(value,glyph,label,()=>setChartType(value),{selected:state.chartType===value}));
  if(kind==='plus'){
    const price=priceAtClientY(pointerY);
    if(!Number.isFinite(price))return [];
    return [
      item('plus-alert','alert','在此价格添加警报',()=>addPriceAlert(price),{disabled:readonly}),
      item('plus-line','horizontal','在此价格添加水平线',()=>placeHorizontalLine(price),{disabled:readonly}),
    ];
  }
  if(kind==='price')return [
    item('scale-normal','linear','线性刻度',()=>applyChartPreferences({scale:'normal'}),{selected:chartPreferences.scale==='normal'}),
    item('scale-log','log','对数刻度',()=>applyChartPreferences({scale:'log'}),{selected:chartPreferences.scale==='log'}),
    item('scale-percentage','percent','百分比刻度',()=>applyChartPreferences({scale:'percentage'}),{selected:chartPreferences.scale==='percentage'}),
    item('reverse','refresh',chartPreferences.reverse?'恢复价格方向':'反转价格轴',()=>applyChartPreferences({reverse:!chartPreferences.reverse})),
    item('adjust-forward','refresh','前复权（消除拆股与分红断层）',()=>applyChartPreferences({adjust:currentAdjustMode()==='forward'?'none':'forward'}),{selected:currentAdjustMode()==='forward'}),
    sep(),
    item('countdown','replay','当前 K 线结束倒计时',()=>applyChartPreferences({countdown:!chartPreferences.countdown}),{selected:chartPreferences.countdown}),
    item('last-price','horizontal','最新价标记',()=>applyChartPreferences({lastPrice:!chartPreferences.lastPrice}),{selected:chartPreferences.lastPrice}),
    item('last-price-line','horizontal','最新价线',()=>applyChartPreferences({lastPriceLine:!chartPreferences.lastPriceLine}),{selected:chartPreferences.lastPriceLine}),
    sep(),
    item('reset-scale','fit','重置价格范围',()=>resetPriceScale(chart)),
    item('scale-settings','settings','设置…',openChartSettings),
  ];
  if(kind==='time')return [
    item('go-to-date','calendar','跳转到日期…',openGoToDate),
    item('timezone','settings','时区…',openTimezoneSettings),
    sep(),
    item('latest','play','滚动到最新',()=>chart.scrollToRealTime()),
    item('fit','fit','显示全部数据',fitChart),
    item('reset','refresh','重置图表视图',resetChartView),
  ];
  if(kind==='drawing'&&selected){
    const linkedAlerts=alertsForDrawing(selected.id).length;
    return [
      ...(isAlertableDrawing(selected.name)?[item('drawing-alert','alert',linkedAlerts?`管理触碰警报 (${linkedAlerts})…`:'添加触碰警报…',()=>openDrawingAlertModal(selected),{disabled:readonly})]:[]),
      item('drawing-settings','settings',isPosition(selected.name)?'仓位参数与盈亏比':'绘图设置…',openDrawingSettings),
      item('delete','trash','删除',removeSelectedDrawing,{kbd:'Delete',disabled:readonly}),
      item('copy','copy','克隆',cloneSelectedDrawing,{disabled:readonly}),
      item('front','chevronRight','置于顶层',()=>restackSelectedDrawing('front'),{disabled:readonly}),
      item('back','collapse','置于底层',()=>restackSelectedDrawing('back'),{disabled:readonly}),
      item('lock',selected.lock?'unlock':'lock',selected.lock?'解锁':'锁定',()=>toggleDrawingLock(selected.id),{disabled:readonly}),
      item('hide-one','eyeOff','隐藏此图形',hideSelectedDrawing,{disabled:readonly}),
      ...(['localNote','simpleAnnotation','simpleTag'].includes(selected.name)?[item('edit','edit','编辑文字',editDrawingText,{disabled:readonly})]:[]),
      sep(),
      item('objects','objects','图形对象管理',openDrawingManager),
      item('clear','trash','删除当前图表全部画线',removeAllDrawings,{disabled:readonly}),
    ];
  }
  const anchor=rememberPointer(pointerX,pointerY),price=anchor.price,priceText=fmt(price);
  const drawings=userDrawingCount(),indicators=state.indicators.length,locked=Boolean(chart?.getOverlayById?.('cursor-time-lock'));
  return [
    item('reset','refresh','重置图表视图',resetChartView,{kbd:'Alt+R'}),
    item('copy-price','copy',`复制价格 ${priceText}`,()=>copyMenuPrice(price),{disabled:!Number.isFinite(price)}),
    item('paste','copy',chartClipboard?'粘贴':'没有可粘贴的内容',pasteChartClipboard,{disabled:!chartClipboard||readonly}),
    sep(),
    item('draw-hline','horizontal',`在 ${priceText} 画水平线`,()=>placeHorizontalLine(price),{kbd:shortcutDisplay('horizontal',shortcutOverrides),disabled:readonly||!Number.isFinite(price)}),
    item('draw-hray','horizontalRay',`在 ${priceText} 画水平射线`,()=>placeHorizontalRay(price,anchor.timestamp,anchor.index),{disabled:readonly||!Number.isFinite(price)}),
    item('alert','alert',`以 ${priceText} 在 ${state.symbol} 上添加警报`,()=>addPriceAlert(price),{kbd:'Alt+A',disabled:readonly||!Number.isFinite(price)}),
    item('lock-cursor','vertical','按时间锁定垂直光标线',()=>toggleCursorLock(anchor.timestamp),{kbd:'Shift+T',disabled:readonly||(!locked&&!Number.isFinite(anchor.timestamp)),selected:locked}),
    sep(),
    item('table','panel','表格视图',openCandleTable),
    item('objects','objects','对象树',openDrawingManager),
    item('templates','save','图表模板',null,{submenu:[
      item('template-save','save','保存当前为模板',saveChartTemplate),
      item('template-apply','refresh','应用最近一个模板',()=>applyLatestChartTemplate(),{disabled:!chartTemplates().length}),
    ]}),
    sep(),
    item('remove-drawings','trash',`移除 ${drawings} 个绘图`,removeAllDrawings,{disabled:readonly||drawings===0}),
    item('remove-indicators','indicators',`移除 ${indicators} 个指标`,removeAllIndicators,{disabled:readonly||indicators===0}),
    sep(),
    item('settings','settings','设置…',openChartSettings),
  ];
}
function menuEntry(item){
  if(item.sep)return '<div class="menu-sep" role="separator"></div>';
  const button=`<button type="button" role="menuitem" data-chart-action="${esc(item.id)}" class="${item.selected?'selected':''}" ${item.disabled?'disabled':''}${item.submenu?' aria-haspopup="menu"':''}>${icon(item.glyph)}<span>${esc(item.label)}</span>${item.submenu?'<kbd aria-hidden="true">›</kbd>':item.kbd?`<kbd>${esc(item.kbd)}</kbd>`:''}</button>`;
  return item.submenu?`<div class="menu-branch">${button}<div class="menu-submenu" role="menu">${item.submenu.map(menuEntry).join('')}</div></div>`:button;
}
function openChartMenu(x,y,kind='chart',pointerY=y,pointerX=x){
  closeChartMenu();closeDrawingMenu();
  const items=menuItems(kind,pointerY,pointerX).filter(Boolean);
  if(!items.length)return;
  const flat=items.flatMap(item=>item.submenu?[item,...item.submenu]:[item]);
  chartContextMenu=document.createElement('div');chartContextMenu.className='chart-context-menu';chartContextMenu.setAttribute('role','menu');chartContextMenu.dataset.kind=kind;
  chartContextMenu.innerHTML=items.map(menuEntry).join('');
  document.body.append(chartContextMenu);
  chartContextMenu.style.left=`${Math.max(4,Math.min(x,innerWidth-chartContextMenu.offsetWidth-8))}px`;chartContextMenu.style.top=`${Math.max(4,Math.min(y,innerHeight-chartContextMenu.offsetHeight-8))}px`;
  const placeSubmenu=branch=>{
    const sub=branch.querySelector('.menu-submenu');if(!sub)return;
    branch.classList.add('open');
    const rect=branch.getBoundingClientRect(),width=sub.offsetWidth||200,height=sub.offsetHeight||80;
    sub.style.left=`${rect.right+6+width>innerWidth-8?Math.max(4,rect.left-width-6):rect.right+6}px`;
    sub.style.top=`${Math.max(4,Math.min(rect.top,innerHeight-height-8))}px`;
  };
  chartContextMenu.querySelectorAll('.menu-branch').forEach(branch=>{
    branch.addEventListener('pointerenter',()=>placeSubmenu(branch));
    branch.addEventListener('pointerleave',()=>branch.classList.remove('open'));
  });
  chartContextMenu.querySelectorAll('[data-chart-action]').forEach(button=>button.onclick=event=>{
    const actionItem=flat.find(item=>item.id===button.dataset.chartAction);
    if(actionItem?.submenu){event.preventDefault();event.stopPropagation();const branch=button.closest('.menu-branch');if(branch.classList.contains('open'))branch.classList.remove('open');else placeSubmenu(branch);return;}
    closeChartMenu();actionItem?.action?.();
  });
  chartContextMenu.addEventListener('keydown',event=>{
    if(event.key==='Escape'){closeChartMenu();return;}
    if(!['ArrowDown','ArrowUp'].includes(event.key))return;
    event.preventDefault();
    const buttons=[...chartContextMenu.querySelectorAll('button:not(:disabled)')].filter(button=>button.getClientRects().length),i=buttons.indexOf(document.activeElement);
    buttons[(i+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus();
  });
  chartContextMenu.querySelector('button:not(:disabled)')?.focus();
}
function openWatchMenu(x,y,symbol,{open=()=>selectSymbol(symbol),imported=false}={}){
  closeChartMenu();
  const quote=quotes.get(symbol);
  const items=[
    {id:'open',glyph:'trend',label:'打开图表',action:open},
    {id:'copy',glyph:'copy',label:'复制代码',action:()=>copyText(symbol)},
    {id:'alert',glyph:'alert',label:'按最近价添加警报',action:()=>{open().then(()=>openCreateAlert(quote?.price));},disabled:!Number.isFinite(quote?.price)},
  ];
  if(!imported)items.push({id:'remove',glyph:'trash',label:'从自选移除',action:()=>{state.watchlist=state.watchlist.filter(item=>item!==symbol);renderWatchlist();scheduleSave();}});
  chartContextMenu=document.createElement('div');chartContextMenu.className='chart-context-menu';chartContextMenu.setAttribute('role','menu');
  chartContextMenu.innerHTML=items.map(item=>`<button type="button" role="menuitem" data-chart-action="${item.id}" ${item.disabled?'disabled':''}>${icon(item.glyph)}<span>${esc(item.label)}</span></button>`).join('');
  document.body.append(chartContextMenu);
  chartContextMenu.style.left=`${Math.max(4,Math.min(x,innerWidth-chartContextMenu.offsetWidth-8))}px`;chartContextMenu.style.top=`${Math.max(4,Math.min(y,innerHeight-chartContextMenu.offsetHeight-8))}px`;
  chartContextMenu.querySelectorAll('[data-chart-action]').forEach(button=>button.onclick=()=>{const action=items.find(item=>item.id===button.dataset.chartAction)?.action;closeChartMenu();action?.();});
}
function setChartType(value){
  state.chartType=value;if($('#chart-type'))$('#chart-type').value=value;styleChart(chart);if(secondaryChart)styleChart(secondaryChart);scheduleSave();
}
function hideSelectedDrawing(){
  if(!selectedDrawing)return;const id=selectedDrawing;
  mutateDrawings(()=>{drawingVisibility.set(id,false);chart.overrideOverlay({id,visible:false});hideSelection(id);});
}
function copyText(text){
  const value=String(text??'');if(!value||value==='—'){toast('没有可复制的内容。');return;}
  navigator.clipboard?.writeText(value).then(()=>toast(`已复制 ${value}`)).catch(()=>toast('复制没有成功。'));
}
const intervals=['1m','5m','15m','30m','1h','4h','1d','1w'];
function stepInterval(direction){const index=Math.max(0,intervals.indexOf(state.interval));selectInterval(intervals[(index+direction+intervals.length)%intervals.length]);}
function zoomChart(direction){if(!chart)return;smoothZoomChart(chart,direction);}
function suggestedAlertPrice(explicit){
  const value=Number(explicit);
  if(Number.isFinite(value)&&value>0)return value;
  const market=Number(payload?.quote?.price??allCandles.at(-1)?.close);
  return Number.isFinite(market)&&market>0?market:null;
}
function commitPriceAlert(price,message){
  if(!canEditDrawings())return false;
  const value=Number(price);
  if(!Number.isFinite(value)||value<=0){toast('目标价需要是正数。');return false;}
  state.alerts.push({id:newId(),symbol:state.symbol,price:value,direction:'reach',message:String(message||'').slice(0,200),createdAt:Date.now(),firedAt:null,paused:false});
  syncAlertLines();saveState(false);updateAlertCount();
  toast(`已在 ${fmt(value)} 添加警报。价格达到该价时通知。`);
  return true;
}
function openCreateAlert(explicit){
  if(!canEditDrawings())return;
  showAlertsWidget('list');
  const price=suggestedAlertPrice(explicit);
  const priceValue=Number.isFinite(price)?(price<1?price.toFixed(6):price.toFixed(2)):'';
  openModal('创建警报',`<form id="alert-form" class="alert-create"><p class="alert-create-symbol">${esc(state.symbol)}</p><label>条件<strong>达到该价格</strong></label><label>价格<input name="price" aria-label="目标价格" type="number" step="any" min="0.00000001" value="${priceValue}" required></label><label>消息<input name="message" aria-label="提醒说明" maxlength="200" placeholder="可选"></label><p class="search-hint">最新价触达或穿过该价格时触发，不区分上穿或下穿。创建时价格已经在目标上不会立刻报警，要等价格离开后再触达。</p><div class="alert-create-actions"><button type="button" class="secondary" id="alert-create-cancel">取消</button><button class="primary">创建</button></div></form>`);
  $('#alert-create-cancel').onclick=()=>closeModal();
  $('#alert-form').onsubmit=event=>{
    event.preventDefault();
    const form=new FormData(event.target);
    if(!commitPriceAlert(form.get('price'),form.get('message')))return;
    closeModal();renderAlerts();
  };
  const input=$('#alert-form input[name="price"]');input?.focus();input?.select?.();
}
function findDrawingById(drawingId,symbol=state.symbol){
  if(!drawingId)return null;
  const live=chart?.getOverlayById?.(drawingId);
  if(live)return {id:live.id,name:live.name,points:live.points||[],extendData:live.extendData,styles:live.styles};
  for(const [key,items] of Object.entries(state.drawings||{})){
    if(symbol&&!key.startsWith(`${symbol}|`))continue;
    const hit=(items||[]).find(d=>d?.id===drawingId);
    if(hit)return hit;
  }
  return null;
}
function openDrawingAlertModal(overlayOrDrawing){
  if(!canEditDrawings())return;
  const drawing=overlayOrDrawing?.id?findDrawingById(overlayOrDrawing.id)||overlayOrDrawing:null;
  if(!drawing||!isAlertableDrawing(drawing.name)){toast('此画线类型暂不支持 K 线触碰警报。');return;}
  closeChartMenu();
  const drawingLabel=drawingNames[drawing.name]||drawing.name;
  const nowTs=allCandles.at(-1)?.timestamp??Date.now();
  const level=drawingLevelAt(drawing,nowTs,{axis:currentDrawingAxis(),intervalMs:INTERVAL_MS[state.interval]});
  const levelText=level?.active
    ?(level.kind==='line'&&Number.isFinite(level.price)?`当前价位 ${fmt(level.price)}`:Number.isFinite(level.lower)&&Number.isFinite(level.upper)?`当前区间 ${fmt(level.lower)} – ${fmt(level.upper)}`:'随 K 线动态追踪')
    :'随 K 线动态追踪';
  const showRail=['parallelStraightLine','priceChannelLine','rect'].includes(drawing.name);
  const defaults=defaultDrawingAlertOptions(drawing);
  const linked=alertsForDrawing(drawing.id);
  const linkedHtml=linked.length?`<div class="drawing-alert-existing"><h4>该画线已关联的警报 (${linked.length})</h4>${linked.map(a=>{
    const st=alertStatus(a);
    return `<div class="drawing-alert-existing-row"><span>${esc(DRAWING_CONDITION_LABELS[a.condition]||a.condition)} · ${esc(DRAWING_FREQUENCY_LABELS[a.frequency]||a.frequency)} <span class="alert-state ${st}">${esc(alertStatusText[st]||st)}</span></span><span class="drawing-alert-existing-actions"><button type="button" class="quiet" data-da-toggle="${esc(a.id)}">${a.paused||a.firedAt?'启用':'暂停'}</button><button type="button" class="quiet" data-da-delete="${esc(a.id)}">删除</button></span></div>`;
  }).join('')}</div>`:'';
  const condOptions=DRAWING_ALERT_CONDITIONS.map(c=>`<option value="${esc(c)}" ${c===defaults.condition?'selected':''}>${esc(DRAWING_CONDITION_LABELS[c]||c)}</option>`).join('');
  const freqOptions=DRAWING_ALERT_FREQUENCIES.map(f=>`<option value="${esc(f)}" ${f===defaults.frequency?'selected':''}>${esc(DRAWING_FREQUENCY_LABELS[f]||f)}</option>`).join('');
  const railField=showRail?`<label>触发边界<select name="rail" aria-label="触发边界">${DRAWING_ALERT_RAILS.map(r=>`<option value="${esc(r)}" ${r===defaults.rail?'selected':''}>${esc(DRAWING_RAIL_LABELS[r]||r)}</option>`).join('')}</select></label>`:'';
  openModal('画线触碰警报',`${linkedHtml}<form id="drawing-alert-form" class="alert-create"><p class="alert-create-symbol">${esc(state.symbol)} · ${esc(state.interval.toUpperCase())} · ${esc(drawingLabel)}</p><p class="search-hint" style="margin:0">${esc(levelText)}（拖动或修改该画线时警报价位会自动联动更新）</p><label>触发条件<select name="condition" aria-label="触发条件">${condOptions}</select></label>${railField}<label>触发频率<select name="frequency" aria-label="触发频率">${freqOptions}</select></label><label>备注消息<input name="message" aria-label="备注消息" maxlength="200" placeholder="可选，如：趋势线回踩确认"></label><div class="alert-create-actions"><button type="button" class="secondary" id="drawing-alert-cancel">取消</button><button type="submit" class="primary">添加警报</button></div></form>`);
  $('#drawing-alert-cancel').onclick=()=>closeModal();
  $$('[data-da-toggle]').forEach(btn=>btn.onclick=()=>{
    const target=state.alerts.find(a=>a.id===btn.dataset.daToggle);if(!target)return;
    if(target.firedAt){target.firedAt=null;target.triggerPrice=null;target.lastFiredBarTime=null;target.paused=false;target.generation=(target.generation||0)+1;}
    else target.paused=!target.paused;
    syncAlertLines();updateDrawingAlertButton();scheduleSave();renderAlerts();openDrawingAlertModal(drawing);
  });
  $$('[data-da-delete]').forEach(btn=>btn.onclick=()=>{
    state.alerts=state.alerts.filter(a=>a.id!==btn.dataset.daDelete);
    syncAlertLines();updateDrawingAlertButton();scheduleSave();renderAlerts();openDrawingAlertModal(drawing);
  });
  $('#drawing-alert-form').onsubmit=event=>{
    event.preventDefault();
    if(state.alerts.length>=100){toast('最多保存 100 条警报。');return;}
    const form=new FormData(event.target);
    serializeDrawings();
    const freshDrawing=findDrawingById(drawing.id)||drawing;
    const alert=buildDrawingAlert({
      id:newId(),
      drawing:freshDrawing,
      symbol:state.symbol,
      interval:state.interval,
      condition:String(form.get('condition')||defaults.condition),
      frequency:String(form.get('frequency')||defaults.frequency),
      rail:showRail?String(form.get('rail')||defaults.rail):'any',
      message:String(form.get('message')||'').trim().slice(0,200),
      currentTimestamp:allCandles.at(-1)?.timestamp??Date.now(),
    });
    state.alerts.unshift(alert);
    syncAlertLines();updateDrawingAlertButton();scheduleSave();renderAlerts();
    closeModal();
    toast(`已为「${drawingLabel}」添加 ${DRAWING_CONDITION_LABELS[alert.condition]||'触碰'}警报。`);
  };
}
function updateSelectedStyle(){
  const overlay=chart?.getOverlayById(selectedDrawing);if(!overlay||!canEditDrawings())return;
  const color=$('#drawing-color').value,size=Number($('#drawing-width').value)||1;
  const style=$('#drawing-line-style').value;
  const styles=drawingColorStyles(color,overlay.styles);
  styles.line={...styles.line,size,style};
  for(const figure of ['rect','polygon','circle','arc'])styles[figure].borderSize=size;
  mutateDrawings(()=>chart.overrideOverlay({id:selectedDrawing,styles}));
}
let modalCloseId=0;
function closeModal(){
  const dialog=$('#modal');
  if(!dialog.open||dialog.inert)return;
  const id=++modalCloseId;
  dialog.inert=true;
  const finish=()=>{
    if(id!==modalCloseId)return;
    dialog.close();
    dialog.inert=false;
  };
  const exit=dialog.getAnimations().find(animation=>animation.animationName==='ui-dialog-out');
  if(exit)exit.finished.then(finish,finish);else finish();
}
function openModal(title,body){
  modalCloseId++;
  $('#modal').inert=false;
  $('#modal-content').innerHTML=`<div class="modal-header"><h2>${esc(title)}</h2><button id="close-modal" class="icon-button" aria-label="关闭">${icon('close')}</button></div><div class="modal-body">${body}</div>`;
  if(!$('#modal').open)$('#modal').showModal();$('#close-modal').onclick=()=>closeModal();
}
function openSearch(options){
  const opts=options&&typeof options==='object'&&!('target' in options)?options:{};
  const onPick=typeof opts.onSelect==='function'?opts.onSelect:(symbol=>selectSymbol(symbol));
  const filters=MARKET_FILTERS;
  openModal(opts.title||'查找市场与标的',`<input class="search-input" id="symbol-search" placeholder="代码、中文或英文名称，如 PANW、0700.HK、腾讯" aria-label="搜索代码或名称" autocomplete="off"/><div class="search-markets" role="group" aria-label="按市场筛选">${filters.map(([market,label])=>`<button data-search-market="${market}" class="${market==='all'?'selected':''}" aria-pressed="${market==='all'}">${label}</button>`).join('')}</div><div class="search-summary"><span id="search-count"></span><span id="search-status" role="status"></span><button type="button" class="secondary" id="search-retry" hidden>重试</button></div><div id="search-results" class="search-results"></div><p class="search-hint" id="search-hint" hidden></p>`);
  const input=$('#symbol-search');
  let timer,request=0,controller,searchMarket='all',items=catalog,visibleLimit=80,searchState='ready';
  const show=items=>{
    const visible=items.filter(item=>matchesMarket(item,searchMarket));
    const shown=visible.slice(0,visibleLimit);
    $('#search-count').textContent=visible.length>shown.length?`显示 ${shown.length} / ${visible.length} 个，可继续加载或搜索`:`${visible.length} 个${searchMarket==='all'?'品种':filters.find(([key])=>key===searchMarket)[1]+'品种'}`;
    $('#search-count').hidden=!visible.length&&searchState!=='ready';
    $('#search-results').innerHTML=shown.map(item=>{
      const pair=usStockPair(item,catalog),added=state.watchlist.includes(item.symbol),bothAdded=pair.length&&pair.every(symbol=>state.watchlist.includes(symbol)),label=usStockLabel(item);
      return `<div class="search-result" data-result="${esc(item.symbol)}" role="button" tabindex="0"><div>${symbolMark(item.symbol)}<div class="search-name"><strong>${esc(item.symbol)}</strong><small>${label?`${esc(label)} · `:''}${esc(item.name)}${item.direct?' · 代码直达，待行情源验证':''}</small></div></div><span class="market-tag">${esc(label||marketNames[item.market]||'其他市场')}${item.exchange?` · ${esc(item.exchange)}`:''}</span><span class="search-actions"><button class="add-button" data-add="${esc(item.symbol)}" aria-label="将 ${esc(item.symbol)} 加入自选" ${added?'disabled':''}>${added?'已添加':'+ 自选'}</button>${pair.length?`<button class="add-button add-pair" data-add-pair="${esc(item.symbol)}" title="将 ${esc(pair.join(' 和 '))} 一并加入自选" aria-label="将 ${esc(pair.join(' 和 '))} 一并加入自选" ${bothAdded?'disabled':''}>${bothAdded?'两种已添加':'两种一起加'}</button>`:''}</span></div>`;
    }).join('')||(searchState==='loading'?'<div class="loading-skeleton" aria-hidden="true"></div>':searchState==='ready'?'<p class="search-empty">当前分类没有匹配的品种。</p>':'');
    if(visible.length>shown.length){
      $('#search-results').insertAdjacentHTML('beforeend',`<button class="secondary search-more" id="search-show-more">显示更多（还有 ${visible.length-shown.length} 个）</button>`);
      $('#search-show-more').onclick=()=>{const scroll=$('#search-results').scrollTop;visibleLimit+=80;show(items);$('#search-results').scrollTop=scroll;};
    }
    activateSymbolMarks($('#search-results'));
    const add=symbols=>{
      try{
        const result=mergeWatchlist(state.watchlist,symbols);
        if(!result.added.length)return;
        state.watchlist=result.watchlist;renderWatchlist();refreshWatchlist();scheduleSave();show(items);
        if(symbols.length>1)toast('币安美股和券商美股已一并加入自选。');
      }catch(error){toast(error.message);}
    };
    $$('[data-result]').forEach(row=>{const select=()=>{onPick(row.dataset.result);closeModal();};row.onclick=event=>{if(!event.target.closest('.search-actions'))select();};row.onkeydown=event=>{if(event.target===row&&['Enter',' '].includes(event.key)){event.preventDefault();select();}};});
    $$('[data-add]').forEach(button=>button.onclick=event=>{event.stopPropagation();add([button.dataset.add]);});
    $$('[data-add-pair]').forEach(button=>button.onclick=event=>{event.stopPropagation();const item=catalog.find(row=>row.symbol===button.dataset.addPair);if(item)add(usStockPair(item,catalog));});
  };
  $$('[data-search-market]').forEach(button=>button.onclick=()=>{
    searchMarket=button.dataset.searchMarket;visibleLimit=80;
    $$('[data-search-market]').forEach(item=>{item.classList.toggle('selected',item===button);item.setAttribute('aria-pressed',String(item===button));});
    show(items);$('#search-results').scrollTop=0;
  });
  show(items);input.focus();
  const search=()=>{
    const query=input.value.trim(),id=++request;visibleLimit=80;clearTimeout(timer);controller?.abort();
    searchState=query?'loading':'ready';
    $('#search-retry').hidden=true;
    $('#search-hint').hidden=true;
    items=catalog.filter(item=>`${item.symbol} ${item.name} ${item.exchange}`.toLowerCase().includes(query.toLowerCase()));
    show(items);$('#search-results').scrollTop=0;
    $('#search-status').textContent=query?'正在查询更多品种…':'';
    if(!query)return;
    timer=setTimeout(async()=>{
      controller=new AbortController();
      try{
        const result=await api(`/api/search?q=${encodeURIComponent(query)}`,{signal:controller.signal});
        if(id!==request||$('#symbol-search')!==input)return;
        for(const item of result.results){const index=catalog.findIndex(old=>old.symbol===item.symbol);if(index<0)catalog.push(item);else if(catalog[index].direct&&!item.direct)catalog[index]=item;}
        searchState='ready';items=result.results;show(items);
        $('#search-status').textContent='';
        const warning=result.meta?.warnings?.join(' ');
        $('#search-hint').textContent=warning||'';
        $('#search-hint').hidden=!warning;
      }catch(error){
        if(error.name==='AbortError'||id!==request||$('#symbol-search')!==input)return;
        searchState='error';show(items);
        $('#search-status').textContent='在线品种查询失败。';
        $('#search-retry').hidden=false;
      }
    },300);
  };
  input.oninput=search;
  $('#search-retry').onclick=()=>{input.focus();search();};
  $('#modal').addEventListener('close',()=>{clearTimeout(timer);controller?.abort();request++;},{once:true});
}
function openIndicators(){
  openModal('技术指标',`<p class="drawing-help">主图可叠加多条均线；独立窗格可拖动边界调高。点击已添加的指标可移除。</p><div class="indicator-grid">${supportedIndicators.map(name=>`<button class="indicator-option ${state.indicators.includes(name)?'active':''}" data-indicator="${esc(name)}"><div><strong>${esc(name)}</strong><small>${esc(indicatorDescriptions[name]||name)}</small></div><span>${state.indicators.includes(name)?'✓':'+'}</span></button>`).join('')}</div><p class="search-hint">在图表上方点击指标名称可调整参数；Pine 编辑器可添加自己的指标。</p>`);
  $$('[data-indicator]').forEach(button=>button.onclick=()=>{toggleIndicator(button.dataset.indicator);button.classList.toggle('active',state.indicators.includes(button.dataset.indicator));button.querySelector('span').textContent=state.indicators.includes(button.dataset.indicator)?'✓':'+';});
}
function indicatorParameters(name){
  const indicator=chart.getIndicatorByPaneId(subPanes.get(name),name);const params=state.indicatorParams[name]||indicator?.calcParams||[];
  if(!params.length){toast('这个指标没有可调整参数。');return;}
  const wholePeriods=name==='RSI'||name==='MACD'||name==='CR';
  const hint=name==='RSI'?'以收盘价计算，使用 Wilder 平滑；周期必须是整数。':name==='MACD'?'快线 / 慢线 / 信号线周期；柱状值 = DIF − DEA。':`${indicatorDescriptions[name]||name} · 输入正数周期或倍数。`;
  openModal(`${name} · 参数`, `<form id="indicator-form"><div class="field-grid">${params.map((value,index)=>`<label>参数 ${index+1}<input type="number" name="param${index}" value="${esc(value)}" min="${wholePeriods?1:0.01}" max="10000" step="${wholePeriods?1:'any'}" required></label>`).join('')}</div><p class="search-hint">${esc(hint)}</p><button class="primary" style="margin-top:18px">应用参数</button></form>`);
  $('#indicator-form').onsubmit=event=>{event.preventDefault();if(connection?.role==='reader'){toast('当前为只读访问；编辑图表需要编辑凭据。');return;}const values=[...event.target.querySelectorAll('input')].map(input=>Number(input.value));state.indicatorParams[name]=values;chart.overrideIndicator({name,calcParams:values},subPanes.get(name));syncIndicators();scheduleSave();closeModal();};
}

function renderPanel(){
  $$('[data-tab]').forEach(button=>{button.classList.toggle('selected',button.dataset.tab===activeTab);button.setAttribute('aria-selected',String(button.dataset.tab===activeTab));});
  if(activeTab==='lab'||activeTab==='integrations')mountMarketWorkbench({container:$('#panel-content'),api,context:{symbol:state.symbol,interval:state.interval,watchlist:[...state.watchlist]},mode:activeTab==='lab'?'research':'integrations',openChart:async(symbol,interval)=>{await selectSymbol(symbol);if(interval&&interval!==state.interval)await selectInterval(interval);},download,toast,pineCode:()=>state.pineCode,acceptPine:code=>{state.pineCode=code;scheduleSave();setTab('pine');},getChart:()=>chart,getDrawings:()=>displayedDrawingEntries(state.drawings,state.symbol,state.interval).map(e=>e.drawing),onDecisionLevelsToggle:(enabled,levels)=>drawDecisionLevels(chart,levels,enabled),onFocusDrawing:focusDrawingOnChart});else if(activeTab==='backtest')renderBacktest();else if(activeTab==='pine')renderPine();else if(activeTab==='data')renderData();else if(activeTab==='collab')renderCollaboration();else if(activeTab==='accounts')mountAccountSettings({container:$('#panel-content'),api,esc,toast,connection,isActive:()=>activeTab==='accounts',updated:async()=>{catalog=(await api('/api/catalog')).results;renderWatchlist();}});
  uiMotion.reveal($('#panel-content'),activeTab);
}
function applyResearchBody(){
  const open=settingsStorage.getItem('shanhai-research-body')==='1';
  $('#research-dock')?.classList.toggle('body-open',open);
  $('#research-dock')?.setAttribute('data-open-tab',activeTab);
  document.body.classList.toggle('research-body-open',open);
  const button=$('#hide-research');
  if(button){
    const label=open?'收起底部面板':'展开底部面板';
    button.title=label;button.setAttribute('aria-label',label);button.setAttribute('aria-expanded',String(open));
  }
}
function setResearchBody(open){
  settingsStorage.setItem('shanhai-research-body',open?'1':'0');
  applyResearchBody();syncSidebarButtons();
  requestAnimationFrame(()=>{refreshPanelLayout();invalidatePricePlusGeom();chart?.resize();secondaryChart?.resize();});
}
function setTab(tab){
  const moduleHidden=document.body.classList.contains('research-collapsed');
  const open=$('#research-dock')?.classList.contains('body-open')&&!moduleHidden;
  if(tab===activeTab&&open){setResearchBody(false);return;}
  if(moduleHidden)setModule('research',true);
  else setResearchBody(true);
  activeTab=tab;settingsStorage.setItem('shanhai-active-tab',tab);$$('[data-tab]').forEach(button=>{button.classList.toggle('selected',button.dataset.tab===tab);button.setAttribute('aria-selected',String(button.dataset.tab===tab));});
  $('#research-dock')?.setAttribute('data-open-tab',tab);
  if(tab==='collab')void agentPanel?.loadStatus();
  renderPanel();
}
let alertPane='list';
function updateAlertCount(){
  const el=$('#alert-count');if(el)el.textContent=state.alerts.filter(alert=>!alert.firedAt&&!alert.paused).length;
}
function alertLogEntries(){
  const cleared=Number(state.alertLogClearedAt)||0;
  const runs=new Map();for(const alert of [...state.alerts,...alertLogCache])if(alert?.firedAt&&alert.firedAt>cleared)runs.set(`${alert.id}:${alert.generation||0}:${alert.firedAt}`,alert);return [...runs.values()].sort((a,b)=>b.firedAt-a.firedAt);
}
function syncSidebarButtons(){
  const panel=$('#watchlist-panel'),mode=panel?.classList.contains('objects-open')?'objects':panel?.classList.contains('alerts-open')?'alerts':'watchlist',visible=!document.body.classList.contains('watchlist-collapsed');
  if(!drawingExportJob && (!visible || mode!=='objects'))clearDrawingExportPreview();
  else if(visible && mode==='objects' && !drawingExportPreview && $('#drawing-object-list'))renderDrawingObjects();
  for(const name of ['watchlist','alerts','objects']){const button=$(`#sidebar-${name}`);button?.setAttribute('aria-pressed',String(visible&&mode===name));}
}
function showAlertsWidget(pane='list'){
  alertPane=pane==='log'?'log':'list';
  setModule('watchlist',true);
  $('#watchlist-panel')?.classList.remove('objects-open');$('#watchlist-panel')?.classList.add('alerts-open');
  settingsStorage.setItem('chartbridge-sidebar-tab','alerts');syncSidebarButtons();
  $('#alert-button')?.classList.add('active');
  $('#alert-button')?.setAttribute('aria-pressed','true');
  renderAlerts();
}
function hideAlertsWidget(){
  $('#watchlist-panel')?.classList.remove('alerts-open','objects-open');
  settingsStorage.setItem('chartbridge-sidebar-tab','watchlist');syncSidebarButtons();
  $('#alert-button')?.classList.remove('active');
  $('#alert-button')?.setAttribute('aria-pressed','false');
}
function openAlerts(){
  if($('#watchlist-panel')?.classList.contains('alerts-open'))hideAlertsWidget();
  else showAlertsWidget('list');
}
function readBacktestForm(){
  const form=$('#backtest-form');if(!form)return;const values=Object.fromEntries(new FormData(form));
  state.backtestOptions={...state.backtestOptions,...Object.fromEntries(Object.entries(values).map(([key,value])=>[key,key==='strategy'?value:Number(value)]))};
}
function renderBacktest(){
  const o=state.backtestOptions;
  $('#panel-content').innerHTML=`<form id="backtest-form" class="backtest-controls"><label class="compact-field">策略<select name="strategy" aria-label="回测策略"><option value="ema-cross" ${o.strategy==='ema-cross'?'selected':''}>EMA 双均线</option><option value="rsi" ${o.strategy==='rsi'?'selected':''}>RSI 超买超卖</option><option value="buy-hold" ${o.strategy==='buy-hold'?'selected':''}>买入持有</option></select></label><label class="compact-field">快线<input name="fast" aria-label="快线周期" type="number" min="2" max="300" value="${esc(o.fast)}" required></label><label class="compact-field">慢线<input name="slow" aria-label="慢线周期" type="number" min="3" max="500" value="${esc(o.slow)}" required></label><label class="compact-field">本金<input name="initialCapital" aria-label="初始本金" type="number" min="1" max="1000000000" step="any" value="${esc(o.initialCapital)}" required></label><label class="compact-field">费率 bp<input name="feeBps" aria-label="手续费基点" type="number" min="0" max="1000" step="any" value="${esc(o.feeBps)}" required></label><label class="compact-field">滑点 bp<input name="slippageBps" aria-label="滑点基点" type="number" min="0" max="1000" step="any" value="${esc(o.slippageBps)}" required></label><button class="primary" ${allCandles.length?'':'disabled'}>运行回测</button></form><div id="backtest-results"></div>`;
  $('#backtest-form').onsubmit=event=>{event.preventDefault();readBacktestForm();calculateBacktest();};$('#backtest-form').onchange=()=>{readBacktestForm();scheduleSave();};
  if(backtestResult)renderBacktestResults();else $('#backtest-results').innerHTML=`<div class="empty-panel">${icon('backtest')}<div><strong>${allCandles.length?'尚无回测结果':'载入行情后开始研究'}</strong><p>已收盘信号 → 下一根开盘成交。双边手续费、滑点与持仓回撤均计入。</p><p>${allCandles.length?`本次可用 ${closedCandles().length} 根历史 K线。`:'支持在线行情和自有 CSV。'} 全仓长仓 / 空仓，不含杠杆或合约保证金。</p></div></div>`;
}
function calculateBacktest(){
  try{backtestResult=runBacktest(closedCandles(),state.backtestOptions);if(!state.imports[state.symbol])backtestResult.warnings.unshift('仅使用确认收盘的 K 线；没有明确收盘标志时保守排除最新一根。');if(['futures','cn-futures'].includes(currentInstrument().market))backtestResult.warnings.unshift('期货按价格序列作无杠杆研究，不含合约乘数、保证金、换月与交割。');drawSignals(backtestResult.markers,'backtest-signals');renderBacktestResults(true);scheduleSave();}
  catch(error){backtestResult=null;$('#backtest-results').innerHTML=`<p class="inline-error">${esc(error.message)}</p>`;}
}
function renderBacktestResults(animate=false){
  const {metrics:m,equity,warnings}=backtestResult;const values=equity.map(point=>point.equity),min=Math.min(...values),max=Math.max(...values),span=max-min||1;
  const line=values.map((value,index)=>`${index/(values.length-1||1)*800},${47-(value-min)/span*42}`).join(' ');
  const metrics=[
    ['累计收益',m.totalReturn,pct,sign(m.totalReturn),`基准 ${pct(m.benchmarkReturn)}`],
    ['最大回撤',m.maxDrawdown,v=>`${(v*100).toFixed(2)}%`,'negative','含持仓浮动权益'],
    ['交易胜率',m.winRate,v=>`${(v*100).toFixed(1)}%`,'',`${m.tradeCount} 笔已平仓交易`],
    ['盈亏比因子',m.profitFactor,v=>fmt(v,2),'','盈利总额 / 亏损总额'],
    ['期末权益',m.finalEquity,v=>fmt(v,0),sign(m.netProfit),`${payload?.meta.currency||'计价单位'} · 费用 ${fmt(m.totalFees,2)}`],
  ];
  $('#backtest-results').innerHTML=`<div class="metric-grid${animate?' entering':''}">${metrics.map(([label,value,format,cls,hint])=>`<div class="metric"><span>${label}</span><strong class="${cls}">${format(value)}</strong><small>${hint}</small></div>`).join('')}</div><div class="backtest-bottom"><div class="equity-wrap"><div class="equity-label"><span>账户权益 · ${esc(payload?.meta.currency||'计价单位')}</span><span>${shortDate(equity[0].timestamp)} — ${shortDate(equity.at(-1).timestamp)}</span></div><div class="equity-chart"><svg viewBox="0 0 800 52" preserveAspectRatio="none" role="img" aria-label="账户权益随交易时间变化"><title>账户权益，横轴为交易时间，纵轴为 ${esc(payload?.meta.currency||'计价单位')}；最低 ${fmt(min)}，最高 ${fmt(max)}</title><line x1="0" y1="49" x2="800" y2="49" stroke="var(--line)"/><polyline points="${line}" stroke="var(--accent)" fill="none"/></svg></div></div><div class="backtest-note">收盘信号 / 下一根开盘成交<br>全仓长仓，数据末尾按收盘清算<br><button id="view-trades">查看交易与撮合说明 →</button></div></div>`;
  if(animate)$$('#backtest-results .metric strong').forEach((element,i)=>{
    const [,value,format]=metrics[i];uiMotion.countUp(element,value,format);
  });
  $('#view-trades').onclick=()=>{
    openModal('回测交易记录',`<p class="metric-hint">${closedCandles().length} 根 K线 · ${esc(state.symbol)} · ${esc(state.interval)}。买卖两侧都计入费率与滑点；基准为区间首末收盘价涨幅，不扣成本。</p><div class="modal-section trade-table-scroll"><table class="trade-table"><thead><tr><th>买入 / 卖出</th><th>成交价</th><th>净盈亏</th><th>原因</th></tr></thead><tbody>${backtestResult.trades.map(trade=>`<tr><td>${esc(date(trade.entryTimestamp))}<br>${esc(date(trade.exitTimestamp))}</td><td>${fmt(trade.entryPrice)}<br>${fmt(trade.exitPrice)}</td><td class="${sign(trade.pnl)}">${fmt(trade.pnl)}<br>${pct(trade.returnPct)}</td><td>${trade.forcedExit?'期末清算':esc(trade.exitReason)}</td></tr>`).join('')}</tbody></table>${backtestResult.trades.length?'':'<p class="search-hint">这个区间没有触发完整往返交易。</p>'}</div><div class="modal-section"><h3>计算边界</h3><ul>${warnings.map(warning=>`<li>${esc(warning)}</li>`).join('')}<li>RSI 策略使用 14 周期、30 / 70 阈值。不处理做空、税费、股票整手、期货合约乘数、保证金或换汇。</li><li>收益与回撤仅描述已载入样本。</li></ul></div><button class="secondary" id="download-backtest">导出回测 JSON</button>`);
    $('#download-backtest').onclick=()=>downloadJson(`${state.symbol}-backtest.json`,{symbol:state.symbol,interval:state.interval,...backtestResult});
  };
}
registerOverlay({name:'localSignal',totalStep:1,needDefaultPointFigure:false,needDefaultXAxisFigure:false,needDefaultYAxisFigure:false,createPointFigures:({coordinates,overlay})=>{
  if(!coordinates.length)return[];const point=coordinates[0],info=overlay.extendData;
  return[{type:'text',attrs:{x:point.x,y:point.y+(info.below?14:-14),text:info.text,align:'center',baseline:'middle'},styles:{color:info.color,size:9,family:'Menlo, monospace',backgroundColor:'transparent',borderRadius:2,paddingLeft:2,paddingRight:2}}];
}});
function drawSignals(markers,groupId){
  chart.removeOverlay({groupId});const byTime=new Map(visibleCandles().map(bar=>[bar.timestamp,bar]));
  for(const marker of markers.slice(-300)){const timestamp=marker.timestamp??marker.time,bar=byTime.get(timestamp);if(!bar)continue;const below=marker.position==='belowBar';chart.createOverlay({name:'localSignal',groupId,lock:true,points:[{timestamp,value:below?bar.low:bar.high}],extendData:{below,color:marker.color||(below?'#089981':'#f23645'),text:marker.text||(below?'B':'S')}});}
}
function renderPine(){
  $('#panel-content').innerHTML=`<div class="pine-layout"><div class="pine-editor-wrap"><div class="pine-actions"><select id="pine-example" aria-label="Pine 示例"><option value="">选择示例</option><option value="ema">双均线 EMA</option><option value="rsi">RSI 动量</option><option value="macd">MACD</option><option value="strategy">策略示例 · 实验</option></select><button class="quiet" id="pine-save">保存脚本</button><select id="pine-saved" aria-label="已保存脚本"><option value="">我的脚本</option>${Object.keys(state.scripts).map(name=>`<option>${esc(name)}</option>`).join('')}</select><button class="quiet" id="pine-clear">移除绘图</button><button class="primary" id="pine-run" ${allCandles.length?'':'disabled'}>运行到图表</button></div><textarea class="pine-editor" id="pine-code" aria-label="Pine Script 源代码" spellcheck="false"></textarea></div><div class="pine-output" id="pine-output"></div></div>`;
  $('#pine-code').value=state.pineCode;$('#pine-code').oninput=event=>{state.pineCode=event.target.value;scheduleSave();};
  $('#pine-code').onkeydown=event=>{if(event.key==='Tab'){event.preventDefault();const target=event.target;target.setRangeText('    ',target.selectionStart,target.selectionEnd,'end');state.pineCode=target.value;scheduleSave();}if(eventMatches('pine',event,shortcutOverrides)){event.preventDefault();runPine();}};
  $('#pine-example').onchange=event=>{if(examples[event.target.value]){state.pineCode=examples[event.target.value];$('#pine-code').value=state.pineCode;scheduleSave();}};
  $('#pine-saved').onchange=event=>{if(state.scripts[event.target.value]){state.pineCode=state.scripts[event.target.value];$('#pine-code').value=state.pineCode;scheduleSave();}};
  $('#pine-save').onclick=()=>{const name=prompt('脚本名称',pineResult?.indicator?.title||'我的指标');if(!name?.trim())return;state.scripts[name.trim().slice(0,100)]=state.pineCode;saveState(false);renderPine();toast('脚本已保存到本地工作区。');};
  $('#pine-clear').onclick=()=>{chart.removeIndicator('candle_pane','LOCAL_PINE_OVERLAY');chart.removeIndicator('pine_pane','LOCAL_PINE_PANE');chart.removeOverlay({groupId:'pine-signals'});pineResult=null;renderPineOutput();};
  $('#pine-run').onclick=runPine;renderPineOutput();
}
function stopPine(){if(pineWorker){pineWorker.terminate();pineWorker=null;}}
async function runPine(){
  if(!allCandles.length)return;stopPine();state.pineCode=$('#pine-code')?.value||state.pineCode;
  const data=structuredClone(visibleCandles()),symbol=state.symbol,interval=state.interval,code=state.pineCode,button=$('#pine-run');button.disabled=true;button.textContent='载入脚本数据…';
  $('#pine-output').innerHTML='<h3>本地执行中</h3><p>正在读取脚本请求的独立行情，再交给工作线程计算。</p>';
  let datasets;
  try{const requests=collectPineRequests(code,symbol,interval).filter(r=>r.symbol!==canonicalSymbol(symbol)||r.interval!==interval);datasets=await Promise.all(requests.map(async r=>{const value=await api(`/api/candles?${new URLSearchParams({symbol:r.symbol,interval:r.interval,limit:1000})}`);return {symbol:r.symbol,interval:r.interval,candles:value.candles,meta:value.meta};}));}
  catch(error){pineResult={ok:false,error:{code:error.code,message:error.message},warnings:[]};if($('#pine-run')){$('#pine-run').disabled=false;$('#pine-run').textContent='运行到图表';renderPineOutput();}return;}
  if(symbol!==state.symbol||interval!==state.interval)return;button.textContent='编译与计算…';
  const worker=new Worker(new URL('./pine-worker.js',import.meta.url),{type:'module'});pineWorker=worker;
  const result=await new Promise(resolve=>{
    const timer=setTimeout(()=>{worker.terminate();resolve({ok:false,error:{message:'执行超过 15 秒，已停止工作线程。',hint:'缩短历史区间或简化脚本。'},warnings:[]});},15000);
    worker.onmessage=event=>{clearTimeout(timer);resolve(event.data);};worker.onerror=event=>{clearTimeout(timer);resolve({ok:false,error:{message:event.message||'Pine 工作线程加载失败。'},warnings:[]});};worker.postMessage({code,candles:data,symbol,interval,datasets});
  });
  worker.terminate();if(pineWorker===worker)pineWorker=null;if(symbol!==state.symbol||interval!==state.interval)return;pineResult=result;
  if(result.ok){try{applyPinePlots(result);toast(`已运行 ${result.indicator.title} · ${result.plots.length} 个绘图输出`);}catch(error){pineResult={...result,ok:false,error:{message:`图表显示失败：${error.message}`}};}}
  if($('#pine-run')){$('#pine-run').disabled=false;$('#pine-run').textContent='运行到图表';renderPineOutput();}scheduleSave();
}
function renderPineOutput(){
  if(!$('#pine-output'))return;
  if(!pineResult){$('#pine-output').innerHTML='<h3>Pine v5 / v6 · 实验兼容</h3><p>使用真实 PineTS 运行时，在本机计算并绘图。⌘ Enter 运行。</p><p>支持常用 ta.*、plot、plotshape。跨标的 / 跨周期数据与复杂绘图仍有缺口。</p><p>脚本与数据不会发送到 TradingView。</p>';return;}
  const result=pineResult,error=result.error;
  $('#pine-output').innerHTML=`<h3 class="${result.ok?'positive':'negative'}">${result.ok?'执行完成':'执行失败'}</h3>${result.ok?`<p>${esc(result.indicator.title)}<br>${result.plots.length} 个序列 · ${result.markers.length} 个标记</p>`:`<pre>${esc(typeof error==='string'?error:error?.message)}${error?.details?'\n'+esc(error.details):''}</pre><p>${esc(error?.hint||'')}</p>`}${result.strategy?`<p>Pine 策略统计（实验）<br>已平仓 ${result.strategy.closedTradeCount} 笔<br>净利润 ${fmt(result.strategy.netProfit)}</p>`:''}${(result.warnings||[]).map(warning=>`<p>${esc(warning)}</p>`).join('')}`;
}
function applyPinePlots(result){
  chart.removeIndicator('candle_pane','LOCAL_PINE_OVERLAY');chart.removeIndicator('pine_pane','LOCAL_PINE_PANE');
  for(const [overlay,name,pane] of [[true,'LOCAL_PINE_OVERLAY','candle_pane'],[false,'LOCAL_PINE_PANE','pine_pane']]){
    const plots=result.plots.filter(plot=>Boolean(plot.overlay)===overlay);if(!plots.length)continue;const maps=plots.map(plot=>new Map(plot.data.map(point=>[point.time,point])));
    registerIndicator({name,shortName:result.indicator.title,precision:overlay?chart.getPriceVolumePrecision().price:2,series:overlay?'price':'normal',figures:plots.map((plot,index)=>({key:`p${index}`,title:`${plot.title}: `,type:plot.type==='histogram'?'bar':'line',baseValue:0,styles:data=>({color:maps[index].get(data?.current?.kLineData?.timestamp)?.color||plot.color,size:plot.width,style:plot.type==='histogram'?'fill':'solid'})})),calc:data=>data.map(bar=>Object.fromEntries(maps.map((map,index)=>[`p${index}`,map.get(bar.timestamp)?.value??undefined])))});
    chart.createIndicator(name,true,{id:pane,...(!overlay?{height:110,minHeight:55}:{})});
  }
  drawSignals(result.markers,'pine-signals');
}

function renderData(){
  const meta=payload?.meta;
  $('#panel-content').innerHTML=`<div class="data-grid"><div><h3>当前数据源</h3>${meta?`<dl class="source-details"><dt>行情来源</dt><dd>${esc(meta.providerName)} · ${esc(candleSourceState(meta))}</dd><dt>报价更新</dt><dd>${esc(quoteSource?.providerName||'等待报价')} · ${esc(quoteStatusText())}<br>源时间 ${esc(date(payload?.quote.timestamp))}${quoteSource?.feedType==='push'?` · 接收差 ${Math.max(0,quoteSource.receivedAt-quoteSource.sourceTime)} ms`: ' · 网页端延迟未保证'}</dd><dt>数据区间</dt><dd>${esc(date(allCandles[0]?.timestamp))}<br>${esc(date(allCandles.at(-1)?.timestamp))}</dd><dt>更新时间</dt><dd>${esc(date(meta.fetchedAt||meta.cachedAt))}</dd><dt>缓存状态</dt><dd>${esc(meta.cache==='stale'?'断网历史缓存':meta.cache==='fresh'?'本地新鲜缓存':meta.provider==='csv'?'用户导入':'在线读取后存盘')}</dd></dl>`:'<p>载入行情后显示来源、时间范围与数据限制。</p>'}<div class="data-buttons"><button class="secondary" id="inspect-market-sources">行情来源与状态</button><button class="secondary" id="csv-import-button">导入 CSV</button><button class="secondary" id="csv-export-button" ${allCandles.length?'':'disabled'}>导出 OHLCV</button><button class="quiet" id="restore-workspace">导入工作区</button></div></div><div><h3>数据与计算口径</h3><ul class="warning-list">${(meta?.warnings||['行情在线请求，下载后可使用缓存离线研究。']).map(warning=>`<li>${esc(warning)}</li>`).join('')}<li>CSV 支持中英 OHLCV 表头与毫秒/秒/ISO 时间；导入时会验证并报告错误。</li><li>各交易所分别提供成交 K 线与报价。轮询频率及源时间可在「行情来源与状态」查看。</li></ul>${meta?.sourceUrl?`<a href="${esc(meta.sourceUrl)}" target="_blank" rel="noreferrer" class="search-hint">查看当前数据请求 ↗</a>`:''}</div></div>`;
  $('#csv-import-button').onclick=()=>$('#csv-file').click();$('#csv-export-button').onclick=()=>download(`${state.symbol}-${state.interval}.csv`,exportCandlesCsv(allCandles),'text/csv;charset=utf-8');$('#restore-workspace').onclick=()=>$('#workspace-file').click();
  const settings=document.createElement('section');settings.className='pyth-settings';$('#panel-content').append(settings);
  $('#inspect-market-sources').onclick=showMarketSources;
  void mountPythSettings({container:settings,api,local:connection?.local,onFree:useFreeGold,onSaved:()=>{toast('PYTH 黄金历史接口已验证。');if(state.symbol.startsWith('PYTH:'))return loadSymbol({refresh:true});}});
}
async function useFreeGold(symbol){
  const result=await api('/api/feeds/gold/free',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({watchlist:state.watchlist})});
  state.watchlist=result.watchlist;catalog=(await api('/api/catalog')).results;marketFilter='all';
  $$('[data-market]').forEach(button=>{const selected=button.dataset.market==='all';button.classList.toggle('selected',selected);button.setAttribute('aria-pressed',String(selected));});
  scheduleSave();renderWatchlist();closeModal();
  if(state.symbol===symbol)await loadSymbol({refresh:true});else await selectSymbol(symbol);
  toast('免费黄金品种已加入自选，正在下载历史行情。');
}
function openPythSettings(){
  openModal('黄金行情来源','<div id="pyth-settings"></div>');
  void mountPythSettings({container:$('#pyth-settings'),api,local:connection?.local,onFree:useFreeGold,onSaved:async()=>{toast('PYTH 黄金历史接口已验证，正在载入历史行情。');closeModal();if(state.symbol.startsWith('PYTH:'))await loadSymbol({refresh:true});}});
}
const noticeText={pending:'已触发 · 飞书发送中',feishu:'已发飞书','lark-cli-user':'已通过飞书发给你','lark-cli-bot':'已通过飞书机器人发出','feishu-webhook':'已发飞书 webhook',missing_webhook:'已触发 · 飞书未发送',cli_unavailable:'已触发 · 飞书未登录',invalid_webhook:'已触发 · webhook 无效',local:'已触发'};
const alertStatusText={active:'运行中',paused:'已暂停',fired:'已触发'};
const ALERT_LOG_EMPTY='尚未触发任何警报！如果已触发，您将在此处看到列表。';
function updateAlertSoundControls(){
  const sound=alertNotifications?.soundState();if(!sound)return;
  const toggle=$('#alert-sound-toggle'),hint=$('#alert-sound-hint'),test=$('#alert-sound-test');
  if(toggle){toggle.setAttribute('aria-pressed',String(sound.enabled));toggle.textContent=sound.enabled?'声音已开启':'声音已关闭';}
  if(test)test.disabled=!sound.enabled||sound.unavailable;
  if(hint)hint.textContent=sound.unavailable?'当前浏览器不支持提示音。':!sound.enabled?'站内弹窗仍会显示。':sound.blocked?'请点击试听，允许浏览器播放声音。':sound.ready?'警报触发时将播放提示音。':'点击试听可启用提示音。';
}
function refreshAlertsForEvent(){
  updateAlertCount();
  if(selectedDrawing)updateDrawingAlertButton();
  // A trigger or Feishu status update must not discard an unfinished edit.
  if($('#watchlist-panel')?.classList.contains('alerts-open'))renderAlerts();
}
let alertQuery='',alertSort='newest',alertLogCache=[],alertLogRequest=0;
function alertRowMarkup(alert){
  const status=alertStatus(alert),id=esc(alert.id),readonly=connection?.role==='reader';
  const action=alert.firedAt||alert.paused?'restart':'pause',label=action==='restart'?'重启警报':'暂停警报';
  const isDrawing=alert.kind==='drawing';
  const linkedDrawing=isDrawing?findDrawingById(alert.drawingId,alert.symbol):null;
  const titleText=isDrawing
    ? formatDrawingAlertSummary(alert,linkedDrawing,chart?.getPriceVolumePrecision?.().price??2)
    : `${alert.symbol} 达到 ${fmt(alert.price)}`;
  const drawingTag=isDrawing
    ? `<span class="alert-drawing-tag">${esc(DRAWING_CONDITION_LABELS[alert.condition]||'触碰')} · ${esc(DRAWING_FREQUENCY_LABELS[alert.frequency]||'单次')}${alert.orphaned?' · 画线已删':''}</span>`
    : '';
  return `<div class="alert-row-title" title="${esc(alert.message||titleText)}">${esc(titleText)}</div><div class="alert-row-meta">${symbolMark(alert.symbol)}<span class="alert-symbol">${esc(alert.symbol)}</span>${drawingTag}<span class="alert-state ${status}">${status==='fired'?'已停止 · 已触发':alertStatusText[status]}</span></div>${alert.message?`<div class="alert-row-message">${esc(alert.message)}</div>`:''}<div class="alert-row-actions"><button type="button" data-${action}-alert="${id}" title="${label}" aria-label="${label}" ${readonly?'disabled':''}>${icon(action==='restart'?'refresh':'pause')}</button><button type="button" data-edit-alert="${id}" title="编辑警报" aria-label="编辑警报" ${readonly?'disabled':''}>${icon('settings')}</button><button type="button" data-delete-alert="${id}" title="删除警报" aria-label="删除警报" ${readonly?'disabled':''}>${icon('trash')}</button></div>`;
}
function renderAlertRows(){
  const host=$('#alert-rows');if(!host)return;
  const needle=alertQuery.trim().toLowerCase();
  const alerts=state.alerts.filter(a=>!needle||`${a.symbol} ${a.price} ${a.message||''}`.toLowerCase().includes(needle)).sort((a,b)=>alertSort==='symbol'?a.symbol.localeCompare(b.symbol):(b.createdAt||0)-(a.createdAt||0));
  const wanted=new Set(alerts.map(a=>a.id));
  for(const row of host.querySelectorAll('[data-alert-row]'))if(!wanted.has(row.dataset.alertRow)&&!row.querySelector('#alert-edit'))row.remove();
  $('#alerts-empty-message')?.remove();
  for(const [order,alert] of alerts.entries()){
    let row=host.querySelector(`[data-alert-row="${CSS.escape(alert.id)}"]`);
    if(!row){row=document.createElement('article');row.dataset.alertRow=alert.id;row.tabIndex=0;host.append(row);}
    if(row.querySelector('#alert-edit'))continue;
    const markup=alertRowMarkup(alert);
    if(row.dataset.content!==markup){row.className=`alert-row ${alertStatus(alert)}`;row.innerHTML=markup;row.dataset.content=markup;activateSymbolMarks(row);}
    if(host.children[order]!==row)host.insertBefore(row,host.children[order]||null);
  }
  if(!alerts.length)host.insertAdjacentHTML('beforeend',`<div id="alerts-empty-message" class="alerts-empty">${icon('alert')}<p>${state.alerts.length?'没有匹配的警报。':'创建警报后，在这里查看、暂停或重启。'}</p></div>`);
}
function renderAlertLog(){
  const host=$('#alert-log-rows');if(!host)return;
  const entries=alertLogEntries(),needle=alertQuery.trim().toLowerCase();
  const visible=entries.filter(a=>!needle||`${a.symbol} ${a.price} ${a.message||''}`.toLowerCase().includes(needle));
  host.innerHTML=visible.map(alert=>{
    const logTitle=alert.kind==='drawing'?formatDrawingAlertSummary(alert,null,2):`${alert.symbol} 达到 ${fmt(alert.price)}`;
    return `<article class="alert-log-row" data-alert-log-symbol="${esc(alert.symbol)}" role="button" tabindex="0" title="打开 ${esc(alert.symbol)} 图表" aria-label="打开 ${esc(alert.symbol)} 图表，${esc(logTitle)}"><div class="alert-row-title">${esc(logTitle)}</div><div class="alert-row-meta">${symbolMark(alert.symbol)}<span class="alert-state active">已触发</span><time title="${esc(date(alert.firedAt))}">${esc(date(alert.firedAt))}</time></div><p>触发价 ${fmt(alert.triggerPrice)} · ${esc(noticeText[alert.notice]||'已触发')}</p>${alert.message?`<p>${esc(alert.message)}</p>`:''}</article>`;
  }).join('')||`<div class="alerts-empty">${icon('alert')}<p>${needle?'没有匹配的日志。':ALERT_LOG_EMPTY}</p></div>`;
  activateSymbolMarks(host);const clear=$('#alerts-clear-log');if(clear)clear.disabled=!entries.length||connection?.role==='reader';
}
async function loadAlertLog(){
  const request=++alertLogRequest;
  try{const value=await api(`/api/alerts/log?after=${Number(state.alertLogClearedAt)||0}`);if(request!==alertLogRequest)return;alertLogCache=value.entries||[];renderAlertLog();const hint=$('#alert-log-status');if(hint)hint.textContent=alertLogCache.length>=500?'显示最近 500 条，历史记录保存在本机。':'';}
  catch(error){const hint=$('#alert-log-status');if(hint)hint.textContent=`日志读取失败：${error.message}`;}
}
async function restartAlert(id,button){
  const alert=state.alerts.find(a=>a.id===id);if(!alert)return;
  button.disabled=true;
  try{
    await workspaceSync?.flush();
    const result=await api(`/api/alerts/${encodeURIComponent(id)}/restart`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({generation:alert.generation||0})});
    if(workspaceSync?.base?.initialized)workspaceSync.receive(result.settings);else Object.assign(alert,result.alert);
    syncAlertLines();renderAlerts();toast('警报已重启，等待价格再次达到目标。');
  }catch(error){button.disabled=false;toast(`重启失败：${error.message}`);}
}
function renderAlerts(){
  updateAlertCount();
  const list=$('#alerts-pane-list'),log=$('#alerts-pane-log');if(!list||!log)return;
  const showLog=alertPane==='log',readonly=connection?.role==='reader';
  $('#alerts-tab-list')?.setAttribute('aria-selected',String(!showLog));$('#alerts-tab-log')?.setAttribute('aria-selected',String(showLog));
  list.classList.toggle('hidden',showLog);log.classList.toggle('hidden',!showLog);
  if(!$('#alert-rows')){
    list.innerHTML=`<div class="alerts-toolbar"><button type="button" id="alerts-create" class="alert-tool" title="创建警报" aria-label="创建警报" ${readonly?'disabled':''}>${icon('plus')}</button><input id="alerts-search" type="search" placeholder="搜索警报" aria-label="搜索警报"><button type="button" id="alerts-sort" class="alert-tool" title="按代码排序" aria-label="按代码排序">${icon('list')}</button><button type="button" id="alerts-options" class="alert-tool" title="提醒设置" aria-label="提醒设置" aria-expanded="false">${icon('more')}</button></div><div id="alert-rows"></div><section id="alert-options-panel" class="alert-sound-settings hidden" aria-label="提醒设置"><div><strong>站内提醒</strong><p id="alert-sound-hint"></p></div><div class="alert-sound-actions"><button type="button" id="alert-sound-toggle" aria-pressed="true">声音已开启</button><button type="button" id="alert-sound-test">试听提示音</button></div><p class="search-hint" id="alert-channel">正在检查飞书通道…</p><button type="button" class="quiet" id="alert-test" ${readonly?'disabled':''}>发送飞书测试</button></section>`;
    $('#alerts-create').onclick=()=>openCreateAlert();
    $('#alerts-search').value=alertQuery;$('#alerts-search').oninput=event=>{alertQuery=event.target.value;renderAlertRows();};
    $('#alerts-sort').onclick=event=>{alertSort=alertSort==='newest'?'symbol':'newest';event.currentTarget.title=alertSort==='newest'?'按代码排序':'按创建时间排序';renderAlertRows();};
    $('#alerts-options').onclick=()=>{const panel=$('#alert-options-panel');panel.classList.toggle('hidden');$('#alerts-options').setAttribute('aria-expanded',String(!panel.classList.contains('hidden')));};
    $('#alert-sound-toggle').onclick=()=>alertNotifications?.setSoundEnabled(!alertNotifications.soundState().enabled);
    $('#alert-sound-test').onclick=()=>alertNotifications?.previewSound();
    $('#alert-test').onclick=async()=>{try{const result=await api('/api/alerts/test',{method:'POST'});toast(result.sent?'飞书测试消息已发送。':'飞书测试没有发出。');}catch(error){toast(`飞书测试没有发出：${error.message}`);}};
    api('/api/alerts/channel').then(value=>{const el=$('#alert-channel');if(el)el.textContent=value.label||value.missing;}).catch(error=>{const el=$('#alert-channel');if(el)el.textContent=error.message;});
    $('#alert-rows').onclick=event=>{
      const button=event.target.closest('button');if(!button)return;
      const id=button.dataset.restartAlert||button.dataset.pauseAlert||button.dataset.editAlert||button.dataset.deleteAlert;
      if(!id||readonly)return;
      if(button.dataset.restartAlert){void restartAlert(id,button);return;}
      if(button.dataset.editAlert){editAlertRow(id);return;}
      if(button.dataset.pauseAlert){const alert=state.alerts.find(a=>a.id===id);if(alert&&!alert.firedAt)alert.paused=true;}
      if(button.dataset.deleteAlert)state.alerts=state.alerts.filter(a=>a.id!==id);
      syncAlertLines();scheduleSave();renderAlertRows();
    };
    $('#alert-rows').ondblclick=event=>{if(event.target.closest('button,input,form'))return;const row=event.target.closest('[data-alert-row]');if(row)void jumpToAlert(row.dataset.alertRow);};
  }
  if(!$('#alert-log-rows')){
    log.innerHTML=`<div class="alerts-toolbar"><input type="search" id="alerts-log-search" placeholder="搜索日志" aria-label="搜索日志"><button type="button" id="alerts-clear-log" class="alert-tool" title="清除日志" aria-label="清除日志">${icon('trash')}</button></div><div id="alert-log-rows"></div><p class="search-hint" id="alert-log-status" role="status"></p>`;
    // Navigate using the logged symbol: its original alert may have been deleted or restarted.
    $('#alert-log-rows').onclick=event=>{const row=event.target.closest('[data-alert-log-symbol]');if(row)void selectSymbol(row.dataset.alertLogSymbol);};
    $('#alert-log-rows').onkeydown=event=>{if(event.target.matches('[data-alert-log-symbol]')&&(event.key==='Enter'||event.key===' ')){event.preventDefault();event.stopPropagation();event.target.click();}};
    $('#alerts-log-search').oninput=event=>{alertQuery=event.target.value;renderAlertLog();};
    $('#alerts-clear-log').onclick=()=>{if(!alertLogEntries().length||readonly)return;state.alertLogClearedAt=Date.now();scheduleSave();renderAlertLog();};
  }
  $('#alerts-search').value=alertQuery;$('#alerts-log-search').value=alertQuery;
  renderAlertRows();renderAlertLog();updateAlertSoundControls();if(showLog)void loadAlertLog();
}
function editAlertRow(id){
  const alert=state.alerts.find(item=>item.id===id);const row=document.querySelector(`[data-alert-row="${CSS.escape(id)}"]`);if(!alert||!row)return;
  if(alert.kind==='drawing'){
    const drawing=findDrawingById(alert.drawingId,alert.symbol);
    if(drawing&&alert.symbol===state.symbol){openDrawingAlertModal(drawing);return;}
    const condOptions=DRAWING_ALERT_CONDITIONS.map(c=>`<option value="${esc(c)}" ${c===alert.condition?'selected':''}>${esc(DRAWING_CONDITION_LABELS[c]||c)}</option>`).join('');
    const freqOptions=DRAWING_ALERT_FREQUENCIES.map(f=>`<option value="${esc(f)}" ${f===alert.frequency?'selected':''}>${esc(DRAWING_FREQUENCY_LABELS[f]||f)}</option>`).join('');
    row.innerHTML=`<form class="alert-form" id="alert-edit"><p>画线触碰警报</p><select name="condition" aria-label="触发条件">${condOptions}</select><select name="frequency" aria-label="触发频率">${freqOptions}</select><input name="message" aria-label="提醒说明" maxlength="200" value="${esc(alert.message||'')}"><button class="primary" type="submit">保存</button><button type="button" class="secondary" id="alert-edit-cancel">取消</button></form>`;
    $('#alert-edit-cancel').onclick=()=>{row.innerHTML='';delete row.dataset.content;renderAlerts();};
    $('#alert-edit').onsubmit=event=>{
      event.preventDefault();const form=new FormData(event.target);
      const current=state.alerts.find(item=>item.id===id);if(!current){row.remove();renderAlerts();return;}
      current.condition=String(form.get('condition')||current.condition);
      current.frequency=String(form.get('frequency')||current.frequency);
      current.message=String(form.get('message')||'').slice(0,200);
      row.innerHTML='';delete row.dataset.content;
      syncAlertLines();updateDrawingAlertButton();scheduleSave();renderAlerts();
    };
    return;
  }
  let wasFired=Boolean(alert.firedAt);
  row.innerHTML=`<form class="alert-form" id="alert-edit"><p>达到该价格</p><input name="price" aria-label="目标价格" type="number" step="any" min="0.00000001" value="${alert.price}" required><input name="message" aria-label="提醒说明" maxlength="200" value="${esc(alert.message||'')}"><button class="primary" type="submit">保存</button><button type="button" class="secondary" id="alert-edit-cancel">取消</button></form>`;
  $('#alert-edit-cancel').onclick=()=>{row.innerHTML='';delete row.dataset.content;renderAlerts();};
  $('#alert-edit').onsubmit=event=>{
    event.preventDefault();const form=new FormData(event.target);const price=Number(form.get('price'));
    if(!Number.isFinite(price)||price<=0){toast('目标价需要是正数。');return;}
    const current=state.alerts.find(item=>item.id===id);if(!current){toast('该警报已被删除。');row.remove();renderAlerts();return;}
    if(!wasFired&&current.firedAt){wasFired=true;toast('编辑期间警报已触发。输入已保留，可再次保存后重启。');return;}
    current.price=price;current.direction='reach';current.message=String(form.get('message')||'').slice(0,200);row.innerHTML='';delete row.dataset.content;
    syncAlertLines();scheduleSave();renderAlerts();
  };
}
async function jumpToAlert(id){
  const alert=state.alerts.find(item=>item.id===id);if(!alert)return;
  if(alert.symbol!==state.symbol)await selectSymbol(alert.symbol);
  if(alert.kind==='drawing'){
    if(alert.interval&&alert.interval!==state.interval)await selectInterval(alert.interval);
    if(focusDrawingOnChart(alert.drawingId))toast(`已定位 ${alert.symbol} 的画线触碰警报。`);
    return;
  }
  chart?.scrollToRealTime?.();syncAlertLines();toast(`已定位 ${alert.symbol} 的 ${fmt(alert.price)} 警报线。`);
}
function syncAlertLines(){
  if(!chart)return;
  chart.removeOverlay({groupId:'price-alerts'});
  const timestamp=visibleCandles().at(-1)?.timestamp??allCandles.at(-1)?.timestamp;
  if(!Number.isFinite(timestamp))return;
  for(const alert of state.alerts){
    if(alert.kind==='drawing')continue;
    if(alert.symbol!==state.symbol||alert.paused||!Number.isFinite(alert.price))continue;
    chart.createOverlay({id:`alert-line-${alert.id}`,name:'horizontalStraightLine',groupId:'price-alerts',lock:true,points:[{timestamp,value:alert.price}],styles:{line:{color:alert.firedAt?'#8b93a7':'#2962ff',size:1,style:'dashed'}}});
  }
}
function applyAlertSnapshot(alerts){
  if(alertPane==='log'&&$('#watchlist-panel')?.classList.contains('alerts-open'))void loadAlertLog();
  // When synchronized, the workspace stream owns state updates. Mutating the
  // same fields here would make a server event look like a local user edit.
  if(workspaceSync?.base?.initialized)return;
  let changed=false;
  for(const incoming of alerts){
    if(!incoming?.id||(!incoming.firedAt&&!incoming.lastFiredBarTime))continue;
    const alert=state.alerts.find(item=>item.id===incoming.id);if(!alert||(alert.generation||0)!==(incoming.generation||0))continue;
    if(alert.firedAt!==incoming.firedAt||alert.triggerPrice!==incoming.triggerPrice||alert.notice!==incoming.notice||alert.lastFiredBarTime!==incoming.lastFiredBarTime){
      alert.firedAt=incoming.firedAt??alert.firedAt;
      alert.triggerPrice=incoming.triggerPrice??alert.triggerPrice;
      alert.notice=incoming.notice??alert.notice;
      if(incoming.lastFiredBarTime!==undefined)alert.lastFiredBarTime=incoming.lastFiredBarTime;
      if(alert.kind!=='drawing')alert.direction='reach';
      changed=true;
    }
  }
  if(!changed)return;
  syncAlertLines();
  refreshAlertsForEvent();
}
function startReplay(){
  if(!allCandles.length){toast('请先载入行情。');return;}if(state.dual)toggleLayout();
  exitMeasurePrep();
  stopReplayTimer();replay=true;replaySelecting=true;replayCount=allCandles.length;
  agentPanel?.chartChanged();
  $('#replay-strip').classList.remove('hidden');$('#replay-button').classList.add('active');
  $('#replay-hint').textContent='点击一根 K 线作为起点，之后的 K 线会先隐藏';
  $('#replay-slider').min='2';$('#replay-slider').max=String(allCandles.length);$('#replay-slider').value=String(allCandles.length);
  $('#replay-play').innerHTML=icon('play');$('#replay-time').textContent='';
  chart?.applyNewData(allCandles,false);renderHeader();
}
function applyReplay(){
  if(replaySelecting)return;
  cancelChartAnimation(chart);
  removeComputed();const data=visibleCandles();chart.applyNewData(data,false);chart.scrollToRealTime();
  $('#replay-slider').max=String(allCandles.length);$('#replay-slider').value=String(replayCount);
  $('#replay-hint').textContent=`回放到第 ${replayCount} / ${allCandles.length} 根`;
  $('#replay-time').textContent=date(data.at(-1)?.timestamp);renderHeader();renderPanel();syncAlertLines();
}
function stopReplayTimer(){clearInterval(replayTimer);replayTimer=null;if($('#replay-play'))$('#replay-play').innerHTML=icon('play');}
function exitReplay(render=true){if(!replay&&!replaySelecting)return;stopReplayTimer();replay=false;replaySelecting=false;$('#replay-strip').classList.add('hidden');$('#replay-button').classList.remove('active');if(render){cancelChartAnimation(chart);removeComputed();chart.applyNewData(allCandles.slice(),canPageHistory(allCandles,payload));chart.scrollToRealTime();renderHeader();renderPanel();syncAlertLines();agentPanel?.chartChanged();}}
function advanceReplay(direction=1){if(!replay||replaySelecting){toast('请先点击一根 K 线作为回放起点。');return;}const next=stepReplayCount(replayCount,allCandles.length,direction);if(next===replayCount){if(direction>0)stopReplayTimer();return;}replayCount=next;applyReplay();}
function download(name,contents,type){const url=URL.createObjectURL(new Blob([contents],{type}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function downloadJson(name,value){download(name,JSON.stringify(value,null,2),'application/json');}
async function importCsv(file){
  if(!file)return;
  try{
    const result=parseCandlesCsv(await file.text());if(result.candles.length<2)throw new Error('至少需要两根有效 K线。');
    const name=prompt('为这份本地数据命名',file.name.replace(/\.csv$/i,'').replace(/[^\w.\-\u4e00-\u9fa5]/g,'_'));if(!name?.trim())return;
    const symbol=`CSV:${name.trim().slice(0,40)}`;serializeDrawings();const last=result.candles.at(-1),first=result.candles[0];
    state.imports[symbol]={symbol,interval:state.interval,candles:result.candles,meta:{provider:'csv',providerName:'用户本地 CSV',name:name.trim(),exchange:'LOCAL',currency:'计价单位',fetchedAt:Date.now(),delayMinutes:null,warnings:[...result.warnings,'CSV 各行按用户提供的已收盘 K线处理；涨跌幅为导入区间首末价格变化。']},quote:{price:last.close,change:last.close-first.close,changePercent:(last.close/first.close-1)*100,timestamp:last.timestamp,volume:last.volume}};
    catalog.push({symbol,name:name.trim(),market:'local',exchange:'LOCAL'});if(!state.watchlist.includes(symbol))state.watchlist.push(symbol);await selectSymbol(symbol);await saveState(false);toast(`已导入 ${result.candles.length} 根 K线${result.warnings.length?'，请在“行情与数据”查看提示':''}。`);
  }catch(error){toast(error.message);}finally{$('#csv-file').value='';}
}
function validateState(value){
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('工作区格式无效。');if(value.schemaVersion!==1)throw new Error('工作区版本不支持。');
  if(typeof value.symbol!=='string'||!['1m','5m','15m','30m','1h','4h','1d','1w'].includes(value.interval))throw new Error('工作区标的或周期无效。');
  if(!Array.isArray(value.watchlist)||!value.watchlist.every(item=>typeof item==='string')||value.watchlist.length>150)throw new Error('自选列表无效或超过 150 个。');
  if(typeof value.pineCode!=='string'||value.pineCode.length>100000)throw new Error('工作区脚本无效或过长。');
  if(value.backtestOptions!==undefined)validateSetting('field','backtestOptions',value.backtestOptions);
  if(!Array.isArray(value.indicators)||!value.indicators.every(name=>supportedIndicators.includes(name)))throw new Error('工作区包含未知指标。');
  if(!Array.isArray(value.alerts)||value.alerts.some(alert=>!alert||typeof alert.id!=='string'||typeof alert.symbol!=='string'||!isReachDirection(alert.direction)||!Number.isFinite(alert.price)||alert.price<=0||(alert.message!=null&&(typeof alert.message!=='string'||alert.message.length>200))||(alert.paused!=null&&typeof alert.paused!=='boolean')))throw new Error('工作区提醒格式无效。');
  for(const [symbol,item] of Object.entries(value.imports||{})){if(!symbol.startsWith('CSV:')||!Array.isArray(item.candles))throw new Error('工作区本地行情格式无效。');parseCandlesCsv(exportCandlesCsv(item.candles));}
  const alerts=value.alerts.map(alert=>normalizePriceAlert(alert));
  const alertLogClearedAt=Number.isFinite(value.alertLogClearedAt)&&value.alertLogClearedAt>=0?value.alertLogClearedAt:undefined;
  return {...structuredClone(defaults),...value,alerts,alertLogClearedAt,theme:value.theme==='light'?'light':'dark',chartType:['candle_solid','line','area','ohlc','candle_hollow'].includes(value.chartType)?value.chartType:'candle_solid',secondarySymbol:typeof value.secondarySymbol==='string'&&value.secondarySymbol.trim().length<=80?value.secondarySymbol.trim():'',secondaryInterval:['1m','5m','15m','30m','1h','4h','1d','1w'].includes(value.secondaryInterval)?value.secondaryInterval:'1h'};
}
function connectMarket(){if(!payload||!state.autoRefresh||state.imports[state.symbol]||!enabledSymbol(state.symbol)){liveFeed.close();return;}liveFeed.connect(state.symbol,state.interval,watchlistQuoteSymbols(),state.dual?state.secondaryInterval:null,state.dual?activeSecondarySymbol():null);}
function quoteMatchesCandleBasis(quotePrice,refClose,maxRatio=1.8){
  if(!Number.isFinite(quotePrice)||quotePrice<=0)return false;
  if(!Number.isFinite(refClose)||refClose<=0)return true;
  return Math.max(quotePrice/refClose,refClose/quotePrice)<=maxRatio;
}
function paintQuoteOnLastBar(quote){
  const span=INTERVAL_MS[state.interval];
  const last=allCandles.at(-1);
  if(!last||!span||last.closed===true||replay||!Number.isFinite(quote?.price)||quote.price<=0||!Number.isFinite(quote.timestamp))return;
  if(!quoteMatchesCandleBasis(quote.price,last.close,1.8))return;
  if(quote.timestamp<last.timestamp||quote.timestamp>=Math.min(last.timestamp+span,Number.isFinite(last.closeTime)?last.closeTime+1:Infinity))return;
  const bar={...last,close:quote.price,high:Math.max(last.high,quote.price),low:Math.min(last.low,quote.price),sourceTime:quote.timestamp,receivedAt:Date.now()};
  allCandles[allCandles.length-1]=bar;chart.updateData(bar);
}
function paintQuoteOnSecondaryLastBar(quote){
  if(!state.dual||!secondaryChart||!secondaryPayload||replay)return;
  const span=INTERVAL_MS[state.secondaryInterval];
  const list=secondaryChart.getDataList?.()||[];
  const last=list.at(-1);
  if(!last||!span||last.closed===true||!Number.isFinite(quote?.price)||quote.price<=0||!Number.isFinite(quote.timestamp))return;
  if(!quoteMatchesCandleBasis(quote.price,last.close,1.8))return;
  if(quote.timestamp<last.timestamp||quote.timestamp>=Math.min(last.timestamp+span,Number.isFinite(last.closeTime)?last.closeTime+1:Infinity))return;
  const bar={...last,close:quote.price,high:Math.max(last.high,quote.price),low:Math.min(last.low,quote.price),sourceTime:quote.timestamp,receivedAt:Date.now()};
  secondaryChart.updateData(bar);
}
function applyLiveEvent(event){
  if(event.type==='alert'){applyAlertSnapshot([event.alert]);return;}
  if(event.type==='quote'){
    const primaryMatch=event.symbol===state.symbol&&payload&&!replay;
    const secondaryMatch=state.dual&&secondaryChart&&secondaryPayload&&!replay&&event.symbol===activeSecondarySymbol();
    const primaryRef=primaryMatch?allCandles.at(-1)?.close:null;
    const secondaryRef=secondaryMatch?(secondaryChart.getDataList?.()||secondaryPayload.candles||[]).at(-1)?.close:null;
    const basisOk=(!primaryMatch||quoteMatchesCandleBasis(event.quote?.price,primaryRef,2.0))&&(!secondaryMatch||quoteMatchesCandleBasis(event.quote?.price,secondaryRef,2.0));
    if(!basisOk)return;
    const old=quotes.get(event.symbol);if(believableQuote(event.quote)&&(!old?.timestamp||event.quote.timestamp>=old.timestamp))quotes.set(event.symbol,event.quote);
    if(primaryMatch&&believableQuote(event.quote)&&(!payload.quote.timestamp||event.quote.timestamp>=payload.quote.timestamp)){
      payload.quote=event.quote;quoteSource=event.cached?{...event.meta,cache:'hub'}:event.meta;quoteFailure='';if(event.meta.feedType==='push'&&!event.cached)streamState='live';
      if(!isBinPerpSymbol(event.symbol)){liveMeta=event.meta;paintQuoteOnLastBar(event.quote);}
      renderHeader();
    }
    if(secondaryMatch&&believableQuote(event.quote)&&(!secondaryPayload.quote?.timestamp||event.quote.timestamp>=secondaryPayload.quote.timestamp)){
      secondaryPayload.quote=event.quote;
      if(!isBinPerpSymbol(event.symbol))paintQuoteOnSecondaryLastBar(event.quote);
      renderSecondaryHeader();
    }
    patchWatchlistQuote(event.symbol);return;
  }
  if(event.type==='candle'&&secondaryChart&&secondaryPayload&&!replay&&event.symbol===activeSecondarySymbol()&&event.interval===state.secondaryInterval){
    const last=secondaryChart.getDataList().at(-1);
    if(last&&event.candle.timestamp>=last.timestamp){
      const nextBar={...event.candle,sourceTime:event.meta.sourceTime,receivedAt:Date.now()};
      secondaryChart.updateData(nextBar);
      if(Array.isArray(secondaryPayload.candles)&&secondaryPayload.candles.length){
        const prevTail=secondaryPayload.candles.at(-1);
        if(prevTail?.timestamp===nextBar.timestamp)secondaryPayload.candles[secondaryPayload.candles.length-1]=nextBar;
        else secondaryPayload.candles.push(nextBar);
      }
      secondaryPayload.meta={...secondaryPayload.meta,...event.meta,cache:event.meta.cache};
      repairSkippedPeriod(event,last,secondaryPayload);
      renderSecondaryHeader();
      renderChartTime();
    }
  }
  if(event.type==='candle'&&payload&&!replay&&event.symbol===state.symbol&&event.interval===state.interval){
    const last=allCandles.at(-1),bar={...event.candle,sourceTime:event.meta.sourceTime,receivedAt:Date.now()};if(!last||bar.timestamp<last.timestamp)return;
    repairSkippedPeriod(event,last,payload);
    if(bar.timestamp===last.timestamp)allCandles[allCandles.length-1]=bar;else allCandles.push(bar);
    chart.updateData(bar);liveMeta=event.meta;candleFailure='';streamState='live';renderHeader();agentPanel?.marketChanged();
  }
}
function repairSkippedPeriod(event,last,value){
  if(!isBinPerpSymbol(event.symbol)||event.candle.timestamp-last.timestamp<=INTERVAL_MS[event.interval])return;
  value.meta.historyGap=true;
  if(!gapRepair)gapRepair=refreshCurrent().finally(()=>{gapRepair=null;});
}
function updateLiveStatus(event){
  if(event.symbol===state.symbol&&event.status==='error'&&(cryptoVenueInstrument(event.symbol)||isBinPerpSymbol(event.symbol))){
    if(event.interval===state.interval)candleFailure=event.message;
    else if(!event.interval)quoteFailure=event.message;
    if(candleFailure&&quoteFailure)checkPrimaryMarket(null);
    if(payload&&!replay)renderHeader();
  }
  if(event.status==='note')return;
  if(event.provider==='connection'||event.provider==='binance-ws'&&/^[A-Z0-9]+(?:USDT|USDC|FDUSD)$/.test(state.symbol)||
     event.provider==='binance-perp-ws'&&isBinPerpSymbol(state.symbol)||event.provider==='tqsdk'&&state.symbol.startsWith('TQ:')){
    const previous=streamState;streamState=event.status;
    if((event.status==='live'||event.status==='connected')&&['reconnecting','stale'].includes(previous)&&payload&&!gapRepair){gapRepair=refreshCurrent().finally(()=>{gapRepair=null;});}
    if(payload&&!replay)renderHeader();
  }
}
function captureWorkspaceSettings(){return {fields:workspaceSettings(state),preferences:storageSettings(settingsStorage)};}
function loadSyncedPreferences(preferences){
  for(const key of SYNCED_STORAGE_KEYS){const value=preferences[key];if(value==null)settingsStorage.removeItem(key);else settingsStorage.setItem(key,value);}
  Object.assign(drawingFavorites,readDrawingFavorites(settingsStorage));
  drawingColors=readDrawingColors(settingsStorage);
  Object.assign(chartPreferences,loadChartPreferences(settingsStorage));
  for(const key of Object.keys(toolChoices))delete toolChoices[key];
  try{Object.assign(toolChoices,JSON.parse(settingsStorage.getItem('shanhai-drawing-tools')||'{}'));}catch{}
  keepDrawing=settingsStorage.getItem('shanhai-keep-drawing')==='1';
  drawingsHidden=settingsStorage.getItem('shanhai-hide-drawings')==='1';
  shortcutOverrides=loadShortcutOverrides(settingsStorage);
  magnet=storedChoice('shanhai-magnet',['normal','weak_magnet','strong_magnet'],'normal');
  marketFilter=settingsStorage.getItem('shanhai-market-filter')||'all';
  activeTab=storedChoice('shanhai-active-tab',connection?.features?.domesticFutures?['backtest','pine','data','collab','accounts','lab','integrations']:['backtest','pine','data','collab','lab','integrations'],'backtest');
}
function applyWorkspaceSettings(next){
  if(!next.initialized)return;
  const before=workspaceSettings(state),beforePrefs=storageSettings(settingsStorage),prevAdjust=currentAdjustMode(),wasHidden=drawingsHidden,wasMagnet=magnet,previousTab=activeTab,previousFilter=marketFilter,priorApplying=sharedApplying;
  sharedApplying=true;
  try{
    Object.assign(state,structuredClone(next.fields));loadSyncedPreferences(next.preferences);
    const preferenceChanged=key=>beforePrefs[key]!==next.preferences[key];
    if(before.theme!==state.theme)applyTheme();
    if(preferenceChanged('shanhai-chart-preferences')){
      for(const target of [chart,secondaryChart])if(target){styleChart(target);resetPriceScale(target);}
      syncAdjustButton();
      renderChartTime();
      if(prevAdjust!==currentAdjustMode()&&!replay){
        void loadSymbol();
        if(state.dual&&state.secondarySymbol)void loadSecondary();
      }
    }
    if(before.dual!==state.dual){const dual=state.dual;if(replay)exitReplay(false);state.dual=before.dual;toggleLayout();state.dual=dual;}
    else if(state.dual&&(before.secondaryInterval!==state.secondaryInterval||before.secondarySymbol!==state.secondarySymbol)){
      if(before.secondarySymbol!==state.secondarySymbol)secondaryPayload=null;
      Object.assign(secondaryHeaderCache,{symbol:'',linked:null,interval:'',watermark:''});
      if($('#secondary-interval'))$('#secondary-interval').value=state.secondaryInterval;
      renderSecondaryHeader();renderWatchlist();loadSecondary();
    }
    if(wasHidden!==drawingsHidden){
      for(const id of drawingIds)chart.overrideOverlay({id,visible:!drawingsHidden&&drawingVisibility.get(id)!==false});
      if(state.dual&&secondaryChart&&secondaryPayload)restoreSecondaryDrawings();
      if(drawingsHidden)hideSelection();
    }
    if(wasMagnet!==magnet)applyMagnetToDrawings();
    renderDrawingTools();applyDrawingPanelPosition();applyLayoutChrome();refreshPanelLayout(true);
    if(!sameSetting(before.watchlist,state.watchlist)){
      workspaceWatchlistBase=[...state.watchlist];backupWatchlist();renderWatchlist();refreshWatchlist();
    }
    if(!sameSetting(before.indicators,state.indicators)||!sameSetting(before.indicatorParams,state.indicatorParams)){
      if(Array.isArray(state.indicators))state.indicators=state.indicators.filter(name=>supportedIndicators.includes(name));
      if(!state.indicatorParams||typeof state.indicatorParams!=='object'||Array.isArray(state.indicatorParams))state.indicatorParams=structuredClone(defaults.indicatorParams);
      syncIndicators();
      for(const name of state.indicators){
        if(subPanes.has(name)&&state.indicatorParams[name])chart?.overrideIndicator({name,calcParams:state.indicatorParams[name]},subPanes.get(name));
      }
      refreshIndicatorsModal();
    }
    if(previousFilter!==marketFilter){$$('[data-market]').forEach(button=>{button.classList.toggle('selected',button.dataset.market===marketFilter);button.setAttribute('aria-pressed',String(button.dataset.market===marketFilter));});renderWatchlist();}
    if(!sameSetting(before.alerts,state.alerts)||before.alertLogClearedAt!==state.alertLogClearedAt){syncAlertLines();refreshAlertsForEvent();}
    if(!sameSetting(before.imports,state.imports)){
      for(const [symbol,value] of Object.entries(state.imports||{}))if(!catalog.some(item=>item.symbol===symbol))catalog.push({symbol,name:value.meta?.name||symbol,market:'local',exchange:'LOCAL'});
      if(state.imports[state.symbol])loadSymbol();
    }
    if(previousTab!==activeTab||(!sameSetting(before.backtestOptions,state.backtestOptions)&&activeTab==='backtest'))renderPanel();
    if($('#auto-refresh'))$('#auto-refresh').checked=state.autoRefresh;
    connectMarket();if(payload)renderHeader();renderWorkspaceSyncStatus();
  }finally{sharedApplying=priorApplying;}
}
function workspaceSyncControls(){
  return `<section class="modal-section workspace-sync-settings"><h3>多端双向同步</h3><p id="workspace-sync-status" class="search-hint" role="status"></p><button type="button" class="secondary" id="adopt-workspace-settings">首次从此终端导入配置（请在 MacBook 上操作）</button></section>`;
}
function openWorkspaceSync(){
  closeChartMenu();
  openModal('多端同步',`${workspaceSyncControls()}<p class="search-hint">首次从 MacBook 导入现有配置。启用后，三个终端平等：任意终端修改颜色、收藏图标、自选或设置，都会自动同步到其余终端。同一项以最后保存的修改为准。</p><button type="button" class="secondary" id="open-general-chart-settings">打开图表设置</button>`);
  bindWorkspaceSyncControl();$('#open-general-chart-settings').onclick=openChartSettings;
}
function renderWorkspaceSyncStatus(){
  const host=$('#workspace-sync-status'),entry=$('#workspace-sync-button');
  if(!workspaceSync){if(host)host.textContent='正在读取同步状态…';return;}
  const sync=workspaceSync;
  const message=!sync.base?.initialized?'首次请在 MacBook 的映射终端导入现有配置；启用后所有终端均可修改和同步。':`双向同步 · ${sync.status==='connected'?'已同步':sync.status==='saving'?'正在同步':sync.status==='reconnecting'?'断线重连中':sync.status} · r${sync.base.revision} · 任意终端可修改，同一项以最后保存为准`;
  if(host)host.textContent=message;
  if(entry){entry.dataset.syncState=sync.base?.initialized?sync.status:'uninitialized';entry.title=message;}
  const button=$('#adopt-workspace-settings');if(button){button.disabled=connection?.role!=='owner'||sync.base?.initialized;button.textContent=sync.base?.initialized?'双向同步已启用':'首次从此终端导入配置（请在 MacBook 上操作）';}
}
function bindWorkspaceSyncControl(){
  renderWorkspaceSyncStatus();const button=$('#adopt-workspace-settings');if(!button)return;
  button.disabled=!workspaceSync||connection?.role!=='owner'||workspaceSync.base?.initialized;
  button.onclick=async()=>{
    button.disabled=true;
    try{await collaboration?.flush();await workspaceSync.adopt('MacBook');toast('已导入 MacBook 当前配置，之后任意终端的修改都会双向同步。');}
    catch(error){toast(`初始化同步失败：${error.message}`);}
    finally{button.disabled=connection?.role!=='owner';renderWorkspaceSyncStatus();}
  };
}
function chartOwnedState(raw){
  if(!raw||typeof raw!=='object')return {};
  const out={};
  for(const key of [...CHART_FIELDS,'drawings','notes']){
    if(raw[key]!==undefined)out[key]=structuredClone(raw[key]);
  }
  return out;
}
function applySharedChart(next){
  const owned=chartOwnedState(next);
  const changedView=(owned.symbol!==undefined&&owned.symbol!==state.symbol)||(owned.interval!==undefined&&owned.interval!==state.interval),oldCode=state.pineCode;
  sharedApplying=true;
  try{
    if(changedView){exitReplay(false);stopPine();restoringDrawings=true;try{chart.removeOverlay({groupId:'user-drawings'});drawingIds.clear();currentTool='';}finally{restoringDrawings=false;}renderDrawingTools();}
    Object.assign(state,owned);if($('#chart-type'))$('#chart-type').value=state.chartType;
    drawingHistory.observe(state.symbol,drawingSnapshot());
    styleChart(chart);
    if(changedView)loadSymbol();else if(payload)restoreDrawings();
    if(oldCode!==state.pineCode&&$('#pine-code'))$('#pine-code').value=state.pineCode;
    if(activeTab==='collab')renderCollaborationStatus();
  }finally{sharedApplying=false;}
}
function drawSharedNotes(){
  if(!chart)return;chart.removeOverlay({groupId:'shared-notes'});
  for(const note of Object.values(state.notes||{}))if(note.symbol===state.symbol&&note.interval===state.interval&&Number.isFinite(note.timestamp)&&Number.isFinite(note.price))chart.createOverlay({id:`note-${note.id}`,name:'simpleAnnotation',groupId:'shared-notes',lock:true,points:[{timestamp:note.timestamp,value:note.price}],extendData:note.text.slice(0,90)});
}
function collaborationChanged(client){
  const pending=client.canEdit?diffChartStates(client.base.state,chartStateFromWorkspace(state)):[];
  if(client.canEdit&&(pending.length||client.conflicts.length))settingsStorage.setItem('shanhai-chart-draft',JSON.stringify({base:client.base,local:chartStateFromWorkspace(state),conflicts:client.conflicts}));else settingsStorage.removeItem('shanhai-chart-draft');
  const collabLabel=client.conflicts.length?'协作，有冲突':client.saving?'协作，正在保存':`协作，修订 ${client.base.revision}`;
  $('#collab-button').innerHTML=icon('users');$('#collab-button').title=collabLabel;$('#collab-button').setAttribute('aria-label',collabLabel);
  $('#collab-button').classList.toggle('has-conflict',Boolean(client.conflicts.length));
  if(activeTab==='collab')renderCollaborationStatus();
}
async function importWorkspace(next){
  if(connection?.role==='reader')throw new Error('导入共享图表需要编辑凭据。');
  let current=await api('/api/chart?room=main');const operations=diffChartStates(current.state,chartStateFromWorkspace(next));
  for(let index=0;index<operations.length;index+=100)current=await api('/api/chart/operations?room=main',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({baseRevision:current.revision,batchId:newId(),actor,operations:operations.slice(index,index+100)})});
  if(workspaceSync?.base?.initialized){Object.assign(state,workspaceSettings(next));await workspaceSync.flush();}
  else if(connection.local)await api('/api/state',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({...next,watchlistBase:workspaceWatchlistBase})});else settingsStorage.setItem('shanhai-workspace',JSON.stringify(next));
  writeWatchlistBackup(settingsStorage,next.watchlist);
  settingsStorage.removeItem('shanhai-chart-draft');location.reload();
}
function renderCollaboration(){
  const readonly=connection?.role==='reader';
  $('#panel-content').innerHTML=`<div class="collab-layout"><div><div id="collab-state"></div><form id="actor-form" class="collab-actor"><label>编辑者名称<input id="actor-name" aria-label="编辑者名称" maxlength="80" value="${esc(actor.name)}"></label><button class="secondary">更新名称</button>${connection?.local?'<button type="button" class="quiet" id="show-access">局域网连接凭据</button>':readonly?'<button type="button" class="quiet" id="switch-access">切换编辑凭据</button>':''}</form><form id="note-form"><label class="note-label">添加共享批注<textarea name="text" aria-label="共享批注内容" maxlength="2000" placeholder="记录观察、价位或让 Agent 参考的假设…" required ${readonly?'disabled':''}></textarea></label><div class="note-actions"><label><input type="checkbox" name="anchor" checked> 锚定当前最新 K 线与价格</label><button class="primary" ${readonly?'disabled':''}>发布批注</button></div></form><div id="shared-note-list"></div></div><div class="collab-guide"><h3>人和 Agent 共用一张图</h3><p>共享标的、周期、指标、画线、Pine 源码与批注。每次修改带版本号；发生冲突时保留你的草稿，等待合并。</p><p>局域网：${connection?.mode==='lan'?'已启用':'未开启；请使用局域网启动器'}</p>${(connection?.urls||[]).map(url=>`<p class="lan-url">${esc(url)}</p>`).join('')}<p>MCP 地址为上方主机地址加 <code>/mcp</code>。Agent 通过 Bearer 凭据接入，可读取行情、计算指标和运行基础回测；编辑凭据还可提交画线与批注。</p><div id="agent-research"></div><h3>最近修改</h3><div id="chart-history">读取中…</div></div></div>`;
  $('#actor-form').onsubmit=event=>{event.preventDefault();actor.name=$('#actor-name').value.trim()||'图表研究者';settingsStorage.setItem('shanhai-actor-name',actor.name);toast('编辑者名称已更新。');};
  $('#note-form').onsubmit=event=>{event.preventDefault();if(readonly)return;const values=new FormData(event.target),last=allCandles.at(-1),note={id:newId(),symbol:state.symbol,interval:state.interval,text:String(values.get('text')).trim()};if(!note.text)return;if(values.has('anchor')&&last){note.timestamp=last.timestamp;note.price=payload?.quote.price||last.close;}state.notes[note.id]=note;event.target.reset();drawSharedNotes();scheduleSave();renderCollaborationStatus();};
  if($('#show-access'))$('#show-access').onclick=showAccess;
  if($('#switch-access'))$('#switch-access').onclick=()=>openModal('切换连接凭据',`<p class="search-hint">当前会话是只读。清除此浏览器保存的登录会话后，输入主机提供的编辑凭据重新连接；编辑后即可创建警报与修改共享图表。</p><form id="switch-login"><label class="note-label">连接凭据<input id="switch-token" type="password" autocomplete="off" required></label><p id="switch-error" class="inline-error"></p><button class="primary">切换凭据</button></form>`);
  if($('#switch-login'))$('#switch-login').onsubmit=async event=>{event.preventDefault();try{await api('/api/session',{method:'DELETE'});await api('/api/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:$('#switch-token').value.trim()})});$('#modal').close();location.reload();}catch(error){$('#switch-error').textContent=error.message;}};
  mountAgentResearch({container:$('#agent-research'),api,context:{symbol:state.symbol,interval:state.interval,ready:Boolean(payload),backtestOptions:structuredClone(state.backtestOptions)},canEdit:!readonly,esc,toast,download,publish:note=>{const id=newId();state.notes[id]={id,...note};drawSharedNotes();scheduleSave();renderCollaborationStatus();}});
  renderCollaborationStatus();
}
function renderCollaborationStatus(){
  if(!$('#collab-state')||!collaboration)return;
  const c=collaboration,pending=c.canEdit?diffChartStates(c.base.state,chartStateFromWorkspace(state)).length:0;
  $('#collab-state').innerHTML=`<h3>共享图表 <span class="revision">r${c.base.revision}</span></h3><p class="search-hint">${connection.role==='reader'?'只读访问':connection.local?'主机编辑者':'局域网编辑者'} · ${esc(c.status==='connected'?'已连接':c.status==='reconnecting'?'重连中':c.status)} · ${c.saving?'正在保存':pending?`${pending} 项草稿修改`:'修改已同步'}</p>${c.conflicts.length?`<div class="conflict-box"><strong>检测到同时修改，草稿已保留</strong><p>${c.conflicts.map(esc).join('、')}</p><button class="secondary" id="use-remote">采用共享版本</button><button class="primary" id="keep-local">保留我的修改并提交</button></div>`:''}`;
  if($('#use-remote'))$('#use-remote').onclick=()=>collaboration.resolve('remote');if($('#keep-local'))$('#keep-local').onclick=()=>collaboration.resolve('local');
  const notes=Object.values(state.notes||{}).filter(n=>n.symbol===state.symbol&&n.interval===state.interval).sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0));
  $('#shared-note-list').innerHTML=notes.map(n=>`<article class="shared-note"><div><strong>${esc(n.author?.name||actor.name)}</strong><span>${esc(n.author?.kind==='agent'?'Agent':'人')} · ${esc(n.price?fmt(n.price):'自由批注')}</span>${connection.role!=='reader'?`<button class="quiet" data-remove-note="${esc(n.id)}">删除</button>`:''}</div><p>${esc(n.text)}</p></article>`).join('')||'<p class="search-hint">当前标的和周期暂无批注。</p>';
  $$('[data-remove-note]').forEach(button=>button.onclick=()=>{delete state.notes[button.dataset.removeNote];drawSharedNotes();scheduleSave();renderCollaborationStatus();});
  const revision=c.base.revision;api(`/api/chart/history?room=main&after=${Math.max(0,revision-15)}&limit=15`).then(value=>{if(!$('#chart-history')||collaboration.base.revision!==revision)return;$('#chart-history').innerHTML=value.changes.slice().reverse().map(change=>`<div class="history-row"><b>r${change.revision}</b><span>${esc(change.actor.name)} · ${change.actor.kind==='agent'?'Agent':'人'}</span><small>${change.operations.length} 项 · ${esc(date(change.at))}</small></div>`).join('')||'<p class="search-hint">尚无共享修改。</p>';}).catch(()=>{if($('#chart-history'))$('#chart-history').textContent='修改记录暂不可用。';});
}
async function showAccess(){
  try{const value=await api('/api/access');openModal('局域网与 Agent 连接',`<p class="search-hint">${value.mode==='lan'?'同一局域网的设备可访问下列地址。':'当前仅监听本机；使用局域网启动器后可供其他电脑连接。'}</p>${value.urls.map(url=>`<p class="lan-url">${esc(url)} · MCP: ${esc(url)}/mcp</p>`).join('')}<p>只读凭据用于查询行情和图表；编辑凭据允许修改共享图表。</p>${['reader','editor'].map(role=>`<div class="access-row"><label>${role==='reader'?'只读':'编辑'}凭据<input type="password" id="token-${role}" readonly autocomplete="off"></label><button class="secondary" data-copy-token="${role}">复制</button></div>`).join('')}<p class="search-hint">凭据仅在本机此处展示，不写入分享链接。其他电脑打开界面后输入凭据即可。</p>`);for(const role of ['reader','editor'])$(`#token-${role}`).value=value.credentials[role];$$('[data-copy-token]').forEach(button=>button.onclick=async()=>{const role=button.dataset.copyToken;try{await navigator.clipboard.writeText(value.credentials[role]);toast('连接凭据已复制。');}catch{const input=$(`#token-${role}`);input.type='text';input.select();toast('请复制选中的连接凭据。');}});}catch(error){toast(error.message);}
}
function showLogin(){
  $('#chart-message').classList.add('hidden');openModal('连接图桥局域网工作区',`<p class="search-hint">向主机上的研究者获取只读或编辑凭据。无需行情平台账户。</p><form id="lan-login"><label class="note-label">连接凭据<input id="lan-token" type="password" autocomplete="off" required></label><p id="login-error" class="inline-error"></p><button class="primary">连接工作区</button></form>`);
  $('#lan-login').onsubmit=async event=>{event.preventDefault();try{await api('/api/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:$('#lan-token').value.trim()})});$('#modal').close();await boot();}catch(error){$('#login-error').textContent=error.message;}};
}
function openResearch(){
  openModal('REA 调查与本地实现',`<div class="research-title"><span class="research-status">0.4 · 本机验证</span></div><div class="modal-section"><h3>REA 的作用</h3><p><a href="https://github.com/morluto/rea" target="_blank" rel="noreferrer">morluto/rea</a> 是分析工具，提供浏览器观察、脚本与二进制分析能力。本项目用它调查公开页面；图表、行情和计算模块由独立开源组件实现。</p><p>Pine Script 在 TradingView 服务器运行。网页观察无法恢复没有下发的闭源指标，也不能证明本地实现与完整 TradingView 等价。</p></div><div class="modal-section"><h3>当前已经实现</h3><ul class="progress-list"><li><span>01</span>多市场真实 OHLCV、自选搜索、来源与延迟说明、下载缓存</li><li><span>02</span>多周期、技术指标、趋势线/水平线/斐波那契、保存布局</li><li><span>03</span>双图对照、历史逐根回放、价格提醒、CSV 导入导出</li><li><span>04</span>原生 Pine v5/v6 常见指标与实验策略、独立工作线程执行</li><li><span>05</span>EMA / RSI / 买入持有回测、下一开盘成交、费用/滑点与交易记录</li><li><span>06</span>局域网人 / Agent 协作、指标与基础回测接口、带来源的共享批注</li></ul></div><div class="modal-section"><h3>尚未达到完整 TradingView 的部分</h3><ul><li>全市场交易所级实时行情、完整交易日历与长期历史</li><li>完整 Pine 兼容、动态/低周期 request 请求、复杂绘图与全部策略撮合规则（目前支持独立标的与 Binance 更高周期）</li><li>长期无人值守云端提醒、券商下单与账户同步</li><li>交易日历、合约乘数、换月、整手/卖空限制与换汇</li></ul></div><div class="modal-section"><h3>组件与许可</h3><p><a href="https://github.com/klinecharts/KLineChart" target="_blank" rel="noreferrer">KLineCharts 9.8.12</a> · Apache-2.0<br><a href="https://github.com/LuxAlgo/PineTS" target="_blank" rel="noreferrer">PineTS 0.11.1</a> · AGPL-3.0-only<br><a href="https://github.com/morluto/rea" target="_blank" rel="noreferrer">REA 6.5.0</a> · MIT</p></div>`);
}
function canPageHistory(candles,data){
  return canLoadOlder(candles,{imported:Boolean(state.imports[state.symbol]),historyIncomplete:data?.meta?.historyIncomplete});
}
function refreshChartData(target,candles,key){
  const previous=target.getDataList();
  if(canUpdateChartTail(previous,candles)){
    for(const bar of candles.slice(previous.length-1))target.updateData(bar);
  }else{
    chartLayout.suspend(target);
    target.applyNewData(candles.slice(),canPageHistory(candles,target===secondaryChart?secondaryPayload:payload));
    chartLayout.restore(target,key);
  }
}
async function refreshCurrent(){
  if(!payload){
    if($('#chart-area').getAttribute('aria-busy')!=='true')await loadSymbol({refresh:true});
    return;
  }
  const id=loadingId,symbol=state.symbol,interval=state.interval,startedAt=Date.now();
  try{
    const value=await api(`/api/candles?${new URLSearchParams({symbol,interval,limit:String(INITIAL_BARS),refresh:'1'})}`);if(id!==loadingId||replay)return;
    const oldQuote=payload.quote;
    allCandles=mergeChartSnapshot(allCandles,value,startedAt);
    if(isBinPerpSymbol(symbol))Object.assign(value.meta,binPerpCoverage(allCandles,interval));
    // 两边都可能是失真报价（未来时间戳）；只在可信时才参与"谁新用谁"。
    const keepOld=believableQuote(oldQuote) && (!believableQuote(value.quote) || oldQuote.timestamp>value.quote.timestamp ||
      (!oldQuote.fallback && (oldQuote.timestamp===value.quote.timestamp ||
        (isBinPerpSymbol(symbol) && value.quote.fallback && Date.now()-oldQuote.timestamp<60000))));
    payload={...value,candles:allCandles,quote:keepOld?oldQuote:value.quote};
    payload.quote=believableQuote(payload.quote)?payload.quote:(believableQuote(oldQuote)?oldQuote:{...value.quote,timestamp:allCandles.at(-1)?.timestamp});
    if(payload.quote!==oldQuote){quoteSource=snapshotQuoteSource(value);quoteFailure='';}
    candleFailure='';
    if(believableQuote(payload.quote))quotes.set(symbol,payload.quote);else quotes.delete(symbol);
    refreshChartData(chart,allCandles,`main:${symbol}|${interval}`);
    agentPanel?.marketChanged();
    checkPrimaryMarket(value);
    renderHeader();renderWatchlist();if(activeTab==='data')renderData();
  }catch(error){if(id===loadingId){candleFailure=error.message;checkPrimaryMarket(null);if(payload)renderHeader();}}
  finally{if(id===loadingId && state.dual && !replay)void loadSecondary({refresh:true});}
}
const layoutModules=[['chart','shanhai-hide-chart','chart-collapsed'],['watchlist','shanhai-hide-watchlist','watchlist-collapsed'],['research','shanhai-hide-research','research-collapsed'],['range','shanhai-hide-range','range-collapsed']];
async function applyImportedConfig(result){
  state.watchlist=result.watchlist;
  if(result.indicators?.length)for(const name of result.indicators)if(!state.indicators.includes(name))state.indicators.push(name);
  if(result.indicatorParams)state.indicatorParams={...state.indicatorParams,...result.indicatorParams};
  if(result.chartType){state.chartType=result.chartType;$('#chart-type').value=state.chartType;if(chart)styleChart(chart);}
  const intervalChanged=result.interval&&result.interval!==state.interval;
  const symbolChanged=result.symbol&&result.symbol!==state.symbol;
  if(intervalChanged)state.interval=result.interval;
  syncIndicators();renderWatchlist();scheduleSave();
  if(symbolChanged)await selectSymbol(result.symbol);
  else if(intervalChanged)await loadSymbol();
  else scheduleSave();
  const ignored=result.ignored.length?`未导入：${result.ignored.slice(0,8).join('、')}`:'';
  toast(`已合并 ${result.added.length} 个自选。${ignored}`);
}
async function importConfigFile(file){
  try{
    if(file.size>1024*1024)throw new Error('配置文件不能超过 1 MB。');
    await applyImportedConfig(importTradingViewConfig(await file.text(),{watchlist:state.watchlist,supportedIndicators,catalog}));
  }catch(error){toast(`导入失败：${error.message}`);}
}
function selectedTradingViewWatchlist(){
  if(tradingViewWatchlist==='charts'&&tradingViewLibrary.charts.length)return {name:'图表',charts:tradingViewLibrary.charts};
  return tradingViewLibrary.lists.find(list=>`list:${list.id}`===tradingViewWatchlist);
}
function watchlistQuoteSymbols(){
  const source=selectedTradingViewWatchlist();
  const symbols=source?.charts?source.charts.map(layout=>layout.symbol):source?source.sections.flatMap(section=>section.symbols):state.watchlist;
  return [...new Set(symbols.filter(enabledSymbol))];
}
function closeWatchlistPicker(){
  $('#market-filters').classList.remove('is-open');
  $('#watchlist-market-button').setAttribute('aria-expanded','false');
}
function chooseTradingViewWatchlist(value){
  closeWatchlistPicker();
  tradingViewWatchlist=value;
  if(value)settingsStorage.setItem('chartbridge-tradingview-watchlist',value);
  else settingsStorage.removeItem('chartbridge-tradingview-watchlist');
  renderWatchlist();connectMarket();void refreshWatchlist();
}
function renderTradingViewWatchlistChoices(){
  const group=$('#tradingview-watchlists'),host=$('#tradingview-watchlist-options');
  group.classList.toggle('hidden',!connection.local&&!tradingViewLibrary.lists.length&&!tradingViewLibrary.charts.length);
  const choices=tradingViewLibrary.lists.map(list=>[`list:${list.id}`,list.name]);
  if(tradingViewLibrary.charts.length)choices.push(['charts','图表']);
  host.replaceChildren(...choices.map(([key,name])=>{
    const button=document.createElement('button');button.type='button';button.dataset.tvWatchlist=key;
    button.textContent=name;button.title=name;
    button.onclick=()=>{chooseTradingViewWatchlist(key);$('#watchlist-market-button').focus();};
    return button;
  }));
  $('#import-tv-files').classList.toggle('hidden',!connection.local);
}
function rememberTradingViewChart(id){
  tradingViewChartId=id;
  if(id)settingsStorage.setItem('chartbridge-tradingview-chart',id);
  else settingsStorage.removeItem('chartbridge-tradingview-chart');
}
async function openTradingViewChart(symbol,layout){
  const nextId=layout?.id||null,changedLayout=nextId!==tradingViewChartId;
  const interval=Object.hasOwn(INTERVAL_MS,layout?.interval)?layout.interval:state.interval;
  const chartType=['candle_solid','candle_hollow','ohlc','line','area'].includes(layout?.chartType)?layout.chartType:state.chartType;
  const sameView=symbol===state.symbol&&interval===state.interval;
  if(changedLayout&&sameView){serializeDrawings();cancelDrawing();exitReplay();}
  rememberTradingViewChart(nextId);
  await selectSymbol(symbol,{addToWatchlist:false,interval,chartType,keepTradingViewLayout:true});
  if(changedLayout&&sameView&&state.symbol===symbol&&payload)restoreDrawings();
  renderWatchlist();
}
function tradingViewFilePicker(){
  closeWatchlistPicker();$('#tv-library-files').click();
}
function showTradingViewImportDetails({message,details=[],allowFiles=false}){
  openModal('TradingView 导入结果',`<p>${esc(message)}</p>${details.length?`<ul class="tradingview-import-details">${details.map(detail=>`<li>${esc(detail)}</li>`).join('')}</ul>`:''}${allowFiles?'<div class="modal-section"><button type="button" class="secondary" id="tv-import-retry-files">选择 TradingView 文件</button></div>':''}`);
  $('#tv-import-retry-files')?.addEventListener('click',tradingViewFilePicker);
}
async function importLocalTradingView(files){
  if(tradingViewImporting)return;
  tradingViewImporting=true;
  const controls=[$('#import-local-tv'),$('#import-watchlist-tv'),$('#import-tv-files'),$('#tv-import-retry-files')].filter(Boolean);
  for(const button of controls){button.disabled=true;button.setAttribute('aria-busy','true');}
  try{
    const limit=4*1024*1024;
    if(files&&files.reduce((bytes,file)=>bytes+file.size,0)>limit)throw new Error('文件合计超过 4 MB，请分批导入。');
    const request=files?{files:await Promise.all(files.map(async file=>({name:file.name,text:await file.text()})))}:{};
    const body=JSON.stringify(request);
    if(new TextEncoder().encode(body).length>limit)throw new Error('导入请求超过 4 MB，请分批导入。');
    const result=await api('/api/tv-local/import',{method:'POST',headers:{'Content-Type':'application/json'},body});
    tradingViewLibrary=result.library;
    renderTradingViewWatchlistChoices();
    const firstList=tradingViewLibrary.lists[0];
    const selection=selectedTradingViewWatchlist()?tradingViewWatchlist:firstList?`list:${firstList.id}`:tradingViewLibrary.charts.length?'charts':null;
    setModule('watchlist',true);hideAlertsWidget();chooseTradingViewWatchlist(selection);
    if(result.chartSnapshot)collaboration?.receive(result.chartSnapshot);
    else await collaboration?.refresh();
    if(payload)restoreDrawings();
    const {lists,charts,drawings}=result.imported;
    const message=`TradingView 已导入 ${lists} 个列表、${charts} 个图表、${drawings} 个标注。`;
    const details=[...(result.warnings||[]),...(result.skippedDrawings||[]).map(({type,count})=>`${type} 标注未恢复，共 ${count} 个。`)];
    if(details.length)showTradingViewImportDetails({message,details,allowFiles:!files?.length});
    else{if($('#tv-import-retry-files'))closeModal();toast(message);}
  }catch(error){showTradingViewImportDetails({message:`导入失败。${error.message}`,allowFiles:true});}
  finally{
    tradingViewImporting=false;
    for(const button of controls){button.disabled=false;button.removeAttribute('aria-busy');}
  }
}
function applyLayoutChrome(){
  const drawer=$('#watchlist-panel');
  const hidden=Object.fromEntries(layoutModules.map(([name,key])=>[name,settingsStorage.getItem(key)==='1']));
  const mobile=matchMedia('(max-width:800px)').matches;
  if(mobile&&!document.body.classList.contains('watchlist-mobile-open'))hidden.watchlist=true;
  const closing=mobile&&hidden.watchlist&&document.body.classList.contains('watchlist-visible');
  drawer.inert=hidden.watchlist;
  if(closing||!hidden.watchlist)drawer.classList.toggle('leaving',closing);
  for(const [name,,className] of layoutModules)document.body.classList.toggle(className,hidden[name]);
  document.body.classList.toggle('watchlist-visible',!hidden.watchlist);
  if(closing){
    const exit=drawer.getAnimations().find(animation=>animation.animationName==='ui-drawer-out');
    const finish=()=>drawer.classList.remove('leaving');
    if(exit)exit.finished.then(finish,()=>{if(!drawer.getAnimations().some(a=>a.animationName==='ui-drawer-out'))finish();});
    else finish();
  }
  for(const [id,name,label,glyph] of [['toggle-research','research','研究面板','panel'],['toggle-watchlist','watchlist','自选报价','watchlist']]){
    const button=$(`#${id}`);if(!button)continue;
    button.innerHTML=icon(glyph);
    button.classList.toggle('active',!hidden[name]);
    button.setAttribute('aria-pressed',String(!hidden[name]));
    button.title=`${hidden[name]?'显示':'隐藏'}${label}`;button.setAttribute('aria-label',button.title);
  }
  $$('[data-module]').forEach(input=>{input.checked=!hidden[input.dataset.module];});
  applyResearchBody();syncSidebarButtons();
  requestAnimationFrame(()=>{refreshPanelLayout();invalidatePricePlusGeom();chart?.resize();secondaryChart?.resize();});
}
function setModule(name,visible){
  const key=layoutModules.find(item=>item[0]===name)?.[1];if(!key)return;
  if(name==='watchlist'&&matchMedia('(max-width:800px)').matches)document.body.classList.toggle('watchlist-mobile-open',visible);
  settingsStorage.setItem(key,visible?'0':'1');
  if(name==='research'&&visible)settingsStorage.setItem('shanhai-research-body','1');
  applyLayoutChrome();
}
let drawingPanelDrag=null,armingPanelDrag=false;
function syncDrawingStyleButton(){
  const button=$('#drawing-style-button');if(!button)return;
  const dashed=$('#drawing-line-style')?.value==='dashed';
  button.innerHTML=icon(dashed?'lineDashed':'lineSolid');
  button.title=dashed?'虚线':'实线';button.setAttribute('aria-label',button.title);
}
function drawingPanelBox(){
  const column=document.querySelector('.main-column'),area=$('#chart-area'),bar=$('#drawing-selection');
  if(!column||!area||!bar)return null;
  const pad=6,width=bar.offsetWidth||160,height=bar.offsetHeight||38;
  const bottom=area.getBoundingClientRect().bottom-column.getBoundingClientRect().top;
  return {minX:pad,minY:pad,maxX:Math.max(pad,column.clientWidth-width-pad),maxY:Math.max(pad,bottom-height-pad)};
}
function placeDrawingPanel(position){
  const bar=$('#drawing-selection'),box=drawingPanelBox();if(!bar||!box)return;
  const next=clampBox(position,box);
  bar.style.left=`${next.x}px`;bar.style.top=`${next.y}px`;
  return next;
}
function applyDrawingPanelPosition(){
  if(drawingPanelDrag)return;
  const bar=$('#drawing-selection');
  if(!bar||bar.classList.contains('hidden'))return;
  placeDrawingPanel(readLegendPosition(settingsStorage));
}
function moveDrawingPanel(event){
  const bar=$('#drawing-selection');
  if(!drawingPanelDrag||!bar||event.pointerId!==drawingPanelDrag.pointerId)return;
  if((event.buttons&1)===0){endDrawingPanelDrag(event);return;}
  event.preventDefault();event.stopPropagation();
  placeDrawingPanel({x:drawingPanelDrag.left+event.clientX-drawingPanelDrag.x,y:drawingPanelDrag.top+event.clientY-drawingPanelDrag.y});
}
function endDrawingPanelDrag(event){
  if(event?.type==='lostpointercapture'&&(armingPanelDrag||(event.buttons&1)))return;
  const bar=$('#drawing-selection');
  if(!drawingPanelDrag||(event&&event.pointerId!==drawingPanelDrag.pointerId))return;
  const pointerId=drawingPanelDrag.pointerId;
  drawingPanelDrag=null;
  document.removeEventListener('pointermove',moveDrawingPanel,true);
  document.removeEventListener('pointerup',endDrawingPanelDrag,true);
  document.removeEventListener('pointercancel',endDrawingPanelDrag,true);
  bar?.classList.remove('dragging');
  if(bar)writeLegendPosition(settingsStorage,{x:bar.offsetLeft,y:bar.offsetTop});
  if(pointerId!=null&&bar?.hasPointerCapture?.(pointerId))bar.releasePointerCapture(pointerId);
}
function closeDrawingToolbarMenus(){
  drawingColorControl?.close();
  $('#drawing-more-menu')?.classList.add('hidden');
  $('#drawing-settings-pop')?.classList.add('hidden');
  $('#drawing-more')?.setAttribute('aria-expanded','false');
  $('#drawing-settings')?.setAttribute('aria-expanded','false');
}
function placeToolbarMenu(menu,anchor){
  menu.classList.remove('hidden');
  const rect=anchor.getBoundingClientRect(),width=menu.offsetWidth||160,height=menu.offsetHeight||40;
  menu.style.left=`${Math.max(8,Math.min(rect.left,innerWidth-width-8))}px`;
  menu.style.top=`${rect.bottom+6+height>innerHeight-8?Math.max(8,rect.top-height-6):rect.bottom+6}px`;
}
function openDrawingMore(){
  const menu=$('#drawing-more-menu'),anchor=$('#drawing-more');if(!menu||!anchor)return;
  const open=menu.classList.contains('hidden');
  closeDrawingToolbarMenus();
  if(open){placeToolbarMenu(menu,anchor);anchor.setAttribute('aria-expanded','true');}
}
function openDrawingSettings(){
  const overlay=chart?.getOverlayById(selectedDrawing);if(!overlay)return;
  closeDrawingToolbarMenus();closeChartMenu();
  if(isPosition(overlay.name)){openPositionEditor(overlay.id);return;}
  const snapshot=value=>({name:value.name,points:plainClone(value.points).map(point=>{if(Number.isFinite(point.timestamp))delete point.dataIndex;return point;}),styles:plainClone(value.styles),extendData:plainClone(value.extendData),lock:value.lock});
  const original=snapshot(overlay),key=drawingKey();
  openModal(`${drawingNames[overlay.name]||overlay.name} · 设置`,'<div id="drawing-editor"></div>');
  mountDrawingEditor({container:$('#drawing-editor'),original,recentColors:()=>drawingColors.recent,timezone:chartTimezone(chartPreferences.timezone,payload?.meta.timezone),readonly:connection?.role==='reader',onCancel:()=>closeModal(),onSave:(patch,{colorChanged,widthChanged,lineStyleChanged})=>{
    if(!canEditDrawings())return;
    const current=chart.getOverlayById(overlay.id);
    if(key!==drawingKey()||!current||JSON.stringify(snapshot(current))!==JSON.stringify(original))throw new Error('图形在编辑期间已变化，请关闭窗口并重新打开设置。');
    mutateDrawings(()=>chart.overrideOverlay({id:current.id,...patch}));
    if(colorChanged)drawingColors=rememberDrawingColor(settingsStorage,drawingColors,patch.styles.line.color);
    if(widthChanged)drawingColors=rememberDrawingWidth(settingsStorage,drawingColors,patch.styles.line.size);
    if(lineStyleChanged)drawingColors=rememberDrawingLineStyle(settingsStorage,drawingColors,patch.styles.line.style);
    showSelection(chart.getOverlayById(current.id));closeModal();toast('绘图设置已更新。');
  }});
}
function mountDrawingPanelDrag(){
  const bar=$('#drawing-selection'),column=document.querySelector('.main-column');
  if(!bar||!column||bar.dataset.bound)return;
  if(bar.parentElement!==column)column.prepend(bar);
  bar.dataset.bound='1';
  bar.addEventListener('pointerdown',event=>{
    if(event.button!==0)return;
    if(event.target.closest('input,select,textarea,button,.drawing-floating-menu,[data-drawing-color-control]'))return;
    closeDrawingToolbarMenus();
    event.preventDefault();event.stopPropagation();
    drawingPanelDrag={pointerId:event.pointerId,x:event.clientX,y:event.clientY,left:bar.offsetLeft,top:bar.offsetTop};
    bar.classList.add('dragging');
    document.addEventListener('pointermove',moveDrawingPanel,true);
    document.addEventListener('pointerup',endDrawingPanelDrag,true);
    document.addEventListener('pointercancel',endDrawingPanelDrag,true);
    armingPanelDrag=true;
    try{bar.setPointerCapture(event.pointerId);}catch{}
    armingPanelDrag=false;
  });
  bar.addEventListener('pointermove',moveDrawingPanel);
  bar.addEventListener('pointerup',endDrawingPanelDrag);
  bar.addEventListener('pointercancel',endDrawingPanelDrag);
  bar.addEventListener('lostpointercapture',endDrawingPanelDrag);
  $('#drawing-panel-reset').onclick=event=>{event.stopPropagation();if(drawingPanelDrag)return;settingsStorage.removeItem(DRAWING_PANEL_STORAGE_KEY);placeDrawingPanel({x:6,y:6});};
}
function attachEvents(){
  standby=createStandbyMarket({container:$('#chart-area'),api,init,dispose,theme:()=>state.theme==='light'?'light':'dark',onChange:standbyFooter,
    retryPrimary:async()=>{
      if(!state.autoRefresh||replay){standby.stop();return;}
      if(standbyRetrying||autoBusy)return;
      standbyRetrying=true;
      try{if(payload)await refreshCurrent();else await loadSymbol({refresh:true});}finally{standbyRetrying=false;}
    }});
  $('#market-sources-button').onclick=showMarketSources;
  mountDrawingPanelDrag();
  matchMedia('(max-width:800px)').addEventListener('change',()=>{document.body.classList.remove('watchlist-mobile-open');applyLayoutChrome();});
  for(const [id,glyph] of [['indicators-button','indicators'],['replay-button','replay'],['research-button','book'],['collab-button','users'],['export-workspace','download'],['save-layout','save'],['chart-type-button','candle'],['module-button','panel'],['import-local-tv','download'],['import-watchlist-tv','download'],['import-config','file'],['fit-button','fit'],['refresh-button','refresh'],['replay-prev','stepBack'],['replay-next','step'],['replay-exit','close'],['drawing-delete','trash'],['drawing-edit-text','edit'],['drawing-lock','lock'],['drawing-settings','gear'],['drawing-more','more']])$(`#${id}`).innerHTML=icon(glyph);
  const alertButton=$('#alert-button');if(alertButton)alertButton.innerHTML=`${icon('alert')}<span>警报</span>`;
  $('#drawing-panel-drag').innerHTML=icon('grip');syncDrawingStyleButton();
  $('.picker-search').innerHTML=icon('search');
  for(const [scale,glyph] of [['normal','linear'],['log','log'],['percentage','percent']]){const button=$(`[data-price-scale="${scale}"]`);if(button)button.innerHTML=icon(glyph);}
  $('#layout-button').innerHTML=icon('layout');$('#snapshot-button').innerHTML=icon('camera');$('#add-watchlist').innerHTML=icon('plus');
  for(const [id,glyph] of [['undo-drawing','undo'],['redo-drawing','redo'],['chart-settings-button','settings'],['fullscreen-button','fullscreen']])$(`#${id}`).innerHTML=icon(glyph);
  $('#chart-settings-button').insertAdjacentHTML('beforeend','<span>图表设置</span>');
  $('#undo-drawing').onclick=()=>undoDrawings();$('#redo-drawing').onclick=()=>undoDrawings(true);
  $('#chart-settings-button').onclick=openChartSettings;$('#fullscreen-button').onclick=toggleFullscreen;
  $('#workspace-sync-button').onclick=openWorkspaceSync;
  $$('[data-price-scale]').forEach(button=>button.onclick=()=>applyChartPreferences({scale:button.dataset.priceScale}));
  if($('#adjust-toggle')){
    syncAdjustButton();
    $('#adjust-toggle').onclick=()=>{
      const next=currentAdjustMode()==='forward'?'none':'forward';
      applyChartPreferences({adjust:next});
      toast(next==='forward'?'已开启前复权（自动消除拆股与分红断层）。':'已切换为不复权（原始价格）。');
    };
  }
  $('#chart-type-button').onclick=event=>{const rect=event.currentTarget.getBoundingClientRect();openChartMenu(rect.left,rect.bottom+4,'type');};
  if(!$('#price-plus')){
    const plus=document.createElement('div');plus.id='price-plus';plus.className='price-plus hidden';
    plus.innerHTML=`<span id="price-plus-label" class="price-plus-label"></span><button type="button" id="price-plus-button" aria-label="在此价格添加">${icon('plus')}</button>`;
    $('#chart-area').append(plus);
    plus.addEventListener('contextmenu',event=>{event.preventDefault();event.stopPropagation();});
    $('#price-plus-button').addEventListener('pointerenter',()=>{const y=Number(plus.dataset.clientY);if(Number.isFinite(y))pinPlusCrosshair(y);});
    $('#price-plus-button').onclick=event=>{
      event.preventDefault();event.stopPropagation();
      const y=Number(plus.dataset.clientY);
      if(!Number.isFinite(priceAtClientY(y)))return;
      const rect=event.currentTarget.getBoundingClientRect();
      openChartMenu(rect.left,rect.bottom+4,'plus',y,rect.left);
    };
  }
  $('#chart-area').addEventListener('pointermove',movePricePlus);
  $('#chart-area').addEventListener('pointerleave',hidePricePlus);
  $('#chart-area').addEventListener('wheel',()=>{shiftTapCandidate=false;hidePricePlus();},{passive:true});
  $('#chart-area').addEventListener('contextmenu',event=>{
    event.preventDefault();
    if(event.target.closest?.('#price-plus'))return;
    if(drawingMenuFromOverlay){drawingMenuFromOverlay=false;return;}
    if(pendingDrawing&&isPath(chart?.getOverlayById(pendingDrawing)?.name)){if(!finishActivePath())cancelDrawing();return;}
    hidePricePlus();
    const box=$('#chart')?.getBoundingClientRect();
    const main=chart?.getDom?.('candle_pane','main')?.getBoundingClientRect();
    const onPrice=Boolean(event.target.closest?.('[data-axis="price"]'));
    const inCandle=main&&event.clientX>=main.left&&event.clientX<=main.right&&event.clientY>=main.top&&event.clientY<=main.bottom;
    const onTime=!onPrice&&!inCandle&&box&&event.clientY>box.bottom-24&&event.clientX<box.right-8;
    openChartMenu(event.clientX,event.clientY,onPrice?'price':onTime?'time':'chart');
  });
  document.addEventListener('pointerdown',event=>{shiftTapCandidate=false;if(inlineNotePopover&&!inlineNotePopover.contains(event.target))closeInlineNoteEditor();if(chartContextMenu&&!chartContextMenu.contains(event.target))closeChartMenu();if(!event.target.closest?.('#drawing-more,#drawing-more-menu,#drawing-settings,#drawing-settings-pop,[data-drawing-color-control]'))closeDrawingToolbarMenus();});
  window.addEventListener('wheel',()=>{shiftTapCandidate=false;},{passive:true});
  window.addEventListener('resize',()=>{closeChartMenu();closeInlineNoteEditor();invalidatePricePlusGeom();hidePricePlus();});
  window.addEventListener('blur',()=>{shiftTapCandidate=false;hidePricePlus();flushDrawingNudge();});
  document.addEventListener('fullscreenchange',()=>{const full=Boolean(document.fullscreenElement);$('#fullscreen-button').classList.toggle('active',full);$('#fullscreen-button').title=full?'退出全屏':'图表全屏';$('#fullscreen-button').setAttribute('aria-label',$('#fullscreen-button').title);invalidatePricePlusGeom();chart?.resize();secondaryChart?.resize();});
  $('#hide-research').innerHTML=icon('collapse');$('#hide-watchlist').innerHTML=icon('collapseRight');
  $('#hide-research').onclick=()=>setResearchBody(!$('#research-dock')?.classList.contains('body-open'));
  $('#hide-watchlist').onclick=()=>{setModule('watchlist',false);$('#sidebar-watchlist')?.focus();};
  for(const [name,glyph] of [['watchlist','bookmark'],['alerts','alarm'],['objects','layers']])$(`#sidebar-${name}`).innerHTML=icon(glyph);
  $('#sidebar-watchlist').onclick=()=>{setModule('watchlist',true);hideAlertsWidget();};
  $('#sidebar-alerts').onclick=()=>showAlertsWidget('list');
  $('#sidebar-objects').onclick=openDrawingManager;
  $('#watchlist-market-button').onclick=()=>{const open=$('#market-filters').classList.toggle('is-open');$('#watchlist-market-button').setAttribute('aria-expanded',String(open));};
  document.addEventListener('pointerdown',event=>{if(!event.target.closest('#market-filters,#watchlist-market-button'))closeWatchlistPicker();});
  $('#market-filters').addEventListener('keydown',event=>{if(event.key==='Escape'){closeWatchlistPicker();$('#watchlist-market-button').focus();}});
  $('#related-charts').onclick=()=>showRelatedCharts();
  $('#drawing-transfer').onclick=event=>{event.preventDefault();if(selectedDrawing)showRelatedCharts({quickId:selectedDrawing,anchor:event.currentTarget});};
  $('#symbol-picker').onclick=openSearch;$('#add-watchlist').onclick=openSearch;$('#indicators-button').onclick=openIndicators;$('#alert-button').onclick=openAlerts;
  $('#alerts-tab-list').onclick=()=>showAlertsWidget('list');
  $('#alerts-tab-log').onclick=()=>showAlertsWidget('log');
  $('#alerts-show-watchlist').onclick=()=>hideAlertsWidget();$('#research-button').onclick=openResearch;$('#collab-button').onclick=()=>setTab('collab');
  $('#theme-button').onclick=()=>{state.theme=state.theme==='dark'?'light':'dark';applyTheme();scheduleSave();};$('#save-layout').onclick=()=>saveState();$('#export-workspace').onclick=()=>{serializeDrawings();downloadJson('ChartBridge-工作区.json',state);};
  $('#refresh-button').onclick=async()=>{
    const button=$('#refresh-button');button.disabled=true;button.setAttribute('aria-busy','true');
    try{await loadSymbol({refresh:true});await refreshWatchlist({force:true});}
    finally{button.disabled=false;button.setAttribute('aria-busy','false');}
  };$('#auto-refresh').checked=state.autoRefresh;$('#auto-refresh').onchange=event=>{state.autoRefresh=event.target.checked;connectMarket();renderHeader();scheduleSave();};
  $$('#periods button').forEach(button=>button.onclick=()=>selectInterval(button.dataset.interval));$$('[data-tab]').forEach(button=>button.onclick=()=>setTab(button.dataset.tab));
  $('#chart-type').value=state.chartType;$('#chart-type').onchange=event=>{state.chartType=event.target.value;styleChart(chart);if(secondaryChart)styleChart(secondaryChart);scheduleSave();};$('#layout-button').onclick=toggleLayout;
  $('#snapshot-button').onclick=()=>{if(!allCandles.length)return;const a=document.createElement('a');a.href=chart.getConvertPictureUrl(true,'png',chartColors().bg);a.download=`${state.symbol}-${state.interval}.png`;a.click();};
  $('#replay-button').onclick=()=>replay?exitReplay():startReplay();$('#replay-exit').onclick=()=>exitReplay();
  $('#replay-next').onclick=()=>advanceReplay(1);$('#replay-prev').onclick=()=>advanceReplay(-1);
  $('#replay-speed').onchange=event=>{replaySpeed=Number(event.target.value)||1;if(replayTimer){stopReplayTimer();$('#replay-play').innerHTML=icon('pause');replayTimer=setInterval(()=>advanceReplay(1),replayDelay(replaySpeed));}};
  $('#replay-play').onclick=()=>{if(!replay||replaySelecting){toast('请先点击一根 K 线作为回放起点。');return;}if(replayTimer)stopReplayTimer();else{if(replayCount>=allCandles.length)replayCount=2;$('#replay-play').innerHTML=icon('pause');replayTimer=setInterval(()=>advanceReplay(1),replayDelay(replaySpeed));}};
  $('#replay-slider').oninput=event=>{if(!replay)return;stopReplayTimer();const next=Math.round(Number(event.target.value));if(next<2||next>allCandles.length)return;replaySelecting=false;replayCount=next;applyReplay();};
  $$('[data-market]').forEach(button=>button.onclick=()=>{
    closeWatchlistPicker();marketFilter=button.dataset.market;settingsStorage.setItem('shanhai-market-filter',marketFilter);
    if(tradingViewWatchlist)chooseTradingViewWatchlist(null);else renderWatchlist();
    $('#watchlist-market-button').focus();
  });
  $$('[data-range]').forEach(button=>button.onclick=()=>{const bars=visibleCandles();if(!bars.length)return;const from=button.dataset.range==='all'?0:bars.findIndex(bar=>bar.timestamp>=bars.at(-1).timestamp-Number(button.dataset.range)*86400000);const count=Math.max(5,bars.length-Math.max(0,from));smoothScrollToRange(chart,count,{width:$('#chart')?.clientWidth,rightOffset:55});$$('[data-range]').forEach(item=>item.classList.toggle('selected',item===button));});
  $('#fit-button').onclick=fitChart;
  $('#timezone-label').onclick=openTimezoneSettings;
  $('#go-to-date').innerHTML=icon('calendar');$('#go-to-date').onclick=openGoToDate;
  $('#toggle-research').onclick=()=>setModule('research',document.body.classList.contains('research-collapsed'));
  $('#toggle-watchlist').onclick=()=>setModule('watchlist',document.body.classList.contains('watchlist-collapsed'));
  $('#module-button').onclick=()=>{$('#module-menu').classList.toggle('hidden');$('#module-button').setAttribute('aria-expanded',String(!$('#module-menu').classList.contains('hidden')));};
  $$('[data-module]').forEach(input=>input.onchange=()=>setModule(input.dataset.module,input.checked));
  $('#import-config').onclick=()=>$('#tv-import-file').click();
  for(const id of ['import-local-tv','import-watchlist-tv']){
    const button=$(`#${id}`);button.classList.toggle('hidden',!connection.local);button.onclick=()=>void importLocalTradingView();
  }
  $('#import-tv-files').onclick=tradingViewFilePicker;
  $('#tv-library-files').onchange=event=>{const files=[...(event.target.files||[])];event.target.value='';if(files.length)void importLocalTradingView(files);};
  $('#tv-import-file').onchange=event=>{const file=event.target.files?.[0];event.target.value='';if(file)importConfigFile(file);};
  $('#drawing-delete').onclick=removeSelectedDrawing;
  $('#drawing-alert').onclick=()=>{const ov=chart?.getOverlayById?.(selectedDrawing);if(ov)openDrawingAlertModal(ov);};
  $('#drawing-lock').onclick=()=>toggleDrawingLock(selectedDrawing);
  $('#drawing-edit-text').onclick=editDrawingText;
  $('#drawing-settings').onclick=event=>{event.stopPropagation();openDrawingSettings();};
  $('#drawing-more').onclick=event=>{event.stopPropagation();openDrawingMore();};
  $('#drawing-clone').onclick=()=>cloneSelectedDrawing();
  $('#drawing-hide').onclick=()=>{closeDrawingToolbarMenus();hideSelectedDrawing();toast('已隐藏。可在图形对象管理里重新显示。');};
  $('#drawing-front').onclick=()=>restackSelectedDrawing('front');
  $('#drawing-back').onclick=()=>restackSelectedDrawing('back');
  $('#position-settings-button').innerHTML=icon('settings');$('#position-settings-button').onclick=()=>openPositionEditor();
  $('#drawing-color').value=drawingColors.color||DEFAULT_DRAWING_COLOR;
  drawingColorControl=mountDrawingColorControl({host:$('#drawing-colors'),input:$('#drawing-color'),recent:()=>drawingColors.recent,beforeOpen:closeDrawingToolbarMenus,onChange:color=>{
    if(!selectedDrawing||!canEditDrawings())return;
    updateSelectedStyle();drawingColors=rememberDrawingColor(settingsStorage,drawingColors,color);
  }});
  $('#drawing-width').oninput=event=>{
    if(!canEditDrawings())return;
    updateSelectedStyle();
    // TradingView keeps the last width for the next drawing; only real edits count.
    drawingColors=rememberDrawingWidth(settingsStorage,drawingColors,event.target.value);
  };
  $('#drawing-line-style').onchange=()=>{
    if(!canEditDrawings())return;
    syncDrawingStyleButton();updateSelectedStyle();
    drawingColors=rememberDrawingLineStyle(settingsStorage,drawingColors,$('#drawing-line-style').value);
  };
  $('#drawing-style-button').onclick=()=>{const select=$('#drawing-line-style');select.value=select.value==='dashed'?'solid':'dashed';select.onchange();};
  $('#csv-file').onchange=event=>importCsv(event.target.files[0]);
  $('#workspace-file').onchange=async event=>{const file=event.target.files[0];if(!file)return;try{if(file.size>4*1024*1024)throw new Error('工作区文件不能超过 4 MB。');await importWorkspace(validateState(JSON.parse(await file.text())));}catch(error){toast(`导入失败：${error.message}`);}event.target.value='';};
  $('#modal').oncancel=event=>{event.preventDefault();closeModal();};
  $('#modal').onclick=event=>{if(event.target===$('#modal'))closeModal();};
  $('#chart').addEventListener('pointerdown',()=>setActiveChartPane('primary'),true);
  $('#chart-secondary').addEventListener('pointerdown',()=>setActiveChartPane('secondary'),true);
  $('#chart').addEventListener('pointerdown',onFreehandDown,true);
  document.addEventListener('pointermove',onFreehandMove,true);
  document.addEventListener('pointerup',onFreehandUp,true);
  document.addEventListener('pointercancel',onFreehandUp,true);
  $('#chart').addEventListener('pointerdown',onShiftMeasureDown,true);
  document.addEventListener('pointermove',onMeasurePointerMove);
  document.addEventListener('pointerup',onShiftMeasureUp);
  document.addEventListener('keydown',onMeasureKeyDown);
  document.addEventListener('keyup',onMeasureKeyUp);
  document.addEventListener('keydown',event=>{
    if(!rebindingId)return;
    event.preventDefault();event.stopPropagation();
    if(event.repeat)return;
    if(event.key==='Escape'){rebindingId=null;openShortcuts();return;}
    const chord=chordFromEvent(event);
    if(!chord){if(!['Shift','Control','Alt','Meta'].includes(event.key))toast('这个按键不能用作快捷键。');return;}
    const conflict=shortcutConflict(rebindingId,chord,shortcutOverrides);
    if(conflict){toast(`与「${conflict.label}」冲突。`);return;}
    const label=SHORTCUTS.find(item=>item.id===rebindingId)?.label||'快捷键';
    saveShortcutOverride(rebindingId,chord);rebindingId=null;renderDrawingTools();openShortcuts();toast(`已把「${label}」设为 ${formatChord(chord)}。`);
  },true);
  $('#modal').addEventListener('close',()=>{rebindingId=null;});
  document.addEventListener('keydown',event=>{
    const typing=Boolean(event.target?.isContentEditable||event.target?.closest?.('input,textarea,select,[contenteditable="true"],[role="textbox"]'));
    if(!typing&&!rebindingId&&!$('#modal').open&&!chartContextMenu&&!currentTool&&!pendingDrawing){
      const mod=event.metaKey||event.ctrlKey;
      if(!mod&&!event.altKey&&selectedDrawing&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)){
        if(nudgeSelectedDrawing(event.key,event.shiftKey)){event.preventDefault();return;}
      }
      if(mod&&!event.altKey&&!event.shiftKey){
        const lower=String(event.key||'').toLowerCase();
        if(lower==='c'&&selectedDrawing&&!window.getSelection?.()?.toString?.()){
          const overlay=chart?.getOverlayById?.(selectedDrawing);
          const snap=overlay&&!overlay.isDrawing?.()?snapshotOverlay(overlay):null;
          if(snap){event.preventDefault();chartClipboard={kind:'drawing',drawing:snap};toast('已复制选中的画线，按 Ctrl/⌘+V 粘贴。');return;}
        }
        if(lower==='v'&&chartClipboard&&payload){
          event.preventDefault();pasteChartClipboard();return;
        }
      }
    }
    const action=matchShortcut(event,shortcutOverrides);if(!action)return;
    if($('#modal').open&&action!=='save'&&action!=='escape')return;
    const tools={trend:'segment',horizontal:'horizontalStraightLine',vertical:'verticalStraightLine',cross:'crossLine',fib:'fibonacciLine',rect:'rect',note:'localNote',ray:'rayLine',extended:'straightLine','horizontal-ray':'horizontalRayLine','horizontal-segment':'horizontalSegment',channel:'parallelStraightLine','price-channel':'priceChannelLine','fib-extension':'fibExtension',circle:'localCircle',triangle:'localTriangle',arrow:'arrowLine','price-line':'priceLine','price-tag':'simpleTag','price-range':'priceRange','date-range':'dateRange'};
    if(action==='save'){event.preventDefault();saveState();return;}
    if(action==='escape'){if($('#modal').open){event.preventDefault();closeModal();}closeChartMenu();if(!finishActivePath()){cancelDrawing();hideSelection();}return;}
    event.preventDefault();
    if(action==='undo')undoDrawings();
    else if(action==='redo')undoDrawings(true);
    else if(action==='delete'&&selectedDrawing)removeSelectedDrawing();
    else if(tools[action])beginDrawing(tools[action]);
    else if(action==='hide')toggleDrawingVisibility();
    else if(action==='lock')toggleAllDrawingLocks();
    else if(action==='indicators')openIndicators();
    else if(action==='portfolio-analysis' && !event.repeat)portfolioAssistant?.analyze();
    else if(action==='fit')fitChart();
    else if(action==='reset')resetChartView();
    else if(action==='alert')addPriceAlert(chartPointer.price);
    else if(action==='lock-cursor')toggleCursorLock(chartPointer.timestamp);
    else if(action==='search')openSearch();
    else if(action==='pan-left')chart?.scrollByDistance(-80);
    else if(action==='pan-right')chart?.scrollByDistance(80);
    else if(action==='zoom-in')zoomChart(1);
    else if(action==='zoom-out')zoomChart(-1);
    else if(action==='interval-prev')stepInterval(-1);
    else if(action==='interval-next')stepInterval(1);
    else if(action==='pine')runPine();
  });
  // 自选报价交给共享 SSE 推送/轮询（服务端已含轮询兜底）；每分钟对全部自选拉 1d 快照
  // 会与 hub 的实时轮询抢同一批上游（尤其 binance-perp 镜像），加剧失真，故仅手动刷新时补拉。
  setInterval(()=>{if(!state.autoRefresh||replay||autoBusy||document.hidden||state.imports[state.symbol])return;autoBusy=true;refreshCurrent().finally(()=>{autoBusy=false;});},60_000);
  setInterval(()=>{if(state.autoRefresh&&!replay&&!autoBusy&&!document.hidden&&payload?.meta.provider==='sina'){autoBusy=true;refreshCurrent().finally(()=>{autoBusy=false;});}},10000);
  setInterval(()=>{if(payload&&!replay)renderHeader();else renderChartTime();},1000);
  const tick=()=>{$('#clock').textContent=new Date().toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'})+' UTC+8';};tick();setInterval(tick,1000);
}
async function boot(){
  const message=$('#chart-message');
  message.classList.remove('hidden');
  message.dataset.state='loading';
  message.textContent='正在加载工作区…';
  try{
    connection=await api('/api/connection');$('[data-tab="accounts"]').classList.toggle('hidden',!connection.features?.domesticFutures);
    const [hostSaved,list,snapshot,settingsSnapshot,library]=await Promise.all([api('/api/state'),api('/api/catalog'),api('/api/chart?room=main'),api('/api/workspace-sync'),(connection.local||connection.role==='owner')?api('/api/tv-local/library').catch(()=>null):null]);
    if(library)tradingViewLibrary=library;
    let saved=hostSaved;if(!connection.local)try{saved=JSON.parse(settingsStorage.getItem('shanhai-workspace')||'{}');}catch{}
    if(saved?.schemaVersion)try{state=validateState(saved);}catch(error){toast(`保存的工作区有异常，已使用默认布局：${error.message}`);}
    if(validWatchlist(saved?.watchlist))state.watchlist=[...saved.watchlist];
    workspaceWatchlistBase=validWatchlist(hostSaved.watchlist)?[...hostSaved.watchlist]:[...state.watchlist];
    const watchlistBackup=readWatchlistBackup(settingsStorage);
    if(watchlistBackup&&(!connection.local||!validWatchlist(hostSaved.watchlist)))state.watchlist=[...watchlistBackup.watchlist];
    else if(watchlistBackup?.pending)state.watchlist=validWatchlist(watchlistBackup.base)?mergeSavedWatchlist(watchlistBackup.base,watchlistBackup.watchlist,state.watchlist):[...watchlistBackup.watchlist];
    Object.assign(state,chartOwnedState(snapshot.state));
    if(settingsSnapshot.initialized){Object.assign(state,structuredClone(settingsSnapshot.fields));loadSyncedPreferences(settingsSnapshot.preferences);workspaceWatchlistBase=[...state.watchlist];}
    if(Array.isArray(state.indicators))state.indicators=state.indicators.filter(name=>supportedIndicators.includes(name));
    if(!state.indicatorParams||typeof state.indicatorParams!=='object'||Array.isArray(state.indicatorParams))state.indicatorParams=structuredClone(defaults.indicatorParams);
    backupWatchlist();
    if(Array.isArray(state.alerts))state.alerts=state.alerts.map(alert=>normalizePriceAlert(alert));catalog=list.results;
    for(const [symbol,value] of Object.entries(state.imports))catalog.push({symbol,name:value.meta?.name||symbol,market:'local',exchange:'LOCAL'});
    const dual=state.dual;state.dual=false;applyLayoutChrome();applyTheme();setupChart();renderDrawingTools();attachEvents();renderTradingViewWatchlistChoices();
    alertNotifications=mountAlertNotifications({root:$('#alert-notifications'),startedAt:alertNotificationsStartedAt,onSnapshot:applyAlertSnapshot,onSoundChange:updateAlertSoundControls,onLocate:async alert=>{if(alert.symbol!==state.symbol)await selectSymbol(alert.symbol);if(alert.kind==='drawing'){if(alert.interval&&alert.interval!==state.interval)await selectInterval(alert.interval);focusDrawingOnChart(alert.drawingId);return;}chart?.scrollToRealTime?.();syncAlertLines();}});
    agentPanel=mountAgentStudies({root:$('#agent-dock'),api,storage:settingsStorage,getChart:()=>chart,locateTime:locateStudyTime,formatTime:date,
      context:()=>({symbol:state.symbol,interval:state.interval,ready:Boolean(payload),
        closedThrough:allCandles.findLast((b,i)=>studyBarClosed(b,i<allCandles.length-1))?.timestamp,
        blocked:replay?'回放时隐藏实时分析，退出回放后可继续。':state.imports[state.symbol]?'导入的 CSV 保存在设备上，主机图表标注使用行情源数据。':!payload?'正在等待当前周期的行情。':''})});
    refreshPanelLayout=initPanelLayout({storage:settingsStorage});renderWatchlist();renderPanel();void agentPanel.loadStatus();await loadSymbol();
    if(!document.body.classList.contains('watchlist-collapsed')){const pane=settingsStorage.getItem('chartbridge-sidebar-tab');if(pane==='alerts')showAlertsWidget('list');else if(pane==='objects')openDrawingManager();}syncSidebarButtons();if(dual)toggleLayout();
    collaboration=new ChartCollaboration({api,capture:()=>{serializeDrawings();return state;},apply:applySharedChart,changed:collaborationChanged,agentStudy:event=>agentPanel.remoteChange(event),actor,canEdit:connection.role!=='reader'});
    let draft;try{draft=JSON.parse(settingsStorage.getItem('shanhai-chart-draft')||'null');}catch{}
    collaboration.start(snapshot);if(connection.role!=='reader'&&draft?.base?.state&&draft?.local){const legacyNoise=new Set(['symbol','interval','chartType','indicators','indicatorParams']);const merged=mergeChartStates(draft.base.state,draft.local,snapshot.state);collaboration.conflicts=[...new Set([...(draft.conflicts||[]).filter(c=>!legacyNoise.has(c)),...merged.conflicts])];applySharedChart(merged.state);collaborationChanged(collaboration);collaboration.schedule();}
    workspaceSync=new WorkspaceSync({api,capture:captureWorkspaceSettings,apply:applyWorkspaceSettings,changed:renderWorkspaceSyncStatus,storage:settingsStorage,actor,canEdit:connection.role!=='reader'});
    workspaceSync.start(settingsSnapshot);
    window.addEventListener('online',()=>void workspaceSync.refresh());
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden){if(!drawingExportJob)clearDrawingExportPreview();return;}
      void workspaceSync.refresh();void collaboration?.refresh();
      if($('#drawing-object-list') && $('#watchlist-panel')?.classList.contains('objects-open'))renderDrawingObjects();
    });
    window.addEventListener('pagehide',()=>workspaceSync.backup());
    refreshWatchlist();scheduleSave();
    portfolioAssistant=mountPortfolioAssistant({
      getContext:()=>({symbol:state.symbol,interval:state.interval,replay}),
      getAnalysisInput:()=>({
        symbol:state.symbol, interval:state.interval, replay,
        bars:replay || payload?.symbol!==state.symbol || payload?.interval!==state.interval ? [] : allCandles,
        drawings:displayedDrawingEntries(state.drawings,state.symbol,state.interval).map(e=>e.drawing),
        precision:chart?.getPriceVolumePrecision?.().price??2,
        meta:{...payload?.meta,paused:!state.autoRefresh},
      }),
      shortcutLabel:()=>shortcutDisplay('portfolio-analysis',shortcutOverrides),
      matchesAnalysisShortcut:event=>matchShortcut(event,shortcutOverrides)==='portfolio-analysis',
      getChart:()=>chart,registerOverlay,onSelectSymbol:selectSymbol,
      onOverlayToggle:(enabled,marks,method)=>drawPortfolioOverlay(chart,marks,{layer:method,enabled}),
      onFocusDrawing:focusDrawingOnChart,api,
      container:$('#chart-area'),connection,
    });
    const requestedSettings=new URLSearchParams(location.search).get('settings');
    if(['pyth','gold'].includes(requestedSettings))openPythSettings();
    if(requestedSettings==='sync')openWorkspaceSync();
    if(requestedSettings==='sources')showMarketSources();
    const openLinkedAgent=()=>{if(location.hash==='#agent' && !$('#agent-dock').getClientRects().length)setTab('collab');};
    openLinkedAgent();window.addEventListener('hashchange',openLinkedAgent);
  }catch(error){
    if(error.status===401){showLogin();return;}
    message.classList.remove('hidden');message.dataset.state='error';
    message.innerHTML=`工作区加载失败：${esc(error.message)}<br><button class="secondary" id="retry-workspace">重试</button>`;
    $('#retry-workspace').onclick=()=>location.reload();
    console.error(error);
  }
}
boot();
