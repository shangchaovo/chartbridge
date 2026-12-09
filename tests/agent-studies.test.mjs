import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentStudies, studyBars, studyContext } from '../server/agent-studies.mjs';
import { studyEvidence } from '../server/technical-structures.mjs';
import { SharedCharts } from '../server/shared-charts.mjs';
import { MAGPIE_BASE, agentCompletion, mergeAgentConfig, publicAgentStatus } from '../server/agent-mark.mjs';
import { drawStudy, drawPortfolioOverlay, drawDecisionLevels, clearDecisionLevels, avoidLabelCollisions, registerAgentStudyOverlay, PORTFOLIO_TA_GROUP, DECISION_LEVELS_GROUP } from '../src/agent-studies.js';
import { captureStudyWindow, studyScope } from '../src/agent-study-range.js';

const candle=(value,i)=>({timestamp:60_000*(i+1),high:value+0.3,low:value-0.3,open:value,close:value,volume:100,closed:true});
function turns(values) {
  const bars=[];
  values.slice(1).forEach((to,i)=>{
    const from=values[i];
    for (let step=0;step<6;step++) bars.push(candle(from+(to-from)*step/6,bars.length));
  });
  bars.push(candle(values.at(-1),bars.length));
  return bars;
}
const study=(bars,id)=>studyEvidence(bars).find(method=>method.id===id);
const config={baseUrl:MAGPIE_BASE,model:'auto/deepseek-v4.1-flash',apiKey:''};
const methodIds=['chan','wyckoff','wave','levels','dow','fib','double','regression','profile'];
const summary=JSON.stringify(Object.fromEntries(methodIds.map(id=>[id,'等待收盘后复核。'])));

test('Magpie permits a direct loopback call and scopes saved credentials to their configured endpoint',async()=>{
  const env={OPENAI_API_KEY:'other-provider'};
  const magpie=mergeAgentConfig(config,{},env);
  assert.equal(magpie.apiKey,'');
  assert.deepEqual(mergeAgentConfig(config,{},{OPENAI_BASE_URL:'https://another.example/v1',OPENAI_API_KEY:'foreign',OPENAI_MODEL:'foreign'}),config);
  assert.equal(mergeAgentConfig({apiKey:'legacy'},{},{OPENAI_BASE_URL:'https://another.example/v1'}).apiKey,'');
  assert.equal(publicAgentStatus(magpie).configured,true);
  for (const baseUrl of ['http://127.0.0.2:3425/v1','http://127.0.0.1:3425/prefix','http://example.org:3425/v1','http://127.0.0.1:3425/v1?token=abc']) {
    assert.equal(publicAgentStatus({...config,baseUrl}).configured,false);
  }
  const saved={...config,apiKey:'local-only'};
  assert.equal(mergeAgentConfig(saved,{baseUrl:'https://other.example/v1'},{}).apiKey,'');
  assert.equal(mergeAgentConfig(saved,{baseUrl:MAGPIE_BASE+'/chat/completions'},{}).apiKey,'local-only');
  await agentCompletion(magpie,[],async(url,options)=>{
    assert.equal(url.href,MAGPIE_BASE+'/chat/completions');
    assert.equal(options.headers.Authorization,undefined);
    assert.equal(options.redirect,'error');
    return Response.json({model:'served-model',choices:[{message:{content:summary}}]});
  });
});

test('sample uses valid historical bars, excludes unconfirmed/future closes and normalizes chart context',()=>{
  const a=candle(10,0), b=candle(11,1), c=candle(12,2);
  const old={...a,closed:undefined},tail={...c,closed:undefined};
  const got=studyBars([b,old,{...a,high:1},b,{...candle(13,7),closed:true},tail,{...a,timestamp:40,closeTime:999_999}],c.timestamp+100);
  assert.deepEqual(got,[old,b]);
  assert.deepEqual(studyBars([{...tail,closeTime:c.timestamp+50}],c.timestamp+100).map(b=>b.timestamp),[c.timestamp]);
  assert.deepEqual(studyBars([{...tail,closeTime:c.timestamp-1}],c.timestamp+100),[]);
  assert.deepEqual(studyContext({symbol:'btcUsdt',interval:'1w'}),{symbol:'BTCUSDT',interval:'1w'});
  assert.throws(()=>studyContext({symbol:'BTCUSDT',interval:'2h'}));
});

