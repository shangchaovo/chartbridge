import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, inflateSync } from 'node:zlib';
import { parseTradingViewLayout } from './tv-import-files.mjs';

const MAX_ENTRY_BYTES = 8_000_000;
const MAX_SCAN_BYTES = 64_000_000;
const MAX_DECODED_CHARS = 64_000_000;
const MAX_CACHE_ENTRIES = 600;
const MAX_LAYOUTS = 40;
const CACHE_ENTRY = /^(?:data_[0-3]|f_[a-f0-9]+|[a-f0-9]{16}_[0-1])$/i;
const LAYOUT_ID = /^[a-z0-9_-]{4,32}$/i;

function jsonObjectAt(text, start) {
  if (text[start] !== '{') return null;
  let depth = 0, quoted = false, escape = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (escape) escape = false;
      else if (char === '\\') escape = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) {
      try { return JSON.parse(text.slice(start, index + 1)); }
      catch { return null; }
    }
  }
  return null;
}

function isLayout(value) {
  return value && typeof value.layout === 'string' && Array.isArray(value.charts) && value.charts.length > 0 && value.charts.length <= 16 &&
    value.charts.some(chart => Array.isArray(chart?.panes) && chart.panes.some(pane => Array.isArray(pane?.sources) && pane.sources.some(source => source?.type === 'MainSeries')));
}

function cachedLayouts(text) {
  const layouts = [];
  let inspected = 0;
  for (const match of text.matchAll(/\binitData\.content\s*=\s*(?=\{)/g)) {
    if (++inspected > MAX_LAYOUTS) break;
    const scriptStart = text.lastIndexOf('<script', match.index);
    const scriptEnd = text.indexOf('</script>', match.index);
    if (scriptStart < 0 || text.lastIndexOf('</script>', match.index) > scriptStart || scriptEnd < 0 || scriptEnd - scriptStart > MAX_ENTRY_BYTES) continue;
    const script = text.slice(scriptStart, scriptEnd);
    const id = script.match(/\binitData\.uid\s*=\s*"([a-z0-9_-]{4,32})"\s*;/i)?.[1];
    if (!LAYOUT_ID.test(id ?? '')) continue;
    const layout = jsonObjectAt(script, match.index - scriptStart + match[0].length);
    if (isLayout(layout)) layouts.push({ id, layout });
  }
  return layouts;
}

function decodeCacheEntry(raw) {
  const options = { maxOutputLength: MAX_ENTRY_BYTES };
  try {
    if (raw[0] === 0x1f && raw[1] === 0x8b && raw[2] === 0x08) return gunzipSync(raw, options).toString('utf8');
    if (raw[0] === 0x78 && [0x01, 0x5e, 0x9c, 0xda].includes(raw[1])) return inflateSync(raw, options).toString('utf8');
    return raw.toString('utf8');
  } catch { return ''; }
}

export function scanTradingViewChartCache(cacheDir) {
  const charts = [], warnings = [];
  let entries;
  try { entries = readdirSync(cacheDir, { withFileTypes: true }); }
  catch { return { charts, warnings }; }

  const files = entries.filter(entry => entry.isFile() && CACHE_ENTRY.test(entry.name)).flatMap(entry => {
    const path = join(cacheDir, entry.name);
    try {
      const { size, mtimeMs } = statSync(path);
      return size > 0 && size <= MAX_ENTRY_BYTES ? [{ path, size, mtimeMs }] : [];
    } catch { return []; }
  }).sort((left, right) => right.mtimeMs - left.mtimeMs).slice(0, MAX_CACHE_ENTRIES);
  let size = 0, decodedChars = 0;
  const known = new Set();
  for (const file of files) {
    if (size + file.size > MAX_SCAN_BYTES || decodedChars >= MAX_DECODED_CHARS || known.size >= MAX_LAYOUTS) break;
    size += file.size;
    let text;
    try { text = decodeCacheEntry(readFileSync(file.path)); }
    catch { continue; }
    decodedChars += text.length;
    for (const { id, layout } of cachedLayouts(text)) {
      if (known.has(id) || known.size >= MAX_LAYOUTS) continue;
      const result = parseTradingViewLayout(layout, { id, name: 'TradingView 布局', useChartIndex: true });
      if (!result.charts.length) continue;
      known.add(id);
      charts.push(...result.charts.map(chart => ({ ...chart, drawingsRead: false })));
      warnings.push(...result.warnings);
    }
  }
  if (charts.length) warnings.push('缓存图表是 TradingView 本机保存的快照。标注只能从包含标注坐标的缓存或已连接的桌面图表读取。');
  return { charts, warnings };
}
