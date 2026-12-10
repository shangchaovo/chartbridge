import http from 'node:http';
import { EventEmitter } from 'node:events';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { resolve, extname, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { fetchCandles, fetchHistoryPage, MAX_CANDLE_LIMIT, SUPPORTED_INTERVALS, SYMBOL_CATALOG } from './market-data.mjs';
import { initSplitAdjust } from './split-adjust.mjs';
import { initCorporateActions, adjustCandlesView, runCorporateActionsMigration, detectStaleCacheSeam } from './corporate-actions.mjs';
import { isBinPerpSymbol, binPerpCacheCovers, binPerpChartHistory, binPerpCloseQuote } from './binance-perp.mjs';
import { binPerpCoverage } from '../src/binance-perp-coverage.js';
import { createHistoryStore } from './history-store.mjs';
import { syncHistory } from './history-sync.mjs';
import { PAGE_GAP_MS, sleep } from './candle-pages.mjs';
import { createLiveCatalog, CATALOG_REFRESH_MS } from './live-catalog.mjs';
import { SharedCharts } from './shared-charts.mjs';
import { MarketHub } from './market-hub.mjs';
import { createAccess } from './access.mjs';
import { serveMcp } from './mcp.mjs';
import { AccountFeeds } from './account-feeds.mjs';
import { createMarketScope } from './market-scope.mjs';
import { ResearchService } from './research.mjs';
import { resolveStaticPath } from './static-path.mjs';
import { alertMessage, createPriceAlerts, mergeFiredAlerts } from './price-alerts.mjs';
import { restartPriceAlert } from './alert-lifecycle.mjs';
import { alertRunKey } from '../src/alerts.js';
import { channelStatus, deliverPriceNotice } from './lark-notify.mjs';
import { scanTradingViewDesktopProfile, scanTradingViewLocal } from './tv-local.mjs';
import { parseTradingViewFiles } from './tv-import-files.mjs';
import { planTradingViewLibraryImport } from './tv-import-library.mjs';
import { pythFeed } from './pyth-feed.mjs';
import { FREE_GOLD_SOURCES, FREE_GOLD_INTERVALS } from './free-gold.mjs';
import { mergeWatchlist } from '../src/market-categories.js';
import { mergeSavedWatchlist, validWatchlist } from '../src/watchlist-state.js';
import { openWorkspaceStore } from './workspace-store.mjs';
import {adoptWorkspaceSettings,patchWorkspaceSettings} from './workspace-settings.mjs';
import { chatCompletionsUrl, isLocalMagpie, mergeAgentConfig, publicAgentStatus, requestAnnotations } from './agent-mark.mjs';
import { AgentStudies, studyContext } from './agent-studies.mjs';
import { previewTransfer } from './level-transfer.mjs';
import { createPortfolioBridge } from './portfolio-assistant.mjs';
import { createPortfolioAccess } from './portfolio-access.mjs';
import { attachEventSockets, serveEventStream } from './event-stream.mjs';
import { venueSourceStatus } from './crypto-venue-feeds.mjs';
import { configureMarketPeer, closeMarketPeer, withMarketDevices, peerVerificationUrl, peerSetupScript, allowedMarketRequest, marketFetch } from './market-routing.mjs';
import { createMarketStandby } from './market-standby.mjs';
import { IntegrationConfig } from './integration-config.mjs';
import { NotificationGateway } from './notification-gateway.mjs';
import { TradingViewFeed } from './tradingview-feed.mjs';
import { DesktopBridge } from './desktop-bridge.mjs';
import { MarketLab } from './market-lab.mjs';
import { createSignalHub } from './signal-hub.mjs';
import { evaluateDecision } from './decision-engine.mjs';
import { sharedDrawingEntries } from '../src/drawing-state.js';
import { createEquationNewsService, matchNewsForSymbol, DEFAULT_EQUATION_WS_URL, DEFAULT_EQUATION_REST_URL } from './equation-news.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = resolve(process.env.TERMINAL_DATA_DIR || join(root, 'data'));
const cacheDir = join(dataDir, 'candles');
const port = Number(process.env.TERMINAL_PORT || 18765);
const host = process.env.TERMINAL_HOST || '127.0.0.1';
if(!['127.0.0.1','0.0.0.0'].includes(host)||!Number.isInteger(port)||port<1024||port>65535)throw new Error('TERMINAL_HOST / TERMINAL_PORT 无效。');
const active = new Map();
let stateWrite = Promise.resolve();
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
await mkdir(cacheDir, { recursive: true });
await configureMarketPeer(dataDir);
const historyStore = createHistoryStore(join(cacheDir, 'series'));
// 启动期初始化通用公司行为引擎并执行幂等 v3 缓存自愈迁移（清理旧版二次复权、未复权 LongPort、Yahoo 拆股断层及下划线目录）。
await initSplitAdjust(cacheDir);
await initCorporateActions(cacheDir);
try {
  const migration = await runCorporateActionsMigration(join(cacheDir, 'series'));
  if (migration.purged?.length) console.log(`[corporate-actions] v3 缓存自愈已清理 ${migration.purged.length} 个旧序列：\n  ${migration.purged.join('\n  ')}`);
} catch (error) { console.warn('[corporate-actions] v3 缓存迁移失败：', error.message); }
const freeGoldStatusPath=join(cacheDir,'free-gold-status.json');
let freeGoldHistory=await readJson(freeGoldStatusPath,{running:false,results:[]});
if(freeGoldHistory.running)freeGoldHistory={...freeGoldHistory,running:false,interrupted:true};
async function prepareFreeGoldHistory(){
  if(freeGoldHistory.running)return;
  freeGoldHistory={running:true,startedAt:Date.now(),results:[]};
  await atomicJson(freeGoldStatusPath,freeGoldHistory);
  try{
    for(const interval of FREE_GOLD_INTERVALS)for(const {symbol} of FREE_GOLD_SOURCES){
      freeGoldHistory.current={symbol,interval};
      try{
        await candles(new URLSearchParams({symbol,interval,limit:'1000',refresh:'1'}));
        const result=['1d','1w'].includes(interval)?await syncHistory({symbol,interval,store:historyStore,fetchPage:fetchHistoryPage,pause:()=>sleep(PAGE_GAP_MS)}):await historyStore.stat(symbol,interval);
        freeGoldHistory.results.push({symbol,interval,count:result.count,oldest:result.oldest,newest:result.newest,exhausted:Boolean(result.exhausted)});
      }catch(error){freeGoldHistory.results.push({symbol,interval,error:error.message});}
      await atomicJson(freeGoldStatusPath,freeGoldHistory);
    }
  }finally{freeGoldHistory.running=false;freeGoldHistory.finishedAt=Date.now();await atomicJson(freeGoldStatusPath,freeGoldHistory);}
}
let pythHistory = { running: false, results: [] };
async function backfillPythHistory() {
  if (pythHistory.running) return;
  pythHistory = { running: true, startedAt: Date.now(), results: [] };
  try {
    for (const interval of ['1d', '1w', '4h', '1h']) {
      pythHistory.interval = interval;
      try {
        const result = await syncHistory({ symbol: 'PYTH:XAUUSD', interval, store: historyStore, fetchPage: fetchHistoryPage, pause: () => sleep(PAGE_GAP_MS) });
        pythHistory.results.push(result);
      } catch (error) {
        const saved = await historyStore.stat('PYTH:XAUUSD', interval);
        pythHistory.results.push({ interval, count: saved.count, oldest: saved.oldest, newest: saved.newest, warning: error.message });
      }
    }
  } finally { pythHistory.running = false; pythHistory.finishedAt = Date.now(); }
}
const liveCatalog = await createLiveCatalog({ path: join(dataDir, 'public-catalog.json'), base: SYMBOL_CATALOG });
// 直接启动开发服务也沿用本机已配置的 Serve 入口。
const serveHosts=process.env.TERMINAL_SERVE_HOSTS!==undefined
  ? process.env.TERMINAL_SERVE_HOSTS.split(',').map(s=>s.trim()).filter(Boolean)
  : await readJson(join(dataDir,'serve-hosts.json'),[]);
const access=await createAccess(dataDir,port,host,serveHosts);
const portfolioAccess=createPortfolioAccess({serveHosts,port});
const portfolioBridge=createPortfolioBridge();
const workspace=await openWorkspaceStore(dataDir);
const integrationConfig=await new IntegrationConfig(dataDir).init();
const desktopBridge=new DesktopBridge(()=>integrationConfig.read());
const tvFeed=new TradingViewFeed({config:()=>integrationConfig.read(),publish:event=>hub.publish(event)});
const externalAlertListeners=new Set();
const notifications=new NotificationGateway({dir:dataDir,config:()=>integrationConfig.read(),publish:event=>{if(event.source==='tradingview')for(const notify of externalAlertListeners)notify();}}).start();
const marketLab=new MarketLab({candles,config:()=>integrationConfig.read()});
const charts=new SharedCharts(join(dataDir,'charts.sqlite'),workspace.read());
const agentStudies=new AgentStudies({candles,charts,includeSmc:true});
workspace.setChartSource(()=>charts.get('main').state);
const domesticFutures=process.env.TERMINAL_DOMESTIC_FUTURES==='1';
const accounts=domesticFutures?await new AccountFeeds({root,dataDir}).init():null;
const markets=createMarketScope({domesticFutures,accounts,publicCatalog:liveCatalog.catalog});
const equationNewsEvents=new EventEmitter();
equationNewsEvents.setMaxListeners(100);
let equationNewsInstance=null;
const forwardEqnNews=item=>equationNewsEvents.emit('news',item);
const forwardEqnStatus=status=>equationNewsEvents.emit('status',status);
function buildEquationNewsConfig(){
  const wb=integrationConfig.read()?.workbenchUrls||{};
  const disabledByEnv=process.env.NODE_ENV==='test'||process.env.TERMINAL_DISABLE_EQUATION_NEWS==='1';
  const enabled=!disabledByEnv&&wb.equationNewsEnabled!==false;
  return {
    dataDir,
    wsUrl:wb.equationNewsWsUrl||DEFAULT_EQUATION_WS_URL,
    restUrl:wb.equationNewsRestUrl||DEFAULT_EQUATION_REST_URL,
    enabled,
  };
}
async function reloadEquationNews(){
  const prev=equationNewsInstance;
  if(prev){
    prev.removeListener('news',forwardEqnNews);
    prev.removeListener('status',forwardEqnStatus);
    await prev.stop().catch(()=>{});
  }
  const cfg=buildEquationNewsConfig();
  const next=createEquationNewsService(cfg);
  next.on('news',forwardEqnNews);
  next.on('status',forwardEqnStatus);
  equationNewsInstance=next;
  if(!cfg.enabled)await next.loadPersisted().catch(()=>{});
  await next.start().catch(()=>{});
}
const equationNews={
  start:()=>equationNewsInstance?.start(),
  stop:()=>equationNewsInstance?.stop(),
  list:opts=>equationNewsInstance?equationNewsInstance.list(opts):[],
  status:()=>equationNewsInstance?equationNewsInstance.status():{state:'disabled',wsState:'disabled',restState:'disabled',enabled:false,buffered:0},
  on:(...a)=>equationNewsEvents.on(...a),
  off:(...a)=>equationNewsEvents.off(...a),
  once:(...a)=>equationNewsEvents.once(...a),
  removeListener:(...a)=>equationNewsEvents.removeListener(...a),
};
await reloadEquationNews();
const signalHub=createSignalHub({historyStore,sharedCharts:charts,integrationConfig,equationNews,catalog:markets.catalog()});
void liveCatalog.refresh();
const catalogTimer=setInterval(()=>void liveCatalog.refresh(),CATALOG_REFRESH_MS);catalogTimer.unref();
function enqueueState(task){
  const run=stateWrite.then(task,task);
  stateWrite=run.catch(()=>{});
  return run;
}
const webhookConfig=()=>readJson(join(dataDir,'notify.json'),{});
const priceAlerts=createPriceAlerts({
  readState:()=>workspace.read(),
  readPending:()=>workspace.pendingAlerts(),
  readDrawings:()=>charts.get('main')?.state?.drawings||{},
  updateAlerts:(fired,{kind}={})=>enqueueState(async()=>{
    const current=workspace.read();
    if(!current||typeof current!=='object'||!Array.isArray(current.alerts))return [];
    const changed=[];
    for(const next of fired){
      const alert=current.alerts.find(item=>item?.id===next.id);
      if(kind==='delivery'){
        if(!alert||alertRunKey(alert)!==alertRunKey(next)){workspace.updateAlertNotice(next);continue;}
        if(alert.notice!=='pending')continue;
        alert.notice=next.notice;
      }else{
        if(!alert||(alert.generation||0)!==(next.generation||0))continue;
        if(alert.paused||alert.orphaned||alert.symbol!==next.symbol)continue;
        if(alert.kind==='drawing'){
          if(alert.drawingId!==next.drawingId||alert.condition!==next.condition||alert.frequency!==next.frequency)continue;
          const isOncePerBar=alert.frequency==='once_per_bar';
          if(!isOncePerBar&&alert.firedAt)continue;
          if(isOncePerBar&&next.lastFiredBarTime!=null&&alert.lastFiredBarTime===next.lastFiredBarTime)continue;
          alert.firedAt=next.firedAt??null;
          alert.lastFiredBarTime=next.lastFiredBarTime??alert.lastFiredBarTime??null;
          alert.lastTriggeredAt=next.lastTriggeredAt??alert.firedAt??Date.now();
          alert.triggerPrice=next.triggerPrice;
          alert.notice=next.notice;
        }else{
          if(alert.firedAt||alert.price!==next.price||alert.direction!==next.direction)continue;
          alert.firedAt=next.firedAt;alert.triggerPrice=next.triggerPrice;alert.notice=next.notice;
        }
      }
      changed.push({...alert});
    }
    if(changed.length)workspace.write(current);
    return changed;
  }),
  deliver:async(alert,price)=>{
    const at=alert.firedAt||alert.lastTriggeredAt||Date.now();
    notifications.enqueue(`local:${alertRunKey(alert)}`,'chartbridge',{symbol:alert.symbol,price,message:alertMessage(alert,price),time:new Date(at).toISOString()});
    const result=await deliverPriceNotice(alertMessage(alert,price),{readConfig:webhookConfig,idempotencyKey:`alert-${alertRunKey(alert)}`});
    return result.commit?{commit:true,notice:result.notice}:{commit:false};
  },
  publish:event=>hub.publish(event),
});
let hub=new MarketHub({accounts,onEvent:event=>priceAlerts.onEvent(event),spotSnapshot:args=>withMarketDevices(()=>fetchCandles(args))});
const tvDemandTimer=setInterval(()=>{
  const requests=[...hub.clients].flatMap(c=>c.requests).filter(r=>r.symbol.startsWith('TV:'));
  for(const symbol of new Set([...requests.map(r=>r.symbol),...hub.background]))if(symbol.startsWith('TV:'))requests.push({symbol});
  tvFeed.reconcile(requests);
},1000);tvDemandTimer.unref();
void priceAlerts.recover().catch(()=>{});
accounts?.on('data',event=>hub.publish(event));
accounts?.on('status',event=>hub.publish({type:'status',provider:'tqsdk',...event}));
// 后台盯盘：读取工作区未触发提醒的标的（含画线触碰警报的 {symbol, interval}），交由行情中枢在没有页面客户端时也保持订阅与评估。
let alertCandleUnsub=null;
let alertCandleKey='';
function refreshAlertDemand(){
  Promise.resolve(workspace.read()).then(state=>{
    const alerts=Array.isArray(state?.alerts)?state.alerts:[];
    const active=alerts.filter(a=>a&&!a.paused&&!a.orphaned&&typeof a.symbol==='string'&&(a.kind==='drawing'&&a.frequency==='once_per_bar'?!a.paused:!a.firedAt));
    const symbols=[...new Set(active.map(a=>a.symbol.trim().toUpperCase()).filter(Boolean))];
    hub.setBackgroundSymbols(symbols);
    const pairMap=new Map();
    for(const a of active){
      if(a.kind!=='drawing'||!SUPPORTED_INTERVALS.includes(a.interval))continue;
      const sym=a.symbol.trim().toUpperCase();
      if(!/^[A-Za-z0-9.@^=:_/-]{1,50}$/.test(sym)||sym.includes('..'))continue;
      pairMap.set(`${sym}|${a.interval}`,{symbol:sym,interval:a.interval});
      if(pairMap.size>=50)break;
    }
    const nextKey=[...pairMap.keys()].sort().join(',');
    if(nextKey!==alertCandleKey){
      alertCandleKey=nextKey;
      try{alertCandleUnsub?.();}catch{}
      alertCandleUnsub=pairMap.size?hub.subscribe([...pairMap.values()],()=>{}):null;
    }
  }).catch(()=>{});
}
const alertDemandTimer=setInterval(refreshAlertDemand,60_000);alertDemandTimer.unref();refreshAlertDemand();
const quote=(symbol,waitMs)=>{markets.assertSymbol(symbol);return hub.quote(symbol,waitMs);};
const research=new ResearchService({candles});
const standbyMarket=createMarketStandby({catalog:()=>markets.catalog(),candles});
const streams=new Set();
function subscriptionFor(url) {
  if (url.pathname === '/api/stream') {
    const symbol = url.searchParams.get('symbol') || 'BTCUSDT';
    const interval = url.searchParams.get('interval') || '1m';
    const secondaryInterval = url.searchParams.get('secondaryInterval');
    const secondarySymbol = (url.searchParams.get('secondarySymbol') || '').trim() || symbol;
    const quotesOnly=url.searchParams.get('quotesOnly')==='1';
    const requests = quotesOnly ? [] : [{symbol, interval}];
    const quoteSymbols = new Set(quotesOnly ? [] : [symbol]);
    if (!quotesOnly && secondaryInterval && (secondarySymbol !== symbol || secondaryInterval !== interval)) {
      requests.push({symbol: secondarySymbol, interval: secondaryInterval});
    }
    if (!quotesOnly && secondarySymbol !== symbol && !quoteSymbols.has(secondarySymbol)) {
      requests.push({symbol: secondarySymbol});
      quoteSymbols.add(secondarySymbol);
    }
    for (const other of (url.searchParams.get('symbols') || '').split(',')) {
      if (other && !quoteSymbols.has(other)) {
        requests.push({symbol: other});
        quoteSymbols.add(other);
      }
    }
    if (!requests.length || requests.length > 50 || requests.some(r => !/^[A-Za-z0-9.@^=:_/-]{1,50}$/.test(r.symbol) || (r.interval && !SUPPORTED_INTERVALS.includes(r.interval)))) {
      throw Object.assign(new Error('行情订阅参数无效。'), {status: 400});
    }
    for (const request of requests) markets.assertSymbol(request.symbol);
    return (send, onClose) => {
      onClose(hub.subscribe(requests, event => send(event.type, event)));
      refreshAlertDemand();
      void priceAlerts.scan([...hub.quotes.values()]);
    };
  }
  if (url.pathname === '/api/chart/events') {
    const room = url.searchParams.get('room') || 'main';
    return (send, onClose) => {
      const changed = event => { if (event.roomId === room) send('chart', event); };
      const studied = event => { if (room === 'main') send('agent-study', event); };
      charts.on('change', changed);
      charts.on('agent-study', studied);
      onClose(() => { charts.off('change',changed); charts.off('agent-study',studied); });
      send('chart', charts.get(room));
    };
  }
  if (url.pathname === '/api/workspace-sync/events' || url.pathname === '/api/alerts/events') {
    const alerts = url.pathname === '/api/alerts/events';
    return (send, onClose) => {
      const changed = alerts
        ? () => send('snapshot', {alerts: workspace.read().alerts || [], externalAlerts: notifications.list(100).filter(e=>e.source==='tradingview').map(e=>({id:e.id,external:true,symbol:e.symbol.includes(':')&&!e.symbol.startsWith('TV:')?'TV:'+e.symbol:e.symbol,triggerPrice:e.price,message:e.message,firedAt:e.created})), asOf: Date.now()})
        : snapshot => send('settings', snapshot);
      workspace.on('settings', changed);
      if(alerts)externalAlertListeners.add(changed);
      onClose(() => {workspace.off('settings', changed);externalAlertListeners.delete(changed);});
      if (alerts) changed(); else changed(workspace.settings());
    };
  }
  if (url.pathname === '/api/news/equation/events') {
    const symbol = (url.searchParams.get('symbol') || '').trim();
    const limit = Number(url.searchParams.get('limit') || 40);
    return (send, onClose) => {
      const onNews = item => {
        if (symbol) {
          const matched = matchNewsForSymbol([item], symbol, markets.catalog());
          if (!matched.length) return;
          send('news', { item: matched[0] });
          return;
        }
        send('news', { item });
      };
      const onStatus = status => send('status', { status });
      equationNews.on('news', onNews);
      equationNews.on('status', onStatus);
      onClose(() => { equationNews.off('news', onNews); equationNews.off('status', onStatus); });
      send('snapshot', { status: equationNews.status(), items: equationNews.list({ symbol, limit, catalog: markets.catalog() }) });
    };
  }
  return null;
}

function json(res, code, value) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function readJson(path, fallback = null) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

async function atomicJson(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2));
  await rename(temporary, path);
}

