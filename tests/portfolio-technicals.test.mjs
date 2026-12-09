import test from 'node:test';
import assert from 'node:assert/strict';
import {buildPortfolioTechnicals} from '../src/portfolio-technicals.js';

const start = Date.UTC(2026, 7, 1);
const hour = 3_600_000;
const time = i => start + i * hour;
const bar = (i, low=99, high=101, overrides={}) => ({
  timestamp: time(i), low, high, open:(low+high)/2, close:(low+high)/2,
  closed:true, volume:10, ...overrides,
});
const history = count => Array.from({length:count}, (_, i) => bar(i));
function snapshot(bars, options={}) {
  const now = (bars.at(-1)?.timestamp ?? start) + hour / 2;
  return buildPortfolioTechnicals({symbol:'BINANCE:BEUSDT', interval:'1h', bars, now,
    meta:{fetchedAt:options.now??now}, ...options});
}
const study = (snap,id) => snap.studies.find(s => s.id===id);

test('forming and future candles cannot confirm a signal, replay withholds both price and studies', () => {
  const bars = [...history(24), bar(24, 88, 103, {closed:false,close:101})];
  const now = time(24)+hour/2;
  const s = snapshot(bars,{now});
  assert.equal(s.state,'ready');
  assert.equal(s.basis.timestamp,time(23));
  assert.equal(s.forming.close,101);
  assert.equal(s.quality.confirmedCount,24);
  assert.equal(s.metrics.rangeLow20,99);
  assert.equal(study(s,'wyckoff').status,'observed');
  const withFuture = snapshot([...bars, bar(25, 74, 180)],{now});
  assert.deepEqual(withFuture.studies,s.studies);
  assert.deepEqual(withFuture.metrics,s.metrics);
  assert.ok(withFuture.quality.warnings.some(w=>w.includes('未来')));
  const replay = snapshot(bars,{now,replay:true});
  assert.equal(replay.state,'replay');
  assert.equal(replay.basis,null);
  assert.equal(replay.forming,null);
  assert.ok(replay.studies.every(s => s.status==='insufficient' && !s.levels.length));
});

test('BEUSDT 1h already received Binance ticks with a slightly leading exchange clock stay in the open preview', () => {
  // Field values captured from the chart's WebSocket update, after the REST snapshot.
  const now = 1793965983240;
  const tick = {timestamp:1793962800000, closeTime:1793966399999, open:181.82, high:188.35,
    low:181.62, close:187.55, volume:13121.8, closed:false, sourceTime:1793965983962, receivedAt:1793965983206};
  const prior = {...tick, timestamp:tick.timestamp-hour, closeTime:tick.timestamp-1, closed:true,
    sourceTime:tick.timestamp-1, receivedAt:tick.timestamp};
  const analyze = (candidate, options={}) => snapshot([prior, candidate], {now, meta:{fetchedAt:1793965957876}, ...options});
  const report = analyze(tick);
  assert.equal(report.forming.timestamp, tick.timestamp);
  assert.equal(report.forming.close, tick.close);
  assert.equal(report.basis.timestamp, prior.timestamp);
  assert.equal(report.quality.stale, false);
  assert.doesNotMatch(report.quality.warnings.join(' '), /晚于观察时刻/);
  for (const change of [
    {sourceTime:now+30_000}, {receivedAt:now+1}, {receivedAt:undefined}, {closed:true},
    {timestamp:now+1, closeTime:now+hour},
  ]) assert.equal(analyze({...tick,...change}).forming, null);
  assert.equal(analyze(tick,{replay:true}).forming, null);
  assert.equal(analyze({...tick,sourceTime:undefined,receivedAt:undefined}).forming.close, tick.close);
});

