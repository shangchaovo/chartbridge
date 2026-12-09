import { EventEmitter } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import WebSocket from 'ws';
import { resolveAssetGraph } from './asset-graph.mjs';

export const DEFAULT_EQUATION_WS_URL = 'wss://api.eqn.news/public/ws';
export const DEFAULT_EQUATION_REST_URL = 'https://api.eqn.news/public/v1/news';

export const EQUATION_CHANNELS = Object.freeze({
  main: { key: 'main', label: '方程式新闻', group: 'main' },
  tradfi: { key: 'tradfi', label: '方程式财经', group: 'tradfi' },
  tfmoves: { key: 'tfmoves', label: '美股重大行情', group: 'tradfi' },
  binance: { key: 'binance', label: '币安公告', group: 'exchange' },
  korea: { key: 'korea', label: '韩所监控', group: 'exchange' },
  tier2: { key: 'tier2', label: '二线交易所', group: 'exchange' },
  tier3: { key: 'tier3', label: '三线交易所', group: 'exchange' },
  alpha: { key: 'alpha', label: '币安Alpha', group: 'exchange' },
  hl: { key: 'hl', label: 'Hyperliquid', group: 'exchange' },
  earn: { key: 'earn', label: '理财提醒', group: 'exchange' },
  pricechange: { key: 'pricechange', label: '价格异动', group: 'monitor' },
  major: { key: 'major', label: '加密重大行情', group: 'monitor' },
  oi: { key: 'oi', label: 'OI价格异动', group: 'monitor' },
  cz: { key: 'cz', label: 'CZ&何一', group: 'figures' },
  elon: { key: 'elon', label: '马斯克推文', group: 'figures' },
});

export const EQUATION_CHANNEL_GROUPS = Object.freeze({
  all: Object.keys(EQUATION_CHANNELS),
  main: ['main'],
  tradfi: ['tradfi', 'tfmoves'],
  exchange: ['binance', 'korea', 'tier2', 'tier3', 'alpha', 'hl', 'earn'],
  monitor: ['oi', 'pricechange', 'major'],
  figures: ['cz', 'elon'],
});

const ASSET_TEXT_ALIASES = Object.freeze({
  BTC: ['BITCOIN', '比特币', '大饼'],
  ETH: ['ETHEREUM', '以太坊'],
  SOL: ['SOLANA'],
  BNB: ['BINANCE COIN'],
  XRP: ['RIPPLE', '瑞波'],
  DOGE: ['DOGECOIN', '狗狗币'],
  MU: ['MICRON', '美光'],
  NVDA: ['NVIDIA', '英伟达'],
  TSLA: ['TESLA', '特斯拉'],
  AAPL: ['APPLE', '苹果'],
  MSFT: ['MICROSOFT', '微软'],
  AMZN: ['AMAZON', '亚马逊'],
  META: ['META PLATFORMS'],
  GOOGL: ['ALPHABET', 'GOOGLE', '谷歌'],
  AMD: ['ADVANCED MICRO DEVICES'],
  AVGO: ['BROADCOM', '博通'],
  MRVL: ['MARVELL'],
  PANW: ['PALO ALTO'],
  CRWD: ['CROWDSTRIKE'],
  VRT: ['VERTIV'],
  XAU: ['GOLD', '黄金', '现货黄金', 'XAUUSD'],
  SPX: ['S&P 500', '标普500', '标普'],
  IXIC: ['NASDAQ', '纳斯达克', '纳指'],
});

const SECTOR_KEYWORDS = Object.freeze({
  semiconductors_memory: /\b(semiconductor|memory|dram|nand|hbm|micron|chip|chips|foundry|wafer)\b|半导体|存储芯片|内存|晶圆/i,
  ai_asic: /\b(semiconductor|ai chip|gpu|asic|nvidia|broadcom|marvell|amd|data center)\b|算力|芯片|半导体|数据中心/i,
  cpo_optics: /\b(optics|transceiver|cpo|photonics|networking)\b|光模块|光通信/i,
  liquid_cooling: /\b(liquid cooling|thermal|data center|ai infra|server)\b|液冷|数据中心|服务器/i,
  power_energy: /\b(nuclear|power grid|electricity|data center power|energy)\b|核电|电力|能源/i,
  cybersecurity: /\b(cybersecurity|security software|ransomware|zero trust|firewall)\b|网络安全|网安/i,
  healthcare_glp1: /\b(glp-1|obesity|weight loss|pharma|fda)\b|减肥药|医药/i,
  crypto_major: /\b(crypto|bitcoin etf|spot etf|stablecoin|defi|sec crypto|digital asset)\b|加密|比特币ETF|稳定币/i,
  precious_metals: /\b(gold|bullion|precious metal|treasury yield|dxy|dollar index)\b|黄金|贵金属|美债|美元指数/i,
});

