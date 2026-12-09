import test from 'node:test';
import assert from 'node:assert/strict';
import {DrawingHistory} from '../src/drawing-history.js';
import {drawingTimeAxis, drawingTimestamp, timestampDrawing, sharedDrawingEntries, saveDrawingEntries, symbolDrawings, replaceSymbolDrawings, installDrawingTimeScale} from '../src/drawing-state.js';
import {TREND_SESSION_GRID} from '../src/trend-lines.js';
import {registerChartOverlays} from '../src/chart-overlays.js';
import {getOverlayClass, registerOverlay} from 'klinecharts/dist/index.esm.js';
import {SharedCharts} from '../server/shared-charts.mjs';

const hour=3600000, candles=Array.from({length:10},(_,index)=>({timestamp:1700000000000+index*4*hour}));
const drawing=(id,points)=>({id,name:'rect',points,lock:false,visible:true});
test('anchors on candles, before history and in future blank space all acquire stable times',()=>{
  const d=drawing('r',[{dataIndex:2,value:100},{dataIndex:14,value:90}]);
  const saved=timestampDrawing(d,candles,'4h');
  assert.equal(saved.points[0].timestamp,candles[2].timestamp);
  assert.equal(saved.points[1].timestamp,candles.at(-1).timestamp+20*hour);
  assert.equal(drawingTimestamp(-2,candles,'4h'),candles[0].timestamp-8*hour);
  assert.equal('dataIndex' in saved.points[1],false);
  assert.equal(d.points[1].dataIndex,14);
  assert.deepEqual(timestampDrawing(saved,[], '1d'),saved);
  assert.deepEqual(timestampDrawing(d,[],'4h'),d);
});
test('cross-interval edits update their original ID and key without duplicating or dropping unseen marks',()=>{
  const mark=timestampDrawing(drawing('shared',[{dataIndex:3,value:100},{dataIndex:14,value:90}]),candles,'4h');
  const local=drawing('legacy',[{dataIndex:5,value:110}]),other=drawing('other',[{timestamp:1000,value:200}]);
  const state={'BTC|4h':[mark], 'BTC|1d':[local], 'ETH|1d':[other]};
  assert.deepEqual(sharedDrawingEntries(state,'BTC','1d').map(x=>x.drawing.id).sort(),['legacy','shared']);
  const edit={...mark,lock:true,visible:false,points:mark.points.map(p=>({...p,value:p.value+5}))};
  saveDrawingEntries(state,'BTC|1d',[edit],new Map([['shared','BTC|4h']]));
  assert.deepEqual(state['BTC|4h'],[edit]);assert.deepEqual(state['BTC|1d'],[local]);assert.deepEqual(state['ETH|1d'],[other]);
});
test('symbol history undoes edits and deletions made from another interval without touching another symbol',()=>{
  const mark=timestampDrawing(drawing('r',[{dataIndex:2,value:100}]),candles,'4h');
  const state={'BTC|4h':[mark],'ETH|1d':[mark]},history=new DrawingHistory();
  history.observe('BTC',symbolDrawings(state,'BTC'));
  state['BTC|4h'][0]={...mark,lock:true};history.record('BTC',symbolDrawings(state,'BTC'));
  state['BTC|4h']=[];history.record('BTC',symbolDrawings(state,'BTC'));
  replaceSymbolDrawings(state,'BTC',history.undo('BTC'));assert.equal(state['BTC|4h'][0].lock,true);
  replaceSymbolDrawings(state,'BTC',history.undo('BTC'));assert.equal(state['BTC|4h'][0].lock,false);
  assert.deepEqual(state['ETH|1d'],[mark]);
  replaceSymbolDrawings(state,'BTC',history.redo('BTC'));assert.equal(state['BTC|4h'][0].lock,true);
});
test('chart time scale round trips future coordinates and changes resolution without clamping to last bar',()=>{
  const scale={timestampToDataIndex:()=>3},chart={getChartStore:()=>({getTimeScaleStore:()=>scale}),getDataList:()=>candles};
  installDrawingTimeScale(chart,'4h');
  const future=scale.dataIndexToTimestamp(14);assert.equal(scale.timestampToDataIndex(future),14);
  assert.equal(scale.timestampToDataIndex(scale.dataIndexToTimestamp(-2)),-2);
  assert.equal(scale.timestampToDataIndex(candles[3].timestamp),3);
  installDrawingTimeScale(chart,'1h');assert.equal(scale.timestampToDataIndex(future),29);
  assert.equal(scale.dataIndexToTimestamp(29),future);
});

const day = 24 * hour, monday = Date.UTC(2026,8,7);
function tradingBars(times) {
  const rows = [];
  for (let week = 0; week < 5; week++) for (let weekday = 0; weekday < 5; weekday++) {
    const open = monday + (week * 7 + weekday) * day;
    for (const offset of times(week, weekday)) rows.push({timestamp: open + offset * hour});
  }
  return rows;
}

