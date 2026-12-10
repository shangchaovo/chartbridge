// 拆股回溯调整：币安 TradFi 股票永续（fapi exchangeInfo underlyingType=EQUITY）的K线
// 按合约原始成交价记录，正股拆股（如 SNDK 2026-11-20 8:1）不会回溯历史，
// 跨拆股日的均线、结构、回测全部失真。Yahoo/TradingView 的正股K线本身已回溯，只有币安合约源需要这里处理。
//
// 做法：exchangeInfo 识别股票永续（baseAsset 即正股代码）→ Yahoo chart events 拉拆股事件 →
// 在永续自身序列里定位实际切换K线（拆股时合约停牌换算，前后两根K线差≈拆股比例；Yahoo 事件
// 时间戳与合约实际切换时刻有偏差，不能直接用）→ 把切换边界之前的K线回溯：价格×den/num、
// 成交量×num/den、成交额不变（USD 成交额天然守恒）。日/周K边界取切换K线所在 UTC 日零点；
// 跨拆股时刻的那根K线单独处理：混合口径只换算拆股前字段，停牌导致整根拆股后口径的不动。
import { readFile, writeFile, rename, mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { marketFetch } from './market-routing.mjs';
import { INTERVAL_MS } from '../src/bar-countdown.js';
import { isPriceConsistentWithUnderlying } from './corporate-actions.mjs';

const TIMEOUT_MS = 12_000;
const REFRESH_TTL = 24 * 3600e3;      // exchangeInfo / Yahoo 拆股事件缓存
const RETRY_TTL = 3600e3;             // 上游失败后的重试间隔
const DAY_MS = 86400e3;
const CONTRACT_RE = /^(?:TV:)?BINANCE:([A-Z0-9]{2,24}(?:USDT|USDC|USD1))(?:\.P)?$/;
const CURRENCY_RE = /(?:USDT|USDC|USD1)$/;
const finite = value => value !== null && value !== undefined && Number.isFinite(Number(value));

let statePath = null;
let state = null;          // {contracts, splits, resolved, applied}
let pinDirty = false;
const inflight = new Map();

function dayStart(ts) { return Math.floor(ts / DAY_MS) * DAY_MS; }

async function readJson(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch { return fallback; }
}

async function writeState() {
  if (!statePath || !state) return;
  const temporary = `${statePath}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(state));
    await rename(temporary, statePath);
  } catch { /* 状态盘只是加速与迁移标记，失败不影响行情 */ }
}

async function fetchJson(url, provider) {
  const response = await marketFetch(url, {
    headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 LocalChart/1.0' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`${provider} HTTP ${response.status}`);
  return response.json();
}

// contract 'SNDKUSDT' -> {base:'SNDK', equity:true|false}；null=暂时无法判定（fail-open 不调整）
async function contractInfo(contract) {
  const known = state.contracts[contract];
  if (known && Date.now() - known.checkedAt < (known.checkedAt === known.failedAt ? RETRY_TTL : REFRESH_TTL)) {
    return known.failedAt ? null : known;
  }
  try {
    const payload = await fetchJson('https://www.binance.com/fapi/v1/exchangeInfo', '币安 exchangeInfo');
    const contracts = {};
    for (const item of payload?.symbols || []) {
      if (!item?.symbol || !(item.baseAsset || '').match(/^[A-Z0-9]{1,20}$/)) continue;
      contracts[item.symbol] = { base: item.baseAsset, equity: item.underlyingType === 'EQUITY' };
    }
    state.contracts = Object.fromEntries(Object.entries(contracts).map(([key, value]) =>
      [key, { ...value, checkedAt: Date.now() }]));
    // 全量刷新后保留其它合约的旧记录没有意义，直接整体替换。
    writeState();
    const info = state.contracts[contract];
    return info?.equity ? info : (info ? { base: info.base, equity: false } : null);
  } catch {
    state.contracts[contract] = { ...(known || {}), checkedAt: Date.now(), failedAt: Date.now() };
    writeState();
    return null;
  }
}

// base 'SNDK' -> Yahoo 拆股事件 + 现价（用于正股对口的粗校验）；null=未知（fail-open）
async function yahooSplits(base, referencePrice) {
  const known = state.splits[base];
  if (known && Date.now() - known.checkedAt < (known.failedAt || known.mismatchAt ? RETRY_TTL : REFRESH_TTL)) {
    return known.failedAt ? null : known;
  }
  try {
    const payload = await fetchJson(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(base)}?interval=1d&range=10y&events=split`,
      'Yahoo 拆股事件');
    const result = payload?.chart?.result?.[0];
    const raw = result?.events?.splits || {};
    const splits = Object.values(raw)
      .filter(item => finite(item?.date) && finite(item?.numerator) && finite(item?.denominator)
        && item.numerator > 0 && item.denominator > 0 && item.numerator !== item.denominator)
      .map(item => ({ date: item.date * 1000, num: item.numerator, den: item.denominator, ratio: item.splitRatio || `${item.numerator}:${item.denominator}` }))
      .sort((a, b) => a.date - b.date);
    const price = Number(result?.meta?.regularMarketPrice);
    // 正股对口校验：接受拆后现价或任一拆前累积倍率价，修复旧版 MSTR/NVDA 误判 mismatchAt 的问题。
    const mismatch = finite(price) && finite(referencePrice) && referencePrice > 0
      && !isPriceConsistentWithUnderlying(referencePrice, price, splits);
    state.splits[base] = { checkedAt: Date.now(), price: finite(price) ? price : null, splits, ...(mismatch ? { mismatchAt: Date.now() } : {}) };
    writeState();
    return mismatch ? { ...state.splits[base], splits: [] } : state.splits[base];
  } catch {
    state.splits[base] = { ...(known || {}), checkedAt: Date.now(), failedAt: Date.now() };
    writeState();
    return null;
  }
}

