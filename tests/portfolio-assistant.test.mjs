import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { portfolioTarget, forwardPortfolio, createPortfolioBridge } from '../server/portfolio-assistant.mjs';
import { portfolioSymbol } from '../src/portfolio-assistant.js';

test('portfolio symbol distinguishes Binance futures from spot and unrelated exchanges',()=>{
  assert.deepEqual(portfolioSymbol('BINANCE:BTCUSDT'),{symbol:'BTCUSDT',market:'futures'});
  assert.deepEqual(portfolioSymbol('BTCUSDT'),{symbol:'BTCUSDT',market:'spot'});
  assert.deepEqual(portfolioSymbol('BINANCE:BTCUSDT_260925'),{symbol:'BTCUSDT_260925',market:'futures'});
  assert.equal(portfolioSymbol('LONGPORT:AAPL'),null);
  assert.equal(portfolioSymbol('OKX:BTC-USDT-SWAP'),null);
  assert.equal(portfolioSymbol('PYTH:XAUUSD'),null);
});

test('portfolio bridge cannot forward arbitrary URLs, paths, credentials, or operations',()=>{
  const target=portfolioTarget('chart',new URLSearchParams({acct:'main',symbol:'BTCUSDT',url:'https://invalid.example',api_key:'TEST_ONLY_NOT_A_KEY'}));
  assert.equal(target.origin,'http://127.0.0.1:8791');
  assert.equal(target.pathname,'/api/assistant/chart');
  assert.equal(target.searchParams.has('api_key'),false);
  assert.throws(()=>portfolioTarget('../live'));
  assert.throws(()=>portfolioTarget('http://invalid.example'));
});

test('portfolio bridge handles offline dashboard without pretending it has positions',async()=>{
  const request=()=>{const req=new EventEmitter();req.setTimeout=()=>{};req.end=()=>queueMicrotask(()=>req.emit('error',new Error('offline')));return req;};
  const result=await forwardPortfolio('chart',{request});
  assert.equal(result.status,503);assert.match(result.body.error,/8791/);assert.equal(result.body.positions,undefined);
});

test('chart-only jobs use the exact display code and keep account snapshots out of the result',async()=>{
  const params=new URLSearchParams({acct:'lead',symbol:'NASDAQ:AAPL',chart_only:'1'});
  const call=async(_path,opts)=>{
    assert.equal(portfolioTarget('chart',opts.params).searchParams.get('chart_only'),'1');
    return {status:200,body:{ok:true,acct:'lead',symbol:'NASDAQ:AAPL',chart_only:true,jobs:[{id:'chart'}],
      model:{},held_symbols:['private'],positions:[{symbol:'private'}]}};
  };
  const bridge=createPortfolioBridge({forward:call});
  const result=await bridge('chart',{params});
  assert.equal(result.status,200);
  assert.deepEqual([result.body.jobs,result.body.held_symbols,result.body.positions],[[{id:'chart'}],[],[]]);
  params.set('symbol','NASDAQ:MSFT');
  assert.equal((await bridge('chart',{params})).status,502);
  params.delete('chart_only');
  assert.equal((await bridge('chart',{params})).status,400);
});

test('portfolio questions preserve account, symbol and idempotency and omit origin credentials',async()=>{
  let received;
  const request=(url,options,callback)=>{const req=new EventEmitter();req.setTimeout=()=>{};req.end=data=>{
    received={url,options,data:JSON.parse(data)};const res=new EventEmitter();res.statusCode=202;callback(res);
    queueMicrotask(()=>{res.emit('data',Buffer.from(JSON.stringify({ok:true,acct:'lead',job_id:'fixture'})));res.emit('end');});};return req;};
  const result=await forwardPortfolio('chat',{method:'POST',value:{acct:'lead',chart_symbol:'HYPEUSDT',question:'分析风险',request_id:'fixture-id'},request});
  assert.equal(result.status,202);assert.equal(received.data.acct,'lead');assert.equal(received.data.chart_symbol,'HYPEUSDT');
  assert.equal(received.options.headers.Authorization,undefined);assert.equal(received.options.headers.Cookie,undefined);
});

