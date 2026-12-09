import test from 'node:test';
import assert from 'node:assert/strict';
import { SharedCharts } from '../server/shared-charts.mjs';
import { convertTradingViewDrawing } from '../server/tv-drawing-import.mjs';
import { TREND_SESSION_GRID } from '../src/trend-lines.js';
import { registerChartOverlays } from '../src/chart-overlays.js';
import { registerPositionOverlays } from '../src/position-overlays.js';
import { getOverlayClass } from 'klinecharts/dist/index.esm.js';

const time = 1720000000;
const first = {time, price: 120.25};
const second = {time: time + 3600, price: 142.5};
const convert = (name, points, data = {}) => convertTradingViewDrawing({name, points, ...data}, {id: 'tv-import-id', interval: '1h'});

test('restores desktop trend-line geometry and stroke from serialized layout settings', () => {
  const drawing = convert('LineToolTrendLine', [first, {...second, time: second.time * 1000}], {
    properties: {state: {linecolor: 'rgb(42, 108, 225)', linewidth: 3, linestyle: 2, frozen: true, visible: false}},
  });
  assert.deepEqual(drawing, {
    id: 'tv-import-id', name: 'segment', points: [{timestamp: time * 1000, value: 120.25}, {timestamp: second.time * 1000, value: 142.5}],
    visible: false, lock: true, extendData: TREND_SESSION_GRID, styles: {line: {color: '#2a6ce1', size: 3, style: 'dashed', dashedValue: [5, 3]}},
  });
});

test('maps line extensions and places single-anchor horizontal rays to the right with multi-bar spacing', () => {
  const left = convert('trend_line', [first, second], {properties: {extendLeft: true}});
  assert.equal(left.name, 'rayLine');
  assert.deepEqual(left.points.map(point => point.timestamp), [second.time * 1000, time * 1000]);
  const right = convert('trend_line', [second, first], {properties: {extendRight: true}});
  assert.deepEqual(right.points.map(point => point.timestamp), [time * 1000, second.time * 1000]);
  assert.equal(convert('LineToolTrendLine', [first, second], {properties: {extendLeft: true, extendRight: true}}).name, 'straightLine');
  const ray = convert('horizontal_ray', [first]);
  assert.equal(ray.name, 'horizontalRayLine');
  assert.equal(ray.points.length, 2);
  assert.equal(ray.points[0].timestamp, time * 1000);
  assert.equal(ray.points[0].value, first.price);
  assert.equal(ray.points[1].value, first.price);
  assert.equal(ray.points[1].timestamp, (time + 24 * 3600) * 1000);
  // Two-point leftward horizontal ray preserves leftward direction and expands tight spacing.
  const leftRay = convert('horizontal_ray', [second, {time: second.time - 60, price: second.price}]);
  assert.equal(leftRay.points[1].timestamp, (second.time - 24 * 3600) * 1000);
});

test('restores rectangle outline, background opacity, and explicit visibility', () => {
  const box = convert('rectangle', [first, second], {visible: true, locked: false, properties: {
    'linetoolrectangle.color': '#F26', 'linetoolrectangle.backgroundColor': '#102030', transparency: 60, linewidth: 2, visible: false, frozen: true,
  }});
  assert.equal(box.name, 'rect');
  assert.equal(box.visible, true);
  assert.equal(box.lock, false);
  assert.deepEqual(box.styles, {line: {color: '#ff2266', size: 2}, rect: {borderColor: '#ff2266', color: '#10203066'}});
  assert.equal(convert('LineToolRectangle', [first, second], {properties: {fillBackground: false}}).styles.rect.color, 'transparent');
  assert.equal(convert('rectangle', [first, second], {properties: {backgroundColor: 'rgba(1, 2, 3, .25)', transparency: 50}}).styles.rect.color, '#01020340');
});

test('restores text content and its styling without using screen-relative objects', () => {
  const note = convert('LineToolText', [first], {properties: {
    text: '关注\n第一目标位', textColor: '#f23645', fontSize: 16, bold: true, backgroundColor: 'rgba(10,20,30,0.6)',
  }});
  assert.equal(note.name, 'localNote');
  assert.equal(note.extendData, '关注\n第一目标位');
  assert.deepEqual(note.styles.text, {color: '#f23645', size: 16, weight: 'bold', backgroundColor: '#0a141e99'});
  assert.equal(convert('price_label', [first], {properties: {text: '支撑'}}).name, 'simpleTag');
  assert.equal(convert('anchored_text', [{x: .3, y: .4}], {properties: {text: '说明'}}), null);
});