test('Chan strokes anchor to original extremes, separate independent fractals and bound the last three-stroke overlap',()=>{
  const bars=turns([105,100,112,106,128,118,136,120]);
  bars.splice(9,0,{...bars[8],timestamp:bars[8].timestamp+100,high:bars[8].high-0.1,low:bars[8].low+0.1});
  const chan=study(bars,'chan'),path=chan.marks.find(m=>m.kind==='path'),zone=chan.marks.find(m=>m.kind==='zone');
  assert.ok(path.points.length>=5);
  for (const p of path.points) {
    const bar=bars.find(b=>b.timestamp===p.timestamp);
    assert.equal(p.value,p.text==='顶'?bar.high:bar.low);
  }
  const from=path.points.findIndex(p=>p.timestamp===zone.points[0].timestamp);
  const legs=path.points.slice(from,from+4).map(p=>p.value);
  assert.equal(zone.points[1].timestamp,path.points[from+3].timestamp);
  assert.equal(zone.points[0].value,Math.min(...legs.slice(1).map((p,i)=>Math.max(legs[i],p))));
  assert.equal(zone.points[1].value,Math.max(...legs.slice(1).map((p,i)=>Math.min(legs[i],p))));
  assert.equal(study(Array.from({length:50},(_,i)=>candle(10,i)),'chan').marks.length,0);
});

test('ordinary impulse candidates work in both directions, reject overlap and shortest third, and qualify ABC after an impulse',()=>{
  const counts=values=>study(turns(values),'wave');
  const valid=[104,100,112,106,128,118,136,130];
  for (const values of [valid,valid.map(v=>250-v)]) {
    const s=counts(values);
    assert.equal(s.state,'五浪候选');
    assert.deepEqual(s.marks[0].points.map(p=>p.text),['0','1','2','3','4','5']);
  }
  assert.equal(counts([104,100,112,106,128,109,136,130]).state,'浪序待定');
  assert.equal(counts([104,100,120,110,127,122,150,140]).state,'浪序待定');
  const abc=counts([104,100,112,106,128,118,136,125,132,117,123]);
  assert.deepEqual(abc.marks[0].points.slice(-3).map(p=>p.text),['A','B','C']);
});

test('Wyckoff events use a pre-established range, one-sided breaches and actual comparable volume',()=>{
  const base=Array.from({length:48},(_,i)=>candle(100+4*Math.sin(Math.PI*i/4),i));
  const tail=Array.from({length:10},(_,i)=>candle(100,i+48));
  const spring={...tail.at(-1),low:94,volume:200};
  const result=study([...base,...tail.slice(0,-1),spring],'wyckoff');
  assert.equal(result.state,'Spring 候选');assert.match(result.evidence,/2.00 倍/);
  assert.equal(result.marks.at(-1).points[0].timestamp,spring.timestamp);
  assert.equal(study([...base,...tail.slice(0,-1),{...spring,high:107}],'wyckoff').state,'交易区间');
  const ut=study([...base,...tail.slice(0,-1),{...tail.at(-1),high:107,volume:null}],'wyckoff');
  assert.equal(ut.state,'UT 候选');assert.match(ut.evidence,/缺少可比较/);
  assert.equal(study(Array.from({length:60},(_,i)=>candle(10+i,i)),'wyckoff').marks.length,0);
});

test('the host coalesces duplicate requests, stores per-period studies, and retains the last success on model or history failure',async t=>{
  const charts=new SharedCharts(':memory:');t.after(()=>charts.close());
  let calls=0, content=summary, bars=turns([104,100,112,106,128,118,136,130]), meta={cache:'stale',provider:'fixture'};
  const service=new AgentStudies({charts,candles:async params=>{
    assert.equal(params.get('limit'),'181');return {candles:bars,meta};
  },complete:async()=>{calls++;return {content,model:'returned-model'};}});
  const c={symbol:'BTCUSDT',interval:'15m'};
  const saved=[];
  charts.on('agent-study',event=>saved.push(event));
  const first=service.run(c,config),second=service.run(c,config);assert.equal(first,second);
  const report=await first;
  assert.equal(calls,1);assert.deepEqual(report.methods.map(m=>m.id),methodIds);assert.equal(report.sample.cache,'stale');assert.equal(report.model,'returned-model');
  assert.equal(charts.agentStudy('BTCUSDT','1h'),null);
  assert.deepEqual(charts.agentStudy('BTCUSDT','15m'),report);assert.equal(saved.length,1);
  const stale={...report,sample:{...report.sample,to:report.sample.to-1}};
  assert.deepEqual(charts.saveAgentStudy(stale),report);assert.equal(saved.length,1);
  content='{"chan":"截断"}';await assert.rejects(service.run(c,config),/讲解格式/);
  meta={historyGap:true,gapCount:1};bars=[...bars,{...bars.at(-1),timestamp:bars.at(-1).timestamp+1_800_000}];
  await assert.rejects(service.run(c,config),/连续样本不足/);
  assert.deepEqual(charts.agentStudy(c.symbol,c.interval),report);assert.equal(saved.length,1);
});

