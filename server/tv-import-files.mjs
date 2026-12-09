import { basename, extname } from 'node:path';

const MAX_FILE_BYTES = 4_000_000;
const SYMBOL = /^(?:[A-Z0-9_.-]{1,32}:)?[A-Z0-9.!@^=_-]{1,40}$/i;

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function label(value) {
  return ['number', 'string'].includes(typeof value) ? String(value).trim().slice(0, 200) : '';
}

function symbolName(raw) {
  const value = record(raw) ? raw.full_name ?? raw.pro_name ?? raw.symbol ?? raw.ticker : raw;
  const text = label(value);
  return SYMBOL.test(text) ? text.toUpperCase() : '';
}

function listSymbols(raw) {
  const items = typeof raw === 'string' ? raw.split(/[,\r\n]+/) : Array.isArray(raw) ? raw : [];
  const symbols = [], invalid = [];
  for (const item of items) {
    const text = typeof item === 'string' ? item.trim() : '';
    if (text.startsWith('###') && text.slice(3).trim()) {
      symbols.push(`###${text.slice(3).trim().slice(0, 150)}`);
    } else if (!text.startsWith('#')) {
      const symbol = symbolName(item);
      if (symbol) symbols.push(symbol);
      else if (text || record(item)) invalid.push(text.slice(0, 80) || '未知代码');
    }
  }
  return { symbols, invalid };
}

function addList(output, raw, name, id) {
  const { symbols, invalid } = listSymbols(raw);
  if (invalid.length) output.warnings.push(`「${name}」跳过 ${invalid.length} 条无效代码（${invalid.slice(0, 5).join('、')}）。`);
  if (symbols.some(symbol => !symbol.startsWith('###'))) output.lists.push({ id, name, symbols });
  else output.warnings.push(`「${name}」没有可导入的自选代码。`);
}

