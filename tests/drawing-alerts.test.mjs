import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ALERTABLE_DRAWING_TYPES,
  DRAWING_ALERT_CONDITIONS,
  DRAWING_ALERT_FREQUENCIES,
  DRAWING_ALERT_RAILS,
  isAlertableDrawing,
  defaultDrawingAlertOptions,
  drawingLevelAt,
  formatDrawingAlertSummary,
  buildDrawingAlert,
  syncAlertsWithDrawings,
  evaluateDrawingAlert,
} from '../src/drawing-alerts.js';
import { evaluateAlerts, alertRunKey, alertStatus } from '../src/alerts.js';
import { validateSetting } from '../src/workspace-settings.js';
import { createPriceAlerts, alertMessage, mergeFiredAlerts } from '../server/price-alerts.mjs';
import { restartPriceAlert } from '../server/alert-lifecycle.mjs';

const H = 3_600_000;
const T0 = 1_700_000_000_000;

test('isAlertableDrawing and metadata exports cover all 11 alertable drawing tools', () => {
  assert.equal(ALERTABLE_DRAWING_TYPES.length, 11);
  for (const name of ALERTABLE_DRAWING_TYPES) {
    assert.equal(isAlertableDrawing(name), true);
    assert.equal(isAlertableDrawing({ name }), true);
  }
  assert.equal(isAlertableDrawing('text'), false);
  assert.equal(isAlertableDrawing('longPosition'), false);
  assert.deepEqual(DRAWING_ALERT_CONDITIONS, ['touch', 'cross_up', 'cross_down', 'close_cross']);
  assert.deepEqual(DRAWING_ALERT_FREQUENCIES, ['once', 'once_per_bar']);
  assert.deepEqual(DRAWING_ALERT_RAILS, ['any', 'upper', 'lower']);
  assert.deepEqual(defaultDrawingAlertOptions({ name: 'segment' }), { condition: 'touch', frequency: 'once', rail: 'any' });
});