// 在永续序列里定位拆股切换边界：相邻两根收盘价之比 ≈ 拆股比例（±2 倍容差），
// 取最贴近 Yahoo 事件时间（7 天内）的那处；找不到返回 null。
export function detectSwitchTs(candles, num, den, eventDate) {
  const m = Math.max(num / den, den / num);
  let best = null;
  for (let index = 0; index < candles.length - 1; index += 1) {
    const previous = Number(candles[index]?.close), next = Number(candles[index + 1]?.close);
    if (!(previous > 0) || !(next > 0)) continue;
    const step = Math.max(previous / next, next / previous);
    if (step < m / 2 || step > m * 2) continue;
    const distance = Math.abs(candles[index + 1].timestamp - eventDate);
    if (distance > 7 * DAY_MS) continue;
    if (!best || distance < best.distance) best = { switchTs: candles[index + 1].timestamp, distance };
  }
  return best?.switchTs ?? null;
}

// 跨拆股时刻的K线不能整体缩放。它可能是混合口径（开=拆股前、收=拆股后），也可能是
// 停牌导致整根只有拆股后成交（桶起点落在停牌段）。用开盘价相对前一根（已回溯）收盘的
// 倍数判断：差约一个拆股比例→混合，只把拆股前口径的字段换算——正向拆股（拆股后价更低）
// 开/高来自拆股前，反向拆股开/低来自拆股前；同口径→保持原样。
export function repairMixedBar(bar, num, den, switchTs, period, prevClose = null) {
  const start = Number(bar?.timestamp);
  if (!Number.isFinite(start) || !(start <= switchTs && switchTs < start + period)) return bar;
  const factor = den / num;
  const m = Math.max(factor, 1 / factor);
  const reference = Number.isFinite(prevClose) && prevClose > 0 ? bar.open / prevClose : bar.open / bar.close;
  const step = Math.max(reference, 1 / reference);
  if (!(step >= m / 2 && step <= m * 2)) return bar; // 与前一根同口径（整根拆股后），不动
  const next = { ...bar };
  if (factor < 1) {
    next.open = bar.open * factor;
    next.high = bar.high * factor;
  } else {
    next.open = bar.open * factor;
    next.low = bar.low * factor;
  }
  next.high = Math.max(next.high, next.open, next.close, next.low);
  next.low = Math.min(next.low, next.open, next.close, next.high);
  next.open = Math.min(Math.max(next.open, next.low), next.high);
  return next;
}

