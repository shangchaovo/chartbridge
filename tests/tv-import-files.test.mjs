import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTradingViewFiles } from '../server/tv-import-files.mjs';

test('TradingView TXT lists retain source order, section names, and exchange-qualified codes', () => {
  const files = [
    { name: 'C:\\Exports\\交易.txt', text: '\ufeff###美股,NASDAQ:NVDA,NYSE:IBM\r\n###期货\r\nCME_MINI:ES1!,BINANCE:BTCUSDT.P,invalid ticker' },
    { name: 'Crypto.txt', content: '###研究,BINANCE:SOLUSDT\r\n# comment\r\nCOINBASE:BTCUSD' },
  ];
  const output = parseTradingViewFiles(files);
  assert.deepEqual(output.lists, [
    { id: 'file:交易.txt', name: '交易', symbols: ['###美股', 'NASDAQ:NVDA', 'NYSE:IBM', '###期货', 'CME_MINI:ES1!', 'BINANCE:BTCUSDT.P'] },
    { id: 'file:crypto.txt', name: 'Crypto', symbols: ['###研究', 'BINANCE:SOLUSDT', 'COINBASE:BTCUSD'] },
  ]);
  assert.deepEqual(output.charts, []);
  assert.match(output.warnings[0], /1 条无效代码/);
  assert.deepEqual(parseTradingViewFiles([{ ...files[0], text: 'NYSE:IBM' }]).lists[0].id, output.lists[0].id);
});

test('layout files read each chart and anchored drawings from nested saved content', () => {
  const data = { status: 'ok', data: { id: 9163, name: '盘中计划', content: JSON.stringify({ charts: [
    { chartId: 'left', panes: [
      { sources: [
        { type: 'MainSeries', state: { symbol: 'NASDAQ:NVDA', interval: '60', style: 1 } },
        { type: 'LineToolTrendLine', id: 'trend', points: [{ time_t: 1700000000, price: 0 }, { time_t: 1700003600, price: '12.5' }],
          state: { linecolor: '#fb8c00', linewidth: 3, linestyle: 2, visible: false, frozen: true } },
      ] },
      { sources: [{ type: 'Study', id: 'rsi' }] },
    ] },
    { chartId: 'right', symbol: 'BINANCE:BTCUSDT', resolution: 'D', style: 9,
      drawings: { note: { shape: 'text', points: [{ timestamp: '2024-01-01T00:00:00Z', value: 36000 }], text: '计划' } } },
  ] }) } };
  const output = parseTradingViewFiles([{ name: 'layout.json', text: JSON.stringify(data) }]);
  assert.deepEqual(output.charts, [
    { id: '9163:left', name: '盘中计划 · 图表 1', symbol: 'NASDAQ:NVDA', interval: '60', chartType: 1, drawings: [
      { id: 'trend', name: 'LineToolTrendLine', points: [{ time: 1700000000, price: 0 }, { time: 1700003600, price: 12.5 }],
        properties: { linecolor: '#fb8c00', linewidth: 3, linestyle: 2, visible: false, frozen: true }, visible: false, locked: true },
    ] },
    { id: '9163:right', name: '盘中计划 · 图表 2', symbol: 'BINANCE:BTCUSDT', interval: 'D', chartType: 9, drawings: [
      { id: 'note', name: 'text', points: [{ time: 1704067200, price: 36000 }], properties: { text: '计划' }, visible: true, locked: false },
    ] },
  ]);
  assert.equal(output.warnings.length, 1);
  assert.match(output.warnings[0], /包含指标/);
  const renamed = parseTradingViewFiles([{ name: 'another.json', text: JSON.stringify(data) }]);
  assert.deepEqual(renamed.charts, output.charts);
});

test('bad files and invalid anchors produce warnings while other files keep importing', () => {
  const output = parseTradingViewFiles([
    { name: 'invalid.json', text: '{oops' },
    { name: 'account.json', text: '{"settings": {}}' },
    { name: 'quotes.csv', text: 'timestamp,open,high,low,close\n2024-01-01,1,1,1,1' },
    { name: 'stock.json', text: JSON.stringify({ symbol: 'NYSE:IBM', drawings: [
      { id: 'bad', name: 'trend_line', points: [{ time: 1700000000, price: 80 }, { time: 1700003600, price: null }] },
      { id: 'good', name: 'horizontal_line', points: [{ time: 1700000000000, price: 77 }], locked: true },
    ] }) },
    { name: 'blank.txt', text: ' ' },
  ]);
  assert.equal(output.warnings.length, 5);
  assert.ok(output.warnings.some(warning => /缺少有效时间或价格坐标/.test(warning)));
  assert.deepEqual(output.charts[0].drawings.map(drawing => drawing.id), ['good']);
  assert.equal(output.charts[0].drawings[0].points[0].time, 1700000000000);
  assert.equal(output.charts[0].drawings[0].locked, true);
});