test('sloped trendline interpolation/extrapolation respects segment vs ray vs straightLine domains and all 4 conditions', () => {
  // Line from (T0, 100) to (T0 + 4h, 120) -> slope = +5/hour
  const seg = { id: 'seg1', name: 'segment', points: [{ timestamp: T0, value: 100 }, { timestamp: T0 + 4 * H, value: 120 }] };
  const ray = { id: 'ray1', name: 'rayLine', points: [{ timestamp: T0, value: 100 }, { timestamp: T0 + 4 * H, value: 120 }] };
  const line = { id: 'ln1', name: 'straightLine', points: [{ timestamp: T0, value: 100 }, { timestamp: T0 + 4 * H, value: 120 }] };

  // Inside [T0, T0+4h]: at T0+2h -> 110
  assert.equal(drawingLevelAt(seg, T0 + 2 * H).price, 110);
  // Past T0+4h (at T0+6h -> 130): segment inactive, ray & straightLine active at 130
  assert.equal(drawingLevelAt(seg, T0 + 6 * H).active, false);
  assert.equal(drawingLevelAt(ray, T0 + 6 * H).active, true);
  assert.equal(drawingLevelAt(ray, T0 + 6 * H).price, 130);
  // Before T0 (at T0-2h -> 90): ray inactive, straightLine active at 90
  assert.equal(drawingLevelAt(ray, T0 - 2 * H).active, false);
  assert.equal(drawingLevelAt(line, T0 - 2 * H).active, true);
  assert.equal(drawingLevelAt(line, T0 - 2 * H).price, 90);

  // Touch on candle wick hitting 130 at T0+6h on ray
  const touchAlert = buildDrawingAlert({ id: 'a-touch', drawing: ray, symbol: 'BTCUSDT', interval: '1h', condition: 'touch', now: T0 });
  const missRes = evaluateDrawingAlert(touchAlert, ray, { type: 'candle', symbol: 'BTCUSDT', interval: '1h', candle: { timestamp: T0 + 6 * H, open: 125, high: 129, low: 124, close: 128, closed: false } }, 125);
  assert.equal(missRes.triggered, false);

  const hitRes = evaluateDrawingAlert(touchAlert, ray, { type: 'candle', symbol: 'BTCUSDT', interval: '1h', candle: { timestamp: T0 + 6 * H, open: 127, high: 131, low: 126, close: 129, closed: false } }, 127);
  assert.equal(hitRes.triggered, true);
  assert.equal(hitRes.triggerPrice, 130);
  assert.equal(hitRes.barTimestamp, T0 + 6 * H);

  // cross_up vs cross_down
  const upAlert = buildDrawingAlert({ id: 'a-up', drawing: ray, symbol: 'BTCUSDT', interval: '1h', condition: 'cross_up', now: T0 });
  assert.equal(evaluateDrawingAlert(upAlert, ray, { type: 'quote', symbol: 'BTCUSDT', quote: { price: 129, timestamp: T0 + 6 * H } }, 132).triggered, false);
  assert.equal(evaluateDrawingAlert(upAlert, ray, { type: 'quote', symbol: 'BTCUSDT', quote: { price: 131, timestamp: T0 + 6 * H } }, 128).triggered, true);

  const dnAlert = buildDrawingAlert({ id: 'a-dn', drawing: ray, symbol: 'BTCUSDT', interval: '1h', condition: 'cross_down', now: T0 });
  assert.equal(evaluateDrawingAlert(dnAlert, ray, { type: 'quote', symbol: 'BTCUSDT', quote: { price: 131, timestamp: T0 + 6 * H } }, 128).triggered, false);
  assert.equal(evaluateDrawingAlert(dnAlert, ray, { type: 'quote', symbol: 'BTCUSDT', quote: { price: 129, timestamp: T0 + 6 * H } }, 132).triggered, true);

  // close_cross MUST ignore unclosed candle and raw quotes, and fire only on closed candle crossing level
  const closeAlert = buildDrawingAlert({ id: 'a-close', drawing: ray, symbol: 'BTCUSDT', interval: '1h', condition: 'close_cross', now: T0 });
  assert.equal(evaluateDrawingAlert(closeAlert, ray, { type: 'quote', symbol: 'BTCUSDT', quote: { price: 132, timestamp: T0 + 6 * H } }, 128).triggered, false);
  assert.equal(evaluateDrawingAlert(closeAlert, ray, { type: 'candle', symbol: 'BTCUSDT', interval: '1h', candle: { timestamp: T0 + 6 * H, open: 128, high: 133, low: 127, close: 132, closed: false } }, 128).triggered, false);
  const closedHit = evaluateDrawingAlert(closeAlert, ray, { type: 'candle', symbol: 'BTCUSDT', interval: '1h', candle: { timestamp: T0 + 6 * H, open: 128, high: 133, low: 127, close: 132, closed: true } }, 128);
  assert.equal(closedHit.triggered, true);
  assert.equal(closedHit.triggerPrice, 132);
});

test('parallel channel rails (upper/lower/any) and rectangle zone touch evaluate accurately', () => {
  // Parallel channel: base (T0, 100) -> (T0+4h, 120), parallel point at (T0+2h, 130) => offset +20 => at T0+2h: lower=110, upper=130
  const channel = {
    id: 'ch1',
    name: 'parallelStraightLine',
    points: [
      { timestamp: T0, value: 100 },
      { timestamp: T0 + 4 * H, value: 120 },
      { timestamp: T0 + 2 * H, value: 130 },
    ],
  };
  const chLvl = drawingLevelAt(channel, T0 + 2 * H);
  assert.equal(chLvl.active, true);
  assert.equal(chLvl.kind, 'channel');
  assert.equal(chLvl.lower, 110);
  assert.equal(chLvl.upper, 130);

  const upperOnly = buildDrawingAlert({ id: 'ch-up', drawing: channel, symbol: 'ETHUSDT', interval: '1h', condition: 'touch', rail: 'upper', now: T0 });
  const lowerOnly = buildDrawingAlert({ id: 'ch-lo', drawing: channel, symbol: 'ETHUSDT', interval: '1h', condition: 'touch', rail: 'lower', now: T0 });
  const anyRail = buildDrawingAlert({ id: 'ch-any', drawing: channel, symbol: 'ETHUSDT', interval: '1h', condition: 'touch', rail: 'any', now: T0 });

  const touchLowerCandle = { type: 'candle', symbol: 'ETHUSDT', interval: '1h', candle: { timestamp: T0 + 2 * H, open: 115, high: 116, low: 109, close: 112, closed: false } };
  assert.equal(evaluateDrawingAlert(upperOnly, channel, touchLowerCandle, 115).triggered, false);
  assert.equal(evaluateDrawingAlert(lowerOnly, channel, touchLowerCandle, 115).triggered, true);
  assert.equal(evaluateDrawingAlert(anyRail, channel, touchLowerCandle, 115).triggered, true);

  // Rectangle supply/demand zone [95, 102] drawn at [T0, T0+2h], tested later at T0+10h
  const rect = {
    id: 'rect1',
    name: 'rect',
    points: [{ timestamp: T0, value: 102 }, { timestamp: T0 + 2 * H, value: 95 }],
  };
  const rectLvl = drawingLevelAt(rect, T0 + 10 * H);
  assert.equal(rectLvl.active, true);
  assert.equal(rectLvl.kind, 'band');
  assert.equal(rectLvl.lower, 95);
  assert.equal(rectLvl.upper, 102);

  const rectAlert = buildDrawingAlert({ id: 'r1', drawing: rect, symbol: 'NVDA', interval: '1h', condition: 'touch', rail: 'any', now: T0 });
  assert.match(formatDrawingAlertSummary(rectAlert, rect, 2), /矩形区间 \[95\.00–102\.00\]/);
  const insideBar = { type: 'candle', symbol: 'NVDA', interval: '1h', candle: { timestamp: T0 + 10 * H, open: 105, high: 106, low: 100, close: 101, closed: false } };
  assert.equal(evaluateDrawingAlert(rectAlert, rect, insideBar, 105).triggered, true);
  const farAbove = { type: 'candle', symbol: 'NVDA', interval: '1h', candle: { timestamp: T0 + 10 * H, open: 108, high: 110, low: 105, close: 109, closed: false } };
  assert.equal(evaluateDrawingAlert(rectAlert, rect, farAbove, 108).triggered, false);
});

