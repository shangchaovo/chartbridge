import test from 'node:test';
import assert from 'node:assert/strict';
import { chanPivots } from '../server/technical-structures.mjs';
import { screenStructures, screenTrial } from '../server/structure-screen.mjs';
import { screenMarks, screenSelection } from '../src/structure-screen.js';
import { drawStudy } from '../src/agent-studies.js';

const bar=(i,close=100,more={})=>({timestamp:60_000*(i+1),open:close,close,high:close+.4,low:close-.4,volume:100,...more});
const seed=(i,more={})=>({rule:'continuation',side:1,trigger:101,risk:95,evidence:'抬高的高低点',points:[{timestamp:bar(i).timestamp,value:100}],...more});
function run(bars,items) {
  const seeds=bars.map(()=>[]);
  for (const [i,s] of items) seeds[i].push(s);
  return screenStructures(bars,seeds);
}
const warm=()=>Array.from({length:24},(_,i)=>bar(i));
const candleCross=(i,volume)=>bar(i,102,{open:100,low:99.6,high:102.4,volume});

test('a lone breakout, missing volume and the breakout candle itself never count as a second observation',()=>{
  const bars=warm(), signal=seed(23), items=[[23,signal],[23,{...signal,rule:'divergence'}]];
  bars.push(candleCross(24,null),bar(25,102.5));
  let s=run(bars,items);
  assert.equal(s.counts.candidates,1);assert.equal(s.confirmed.length,0);assert.equal(s.waiting[0].crossAt,bars[24].timestamp);
  bars.push(bar(26,102.4,{low:100.95}));
  s=run(bars,items);const e=s.confirmed[0];
  assert.equal(e.supportKind,'retest');assert.equal(e.confirmedAt,bars[26].timestamp);assert.equal(e.prior.reason,'few');
  assert.deepEqual(screenSelection(s,'validated',true).current,[]);
  assert.equal(screenSelection(s,'confirmed',false).current.length,1);
  assert.equal(screenSelection(s,'confirmed',true,true).current.length,0);
  const overlays=[];
  drawStudy({removeOverlay:()=>{overlays.length=0;},createOverlay:m=>overlays.push(m)},{screening:s,methods:[]},'confirmed');
  assert.ok(overlays.every(m=>m.id.startsWith('agent-study-screen-')));
  assert.ok(overlays.some(m=>m.extendData.mark.points[0].text==='上行确认'));
  const withoutVolume=bars.slice(0,25).map((b,i)=>({...b,volume:i===24?500:i%3===0?50:null}));
  assert.equal(run(withoutVolume,[[23,signal]]).confirmed.length,0);
});

test('risk comes first on an ambiguous candle, a failed close cancels a retest, and expired or revised setups stay inspectable',()=>{
  const items=[[23,seed(23)]], a=warm();
  a.push({...candleCross(24,300),low:94});
  assert.equal(run(a,items).rejected[0].status,'broken');assert.equal(run(a,items).confirmed.length,0);
  const b=warm();b.push(candleCross(24,100),bar(25,100.2),bar(26,103,{low:100.9}));
  assert.equal(run(b,items).rejected[0].status,'failedBreak');
  const c=warm();for (let i=24;i<52;i++) c.push(bar(i));
  assert.equal(run(c,items).rejected[0].status,'expired');
  assert.equal(run(c,[...items,[25,seed(25,{trigger:103})]]).counts.replaced,1);
});

test('opposing confirmations on the same bar are withheld, and opposite still-live structures suppress the current view',()=>{
  const bars=warm();bars.push(bar(24,104,{volume:100}),bar(25,104),bar(26,102,{low:100.9,high:104.2,volume:350}));
  const down=seed(25,{rule:'neck',side:-1,trigger:103,risk:108});
  const s=run(bars,[[23,seed(23)],[25,down]]);
  assert.equal(s.counts.conflict,2);assert.equal(s.confirmed.length,0);
  bars[24].volume=350;const both=run(bars,[[23,seed(23)],[25,down]]);
  assert.equal(both.confirmed.length,2);assert.equal(both.conflict,true);assert.equal(screenSelection(both,'confirmed',true).current.length,0);
});