test('a captured viewport uses inclusive closed candle timestamps and a selectable validated lookback',()=>{
  const rows=Array.from({length:30},(_,i)=>candle(i+10,i)), ctx={symbol:'BTCUSDT',interval:'1m'};
  const chart={getDataList:()=>rows,getVisibleRange:()=>({from:3,to:24})};
  const range=captureStudyWindow(chart,rows[22].timestamp);
  assert.deepEqual(range,{lookback:20,from:rows[3].timestamp,to:rows[22].timestamp});
  assert.deepEqual(studyContext({...ctx,...Object.fromEntries(new URLSearchParams(range))}),{...ctx,...range});
  chart.getVisibleRange=()=>({from:29,to:50});
  assert.equal(captureStudyWindow(chart,rows.at(-1).timestamp),null);
  assert.equal(studyScope(),studyScope({lookback:180}));
  for (const fields of [{lookback:11},{lookback:5001},{lookback:'45.1'},{lookback:[18]},{lookback:60,from:1},{from:1,to:2},{lookback:12,from:22,to:22},{lookback:12,from:1,to:Date.now()+360000}]) {
    assert.throws(()=>studyContext({...ctx,...fields}),{status:400});
  }
});

test('directional swings anchor the Dow and Fibonacci diagrams to observed extremes',()=>{
  for (const [values,up] of [[[104,100,112,106,128,118,136,130],true],[[146,150,138,144,122,132,114,120],false]]) {
    const bars=turns(values), dow=study(bars,'dow'), fib=study(bars,'fib');
    assert.equal(dow.state,up?'高低点抬高':'高低点下移');
    assert.equal(fib.state,up?'上涨段回撤':'下跌段回撤');
    const [a,b]=fib.marks[0].points;
    fib.marks.slice(1).forEach((line,i)=>{
      assert.equal(line.points[0].timestamp,b.timestamp);
      assert.equal(line.points[1].timestamp,bars.at(-1).timestamp);
      assert.equal(line.points[0].value,b.value+(a.value-b.value)*[0.382,0.5,0.618][i]);
    });
  }
});

test('both double patterns distinguish a pending neckline from a later closing confirmation and invalidation',()=>{
  for (const transform of [v=>v,v=>220-v]) {
    const pattern=values=>study(turns(values.map(transform)),'double');
    const start=[100,90,113,102,112];
    const pending=pattern([...start,106]);
    assert.match(pending.state,/等待颈线/);assert.equal(pending.marks.length,2);
    const confirmed=pattern([...start,98]);
    assert.match(confirmed.state,/收盘确认/);
    assert.ok(confirmed.marks.at(-1).points[0].timestamp>confirmed.marks[0].points[2].timestamp);
    assert.match(pattern([...start,106,117]).state,/候选失效/);
    assert.match(pattern([...start,98,117]).state,/确认后失效/);
  }
  assert.equal(study(turns([100,90,113,102,125,106]),'double').marks.length,0);
});

test('the full-range regression and estimated volume profile handle perfect lines, flat prices and missing volume',()=>{
  const bars=Array.from({length:120},(_,i)=>candle(20+i/2,i));
  const reg=study(bars,'regression');
  assert.equal(reg.marks.length,1);assert.equal(reg.marks[0].points[0].value,20);assert.equal(reg.marks[0].points[1].value,79.5);
  const profile=study(bars.map((b,i)=>i%2?b:{...b,volume:null}),'profile');
  assert.match(profile.evidence,/60\/120/);assert.equal(profile.marks[0].points[0].timestamp,bars[0].timestamp);
  assert.ok(profile.marks[0].points[0].value>=profile.marks[1].points[0].value && profile.marks[0].points[1].value<=profile.marks[1].points[0].value);
  assert.equal(study(bars.map(b=>({...b,volume:0})),'profile').marks.length,0);
  const single=study(bars.map(b=>({...b,open:10,high:10,low:10,close:10})),'profile');
  assert.equal(single.state,'单一成交价');assert.equal(single.marks[0].points[0].value,10);
});