const agentConfigFile=join(dataDir,'agent.json');
const agentConfig=async()=>mergeAgentConfig(await readJson(agentConfigFile,{}));
async function saveAgentConfig(value) {
  for (const [name,max] of [['model',160],['baseUrl',2048],['apiKey',4096]]) {
    if (value[name]!=null && (typeof value[name]!=='string' || value[name].length>max)) throw Object.assign(new Error('模型配置格式无效。'),{status:400});
  }
  const saved=await readJson(agentConfigFile,{}), config=mergeAgentConfig(saved,value);
  try {
    const target=chatCompletionsUrl(config.baseUrl);
    if (target.search || target.hash) throw new Error('请填写无查询参数的模型接口地址。');
  } catch (error) { throw Object.assign(error,{status:400}); }
  if (!publicAgentStatus(config).configured) throw Object.assign(new Error('请为这个接口填写 API key。'),{status:409});
  const stored={baseUrl:config.baseUrl,model:config.model};
  if (value.apiKey?.trim()) stored.apiKey=value.apiKey.trim();
  else if (saved.apiKey && mergeAgentConfig(saved,{},{}).baseUrl===config.baseUrl) stored.apiKey=saved.apiKey;
  await atomicJson(agentConfigFile,stored);
  return config;
}
async function canRunAgent(req,principal,config) {
  if (principal.local) return true;
  if (!isLocalMagpie(config.baseUrl)) return false;
  return principal.role==='editor' || (await portfolioAccess(req,principal))===true;
}

