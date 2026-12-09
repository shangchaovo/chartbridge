import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gzipSync } from 'node:zlib';
import { scanTradingViewChartCache } from '../server/tv-chart-cache.mjs';

function chart(symbol, id, drawings = []) {
  return { chartId: id, panes: [{ sources: [{ type: 'MainSeries', state: { symbol, interval: '60', style: 1 } }, ...drawings] }] };
}

function html(id, name, charts) {
  return `<html><script>var initData = {}; initData.content = ${JSON.stringify({ name, layout: 's', charts })};
    initData.uid = ${JSON.stringify(id)};
    initData.settings = {"drawings":"{\\"magnet\\":true}","token":"not-exported"};</script></html>`;
}

function cacheDir(t) {
  const path = mkdtempSync(join(tmpdir(), 'chartbridge-tv-cache-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test('reads a gzip TradingView HTML chart bootstrap from the cache', t => {
  const path = cacheDir(t);
  const drawing = { type: 'LineToolHorzLine', id: 'line1', points: [{ time_t: 1700000000, price: 0 }], state: { linecolor: '#ffb703' } };
  const layout = html('abcD1234', '开盘计划', [chart('NASDAQ:AAPL', 'tv-pane-key', [drawing]), chart('BINANCE:ETHUSDT', 'other-pane')]);
  writeFileSync(join(path, 'f_000001'), gzipSync(layout));
  const result = scanTradingViewChartCache(path);
  assert.deepEqual(result.charts.map(item => [item.id, item.name, item.symbol]), [
    ['abcD1234:0', '开盘计划 · 图表 1', 'NASDAQ:AAPL'], ['abcD1234:1', '开盘计划 · 图表 2', 'BINANCE:ETHUSDT'],
  ]);
  assert.deepEqual(result.charts[0].drawings, [{ id: 'line1', name: 'LineToolHorzLine', points: [{ time: 1700000000, price: 0 }], properties: { linecolor: '#ffb703' }, visible: true, locked: false }]);
  assert.equal(result.charts[1].drawings.length, 0);
  assert.match(result.warnings[0], /快照/);
  assert.doesNotMatch(JSON.stringify(result), /not-exported|magnet|tv-pane-key/);
});

test('chooses the latest complete cache entry and ignores unrelated history', t => {
  const path = cacheDir(t);
  const older = join(path, 'f_000001');
  writeFileSync(older, html('abcD1234', '旧布局', [chart('NASDAQ:MSFT', 'older')]));
  utimesSync(older, new Date(1000), new Date(1000));
  writeFileSync(join(path, 'f_000002'), html('abcD1234', '新布局', [chart('NASDAQ:NVDA', 'latest')]));
  writeFileSync(join(path, 'f_000003'), '<script>initData.content = {"layout":"s","charts":[]}; initData.uid = "abcD1234";</script>');
  writeFileSync(join(path, 'f_000004'), html('elsewhere', '不匹配', [chart('NYSE:IBM', 'wrong')]).replace('initData.uid', '</script><script>initData.uid'));
  writeFileSync(join(path, 'credentials.json'), html('ignored1234', '忽略', [chart('NYSE:IBM', 'wrong')]));
  const result = scanTradingViewChartCache(path);
  assert.deepEqual(result.charts.map(item => [item.id, item.name, item.symbol]), [['abcD1234:0', '新布局', 'NASDAQ:NVDA']]);
});