test('syncAlertsWithDrawings tracks dragged geometry dynamically and pauses orphaned alerts when drawing is deleted', () => {
  const hline = { id: 'h1', name: 'horizontalStraightLine', points: [{ timestamp: T0, value: 100 }] };
  const alert = buildDrawingAlert({ id: 'da1', drawing: hline, symbol: 'MU', interval: '1h', now: T0 });
  assert.equal(alert.price, 100);

  // User drags horizontal line up to 112.5
  const moved = { ...hline, points: [{ timestamp: T0, value: 112.5 }] };
  const synced1 = syncAlertsWithDrawings([alert], { 'MU|1h': [moved] }, { currentTimestamp: T0 + H });
  assert.equal(synced1.changed, true);
  assert.equal(synced1.alerts[0].price, 112.5);
  assert.equal(synced1.alerts[0].points[0].value, 112.5);
  assert.equal(synced1.alerts[0].orphaned, false);

  // User deletes the drawing
  const synced2 = syncAlertsWithDrawings(synced1.alerts, { 'MU|1h': [] }, { currentTimestamp: T0 + 2 * H });
  assert.equal(synced2.changed, true);
  assert.equal(synced2.alerts[0].orphaned, true);
  assert.equal(synced2.alerts[0].paused, true);
});

test('workspace-settings validates drawing alerts cleanly while keeping legacy static alerts intact', () => {
  const hline = { id: 'h1', name: 'horizontalStraightLine', points: [{ timestamp: T0, value: 250 }] };
  const validDrawingAlert = buildDrawingAlert({ id: 'da-ok', drawing: hline, symbol: 'BTCUSDT', interval: '4h', condition: 'touch', frequency: 'once_per_bar', now: T0 });
  const validStaticAlert = { id: 'sa-ok', symbol: 'BTCUSDT', direction: 'reach', price: 60000, message: '突破位' };

  assert.doesNotThrow(() => validateSetting('field', 'alerts', [validStaticAlert, validDrawingAlert]));
  assert.throws(() => validateSetting('field', 'alerts', [{ ...validDrawingAlert, drawingName: 'text' }]), /提醒配置无效/);
  assert.throws(() => validateSetting('field', 'alerts', [{ ...validDrawingAlert, condition: 'bad_cond' }]), /提醒配置无效/);
  assert.throws(() => validateSetting('field', 'alerts', [{ ...validDrawingAlert, frequency: 'always' }]), /提醒配置无效/);
  assert.throws(() => validateSetting('field', 'alerts', [{ ...validDrawingAlert, points: [] }]), /提醒配置无效/);
});