const MACRO_RE = /\b(fomc|cpi|pce|nfp|fed|federal reserve|powell|tariff|tariffs|trump|treasury|rate cut|rate hike|inflation|recession|payroll|gdp|ecb|boj|nasdaq|s&p\s*500|dow jones|wall street)\b|美联储|鲍威尔|通胀|降息|加息|关税|特朗普|非农|议息|利率决议|美股|纳指|标普|道指/i;

const HIGH_SEVERITY_HARD_RE = /\b(hack|hacked|exploit|exploited|drained|delist|delisting|bankrupt|bankruptcy|insolvent|sec lawsuit|sues|indicted|arrested|fomc|cpi|pce|nfp|emergency rate|tariff|tariffs|war|missile|sanction|halt|halted)\b|被盗|黑客|攻击|漏洞|下架|破产|起诉|逮捕|美联储|利率决议|非农|关税|停牌|紧急/i;
const HIGH_SEVERITY_SOFT_RE = /\b(will list|listing|upbit|bithumb|binance futures|hyperliquid|etf approved|etf approval|buyback|earnings|guidance)\b|上线|上币|永续合约|现货交易|获批|财报|回购/i;

const BULLISH_RE = /\b(will list|lists|listing|etf inflow|inflows|approved|approval|rate cut|dovish|beat|beats|raises guidance|upgrade|upgraded|buyback|longs building|surge|surges|breakout|rally|partnership|accumulation|invests|raises \$)\b|上线|上币|获批|净流入|降息|鸽派|超预期|上调|回购|多头进场|大涨|拉升|突破|增持|战略合作/i;
const BEARISH_RE = /\b(delist|delisting|hack|hacked|exploit|drained|sec sues|lawsuit|outflow|outflows|rate hike|hawkish|miss|misses|cuts guidance|downgrade|downgraded|tariff|tariffs|liquidation|liquidated|shorts building|plunge|plunges|crash|dump|ban|banned|layoffs|bankruptcy|investigation|probe)\b|下架|被盗|黑客|攻击|起诉|净流出|加息|鹰派|不及预期|下调|关税|爆仓|清算|空头|暴跌|大跌|崩盘|禁止|裁员|破产|调查/i;

const KNOWN_EXTRACTED_TICKERS = new Set([
  'BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'SUI', 'TON', 'LTC',
  'AAVE', 'UNI', 'ARB', 'OP', 'HYPE', 'PEPE', 'WIF', 'TAO', 'ENA', 'ONDO', 'ALGO', 'PAXG',
  'MU', 'NVDA', 'TSLA', 'AAPL', 'MSFT', 'AMZN', 'META', 'GOOGL', 'AMD', 'AVGO', 'MRVL',
  'INTC', 'ARM', 'TSM', 'ASML', 'PANW', 'CRWD', 'FTNT', 'ZS', 'VRT', 'GEV', 'SMCI', 'DELL',
  'PLTR', 'COIN', 'MSTR', 'SPY', 'QQQ', 'SMH', 'XAU', 'XAG',
]);

const finite = v => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function validateHttpUrl(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
  } catch {}
  return null;
}