function number(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return NaN;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function drawingPoint(point) {
  if (!record(point)) return null;
  const resolvedTimestamp = number(point.resolvedTimestamp);
  const rawTime = point.time ?? point.time_t ?? point.timestamp;
  let time = number(rawTime);
  if (!Number.isFinite(time) && typeof rawTime === 'string' && /^\d{4}-\d\d-\d\d(?:$|T.*(?:Z|[+-]\d\d:\d\d)$)/.test(rawTime)) {
    time = Date.parse(rawTime) / 1000;
  }
  const price = number(point.price ?? point.value);
  if (!Number.isFinite(price)) return null;
  if (Number.isFinite(resolvedTimestamp)) return { resolvedTimestamp, price };
  const offset = number(point.offset);
  return Number.isFinite(time) ? { time, price, ...(offset ? { offset } : {}) } : null;
}

function drawingEntries(drawings) {
  if (Array.isArray(drawings)) return drawings.map((source, index) => [String(index), source]);
  if (record(drawings)) return Object.entries(drawings);
  return [];
}

function normalizeDrawing(raw, fallbackId, name) {
  const state = record(raw.state) ? raw.state : {};
  const properties = { ...state, ...(record(raw.properties) ? raw.properties : {}) };
  delete properties.points;
  if (!Object.hasOwn(properties, 'text') && typeof raw.text === 'string') properties.text = raw.text;
  const rawPoints = raw.points ?? state.points;
  const points = Array.isArray(rawPoints) ? rawPoints.map(drawingPoint) : [];
  if (!points.length || points.some(point => point === null)) return null;
  return {
    id: label(raw.id ?? raw.entity_id) || fallbackId,
    name,
    points,
    properties,
    visible: (raw.visible ?? state.visible) !== false,
    locked: (raw.locked ?? raw.lock ?? state.locked ?? state.lock ?? state.frozen) === true,
  };
}

function addChart(output, chart, context, index, total) {
  if (!record(chart)) return;
  const sources = (Array.isArray(chart.panes) ? chart.panes : []).flatMap(pane => Array.isArray(pane?.sources) ? pane.sources : []);
  const mainSeries = sources.find(source => source?.type === 'MainSeries');
  const series = record(mainSeries?.state) ? mainSeries.state : {};
  const name = label(chart.name ?? chart.title) || `${context.name}${total > 1 ? ` · 图表 ${index + 1}` : ''}`;
  const symbol = symbolName(chart.symbol ?? series.symbol ?? context.symbol);
  if (!symbol) {
    output.warnings.push(`「${name}」缺少可识别的图表代码。`);
    return;
  }
  const chartId = context.useChartIndex ? String(index) : label(chart.id ?? chart.chartId) || String(index);
  const drawings = [], seen = new Set();
  const direct = drawingEntries(chart.drawings);
  const embedded = sources.flatMap((source, index) => /^LineTool/i.test(source?.type ?? '') ? [[`pane-${index}`, source]] : []);
  for (const [fallbackId, raw] of [...direct, ...embedded]) {
    if (!record(raw)) {
      output.warnings.push(`「${name}」跳过格式无效的标注。`);
      continue;
    }
    const drawingName = label(raw.name ?? raw.shape ?? raw.type);
    const drawing = drawingName && normalizeDrawing(raw, fallbackId, drawingName);
    if (!drawing) {
      output.warnings.push(`「${name}」跳过缺少有效时间或价格坐标的标注${drawingName ? `（${drawingName}）` : ''}。`);
      continue;
    }
    if (!seen.has(drawing.id)) {
      seen.add(drawing.id);
      drawings.push(drawing);
    }
  }
  const style = chart.chartType ?? chart.style ?? series.style;
  output.charts.push({
    id: `${context.id}:${chartId}`,
    name,
    symbol,
    interval: label(chart.interval ?? chart.resolution ?? chart.timeframe ?? series.interval ?? context.interval) || null,
    chartType: typeof style === 'number' ? style : label(style) || null,
    drawings,
  });
  if (sources.some(source => /^Study/i.test(source?.type ?? '')) || chart.indicators?.length || chart.studies?.length) {
    output.warnings.push(`「${name}」包含指标，布局导入仅读取图表和绘图。`);
  }
}

function parseJson(output, value, context, depth = 0) {
  if (Array.isArray(value) && value.every(item => typeof item === 'string')) {
    addList(output, value, context.name, context.id);
    return;
  }
  if (!record(value) || depth >= 5) {
    output.warnings.push(`「${context.name}」的 JSON 结构无法识别。`);
    return;
  }
  const name = label(value.name ?? value.title) || context.name;
  const id = label(value.id ?? value.layoutId) || context.id;
  const next = { ...context, name, id, symbol: value.symbol ?? context.symbol, interval: value.interval ?? value.resolution ?? context.interval };
  const lists = value.lists ?? value.watchlists;
  const list = value.symbols ?? value.watchlist;
  const before = output.lists.length + output.charts.length + output.warnings.length;
  if (Array.isArray(lists)) lists.forEach((item, index) => {
    if (record(item)) addList(output, item.symbols ?? item.items, label(item.name ?? item.title) || `${name} ${index + 1}`, label(item.id) || `${id}:list-${index}`);
    else output.warnings.push(`「${name}」中的第 ${index + 1} 个自选列表格式无效。`);
  });
  if (typeof list === 'string' || Array.isArray(list)) addList(output, list, name, id);

  const contents = value.content ?? value.data;
  if (Array.isArray(value.charts)) value.charts.forEach((chart, index) => addChart(output, chart, next, index, value.charts.length));
  else if (typeof contents === 'string') parseJson(output, JSON.parse(contents), next, depth + 1);
  else if (record(contents)) parseJson(output, contents, next, depth + 1);
  else if (value.symbol || Array.isArray(value.panes)) addChart(output, value, next, 0, 1);

  if (output.lists.length + output.charts.length + output.warnings.length === before) {
    output.warnings.push(`「${name}」没有可识别的自选列表或布局。`);
  }
}

export function parseTradingViewLayout(layout, { id, name, useChartIndex = false }) {
  const output = { lists: [], charts: [], warnings: [] };
  parseJson(output, layout, { id, name, useChartIndex });
  return output;
}

export function parseTradingViewFiles(files) {
  const output = { lists: [], charts: [], warnings: [] };
  for (const file of Array.isArray(files) ? files : []) {
    const filename = basename(label(file?.name).replaceAll('\\', '/')) || '未命名文件';
    const { text, content } = file || {};
    const source = typeof text === 'string' ? text : content;
    if (typeof source !== 'string' || !source.trim()) {
      output.warnings.push(`「${filename}」没有可读取的文件内容。`);
      continue;
    }
    if (Buffer.byteLength(source) > MAX_FILE_BYTES) {
      output.warnings.push(`「${filename}」超过 4 MB。`);
      continue;
    }
    const extension = extname(filename).toLowerCase();
    const name = filename.slice(0, filename.length - extension.length) || filename;
    const id = `file:${filename.normalize('NFC').toLowerCase()}`;
    const trimmed = source.trim();
    const parsed = { lists: [], charts: [], warnings: [] };
    if (extension === '.json' || /^[{\[]/.test(trimmed) && extension === '.txt') {
      try { parseJson(parsed, JSON.parse(trimmed), { name, id }); }
      catch { parsed.warnings.push(`「${filename}」中的 JSON 无法解析。`); }
    } else if (extension === '.txt') addList(parsed, trimmed, name, id);
    else parsed.warnings.push(`「${filename}」的格式暂不支持。可选用自选 TXT 或兼容的布局 JSON。`);
    output.lists.push(...parsed.lists);
    output.charts.push(...parsed.charts);
    output.warnings.push(...parsed.warnings);
  }
  return output;
}
