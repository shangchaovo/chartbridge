import test from 'node:test';
import assert from 'node:assert/strict';
import {CHART_LAYOUT_STORAGE_KEY,createChartLayout} from '../src/chart-layout.js';

const memory=()=>{
  const values=new Map();return {getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};
};
const range=(from,to)=>({from,to,range:to-from,realFrom:from,realTo:to,realRange:to-from});
function terminal(){
  const root={clientHeight:600,addEventListener(){},removeEventListener(){}},events=new Map();
  const data=Array.from({length:100},(_,i)=>({timestamp:1000+i*100}));
  const panes=['candle_pane','indicator_VOL','x_axis_pane'].map((id,i)=>{
    const axis={auto:true,value:range(50,150),getAutoCalcTickFlag(){return this.auto;},getRange(){return this.value;},setRange(value){this.value=value;this.auto=false;}};
    return {id,height:[450,75,22][i],getId:()=>id,getBounding(){return {height:this.height};},getAxisComponent:()=>axis};
  });
  const target={data,barSpace:7.5,offset:55/7.5,scale:'normal',maxPaneHeight:Infinity,
    getDom:()=>root,getDataList:()=>data,getBarSpace(){return this.barSpace;},setBarSpace(value){this.barSpace=value;this.emit('onVisibleRangeChange');},
    getChartStore:()=>({getTimeScaleStore:()=>({getLastBarRightSideDiffBarCount:()=>target.offset})}),
    getAllDrawPanes:()=>panes,getDrawPaneById:id=>panes.find(p=>p.id===id),getStyles:()=>({yAxis:{type:target.scale}}),
    setOffsetRightDistance(value){this.offset=value/this.barSpace;this.emit('onVisibleRangeChange');},
    setPaneOptions({id,height}){this.getDrawPaneById(id).height=Math.min(height,this.maxPaneHeight);},adjustPaneViewport(){},
    subscribeAction(name,callback){events.set(name,callback);},unsubscribeAction(name){events.delete(name);},emit(name){events.get(name)?.();},
  };
  return target;
}

test('a reopened chart restores zoom, historical pan, pane height and manual price range',()=>{
  const storage=memory(),layout=createChartLayout({storage}),first=terminal();layout.bind(first);layout.restore(first,'main:BTCUSDT|1d');
  first.barSpace=14;first.offset=-30.25;first.getDrawPaneById('indicator_VOL').height=132;first.getDrawPaneById('candle_pane').getAxisComponent().setRange(range(65,125));layout.flush();layout.unbind(first);
  const reopened=terminal();layout.bind(reopened);layout.restore(reopened,'main:BTCUSDT|1d');
  assert.equal(reopened.barSpace,14);assert.equal(reopened.offset,-30.25);assert.equal(reopened.getDrawPaneById('indicator_VOL').height,132);
  assert.deepEqual(reopened.getDrawPaneById('candle_pane').getAxisComponent().getRange(),range(65,125));
  assert.equal(reopened.getDrawPaneById('candle_pane').getAxisComponent().getAutoCalcTickFlag(),false);layout.unbind(reopened);
});

test('pending interaction is saved under the loaded symbol before a different symbol is loaded',()=>{
  const storage=memory(),layout=createChartLayout({storage}),chart=terminal();layout.bind(chart);layout.restore(chart,'main:AAPL|1d');
  chart.setBarSpace(18);layout.suspend(chart);chart.barSpace=7.5;chart.offset=55/7.5;layout.restore(chart,'main:NVDA|1d');layout.flush();
  const saved=JSON.parse(storage.getItem(CHART_LAYOUT_STORAGE_KEY));assert.equal(saved['main:AAPL|1d'].barSpace,18);assert.equal(saved['main:NVDA|1d'].barSpace,7.5);layout.unbind(chart);
});

test('manual scale ranges do not leak between symbols or incompatible price scales',()=>{
  const storage=memory(),layout=createChartLayout({storage}),chart=terminal();layout.bind(chart);layout.restore(chart,'main:AAPL|1d');
  chart.getDrawPaneById('candle_pane').getAxisComponent().setRange(range(150,250));layout.suspend(chart);
  const other=terminal();other.scale='log';layout.bind(other);layout.restore(other,'main:AAPL|1d');
  assert.equal(other.getDrawPaneById('candle_pane').getAxisComponent().getAutoCalcTickFlag(),true);
  layout.restore(other,'main:NVDA|1d');assert.equal(other.barSpace,7.5);layout.unbind(other);layout.unbind(chart);
});

test('viewport clamping does not overwrite preferred indicator heights; a deliberate pane drag does',()=>{
  const storage=memory(),layout=createChartLayout({storage}),chart=terminal();layout.bind(chart);layout.restore(chart,'main:BTCUSDT|1d');
  chart.getDrawPaneById('indicator_VOL').height=160;layout.flush();
  chart.getDrawPaneById('indicator_VOL').height=80;chart.setBarSpace(13);layout.flush();
  assert.equal(JSON.parse(storage.getItem(CHART_LAYOUT_STORAGE_KEY))['main:BTCUSDT|1d'].paneSizes.indicator_VOL,160);
  chart.emit('onPaneDrag');layout.flush();assert.equal(JSON.parse(storage.getItem(CHART_LAYOUT_STORAGE_KEY))['main:BTCUSDT|1d'].paneSizes.indicator_VOL,80);layout.unbind(chart);
});