function normalizeTimestampMs(raw) {
  if (finite(raw) && raw > 0) {
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const asNum = Number(raw.trim());
    if (Number.isFinite(asNum) && asNum > 0) {
      return asNum < 1e12 ? Math.round(asNum * 1000) : Math.round(asNum);
    }
    const parsed = Date.parse(raw.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return Date.now();
}

function normalizeTitleKey(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, 140);
}

function extractAiSummary(ai) {
  if (!ai || typeof ai !== 'object') return null;
  const points = [];
  const push = (val) => {
    const s = String(val || '').replace(/\s+/g, ' ').trim();
    if (s && !points.includes(s)) points.push(s.slice(0, 260));
  };
  if (Array.isArray(ai.summary?.points)) {
    for (const p of ai.summary.points) {
      if (typeof p === 'string') push(p);
      else if (p && typeof p === 'object') push(p.zh || p.en);
    }
  }
  if (Array.isArray(ai.overview?.zh?.paragraphs)) {
    for (const p of ai.overview.zh.paragraphs.slice(0, 2)) push(p?.text || p);
  } else if (Array.isArray(ai.overview?.en?.paragraphs)) {
    for (const p of ai.overview.en.paragraphs.slice(0, 2)) push(p?.text || p);
  }
  if (typeof ai.notice === 'string') push(ai.notice);
  return points.length ? points.slice(0, 5) : null;
}

function extractCoins(rawCoins, text) {
  const out = new Set();
  const addCoin = (c) => {
    const clean = String(c || '').trim().toUpperCase().replace(/^\$/, '').replace(/(?:USDT|USDC|USD1|FDUSD|BUSD|PERP|\.P)$/, '');
    if (clean && /^[A-Z0-9]{1,12}$/.test(clean) && !['USD', 'USDT', 'USDC', 'THE', 'AND', 'FOR', 'NEW', 'ALL', 'NOW'].includes(clean)) {
      out.add(clean === 'XBT' ? 'BTC' : clean);
    }
  };
  if (Array.isArray(rawCoins)) {
    for (const c of rawCoins) addCoin(c);
  }
  const combined = String(text || '');
  // Match $TICKER or [SYMBOLUSDT]
  for (const m of combined.matchAll(/\$([A-Z]{2,8})\b/g)) addCoin(m[1]);
  for (const m of combined.matchAll(/\[([A-Z0-9]{2,14})(?:USDT|USDC|USD1|\.P)?\]/g)) addCoin(m[1]);
  // Match known tickers with strict word boundaries
  for (const m of combined.matchAll(/\b([A-Z]{2,6})\b/g)) {
    if (KNOWN_EXTRACTED_TICKERS.has(m[1])) addCoin(m[1]);
  }
  return [...out];
}

function classifyItem({ text, channels, aiType }) {
  const chSet = new Set(channels);
  let category = 'market';
  if (aiType === 'delisting' || /\bdelist|delisting\b|下架/i.test(text)) category = 'delisting';
  else if (aiType === 'listing' || chSet.has('binance') || chSet.has('korea') || chSet.has('alpha') || chSet.has('hl') || /\b(will list|listing)\b|上线|上币/i.test(text)) category = 'listing';
  else if (/\b(hack|hacked|exploit|exploited|drained)\b|被盗|黑客|攻击|漏洞/i.test(text)) category = 'hack_risk';
  else if (/\b(sec|cftc|lawsuit|regulator|regulation|sanction|ban)\b|监管|起诉|制裁/i.test(text)) category = 'regulation';
  else if (chSet.has('oi') || /\b(open interest|oi)\b|未平仓合约/i.test(text)) category = 'oi_anomaly';
  else if (chSet.has('tfmoves')) category = 'equity_move';
  else if (chSet.has('tradfi') || MACRO_RE.test(text)) category = 'macro';

  let sentiment = 0;
  const bullHits = (text.match(new RegExp(BULLISH_RE.source, 'gi')) || []).length;
  const bearHits = (text.match(new RegExp(BEARISH_RE.source, 'gi')) || []).length;
  if (category === 'delisting' || category === 'hack_risk') {
    sentiment = -0.75;
  } else if (bullHits > 0 || bearHits > 0) {
    sentiment = clamp((bullHits - bearHits) * 0.35, -0.85, 0.85);
  } else if (category === 'listing') {
    sentiment = 0.45;
  }

  // Check percentage spike for OI/price moves (e.g. +22.0% or -12%)
  const pctMatches = [...text.matchAll(/([+-]?\d+(?:\.\d+)?)\s*%/g)].map(m => Number(m[1])).filter(Number.isFinite);
  const maxAbsPct = pctMatches.length ? Math.max(...pctMatches.map(Math.abs)) : 0;
  if (sentiment === 0 && (chSet.has('pricechange') || chSet.has('major') || chSet.has('tfmoves') || chSet.has('oi')) && pctMatches.length) {
    const firstPct = pctMatches[0];
    if (firstPct >= 3) sentiment = clamp(firstPct / 20, 0.2, 0.7);
    else if (firstPct <= -3) sentiment = clamp(firstPct / 20, -0.7, -0.2);
  }

  const isHardHigh = HIGH_SEVERITY_HARD_RE.test(text);
  const isSoftHigh = HIGH_SEVERITY_SOFT_RE.test(text)
    || (chSet.has('oi') && maxAbsPct >= 20)
    || ((chSet.has('major') || chSet.has('tfmoves') || chSet.has('pricechange')) && maxAbsPct >= 8);
  const severity = (isHardHigh || isSoftHigh) ? 'high' : 'normal';

  return { category, sentiment: Number(sentiment.toFixed(3)), severity };
}

export function normalizeEquationItem(raw, rawType = 'rest', now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const no = Number.isSafeInteger(Number(raw.no)) && Number(raw.no) > 0 ? Number(raw.no) : null;
  const zhRaw = raw.zh ?? raw.titleZh;
  const enRaw = raw.en ?? raw.titleEn ?? raw.news_title;
  const titleZh = typeof zhRaw === 'string' && zhRaw.trim() ? zhRaw.trim() : null;
  const titleEn = typeof enRaw === 'string' && enRaw.trim() ? enRaw.trim() : null;
  const fallbackTitle = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : null;
  const title = titleZh || titleEn || fallbackTitle;
  if (!title) return null;

  const rawChannels = Array.isArray(raw.channels) && raw.channels.length
    ? raw.channels.map(c => String(c || '').trim().toLowerCase()).filter(Boolean)
    : (rawType === 'ws' ? ['main'] : ['main']);
  const channels = [...new Set(rawChannels)];
  const primaryChannel = channels[0] || 'main';

  const sourceName = String(raw.source || raw.source_name || raw.sourceName || EQUATION_CHANNELS[primaryChannel]?.label || 'EquationNews').trim();
  const url = validateHttpUrl(raw.url);
  const sourceUrl = validateHttpUrl(raw.source_url ?? raw.sourceUrl);
  const publishedAt = normalizeTimestampMs(raw.time ?? raw.timestamp ?? raw.publishedAt ?? now);
  const receivedAt = normalizeTimestampMs(raw.receivedAt ?? now);

  const combinedText = [titleZh, titleEn, fallbackTitle].filter(Boolean).join(' ');
  const coins = extractCoins(raw.coins ?? raw.coins_included, combinedText);
  const aiSummary = Array.isArray(raw.aiSummary) ? raw.aiSummary : extractAiSummary(raw.ai);
  const { category, sentiment, severity } = classifyItem({
    text: combinedText,
    channels,
    aiType: raw.ai?.summary?.type,
  });

  const idSeed = no !== null
    ? `no:${no}`
    : `${url || sourceUrl || normalizeTitleKey(titleEn || title)}:${Math.round(publishedAt / 120_000)}`;
  const id = typeof raw.id === 'string' && raw.id
    ? raw.id
    : (no !== null ? `eqn-${no}` : createHash('sha256').update(idSeed).digest('hex').slice(0, 16));

  return {
    id,
    no,
    source: 'EQUATION',
    sourceName,
    channels,
    primaryChannel,
    title,
    titleZh,
    titleEn,
    url,
    sourceUrl,
    publishedAt,
    receivedAt,
    coins,
    category,
    sentiment,
    severity,
    aiSummary,
    rawType: rawType === 'ws' ? 'ws' : 'rest',
  };
}

function titlesLikelySame(a, b) {
  const keysA = [a.titleEn, a.titleZh, a.title].map(normalizeTitleKey).filter(Boolean);
  const keysB = [b.titleEn, b.titleZh, b.title].map(normalizeTitleKey).filter(Boolean);
  for (const ka of keysA) {
    for (const kb of keysB) {
      if (ka === kb) return true;
      if (ka.length >= 16 && kb.length >= 16 && (ka.includes(kb) || kb.includes(ka))) return true;
    }
  }
  return false;
}

function isSameStory(existing, incoming) {
  if (existing.no !== null && incoming.no !== null && existing.no === incoming.no) return true;
  if (existing.id === incoming.id) return true;
  const existingUrls = new Set([existing.url, existing.sourceUrl].filter(Boolean));
  if ((incoming.url && existingUrls.has(incoming.url)) || (incoming.sourceUrl && existingUrls.has(incoming.sourceUrl))) {
    return true;
  }
  if (Math.abs(existing.publishedAt - incoming.publishedAt) <= 120_000 && titlesLikelySame(existing, incoming)) {
    return true;
  }
  return false;
}

function mergeStory(existing, incoming) {
  const channels = [...new Set([...(existing.channels || []), ...(incoming.channels || [])])];
  const coins = [...new Set([...(existing.coins || []), ...(incoming.coins || [])])];
  const titleZh = incoming.titleZh || existing.titleZh || null;
  const titleEn = incoming.titleEn || existing.titleEn || null;
  const title = titleZh || titleEn || incoming.title || existing.title;
  const aiSummary = incoming.aiSummary?.length ? incoming.aiSummary : existing.aiSummary || null;
  const combinedText = [titleZh, titleEn, title].filter(Boolean).join(' ');
  const reclassified = classifyItem({ text: combinedText, channels, aiType: null });

  // Preserve existing.id so SSE UI consumers keyed by id update in-place without duplicating
  return {
    ...existing,
    no: incoming.no ?? existing.no,
    sourceName: incoming.rawType === 'rest' && incoming.sourceName ? incoming.sourceName : existing.sourceName,
    channels,
    primaryChannel: channels[0] || existing.primaryChannel,
    title,
    titleZh,
    titleEn,
    url: incoming.url || existing.url,
    sourceUrl: incoming.sourceUrl || existing.sourceUrl,
    publishedAt: existing.no === null && incoming.no !== null ? incoming.publishedAt : Math.min(existing.publishedAt, incoming.publishedAt),
    coins,
    aiSummary,
    category: reclassified.category,
    sentiment: reclassified.sentiment,
    severity: existing.severity === 'high' || incoming.severity === 'high' ? 'high' : reclassified.severity,
    rawType: incoming.rawType === 'rest' ? 'rest' : existing.rawType,
  };
}

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return null;
  const asSec = Number(headerVal);
  if (Number.isFinite(asSec) && asSec > 0) return clamp(Math.round(asSec * 1000), 2000, 120_000);
  const asDate = Date.parse(headerVal);
  if (Number.isFinite(asDate)) {
    const diff = asDate - Date.now();
    if (diff > 0) return clamp(diff, 2000, 120_000);
  }
  return null;
}