test('uses resolved time for offset clipboard anchors and extrapolates unresolved right-margin offsets from interval', () => {
  const raw = {time_t: time, offset: 15, price: 123.45};
  const resolvedTimestamp = (time + 7200) * 1000;
  // Without resolvedTimestamp, extrapolates base timestamp + offset * intervalMs (15 * 1h).
  assert.deepEqual(convert('LineToolHorzLine', [raw]).points, [{timestamp: (time + 15 * 3600) * 1000, value: 123.45}]);
  // Without interval and without resolvedTimestamp, safely returns null.
  assert.equal(convertTradingViewDrawing({name: 'LineToolHorzLine', points: [raw]}, {id: 'tv-no-int'}), null);
  // Explicit resolvedTimestamp takes precedence.
  assert.deepEqual(convert('LineToolHorzLine', [{...raw, resolvedTimestamp}]).points, [{timestamp:resolvedTimestamp,value:123.45}]);
  assert.deepEqual(convert('LineToolHorzLine', [{...raw,offset:0}]).points, [{timestamp:time*1000,value:123.45}]);
  // Can also extrapolate from lastBarTimestamp when point omits time_t.
  const fromLast = convertTradingViewDrawing(
    {name: 'LineToolHorzLine', points: [{offset: 5, price: 123.45}]},
    {id: 'tv-from-last', interval: '1h', lastBarTimestamp: time * 1000},
  );
  assert.deepEqual(fromLast.points, [{timestamp: (time + 5 * 3600) * 1000, value: 123.45}]);
});

test('attached text, line styling and alignment survive storage and render on stock chart geometry', () => {
  const drawing = convert('LineToolTrendLine', [first,second], {properties:{text:'进场观察\n第二确认',
    textcolor:'rgba(233, 30, 99, 1)', fontsize:14, bold:true, horzLabelsAlign:'right',vertLabelsAlign:'bottom',linecolor:'#179d71'}});
  const charts = new SharedCharts(':memory:');
  try {
    const result = charts.apply('main',{baseRevision:0,batchId:'line-text',actor:{id:'import'},operations:[{type:'upsert_drawing',key:'ABC|1h',drawing}]},{role:'owner'});
    const restored = result.state.drawings['ABC|1h'][0];
    assert.equal(restored.styles.line.color,'#179d71');
    assert.deepEqual(restored.styles.label,{text:'进场观察\n第二确认',color:'#e91e63',size:14,weight:'bold',align:'right',position:'bottom'});
    const templates = new Map();
    registerChartOverlays(template=>templates.set(template.name,template),getOverlayClass);
    const trend = templates.get('segment');
    const coordinates = [{x:21,y:50},{x:120,y:100}];
    const figures = trend.createPointFigures({overlay:restored,coordinates,bounding:{width:200,height:150}});
    assert.deepEqual(figures[0],new (getOverlayClass('segment'))().createPointFigures({coordinates})[0]);
    const textFigures = figures.filter(f => f.type === 'text');
    assert.deepEqual(textFigures.map(({attrs,styles})=>[attrs.text,attrs.x,attrs.y,attrs.align,styles.color]),[
      ['进场观察',120,104,'right','#e91e63'],['第二确认',120,121,'right','#e91e63'],
    ]);
  } finally { charts.close(); }
});

test('rectangle imports extension and center-line options alongside its text and fill', () => {
  const drawing = convert('LineToolRectangle',[first,second],{properties:{color:'rgba(233,30,99,1)',backgroundColor:'rgba(156,39,176,.2)',
    transparency:50,extendLeft:true,extendRight:true, text:'供给区',textColor:'#ff9900',fontSize:13,horzLabelsAlign:'left',vertLabelsAlign:'middle',
    middleLine:{showLine:true,lineWidth:2,lineColor:'#123456',lineStyle:2}}});
  assert.deepEqual(drawing.styles.rect,{borderColor:'#e91e63',color:'#9c27b033',extendLeft:true,extendRight:true,
    middleLine:{visible:true,color:'#123456',size:2,style:'dashed',dashedValue:[5,3]}});
  assert.deepEqual(drawing.styles.label,{text:'供给区',color:'#ff9900',size:13,align:'left',position:'middle'});
});

test('restored geometry passes ChartBridge collaboration validation', () => {
  const charts = new SharedCharts(':memory:');
  const third = {time: time + 7200, price: 115};
  const fixtures = [
    ['LineToolHorzLine', [first]], ['LineToolVertLine', [second]], ['LineToolRay', [first, second]],
    ['LineToolParallelChannel', [first, second, third]], ['LineToolTrendBasedFibExtension', [first, second, third]],
    ['LineToolPath', [first, second, third]], ['LineToolPolyline', [first, second, third, first]],
    ['LineToolBezierQuadro', [first, second, third]], ['brush', [first, third]],
  ];
  try {
    const operations = fixtures.map(([name, points], index) => ({
      type: 'upsert_drawing', key: 'AAPL|1h',
      drawing: convertTradingViewDrawing({name, points}, {id: `tv-import-${index}`, interval: '1h'}),
    }));
    const result = charts.apply('main', {baseRevision: 0, batchId: 'import-test', actor: {id: 'import'}, operations}, {role: 'owner'});
    assert.equal(result.state.drawings['AAPL|1h'].length, fixtures.length);
    const polygon = result.state.drawings['AAPL|1h'].find(item => item.name === 'localPolyline');
    assert.equal(polygon.points.length, 3);
    assert.deepEqual(polygon.extendData, {closed: true, fill: true});
  } finally { charts.close(); }
});