test('historical strokes cover the earlier sample continuously and history / layer selections affect only drawings',()=>{
  const bars=Array.from({length:1510},(_,i)=>candle(100+5*Math.sin(i*.28)+i*.003,i));
  const methods=studyEvidence(bars), chan=methods[0], parts=chan.history, created=[];
  const path=m=>m.marks.find(mark=>mark.kind==='path').points;
  assert.ok(parts.length>2 && parts[0].from<bars[30].timestamp);
  assert.equal(path(parts.at(-1)).at(-1).timestamp,path(chan)[0].timestamp);
  for (let i=1;i<parts.length;i++) assert.equal(parts[i-1].to,parts[i].from);
  for (const method of methods) for (const part of method.history||[]) for (const mark of part.marks) {
    assert.ok(mark.points.every(p=>p.timestamp>=part.from && p.timestamp<=part.to && Number.isFinite(p.value)));
  }
  const chart={removeOverlay:()=>{created.length=0;},createOverlay:item=>created.push(item)};
  drawStudy(chart,{methods},new Set(['chan','fib']),true);
  assert.ok(created.some(x=>x.id.startsWith('agent-study-chan-past-')));
  assert.ok(created.every(x=>/agent-study-(?:chan|fib)-/.test(x.id)));
  drawStudy(chart,{methods},'chan',false);
  assert.equal(created.length,chan.marks.length);assert.ok(created.every(x=>!x.extendData.historical));
});

test('wide and historical ranges use advancing exclusive pages, isolate an as-of window and store concurrent scopes independently',async t=>{
  const charts=new SharedCharts(':memory:');t.after(()=>charts.close());
  const rows=Array.from({length:6000},(_,i)=>candle(100+Math.sin(i*.25)*4,i));
  rows.at(-1).closed=false;
  const calls=[], analyzed=[];
  const service=new AgentStudies({charts,candles:async q=>{
    const before=Number(q.get('before'))||Infinity, n=Number(q.get('limit'));
    calls.push([before,n]);return {candles:rows.filter(b=>b.timestamp<before).slice(-Math.min(800,n)),meta:{exhausted:false,provider:'fixture'}};
  },complete:async(_,messages)=>{
    const data=JSON.parse(messages[1].content);analyzed.push(data);
    assert.ok(data.recent.every(b=>b[0]<=data.sample.to));return {content:summary,model:'fixture'};
  }});
  const ctx={symbol:'BTCUSDT',interval:'1m'}, view={lookback:75,from:rows[650].timestamp,to:rows[724].timestamp};
  const [wide,historical]=await Promise.all([service.run({...ctx,lookback:5000},config),service.run({...ctx,...view},config)]);
  assert.equal(wide.sample.bars,5000);assert.equal(wide.sample.from,rows[999].timestamp);assert.equal(wide.sample.to,rows[5998].timestamp);
  assert.equal(historical.sample.bars,75);assert.equal(historical.sample.from,view.from);assert.equal(historical.sample.to,view.to);
  assert.ok(analyzed.every(x=>x.evidence.length===9));assert.ok(calls.length>3 && calls.every(c=>c[1]<=5000));
  assert.deepEqual(charts.agentStudyWindows(ctx.symbol,ctx.interval),[view]);
  assert.deepEqual(charts.agentStudy(ctx.symbol,ctx.interval,view),historical);
  assert.deepEqual(charts.agentStudy(ctx.symbol,ctx.interval,{lookback:5000}),wide);
  assert.equal(charts.agentStudy(ctx.symbol,ctx.interval),null);
});

