import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { readDesktopChartTab } from '../server/tv-desktop-import.mjs';

test('a connected TradingView tab reads each pane and the full watchlist without changing the page', () => {
  const widgets = ['NASDAQ:AAPL', 'BINANCE:BTCUSDT.P'].map(full_name => ({
    model: () => ({ mainSeries: () => ({ symbolInfo: () => ({ full_name }), interval: () => '60' }) }),
  }));
  const apis = widgets.map((_chartWidget, index) => ({
    _chartWidget,
    resolution: () => '60',
    chartType: () => 1,
    getAllShapes: () => [{ id: 'shape-one', name: 'horizontal_line' }],
    getShapeById: () => ({
      getPoints: () => [{ time: 1788825600, price: index }],
      getProperties: () => ({ linecolor: '#112233', ignored: 'excluded' }),
      isLocked: () => Boolean(index),
      isVisible: () => true,
    }),
  }));
  const list = { id: 42, name: '我的列表', symbols: ['###现货', 'NASDAQ:AAPL', '###永续', 'BINANCE:BTCUSDT.P'] };
  const document = { querySelectorAll: () => [{ __reactFiberDemo: { return: { memoizedProps: { current: list } } } }] };
  const window = { TradingViewApi: { _activeChartWidgetWV: { value: () => apis[0] },
    _chartWidgetCollection: { getAll: () => widgets }, chart: index => apis[index] } };
  const result = JSON.parse(JSON.stringify(runInNewContext(`(${readDesktopChartTab.toString()})()`, { window, document })));
  assert.deepEqual(result.list, { ...list, id: '42' });
  assert.deepEqual(result.charts.map(chart => [chart.index, chart.symbol, chart.drawings[0].points[0].price]), [
    [0, 'NASDAQ:AAPL', 0], [1, 'BINANCE:BTCUSDT.P', 1],
  ]);
  assert.deepEqual(result.charts[1].drawings[0], { id: 'shape-one', name: 'horizontal_line',
    points: [{ time: 1788825600, price: 1 }], properties: { linecolor: '#112233' }, visible: true, locked: true });
});