test('preserves TradingView position prices, width and colors through chart storage and rendering', () => {
  const entry = {time, price: 100.25};
  const edge = {time_t: second.time, offset: 2, resolvedTimestamp: (time + 7200) * 1000, price: entry.price};
  const auxiliary = {time_t: time - 3600, offset: 3, price: entry.price};
  const properties = {tickSize:.05,stopLevel:10,profitLevel:35,riskDisplayMode:'percents',risk:10,accountSize:4000,
    lotSize:1,leverage:2,qty:120,qtyPrecision:'3',frozen:true,showPriceLabels:false,linewidth:2,
    linecolor:'#808080',stopBackground:'rgba(242, 54, 69, .2)',profitBackground:'rgba(8, 153, 129, .2)'};
  const drawing = convert('LineToolRiskRewardLong', [entry, edge, auxiliary], {properties});
  const charts = new SharedCharts(':memory:');
  try {
    const result = charts.apply('main', {baseRevision:0,batchId:'position-restore',actor:{id:'import'},
      operations:[{type:'upsert_drawing',key:'ABC|1h',drawing}]}, {role:'owner'});
    const restored = result.state.drawings['ABC|1h'][0];
    assert.equal(restored.name,'longPosition');
    assert.equal(restored.lock,true);
    assert.deepEqual(restored.points,[{timestamp:time*1000,value:100.25},{timestamp:time*1000,value:99.75},
      {timestamp:(time+7200)*1000,value:102}]);
    assert.equal(restored.extendData.quantityMode,'manual');
    assert.equal(restored.extendData.quantity,120);
    assert.equal(restored.extendData.fillOpacity,20);
    const templates = new Map();
    registerPositionOverlays(template=>templates.set(template.name,template));
    const viewport = {coordinates:[{x:30},{x:30},{x:310}],bounding:{width:600,height:220},
      overlay:restored,yAxis:{convertToPixel:price=>1000-price*8}};
    const figs = templates.get('longPosition').createPointFigures(viewport);
    const rects = figs.filter(f => f.type === 'rect');
    const [target, stop] = rects;
    const entryLine = figs.find(f => f.type === 'line' && f.styles?.color === '#808080');
    assert.deepEqual(target.attrs,{x:30,y:184,width:280,height:14});
    assert.deepEqual(stop.attrs,{x:30,y:198,width:280,height:4});
    assert.equal(target.styles.color,'#08998133');
    assert.equal(stop.styles.color,'#f2364533');
    assert.ok(entryLine);
    assert.equal(entryLine.styles.color,'#808080');
  } finally { charts.close(); }
});

test('positions tolerate floating-point entry drift, infer missing tickSize, and resolve right-margin offsets', () => {
  const edge = {...second,price:first.price};
  const ticks = {stopLevel:10,profitLevel:35};
  // Missing tickSize infers 0.01 from 120.25 -> stop=120.15, target=120.60.
  const inferred = convert('LineToolRiskRewardLong',[first,edge],{properties:ticks});
  assert.ok(inferred);
  assert.deepEqual(inferred.points.map(p=>p.value),[120.25,120.15,120.6]);
  // Non-zero right-margin offset on end anchor extrapolates cleanly.
  const withOffset = convert('LineToolRiskRewardLong',[first,{...edge,offset:2}],{properties:{...ticks,tickSize:.05}});
  assert.ok(withOffset);
  assert.equal(withOffset.points[2].timestamp,(second.time + 2 * 3600) * 1000);
  // Slight floating-point mismatch between entry.value and end.value is tolerated.
  const jittered = convert('LineToolRiskRewardLong',[first,{...edge,price:first.price + 1e-8}],{properties:{...ticks,tickSize:.05}});
  assert.ok(jittered);
  assert.deepEqual(jittered.points.map(p=>p.value),[120.25,119.75,122]);
  // Genuinely different entry vs end prices are still rejected.
  assert.equal(convert('LineToolRiskRewardLong',[first,second],{properties:{...ticks,tickSize:.05}}),null);
  const short = convert('LineToolRiskRewardShort',[first,edge],{properties:{...ticks,minmov:5,pricescale:100}});
  assert.deepEqual(short.points.map(point=>point.value),[120.25,120.75,118.5]);
});

test('skips malformed anchors and unsupported drawing types instead of guessing geometry', () => {
  assert.equal(convert('trend_line', [first]), null);
  assert.equal(convert('trend_line', [first, {time: second.time, price: null}]), null);
  assert.equal(convert('rotated_rectangle', [first, second]), null);
  assert.equal(convert('polyline', [first, second, first]), null);
});