test('a pre-range database keeps its original 180-bar report through migration and restart',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'chartbridge-agent-range-')), file=join(dir,'charts.db');
  const old={symbol:'BTCUSDT',interval:'1m',sample:{to:12},computedAt:17,methods:[]};
  const initial=new DatabaseSync(file);
  initial.exec('CREATE TABLE agent_studies(symbol TEXT,interval TEXT,sample_end INTEGER,report TEXT,PRIMARY KEY(symbol,interval))');
  initial.prepare('INSERT INTO agent_studies VALUES(?,?,?,?)').run(old.symbol,old.interval,12,JSON.stringify(old));
  initial.close();
  try {
    const first=new SharedCharts(file);
    try {
      assert.deepEqual(first.agentStudy('BTCUSDT','1m',{lookback:180}),old);
      first.saveAgentStudy({...old,range:{lookback:720}});first.saveAgentStudy({...old,computedAt:18});
    } finally {first.close();}
    const again=new SharedCharts(file);
    try {
      assert.equal(again.agentStudy('BTCUSDT','1m').computedAt,18);
      assert.equal(again.agentStudy('BTCUSDT','1m',{lookback:720}).range.lookback,720);
    } finally {again.close();}
  } finally {await unlink(file);await rmdir(dir);}
});

test('chart switches remove only the analysis layer, and figure anchors retain their exact times and prices',()=>{
  const bars=turns([104,100,112,106,128,118,136,130]);
  const methods=studyEvidence(bars),created=[];
  const chart={removeOverlay:filter=>assert.deepEqual(filter,{groupId:'agent-studies'}),createOverlay:item=>created.push(item)};
  drawStudy(chart,{methods},'wave');
  assert.equal(created.length,1);assert.equal(created[0].groupId,'agent-studies');
  assert.equal(created[0].points.length,6);assert.ok(created[0].points.every(p=>bars.some(b=>b.timestamp===p.timestamp)));
  let template;
  registerAgentStudyOverlay(t=>{template=t;});
  const figures=template.createPointFigures({overlay:created[0],coordinates:created[0].points.map((p,i)=>({x:i*20,y:150-p.value}))});
  assert.equal(figures.filter(f=>f.type==='text').length,6);
  assert.ok(figures.every(f=>f.ignoreEvent));
  drawStudy(chart,null,'all');assert.equal(created.length,1);
});

test('avoidLabelCollisions nudges overlapping overlay tags apart vertically without dropping labels',()=>{
  const settled=avoidLabelCollisions([
    {x:120,y:100,width:60,height:16,below:false},
    {x:125,y:102,width:60,height:16,below:false},
    {x:122,y:100,width:60,height:16,below:false},
  ]);
  assert.equal(settled.length,3);
  for (let i=0;i<settled.length;i++) {
    for (let j=i+1;j<settled.length;j++) {
      assert.ok(Math.abs(settled[i].y-settled[j].y)>=16,'colliding labels must be separated vertically');
    }
  }
});

test('drawPortfolioOverlay and drawDecisionLevels use isolated overlay groups and support SMC & options levels',()=>{
  const removed=[], created=[];
  const chart={
    getDataList:()=>[{timestamp:1000,close:100},{timestamp:2000,close:102}],
    removeOverlay:filter=>removed.push(filter),
    createOverlay:item=>created.push(item),
  };
  const smcMarks=[
    {kind:'zone',layer:'smc',label:'看涨 OB',points:[{timestamp:1000,value:99},{timestamp:2000,value:100}]},
    {kind:'marker',layer:'smc',points:[{timestamp:2000,value:102,text:'BoS ↑'}]},
  ];
  const n1=drawPortfolioOverlay(chart,smcMarks,{layer:'smc',enabled:true});
  assert.equal(n1,2);
  assert.deepEqual(removed[0],{groupId:PORTFOLIO_TA_GROUP});
  assert.ok(created.every(o=>o.groupId===PORTFOLIO_TA_GROUP));
  assert.equal(created[0].extendData.color,'#34d399');

  const n2=drawDecisionLevels(chart,[
    {label:'Call Wall',price:110,role:'call_wall'},
    {label:'Put Wall',price:95,role:'put_wall'},
    {label:'GEX Flip',price:101,role:'gex_flip'},
  ],true);
  assert.equal(n2,3);
  const decisionOverlays=created.filter(o=>o.groupId===DECISION_LEVELS_GROUP);
  assert.equal(decisionOverlays.length,3);
  assert.equal(decisionOverlays[0].extendData.color,'#ef5350');
  assert.equal(decisionOverlays[1].extendData.color,'#26a69a');
  assert.equal(decisionOverlays[2].extendData.color,'#f59e0b');
  clearDecisionLevels(chart);
  assert.deepEqual(removed.at(-1),{groupId:DECISION_LEVELS_GROUP});
});