test('chronological validation compares the costed baseline, requires matured non-overlapping observations and retains later failures',()=>{
  const bars=warm(),items=[],qualifications=[];
  function scenario(withVolume,hitStop) {
    const start=bars.length;
    bars.push(bar(start));items.push([start,seed(start)]);
    bars.push(candleCross(start+1,withVolume?320:80));
    if (withVolume) qualifications.push(start+1);
    for (let j=1;j<=12;j++) {
      if (hitStop && j===2) bars.push(bar(bars.length,94,{open:94.5,low:93.8,high:95}));
      else bars.push(bar(bars.length,102+j*.4,{open:102+(j-1)*.4}));
    }
  }
  for (let j=0;j<12;j++) {scenario(true,false);scenario(false,true);}
  scenario(true,true);
  const signal=qualifications.at(-1), prefix=run(bars.slice(0,signal+1),items), full=run(bars,items);
  assert.equal(prefix.counts.passed,1);assert.equal(full.counts.passed,1);
  const live=screenSelection(prefix,'validated',false).current[0];const old=screenSelection(full,'validated',true).past[0];
  assert.equal(live.status,'tracking');assert.equal(old.status,'invalidated');assert.equal(old.invalidPrice,94.5);
  assert.deepEqual(live.prior,old.prior);assert.equal(live.prior.checked.count,12);assert.equal(live.prior.base.count,24);
  assert.ok(live.prior.checked.first>0 && live.prior.checked.recent>0 && live.prior.checked.mean>live.prior.base.mean);
  assert.equal(screenSelection(full,'validated',false).past.length,0);
  const invalid=screenMarks(old).find(m=>m.points[0].text==='结构失效');
  assert.deepEqual(invalid.points[0],{timestamp:bars[signal+2].timestamp,value:94.5,text:'结构失效'});
  const reference=full.rules.find(r=>r.rule==='continuation' && r.side===1);
  assert.equal(reference.checked.losses,1);assert.equal(reference.checked.stops,1);
  assert.equal(reference.forward.count,1);assert.equal(reference.forward.losses,1);assert.ok(old.forward.net<0);assert.equal(live.forward,null);
  assert.equal(full.rules.find(r=>r.rule==='continuation' && r.side===-1).checked.count,0);
  // 连续信号每两根出现一次，同一规则的 12 根观察窗口分别去重。
  const crowded=warm(), crowdSeeds=[];
  for (let i=24;i<74;i+=2) {crowded.push(bar(i),candleCross(i+1,350));crowdSeeds.push([i,seed(i)]);}
  const crowd=run(crowded,crowdSeeds).rules.find(r=>r.rule==='continuation' && r.side===1);
  assert.equal(crowd.base.count,4);assert.equal(crowd.checked.count,4);
});

test('forward observations fill on next open, account for both sides of costs and adverse gaps, and wait for all twelve bars',()=>{
  const bars=Array.from({length:15},(_,i)=>bar(i));
  for (const side of [1,-1]) {
    const risk=100-side*5;
    const flat=screenTrial(bars,1,side,risk);
    assert.ok(flat.net<-.29 && flat.net>-.31);assert.equal(flat.stopped,false);
    const data=bars.map(b=>({...b}));
    data[2]=bar(2,100);data[3]=bar(3,100-side*10);
    const gap=screenTrial(data,1,side,risk);assert.equal(gap.stopped,true);assert.ok(gap.net< -10);
    data[2]=bar(2,100-side*8);assert.deepEqual(screenTrial(data,1,side,risk),{cancelled:true});
    assert.equal(screenTrial(bars.slice(0,13),1,side,risk),null);
  }
});

test('containment, replacement, and eligibility are prefix-invariant at their first observable timestamps',()=>{
  const bars=Array.from({length:610},(_,i)=>bar(i,100+4.5*Math.sin(i*.41)+1.1*Math.sin(i*.04)+.009*i,{volume:100+(i%7===0?280:0)}));
  for (let i=10;i<bars.length;i+=17) {
    const prev=bars[i-1];bars[i]={...bars[i],open:prev.close,close:prev.close,high:prev.close+.15,low:prev.close-.15};
  }
  const known=sample=>{const events=[];chanPivots(sample,(at,p)=>events.push([at,p.slice(-4).map(({value,timestamp})=>[value,timestamp])]));return events;};
  const observe=e=>({id:e.id,when:e.confirmedAt,know:e.observedAt,side:e.side,trigger:e.trigger,risk:e.risk,prior:e.prior});
  const full=screenStructures(bars), pivots=known(bars);
  assert.ok(pivots.length>35 && full.confirmed.length>0);
  for (const cut of [56,127,213,355,501]) {
    const part=bars.slice(0,cut);
    assert.deepEqual(known(part),pivots.filter(([i])=>i<cut));
    assert.deepEqual(screenStructures(part).confirmed.map(observe),full.confirmed.filter(e=>e.confirmedAt<=part.at(-1).timestamp).map(observe));
  }
});