const chartArgs=(acct,symbol='BTCUSDT')=>({params:new URLSearchParams({acct,symbol})});
const chartReply=(acct,symbol,sample,fields={})=>({status:200,body:{ok:true,acct,symbol,snapshot_ms:sample,
  snapshot_state:'live',positions:[],held_symbols:[],jobs:[],model:{status:'账户受限'},...fields}});

test('bridge isolates accounts and symbols during an outage, then returns to live reads',async()=>{
  let time=900000, calls=0, offline=false;
  const bridge=createPortfolioBridge({now:()=>time,forward:async(path,{params})=>{
    calls++;if(offline)return {status:503,body:{error:'offline'}};
    return chartReply(params.get('acct'),params.get('symbol'),time);
  }});
  const args=chartArgs('main');
  const live=await bridge('chart',args);
  assert.equal(live.body.bridge.state,'live');assert.equal(live.body.model.status,'账户受限');
  offline=true;time+=5000;
  const cached=await bridge('chart',args);
  assert.equal(cached.status,200);assert.equal(cached.body.bridge.state,'cached');
  assert.equal(cached.body.snapshot_ms,900000);assert.equal(cached.body.bridge.receivedAt,900000);
  assert.equal((await bridge('chart',args)).body.bridge.state,'cached');assert.equal(calls,2);
  for(const other of [chartArgs('lead'),chartArgs('main','ETHUSDT')]){
    const missing=await bridge('chart',other);
    assert.equal(missing.status,503);assert.equal(missing.body.bridge.state,'unavailable');assert.equal(missing.body.positions,undefined);
  }
  offline=false;time+=1001;
  const recovered=await bridge('chart',args);
  assert.equal(recovered.body.snapshot_ms,time);assert.equal(recovered.body.bridge.state,'live');
});

test('concurrent reads coalesce; chat writes are forwarded once without retry or cache',async()=>{
  let release, reads=0,writes=0;
  const bridge=createPortfolioBridge({forward:(path,{params})=>{
    if(path==='chat'){writes++;return {status:503,body:{error:'offline'}};}
    reads++;return new Promise(resolve=>{release=()=>resolve(chartReply(params.get('acct'),params.get('symbol'),Date.now()));});
  }});
  const a=bridge('chart',chartArgs('main')),b=bridge('chart',chartArgs('main'));release();
  assert.deepEqual(await a,await b);assert.equal(reads,1);
  const result=await bridge('chat',{method:'POST',value:{request_id:'test-only'}});
  assert.equal(result.status,503);assert.equal(writes,1);
});

test('expired, denied and absent snapshots cannot reappear as fallback positions',async()=>{
  let time=5000000, response=chartReply('main','BTCUSDT',time);
  const bridge=createPortfolioBridge({now:()=>time,forward:async()=>response});
  const args=chartArgs('main');await bridge('chart',args);time+=600001;
  response={status:503,body:{error:'offline'}};
  assert.equal((await bridge('chart',args)).body.positions,undefined);
  time+=2000;response=chartReply('main','BTCUSDT',time);
  await bridge('chart',args);response={status:403,body:{error:'denied'}};
  assert.equal((await bridge('chart',args)).status,403);
  response={status:503,body:{error:'offline'}};
  assert.equal((await bridge('chart',args)).body.positions,undefined);
  const lead=chartArgs('lead');response=chartReply('lead','BTCUSDT',null,{snapshot_state:'unavailable'});
  const unknown=await bridge('chart',lead);assert.equal(unknown.body.snapshot_state,'unavailable');
  response={status:503,body:{error:'offline'}};assert.equal((await bridge('chart',lead)).body.positions,undefined);
});

test('unexpected schema or account stays unavailable and upstream cooldown is respected',async()=>{
  let time=900000, calls=0;
  const bridge=createPortfolioBridge({now:()=>time,forward:async()=>{
    calls++;if(calls===1)return chartReply('lead','BTCUSDT',time);
    return {status:429,body:{},retryAfterMs:90000};
  }});
  const args=chartArgs('main'),invalid=await bridge('chart',args);
  assert.equal(invalid.status,502);assert.equal(invalid.body.acct,undefined);
  time+=1001;const limited=await bridge('chart',args);assert.equal(limited.body.bridge.retryAfterMs,90000);
  time+=89000;await bridge('chart',args);assert.equal(calls,2);
});