/**
 * Match Equation News items against any ChartBridge symbol via AssetGraph.
 * Returns matched items with non-breaking `matchKind: 'direct' | 'sector' | 'macro'`.
 */
export function matchNewsForSymbol(items, symbol, catalog = []) {
  if (!Array.isArray(items) || !items.length) return [];
  const rawSym = String(symbol || '').trim();
  if (!rawSym) return items.slice();

  const graph = resolveAssetGraph(rawSym, catalog);
  const directTickers = new Set([
    graph.ticker,
    graph.equity,
    graph.optionsUnderlying,
    graph.fundingSymbol?.replace(/(?:USDT|USDC|USD1)$/, ''),
  ].filter(Boolean).map(v => String(v).toUpperCase().replace(/\.HK$|\.US$/, '')));

  const textTerms = new Set([...directTickers]);
  for (const t of directTickers) {
    for (const alias of ASSET_TEXT_ALIASES[t] || []) textTerms.add(alias);
  }
  const escapedTerms = [...textTerms]
    .filter(t => t.length >= 2)
    .map(t => {
      const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return /^[A-Z0-9]+$/.test(t) ? `(?<![A-Z0-9])${esc}(?![A-Z0-9])` : esc;
    });
  const directRe = escapedTerms.length ? new RegExp(escapedTerms.join('|'), 'i') : null;
  const sectorRe = SECTOR_KEYWORDS[graph.sector] || null;

  const matched = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const itemCoins = new Set((item.coins || []).map(c => String(c).toUpperCase()));
    const text = [item.titleZh, item.titleEn, item.title, ...(item.aiSummary || [])].filter(Boolean).join(' ');
    const channels = new Set(item.channels || [item.primaryChannel]);

    let matchKind = null;
    for (const t of directTickers) {
      if (itemCoins.has(t)) { matchKind = 'direct'; break; }
    }
    if (!matchKind && directRe && directRe.test(text)) {
      matchKind = 'direct';
    }
    if (!matchKind && sectorRe && sectorRe.test(text)) {
      matchKind = 'sector';
    }
    if (!matchKind && (channels.has('tradfi') || channels.has('tfmoves') || item.category === 'macro') && MACRO_RE.test(text)) {
      matchKind = 'macro';
    }

    if (matchKind) {
      matched.push({ ...item, matchKind });
    }
  }
  return matched;
}

