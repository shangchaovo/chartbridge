import { createHash } from 'node:crypto';
import { MAX_SHARED_DRAWINGS } from '../src/collab-state.js';
import { convertTradingViewDrawing } from './tv-drawing-import.mjs';

const intervals = new Map(Object.entries({
  '1': '1m', '5': '5m', '15': '15m', '30': '30m', '60': '1h', '240': '4h',
  '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '4h': '4h',
  D: '1d', '1D': '1d', '1d': '1d', W: '1w', '1W': '1w', '1w': '1w',
}));
const styles = new Map(Object.entries({
  0: 'ohlc', 1: 'candle_solid', 2: 'line', 3: 'area', 9: 'candle_hollow',
  bar: 'ohlc', bars: 'ohlc', ohlc: 'ohlc', candle: 'candle_solid', candles: 'candle_solid',
  candle_solid: 'candle_solid', candle_hollow: 'candle_hollow', hollow: 'candle_hollow', line: 'line', area: 'area',
}));
const label = (value, limit = 140) => typeof value === 'string' || typeof value === 'number' ? String(value).trim().slice(0, limit) : '';
const identity = (...fields) => createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 32);
const deletedListSource = 'deleted_symbols_list_id';
const deletedListFile = 'file:已删除的商品.txt';

function symbolKey(value, catalog) {
  const input = label(value).toUpperCase().replace(/^TV:/, '');
  if (/^[A-Z0-9_]{1,32}:[A-Z0-9.!^=_/-]{1,40}$/.test(input)) return `TV:${input}`;
  if (!/^[A-Z0-9.!^=_/-]{1,40}$/.test(input)) return '';
  const exchanges = new Set(catalog.filter(item => item.symbol === input && /^[A-Z0-9_]{1,32}$/.test(item.exchange || '')).map(item => item.exchange));
  return exchanges.size === 1 ? `TV:${[...exchanges][0]}:${input}` : '';
}

function watchlistSections(symbols, catalog) {
  const sections = [{ name: '', symbols: [] }];
  let skipped = 0;
  for (const entry of symbols) {
    if (typeof entry !== 'string') { skipped++; continue; }
    if (entry.startsWith('###')) {
      sections.push({ name: label(entry.slice(3)), symbols: [] });
      continue;
    }
    const symbol = symbolKey(entry, catalog);
    if (symbol) sections.at(-1).symbols.push(symbol);
    else skipped++;
  }
  return { sections: sections.filter((section, index) => index > 0 || section.symbols.length), skipped };
}

export function planTradingViewLibraryImport(source, previous, chartState, catalog = []) {
  const lists = new Map(previous.lists.map(list => [list.id, list]));
  const charts = new Map(previous.charts.map(chart => [chart.id, chart]));
  const existingDrawings = new Set(Object.values(chartState.drawings).flatMap(drawings => drawings.map(drawing => drawing.id)));
  const warnings = [...new Set(source.warnings || [])];
  const skippedDrawings = new Map();
  const operations = [];
  const receivedLists = new Set();
  const receivedCharts = new Set();
  for (const list of source.lists) {
    const sourceId = label(list?.id, 400), name = label(list?.name);
    if (!sourceId || !name || !Array.isArray(list.symbols)) continue;
    let id = `tv-list-${identity(sourceId)}`;
    // A TXT import of this built-in list can predate its local storage source.
    if ([deletedListSource, deletedListFile].includes(sourceId)) {
      const equivalent = sourceId === deletedListSource ? deletedListFile : deletedListSource;
      const previousId = `tv-list-${identity(equivalent)}`;
      if (!lists.has(id) && lists.get(previousId)?.name === name) id = previousId;
    }
    const { sections, skipped } = watchlistSections(list.symbols, catalog);
    if (skipped) warnings.push(`「${name}」有 ${skipped} 个代码无法对应到明确的交易所。`);
    if (!lists.has(id) && !sections.some(section => section.symbols.length)) continue;
    lists.set(id, { id, name, sections });
    receivedLists.add(id);
  }
  for (const chart of source.charts) {
    const sourceId = label(chart?.id, 400), symbol = symbolKey(chart?.symbol, catalog);
    if (!sourceId) continue;
    const name = label(chart.name) || label(chart.symbol) || 'TradingView 图表';
    if (!symbol) { warnings.push(`「${name}」的图表代码无法对应到明确的交易所。`); continue; }
    const id = `tv-chart-${identity(sourceId, symbol)}`;
    const old = charts.get(id);
    const sourceInterval = label(chart.interval), sourceStyle = label(chart.chartType).toLowerCase();
    const interval = intervals.get(sourceInterval) || old?.interval || '1d';
    const chartType = styles.get(sourceStyle) || old?.chartType || 'candle_solid';
    if (sourceInterval && !intervals.has(sourceInterval)) warnings.push(`「${name}」的周期 ${sourceInterval} 暂未支持，已使用 ${interval}。`);
    if (sourceStyle && !styles.has(sourceStyle)) warnings.push(`「${name}」的图表样式 ${sourceStyle} 暂未支持。`);
    if (chart.pane) warnings.push(`「${name}」分屏已保存为可分别打开的图表。`);
    const drawingIds = new Set(old?.drawingIds || []);
    const sourceDrawings = Array.isArray(chart.drawings) ? chart.drawings : [];
    sourceDrawings.forEach((shape, index) => {
      const drawingId = `tv-import-${id.slice(9)}-${identity(label(shape?.id, 400) || index)}`;
      const drawing = convertTradingViewDrawing(shape, { id: drawingId, interval });
      if (!drawing || (!existingDrawings.has(drawingId) && existingDrawings.size >= MAX_SHARED_DRAWINGS)) {
        const type = drawing ? '图桥保存上限' : label(shape?.name, 70) || '未知绘图';
        skippedDrawings.set(type, (skippedDrawings.get(type) || 0) + 1);
        return;
      }
      drawingIds.add(drawingId);
      if (existingDrawings.has(drawingId)) return;
      operations.push({ type: 'upsert_drawing', key: `${symbol}|${interval}`, drawing });
      existingDrawings.add(drawingId);
    });
    const retained = [...drawingIds].filter(drawingId => existingDrawings.has(drawingId));
    charts.set(id, { id, name, symbol, interval, chartType, drawingIds: retained,
      drawingCount: retained.length, drawingsRead: Boolean(old?.drawingsRead || (chart.drawingsRead !== false && Array.isArray(chart.drawings))),
      ...(chart.pane || old?.pane ? { pane: chart.pane || old.pane } : {}),
    });
    receivedCharts.add(id);
  }
  return {
    library: { lists: [...lists.values()], charts: [...charts.values()] },
    imported: { lists: receivedLists.size, charts: receivedCharts.size, drawings: operations.length },
    skippedDrawings: [...skippedDrawings].map(([type, count]) => ({ type, count })),
    warnings: [...new Set(warnings)].slice(0, 50),
    operations,
  };
}
