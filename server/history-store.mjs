import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isUsEquityFeed } from '../src/market-session.js';
import { CORPORATE_ACTIONS_VERSION, detectStaleCacheSeam } from './corporate-actions.mjs';

const empty = () => ({ exhausted: false, oldest: null, newest: null, count: 0, updatedAt: 0, chunks: [] });

function safeSymbol(symbol) {
  if (typeof symbol !== 'string' || !/^[A-Za-z0-9.@^=:_/-]{1,80}$/.test(symbol) || symbol.includes('..') || symbol === '.' || symbol.startsWith('/') || symbol.endsWith('/')) throw new Error('缓存代码无效。');
  return encodeURIComponent(symbol);
}

async function atomicWrite(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value));
  await rename(temporary, path);
}

function dedupe(bars) {
  const map = new Map();
  for (const bar of bars || []) {
    const timestamp = Number(bar?.timestamp);
    if (!Number.isFinite(timestamp)) continue;
    map.set(timestamp, { ...bar, timestamp });
  }
  return [...map.values()].sort((a, b) => a.timestamp - b.timestamp);
}

/** Chunked on-disk candles. A read loads only the chunks needed for one bounded window. */
export function createHistoryStore(root, { chunkSize = 5000, writeJson = atomicWrite } = {}) {
  if (!Number.isInteger(chunkSize) || chunkSize < 2 || chunkSize > 5000) throw new Error('缓存分块大小无效。');
  const pending = new Map();
  function serialized(symbol, interval, task) {
    const key = folderOf(symbol, interval);
    const previous = pending.get(key) || Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.catch(() => {});
    pending.set(key, tail);
    void tail.then(() => { if (pending.get(key) === tail) pending.delete(key); });
    return run;
  }
  function newestQuote(incoming, saved) {
    if (!incoming) return saved || null;
    const future = Date.now() + 60000;
    const savedFuture = Number.isFinite(saved?.timestamp) && saved.timestamp > future;
    // 报价时间戳明显来自未来（上游把形成中 K 线的收盘时间当报价时间）不能入库：
    // 它会赢得"谁新用谁"比较，把缓存冻结在毒报价上，压住真实推送。
    if (Number.isFinite(incoming.timestamp) && incoming.timestamp > future) return saved || null;
    if (savedFuture) return incoming;
    if (Number.isFinite(saved?.timestamp) && (!Number.isFinite(incoming.timestamp) || incoming.timestamp < saved.timestamp)) return saved;
    return incoming;
  }
  function folderOf(symbol, interval) {
    if (!/^[0-9A-Za-z]{1,4}$/.test(interval)) throw new Error('缓存周期无效。');
    return join(root, safeSymbol(symbol), interval);
  }
  async function readMeta(folder) {
    try {
      const meta = JSON.parse(await readFile(join(folder, 'meta.json'), 'utf8'));
      // 旧长桥适配器只在最近一页中过滤游标，不能据此判定历史起点。
      if (meta.symbol?.startsWith('LONGPORT:') && !meta.longportCursor) meta.exhausted = false;
      return meta;
    }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  async function locate(symbol, interval, feed) {
    const base = folderOf(symbol, interval);
    const isolated = join(root,'.symbols',safeSymbol(symbol),interval);
    const legacy = join(root,symbol.replace(/[^A-Za-z0-9._-]/g,'_'),interval);
    let folder = base, meta;
    for (const candidate of new Set([isolated,base,legacy])) {
      const saved = await readMeta(candidate);
      if (saved && saved.symbol === symbol && saved.interval === interval) {folder=candidate;meta=saved;break;}
      if (saved && candidate === base) folder=isolated;
    }
    // Retain legacy UTC aggregates as a recoverable archive. Session bars live
    // in a separate series so historical cache hits cannot mix two time grids.
    const policy = feed || meta?.feed;
    const versioned = join(folder,'us-session-v1');
    if (interval === '4h' && ((policy?.provider === 'yahoo' && isUsEquityFeed(policy)) || await readMeta(versioned))) return versioned;
    return folder;
  }
  async function stat(symbol, interval) {
    return await readMeta(await locate(symbol, interval)) || empty();
  }
  async function writeMeta(folder, meta) {
    if (meta.symbol?.startsWith('LONGPORT:')) meta.longportCursor = true;
    await mkdir(folder, { recursive: true });
    await writeJson(join(folder, 'meta.json'), meta);
    return meta;
  }
  async function markExhausted(symbol, interval) {
    const folder = await locate(symbol, interval);
    const meta = await readMeta(folder) || empty();
    meta.exhausted = true;meta.symbol=symbol;meta.interval=interval;
    meta.tailUpdatedAt ??= meta.updatedAt;
    meta.updatedAt = Date.now();
    return writeMeta(folder, meta);
  }
  async function merge({ symbol, interval, bars, exhausted = false, quote = null, feed = null, corporateActionFingerprint = null }) {
    const incoming = dedupe(bars);
    const folder = await locate(symbol, interval, feed);
    await mkdir(folder, { recursive: true });
    const meta = await readMeta(folder) || empty();
    if (!incoming.length) {
      meta.symbol=symbol;meta.interval=interval;
      if (exhausted) meta.exhausted = true;
      meta.tailUpdatedAt ??= meta.updatedAt;
      meta.updatedAt = Date.now();
      if (quote) meta.quote = newestQuote(quote, meta.quote);
      if (feed && !meta.feed) meta.feed = feed;
      meta.adjustVersion = CORPORATE_ACTIONS_VERSION;
      if (corporateActionFingerprint) meta.corporateActionFingerprint = corporateActionFingerprint;
      return writeMeta(folder, meta);
    }
    const from = incoming[0].timestamp;
    const to = incoming.at(-1).timestamp;
    let touching = meta.chunks.filter(chunk => chunk.to >= from && chunk.from <= to
      || (chunk === meta.chunks[0] && to < chunk.from)
      || (chunk === meta.chunks.at(-1) && from > chunk.to));
    let loaded = [];
    for (const chunk of touching) {
      loaded.push(...JSON.parse(await readFile(join(folder, chunk.file), 'utf8')));
    }

    // 对上游已复权的源（Yahoo / LongPort），若公司行为指纹变更或新旧块出现拆股量级断层，
    // 自动丢弃陈旧缓存块，防止拆前旧块与拆后新块混拼产生假跳空（如 SNDK 15m/4h、KORU 4h）。
    const provider = String((feed || meta.feed)?.provider || '').toLowerCase();
    let healedStaleCache = false;
    if ((provider === 'yahoo' || provider === 'longport') && meta.chunks.length) {
      const fingerprintChanged = Boolean(
        corporateActionFingerprint &&
        meta.corporateActionFingerprint &&
        meta.corporateActionFingerprint !== corporateActionFingerprint,
      );
      let basisMismatch = fingerprintChanged;
      if (!basisMismatch && loaded.length) {
        const incomingByTs = new Map(incoming.map(b => [b.timestamp, b]));
        const ratios = [];
        for (const oldBar of loaded) {
          const freshBar = incomingByTs.get(oldBar.timestamp);
          if (freshBar && oldBar.close > 0 && freshBar.close > 0) {
            ratios.push(freshBar.close / oldBar.close);
          }
        }
        if (ratios.length) {
          ratios.sort((a, b) => a - b);
          const med = ratios[Math.floor(ratios.length / 2)];
          if (med >= 1.38 || med <= 0.72) basisMismatch = true;
        } else {
          // 无重叠时间戳时检查首尾拼接边界是否出现经典拆股倍率断层
          const sortedLoaded = dedupe(loaded);
          const pair = from > sortedLoaded.at(-1).timestamp
            ? [sortedLoaded.at(-1), incoming[0]]
            : to < sortedLoaded[0].timestamp
              ? [incoming.at(-1), sortedLoaded[0]]
              : null;
          if (pair && detectStaleCacheSeam(pair)) basisMismatch = true;
        }
      }
      if (basisMismatch) {
        healedStaleCache = true;
        touching = [...meta.chunks];
        loaded = [];
      }
    }

    const combined = dedupe([...loaded, ...incoming]);
    const replacements = [];
    for (let index = 0; index < combined.length; index += chunkSize) {
      const slice = combined.slice(index, index + chunkSize);
      const file = `c-${slice[0].timestamp}-${slice.at(-1).timestamp}-${randomUUID()}.json`;
      await writeJson(join(folder, file), slice);
      replacements.push({ file, from: slice[0].timestamp, to: slice.at(-1).timestamp, count: slice.length });
    }
    const rest = meta.chunks.filter(chunk => !touching.includes(chunk));
    const chunks = [...rest, ...replacements].sort((a, b) => a.from - b.from);
    const updatesTail = healedStaleCache || meta.newest == null || to >= meta.newest;
    const next = {
      symbol, interval, exhausted: healedStaleCache ? Boolean(exhausted) : Boolean(meta.exhausted || exhausted), updatedAt: Date.now(),
      tailUpdatedAt: updatesTail ? Date.now() : (meta.tailUpdatedAt ?? meta.updatedAt),
      adjustVersion: CORPORATE_ACTIONS_VERSION,
      ...(corporateActionFingerprint ? { corporateActionFingerprint } : (meta.corporateActionFingerprint && !healedStaleCache ? { corporateActionFingerprint: meta.corporateActionFingerprint } : {})),
      count: chunks.reduce((sum, chunk) => sum + chunk.count, 0),
      oldest: chunks[0]?.from ?? null, newest: chunks.at(-1)?.to ?? null,
      quote: healedStaleCache ? (quote || null) : newestQuote(quote, meta.quote),
      feed: updatesTail ? (feed || meta.feed || null) : (meta.feed || feed || null), chunks,
    };
    await writeMeta(folder, next);
    // Publish the manifest before reclaiming its old chunks. Failed writes
    // leave the previous manifest and all files it references readable.
    await Promise.all(touching.map(chunk => rm(join(folder,chunk.file),{force:true}).catch(()=>{})));
    return next;
  }
  async function read({ symbol, interval, before = null, limit }) {
    const folder = await locate(symbol, interval);
    const meta = await readMeta(folder);
    if (!meta?.chunks?.length) return { candles: [], complete: false, exhausted: false, updatedAt: 0, quote: null, feed: null, oldest: null, newest: null, count: 0 };
    const parts = [];
    let seen = 0;
    for (let index = meta.chunks.length - 1; index >= 0 && seen < limit; index -= 1) {
      const chunk = meta.chunks[index];
      if (before != null && chunk.from >= before) continue;
      const bars = JSON.parse(await readFile(join(folder, chunk.file), 'utf8'));
      const usable = before == null ? bars : bars.filter(bar => bar.timestamp < before);
      if (!usable.length) continue;
      parts.push(usable);
      seen += usable.length;
    }
    const candles = parts.reverse().flat().slice(-limit);
    const oldest = meta.oldest;
    const reachedOrigin = Boolean(meta.exhausted) && (candles.length === 0 || candles[0]?.timestamp === oldest || (before != null && before <= oldest));
    return {
      candles, complete: candles.length >= limit || reachedOrigin, exhausted: reachedOrigin,
      updatedAt: before == null ? (meta.tailUpdatedAt ?? meta.updatedAt ?? 0) : (meta.updatedAt || 0), quote: meta.quote || null, feed: meta.feed || null,
      oldest, newest: meta.newest, count: meta.count,
    };
  }
  return { stat,
    merge: args => serialized(args.symbol, args.interval, () => merge(args)),
    read: args => serialized(args.symbol, args.interval, () => read(args)),
    markExhausted: (symbol, interval) => serialized(symbol, interval, () => markExhausted(symbol, interval)),
  };
}