async function chartHistory(args, savedBars) {
  if (args.symbol.startsWith('TV:')) return tvFeed.candles(args);
  if (!isBinPerpSymbol(args.symbol)) return withMarketDevices(()=>fetchCandles(args));
  return binPerpChartHistory(args,savedBars,request=>withMarketDevices(()=>fetchCandles(request)),request=>tvFeed.candles(request));
}

async function candles(params) {
  const requestedSymbol = (params.get('symbol') || 'BTCUSDT').trim();
  const symbol = requestedSymbol.startsWith('TQ:') ? requestedSymbol : requestedSymbol.toUpperCase();
  const interval = params.get('interval') || '1d';
  const limit = Number(params.get('limit') || 800);
  const beforeText = params.get('before');
  const before = beforeText == null || beforeText === '' ? undefined : Number(beforeText);
  const adjust = params.get('adjust') === 'none' ? 'none' : 'forward';
  markets.assertSymbol(symbol);
  if (!/^[A-Za-z0-9.@^=:_/-]{1,50}$/.test(symbol) || symbol.includes('..') || symbol==='.' || symbol.startsWith('/') || symbol.endsWith('/') || !['1m','5m','15m','30m','1h','4h','1d','1w'].includes(interval) || !Number.isInteger(limit) || limit < 2 || limit > MAX_CANDLE_LIMIT || (before !== undefined && (!Number.isSafeInteger(before) || before <= 0))) {
    throw Object.assign(new Error('标的、周期或数据条数无效。'), { status: 400 });
  }
  if(symbol.startsWith('TQ:')){
    const tq = await accounts.candles({symbol,interval,limit});
    const view = await adjustCandlesView({symbol,interval,candles:tq.candles,meta:tq.meta,adjust,allowNetwork:false});
    return {...tq,candles:view.candles,meta:view.meta};
  }
  const refresh = params.get('refresh') === '1';
  const key = `${symbol}|${interval}|${limit}|${before ?? ''}|${refresh ? 1 : 0}|${adjust}`;
  if (active.has(key)) return active.get(key);
  const request = (async () => {
    // LONGPORT:* 的不复权模式直连上游 NoAdjust=0，避免读写前复权缓存命名空间造成污染。
    if (symbol.startsWith('LONGPORT:') && adjust === 'none') {
      const args = {symbol,interval,limit,...(before != null ? {before} : {}),adjust:'none'};
      const payload = await chartHistory(args, []);
      return { ...payload, meta: { ...payload.meta, cache: 'network', cachedAt: Date.now() } };
    }
    const saved = await historyStore.read({ symbol, interval, before, limit });
    const tailFresh = before == null && saved.updatedAt && Date.now() - saved.updatedAt < 60_000;
    const covers = isBinPerpSymbol(symbol) ? binPerpCacheCovers(saved,interval,before) : saved.complete;
    if (!refresh && covers && (before != null || tailFresh)) return storedCandles(symbol, interval, saved, 'fresh');
    try {
      const args = {symbol,interval,limit,...(before != null ? {before} : {}),...(symbol.startsWith('LONGPORT:') ? {adjust:'forward'} : {})};
      const payload = await chartHistory(args,saved.candles);
      const markExhausted = Boolean(payload.meta?.exhausted) && (before != null || payload.candles.length < limit);
      await historyStore.merge({ symbol, interval, bars: payload.candles, exhausted: markExhausted,
        quote: before != null && isBinPerpSymbol(symbol) ? null : payload.quote, feed: payload.meta });
      if (isBinPerpSymbol(symbol) && saved.candles.at(-1)?.timestamp > payload.candles.at(-1)?.timestamp) {
        // 当前请求也可从上游得到有效旧记录；保留已落盘、时间更靠后的末根。
        const restored = await historyStore.read(args);
        return storedCandles(symbol,interval,restored,'stale','在线历史末根早于本机已保存的末根。');
      }
      // Yahoo 的滚动期限会前移；刷新时仍保留本机已保存的更早成交记录（仅在无拆股断层时拼接）。
      const first = payload.candles[0]?.timestamp;
      if (payload.meta?.provider === 'yahoo' && payload.candles.length < limit && saved.oldest != null && saved.oldest < first) {
        const archived = await historyStore.read({symbol, interval, before: first, limit: limit - payload.candles.length});
        if (archived.candles.length && !detectStaleCacheSeam([archived.candles.at(-1), payload.candles[0]])) {
          payload.candles = [...archived.candles, ...payload.candles];
          payload.meta = {...payload.meta, returnedCount: payload.candles.length, exhausted: archived.exhausted,
            warnings: [...payload.meta.warnings, `更早的 ${archived.candles.length} 根 K 线来自本机已保存的历史。`]};
        }
      }
      return { ...payload, meta: { ...payload.meta, cache: 'network', cachedAt: Date.now() } };
    } catch (error) {
      if (saved.candles.length) return storedCandles(symbol, interval, saved, 'stale', error.message);
      throw error;
    }
  })().then(async value=>{
    if(isBinPerpSymbol(symbol)){
      const coverage=binPerpCoverage(value.candles,interval,before);
      value={...value,meta:{...value.meta,...coverage,warnings:[...(value.meta?.warnings||[]),
        ...(coverage.historyGap ? [`返回记录中有 ${coverage.gapCount} 处时间缺口，共 ${coverage.missingBars} 个周期没有 K 线。`] : []),
        ...(coverage.tailCurrent===false ? ['行情源最近一根 K 线早于请求的末个周期。'] : [])]}};
    }
    if(isBinPerpSymbol(symbol)&&before==null){
      const live=hub.quotes.get(symbol);
      if(live && Number.isFinite(live.quote.timestamp) && live.quote.timestamp<=Date.now() && (live.quote.timestamp >= value.quote.timestamp ||
        (value.quote.fallback && Date.now()-live.quote.timestamp<=60000))){
        value={...value,quote:live.quote,meta:{...value.meta,quoteSource:{...live.meta,cache:'hub'}}};
      }
    }
    const view = await adjustCandlesView({ symbol, interval, candles: value.candles, meta: value.meta, adjust });
    let quote = value.quote;
    if (before != null && view.candles.length && quote && (quote.fallback || quote.changePeriod === 'bar')) {
      quote = { ...quote, price: view.candles.at(-1).close };
    }
    return { ...value, candles: view.candles, quote, meta: view.meta };
  });
  active.set(key, request);
  try { return await request; } finally { active.delete(key); }
}