// 纯函数：按已解析的拆股列表回溯K线。splits: [{date,num,den,switchTs?}]，interval 决定日/周边界。
export function applySplitAdjustment(candles, splits, interval) {
  if (!Array.isArray(candles) || !candles.length || !Array.isArray(splits) || !splits.length) {
    return { candles, applied: [] };
  }
  const daily = interval === '1d' || interval === '1w';
  const period = INTERVAL_MS[interval] || DAY_MS;
  const effective = splits.filter(item => finite(item?.date) && finite(item?.num) && finite(item?.den)
    && finite(item?.switchTs) && item.num > 0 && item.den > 0 && item.num !== item.den);
  if (!effective.length) return { candles, applied: [] };
  const adjusted = [];
  const applied = [];
  for (const split of effective) {
    const switchTs = finite(split.switchTs) ? split.switchTs : split.date;
    const boundary = daily ? dayStart(switchTs) : switchTs;
    const touched = candles.some(bar => bar.timestamp < boundary);
    if (touched) applied.push({ ...split, boundary, switchTs });
  }
  if (!applied.length) return { candles, applied: [] };
  for (const bar of candles) {
    let priceFactor = 1, volumeFactor = 1, mixed = null;
    for (const split of applied) {
      if (bar.timestamp < split.boundary) { priceFactor *= split.den / split.num; volumeFactor *= split.num / split.den; }
      // 跨拆股时刻的K线不整体缩放，交给 repairMixedBar 按方向换算拆股前字段。
      if (bar.timestamp <= split.switchTs && split.switchTs < bar.timestamp + period) mixed = split;
    }
    if (mixed) {
      adjusted.push(repairMixedBar(bar, mixed.num, mixed.den, mixed.switchTs, period, adjusted.at(-1)?.close));
      continue;
    }
    if (priceFactor === 1) { adjusted.push(bar); continue; }
    const scale = field => Number.isFinite(Number(field)) ? Number(field) * priceFactor : field;
    adjusted.push({
      ...bar,
      open: scale(bar.open), high: scale(bar.high), low: scale(bar.low), close: scale(bar.close),
      volume: Number.isFinite(Number(bar.volume)) ? Number(bar.volume) * volumeFactor : bar.volume,
    });
  }
  return { candles: adjusted, applied };
}

function splitWarning(applied) {
  const factorText = factor => (factor >= 1 ? `×${factor}` : `×1/${Math.round(1 / factor)}`);
  const parts = applied.map(split => {
    const day = new Date(split.boundary).toISOString().slice(0, 10);
    return `${day} ${split.ratio}（价格${factorText(split.den / split.num)}、成交量${factorText(split.num / split.den)}）`;
  });
  return `已按正股拆股回溯历史K线：${parts.join('、')}；成交额不变，拆股当日K线跨拆股时刻，` +
    '其中拆股前成交的字段已换算为拆股后口径。';
}

// 切换边界按 (合约, 拆股, 周期) 分别固定：不同周期“切换后第一根K线”不同
// （日线=当日零点、1h=02:00、15m=02:45），跨周期共用一个值会让其它周期漏调一小段。
// 当前窗口能跨到拆股点时以本次检测为准并固定；跨不到时退回同周期已固定值，
// 再退回最细的日内固定值，最后退回日零点。
function normalizePin(value) {
  if (Number.isFinite(value)) return { day: value };
  return value && typeof value === 'object' ? value : {};
}

function resolveSwitchTs(contract, split, interval, candles) {
  const key = `${contract}:${split.date}`;
  const pin = normalizePin(state.resolved[key]);
  const detected = detectSwitchTs(candles || [], split.num, split.den, split.date);
  const daily = interval === '1d' || interval === '1w';
  if (finite(detected)) {
    pin[interval] = detected;
    pin.day = dayStart(detected);
    state.resolved[key] = pin;
    pinDirty = true;
    return detected;
  }
  if (finite(pin[interval])) return pin[interval];
  if (!daily) {
    let best = null, bestBucket = Infinity;
    for (const [slot, value] of Object.entries(pin)) {
      const bucket = INTERVAL_MS[slot];
      if (!bucket || !finite(value)) continue;
      if (bucket < bestBucket) { bestBucket = bucket; best = value; }
    }
    if (finite(best)) return best;
  }
  return finite(pin.day) ? pin.day : null;
}