test('server PriceAlerts evaluates drawing alerts on live candle & quote events, tracks live drawing drags, and deduplicates once_per_bar', async () => {
  let liveDrawing = { id: 'tl-1', name: 'horizontalStraightLine', points: [{ timestamp: T0, value: 100 }] };
  let stored = [
    buildDrawingAlert({ id: 'once-bar', drawing: liveDrawing, symbol: 'BTCUSDT', interval: '1h', condition: 'touch', frequency: 'once_per_bar', now: T0 }),
  ];

  const delivered = [];
  const published = [];
  let now = T0 + H;

  const service = createPriceAlerts({
    readState: async () => ({ alerts: stored }),
    readDrawings: async () => ({ 'BTCUSDT|1h': [liveDrawing] }),
    updateAlerts: async (fired) => {
      stored = stored.map(a => fired.find(f => f.id === a.id) || a);
      return fired;
    },
    deliver: async (alert, price) => {
      delivered.push({ key: alertRunKey(alert), price, msg: alertMessage(alert, price) });
      return { commit: true, notice: 'local' };
    },
    publish: ev => published.push(ev),
    clock: () => now,
  });

  // Bar 1 touches 100 -> fires once, stays active for future bars
  await service.scan([{ type: 'candle', symbol: 'BTCUSDT', interval: '1h', candle: { timestamp: T0 + H, open: 98, high: 101, low: 97, close: 99, closed: false } }]);
  await new Promise(r => setImmediate(r));
  assert.equal(delivered.length, 1);
  assert.equal(stored[0].firedAt, null);
  assert.equal(stored[0].lastFiredBarTime, T0 + H);
  assert.equal(alertStatus(stored[0]), 'active');
  assert.match(delivered[0].msg, /画线提醒：BTCUSDT \(1h\) 水平线 K线触碰/);

  // Same Bar 1 ticks again -> MUST dedup (still 1 delivery)
  await service.scan([{ type: 'candle', symbol: 'BTCUSDT', interval: '1h', candle: { timestamp: T0 + H, open: 98, high: 102, low: 97, close: 100, closed: true } }]);
  await new Promise(r => setImmediate(r));
  assert.equal(delivered.length, 1);

  // User drags the live drawing in SharedCharts from 100 -> 115!
  liveDrawing = { ...liveDrawing, points: [{ timestamp: T0, value: 115 }] };

  // Bar 2 touches old 100 -> MUST NOT fire (live geometry is now 115!)
  now = T0 + 2 * H;
  await service.scan([{ type: 'candle', symbol: 'BTCUSDT', interval: '1h', candle: { timestamp: T0 + 2 * H, open: 99, high: 103, low: 98, close: 102, closed: false } }]);
  await new Promise(r => setImmediate(r));
  assert.equal(delivered.length, 1);

  // Bar 3 touches new live level 115 -> FIRES cleanly with a brand new alertRunKey!
  now = T0 + 3 * H;
  await service.scan([{ type: 'candle', symbol: 'BTCUSDT', interval: '1h', candle: { timestamp: T0 + 3 * H, open: 112, high: 116, low: 111, close: 114, closed: false } }]);
  await new Promise(r => setImmediate(r));
  assert.equal(delivered.length, 2);
  assert.notEqual(delivered[0].key, delivered[1].key);
  assert.equal(stored[0].lastFiredBarTime, T0 + 3 * H);

  // mergeFiredAlerts protects server's lastFiredBarTime from stale browser overwrite
  const staleBrowser = { alerts: [{ ...stored[0], lastFiredBarTime: T0 + H, notice: null }] };
  const merged = mergeFiredAlerts({ alerts: stored }, staleBrowser);
  assert.equal(merged.alerts[0].lastFiredBarTime, T0 + 3 * H);

  // restartPriceAlert resets generation & lastFiredBarTime cleanly
  const restarted = restartPriceAlert({ alerts: stored }, 'once-bar', 0, T0 + 4 * H);
  assert.equal(restarted.generation, 1);
  assert.equal(restarted.lastFiredBarTime, null);
  assert.equal(restarted.firedAt, null);

  // Also check evaluateAlerts helper works directly with drawings option
  const directHits = evaluateAlerts([restarted], { type: 'candle', symbol: 'BTCUSDT', interval: '1h', candle: { timestamp: T0 + 4 * H, open: 113, high: 116, low: 112, close: 115, closed: false } }, 113, { drawings: [liveDrawing] });
  assert.equal(directHits.length, 1);

  service.close();
});