test('US drawing grids skip overnight and weekend gaps outside history and keep off-grid times reversible', () => {
  const daily = tradingBars(() => [13.5]), four = tradingBars((week, weekday) =>
    week === 2 && weekday === 3 ? [12] : [12,16]);
  for (const [rows, interval] of [[daily,'1d'], [four,'4h']]) {
    const axis = drawingTimeAxis(rows, interval), count = rows.length;
    const open = interval === '1d' ? 13.5 : 12;
    assert.equal(axis.timeAt(count), monday + 35*day + open*hour);
    assert.equal(axis.timeAt(-1), monday - 3*day + (interval === '1d' ? open : 16)*hour);
    for (const index of [-1003.25,-1,-.5,0,.5,count-1,count-.25,count,count+1003.375]) {
      assert.ok(Math.abs(axis.indexAt(axis.timeAt(index))-index)<1e-7);
    }
  }
  assert.equal(drawingTimeAxis(four,'4h').indexAt(daily[0].timestamp),.375);
  const axis=drawingTimeAxis(four,'4h');
  const point={dataIndex:four.length,value:415};
  const old={name:'segment',points:[point]},fresh={...old,extendData:TREND_SESSION_GRID};
  assert.equal(timestampDrawing(old,four,'4h').points[0].timestamp,four.at(-1).timestamp+4*hour);
  assert.equal(timestampDrawing(fresh,four,'4h').points[0].timestamp,axis.timeAt(point.dataIndex));
  four.push({timestamp:axis.timeAt(four.length)});
  const updated=drawingTimeAxis(four,'4h');
  assert.notEqual(updated,axis);assert.equal(updated.indexAt(four.at(-1).timestamp),four.length-1);
});

test('a continuous market retains weekend bars and exact anchors with a gap in the loaded candles', () => {
  const rows=Array.from({length:6*30},(_,i)=>({timestamp:monday+i*4*hour})).filter((_,i)=>i!==29);
  const axis=drawingTimeAxis(rows,'4h');
  assert.equal(axis.timeAt(rows.length+20),rows.at(-1).timestamp+21*4*hour);
  assert.equal(axis.timeAt(-10),rows[0].timestamp-10*4*hour);
  assert.equal(axis.indexAt(monday+29*4*hour),28.5);
});

test('the shared chart stores a new session-based trend and reads it back on its original interval', () => {
  const charts=new SharedCharts(':memory:');
  const line={id:'trend',name:'segment',extendData:TREND_SESSION_GRID,
    points:[{timestamp:monday,value:400},{timestamp:monday+40*day,value:420}]};
  try{
    charts.apply('main',{baseRevision:0,batchId:'trend-grid',actor:{id:'test',name:'test'},
      operations:[{type:'upsert_drawing',key:'TSLA|1d',drawing:line}]},{role:'editor',kind:'human'});
    const [entry]=sharedDrawingEntries(charts.get().state.drawings,'TSLA','4h');
    assert.equal(entry.key,'TSLA|1d');assert.equal(entry.drawing.extendData,TREND_SESSION_GRID);
    assert.deepEqual(entry.drawing.points,line.points);
  }finally{charts.close();}
});

test('trend segments, rays and extended lines use two projected anchors on each trading grid', () => {
  registerChartOverlays(registerOverlay);
  const daily = tradingBars(() => [13.5]), four = tradingBars(week => week < 2 ? [12,16,20] : [12,16]);
  const points = [{timestamp:drawingTimestamp(daily.length + 12,daily,'1d'),value:80},
    {timestamp:daily[2].timestamp,value:160}];
  for (const [bars, interval] of [[daily,'1d'], [four,'4h']]) {
    const axis = drawingTimeAxis(bars, interval);
    for (const name of ['segment','rayLine','straightLine']) {
      const mark = {id:'trend',name,points};
      const [{drawing:saved}] = sharedDrawingEntries({'TSLA|1d':[mark]}, 'TSLA', interval);
      const anchors = saved.points.map(p => ({x:axis.indexAt(p.timestamp) * 5, y:200 - p.value}));
      const Template = getOverlayClass(name);
      const [figure] = new Template().createPointFigures({coordinates:anchors,bounding:{width:900,height:500}});
      const stroke = figure.attrs.coordinates;
      assert.equal(stroke.length, 2);
      const [a,b] = anchors;
      for (const {x,y} of stroke) {
        assert.ok(Math.abs(y - (a.y + (x - a.x) * (b.y - a.y) / (b.x - a.x))) < 1e-8);
      }
      if (name === 'segment') assert.deepEqual(stroke, anchors);
      if (name === 'rayLine') {assert.deepEqual(stroke[0], a);assert.equal(stroke[1].x, 0);}
      if (name === 'straightLine') assert.deepEqual(stroke.map(p => p.x), [0,900]);
    }
  }
});