// 窗口同时覆盖边界两侧、但边界处不存在拆股比例的跳变 → 上游已自行回溯过历史（币安对
// 部分合约事后调整过），此时即使有固定边界也必须跳过，否则二次调整。返回 null=窗口无法验证。
function boundaryHasJump(candles, switchTs, num, den) {
  const m = Math.max(num / den, den / num);
  let previous = null;
  for (const bar of candles || []) {
    if (!(bar?.timestamp < switchTs)) {
      if (previous == null) return null;
      const previousClose = Number(previous.close), nextClose = Number(bar?.close);
      if (!(previousClose > 0) || !(nextClose > 0)) return null;
      const step = Math.max(previousClose / nextClose, nextClose / previousClose);
      return step >= m / 2 && step <= m * 2;
    }
    previous = bar;
  }
  return null;
}

// 主入口：symbol 形如 'BINANCE:SNDKUSDT.P' / 'TV:BINANCE:SNDKUSDT.P'。非股票永续或数据不可得时原样返回。
export async function adjustSplitHistory(symbol, candles, interval) {
  const match = CONTRACT_RE.exec(symbol || '');
  if (!match) return { candles, meta: null };
  const contract = match[1];
  let plan = inflight.get(contract);
  if (!plan) {
    plan = (async () => {
      const info = await contractInfo(contract);
      if (!info?.equity) return null;
      const reference = Array.isArray(candles) && candles.length ? Number(candles.at(-1).close) : null;
      const events = await yahooSplits(info.base, reference);
      if (!events?.splits?.length) return null;
      const resolved = [];
      for (const split of events.splits) {
        const switchTs = resolveSwitchTs(contract, split, interval, candles);
        if (finite(switchTs) && boundaryHasJump(candles, switchTs, split.num, split.den) === false) {
          resolved.push({ ...split, switchTs: null });
          continue;
        }
        resolved.push({ ...split, switchTs: finite(switchTs) ? switchTs : null });
      }
      if (pinDirty) { pinDirty = false; await writeState(); }
      return resolved;
    })().finally(() => inflight.delete(contract));
    inflight.set(contract, plan);
  }
  let splits;
  try { splits = await plan; } catch { return { candles, meta: null }; }
  if (!splits?.length) return { candles, meta: null };
  const result = applySplitAdjustment(candles, splits, interval);
  if (!result.applied.length) return { candles, meta: null };
  return {
    candles: result.candles,
    meta: { splitAdjusted: result.applied.map(({ date, num, den, ratio, boundary }) => ({ date, num, den, ratio, boundary })), warning: splitWarning(result.applied) },
  };
}

// 启动迁移：把存量缓存里的原始K线按同样规则回溯。applied 标记保证幂等；新拆股出现时只补调新边界。
export async function migrateSplitHistory(seriesRoot) {
  if (!state) throw new Error('split-adjust 未初始化');
  let folders = [];
  try { folders = await readdir(seriesRoot); } catch { return []; }
  const migrated = [];
  for (const folder of folders) {
    const symbol = decodeURIComponent(folder);
    const match = CONTRACT_RE.exec(symbol);
    if (!match) continue;
    const contract = match[1];
    const info = await contractInfo(contract);
    if (!info?.equity) continue;
    const reference = await latestStoredClose(join(seriesRoot, folder));
    const events = await yahooSplits(info.base, reference);
    if (!events?.splits?.length) continue;
    for (const interval of await readdir(join(seriesRoot, folder))) {
      const mark = `${symbol}|${interval}`;
      const done = state.applied[mark] || [];
      const pending = [];
      for (const split of events.splits) {
        if (done.some(item => item.date === split.date && item.num === split.num && item.den === split.den)) continue;
        const bars = await readSeriesBars(join(seriesRoot, folder, interval));
        const switchTs = resolveSwitchTs(contract, split, interval, bars);
        if (finite(switchTs) && boundaryHasJump(bars, switchTs, split.num, split.den) === false) continue;
        pending.push({ ...split, switchTs: finite(switchTs) ? switchTs : null });
      }
      if (!pending.length) continue;
      const bars = await readSeriesBars(join(seriesRoot, folder, interval));
      const result = applySplitAdjustment(bars, pending, interval);
      if (!result.applied.length) continue;
      await writeSeriesBars(join(seriesRoot, folder, interval), bars, result.candles);
      state.applied[mark] = [...done, ...result.applied.map(({ date, num, den }) => ({ date, num, den, v: 2 }))];
      migrated.push(mark);
    }
  }
  await rebuildLegacySeries(seriesRoot);
  if (migrated.length || pinDirty) { pinDirty = false; await writeState(); }
  return migrated;
}

