import { readFile } from 'node:fs/promises';
import { resolveAssetGraph, symbolMatchesAsset } from './asset-graph.mjs';

const DEFAULT_TIMEOUTS = Object.freeze({
  localMs: 3000,
  externalMs: 8000,
  healthMs: 6000,
});

const DEFAULT_TTLS = Object.freeze({
  technical: 15_000,
  portfolio_derivatives: 20_000,
  sentiment_research: 120_000,
  options_positioning: 60_000,
  funding_arb: 45_000,
  ib_research: 120_000,
});

const RAW_TTLS = Object.freeze({
  options: 60_000,
  funding: 45_000,
  dailytrade: 120_000,
  fresearch: 300_000,
});

const DEFAULT_FS_PATHS = Object.freeze({
  stockPlanData: 'D:\\Projects\\stock_plan\\data.json',
  sectorInsights: 'D:\\Projects\\stock_plan\\sector_insights.json',
  cyberVerified: 'D:\\Projects\\cyber_watch\\cyber_verified.json',
  sentimentFallback: 'D:\\Projects\\sentiment_dashboard\\ai_insights.json',
});

const PILLAR_META = Object.freeze({
  technical: { label: '技术结构与画线', host: 'shang', deepLink: null },
  portfolio_derivatives: { label: '仓位与衍生品', host: 'shang', deepLink: 'http://127.0.0.1:8791' },
  sentiment_research: { label: '情绪与行业情报', host: 'shang', deepLink: 'http://127.0.0.1:8787' },
  options_positioning: { label: '期权定位 (GEX/墙)', host: 'mac', deepLink: null },
  funding_arb: { label: '跨所资金费与基差', host: 'mac', deepLink: null },
  ib_research: { label: '投行研报与计划', host: 'mac', deepLink: null },
});

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const finite = v => typeof v === 'number' && Number.isFinite(v);
const toNum = v => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

function stanceToDirection(stance, score = null) {
  if (finite(score)) {
    if (Math.abs(score) > 1) return clamp(score / 100, -1, 1);
    return clamp(score, -1, 1);
  }
  const s = String(stance || '').toLowerCase();
  if (['bull', 'bullish', 'long', 'positive', '看多', '偏多'].includes(s)) return 0.6;
  if (['bear', 'bearish', 'short', 'negative', '看空', '偏空'].includes(s)) return -0.6;
  return 0;
}

function makePacket(pillar, symbol, overrides = {}) {
  const meta = PILLAR_META[pillar] || { label: pillar, deepLink: null };
  const asOf = overrides.asOf ?? Date.now();
  const ttlMs = overrides.ttlMs ?? DEFAULT_TTLS[pillar] ?? 60_000;
  const coverage = overrides.coverage ?? 'unavailable';
  const stale = Boolean(overrides.stale);
  const status = overrides.status ?? (coverage === 'unavailable' ? 'unavailable' : stale ? 'stale' : 'ok');
  return {
    pillar,
    label: overrides.label || meta.label,
    symbol,
    asOf,
    ttlMs,
    stale,
    coverage,
    status,
    direction: clamp(Number(overrides.direction ?? 0) || 0, -1, 1),
    strength: clamp(Number(overrides.strength ?? 0) || 0, 0, 1),
    confidence: clamp(Number(overrides.confidence ?? 0) || 0, 0, 1),
    regime: overrides.regime || 'neutral',
    levels: Array.isArray(overrides.levels) ? overrides.levels : [],
    eventVetoes: Array.isArray(overrides.eventVetoes) ? overrides.eventVetoes : [],
    evidence: Array.isArray(overrides.evidence) ? overrides.evidence : [],
    metrics: overrides.metrics || {},
    url: overrides.url ?? overrides.deepLink ?? meta.deepLink,
    deepLink: overrides.deepLink ?? meta.deepLink,
    setupHint: overrides.setupHint || null,
    latencyMs: overrides.latencyMs ?? 0,
  };
}

function parseTimestampMs(raw) {
  if (finite(raw)) return raw > 1e12 ? raw : raw * 1000;
  if (typeof raw === 'string' && raw.trim()) {
    const t = Date.parse(raw.trim());
    if (Number.isFinite(t)) return t;
  }
  return null;
}

function extractUpcomingEventVetoes(items, assetGraph, now = Date.now()) {
  const vetoes = [];
  const ticker = assetGraph.ticker;
  const tickerRe = ticker && ticker.length >= 1 ? new RegExp(`(^|[^A-Z0-9])${ticker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Z0-9]|$)`, 'i') : null;
  for (const item of items || []) {
    const text = String(item?.claim || item?.title || item?.summary || '');
    const category = String(item?.category || '');
    const isEvent = /财报|earnings|fomc|cpi|pce|nfp|非农|议息|利率决议/i.test(category + ' ' + text);
    if (!isEvent) continue;
    const isMacro = /fomc|cpi|pce|nfp|非农|议息|利率决议|美联储/i.test(text);
    const matchesTicker = tickerRe ? tickerRe.test(text) : false;
    if (!isMacro && !matchesTicker) continue;

    // Extract YYYY-MM-DD date if present
    const dateMatch = /(\d{4}-\d{2}-\d{2})/.exec(text);
    let eventTs = parseTimestampMs(item?.at || item?.date);
    if (!eventTs && dateMatch) {
      eventTs = Date.parse(`${dateMatch[1]}T21:00:00Z`);
    }
    if (eventTs) {
      const hoursAhead = (eventTs - now) / 3_600_000;
      if (hoursAhead >= -4 && hoursAhead <= 24) {
        vetoes.push({
          id: `event-${category || 'catalyst'}-${dateMatch?.[1] || 'soon'}`,
          severity: 'hard',
          category: 'event_risk',
          reason: `24h 内高波动事件风险：${text.slice(0, 90)}`,
          at: eventTs,
          source: item?.source || 'cyber_watch',
        });
      } else if (hoursAhead > 24 && hoursAhead <= 72) {
        vetoes.push({
          id: `event-${category || 'catalyst'}-${dateMatch?.[1] || 'near'}`,
          severity: 'soft',
          category: 'event_risk',
          reason: `72h 内潜在催化事件：${text.slice(0, 90)}`,
          at: eventTs,
          source: item?.source || 'cyber_watch',
        });
      }
    }
  }
  return vetoes.slice(0, 4);
}