export function createEquationNewsService({
  dataDir = null,
  wsUrl = DEFAULT_EQUATION_WS_URL,
  restUrl = DEFAULT_EQUATION_REST_URL,
  enabled = true,
  maxItems = 300,
  pollIntervalMs = 8000,
  heartbeatIntervalMs = 30_000,
  fetchImpl = globalThis.fetch,
  WebSocketImpl = WebSocket,
  logger = null,
} = {}) {
  const emitter = new EventEmitter();
  const persistPath = dataDir ? join(dataDir, 'equation-news.json') : null;

  let items = [];
  let running = false;
  let ws = null;
  let wsState = enabled ? 'closed' : 'disabled';
  let restState = enabled ? 'idle' : 'disabled';
  let connectedAt = null;
  let lastMessageAt = null;
  let lastPollAt = null;
  let lastPongAt = null;
  let totalReceived = 0;
  let lastError = null;
  let lastEtag = null;

  let reconnectAttempt = 0;
  let reconnectTimer = null;
  let heartbeatTimer = null;
  let pollTimer = null;
  let saveTimer = null;
  let pollingInFlight = false;
  let nextPollNotBefore = 0;

  function computeState() {
    if (!enabled) return 'disabled';
    if (!running) return 'stopped';
    if (wsState === 'connected') return 'connected';
    if (restState === 'ok') return 'polling';
    if (wsState === 'reconnecting' || wsState === 'connecting') return 'reconnecting';
    return 'degraded';
  }

  function status() {
    return {
      state: computeState(),
      wsState,
      restState,
      enabled: Boolean(enabled),
      connectedAt,
      lastMessageAt,
      lastPollAt,
      totalReceived,
      buffered: items.length,
      lastError,
      wsUrl,
      restUrl,
    };
  }

  function emitStatus() {
    emitter.emit('status', status());
  }

  function sortAndTrim() {
    items.sort((a, b) => (b.publishedAt - a.publishedAt) || ((b.no || 0) - (a.no || 0)) || (b.receivedAt - a.receivedAt));
    if (items.length > maxItems) items = items.slice(0, maxItems);
  }

  async function saveNow() {
    if (!persistPath) return;
    try {
      await mkdir(dataDir, { recursive: true });
      const tmp = `${persistPath}.${randomUUID()}.tmp`;
      await writeFile(tmp, JSON.stringify({ version: 1, savedAt: Date.now(), items }, null, 2), 'utf8');
      await rename(tmp, persistPath);
    } catch (err) {
      logger?.warn?.('[equation-news] persist failed:', err?.message || err);
    }
  }

  function scheduleSave() {
    if (!persistPath || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveNow();
    }, 1500);
    saveTimer.unref?.();
  }

  async function loadPersisted() {
    if (!persistPath) return 0;
    try {
      const raw = await readFile(persistPath, 'utf8');
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed?.items) ? parsed.items : Array.isArray(parsed) ? parsed : [];
      let loaded = 0;
      for (const entry of list) {
        const norm = normalizeEquationItem(entry, entry.rawType || 'rest');
        if (!norm) continue;
        if (!items.some(existing => isSameStory(existing, norm))) {
          items.push(norm);
          loaded++;
        }
      }
      sortAndTrim();
      return loaded;
    } catch {
      return 0;
    }
  }

  function ingestItem(raw, rawType = 'rest', { silent = false } = {}) {
    const incoming = normalizeEquationItem(raw, rawType);
    if (!incoming) return null;

    const idx = items.findIndex(existing => isSameStory(existing, incoming));
    if (idx >= 0) {
      const prev = items[idx];
      const merged = mergeStory(prev, incoming);
      const changed =
        merged.no !== prev.no ||
        merged.titleZh !== prev.titleZh ||
        merged.titleEn !== prev.titleEn ||
        merged.channels.length !== prev.channels.length ||
        Boolean(merged.aiSummary?.length && !prev.aiSummary?.length);
      items[idx] = merged;
      if (changed) {
        sortAndTrim();
        scheduleSave();
        if (!silent) emitter.emit('news', merged);
      }
      return { item: merged, created: false, updated: changed };
    }

    items.push(incoming);
    totalReceived++;
    lastMessageAt = Date.now();
    sortAndTrim();
    scheduleSave();
    if (!silent) emitter.emit('news', incoming);
    return { item: incoming, created: true, updated: false };
  }

  async function pollOnce() {
    if (!enabled || !restUrl || typeof fetchImpl !== 'function' || pollingInFlight) return { ok: false, skipped: true };
    if (Date.now() < nextPollNotBefore) return { ok: false, rateLimited: true };

    pollingInFlight = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const sep = restUrl.includes('?') ? '&' : '?';
      const targetUrl = `${restUrl}${sep}channel=all&limit=50`;
      const headers = { Accept: 'application/json' };
      if (lastEtag) headers['If-None-Match'] = lastEtag;

      const res = await fetchImpl(targetUrl, { headers, signal: controller.signal });
      lastPollAt = Date.now();

      if (res.status === 304) {
        restState = 'ok';
        lastError = null;
        emitStatus();
        return { ok: true, notModified: true, added: 0 };
      }

      if (res.status === 429 || res.status === 503) {
        const retryMs = parseRetryAfterMs(res.headers?.get?.('retry-after')) ?? 15_000;
        nextPollNotBefore = Date.now() + retryMs;
        restState = 'rate_limited';
        lastError = `HTTP ${res.status} (retry after ${Math.round(retryMs / 1000)}s)`;
        emitStatus();
        return { ok: false, status: res.status, retryMs };
      }

      if (!res.ok) {
        restState = 'error';
        lastError = `REST HTTP ${res.status}`;
        emitStatus();
        return { ok: false, status: res.status };
      }

      const etag = res.headers?.get?.('etag');
      if (etag) lastEtag = etag;

      const payload = await res.json();
      const rows = Array.isArray(payload?.items) ? payload.items : [];
      let added = 0;
      let updated = 0;
      // Process oldest-to-newest so newest triggers latest events
      for (const row of [...rows].reverse()) {
        const r = ingestItem(row, 'rest');
        if (r?.created) added++;
        else if (r?.updated) updated++;
      }
      restState = 'ok';
      lastError = null;
      emitStatus();
      return { ok: true, added, updated, total: rows.length };
    } catch (err) {
      restState = 'error';
      lastError = err?.name === 'AbortError' ? 'REST poll timeout' : (err?.message || 'REST poll failed');
      emitStatus();
      return { ok: false, error: lastError };
    } finally {
      clearTimeout(timer);
      pollingInFlight = false;
    }
  }

  function schedulePoll(delayMs = pollIntervalMs) {
    if (!running || !enabled) return;
    if (pollTimer) clearTimeout(pollTimer);
    const wait = Math.max(delayMs, Math.max(0, nextPollNotBefore - Date.now()));
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      await pollOnce();
      schedulePoll(pollIntervalMs);
    }, wait);
    pollTimer.unref?.();
  }

  function clearWsTimers() {
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  }

  function handleWsMessage(data) {
    const text = typeof data === 'string'
      ? data
      : Buffer.isBuffer(data)
        ? data.toString('utf8')
        : ArrayBuffer.isView(data)
          ? Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8')
          : String(data ?? '');
    const trimmed = text.trim();
    if (!trimmed) return;
    if (trimmed === 'pong') {
      lastPongAt = Date.now();
      return;
    }
    try {
      const parsed = JSON.parse(trimmed);
      ingestItem(parsed, 'ws');
    } catch (err) {
      logger?.warn?.('[equation-news] invalid ws frame:', err?.message || err);
    }
  }

  function scheduleReconnect(closeCode) {
    if (!running || !enabled) return;
    if (reconnectTimer) return;
    wsState = 'reconnecting';
    emitStatus();

    let baseMs = Math.min(30_000, 1000 * Math.pow(2, reconnectAttempt));
    if (closeCode === 1008) baseMs = Math.max(baseMs, 10_000);
    else if (closeCode === 1012) baseMs = clamp(baseMs, 1000, 5000);
    else if (closeCode === 1013) baseMs = Math.max(baseMs, 5000);
    reconnectAttempt = Math.min(reconnectAttempt + 1, 6);
    const jitter = Math.round(Math.random() * 500);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectWs();
    }, baseMs + jitter);
    reconnectTimer.unref?.();
  }

  function connectWs() {
    if (!running || !enabled || !wsUrl || typeof WebSocketImpl !== 'function') return;
    clearWsTimers();
    wsState = 'connecting';
    emitStatus();
    let socket;
    try {
      socket = new WebSocketImpl(wsUrl);
    } catch (err) {
      lastError = err?.message || 'WS construct failed';
      scheduleReconnect(1006);
      return;
    }
    ws = socket;

    const onOpen = () => {
      if (ws !== socket) return;
      reconnectAttempt = 0;
      wsState = 'connected';
      connectedAt = Date.now();
      lastPongAt = Date.now();
      lastError = null;
      emitStatus();
      heartbeatTimer = setInterval(() => {
        try {
          if (ws === socket && socket.readyState === 1) socket.send('ping');
        } catch {}
      }, heartbeatIntervalMs);
      heartbeatTimer.unref?.();
    };

    const onMessage = (rawOrEvent) => {
      if (ws !== socket) return;
      const payload = rawOrEvent && typeof rawOrEvent === 'object' && 'data' in rawOrEvent ? rawOrEvent.data : rawOrEvent;
      handleWsMessage(payload);
    };

    const onError = (err) => {
      if (ws !== socket) return;
      lastError = err?.message || 'WS error';
    };

    const onClose = (codeOrEvent) => {
      if (ws !== socket) return;
      ws = null;
      clearWsTimers();
      const code = typeof codeOrEvent === 'number' ? codeOrEvent : codeOrEvent?.code;
      if (!running) {
        wsState = 'closed';
        emitStatus();
        return;
      }
      scheduleReconnect(code);
    };

    if (typeof socket.on === 'function') {
      socket.on('open', onOpen);
      socket.on('message', onMessage);
      socket.on('error', onError);
      socket.on('close', onClose);
    } else {
      socket.addEventListener?.('open', onOpen);
      socket.addEventListener?.('message', onMessage);
      socket.addEventListener?.('error', onError);
      socket.addEventListener?.('close', onClose);
    }
  }

  async function start() {
    if (!enabled) {
      wsState = 'disabled';
      restState = 'disabled';
      emitStatus();
      return status();
    }
    if (running) return status();
    running = true;
    await loadPersisted();
    connectWs();
    // Immediate cold-start REST backfill across all 15 channels, then schedule polling
    pollOnce().finally(() => schedulePoll(pollIntervalMs));
    return status();
  }

  async function stop() {
    running = false;
    clearWsTimers();
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (ws) {
      const sock = ws;
      ws = null;
      try { sock.close?.(); } catch {}
    }
    wsState = enabled ? 'closed' : 'disabled';
    emitStatus();
    await saveNow();
  }

  function list({ symbol = '', channel = '', channelGroup = '', query = '', limit = 40, since = 0, severity = '', catalog = [] } = {}) {
    let out = items.slice();

    if (symbol) {
      out = matchNewsForSymbol(out, symbol, catalog);
    }

    // Channel group filter (e.g. 'tradfi', 'exchange', 'monitor', 'figures', 'main')
    const grp = String(channelGroup || '').trim().toLowerCase();
    if (grp && grp !== 'all' && EQUATION_CHANNEL_GROUPS[grp]) {
      const allowed = new Set(EQUATION_CHANNEL_GROUPS[grp]);
      out = out.filter(it => (it.channels || [it.primaryChannel]).some(ch => allowed.has(ch)));
    }

    // Explicit channel filter (single or comma-separated e.g. 'binance,korea,hl')
    const chStr = String(channel || '').trim().toLowerCase();
    if (chStr && chStr !== 'all') {
      const allowed = new Set(chStr.split(',').map(s => s.trim()).filter(Boolean));
      out = out.filter(it => (it.channels || [it.primaryChannel]).some(ch => allowed.has(ch)));
    }

    if (severity) {
      const sev = String(severity).trim().toLowerCase();
      out = out.filter(it => it.severity === sev);
    }

    const sinceNum = Number(since);
    if (Number.isFinite(sinceNum) && sinceNum > 0) {
      out = out.filter(it => it.publishedAt > sinceNum);
    }

    const q = String(query || '').trim().toLowerCase();
    if (q) {
      out = out.filter(it => {
        const hay = [it.title, it.titleZh, it.titleEn, it.sourceName, ...(it.coins || []), ...(it.aiSummary || [])]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return hay.includes(q);
      });
    }

    const max = clamp(Number(limit) || 40, 1, maxItems);
    return out.slice(0, max);
  }

  return {
    start,
    stop,
    list,
    status,
    ingestItem,
    pollOnce,
    loadPersisted,
    flush: saveNow,
    on: emitter.on.bind(emitter),
    off: emitter.off.bind(emitter),
    once: emitter.once.bind(emitter),
    removeListener: emitter.removeListener.bind(emitter),
  };
}