test('missing volume is distinct from traded zero, and range uses only prior closed candles', () => {
  const rows = [...history(20), bar(20,95,100,{volume:0,close:99.5}), bar(21,99,101,{closed:false})];
  const s = snapshot(rows);
  assert.equal(s.metrics.volumeRatio20,0);
  assert.equal(s.quality.missingVolume,false);
  assert.equal(s.metrics.rangeLow20,99);
  assert.equal(s.metrics.rangeHigh20,101);
  const spring = study(s,'wyckoff');
  assert.equal(spring.status,'candidate');
  assert.match(spring.summary,/Spring/);
  assert.deepEqual(spring.levels.at(-1),{label:'下探低点',price:95,time:time(20)});
  assert.match(spring.invalidation,/99/);
  const noVolume = snapshot(rows.map((r,i)=>i===15?{...r,volume:null}:r));
  assert.equal(noVolume.quality.missingVolume,true);
  assert.equal(noVolume.metrics.volumeRatio20,null);
  const bothSides = snapshot(rows.map((r,i)=>i===20?{...r,high:102}:r));
  assert.equal(study(bothSides,'wyckoff').status,'observed');
  assert.match(study(bothSides,'wyckoff').summary,/两端/);
});

test('gaps and unavailable intermediate rows reset the window without manufacturing candles', () => {
  const rows = [...history(25),bar(28),bar(29),bar(30,99,101,{closed:false})];
  const s = snapshot(rows);
  assert.equal(s.quality.gapCount,1);
  assert.equal(s.quality.from,time(28));
  assert.equal(s.quality.confirmedCount,2);
  assert.equal(s.metrics.ema5,null);
  const invalidMiddle = snapshot([...history(25),null,bar(25),bar(26,99,101,{closed:false})]);
  assert.equal(invalidMiddle.quality.confirmedCount,1);
  const invalidTail = snapshot([...history(25),bar(25,88,108,{receivedAt:time(28)})]);
  assert.equal(invalidTail.quality.confirmedCount,25);
  assert.equal(invalidTail.forming,null);
  const duplicate = snapshot([...history(25),bar(24),bar(25)]);
  assert.equal(duplicate.state,'unavailable');
  assert.equal(duplicate.basis,null);
});

test('a reported gap outside the 240 sampled bars leaves the continuous recent window eligible', () => {
  const rows = [...history(289), bar(289,99,101,{closed:false})];
  const meta = {historyGap:true, gapCount:1, fetchedAt:time(289)+hour/2};
  const remoteGap = snapshot(rows.filter((_,i)=>i!==10), {meta});
  assert.equal(remoteGap.state,'ready');
  assert.equal(remoteGap.quality.confirmedCount,239);
  assert.equal(remoteGap.quality.from,time(50));
  assert.equal(remoteGap.quality.gapCount,0);
  assert.match(remoteGap.quality.warnings.join(' '),/完整历史有空档/);
  const localGap = snapshot(rows.filter((_,i)=>i!==260), {meta});
  assert.equal(localGap.state,'limited');
  assert.equal(localGap.quality.confirmedCount,28);
  assert.equal(localGap.quality.from,time(261));
  assert.equal(localGap.quality.gapCount,1);
});

test('an expired or paused snapshot is historical and never promoted solely by wall time', () => {
  const rows = [...history(25),bar(25,70,160,{closed:false,close:150})];
  const s = snapshot(rows,{now:time(27)});
  assert.equal(s.state,'limited');
  assert.equal(s.quality.stale,true);
  assert.equal(s.basis.timestamp,time(24));
  assert.equal(s.forming,null);
  for (const meta of [{paused:true},{provider:'csv'},{cache:'stale'},{delayMinutes:15}]) {
    assert.equal(snapshot(rows,{meta}).quality.stale,true);
  }
  assert.equal(snapshot(rows,{meta:{fetchedAt:time(25)}}).quality.stale,true);
  const updated = rows.map((r,i)=>i===25?{...r,receivedAt:time(25)+hour/2}:r);
  assert.equal(snapshot(updated,{meta:{fetchedAt:time(25)}}).quality.stale,false);
  const noFlag = rows.map(({closed,...r})=>r);
  assert.equal(snapshot(noFlag,{now:time(27),meta:{fetchedAt:time(25)}}).basis.timestamp,time(24));
  assert.equal(snapshot(noFlag,{now:time(27),meta:{fetchedAt:time(26)}}).basis.timestamp,time(25));
});

test('Chan containment preserves the source timestamp for the actual extremum', () => {
  const bars = [[90,100],[92,102],[93,103],[94,102],[91,101]].map(([l,h],i)=>bar(i,l,h));
  const s = snapshot(bars,{now:time(bars.length)});
  const chan = study(s,'chan');
  assert.equal(chan.status,'observed');
  assert.deepEqual(chan.levels,[{label:'顶分型',price:103,time:time(2)}]);
});