function storedCandles(symbol, interval, saved, cache, failure) {
  const warnings = [...(saved.feed?.warnings || [])];
  if (failure) warnings.push(`在线更新失败，正在使用 ${new Date(saved.updatedAt).toISOString()} 保存的历史缓存：${failure}`);
  const last = saved.candles.at(-1);
  return {
    symbol, interval, candles: saved.candles,
    quote: last && saved.quote?.fallback && isBinPerpSymbol(symbol) ? binPerpCloseQuote(last,
      saved.feed?.provider==='tradingview' && !last.closed ? last.timestamp : saved.updatedAt) :
      saved.quote || { price: last?.close ?? null, timestamp: last?.timestamp ?? null, change: null, changePercent: null, volume: last?.volume ?? null },
    meta: { ...(saved.feed || {}), cache, cachedAt: saved.updatedAt, returnedCount: saved.candles.length, exhausted: Boolean(saved.exhausted), warnings },
  };
}

async function body(req) {
  const parts = []; let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > 4 * 1024 * 1024) throw Object.assign(new Error('工作区文件过大，最大 4 MB。'), { status: 413 });
    parts.push(part);
  }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')); }
  catch { throw Object.assign(new Error('JSON 格式无效。'), { status: 400 }); }
}

const server = http.createServer(async (req, res) => {
  if(!access.allowed(req))return json(res,403,{error:'访问主机或请求来源无效。'});
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  try {
    if(url.pathname==='/api/health')return json(res,200,{ok:true,app:'shanhai-market-terminal',name:'ChartBridge',displayName:'图桥',version:'0.4.1',mode:host==='0.0.0.0'?'lan':'local',features:markets.features,at:new Date().toISOString()});
    if(url.pathname==='/api/session'&&req.method==='POST'){
      const value=await body(req);if(!access.login(value?.token,res))return json(res,401,{error:'连接凭据无效。'});return json(res,200,{ok:true});
    }
    if(url.pathname==='/api/session'&&req.method==='DELETE'){access.logout(req,res);return json(res,200,{ok:true});}
    const principal=access.principal(req);
    if(url.pathname==='/api/market-peer/setup'&&req.method==='GET'){
      if(!principal.local)return json(res,403,{error:'请从已配对的本机图桥打开。'});
      const script=await peerSetupScript(url.searchParams.get('device'));
      if(!script)return json(res,404,{error:'此设备未配置配对脚本。'});
      res.writeHead(200,{'content-type':'application/octet-stream','content-disposition':'attachment; filename="ChartBridge-Market.command"','cache-control':'no-store'});
      return res.end(script);
    }
    if(url.pathname==='/api/market-read'&&req.method==='GET'){
      if(!principal.local||req.headers.origin||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress))
        return json(res,403,{error:'此接口仅供本机服务读取。'});
      const target=url.searchParams.get('url')||'';
      if(!URL.canParse(target)||target.length>2500||!allowedMarketRequest(target))return json(res,400,{error:'不支持此公开数据源。'});
      res.setHeader('X-ChartBridge-Read','1');
      try {
        const upstream=await marketFetch(target,{signal:AbortSignal.timeout(12000),headers:{accept:'*/*'}});
        for(const name of ['content-type','retry-after','x-mbx-used-weight-1m']){
          if(upstream.headers.has(name))res.setHeader(name,upstream.headers.get(name));
        }
        if(upstream.marketDevice)res.setHeader('X-Market-Device',encodeURIComponent(upstream.marketDevice));
        res.writeHead(upstream.status,{'cache-control':'no-store'});
        return res.end(Buffer.from(await upstream.arrayBuffer()));
      } catch {return json(res,503,{error:'公开数据源暂不可达。'});}
    }
    const hook=/^\/hooks\/tradingview\/([a-f0-9]{64})$/.exec(url.pathname);
    if(hook&&req.method==='POST')return json(res,202,notifications.accept(hook[1],await body(req)));
    if((url.pathname.startsWith('/api/')||url.pathname==='/mcp')&&!principal){res.setHeader('WWW-Authenticate','Bearer realm="shanhai-lan"');return json(res,401,{error:'请输入这台主机提供的局域网连接凭据。',code:'AUTH_REQUIRED'});}
    if(url.pathname.startsWith('/api/portfolio-assistant/')){
      const accountAccess=await portfolioAccess(req,principal);
      if(accountAccess==null)return json(res,503,{code:'PORTFOLIO_IDENTITY_UNAVAILABLE',error:'正在恢复账户访问验证，请稍后重试。'});
      if(!accountAccess)return json(res,403,{code:'PORTFOLIO_ACCESS_REQUIRED',error:'此连接未通过账户访问验证。请使用本机页面，或通过与主机同一身份的 Tailscale 设备访问。'});
      const result=await portfolioBridge(url.pathname.slice('/api/portfolio-assistant/'.length),{params:url.searchParams,method:req.method,value:req.method==='POST'?await body(req):undefined});
      return json(res,result.status,result.body);
    }
    if(url.pathname==='/mcp')return await serveMcp(req,res,{principal,localClient:access.local(req),charts,hub,candles,quote,markets,research,marketLab,tvFeed,desktopBridge,notifications});
    if(url.pathname==='/api/news/equation'&&req.method==='GET'){
      const symbol=(url.searchParams.get('symbol')||'').trim();
      const channel=(url.searchParams.get('channel')||'').trim();
      const channelGroup=(url.searchParams.get('channelGroup')||'').trim();
      const query=(url.searchParams.get('query')||'').trim();
      const severity=(url.searchParams.get('severity')||'').trim();
      const limit=Number(url.searchParams.get('limit')||40);
      const since=Number(url.searchParams.get('since')||0);
      return json(res,200,{ok:true,status:equationNews.status(),items:equationNews.list({symbol,channel,channelGroup,query,limit,since,severity,catalog:markets.catalog()})});
    }
    if(url.pathname==='/api/workbench/health'&&req.method==='GET')return json(res,200,await signalHub.checkAdaptersHealth());
    if(url.pathname==='/api/workbench/decision'&&req.method==='POST'){
      const value=await body(req);
      if(!value||typeof value!=='object'||Array.isArray(value))return json(res,400,{error:'决策请求无效。'});
      const requestedSymbol=String(value.symbol||'').trim();
      const symbol=requestedSymbol.startsWith('TQ:')?requestedSymbol:requestedSymbol.toUpperCase();
      const interval=String(value.interval||'1h');
      if(!symbol||!/^[A-Za-z0-9.@^=:_/-]{1,50}$/.test(symbol)||symbol.includes('..')||symbol==='.'||symbol.startsWith('/')||symbol.endsWith('/')||!SUPPORTED_INTERVALS.includes(interval)){
        return json(res,400,{error:'请选择有效的行情代码和 K 线周期。'});
      }
      markets.assertSymbol(symbol);
      const lookback=Math.min(1500,Math.max(20,Number.isInteger(Number(value.lookback))?Number(value.lookback):360));
      let bars=[];
      if(Array.isArray(value.bars)&&value.bars.length){
        bars=value.bars.slice(-2000).filter(b=>b&&Number.isFinite(Number(b.timestamp))&&[b.open,b.high,b.low,b.close].every(x=>Number.isFinite(Number(x))));
      }else{
        try{
          const loaded=await candles(new URLSearchParams({symbol,interval,limit:String(lookback)}));
          bars=Array.isArray(loaded?.candles)?loaded.candles:[];
        }catch{
          const saved=await historyStore.read({symbol,interval,limit:lookback});
          const rawBars=Array.isArray(saved?.candles)?saved.candles:[];
          const view=await adjustCandlesView({symbol,interval,candles:rawBars,meta:saved?.feed||{},adjust:'forward',allowNetwork:false});
          bars=view.candles;
        }
      }
      const drawings=Array.isArray(value.drawings)
        ? value.drawings
        : sharedDrawingEntries(charts.get('main')?.state?.drawings||{},symbol,interval).map(e=>e.drawing);
      const lastClose=bars.at(-1)?.close;
      const precision=Number.isInteger(value.precision)&&value.precision>=0&&value.precision<=8
        ? value.precision
        : (Number.isFinite(lastClose)&&Math.abs(lastClose)<1?4:2);
      const signals=await signalHub.collectSignals({symbol,interval,bars,drawings,precision});
      const decision=evaluateDecision({
        symbol,
        interval,
        bars,
        signals,
        drawings,
        setup:value.setup&&typeof value.setup==='object'&&!Array.isArray(value.setup)?value.setup:null,
        accountConfig:value.accountConfig&&typeof value.accountConfig==='object'&&!Array.isArray(value.accountConfig)?value.accountConfig:{},
        assetGraph:signals.assetGraph,
      });
      return json(res,200,decision);
    }
    if(url.pathname.startsWith('/api/lab/')&&req.method==='POST')return json(res,200,await marketLab.run(url.pathname.slice('/api/lab/'.length),await body(req)));
    if(url.pathname.startsWith('/api/integrations/')){
      if(!principal.local)return json(res,403,{error:'接入配置、账户数据和桌面控制仅可在本机页面操作。'});
      const action=url.pathname.slice('/api/integrations/'.length);
      if(req.method!=='GET'&&principal.role==='reader')return json(res,403,{error:'只读凭据不能修改接入或操作桌面。'});
      if(action==='config'&&req.method==='GET')return json(res,200,integrationConfig.public());
      if(action==='config'&&req.method==='PUT'){
        const prevWb=integrationConfig.read()?.workbenchUrls||{};
        const result=await integrationConfig.save(await body(req));
        const nextWb=integrationConfig.read()?.workbenchUrls||{};
        if(prevWb.equationNewsWsUrl!==nextWb.equationNewsWsUrl||prevWb.equationNewsRestUrl!==nextWb.equationNewsRestUrl||prevWb.equationNewsEnabled!==nextWb.equationNewsEnabled){
          await reloadEquationNews();
        }
        marketLab.cache.clear();signalHub.clearCache();tvFeed.reset();return json(res,200,result);
      }
      if(action==='webhook'&&req.method==='GET')return json(res,200,{enabled:integrationConfig.read().webhookEnabled,path:`/hooks/tradingview/${integrationConfig.read().webhookSecret}`,example:{id:'{{ticker}}-{{interval}}-{{timenow}}',symbol:'{{exchange}}:{{ticker}}',price:'{{close}}',message:'价格警报',time:'{{timenow}}'},notice:'TradingView 云端需要可达的 HTTPS 443 地址；localhost 不能直接接收云端请求。'});
      if(action==='log'&&req.method==='GET')return json(res,200,{events:notifications.list()});
      if(action==='retry'&&req.method==='POST'){const v=await body(req);if(typeof v.id!=='string'||typeof v.channelId!=='string')return json(res,400,{error:'发送记录无效。'});return json(res,200,notifications.retry(v.id,v.channelId));}
      if(action==='desktop'&&req.method==='GET')return json(res,200,{...await desktopBridge.status(),actions:desktopBridge.catalog()});
      if(action==='desktop'&&req.method==='POST'){const v=await body(req);return json(res,200,await desktopBridge.run(v.action,v.input,v.targetId));}
      if(action.startsWith('tradingview/')&&req.method==='POST')return json(res,200,await tvFeed.operation(action.slice(12),await body(req)));
      return json(res,404,{error:'接入接口不存在。'});
    }
    if(url.pathname==='/api/connection'&&req.method==='GET')return json(res,200,{...access.connection(principal),portfolioAccess:await portfolioAccess(req,principal),features:markets.features});
    if(url.pathname==='/api/access'&&req.method==='GET'){
      if(!principal.local)return json(res,403,{error:'请在主机的 localhost 界面查看连接凭据。'});
      return json(res,200,{...access.connection(principal),credentials:access.credentials});
    }
    if(url.pathname.startsWith('/api/accounts')&&!domesticFutures)return json(res,422,{error:'国内期货及账户行情已停用，原有配置仍保留。',code:'MARKET_DISABLED'});
    if(url.pathname==='/api/accounts'&&req.method==='GET')return json(res,200,{status:await accounts.status()});
    if(url.pathname.startsWith('/api/accounts/')){
      if(!principal.local)return json(res,403,{error:'账户配置和连接仅可在主机 localhost 页面操作。'});
      if(url.pathname==='/api/accounts/config'&&req.method==='GET')return json(res,200,{config:accounts.config,status:await accounts.status()});
      if(url.pathname==='/api/accounts/config'&&req.method==='PUT')return json(res,200,await accounts.save(await body(req)));
      if(url.pathname==='/api/accounts/connect'&&req.method==='POST')return json(res,200,{status:await accounts.connect()});
      if(url.pathname==='/api/accounts/disconnect'&&req.method==='POST')return json(res,200,{status:await accounts.disconnect()});
    }
    if(url.pathname==='/api/feed-status'&&req.method==='GET')return json(res,200,hub.snapshot());
    if(url.pathname==='/api/market-peer/verify'&&req.method==='GET'){
      if(!principal.local)return json(res,403,{error:'请在图桥主机的本机页面验证取数设备。'});
      const destination=peerVerificationUrl(url.searchParams.get('device')||'mac');
      res.writeHead(302,{'Location':destination||'/?settings=sources','Cache-Control':'no-store'});return res.end();
    }
    if(url.pathname==='/api/market-sources'&&req.method==='GET'){
      const result=await venueSourceStatus(url.searchParams.get('base')||'BTC',url.searchParams.get('interval')||'5m',url.searchParams.get('check')==='1');
      if(principal.local)for(const peer of result.devices.peers)peer.canVerify=Boolean(peerVerificationUrl(peer.id));
      return json(res,200,result);
    }
    if(url.pathname==='/api/market-standby'&&req.method==='GET'){
      const symbol=url.searchParams.get('symbol')||'',interval=url.searchParams.get('interval')||'5m';
      if(!/^[A-Z0-9.:_-]{1,40}$/.test(symbol)||!SUPPORTED_INTERVALS.includes(interval))return json(res,400,{error:'备用行情请求参数无效。'});
      return json(res,200,await standbyMarket(symbol,interval));
    }
    if(url.pathname==='/api/quote'&&req.method==='GET')return json(res,200,await quote(url.searchParams.get('symbol')||'BTCUSDT',Number(url.searchParams.get('waitMs')||8000)));
    if(req.method==='POST'&&['/api/research/indicators','/api/research/backtest'].includes(url.pathname))return json(res,200,await research.run(url.pathname.split('/').at(-1),await body(req)));
    const subscribe = req.method === 'GET' && subscriptionFor(url);
    if (subscribe) return serveEventStream(res, streams, subscribe);
    const room=url.searchParams.get('room')||'main';
    if(url.pathname==='/api/chart'&&req.method==='GET')return json(res,200,charts.get(room));
    if(url.pathname==='/api/chart/history'&&req.method==='GET'){
      const after=Number(url.searchParams.get('after')||0),limit=Number(url.searchParams.get('limit')||25);
      if(!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(limit)||limit<1||limit>100)return json(res,400,{error:'历史分页参数无效。'});
      return json(res,200,{roomId:room,changes:charts.history(room,after,limit)});
    }
    if(url.pathname==='/api/chart/operations'&&req.method==='POST')return json(res,200,charts.apply(room,await body(req),principal));
    if(url.pathname==='/api/workspace-sync'&&req.method==='GET')return json(res,200,workspace.settings());
    if(url.pathname==='/api/workspace-sync/adopt'&&req.method==='POST'){
      const value=await body(req),snapshot=await enqueueState(()=>adoptWorkspaceSettings(workspace,value,principal));
      refreshAlertDemand();return json(res,200,snapshot);
    }
    if(url.pathname==='/api/workspace-sync'&&req.method==='PATCH'){
      const value=await body(req),snapshot=await enqueueState(()=>patchWorkspaceSettings(workspace,value,principal));
      refreshAlertDemand();void priceAlerts.scan([...hub.quotes.values()]);return json(res,200,snapshot);
    }
    if(url.pathname==='/api/feeds/gold/free'){
      if(!principal.local)return json(res,403,{error:'请在本机页面配置免费黄金行情。'});
      if(req.method==='GET')return json(res,200,{sources:FREE_GOLD_SOURCES,history:freeGoldHistory});
      if(req.method==='POST'){
        const value=await body(req);
        if(!value||typeof value!=='object'||Array.isArray(value))return json(res,400,{error:'请求格式无效。'});
        if(value.watchlist!=null&&(!Array.isArray(value.watchlist)||value.watchlist.length>150||value.watchlist.some(symbol=>typeof symbol!=='string'||!/^[A-Z0-9.^=:_/-]{1,50}$/.test(symbol))))return json(res,400,{error:'自选清单格式无效。'});
        const watchlist=await enqueueState(async()=>{
          const saved=workspace.read();
          let merged;
          try{merged=mergeWatchlist(saved.watchlist||[],[...(value.watchlist||[]),...FREE_GOLD_SOURCES.map(row=>row.symbol)]).watchlist;}
          catch(error){throw Object.assign(error,{status:400});}
          workspace.write({...saved,watchlist:merged});return merged;
        });
        void prepareFreeGoldHistory().catch(()=>{});
        return json(res,200,{sources:FREE_GOLD_SOURCES,watchlist,history:freeGoldHistory});
      }
      return json(res,405,{error:'不支持的请求方法。'});
    }
    if (url.pathname === '/api/feeds/pyth') {
      if (!principal.local) return json(res, 403, { error: '请在本机页面配置 PYTH 数据授权。' });
      if (req.method === 'GET') return json(res, 200, { ...await pythFeed.status(), history: pythHistory });
      if (req.method === 'PUT') {
        const value = await body(req);
        const result = await pythFeed.save(value?.apiKey);
        void backfillPythHistory().catch(() => {});
        return json(res, 200, { ...result, history: pythHistory });
      }
      return json(res, 405, { error: '不支持的请求方法。' });
    }
    if (url.pathname === '/api/catalog') { await liveCatalog.refresh(); return json(res, 200, { results: markets.catalog(), meta: liveCatalog.meta() }); }
    if (url.pathname === '/api/candles/backfill' && req.method === 'POST') {
      if (!principal.local) return json(res, 403, { error: '补齐历史只在主机本机进行。' });
      const value = await body(req);
      const symbol = String(value?.symbol || '').trim().toUpperCase();
      const interval = String(value?.interval || '1d');
      markets.assertSymbol(symbol);
      if (!['1m','5m','15m','30m','1h','4h','1d','1w'].includes(interval)) return json(res, 400, { error: '周期无效。' });
      const result = await syncHistory({ symbol, interval, store: historyStore, fetchPage: args => fetchHistoryPage(args), pause: () => sleep(PAGE_GAP_MS) });
      return json(res, 200, result);
    }
    if (url.pathname === '/api/candles') return json(res, 200, await candles(url.searchParams));
    if (url.pathname === '/api/search'){
      await liveCatalog.refresh();
      const result=await markets.search((url.searchParams.get('q')||'').slice(0,80));
      return json(res,200,{...result,meta:{...result.meta,warnings:[...(result.meta?.warnings||[]),...liveCatalog.meta().warnings]}});
    }
    if (url.pathname === '/api/state' && req.method === 'GET') return json(res, 200,principal.local?workspace.read():{});
    if(url.pathname==='/api/alerts/channel'&&req.method==='GET'){
      return json(res,200,await channelStatus({readConfig:webhookConfig}));
    }
    if(url.pathname==='/api/alerts/log'&&req.method==='GET'){
      const after=Number(url.searchParams.get('after')||0),before=Number(url.searchParams.get('before')||Number.MAX_SAFE_INTEGER);
      if(!Number.isSafeInteger(after)||!Number.isSafeInteger(before)||after<0||before<0)return json(res,400,{error:'日志时间无效。'});
      return json(res,200,{entries:workspace.alertLog({after,before,limit:500})});
    }
    const restartMatch=/^\/api\/alerts\/([^/]+)\/restart$/.exec(url.pathname);
    if(restartMatch&&req.method==='POST'){
      if(!['owner','editor'].includes(principal.role))return json(res,403,{error:'只读终端不能重启警报。'});
      const value=await body(req);
      const alert=await enqueueState(()=>{const current=workspace.read();const next=restartPriceAlert(current,decodeURIComponent(restartMatch[1]),value.generation);workspace.write(current);return next;});
      refreshAlertDemand();return json(res,200,{alert,settings:workspace.settings()});
    }
    if(url.pathname==='/api/tv-local'&&req.method==='GET'){
      if(!principal.local)return json(res,403,{error:'本机 TradingView 库只在主机 localhost 页面读取。'});
      return json(res,200,scanTradingViewLocal(process.env,{listId:url.searchParams.get('list')}));
    }
    if(url.pathname==='/api/tv-local/library'&&req.method==='GET'){
      // owner = 本机或 tailnet 对端；凭据会话（editor/reader）仍只见空库。
      return json(res,200,principal.role==='owner'?charts.tradingViewLibrary():{lists:[],charts:[]});
    }
    if(url.pathname==='/api/tv-local/import'&&req.method==='POST'){
      if(!principal.local)return json(res,403,{error:'请在主机的 localhost 页面导入 TradingView。'});
      const value=await body(req);
      if(!value||typeof value!=='object'||Array.isArray(value))return json(res,400,{error:'导入参数无效。'});
      if(value.watchlist!==undefined||value.apply!==undefined)return json(res,409,{error:'刷新图桥后可将 TradingView 自选导入到独立列表。'});
      if(value.files!==undefined&&(!Array.isArray(value.files)||value.files.length<1||value.files.length>32||value.files.some(file=>typeof file?.name!=='string'||typeof file?.text!=='string')))return json(res,400,{error:'请选择 1 至 32 个 TradingView 文件。'});
      let source;
      if(value.files)source=parseTradingViewFiles(value.files);
      else{
        const local=scanTradingViewDesktopProfile();
        const desktop=await desktopBridge.importSnapshot();
        source={lists:[...local.lists,...desktop.lists],charts:[...local.charts,...desktop.charts],warnings:[...local.warnings,...desktop.warnings]};
        if(!source.lists.length)source.warnings.push('未读到完整的 TradingView 自选列表，可导入 TradingView 导出的 TXT。');
        if(!source.charts.length)source.warnings.push('未读到本机 TradingView 图表。');
      }
      const result=await enqueueState(()=>{
        const current=charts.get('main');
        const {operations,...report}=planTradingViewLibraryImport(source,charts.tradingViewLibrary(),current.state,markets.catalog());
        if(report.imported.lists||report.imported.charts)charts.importTradingView({library:report.library,operations,baseRevision:current.revision},principal);
        return report;
      });
      return json(res,200,result);
    }
    if(url.pathname==='/api/agent/status'&&req.method==='GET'){
      const config=await agentConfig(), status=publicAgentStatus(config);
      const common={configured:status.configured,gateway:status.gateway,model:status.model,canConfigure:principal.local,canRun:await canRunAgent(req,principal,config)};
      return json(res,200,principal.local?{...status,...common}:common);
    }
    if(url.pathname==='/api/agent/config'&&req.method==='PUT'){
      if(!principal.local)return json(res,403,{error:'只有主机本机可以修改模型网关。'});
      const value=await body(req);
      if(typeof value?.baseUrl!=='string' || typeof value.model!=='string' || !value.baseUrl.trim() || !value.model.trim())return json(res,400,{error:'请填写接口和模型名称。'});
      return json(res,200,publicAgentStatus(await enqueueState(()=>saveAgentConfig(value))));
    }
    if(url.pathname==='/api/chart/level-transfer' && req.method==='POST'){
      const value=await body(req);
      if (!value || typeof value.source!=='string' || typeof value.target!=='string' || (value.ai!=null && typeof value.ai!=='boolean')) return json(res,400,{error:'迁移请求无效。'});
      const config=value.ai ? await agentConfig() : null;
      if (config && !await canRunAgent(req,principal,config)) return json(res,403,{error:'AI 复核需要主机所有者或编辑凭据。'});
      return json(res,200,await previewTransfer(value,{catalog:markets.catalog(),candles,config}));
    }
    if(url.pathname==='/api/agent/studies'&&req.method==='GET'){
      const {symbol,interval,...range}=studyContext(Object.fromEntries(url.searchParams));
      const result={report:charts.agentStudy(symbol,interval,range)};
      if(range.lookback!==undefined)result.windows=charts.agentStudyWindows(symbol,interval);
      return json(res,200,result);
    }
    if(url.pathname==='/api/agent/studies'&&req.method==='POST'){
      const config=await agentConfig();
      if(!await canRunAgent(req,principal,config))return json(res,403,{error:'请用图桥编辑凭据或主机所有者的设备发起分析。'});
      const value=await body(req);
      if(!value || Object.keys(value).some(k=>!['symbol','interval','lookback','from','to'].includes(k)))return json(res,400,{error:'图表分析只接收行情代码与周期，以及所选的分析范围。'});
      const context=studyContext(value);
      markets.assertSymbol(context.symbol);
      return json(res,200,{report:await agentStudies.run(context,config)});
    }
    if(url.pathname==='/api/agent/annotate'&&req.method==='POST'){
      if(!principal.local)return json(res,403,{error:'Agent 标注只在主机 localhost 页面调用。'});
      const value=await body(req);
      const symbol=String(value?.symbol||'');
      const interval=String(value?.interval||'1d');
      markets.assertSymbol(symbol);
      if(!['1m','5m','15m','30m','1h','4h','1d','1w'].includes(interval))return json(res,400,{error:'周期无效。'});
      const config=value?.baseUrl||value?.model||value?.apiKey ? await enqueueState(()=>saveAgentConfig(value)) : await agentConfig();
      const market=await candles(new URLSearchParams({symbol,interval,limit:'80'}));
      const result=await requestAnnotations({config,symbol,interval,candles:market.candles});
      return json(res,200,result);
    }
    if(url.pathname==='/api/alerts/test'&&req.method==='POST'){
      if(!['owner','editor'].includes(principal.role))return json(res,403,{error:'只读终端不能发送飞书测试消息。'});
      const result=await deliverPriceNotice('【测试】图桥价格提醒通道。这不是真实价格触发。',{readConfig:webhookConfig,idempotencyKey:'shanhai-alert-test'});
      const reasonText={missing_webhook:'还没有配置飞书接收群。',invalid_config:'交易通知的飞书配置无效。',invalid_webhook:'飞书 webhook 格式无效。',upstream_unreachable:'飞书 webhook 连不上。',upstream_rejected:'飞书拒绝了测试消息。',cli_unavailable:'请核对交易群绑定的 CLI 配置和机器人身份。',cli_rejected:'未收到目标交易群的飞书消息回执。',confirmation_required:'飞书 CLI 要求再次确认后才能发送。'};
      return json(res,result.sent?200:503,{sent:Boolean(result.sent),reason:result.reason||'',channel:result.channel||'',messageId:result.messageId||'',...(result.sent?{}:{error:reasonText[result.reason]||'飞书测试没有发出。'})});
    }
    if (url.pathname === '/api/state' && req.method === 'PUT') {
      if(!principal.local)return json(res,403,{error:'远端个人偏好保存在浏览器；请通过协作接口编辑共享图表。'});
      const value = await body(req);
      if (!value || typeof value !== 'object' || Array.isArray(value)) return json(res, 400, { error: '工作区必须是 JSON 对象。' });
      const {watchlistBase,...next}=value;
      if(next.watchlist!==undefined&&!validWatchlist(next.watchlist)||watchlistBase!==undefined&&!validWatchlist(watchlistBase))return json(res,400,{error:'自选列表无效或超过 150 个。'});
      let savedWatchlist;
      await enqueueState(async () => {
        const old = workspace.read();
        // Older tabs still send entire workspaces. Once synchronized, those
        // snapshots must not replace settings changed on an up-to-date terminal.
        const shared=workspace.settings();
        if(shared.initialized)Object.assign(next,shared.fields);
        if(next.watchlist!==undefined){
          try{next.watchlist=validWatchlist(old.watchlist)?mergeSavedWatchlist(watchlistBase||[],next.watchlist,old.watchlist):next.watchlist;}catch(error){throw Object.assign(error,{status:400});}
        }
        workspace.write(mergeFiredAlerts(old,next));savedWatchlist=next.watchlist;
      });
      refreshAlertDemand();
      void priceAlerts.scan([...hub.quotes.values()]);
      return json(res, 200, { ok: true, savedAt: Date.now(),watchlist:savedWatchlist });
    }
    if (url.pathname.startsWith('/api/')) return json(res, 404, { error: '接口不存在。' });
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); } catch { return json(res, 400, { error: 'URL 无效。' }); }
    const dist = join(root, 'dist');
    const path = resolveStaticPath(dist, pathname);
    let contents;
    try { contents = await readFile(path); }
    catch (error) {
      if (error.code === 'ENOENT') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('文件不存在。首次运行请先执行 npm run build，再执行 npm start。');
      }
      throw error;
    }
    // TradingView exported SVGs often omit viewBox (only setting width="56" height="56"),
    // causing <img> at 18–20px to crop their light corner instead of scaling. Inject viewBox on serve.
    if (extname(path) === '.svg' && pathname.includes('/assets/logos/')) {
      const text = contents.toString('utf8');
      if (!/viewBox\s*=/i.test(text.slice(0, 400))) {
        const patched = text.replace(/<svg\b([^>]*?)\bwidth="(\d+(?:\.\d+)?)"([^>]*?)\bheight="(\d+(?:\.\d+)?)"/i,
          '<svg$1width="$2"$3height="$4" viewBox="0 0 $2 $4"');
        if (patched !== text) contents = Buffer.from(patched, 'utf8');
      }
    }
    // The Pine worker receives no network or document authority.
    const worker = /pine-worker[^/]*\.js$/.test(pathname);
    res.setHeader('Content-Security-Policy', worker
      ? "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'none'"
      : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self'; connect-src 'self'; frame-ancestors 'none'; object-src 'none'");
    res.writeHead(200, { 'Content-Type': mime[extname(path)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : contents);
  } catch (error) {
    console.error(`[${url.pathname.replace(/(\/hooks\/tradingview\/)\w+/, '$1[redacted]')}] ${error.message}`);
    if(res.headersSent){res.end();return;}
    json(res, error.status || 502, { error: error.message, code: error.code || 'REQUEST_FAILED',...(error.details?{details:error.details}:{}) });
  }
});
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? `端口 ${port} 已占用。现有终端可能已在运行：http://127.0.0.1:${port}` : error.message);
  process.exitCode = 1;
});
const closeEventSockets = attachEventSockets(server, access, subscriptionFor);
server.listen(port,host,()=>console.log(`ChartBridge · 图桥 — 本地交易研究工作台\nLocal: http://127.0.0.1:${port}\n${access.connection({role:'owner',local:true}).urls.map(url=>`LAN: ${url}`).join('\n')}\n数据目录: ${dataDir}\n局域网凭据请在本机页面的「协作」中查看。按 Ctrl+C 停止。`));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,async()=>{clearInterval(tvDemandTimer);clearInterval(notifications.timer);try{alertCandleUnsub?.();}catch{}priceAlerts.close();await equationNews.stop().catch(()=>{});tvFeed.close();hub.close();closeMarketPeer();await accounts?.disconnect();closeEventSockets();for(const stream of streams)stream.destroy();server.close(()=>{notifications.close();charts.close();workspace.close();process.exit(0);});server.closeIdleConnections();});