async function fetchJsonWithTimeout(fetchFn, url, timeoutMs) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    const data = await res.json();
    return { data, latencyMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTextWithTimeout(fetchFn, url, timeoutMs) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { signal: controller.signal, headers: { Accept: 'text/html,application/json,*/*' } });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    const text = await res.text();
    return { data: text, latencyMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

function medianOf(nums) {
  const sorted = nums.filter(finite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function analyzeDeribitOptions(coinData, coin) {
  if (!coinData || !Array.isArray(coinData.options) || !coinData.options.length) return null;
  const spot = toNum(coinData.spotPrice);
  const strikeMap = new Map();
  let totalCallOiUsd = 0;
  let totalPutOiUsd = 0;
  const otmPutIvs = [];
  const otmCallIvs = [];

  for (const opt of coinData.options) {
    const strike = toNum(opt?.strike);
    if (!finite(strike) || strike <= 0) continue;
    const type = String(opt?.type || '').toLowerCase();
    if (type !== 'call' && type !== 'put') continue;
    const oiCoin = toNum(opt?.openInterestCoin ?? opt?.openInterest) || 0;
    const oiUsd = toNum(opt?.openInterestUsd) ?? (finite(spot) ? oiCoin * spot : 0);
    const iv = toNum(opt?.iv);
    let rec = strikeMap.get(strike);
    if (!rec) {
      rec = { strike, callOiUsd: 0, putOiUsd: 0, callOiCoin: 0, putOiCoin: 0 };
      strikeMap.set(strike, rec);
    }
    if (type === 'call') {
      rec.callOiUsd += oiUsd;
      rec.callOiCoin += oiCoin;
      totalCallOiUsd += oiUsd;
      if (finite(iv) && iv > 0 && finite(spot) && strike >= spot * 1.03 && strike <= spot * 1.22) {
        otmCallIvs.push(iv);
      }
    } else {
      rec.putOiUsd += oiUsd;
      rec.putOiCoin += oiCoin;
      totalPutOiUsd += oiUsd;
      if (finite(iv) && iv > 0 && finite(spot) && strike >= spot * 0.78 && strike <= spot * 0.97) {
        otmPutIvs.push(iv);
      }
    }
  }

  const strikes = [...strikeMap.values()].filter(r => r.callOiUsd > 0 || r.putOiUsd > 0);
  if (!strikes.length) return null;

  const callCandidates = finite(spot) ? strikes.filter(r => r.strike >= spot * 0.98 && r.callOiUsd > 0) : strikes.filter(r => r.callOiUsd > 0);
  const callPool = callCandidates.length ? callCandidates : strikes.filter(r => r.callOiUsd > 0);
  const callWallRow = callPool.sort((a, b) => b.callOiUsd - a.callOiUsd)[0] || null;

  const putCandidates = finite(spot) ? strikes.filter(r => r.strike <= spot * 1.02 && r.putOiUsd > 0) : strikes.filter(r => r.putOiUsd > 0);
  const putPool = putCandidates.length ? putCandidates : strikes.filter(r => r.putOiUsd > 0);
  const putWallRow = putPool.sort((a, b) => b.putOiUsd - a.putOiUsd)[0] || null;

  // Max Pain: argmin_K sum(callOiCoin * max(0, K - S) + putOiCoin * max(0, S - K))
  const activeForPain = strikes
    .filter(r => !finite(spot) || (r.strike >= spot * 0.45 && r.strike <= spot * 1.9))
    .sort((a, b) => (b.callOiUsd + b.putOiUsd) - (a.callOiUsd + a.putOiUsd))
    .slice(0, 60);
  let maxPain = null;
  let minPainVal = Infinity;
  for (const cand of activeForPain) {
    const K = cand.strike;
    let pain = 0;
    for (const s of activeForPain) {
      if (K > s.strike) pain += s.callOiCoin * (K - s.strike);
      else if (K < s.strike) pain += s.putOiCoin * (s.strike - K);
    }
    if (pain < minPainVal) {
      minPainVal = pain;
      maxPain = K;
    }
  }

  const pcr = totalCallOiUsd > 0 ? totalPutOiUsd / totalCallOiUsd : null;
  const avgPutIv = otmPutIvs.length ? otmPutIvs.reduce((a, b) => a + b, 0) / otmPutIvs.length : null;
  const avgCallIv = otmCallIvs.length ? otmCallIvs.reduce((a, b) => a + b, 0) / otmCallIvs.length : null;
  const skew25 = finite(avgPutIv) && finite(avgCallIv) ? Number((avgPutIv - avgCallIv).toFixed(2)) : null;

  const topStrikes = [...strikes]
    .sort((a, b) => (b.callOiUsd + b.putOiUsd) - (a.callOiUsd + a.putOiUsd))
    .slice(0, 4)
    .map(r => ({
      strike: r.strike,
      callOiUsd: Math.round(r.callOiUsd),
      putOiUsd: Math.round(r.putOiUsd),
    }));

  return {
    coin,
    spotPrice: spot,
    fetchedAt: parseTimestampMs(coinData.fetchedAt),
    optionCount: coinData.options.length,
    callWall: callWallRow?.strike ?? null,
    callWallOiUsd: callWallRow ? Math.round(callWallRow.callOiUsd) : null,
    putWall: putWallRow?.strike ?? null,
    putWallOiUsd: putWallRow ? Math.round(putWallRow.putOiUsd) : null,
    maxPain,
    pcr: finite(pcr) ? Number(pcr.toFixed(3)) : null,
    skew25,
    totalCallOiUsd: Math.round(totalCallOiUsd),
    totalPutOiUsd: Math.round(totalPutOiUsd),
    topStrikes,
  };
}

function parseFResearchRatingRow(row) {
  const html = String(row?.h || '');
  let actionScore = 0;
  let actionLabel = '维持';
  if (/action-up/i.test(html)) { actionScore = 1; actionLabel = '上调'; }
  else if (/action-down/i.test(html)) { actionScore = -1; actionLabel = '下调'; }
  else if (/tag-bull/i.test(html) && !/tag-bear/i.test(html)) { actionScore = 0.4; actionLabel = '重申看多'; }
  else if (/tag-bear/i.test(html) && !/tag-bull/i.test(html)) { actionScore = -0.4; actionLabel = '重申看空'; }

  // Extract price target from <td class="mono cell-pt">...$123.45...</td>
  let targetPrice = null;
  const ptCell = /cell-pt[^>]*>([\s\S]*?)<\/td>/i.exec(html)?.[1] || '';
  if (ptCell && !/pt-empty/i.test(ptCell)) {
    const nums = [...ptCell.matchAll(/(?:\$|HK\$|US\$)?\s*(\d{1,5}(?:,\d{3})*(?:\.\d+)?)/g)]
      .map(m => Number(m[1].replace(/,/g, '')))
      .filter(n => Number.isFinite(n) && n > 0);
    if (nums.length) targetPrice = nums.at(-1);
  }

  const tags = [...html.matchAll(/<span class="tag[^"]*">([^<]+)<\/span>/gi)].map(m => m[1].trim());
  const ratingText = tags.length >= 2 ? `${tags[0]}→${tags[1]}` : (tags[0] || '');
  return {
    symbol: String(row?.s || '').toUpperCase(),
    broker: String(row?.b || '机构').trim(),
    date: String(row?.d || '').trim(),
    urlPath: typeof row?.u === 'string' ? row.u : '',
    actionScore,
    actionLabel,
    ratingText,
    targetPrice,
  };
}

async function readLocalJson(filePath) {
  if (!filePath) return null;
  try {
    const raw = await readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

let cachedTaEngine = undefined;
async function loadTaEngine() {
  if (cachedTaEngine !== undefined) return cachedTaEngine;
  try {
    const mod = await import('../src/ta-engine/index.js');
    cachedTaEngine = typeof mod?.analyzeChart === 'function' ? mod : null;
  } catch {
    cachedTaEngine = null;
  }
  return cachedTaEngine;
}

function fallbackTechnicalFromBars(bars, symbol, interval) {
  if (!Array.isArray(bars) || bars.length < 12) return null;
  const closed = bars.filter(b => b && finite(b.open) && finite(b.high) && finite(b.low) && finite(b.close));
  if (closed.length < 12) return null;
  const last = closed.at(-1);
  const ema = (period) => {
    const k = 2 / (period + 1);
    let val = closed[0].close;
    for (let i = 1; i < closed.length; i++) val = closed[i].close * k + val * (1 - k);
    return val;
  };
  const ema20 = ema(20), ema50 = ema(Math.min(50, closed.length));
  const trs = closed.slice(-15).map((b, idx, arr) => {
    const prev = idx > 0 ? arr[idx - 1].close : b.open;
    return Math.max(b.high - b.low, Math.abs(b.high - prev), Math.abs(b.low - prev));
  });
  const atr = trs.reduce((s, v) => s + v, 0) / trs.length;
  const atrPct = last.close > 0 ? (atr / last.close) * 100 : 0;
  const recentHigh = Math.max(...closed.slice(-20).map(b => b.high));
  const recentLow = Math.min(...closed.slice(-20).map(b => b.low));
  const dir = last.close > ema20 && ema20 >= ema50 ? 0.55 : last.close < ema20 && ema20 <= ema50 ? -0.55 : 0;
  return {
    bias: dir > 0 ? 'bullish' : dir < 0 ? 'bearish' : 'neutral',
    direction: dir,
    confidence: Math.abs(dir) > 0 ? 0.52 : 0.35,
    regime: atrPct > 4 ? 'high_vol' : Math.abs(dir) > 0 ? (dir > 0 ? 'trending_up' : 'trending_down') : 'range',
    headline: dir > 0 ? `价格站上 EMA20 (${ema20.toFixed(2)})，短中期偏多` : dir < 0 ? `价格位于 EMA20 (${ema20.toFixed(2)}) 下方，短中期偏空` : `价格围绕均线震荡 (${recentLow.toFixed(2)}–${recentHigh.toFixed(2)})`,
    levels: [
      { price: recentLow, kind: 'sr', label: '20周期低点支撑', source: 'technical', bias: 'support' },
      { price: recentHigh, kind: 'sr', label: '20周期高点阻力', source: 'technical', bias: 'resistance' },
    ],
    metrics: { atr, atrPct, ema20, ema50, adx: null, rsi: null, theories: {}, drawingAudit: { count: 0, items: [] }, marks: [] },
  };
}

function normalizeTaResult(result, symbol) {
  if (!result) return null;
  const conf = result.confluence || {};
  const theories = result.theories || {};
  const trendDetails = theories.trend?.details || {};
  const dir = finite(conf.direction) ? clamp(conf.direction, -1, 1)
    : finite(result.direction) ? clamp(result.direction, -1, 1)
      : stanceToDirection(conf.bias || result.bias);
  const strength = finite(conf.alignmentRatio) ? clamp(conf.alignmentRatio, 0, 1)
    : finite(conf.confidence) ? clamp(conf.confidence, 0, 1) : Math.abs(dir);
  const confidence = finite(conf.confidence) ? clamp(conf.confidence, 0, 1)
    : finite(result.confidence) ? clamp(result.confidence, 0, 1) : 0.6;

  const levels = [];
  const rawLevels = [
    ...(Array.isArray(conf.confluenceZones) ? conf.confluenceZones.map(z => ({
      price: z.mid ?? (finite(z.low) && finite(z.high) ? (z.low + z.high) / 2 : null),
      kind: 'confluence',
      label: z.labels?.[0] || '多理论共振区',
      source: 'confluence',
      bias: z.role || 'pivot',
    })) : []),
    ...(Array.isArray(conf.clusteredLevels) ? conf.clusteredLevels : []),
    ...(Array.isArray(conf.keyLevels) ? conf.keyLevels : []),
    ...(Array.isArray(result.keyLevels) ? result.keyLevels : []),
  ];
  for (const lvl of rawLevels) {
    const price = toNum(lvl?.price ?? lvl?.value);
    if (!finite(price) || price <= 0) continue;
    levels.push({
      price,
      kind: lvl.kind || lvl.type || 'sr',
      label: lvl.label || lvl.name || '技术关键位',
      source: lvl.source || 'technical',
      bias: lvl.bias || lvl.role || 'neutral',
    });
  }
  for (const [key, t] of Object.entries(theories)) {
    if (!t || typeof t !== 'object') continue;
    const inv = toNum(t.invalidation?.price ?? t.invalidation);
    if (finite(inv) && inv > 0) {
      levels.push({ price: inv, kind: 'invalidation', label: `${t.label || key} 失效位`, source: key, bias: 'invalidation' });
    }
    for (const kl of (t.keyLevels || []).slice(0, 3)) {
      const p = toNum(kl?.price ?? kl?.value);
      if (finite(p) && p > 0) {
        levels.push({ price: p, kind: kl.kind || kl.type || key, label: kl.label || kl.name || `${t.label || key} 关键位`, source: key, bias: kl.bias || kl.role || 'neutral' });
      }
    }
  }

  const evidence = [];
  if (conf.headline || result.headline) {
    evidence.push({ source: 'TA 综合引擎', title: conf.headline || result.headline, summary: conf.summary || result.summary || '', at: Date.now() });
  }
  for (const [key, t] of Object.entries(theories)) {
    if (t?.headline) {
      evidence.push({ source: t.label || key, title: t.headline, summary: t.summary || '', tone: t.bias || 'neutral', at: Date.now() });
    }
  }

  const regime = conf.regime || theories.trend?.regime || result.regime || (dir > 0.25 ? 'trending_up' : dir < -0.25 ? 'trending_down' : 'range');
  return {
    direction: dir,
    strength,
    confidence,
    regime,
    levels,
    evidence: evidence.slice(0, 8),
    metrics: {
      close: toNum(result.data?.lastBar?.close),
      bias: conf.bias || result.bias || (dir > 0.15 ? 'bullish' : dir < -0.15 ? 'bearish' : 'neutral'),
      alignmentRatio: conf.alignmentRatio ?? null,
      conflicts: Array.isArray(conf.conflicts) ? conf.conflicts : [],
      invalidation: conf.invalidation ?? result.invalidation ?? null,
      atr: toNum(trendDetails.volatility?.atr14 ?? trendDetails.atr ?? result.meta?.atr),
      atrPct: toNum(trendDetails.volatility?.atrPct ?? trendDetails.atrPct ?? result.meta?.atrPct),
      adx: toNum(trendDetails.momentum?.adx14 ?? trendDetails.adx ?? result.meta?.adx),
      rsi: toNum(trendDetails.momentum?.rsi14 ?? trendDetails.rsi ?? result.meta?.rsi),
      theories: Object.fromEntries(Object.entries(theories).map(([k, v]) => [k, {
        label: v?.label || k,
        bias: v?.bias || 'neutral',
        direction: v?.direction ?? 0,
        confidence: v?.confidence ?? 0,
        headline: v?.headline || '',
        invalidation: v?.invalidation ?? null,
      }])),
      drawingAudit: result.drawingAudit || { count: 0, items: [] },
      marks: Array.isArray(result.marks) ? result.marks : [],
    },
  };
}

export function createSignalHub({
  historyStore = null,
  sharedCharts = null,
  integrationConfig = null,
  equationNews = null,
  fetchImpl = globalThis.fetch,
  fsPaths = {},
  timeouts = {},
  ttlMs = {},
  catalog = [],
  env = process.env,
} = {}) {
  const cfgTimeouts = { ...DEFAULT_TIMEOUTS, ...timeouts };
  const cfgTtls = { ...DEFAULT_TTLS, ...ttlMs };
  const cfgPaths = { ...DEFAULT_FS_PATHS, ...fsPaths };
  const cache = new Map(); // key -> { packet, expiresAt }
  const rawCache = new Map(); // key -> { data, fetchedAt, expiresAt, latencyMs }
  const inFlight = new Map(); // key -> Promise

  async function fetchCached(cacheKey, fetcher, ttl, allowStaleOnError = true) {
    const now = Date.now();
    const hit = rawCache.get(cacheKey);
    if (hit && now <= hit.expiresAt) {
      return { data: hit.data, latencyMs: 0, cached: true, stale: false, fetchedAt: hit.fetchedAt };
    }
    if (inFlight.has(cacheKey)) {
      return inFlight.get(cacheKey);
    }
    const p = (async () => {
      try {
        const res = await fetcher();
        const fetchedAt = Date.now();
        rawCache.set(cacheKey, { data: res.data, fetchedAt, expiresAt: fetchedAt + ttl, latencyMs: res.latencyMs });
        return { data: res.data, latencyMs: res.latencyMs, cached: false, stale: false, fetchedAt };
      } catch (err) {
        if (allowStaleOnError && hit) {
          return { data: hit.data, latencyMs: hit.latencyMs, cached: true, stale: true, fetchedAt: hit.fetchedAt };
        }
        throw err;
      } finally {
        inFlight.delete(cacheKey);
      }
    })();
    inFlight.set(cacheKey, p);
    return p;
  }

  const fetchJsonCached = (cacheKey, url, ttl, timeoutMs = cfgTimeouts.externalMs) =>
    fetchCached(cacheKey, () => fetchJsonWithTimeout(fetchImpl, url, timeoutMs), ttl);

  const fetchTextCached = (cacheKey, url, ttl, timeoutMs = cfgTimeouts.externalMs) =>
    fetchCached(cacheKey, () => fetchTextWithTimeout(fetchImpl, url, timeoutMs), ttl);

  function resolveEndpoints() {
    const saved = typeof integrationConfig?.read === 'function' ? integrationConfig.read() : (integrationConfig || {});
    const wb = { ...(saved?.workbench || {}), ...(saved?.workbenchUrls || {}) };
    const cleanUrl = (v) => {
      const s = String(v || '').trim().replace(/\/+$/, '');
      return /^https?:\/\//i.test(s) ? s : null;
    };
    return {
      binanceMonitor: cleanUrl(wb.binanceMonitorUrl || env.WORKBENCH_BINANCE_URL || 'http://127.0.0.1:8791'),
      longportBridge: cleanUrl(wb.longportBridgeUrl || env.WORKBENCH_LONGPORT_URL || 'http://127.0.0.1:8792'),
      sentimentDashboard: cleanUrl(wb.sentimentUrl || env.WORKBENCH_SENTIMENT_URL || 'http://127.0.0.1:8787'),
      optionsAnalyzer: cleanUrl(wb.optionsUrl || env.WORKBENCH_OPTIONS_URL || ''),
      fundingArb: cleanUrl(wb.fundingUrl || env.WORKBENCH_FUNDING_URL || ''),
      fresearch: cleanUrl(wb.fresearchUrl || env.WORKBENCH_FRESEARCH_URL || ''),
      dailytrade: cleanUrl(wb.dailytradeUrl || env.WORKBENCH_DAILYTRADE_URL || ''),
    };
  }

  function getCached(key, allowStale = false) {
    const entry = cache.get(key);
    if (!entry) return null;
    if (Date.now() <= entry.expiresAt) return entry.packet;
    if (allowStale) return { ...entry.packet, stale: true, status: 'stale' };
    return null;
  }

  function setCached(key, packet, ttl) {
    cache.set(key, { packet, expiresAt: Date.now() + ttl });
    return packet;
  }

  function resolveUserDrawings(symbol, interval, explicitDrawings) {
    if (Array.isArray(explicitDrawings)) return explicitDrawings;
    if (!sharedCharts || typeof sharedCharts.get !== 'function') return [];
    try {
      const room = sharedCharts.get('main');
      const all = room?.state?.drawings || {};
      const key = `${symbol}|${interval}`;
      return Array.isArray(all[key]) ? all[key] : [];
    } catch {
      return [];
    }
  }

  // Adapter 1: Unified Technical Analysis + User Drawings
  async function collectTechnical({ symbol, interval, bars, drawings, precision, assetGraph }) {
    const started = Date.now();
    const resolvedDrawings = resolveUserDrawings(symbol, interval, drawings);
    if (!Array.isArray(bars) || bars.length < 12) {
      return makePacket('technical', assetGraph.canonical, {
        coverage: 'unavailable',
        status: 'unavailable',
        setupHint: 'K 线历史不足 12 根已收盘柱，暂无法运行多理论技术结构分析',
        latencyMs: Date.now() - started,
      });
    }
    const taEngine = await loadTaEngine();
    let parsed = null;
    if (taEngine) {
      try {
        const res = taEngine.analyzeChart({ bars, interval, symbol, method: 'all', drawings: resolvedDrawings, precision });
        parsed = normalizeTaResult(res, symbol);
      } catch {
        parsed = null;
      }
    }
    if (!parsed) {
      parsed = fallbackTechnicalFromBars(bars, symbol, interval);
    }
    if (!parsed) {
      return makePacket('technical', assetGraph.canonical, {
        coverage: 'unavailable',
        status: 'unavailable',
        latencyMs: Date.now() - started,
      });
    }
    return makePacket('technical', assetGraph.canonical, {
      asOf: bars.at(-1)?.timestamp || Date.now(),
      ttlMs: cfgTtls.technical,
      coverage: 'direct',
      status: 'ok',
      direction: parsed.direction,
      strength: parsed.strength,
      confidence: parsed.confidence,
      regime: parsed.regime,
      levels: parsed.levels,
      evidence: parsed.evidence,
      metrics: { ...parsed.metrics, drawingCount: resolvedDrawings.length },
      latencyMs: Date.now() - started,
    });
  }

  // Adapter 2: Portfolio & Derivatives (binance_monitor :8791 + longport_bridge :8792)
  async function collectPortfolioDerivatives({ assetGraph, endpoints }) {
    const cacheKey = `portfolio_derivatives:${assetGraph.canonical}`;
    const fresh = getCached(cacheKey, false);
    if (fresh) return fresh;

    const started = Date.now();
    const tasks = [
      endpoints.binanceMonitor ? fetchJsonWithTimeout(fetchImpl, `${endpoints.binanceMonitor}/api/live`, cfgTimeouts.localMs) : Promise.reject(new Error('unconfigured')),
      endpoints.binanceMonitor ? fetchJsonWithTimeout(fetchImpl, `${endpoints.binanceMonitor}/api/daily`, cfgTimeouts.localMs) : Promise.reject(new Error('unconfigured')),
      endpoints.longportBridge ? fetchJsonWithTimeout(fetchImpl, `${endpoints.longportBridge}/api/live`, cfgTimeouts.localMs) : Promise.reject(new Error('unconfigured')),
      endpoints.longportBridge ? fetchJsonWithTimeout(fetchImpl, `${endpoints.longportBridge}/api/intents`, cfgTimeouts.localMs) : Promise.reject(new Error('unconfigured')),
    ];
    const [bnLiveRes, bnDailyRes, lpLiveRes, lpIntentsRes] = await Promise.allSettled(tasks);

    const anyOk = bnLiveRes.status === 'fulfilled' || lpLiveRes.status === 'fulfilled';
    if (!anyOk) {
      const stale = getCached(cacheKey, true);
      if (stale) return stale;
      return makePacket('portfolio_derivatives', assetGraph.canonical, {
        coverage: 'unavailable',
        status: 'unavailable',
        setupHint: '无法连接 binance_monitor (:8791) 或 longport_bridge (:8792)',
        latencyMs: Date.now() - started,
      });
    }

    const matchingPositions = [];
    let totalPortfolioUsd = 0;
    let sameAssetUsd = 0;
    let grossLeverage = null;
    let dailyPnlUsd = null;
    let dailyDrawdownPct = null;
    let fundingRate8h = null;
    let vix = null;
    let dvol = null;
    const evidence = [];
    const eventVetoes = [];
    let latestTs = 0;

    if (bnLiveRes.status === 'fulfilled') {
      const bn = bnLiveRes.value.data || {};
      latestTs = Math.max(latestTs, toNum(bn.ts) || 0);
      const futAcct = bn.futures?.account || {};
      const wallet = toNum(futAcct.margin_balance ?? futAcct.wallet_balance) || 0;
      totalPortfolioUsd += wallet;
      grossLeverage = toNum(futAcct.gross_leverage);
      const futPositions = Array.isArray(bn.futures?.positions) ? bn.futures.positions : [];
      for (const pos of futPositions) {
        const amt = toNum(pos.amt ?? pos.positionAmt ?? pos.qty) || 0;
        if (!amt) continue;
        const notional = Math.abs(toNum(pos.notional ?? pos.positionNotional) || (amt * (toNum(pos.mark_price ?? pos.markPrice ?? pos.entry_price) || 0)));
        if (symbolMatchesAsset(pos.symbol, assetGraph)) {
          sameAssetUsd += notional;
          matchingPositions.push({
            venue: 'binance_futures',
            symbol: pos.symbol,
            side: amt > 0 ? 'long' : 'short',
            qty: Math.abs(amt),
            entry: toNum(pos.entry_price ?? pos.entryPrice),
            mark: toNum(pos.mark_price ?? pos.markPrice),
            notionalUsd: notional,
            unrealizedPnl: toNum(pos.unrealized_pnl ?? pos.unRealizedProfit),
          });
          if (finite(toNum(pos.funding_rate ?? pos.lastFundingRate))) {
            fundingRate8h = toNum(pos.funding_rate ?? pos.lastFundingRate);
          }
        }
      }
      const spotBalances = Array.isArray(bn.spot?.balances) ? bn.spot.balances : [];
      for (const b of spotBalances) {
        const val = toNum(b.value_usdt) || 0;
        totalPortfolioUsd += val;
        if (val >= 1 && (symbolMatchesAsset(b.underlying || b.asset, assetGraph) || symbolMatchesAsset(b.asset, assetGraph))) {
          sameAssetUsd += val;
          matchingPositions.push({
            venue: 'binance_spot',
            symbol: b.asset,
            underlying: b.underlying || b.asset,
            side: 'long',
            qty: toNum(b.total) || 0,
            notionalUsd: val,
            pctOfSpot: toNum(b.pct),
          });
        }
      }
      if (bn.market && typeof bn.market === 'object') {
        vix = toNum(bn.market.vix);
        dvol = toNum(bn.market.dvol);
        if (fundingRate8h === null && finite(toNum(bn.market.funding_rate))) {
          fundingRate8h = toNum(bn.market.funding_rate);
        }
      }
      if (Array.isArray(bn.risk)) {
        for (const r of bn.risk.slice(0, 2)) {
          if (r?.text) evidence.push({ source: 'Binance 监控', summary: r.text, tone: r.level || 'info', at: latestTs || Date.now() });
        }
      }
    }

    if (bnDailyRes.status === 'fulfilled') {
      const daily = bnDailyRes.value.data || {};
      const todayPnl = toNum(daily.today?.net_pnl ?? daily.today?.realized_pnl ?? daily.totals?.today_pnl);
      if (finite(todayPnl)) {
        dailyPnlUsd = todayPnl;
        if (totalPortfolioUsd > 0) dailyDrawdownPct = (todayPnl / totalPortfolioUsd) * 100;
      }
    }

    if (lpLiveRes.status === 'fulfilled') {
      const lp = lpLiveRes.value.data || {};
      latestTs = Math.max(latestTs, toNum(lp.ts) || 0);
      const accts = Array.isArray(lp.account?.list) ? lp.account.list : [];
      for (const a of accts) {
        const cash = toNum(a.total_cash);
        const fx = String(a.currency || 'USD').toUpperCase() === 'HKD' ? 0.128 : 1;
        if (finite(cash) && cash > 0) totalPortfolioUsd += cash * fx;
      }
      const groups = Array.isArray(lp.positions?.list) ? lp.positions.list : [];
      for (const g of groups) {
        for (const st of g.stock_info || []) {
          const qty = toNum(st.quantity) || 0;
          if (!qty) continue;
          const cost = Math.abs(toNum(st.cost_price) || 0);
          const fx = String(st.currency || 'USD').toUpperCase() === 'HKD' ? 0.128 : 1;
          const approxUsd = Math.abs(qty) * cost * fx;
          totalPortfolioUsd += approxUsd;
          if (symbolMatchesAsset(st.symbol, assetGraph)) {
            sameAssetUsd += approxUsd;
            matchingPositions.push({
              venue: 'longport',
              symbol: st.symbol,
              name: st.symbol_name,
              side: qty > 0 ? 'long' : 'short',
              qty: Math.abs(qty),
              costPrice: toNum(st.cost_price),
              notionalUsd: approxUsd,
            });
          }
        }
      }
    }

    const concentrationPct = totalPortfolioUsd > 0 ? (sameAssetUsd / totalPortfolioUsd) * 100 : 0;
    if (concentrationPct >= 55) {
      eventVetoes.push({ id: 'portfolio-concentration-hard', severity: 'hard', category: 'portfolio', reason: `同标的仓位集中度已达 ${concentrationPct.toFixed(1)}% (≥55%)，触发集中度硬风控`, source: 'portfolio' });
    } else if (concentrationPct >= 35) {
      eventVetoes.push({ id: 'portfolio-concentration-soft', severity: 'soft', category: 'portfolio', reason: `同标的仓位集中度 ${concentrationPct.toFixed(1)}% (≥35%)，建议降仓`, source: 'portfolio' });
    }
    if (finite(dailyDrawdownPct) && dailyDrawdownPct <= -5) {
      eventVetoes.push({ id: 'daily-drawdown-hard', severity: 'hard', category: 'drawdown', reason: `当日已实现回撤 ${dailyDrawdownPct.toFixed(2)}% (≤-5%)，触发日内回撤熔断`, source: 'binance_monitor' });
    } else if (finite(dailyDrawdownPct) && dailyDrawdownPct <= -3) {
      eventVetoes.push({ id: 'daily-drawdown-soft', severity: 'soft', category: 'drawdown', reason: `当日回撤 ${dailyDrawdownPct.toFixed(2)}% (≤-3%)，建议缩减风险敞口`, source: 'binance_monitor' });
    }
    if (finite(fundingRate8h) && Math.abs(fundingRate8h) >= 0.0008) {
      eventVetoes.push({ id: 'funding-crowded-hard', severity: 'hard', category: 'crowding', reason: `永续资金费率极端拥挤 (${(fundingRate8h * 100).toFixed(3)}%/8h)`, source: 'binance_monitor' });
    } else if (finite(fundingRate8h) && Math.abs(fundingRate8h) >= 0.0005) {
      eventVetoes.push({ id: 'funding-crowded-soft', severity: 'soft', category: 'crowding', reason: `永续资金费率偏高 (${(fundingRate8h * 100).toFixed(3)}%/8h)`, source: 'binance_monitor' });
    }

    if (matchingPositions.length) {
      const summary = matchingPositions.map(p => `${p.venue}:${p.symbol} ${p.side} ${p.qty}${p.notionalUsd ? ` (~$${p.notionalUsd.toFixed(0)})` : ''}`).join('；');
      evidence.unshift({ source: '实盘持仓', title: `当前持有 ${matchingPositions.length} 笔关联仓位`, summary, at: latestTs || Date.now() });
    } else {
      evidence.unshift({ source: '实盘持仓', title: '当前标的空仓', summary: `总账户估值约 $${totalPortfolioUsd.toFixed(0)}，无 ${assetGraph.ticker} 敞口`, at: latestTs || Date.now() });
    }

    // Funding crowding gives slight contrarian direction; otherwise neutral (risk/sizing pillar)
    const direction = finite(fundingRate8h) && Math.abs(fundingRate8h) >= 0.0004
      ? clamp(-Math.sign(fundingRate8h) * Math.min(0.6, Math.abs(fundingRate8h) * 600), -0.6, 0.6)
      : 0;
    const activeIntents = lpIntentsRes.status === 'fulfilled' ? Object.keys(lpIntentsRes.value.data?.intents || {}).length : 0;

    const packet = makePacket('portfolio_derivatives', assetGraph.canonical, {
      asOf: latestTs || Date.now(),
      ttlMs: cfgTtls.portfolio_derivatives,
      coverage: matchingPositions.length > 0 || finite(fundingRate8h) ? 'direct' : 'market_wide',
      status: bnLiveRes.status === 'fulfilled' && lpLiveRes.status === 'fulfilled' ? 'ok' : 'degraded',
      direction,
      strength: Math.max(Math.abs(direction), concentrationPct >= 35 ? 0.5 : 0.2),
      confidence: bnLiveRes.status === 'fulfilled' ? 0.85 : 0.65,
      regime: finite(fundingRate8h) && Math.abs(fundingRate8h) >= 0.0005 ? 'squeeze' : 'neutral',
      eventVetoes,
      evidence: evidence.slice(0, 6),
      deepLink: endpoints.binanceMonitor,
      metrics: {
        positionCount: matchingPositions.length,
        positions: matchingPositions,
        totalPortfolioUsd: Number(totalPortfolioUsd.toFixed(2)),
        sameAssetUsd: Number(sameAssetUsd.toFixed(2)),
        concentrationPct: Number(concentrationPct.toFixed(2)),
        grossLeverage,
        dailyPnlUsd,
        dailyDrawdownPct: finite(dailyDrawdownPct) ? Number(dailyDrawdownPct.toFixed(2)) : null,
        fundingRate8h,
        vix,
        dvol,
        activeIntents,
        sources: {
          binanceMonitor: bnLiveRes.status === 'fulfilled',
          longportBridge: lpLiveRes.status === 'fulfilled',
        },
      },
      latencyMs: Date.now() - started,
    });
    return setCached(cacheKey, packet, cfgTtls.portfolio_derivatives);
  }

  // Adapter 3: Sentiment & Local Research (sentiment_dashboard :8787 + stock_plan + cyber_watch + equation_news)
  async function collectSentimentResearch({ assetGraph, endpoints }) {
    const cacheKey = `sentiment_research:${assetGraph.canonical}`;
    const eqStatus = typeof equationNews?.status === 'function' ? equationNews.status() : null;
    const fresh = getCached(cacheKey, false);
    if (fresh && (!eqStatus?.lastMessageAt || eqStatus.lastMessageAt <= (fresh.asOf || 0))) {
      return fresh;
    }

    const started = Date.now();
    const now = Date.now();
    const eqMatched = typeof equationNews?.list === 'function'
      ? equationNews.list({ symbol: assetGraph.input || assetGraph.ticker, limit: 15, catalog })
      : [];
    const eqRecent24h = eqMatched.filter(it => it && finite(it.publishedAt) && (now - it.publishedAt) <= 24 * 3_600_000);

    const [sentHttpRes, stockPlanData, sectorInsights, cyberVerified] = await Promise.all([
      endpoints.sentimentDashboard
        ? fetchJsonWithTimeout(fetchImpl, `${endpoints.sentimentDashboard}/ai_insights.json`, cfgTimeouts.localMs).catch(() => null)
        : Promise.resolve(null),
      readLocalJson(cfgPaths.stockPlanData),
      readLocalJson(cfgPaths.sectorInsights),
      readLocalJson(cfgPaths.cyberVerified),
    ]);

    const sentiment = sentHttpRes?.data || (await readLocalJson(cfgPaths.sentimentFallback));
    if (!sentiment && !stockPlanData && !sectorInsights && !cyberVerified && !eqRecent24h.length) {
      const stale = getCached(cacheKey, true);
      if (stale) return stale;
      return makePacket('sentiment_research', assetGraph.canonical, {
        coverage: 'unavailable',
        status: 'unavailable',
        setupHint: '无法读取 sentiment_dashboard (:8787)、stock_plan、cyber_watch 或 方程式新闻',
        latencyMs: Date.now() - started,
      });
    }

    const ticker = assetGraph.ticker;
    const tickerUpper = String(ticker || '').toUpperCase();
    const evidence = [];
    const eventVetoes = [];
    let coverage = 'market_wide';
    let dirWeightedSum = 0;
    let weightTotal = 0;
    let maxConfidence = 0.4;
    let latestTs = parseTimestampMs(sentiment?.generatedAt) || 0;

    // 1. Direct stock_plan match
    let matchedPlanStock = null;
    let matchedPlanSector = null;
    if (Array.isArray(stockPlanData?.sectors)) {
      for (const sec of stockPlanData.sectors) {
        const hit = (sec.stocks || []).find(st => String(st.ticker || '').toUpperCase() === tickerUpper);
        if (hit) {
          matchedPlanStock = hit;
          matchedPlanSector = sec.name;
          coverage = 'direct';
          evidence.push({
            source: 'Stock Plan',
            title: `${hit.ticker} · ${sec.name}`,
            summary: [hit.view, hit.note, hit.watch].filter(Boolean).join(' | ').slice(0, 220),
            at: parseTimestampMs(stockPlanData?.meta?.updated) || Date.now(),
          });
          break;
        }
      }
    }

    // 2. sentiment_dashboard sector_briefs & market_summary
    let matchedSectorBrief = null;
    if (sentiment && typeof sentiment === 'object') {
      const briefs = Array.isArray(sentiment.sector_briefs) ? sentiment.sector_briefs : [];
      matchedSectorBrief = briefs.find(b =>
        (assetGraph.sentimentSectorKey && b.key === assetGraph.sentimentSectorKey) ||
        (tickerUpper && new RegExp(`\\b${tickerUpper}\\b`, 'i').test(`${b.summary_zh || ''} ${b.name_en || ''}`))
      );
      if (matchedSectorBrief) {
        const d = stanceToDirection(matchedSectorBrief.stance, matchedSectorBrief.score);
        const c = clamp((toNum(matchedSectorBrief.confidence) || 60) / 100, 0.2, 0.95);
        dirWeightedSum += d * (1.2 * c);
        weightTotal += 1.2 * c;
        maxConfidence = Math.max(maxConfidence, c);
        if (coverage === 'market_wide') coverage = 'sector_proxy';
        evidence.push({
          source: 'Sentiment Dashboard',
          title: `板块情绪：${matchedSectorBrief.name_zh || matchedSectorBrief.key} (${matchedSectorBrief.stance}, ${matchedSectorBrief.score ?? '—'})`,
          summary: String(matchedSectorBrief.summary_zh || '').slice(0, 220),
          tone: matchedSectorBrief.stance,
          url: endpoints.sentimentDashboard,
          at: parseTimestampMs(sentiment.generatedAt) || Date.now(),
        });
      }
      if (sentiment.market_summary) {
        const ms = sentiment.market_summary;
        const d = stanceToDirection(ms.stance, ms.score);
        const c = clamp((toNum(ms.confidence) || 60) / 100, 0.2, 0.9);
        dirWeightedSum += d * (0.6 * c);
        weightTotal += 0.6 * c;
        maxConfidence = Math.max(maxConfidence, c * 0.85);
        evidence.push({
          source: 'Sentiment Dashboard',
          title: `大盘情绪：${ms.stance} (分值 ${ms.score ?? '—'})`,
          summary: String(ms.summary_zh || '').slice(0, 220),
          tone: ms.stance,
          url: endpoints.sentimentDashboard,
          at: parseTimestampMs(sentiment.generatedAt) || Date.now(),
        });
      }
    }

    // 3. sector_insights.json (e.g. Cybersecurity deep thesis)
    if (sectorInsights?.sectors && typeof sectorInsights.sectors === 'object') {
      const siTs = parseTimestampMs(sectorInsights.updated);
      if (siTs) latestTs = Math.max(latestTs, siTs);
      for (const [secName, secObj] of Object.entries(sectorInsights.sectors)) {
        const secMatch = (matchedPlanSector && secName === matchedPlanSector) ||
          (assetGraph.sector === 'cybersecurity' && /cyber|网络安全/i.test(secName));
        if (!secMatch || !secObj || typeof secObj !== 'object') continue;
        const d = stanceToDirection(secObj.stance);
        const c = secObj.confidence === 'high' ? 0.8 : secObj.confidence === 'medium' ? 0.6 : 0.45;
        dirWeightedSum += d * c;
        weightTotal += c;
        maxConfidence = Math.max(maxConfidence, c);
        if (coverage === 'market_wide') coverage = 'sector_proxy';
        evidence.push({
          source: 'Sector Insights',
          title: `${secName} (${secObj.stance || 'neutral'})`,
          summary: String(secObj.core_thesis || '').replace(/\*\*/g, '').slice(0, 220),
          tone: secObj.stance,
          at: parseTimestampMs(secObj.updated) || Date.now(),
        });
        if (Array.isArray(secObj.key_events)) {
          eventVetoes.push(...extractUpcomingEventVetoes(secObj.key_events.map(e => typeof e === 'string' ? { claim: e, source: 'sector_insights' } : { ...e, source: 'sector_insights' }), assetGraph));
        }
      }
    }

    // 4. cyber_verified.json verified claims & earnings event vetoes
    if (Array.isArray(cyberVerified?.verified_items)) {
      const cvTs = parseTimestampMs(cyberVerified.updated);
      if (cvTs) latestTs = Math.max(latestTs, cvTs);
      const confirmedItems = cyberVerified.verified_items.filter(it => it?.status === 'confirmed' || it?.status === 'partial');
      eventVetoes.push(...extractUpcomingEventVetoes(confirmedItems.map(it => ({ ...it, source: 'cyber_watch' })), assetGraph));
      if (tickerUpper) {
        const tickerRe = new RegExp(`(^|[^A-Z0-9])${tickerUpper.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Z0-9]|$)`, 'i');
        const directClaims = confirmedItems.filter(it => tickerRe.test(String(it.claim || ''))).slice(0, 2);
        if (directClaims.length) {
          coverage = 'direct';
          for (const cl of directClaims) {
            evidence.push({
              source: 'Cyber Watch (已核实)',
              title: `${cl.category || '情报'} · ${cl.status}`,
              summary: String(cl.claim || '').slice(0, 220),
              at: cvTs || Date.now(),
            });
          }
        }
      }
    }

    // 5. Equation News (real-time 15-channel breaking feed)
    const eqEvidence = [];
    if (eqRecent24h.length) {
      let eqWeightUsed = 0;
      for (const item of eqRecent24h.slice(0, 4)) {
        const text = item.titleZh || item.title;
        if (item.publishedAt > latestTs) latestTs = item.publishedAt;
        if (item.matchKind === 'direct') coverage = 'direct';
        else if (item.matchKind === 'sector' && coverage === 'market_wide') coverage = 'sector_proxy';
        eqEvidence.push({
          source: '方程式新闻',
          title: text,
          summary: text,
          url: item.url || item.sourceUrl || null,
          at: item.publishedAt,
          channel: item.primaryChannel,
          coins: item.coins,
          aiSummary: item.aiSummary || null,
          tone: item.sentiment > 0.15 ? 'bull' : item.sentiment < -0.15 ? 'bear' : 'neutral',
        });
      }
      // Blend fresh (<6h) direct-symbol non-zero sentiment items with capped weight (<=0.75)
      for (const item of eqRecent24h) {
        const ageMs = now - item.publishedAt;
        if (ageMs <= 6 * 3_600_000 && item.matchKind === 'direct' && Math.abs(item.sentiment) >= 0.15 && eqWeightUsed < 0.75) {
          const decay = clamp(1 - ageMs / (6 * 3_600_000), 0.35, 1);
          const w = Math.min(0.35 * decay, 0.75 - eqWeightUsed);
          dirWeightedSum += clamp(item.sentiment, -1, 1) * w;
          weightTotal += w;
          eqWeightUsed += w;
          maxConfidence = Math.max(maxConfidence, 0.72);
        }
        // Emit breaking event vetoes for high-severity items within 2h
        if (item.severity === 'high' && ageMs <= 2 * 3_600_000) {
          const isHard = ['hack_risk', 'delisting', 'regulation'].includes(item.category)
            || (item.category === 'macro' && /\b(fomc|cpi|pce|nfp|tariff|emergency)\b|美联储|利率决议|非农|关税|紧急/i.test(`${item.titleZh || ''} ${item.titleEn || ''}`));
          eventVetoes.push({
            id: `eqn-breaking-${item.id}`,
            severity: isHard ? 'hard' : 'soft',
            category: 'event_risk',
            reason: `方程式突发 (${item.primaryChannel})：${(item.titleZh || item.title).slice(0, 90)}`,
            at: item.publishedAt,
            source: '方程式新闻',
          });
        }
      }
    }

    const combinedEvidence = [...eqEvidence, ...evidence].slice(0, 8);
    const direction = weightTotal > 0 ? clamp(dirWeightedSum / weightTotal, -1, 1) : 0;
    const ageHours = latestTs ? (Date.now() - latestTs) / 3_600_000 : 0;
    const stale = ageHours > 72;

    const packet = makePacket('sentiment_research', assetGraph.canonical, {
      asOf: latestTs || Date.now(),
      ttlMs: cfgTtls.sentiment_research,
      stale,
      coverage,
      status: stale ? 'stale' : 'ok',
      direction,
      strength: clamp(Math.abs(direction) + (coverage === 'direct' ? 0.15 : 0), 0, 1),
      confidence: clamp(maxConfidence * (coverage === 'direct' ? 1 : coverage === 'sector_proxy' ? 0.85 : 0.65), 0.15, 0.95),
      regime: eventVetoes.some(v => v.severity === 'hard') ? 'event_risk' : 'neutral',
      eventVetoes: eventVetoes.slice(0, 6),
      evidence: combinedEvidence,
      deepLink: endpoints.sentimentDashboard,
      metrics: {
        marketStance: sentiment?.market_summary?.stance || null,
        marketScore: toNum(sentiment?.market_summary?.score),
        sectorKey: matchedSectorBrief?.key || matchedPlanSector || null,
        sectorStance: matchedSectorBrief?.stance || null,
        sectorScore: toNum(matchedSectorBrief?.score),
        inStockPlan: Boolean(matchedPlanStock),
        cyberVerifiedCount: cyberVerified?.summary?.confirmed ?? null,
        equationNewsCount: eqRecent24h.length,
      },
      latencyMs: Date.now() - started,
    });
    return setCached(cacheKey, packet, cfgTtls.sentiment_research);
  }

  // Adapter 4: Real Options Positioning (Crypto Options Analyzer /data/options-data.json + DailyTrade US whale fallback)
  async function collectOptionsPositioning({ assetGraph, endpoints }) {
    if (!endpoints.optionsAnalyzer && !endpoints.dailytrade) {
      return makePacket('options_positioning', assetGraph.canonical, {
        coverage: 'unavailable',
        status: 'unavailable',
        setupHint: '配置 WORKBENCH_OPTIONS_URL（如 http://127.0.0.1:18767）即可接入 Deribit 期权墙、Max Pain 与 IV 偏度',
      });
    }
    const cacheKey = `options_positioning:${assetGraph.canonical}`;
    const fresh = getCached(cacheKey, false);
    if (fresh) return fresh;

    const started = Date.now();
    const underlying = String(assetGraph.optionsUnderlying || assetGraph.ticker || '').toUpperCase();

    // Path A: Crypto BTC/ETH from Crypto Options Analyzer (/data/options-data.json)
    if (endpoints.optionsAnalyzer && (underlying === 'BTC' || underlying === 'ETH' || assetGraph.assetClass === 'crypto')) {
      const url = `${endpoints.optionsAnalyzer}/data/options-data.json`;
      try {
        const { data, latencyMs, stale } = await fetchJsonCached(`raw:options:${url}`, url, Math.min(RAW_TTLS.options, cfgTtls.options_positioning));
        const coinKey = underlying === 'ETH' ? 'eth' : 'btc';
        const isDirect = underlying === 'BTC' || underlying === 'ETH';
        const stats = analyzeDeribitOptions(data?.[coinKey], coinKey.toUpperCase());
        if (stats) {
          const levels = [];
          if (isDirect && finite(stats.callWall)) {
            levels.push({ price: stats.callWall, kind: 'gamma_wall', label: `Call Wall ${stats.callWall}`, source: 'options', bias: 'resistance' });
          }
          if (isDirect && finite(stats.putWall)) {
            levels.push({ price: stats.putWall, kind: 'gamma_wall', label: `Put Wall ${stats.putWall}`, source: 'options', bias: 'support' });
          }
          if (isDirect && finite(stats.maxPain)) {
            levels.push({ price: stats.maxPain, kind: 'max_pain', label: `Max Pain ${stats.maxPain}`, source: 'options', bias: 'magnet' });
          }

          let dir = 0;
          if (finite(stats.pcr)) {
            if (stats.pcr < 0.7) dir += 0.25;
            else if (stats.pcr > 1.15) dir -= 0.25;
          }
          if (finite(stats.skew25)) {
            if (stats.skew25 > 6) dir -= 0.2;
            else if (stats.skew25 < -4) dir += 0.2;
          }
          dir = clamp(dir, -0.7, 0.7);
          const nearPain = finite(stats.spotPrice) && finite(stats.maxPain) && Math.abs(stats.spotPrice - stats.maxPain) / stats.spotPrice < 0.03;
          const regime = (finite(stats.skew25) && stats.skew25 > 8) ? 'high_vol' : nearPain ? 'range' : 'neutral';

          const packet = makePacket('options_positioning', assetGraph.canonical, {
            asOf: stats.fetchedAt || parseTimestampMs(data?.fetchedAt) || Date.now(),
            ttlMs: cfgTtls.options_positioning,
            stale,
            coverage: isDirect ? 'direct' : 'market_wide',
            status: stale ? 'stale' : 'ok',
            direction: isDirect ? dir : dir * 0.5,
            strength: clamp(Math.max(Math.abs(dir), isDirect && levels.length ? 0.55 : 0.25), 0, 1),
            confidence: isDirect ? 0.78 : 0.45,
            regime,
            levels,
            evidence: [{
              source: 'Crypto Options Analyzer (Deribit)',
              title: `${stats.coin} 期权墙与痛点${isDirect ? '' : ' (大盘参考)'}`,
              summary: [
                finite(stats.callWall) ? `Call Wall $${stats.callWall.toLocaleString()}` : null,
                finite(stats.putWall) ? `Put Wall $${stats.putWall.toLocaleString()}` : null,
                finite(stats.maxPain) ? `Max Pain $${stats.maxPain.toLocaleString()}` : null,
                finite(stats.pcr) ? `P/C OI ${stats.pcr.toFixed(2)}` : null,
                finite(stats.skew25) ? `OTM Skew ${stats.skew25 > 0 ? '+' : ''}${stats.skew25}%` : null,
              ].filter(Boolean).join(' · '),
              url: endpoints.optionsAnalyzer,
              at: stats.fetchedAt || Date.now(),
            }],
            deepLink: endpoints.optionsAnalyzer,
            metrics: {
              ...stats,
              gexSign: nearPain ? 'positive' : (finite(stats.skew25) && stats.skew25 > 8 ? 'negative' : null),
            },
            latencyMs,
          });
          return setCached(cacheKey, packet, cfgTtls.options_positioning);
        }
      } catch {
        const stalePacket = getCached(cacheKey, true);
        if (stalePacket) return stalePacket;
      }
    }

    // Path B: US Equity / ETF whale option flow via DailyTrade sources.us_stock.data.option_alerts[]
    if (endpoints.dailytrade && (assetGraph.assetClass === 'equity' || assetGraph.assetClass === 'index')) {
      const dtUrl = `${endpoints.dailytrade}/dashboard/data/dashboard.json`;
      try {
        const { data, latencyMs, stale } = await fetchJsonCached(`raw:dt_dash:${dtUrl}`, dtUrl, RAW_TTLS.dailytrade);
        const alerts = data?.sources?.us_stock?.data?.option_alerts;
        const hit = Array.isArray(alerts)
          ? alerts.find(a => String(a?.symbol || '').toUpperCase() === underlying || String(a?.symbol || '').toUpperCase() === assetGraph.equity)
          : null;
        if (hit) {
          const callNotional = toNum(hit.call_notional_total) || 0;
          const putNotional = toNum(hit.put_notional_total) || 0;
          const total = callNotional + putNotional;
          const dir = total > 0 ? clamp((callNotional - putNotional) / total, -0.75, 0.75) : 0;
          const topCall = Array.isArray(hit.top_calls) ? hit.top_calls[0] : null;
          const topPut = Array.isArray(hit.top_puts) ? hit.top_puts[0] : null;
          const levels = [];
          if (finite(toNum(topCall?.strike))) {
            levels.push({ price: toNum(topCall.strike), kind: 'gamma_wall', label: `大单 Call 墙 ${topCall.strike}`, source: 'options', bias: 'resistance' });
          }
          if (finite(toNum(topPut?.strike))) {
            levels.push({ price: toNum(topPut.strike), kind: 'gamma_wall', label: `大单 Put 墙 ${topPut.strike}`, source: 'options', bias: 'support' });
          }
          const packet = makePacket('options_positioning', assetGraph.canonical, {
            asOf: parseTimestampMs(data?.updated_at) || Date.now(),
            ttlMs: cfgTtls.options_positioning,
            stale,
            coverage: 'direct',
            status: stale ? 'stale' : 'ok',
            direction: dir,
            strength: clamp(Math.abs(dir) + 0.25, 0, 1),
            confidence: 0.72,
            regime: 'neutral',
            levels,
            evidence: [{
              source: 'DailyTrade 美股期权异动',
              title: `${hit.symbol} 鲸鱼期权流向`,
              summary: `Call $${(callNotional / 1e6).toFixed(1)}M (${hit.call_count || 0}笔) vs Put $${(putNotional / 1e6).toFixed(1)}M (${hit.put_count || 0}笔)${topCall ? ` · 最大 Call ${topCall.strike}` : ''}${topPut ? ` · 最大 Put ${topPut.strike}` : ''}`,
              url: endpoints.dailytrade,
              at: parseTimestampMs(data?.updated_at) || Date.now(),
            }],
            deepLink: endpoints.dailytrade,
            metrics: {
              callWall: toNum(topCall?.strike),
              putWall: toNum(topPut?.strike),
              callNotional,
              putNotional,
              pcr: callNotional > 0 ? Number((putNotional / callNotional).toFixed(3)) : null,
            },
            latencyMs,
          });
          return setCached(cacheKey, packet, cfgTtls.options_positioning);
        }
      } catch {}
    }

    return makePacket('options_positioning', assetGraph.canonical, {
      coverage: 'unavailable',
      status: 'unavailable',
      deepLink: endpoints.optionsAnalyzer || endpoints.dailytrade,
      setupHint: endpoints.optionsAnalyzer
        ? `当前标的 (${underlying}) 暂无直接期权链覆盖（Deribit 支持 BTC/ETH，美股需 DailyTrade 异动流）`
        : '未配置期权数据源',
      latencyMs: Date.now() - started,
    });
  }

  // Adapter 5: Real Funding Arb (/data/rates.json — 6 crypto venues + on-chain US equityOpening)
  async function collectFundingArb({ assetGraph, endpoints }) {
    if (!endpoints.fundingArb) {
      return makePacket('funding_arb', assetGraph.canonical, {
        coverage: 'unavailable',
        status: 'unavailable',
        setupHint: '配置 WORKBENCH_FUNDING_URL（如 http://100.83.152.67:8768）即可接入 6 所资金费率与链上美股费率',
      });
    }
    const cacheKey = `funding_arb:${assetGraph.canonical}`;
    const fresh = getCached(cacheKey, false);
    if (fresh) return fresh;

    const started = Date.now();
    const url = `${endpoints.fundingArb}/data/rates.json`;
    try {
      const { data, latencyMs, stale } = await fetchJsonCached(`raw:funding:${url}`, url, RAW_TTLS.funding);
      const targetTickers = new Set([
        assetGraph.ticker,
        assetGraph.equity,
        assetGraph.fundingSymbol?.replace(/(?:USDT|USDC|USD1)$/i, ''),
      ].filter(Boolean).map(s => String(s).toUpperCase()));

      const venueQuotes = [];
      // 1. Crypto multi-venue rates[]
      if (Array.isArray(data?.rates)) {
        for (const r of data.rates) {
          const sym = String(r?.symbol || '').toUpperCase().replace(/(?:USDT|USDC|USD1|\.P)$/i, '');
          if (!targetTickers.has(sym)) continue;
          const rawRate = toNum(r.fundingRate);
          if (!finite(rawRate)) continue;
          const hours = toNum(r.intervalHours) || 8;
          const rate8h = rawRate * (8 / hours);
          const annualizedPct = rawRate * (24 / hours) * 365 * 100;
          const mark = toNum(r.markPrice);
          const idx = toNum(r.indexPrice);
          const basisBps = finite(mark) && finite(idx) && idx > 0 ? ((mark - idx) / idx) * 10_000 : null;
          venueQuotes.push({
            venue: String(r.exchange || 'unknown'),
            rate8h,
            annualizedPct,
            basisBps,
            oi: toNum(r.openInterest) || 0,
            markPrice: mark,
            intervalHours: hours,
          });
        }
      }

      // 2. On-chain US equity perps equityOpening[].quotes[]
      if (!venueQuotes.length && Array.isArray(data?.equityOpening)) {
        for (const group of data.equityOpening) {
          for (const q of group?.quotes || []) {
            const sym = String(q?.symbol || '').toUpperCase();
            if (!targetTickers.has(sym)) continue;
            const rawRate = toNum(q.rate);
            if (!finite(rawRate)) continue;
            const hours = toNum(q.hours) || 1;
            const rate8h = rawRate * (8 / hours);
            const annualizedPct = rawRate * (24 / hours) * 365 * 100;
            venueQuotes.push({
              venue: String(q.venue || group.venue || 'onchain'),
              rate8h,
              annualizedPct,
              basisBps: null,
              oi: 0,
              markPrice: toNum(q.mark),
              intervalHours: hours,
            });
          }
        }
      }

      if (!venueQuotes.length) {
        return makePacket('funding_arb', assetGraph.canonical, {
          asOf: parseTimestampMs(data?.fetchedAt) || Date.now(),
          coverage: 'unavailable',
          status: 'unavailable',
          deepLink: endpoints.fundingArb,
          setupHint: `Funding Arb 暂无 ${assetGraph.ticker} 永续费率报价`,
          latencyMs,
        });
      }

      const totalOi = venueQuotes.reduce((s, q) => s + (q.oi > 0 ? q.oi : 0), 0);
      const rate8h = totalOi > 0
        ? venueQuotes.reduce((s, q) => s + q.rate8h * (q.oi > 0 ? q.oi : 0), 0) / totalOi
        : medianOf(venueQuotes.map(q => q.rate8h));
      const annualizedPct = finite(rate8h) ? rate8h * 3 * 365 * 100 : null;
      const basisBps = medianOf(venueQuotes.map(q => q.basisBps).filter(finite));
      const minRate8h = Math.min(...venueQuotes.map(q => q.rate8h));
      const maxRate8h = Math.max(...venueQuotes.map(q => q.rate8h));
      const arbSpreadAnnualPct = Number(((maxRate8h - minRate8h) * 3 * 365 * 100).toFixed(2));

      const eventVetoes = [];
      if (finite(rate8h) && Math.abs(rate8h) >= 0.0008) {
        eventVetoes.push({ id: 'funding-arb-crowded-hard', severity: 'hard', category: 'crowding', reason: `跨所资金费极端拥挤 (${(rate8h * 100).toFixed(3)}%/8h · 年化 ${annualizedPct.toFixed(1)}%)`, source: 'funding_arb' });
      } else if (finite(rate8h) && Math.abs(rate8h) >= 0.0005) {
        eventVetoes.push({ id: 'funding-arb-crowded-soft', severity: 'soft', category: 'crowding', reason: `跨所资金费偏高 (${(rate8h * 100).toFixed(3)}%/8h · 年化 ${annualizedPct.toFixed(1)}%)`, source: 'funding_arb' });
      }

      const direction = finite(rate8h) && Math.abs(rate8h) >= 0.00025
        ? clamp(-Math.sign(rate8h) * Math.min(0.75, Math.abs(rate8h) * 800), -0.75, 0.75)
        : 0;
      const venueList = [...new Set(venueQuotes.map(q => q.venue))];
      const packet = makePacket('funding_arb', assetGraph.canonical, {
        asOf: parseTimestampMs(data?.fetchedAt) || Date.now(),
        ttlMs: cfgTtls.funding_arb,
        stale,
        coverage: 'direct',
        status: stale ? 'stale' : 'ok',
        direction,
        strength: clamp(Math.max(Math.abs(direction), venueQuotes.length >= 3 ? 0.35 : 0.2), 0, 1),
        confidence: venueQuotes.length >= 3 ? 0.82 : 0.7,
        regime: eventVetoes.length ? 'squeeze' : 'neutral',
        eventVetoes,
        evidence: [{
          source: 'Funding Arb',
          title: `${assetGraph.ticker} 跨所资金费 (${venueList.length} 所)`,
          summary: `加权 8h ${(rate8h * 100).toFixed(4)}% · 年化 ${annualizedPct.toFixed(1)}% · 跨所利差 ${arbSpreadAnnualPct.toFixed(1)}%${finite(basisBps) ? ` · 基差 ${basisBps.toFixed(1)}bps` : ''} (${venueList.join('/')})`,
          url: endpoints.fundingArb,
          at: parseTimestampMs(data?.fetchedAt) || Date.now(),
        }],
        deepLink: endpoints.fundingArb,
        metrics: {
          fundingRate8h: Number(rate8h.toFixed(6)),
          annualizedPct: Number(annualizedPct.toFixed(2)),
          arbSpreadAnnualPct,
          basisBps: finite(basisBps) ? Number(basisBps.toFixed(2)) : null,
          venueCount: venueList.length,
          venues: venueQuotes.slice(0, 6).map(q => ({ venue: q.venue, rate8h: Number(q.rate8h.toFixed(6)), annualizedPct: Number(q.annualizedPct.toFixed(2)) })),
        },
        latencyMs,
      });
      return setCached(cacheKey, packet, cfgTtls.funding_arb);
    } catch {
      const stale = getCached(cacheKey, true);
      if (stale) return stale;
      return makePacket('funding_arb', assetGraph.canonical, {
        coverage: 'unavailable',
        status: 'unavailable',
        deepLink: endpoints.fundingArb,
        setupHint: `无法连接跨所资金费服务 (${endpoints.fundingArb})`,
        latencyMs: Date.now() - started,
      });
    }
  }

  // Adapter 6: Real FResearch (https://fresearch.cc.cd) + DailyTrade (https://dailytrade.cc.cd)
  async function collectIbResearch({ assetGraph, endpoints }) {
    if (!endpoints.fresearch && !endpoints.dailytrade) {
      return makePacket('ib_research', assetGraph.canonical, {
        coverage: 'unavailable',
        status: 'unavailable',
        setupHint: '配置 WORKBENCH_FRESEARCH_URL (https://fresearch.cc.cd) 或 WORKBENCH_DAILYTRADE_URL (https://dailytrade.cc.cd) 即可接入投行评级与多维交易计划',
      });
    }
    const cacheKey = `ib_research:${assetGraph.canonical}`;
    const fresh = getCached(cacheKey, false);
    if (fresh) return fresh;

    const started = Date.now();
    const sym = String(assetGraph.equity || assetGraph.ticker || '').toUpperCase();
    const symLower = sym.toLowerCase();

    async function loadFResearch() {
      if (!endpoints.fresearch) throw new Error('unconfigured');
      const indexUrl = `${endpoints.fresearch}/`;
      const htmlRes = await fetchTextCached(`raw:fr_html:${indexUrl}`, indexUrl, RAW_TTLS.fresearch);
      const match = /\/api\/ratings\/[a-f0-9]+\.json/i.exec(String(htmlRes.data || ''));
      if (!match) throw new Error('ratings json path not found');
      const ratingsUrl = `${endpoints.fresearch}${match[0]}`;
      const jsonRes = await fetchJsonCached(`raw:fr_ratings:${ratingsUrl}`, ratingsUrl, RAW_TTLS.fresearch);
      return { rows: Array.isArray(jsonRes.data) ? jsonRes.data : [], stale: htmlRes.stale || jsonRes.stale, latencyMs: htmlRes.latencyMs + jsonRes.latencyMs };
    }

    async function loadDailyTrade() {
      if (!endpoints.dailytrade) throw new Error('unconfigured');
      const dashUrl = `${endpoints.dailytrade}/dashboard/data/dashboard.json`;
      const sigUrl = `${endpoints.dailytrade}/dashboard/data/crypto_signals.json`;
      const [dashRes, sigRes] = await Promise.allSettled([
        fetchJsonCached(`raw:dt_dash:${dashUrl}`, dashUrl, RAW_TTLS.dailytrade),
        fetchJsonCached(`raw:dt_sig:${sigUrl}`, sigUrl, RAW_TTLS.dailytrade),
      ]);
      if (dashRes.status !== 'fulfilled' && sigRes.status !== 'fulfilled') {
        throw new Error('dailytrade unavailable');
      }
      return {
        dash: dashRes.status === 'fulfilled' ? dashRes.value.data : null,
        cryptoSignals: sigRes.status === 'fulfilled' ? sigRes.value.data : null,
        stale: (dashRes.status === 'fulfilled' && dashRes.value.stale) || (sigRes.status === 'fulfilled' && sigRes.value.stale),
      };
    }

    const [frRes, dtRes] = await Promise.allSettled([loadFResearch(), loadDailyTrade()]);
    if (frRes.status !== 'fulfilled' && dtRes.status !== 'fulfilled') {
      const stale = getCached(cacheKey, true);
      if (stale) return stale;
      return makePacket('ib_research', assetGraph.canonical, {
        coverage: 'unavailable',
        status: 'unavailable',
        deepLink: endpoints.fresearch || endpoints.dailytrade,
        setupHint: '无法连接 FResearch / DailyTrade 服务',
        latencyMs: Date.now() - started,
      });
    }

    const levels = [];
    const evidence = [];
    const eventVetoes = [];
    const targetPrices = [];
    let dirSum = 0;
    let dirWeight = 0;
    let coverage = 'market_wide';
    let latestTs = 0;
    let anyStale = false;
    const metrics = {
      fresearchConnected: frRes.status === 'fulfilled',
      dailytradeConnected: dtRes.status === 'fulfilled',
    };

    // 1. Parse FResearch Analyst Ratings & Consensus Target Price
    if (frRes.status === 'fulfilled') {
      const { rows, stale } = frRes.value;
      if (stale) anyStale = true;
      const matchSet = new Set([sym, assetGraph.ticker, ...(assetGraph.aliases || [])].filter(Boolean).map(s => String(s).toUpperCase()));
      const matchedRows = rows.filter(r => {
        const s = String(r?.s || '').toUpperCase();
        return s && (matchSet.has(s) || (assetGraph.canonical.startsWith('HK:') && s.replace(/^0+/, '') === sym.replace(/^0+/, '')));
      });
      if (matchedRows.length) {
        coverage = 'direct';
        const parsed = matchedRows.slice(0, 12).map(parseFResearchRatingRow);
        let up = 0, down = 0, flat = 0;
        for (const p of parsed) {
          if (p.actionScore >= 0.8) up++;
          else if (p.actionScore <= -0.8) down++;
          else flat++;
          if (finite(p.targetPrice) && p.targetPrice > 0) targetPrices.push(p.targetPrice);
          const dTs = parseTimestampMs(p.date);
          if (dTs) latestTs = Math.max(latestTs, dTs);
        }
        const avgAction = parsed.reduce((s, p) => s + p.actionScore, 0) / parsed.length;
        dirSum += clamp(avgAction, -0.85, 0.85) * 1.1;
        dirWeight += 1.1;

        const stockUrl = `${endpoints.fresearch}/stocks/${encodeURIComponent(symLower)}/`;
        const top3 = parsed.slice(0, 3).map(p => `${p.broker} ${p.actionLabel}${p.ratingText ? `(${p.ratingText})` : ''}${finite(p.targetPrice) ? ` PT $${p.targetPrice}` : ''}`).join('；');
        evidence.push({
          source: 'FResearch 投行评级',
          title: `${sym} 近期 ${parsed.length} 份投行评级 (上调${up}/维持${flat}/下调${down})`,
          summary: top3,
          url: stockUrl,
          at: latestTs || Date.now(),
        });
        metrics.fresearchRatingsCount = matchedRows.length;
        metrics.fresearchUpgrades = up;
        metrics.fresearchDowngrades = down;
      }
    }

    // 2. Parse DailyTrade dashboard.json + crypto_signals.json
    if (dtRes.status === 'fulfilled') {
      const { dash, cryptoSignals, stale } = dtRes.value;
      if (stale) anyStale = true;
      const dtTs = parseTimestampMs(dash?.updated_at ?? cryptoSignals?.updated_at);
      if (dtTs) latestTs = Math.max(latestTs, dtTs);

      // 2a. Crypto: Coinglass positioning + heatmap liquidation clusters + crypto_signals
      if (assetGraph.assetClass === 'crypto') {
        const coinLower = symLower;
        const cg = dash?.sources?.coinglass?.data?.[coinLower];
        if (cg && typeof cg === 'object') {
          coverage = 'direct';
          const longRatio = toNum(cg.long_ratio);
          const lsRatio = toNum(cg.long_short_ratio);
          const crowded = String(cg.crowded_side || '').toUpperCase();
          if (crowded === 'LONG' && (finite(longRatio) ? longRatio >= 0.62 : true)) {
            dirSum += -0.35 * 0.8;
            dirWeight += 0.8;
            if (finite(longRatio) && longRatio >= 0.68) {
              eventVetoes.push({ id: `dt-cg-crowd-${coinLower}`, severity: 'soft', category: 'crowding', reason: `DailyTrade Coinglass 多头拥挤 (多空比 ${lsRatio ?? '—'} · 多头占比 ${(longRatio * 100).toFixed(1)}%)`, source: 'dailytrade' });
            }
          } else if (crowded === 'SHORT' && (finite(longRatio) ? longRatio <= 0.38 : true)) {
            dirSum += 0.35 * 0.8;
            dirWeight += 0.8;
            if (finite(longRatio) && longRatio <= 0.32) {
              eventVetoes.push({ id: `dt-cg-crowd-${coinLower}`, severity: 'soft', category: 'crowding', reason: `DailyTrade Coinglass 空头拥挤 (多空比 ${lsRatio ?? '—'} · 空头占比 ${((1 - longRatio) * 100).toFixed(1)}%)`, source: 'dailytrade' });
            }
          }

          // Top high-density upper & lower liquidation heatmap clusters -> overlay levels
          const bins = Array.isArray(cg.heatmap_bins) ? cg.heatmap_bins : [];
          const upperPeak = bins.filter(b => b.side === 'upper' && finite(toNum(b.price)) && finite(toNum(b.density))).sort((a, b) => b.density - a.density)[0];
          const lowerPeak = bins.filter(b => b.side === 'lower' && finite(toNum(b.price)) && finite(toNum(b.density))).sort((a, b) => b.density - a.density)[0];
          if (upperPeak) {
            levels.push({ price: Number(toNum(upperPeak.price).toFixed(2)), kind: 'liq', label: `上方空头清算密集区 ${Math.round(upperPeak.price)}`, source: 'dailytrade', bias: 'resistance' });
          }
          if (lowerPeak) {
            levels.push({ price: Number(toNum(lowerPeak.price).toFixed(2)), kind: 'liq', label: `下方多头清算密集区 ${Math.round(lowerPeak.price)}`, source: 'dailytrade', bias: 'support' });
          }
          evidence.push({
            source: 'DailyTrade Coinglass',
            title: `${sym} 清算热力与拥挤度 (${crowded || '均衡'})`,
            summary: [
              finite(lsRatio) ? `多空比 ${lsRatio.toFixed(2)}` : null,
              upperPeak ? `上方清算带 $${Math.round(upperPeak.price).toLocaleString()}` : null,
              lowerPeak ? `下方清算带 $${Math.round(lowerPeak.price).toLocaleString()}` : null,
            ].filter(Boolean).join(' · ') || '已接入 Coinglass 仓位估算',
            url: endpoints.dailytrade,
            at: dtTs || Date.now(),
          });
          metrics.coinglassCrowdedSide = crowded || null;
          metrics.coinglassLongShortRatio = lsRatio;
        }

        const sigRow = Array.isArray(cryptoSignals?.signals)
          ? cryptoSignals.signals.find(s => String(s?.symbol || '').toUpperCase() === sym)
          : null;
        if (sigRow) {
          coverage = 'direct';
          if (sigRow.buy_signal) { dirSum += 0.65; dirWeight += 1; }
          else if (sigRow.sell_signal) { dirSum += -0.65; dirWeight += 1; }
          else if (sigRow.near_long) { dirSum += 0.3; dirWeight += 0.6; }
          else if (sigRow.near_short) { dirSum += -0.3; dirWeight += 0.6; }
          evidence.push({
            source: 'DailyTrade 策略信号',
            title: `${sym} 信号：${sigRow.overall || (sigRow.buy_signal ? '买入' : sigRow.sell_signal ? '卖出' : '观察')}`,
            summary: [
              finite(toNum(sigRow.rsi)) ? `RSI ${toNum(sigRow.rsi).toFixed(1)}` : null,
              finite(toNum(sigRow.entry_long)) ? `做多触发 ${sigRow.entry_long}` : null,
              finite(toNum(sigRow.entry_short)) ? `做空触发 ${sigRow.entry_short}` : null,
            ].filter(Boolean).join(' · ') || '持续跟踪中',
            url: endpoints.dailytrade,
            at: dtTs || Date.now(),
          });
          metrics.dailytradeSignal = sigRow.overall || null;
        }
      }

      // 2b. US Equities / ETFs: yahoo_upgrades, earnings veto, vix, etf signals
      const us = dash?.sources?.us_stock?.data;
      if (us && typeof us === 'object') {
        if (finite(toNum(us.vix?.value))) metrics.vix = toNum(us.vix.value);
        const upgrades = Array.isArray(us.yahoo_upgrades)
          ? us.yahoo_upgrades.filter(u => String(u?.symbol || '').toUpperCase() === sym)
          : [];
        if (upgrades.length) {
          coverage = 'direct';
          let uScore = 0;
          for (const u of upgrades.slice(0, 6)) {
            const act = String(u.action || '').toLowerCase();
            if (act === 'up' || act === 'init') uScore += 0.6;
            else if (act === 'down') uScore -= 0.7;
            const pt = toNum(u.pt_current);
            if (finite(pt) && pt > 0) targetPrices.push(pt);
          }
          dirSum += clamp(uScore / Math.min(upgrades.length, 6), -0.8, 0.8) * 0.9;
          dirWeight += 0.9;
          const u0 = upgrades[0];
          evidence.push({
            source: 'DailyTrade 华尔街评级',
            title: `${sym} ${u0.firm} (${u0.action}: ${u0.from_grade || '—'}→${u0.to_grade || '—'})`,
            summary: upgrades.slice(0, 3).map(u => `${u.firm} ${u.to_grade || u.action}${finite(toNum(u.pt_current)) ? ` PT $${u.pt_current}` : ''}`).join('；'),
            url: endpoints.dailytrade,
            at: parseTimestampMs(u0.date) || dtTs || Date.now(),
          });
        }
        // Upcoming earnings veto (<72h)
        const earnDateStr = us.earnings && typeof us.earnings === 'object' ? us.earnings[sym] : null;
        if (typeof earnDateStr === 'string' && earnDateStr.trim()) {
          const earnTs = Date.parse(`${earnDateStr.trim()}T21:00:00Z`);
          if (Number.isFinite(earnTs)) {
            const hoursAhead = (earnTs - Date.now()) / 3_600_000;
            if (hoursAhead >= -4 && hoursAhead <= 24) {
              eventVetoes.push({ id: `dt-earnings-${sym}`, severity: 'hard', category: 'event_risk', reason: `${sym} 财报将在 24h 内公布 (${earnDateStr})`, at: earnTs, source: 'dailytrade' });
            } else if (hoursAhead > 24 && hoursAhead <= 72) {
              eventVetoes.push({ id: `dt-earnings-${sym}`, severity: 'soft', category: 'event_risk', reason: `${sym} 财报临近 (${earnDateStr})`, at: earnTs, source: 'dailytrade' });
            }
          }
        }
      }

      const etfRow = Array.isArray(cryptoSignals?.etfs)
        ? cryptoSignals.etfs.find(e => String(e?.symbol || '').toUpperCase() === sym)
        : null;
      if (etfRow) {
        coverage = 'direct';
        evidence.push({
          source: 'DailyTrade ETF 信号',
          title: `${sym} 趋势评估：${etfRow.overall || '观察'}`,
          summary: `1D ${etfRow.trends?.['1D']?.bias || '—'} · 4H ${etfRow.trends?.['4H']?.bias || '—'}`,
          url: endpoints.dailytrade,
          at: dtTs || Date.now(),
        });
      }

      // 2c. Macro summary & Twitter tape
      const ibSum = dash?.sources?.ib_research?.data?.summary;
      if (ibSum?.Core_Thesis && !String(ibSum.Core_Thesis).includes('暂无可用缓存')) {
        evidence.push({ source: 'DailyTrade 投行宏观', title: '宏观核心主线', summary: String(ibSum.Core_Thesis).slice(0, 220), url: endpoints.dailytrade, at: dtTs || Date.now() });
      }
      const tweets = dash?.sources?.twitter?.data?.latest_tweets;
      if (Array.isArray(tweets) && sym.length >= 2) {
        const tickerRe = new RegExp(`(?<![A-Z0-9])${sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Z0-9])`, 'i');
        const twHit = tweets.find(tw => tickerRe.test(String(tw?.text || tw?.content || tw?.title || '')));
        if (twHit) {
          evidence.push({
            source: 'DailyTrade Tape',
            title: twHit.author ? `@${twHit.author}` : '市场快讯',
            summary: String(twHit.text || twHit.content || twHit.title || '').slice(0, 200),
            url: twHit.url || endpoints.dailytrade,
            at: parseTimestampMs(twHit.created_at || twHit.time) || dtTs || Date.now(),
          });
        }
      }
    }

    // Consensus target price overlay level from FResearch + Yahoo upgrades
    const consensusTarget = medianOf(targetPrices);
    if (finite(consensusTarget) && consensusTarget > 0) {
      const roundedPt = Number(consensusTarget.toFixed(2));
      levels.unshift({ price: roundedPt, kind: 'research_target', label: `投行一致目标价 $${roundedPt}`, source: 'ib_research', bias: 'target' });
      metrics.consensusTargetPrice = roundedPt;
      metrics.targetSampleCount = targetPrices.length;
    }

    const direction = dirWeight > 0 ? clamp(dirSum / dirWeight, -1, 1) : 0;
    const confidence = coverage === 'direct' ? 0.78 : 0.55;
    const packet = makePacket('ib_research', assetGraph.canonical, {
      asOf: latestTs || Date.now(),
      ttlMs: cfgTtls.ib_research,
      stale: anyStale,
      coverage,
      status: anyStale ? 'stale' : 'ok',
      direction,
      strength: clamp(Math.abs(direction) + (levels.length ? 0.2 : 0), 0, 1),
      confidence,
      regime: eventVetoes.some(v => v.severity === 'hard') ? 'event_risk' : 'neutral',
      levels,
      eventVetoes,
      evidence: evidence.slice(0, 6),
      deepLink: endpoints.fresearch && assetGraph.assetClass === 'equity'
        ? `${endpoints.fresearch}/stocks/${encodeURIComponent(symLower)}/`
        : (endpoints.dailytrade || endpoints.fresearch),
      metrics,
      latencyMs: Date.now() - started,
    });
    return setCached(cacheKey, packet, cfgTtls.ib_research);
  }

  async function collectSignals({ symbol, interval = '1h', bars = [], drawings = null, precision = 2 } = {}) {
    const assetGraph = resolveAssetGraph(symbol, catalog);
    const endpoints = resolveEndpoints();
    const results = await Promise.allSettled([
      collectTechnical({ symbol, interval, bars, drawings, precision, assetGraph }),
      collectPortfolioDerivatives({ assetGraph, endpoints }),
      collectSentimentResearch({ assetGraph, endpoints }),
      collectOptionsPositioning({ assetGraph, endpoints }),
      collectFundingArb({ assetGraph, endpoints }),
      collectIbResearch({ assetGraph, endpoints }),
    ]);

    const pillarOrder = ['technical', 'portfolio_derivatives', 'sentiment_research', 'options_positioning', 'funding_arb', 'ib_research'];
    const packets = results.map((res, idx) => {
      if (res.status === 'fulfilled') return res.value;
      return makePacket(pillarOrder[idx], assetGraph.canonical, {
        coverage: 'unavailable',
        status: 'unavailable',
        setupHint: res.reason?.message || '适配器运行异常',
      });
    });

    const byPillar = Object.fromEntries(packets.map(p => [p.pillar, p]));
    return {
      symbol,
      interval,
      asOf: Date.now(),
      assetGraph,
      pillars: packets,
      byPillar,
      drawingAudit: byPillar.technical?.metrics?.drawingAudit || { count: 0, items: [] },
    };
  }

  async function checkAdaptersHealth() {
    const endpoints = resolveEndpoints();
    const probes = [
      { id: 'binance_monitor', name: 'Binance 仓位监控', pillar: 'portfolio_derivatives', host: 'shang', url: endpoints.binanceMonitor, probePath: '/api/live', mode: 'json' },
      { id: 'longport_bridge', name: 'LongPort 港美股持仓', pillar: 'portfolio_derivatives', host: 'shang', url: endpoints.longportBridge, probePath: '/api/intents', mode: 'json' },
      { id: 'sentiment_dashboard', name: '情绪与行业看板', pillar: 'sentiment_research', host: 'shang', url: endpoints.sentimentDashboard, probePath: '/healthz', mode: 'json' },
      { id: 'options_analyzer', name: '期权定位 (Options)', pillar: 'options_positioning', host: 'mac', url: endpoints.optionsAnalyzer, probePath: '/data/options-data.json', mode: 'json', rawCacheKey: endpoints.optionsAnalyzer ? `raw:options:${endpoints.optionsAnalyzer}/data/options-data.json` : null, rawTtl: RAW_TTLS.options },
      { id: 'funding_arb', name: '跨所资金费 (Funding)', pillar: 'funding_arb', host: 'mac', url: endpoints.fundingArb, probePath: '/data/rates.json', mode: 'json', rawCacheKey: endpoints.fundingArb ? `raw:funding:${endpoints.fundingArb}/data/rates.json` : null, rawTtl: RAW_TTLS.funding },
      { id: 'ib_research', name: 'FResearch 投行研报', pillar: 'ib_research', host: 'mac', url: endpoints.fresearch, probePath: '/', mode: 'text', rawCacheKey: endpoints.fresearch ? `raw:fr_html:${endpoints.fresearch}/` : null, rawTtl: RAW_TTLS.fresearch },
      { id: 'dailytrade', name: 'DailyTrade 交易计划', pillar: 'ib_research', host: 'mac', url: endpoints.dailytrade, probePath: '/dashboard/data/history/index.json', mode: 'json' },
    ];

    const settled = await Promise.allSettled(probes.map(async (svc) => {
      if (!svc.url) {
        return {
          ...svc,
          configured: false,
          status: 'unconfigured',
          latencyMs: null,
          freshnessMs: null,
          detail: '未配置上游 URL（可通过 integrations.json 或环境变量接入）',
          deepLink: null,
        };
      }
      const started = Date.now();
      const targetUrl = `${svc.url}${svc.probePath}`;
      try {
        let data = null;
        let latencyMs = 0;
        if (svc.rawCacheKey) {
          const res = svc.mode === 'text'
            ? await fetchTextCached(svc.rawCacheKey, targetUrl, svc.rawTtl, cfgTimeouts.healthMs)
            : await fetchJsonCached(svc.rawCacheKey, targetUrl, svc.rawTtl, cfgTimeouts.healthMs);
          data = res.data;
          latencyMs = res.latencyMs;
        } else if (svc.mode === 'text') {
          const res = await fetchTextWithTimeout(fetchImpl, targetUrl, cfgTimeouts.healthMs);
          data = res.data;
          latencyMs = res.latencyMs;
        } else {
          const res = await fetchJsonWithTimeout(fetchImpl, targetUrl, cfgTimeouts.healthMs);
          data = res.data;
          latencyMs = res.latencyMs;
        }
        const ts = typeof data === 'object' && data !== null
          ? parseTimestampMs(data?.ts ?? data?.time ?? data?.fetchedAt ?? data?.generatedAt ?? data?.updatedAt ?? data?.updated_at)
          : null;
        return {
          ...svc,
          configured: true,
          status: 'online',
          latencyMs,
          freshnessMs: ts ? Math.max(0, Date.now() - ts) : 0,
          detail: '连接正常',
          deepLink: svc.url,
        };
      } catch (err) {
        return {
          ...svc,
          configured: true,
          status: 'offline',
          latencyMs: Date.now() - started,
          freshnessMs: null,
          detail: err?.name === 'AbortError' ? `请求超时 (>${cfgTimeouts.healthMs}ms)` : (err?.message || '无法连接'),
          deepLink: svc.url,
        };
      }
    }));

    const services = settled.map((r, i) => r.status === 'fulfilled' ? r.value : { ...probes[i], configured: Boolean(probes[i].url), status: 'offline', latencyMs: null, freshnessMs: null, detail: '探测失败', deepLink: probes[i].url || null });

    // Append Equation News live service status (zero extra network call; reads in-memory service state)
    const eqStatus = typeof equationNews?.status === 'function' ? equationNews.status() : null;
    const eqOnline = eqStatus && (eqStatus.state === 'connected' || eqStatus.state === 'polling');
    const eqStatusCode = !eqStatus
      ? 'unconfigured'
      : !eqStatus.enabled
        ? 'unconfigured'
        : eqOnline
          ? 'online'
          : eqStatus.state === 'reconnecting'
            ? 'degraded'
            : 'offline';
    const eqDetail = !eqStatus
      ? '未启用方程式新闻服务'
      : eqOnline
        ? `WS ${eqStatus.wsState} / REST ${eqStatus.restState} · 已缓存 ${eqStatus.buffered} 条`
        : (eqStatus.lastError || `状态：${eqStatus.state} (WS ${eqStatus.wsState} / REST ${eqStatus.restState})`);
    services.splice(3, 0, {
      id: 'equation_news',
      name: '方程式实时快讯 (Equation News)',
      pillar: 'sentiment_research',
      host: 'shang',
      configured: Boolean(eqStatus && eqStatus.enabled),
      url: eqStatus?.restUrl || 'https://api.eqn.news/public/v1/news',
      status: eqStatusCode,
      latencyMs: null,
      freshnessMs: eqStatus?.lastMessageAt ? Math.max(0, Date.now() - eqStatus.lastMessageAt) : null,
      detail: eqDetail,
      buffered: eqStatus?.buffered ?? 0,
      wsState: eqStatus?.wsState ?? 'disabled',
      restState: eqStatus?.restState ?? 'disabled',
      lastMessageAt: eqStatus?.lastMessageAt ?? null,
      deepLink: 'https://eqn.news',
    });

    return {
      ok: true,
      checkedAt: Date.now(),
      onlineCount: services.filter(s => s.status === 'online').length,
      configuredCount: services.filter(s => s.configured).length,
      totalCount: services.length,
      services,
      adapters: services,
    };
  }

  return {
    collectSignals,
    checkAdaptersHealth,
    resolveEndpoints,
    clearCache: () => { cache.clear(); rawCache.clear(); },
  };
}