// 旧版（v1）迁移的跨拆股K线处理有缺陷（日内整体缩放、日/周未修复）。这里不做算术回退，
// 直接删除受影响序列的本地缓存，让取数路径（已修正）重新从上游拉取并回溯；applied 标记
// 保留并升级为 v:2，防止迁移对重建后的数据二次调整。
async function rebuildLegacySeries(seriesRoot) {
  if (state.fix >= 2) return;
  for (const [mark, splits] of Object.entries(state.applied)) {
    if (!Array.isArray(splits) || splits.every(item => item?.v === 2)) continue;
    const separator = mark.lastIndexOf('|');
    if (separator < 0) continue;
    const symbol = mark.slice(0, separator), interval = mark.slice(separator + 1);
    if (!CONTRACT_RE.test(symbol) || !/^[0-9A-Za-z]{1,4}$/.test(interval)) { state.applied[mark] = (splits || []).map(item => ({ ...item, v: 2 })); continue; }
    try { await rm(join(seriesRoot, encodeURIComponent(symbol), interval), { recursive: true, force: true }); }
    catch { /* 删除失败时保留标记，下次启动重试 */ continue; }
    state.applied[mark] = (splits || []).map(item => ({ ...item, v: 2 }));
    console.log(`[split-adjust] 已清除旧版回溯缓存，等待重新拉取：${mark}`);
  }
  state.fix = 2;
  await writeState();
}

async function readSeriesBars(folder) {
  const bars = [];
  let files = [];
  try { files = (await readdir(folder)).filter(name => /^c-.*\.json$/.test(name)); } catch { return bars; }
  for (const name of files) {
    try { bars.push(...JSON.parse(await readFile(join(folder, name), 'utf8'))); }
    catch { /* 单个分块损坏时跳过，迁移下次启动再补 */ }
  }
  bars.sort((a, b) => a.timestamp - b.timestamp);
  return bars;
}

async function latestStoredClose(folder) {
  try {
    const entries = await readdir(folder);
    for (const interval of ['1d', '4h', '1h', '15m', '5m', '1m', '1w']) {
      if (!entries.includes(interval)) continue;
      const bars = await readSeriesBars(join(folder, interval));
      const close = Number(bars.at(-1)?.close);
      if (close > 0) return close;
    }
  } catch { /* 忽略 */ }
  return null;
}

// 就地重写分块：时间戳不变，只替换数值；文件名含 from-to 因此保持原名原子替换。
async function writeSeriesBars(folder, oldBars, newBars) {
  let files = [];
  try { files = (await readdir(folder)).filter(name => /^c-.*\.json$/.test(name)); } catch { return; }
  const byTime = new Map(newBars.map(bar => [bar.timestamp, bar]));
  for (const name of files) {
    let chunk;
    try { chunk = JSON.parse(await readFile(join(folder, name), 'utf8')); } catch { continue; }
    let changed = false;
    const next = chunk.map(bar => {
      const replacement = byTime.get(bar.timestamp);
      if (!replacement || replacement === bar) return bar;
      changed = true;
      return replacement;
    });
    if (!changed) continue;
    const temporary = join(folder, `${name}.${process.pid}.tmp`);
    await writeFile(temporary, JSON.stringify(next));
    await rename(temporary, join(folder, name));
  }
}

export function initSplitAdjust(dataDir) {
  statePath = join(dataDir, 'split-adjust-state.json');
  state = null;
  return (async () => {
    const disk = await readJson(statePath, null);
    state = {
      contracts: disk?.contracts || {},
      splits: disk?.splits || {},
      resolved: disk?.resolved || {},
      applied: disk?.applied || {},
    };
  })();
}