test('confirmed disk sample survives sequential outages and expires by position time, not by last retrieval',async()=>{
  let time=2_000_000;
  const stamp=time-570_000;
  let response=chartReply('main','BTCUSDT',time,{snapshot_state:'stale',snapshot_source:'disk',positions_ms:stamp,positions:[{symbol:'BTCUSDT'}]});
  const bridge=createPortfolioBridge({now:()=>time,forward:async()=>response}),args=chartArgs('main');
  const disk=await bridge('chart',args);
  assert.equal(disk.body.snapshot_state,'stale');
  response={status:503,body:{}};
  const first=await bridge('chart',args);
  assert.equal(first.body.bridge.state,'cached');assert.equal(first.body.positions_ms,stamp);
  time+=1001;
  const second=await bridge('chart',args);
  assert.equal(second.body.bridge.state,'cached');assert.equal(second.body.positions_ms,stamp);
  time=stamp+600000;
  const expired=await bridge('chart',args);
  assert.equal(expired.status,503);assert.equal(expired.body.positions,undefined);
});

test('older live reply cannot rewind the usable position snapshot or extend its lifetime',async()=>{
  let time=5_000_000;
  const stamp=time-1000;
  let response=chartReply('main','BTCUSDT',time,{positions_ms:stamp,positions:[{symbol:'BTCUSDT'}]});
  const bridge=createPortfolioBridge({now:()=>time,forward:async()=>response}),args=chartArgs('main');
  await bridge('chart',args);
  time+=3000;response=chartReply('main','BTCUSDT',time,{positions_ms:stamp-1000,positions:[],jobs:[{id:'new-reply'}]});
  const kept=await bridge('chart',args);
  assert.equal(kept.body.bridge.state,'cached');assert.equal(kept.body.positions_ms,stamp);
  assert.equal(kept.body.positions.length,1);assert.equal(kept.body.jobs[0].id,'new-reply');
  response={status:503,body:{}};
  const offline=await bridge('chart',args);
  assert.equal(offline.body.positions_ms,stamp);assert.equal(offline.body.jobs[0].id,'new-reply');
  time=stamp+600000;assert.equal((await bridge('chart',args)).body.positions,undefined);
});

test('unknown positions, invalid source timestamps, and legacy futures errors are never retained as fallback',async()=>{
  const time=8_000_000,args=chartArgs('main');
  for(const extra of [
    {positions_ms:null},{positions_ms:time+5001},{positions_ms:time-600001},
    {positions_available:false},{snapshot_state:'unavailable'},{snapshot_state:'restricted'},
    {snapshot_state:undefined,snapshot_errors:['期货持仓不可用']},{snapshot_state:undefined,snapshot_errors:['HTTP 401']},
  ]){
    let response=chartReply('main','BTCUSDT',time,extra);
    const bridge=createPortfolioBridge({now:()=>time,forward:async()=>response});
    await bridge('chart',args);response={status:503,body:{}};
    const offline=await bridge('chart',args);
    assert.equal(offline.body.bridge.state,'unavailable');assert.equal(offline.body.positions,undefined);
  }
});

test('dropped dashboard TCP response falls back to the last sample and recovers on the next permitted read',async()=>{
  let time=Date.now(),drop=false;
  const server=http.createServer((req,res)=>{
    if(drop){req.socket.destroy();return;}
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify(chartReply('main','BTCUSDT',time).body));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const request=(url,options,callback)=>{
      const target=new URL(url);target.port=String(server.address().port);
      return http.request(target,options,callback);
    };
    const bridge=createPortfolioBridge({now:()=>time,forward:(path,options)=>forwardPortfolio(path,{...options,request})});
    const args=chartArgs('main');
    const first=await bridge('chart',args);assert.equal(first.body.bridge.state,'live');
    drop=true;time+=5000;
    const interrupted=await bridge('chart',args);
    assert.equal(interrupted.body.bridge.state,'cached');
    assert.equal(interrupted.body.snapshot_ms,first.body.snapshot_ms);
    drop=false;time+=interrupted.body.bridge.retryAfterMs+1;
    const restored=await bridge('chart',args);
    assert.equal(restored.body.bridge.state,'live');assert.equal(restored.body.snapshot_ms,time);
  } finally { await new Promise(resolve=>server.close(resolve)); }
});