test('historical viewport stays anchored when more recent candles arrive',()=>{
  const storage=memory(),layout=createChartLayout({storage}),chart=terminal();layout.bind(chart);layout.restore(chart,'main:BTCUSDT|1d');chart.offset=-20.5;layout.suspend(chart);
  const reopened=terminal();reopened.data.push({timestamp:11000},{timestamp:11100});layout.bind(reopened);layout.restore(reopened,'main:BTCUSDT|1d');assert.equal(reopened.offset,-22.5);layout.unbind(reopened);layout.unbind(chart);
});

test('replay and suspended loads cannot replace a saved layout with temporary geometry',()=>{
  const storage=memory();let enabled=true;const layout=createChartLayout({storage,enabled:()=>enabled}),chart=terminal();layout.bind(chart);layout.restore(chart,'main:BTCUSDT|1d');chart.barSpace=15;layout.flush();
  const saved=storage.getItem(CHART_LAYOUT_STORAGE_KEY);enabled=false;chart.barSpace=30;layout.flush();assert.equal(storage.getItem(CHART_LAYOUT_STORAGE_KEY),saved);
  layout.suspend(chart);enabled=true;chart.barSpace=7.5;layout.flush();assert.equal(storage.getItem(CHART_LAYOUT_STORAGE_KEY),saved);layout.unbind(chart);
});

test('invalid stored ranges and unavailable storage preserve a usable default chart',()=>{
  const storage=memory();storage.setItem(CHART_LAYOUT_STORAGE_KEY,JSON.stringify({'main:BTCUSDT|1d':{barSpace:Infinity,offset:'broken',paneSizes:{indicator_VOL:-50},axes:{candle_pane:range(10,10)},scale:'normal'}}));
  const layout=createChartLayout({storage}),chart=terminal();layout.bind(chart);layout.restore(chart,'main:BTCUSDT|1d');assert.equal(chart.barSpace,7.5);assert.equal(chart.getDrawPaneById('indicator_VOL').height,75);layout.unbind(chart);
  const unavailable=createChartLayout({storage:{getItem(){throw Error('denied');},setItem(){throw Error('quota');}}}),other=terminal();unavailable.bind(other);unavailable.restore(other,'main:AAPL|1d');assert.doesNotThrow(()=>unavailable.flush());unavailable.unbind(other);
});

test('wider zoomed-out barSpace (< 1, >= 0.25) persists and restores cleanly',()=>{
  const storage=memory(),layout=createChartLayout({storage}),chart=terminal();layout.bind(chart);layout.restore(chart,'main:SPY|1d');
  chart.barSpace=0.35;layout.flush();layout.unbind(chart);
  const reopened=terminal();layout.bind(reopened);layout.restore(reopened,'main:SPY|1d');
  assert.equal(reopened.barSpace,0.35);layout.unbind(reopened);
});

test('pointerup and rapid scroll debounce into requestIdleCallback without blocking main thread',async()=>{
  let writes=0;
  const store=new Map();
  const storage={getItem:k=>store.get(k)??null,setItem:(k,v)=>{writes++;store.set(k,v);}};
  const idleQueue=[];
  const layout=createChartLayout({
    storage,
    debounceMs:20,
    requestIdleCallback:fn=>{idleQueue.push(fn);return idleQueue.length;},
    cancelIdleCallback:id=>{idleQueue[id-1]=null;}
  });
  const listeners=new Map();
  const chart=terminal();
  const root=chart.getDom();
  root.addEventListener=(type,fn)=>{if(!listeners.has(type))listeners.set(type,new Set());listeners.get(type).add(fn);};
  root.removeEventListener=(type,fn)=>{listeners.get(type)?.delete(fn);};

  layout.bind(chart);layout.restore(chart,'main:BTCUSDT|1d');
  chart.barSpace=12;
  chart.emit('onScroll');
  for(const fn of listeners.get('pointerup')||[])fn();
  // pointerup must NOT write synchronously
  assert.equal(writes,0);

  await new Promise(r=>setTimeout(r,35));
  // Debounce fired -> deferred to requestIdleCallback, still 0 sync writes until idle runs
  assert.equal(writes,0);
  assert.equal(idleQueue.filter(Boolean).length,1);

  idleQueue[0]();
  assert.equal(writes,1);
  assert.equal(JSON.parse(store.get(CHART_LAYOUT_STORAGE_KEY))['main:BTCUSDT|1d'].barSpace,12);

  // Explicit flush cancels pending debounce/idle and writes synchronously immediately
  chart.barSpace=16;
  chart.emit('onZoom');
  layout.flush();
  assert.equal(writes,2);
  assert.equal(JSON.parse(store.get(CHART_LAYOUT_STORAGE_KEY))['main:BTCUSDT|1d'].barSpace,16);
  layout.unbind(chart);
});