// The extrema are four bars apart, over a symmetric two-bar confirmation horizon.
function impulse(fourthLow) {
  const knots = [[0,102],[2,100],[6,110],[10,104],[14,124],[18,fourthLow],[22,132],[24,130]];
  return Array.from({length:25},(_,i)=>{
    const j = Math.max(1,knots.findIndex(([t])=>t>=i));
    const [t0,p0] = knots[j-1], [t1,p1] = knots[j];
    const p = p0 + (p1-p0) * (i-t0)/(t1-t0);
    return bar(i,p-0.1,p+0.1);
  });
}
test('wave count needs six confirmed pivots and rejects fourth-wave overlap', () => {
  const good = impulse(114);
  const accepted = study(snapshot(good,{now:time(25)}),'wave');
  assert.equal(accepted.status,'candidate');
  assert.deepEqual(accepted.levels.map(p=>p.time),[2,6,10,14,18,22].map(time));
  assert.equal(study(snapshot(good.slice(0,24),{now:time(24)}),'wave').status,'insufficient');
  assert.equal(study(snapshot(impulse(108),{now:time(25)}),'wave').status,'observed');
});

test('SMC distinguishes a wick from a closing break and avoids FVG across closed sessions', () => {
  const prices = [100,103,106,104,102,101,100];
  const bars = prices.map((p,i)=>bar(i,p-1,p+1));
  const reclaimed = study(snapshot([...bars,bar(7,100,111,{close:106})],{now:time(8)}),'smc');
  assert.match(reclaimed.summary,/扫流动性候选/);
  const crossed = study(snapshot([...bars,bar(7,100,111,{close:110})],{now:time(8)}),'smc');
  assert.match(crossed.summary,/结构突破/);
  assert.doesNotMatch(crossed.summary,/BOS|CHoCH/);
  const fvg = study(snapshot([bar(0,99,101),bar(1,100,103),bar(2,102,105)],{now:time(3)}),'smc');
  assert.deepEqual(fvg.levels,[{label:'失衡区下沿',price:101,time:time(0)},{label:'失衡区上沿',price:102,time:time(2)}]);
  const overnight = snapshot([bar(0,99,101),bar(1,100,103),bar(25,102,105)],{symbol:'AAPL',now:time(26)});
  assert.doesNotMatch(study(overnight,'smc').summary,/FVG/);
});

test('unified TA engine powers rich 5-school studies, confluence synthesis, overlay marks, and user drawing audit', () => {
  const bars = [];
  for (let i = 0; i < 120; i++) {
    const base = 100 + i * 0.45 + Math.sin(i * 0.35) * 4.2;
    const o = base - 0.5;
    const c = base + ((i % 3 === 0) ? -0.9 : 1.1);
    const h = Math.max(o, c) + 1.2;
    const l = Math.min(o, c) - 1.1;
    bars.push(bar(i, l, h, { open: o, close: c, volume: 100 + (i % 7) * 40 }));
  }
  const drawings = [
    { id: 'hl-1', name: 'horizontalStraightLine', points: [{ timestamp: time(30), value: 120 }] },
    {
      id: 'pos-1',
      name: 'longPosition',
      points: [
        { timestamp: time(115), value: bars[115].close },
        { timestamp: time(115), value: bars[115].close - 4 },
        { timestamp: time(115), value: bars[115].close + 10 },
      ],
    },
  ];
  const s = snapshot(bars, { drawings });
  assert.equal(s.engine, 'unified-ta-v2');
  assert.equal(s.state, 'ready');
  assert.ok(s.confluence && s.confluence.votesCount, 'confluence synthesis must be present');
  assert.ok(s.drawingAudit && s.drawingAudit.count === 2, 'user drawings must be audited');
  assert.ok(Array.isArray(s.marks) && s.marks.length > 0, 'unified overlay marks must be emitted');
  assert.ok(s.marksByMethod && Array.isArray(s.marksByMethod.smc));
  assert.equal(s.studies.length, 5);
  assert.ok(s.studies.every(st => st.id && st.label && typeof st.summary === 'string'));
});
