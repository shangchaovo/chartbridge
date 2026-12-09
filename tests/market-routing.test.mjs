import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as pause} from 'node:timers/promises';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {allowedMarketRequest,chooseMarketResponse,routeScore,selectStableRoute} from '../server/market-routing.mjs';

test('rank by observed reliability, keep unused peers idle, and stop at exchange limits',async()=>{
  const state={samples:8,reliability:0.99,meanLatencyMs:350,checkedAt:10000};
  assert.ok(routeScore(state,false,10000)>routeScore({...state,reliability:0.5,meanLatencyMs:10},true,10000));
  const calls=[];
  const sample=async device=>{calls.push(device);return {valid:device==='mac',stamp:10,device};};
  assert.equal((await selectStableRoute(['win','mac','grok'],sample,()=>false)).device,'mac');
  assert.deepEqual(calls,['win','mac']);
  const blocked=await selectStableRoute(['mac','win'],async device=>{
    assert.equal(device,'mac');return {terminal:true,status:418};
  },()=>false);
  assert.equal(blocked.status,418);
  assert.equal(allowedMarketRequest('https://www.binance.com/fapi/v1/klines?signature=test'),false);
});
import {createMarketStandby} from '../server/market-standby.mjs';
import {CRYPTO_VENUE_CATALOG} from '../src/crypto-venues.js';

test('the device relay admits only public market GET paths and safe headers',()=>{
  assert.equal(allowedMarketRequest('https://api.bitget.com/api/v3/market/candles?symbol=BTCUSDT'),true);
  assert.equal(allowedMarketRequest('https://www.binance.com/fapi/v1/ticker/24hr?symbol=BTCUSDT'),true);
  for(const u of ['http://127.0.0.1:18765/api/access','https://real.example/api/v3/market/candles','https://api.bitget.com/api/v3/trade/order','https://name@api.bitget.com/api/v3/market/tickers']){
    assert.equal(allowedMarketRequest(u),false);
  }
  const u='https://api.kucoin.com/api/v1/market/candles';
  for(const opt of [{method:'POST'},{headers:{authorization:'private'}},{headers:{cookie:'private'}}])assert.equal(allowedMarketRequest(u,opt),false);
});

test('the actual peer worker answers heartbeats and rejects loopback and order URLs before making a request',t=>{
  const script=fileURLToPath(new URL('../scripts/market-peer.py',import.meta.url));
  const input=[{ping:true},{id:1,url:'http://127.0.0.1:18765/api/access'},{id:2,url:'https://api.bitget.com/api/v3/trade/order'}].map(x=>JSON.stringify(x)).join('\n')+'\n';
  let result;
  for(const executable of process.platform==='win32'?['python','python3']:['python3','python']){
    result=spawnSync(executable,['-I','-u',script],{input,encoding:'utf8',timeout:5000,windowsHide:true});
    if(result.error?.code!=='ENOENT')break;
  }
  if(result.error?.code==='ENOENT')return t.skip('Python is optional on the chart host.');
  assert.equal(result.status,0,result.stderr||result.error?.message);
  const frames=result.stdout.trim().split(/\r?\n/).map(line=>JSON.parse(line));
  assert.ok(frames[0].ready&&frames[0].heartbeat);
  assert.ok(frames.some(f=>f.pong===true));
  assert.deepEqual(frames.filter(f=>f.id).sort((a,b)=>a.id-b.id),[{id:1,error:'ValueError'},{id:2,error:'ValueError'}]);
});

test('all three devices start before any exchange reply and only fresh observations compete',async()=>{
  const started=[],finish=[];
  const path=device=>()=>new Promise(resolve=>{started.push(device);finish.push((stamp,valid=true)=>resolve({device,stamp,valid}));});
  const selected=chooseMarketResponse([path('Windows'),path('Mac mini'),path('GrokBot')],{isStale:r=>r.stamp<10,graceMs:80});
  assert.deepEqual(started,['Windows','Mac mini','GrokBot']);
  finish[0](0,false);finish[2](4);finish[1](20);
  assert.equal((await selected).device,'Mac mini');
  const winner=await chooseMarketResponse([async()=>({valid:true,stamp:12}),async()=>({valid:true,stamp:13}),async()=>({valid:true,stamp:15})]);
  assert.equal(winner.stamp,15);
});

test('a stalled third device cannot delay usable prices past the grace period',async()=>{
  let release;const slow=new Promise(resolve=>{release=resolve;});
  try{
    const result=await Promise.race([chooseMarketResponse([()=>slow,async()=>({valid:true,stamp:15}),async()=>{throw Error('offline');}],{graceMs:20}),
      pause(400,'timed out')]);
    assert.equal(result.stamp,15);
  }finally{release({valid:true,stamp:18});}
  const denied={valid:false,terminal:true,stamp:0};
  assert.equal(await chooseMarketResponse([async()=>denied,async()=>({valid:true,stamp:20})]),denied);
  const failure=await chooseMarketResponse([async()=>{throw Error('windows offline');},async()=>({valid:false,stamp:0})]);
  assert.match(failure.error.message,/windows offline/);
});

test('standby selects a fresh real perpetual, excludes its spot namesake and retains the requested identity',async()=>{
  const now=Date.now(),seen=[];
  const standby=createMarketStandby({catalog:()=>CRYPTO_VENUE_CATALOG,candles:async p=>{
    const symbol=p.get('symbol');seen.push(symbol);
    return {symbol,interval:'5m',candles:[{timestamp:now-60000,closeTime:now+1000}],quote:{price:100,timestamp:now},
      meta:{cache:symbol.startsWith('GATE:')?'stale':'network'}};
  }});
  const r=await standby('BITGET:BTCUSDT.P','5m');
  assert.equal(r.requestedSymbol,'BITGET:BTCUSDT.P');assert.equal(r.market.symbol,'KUCOIN:BTCUSDT.P');
  assert.deepEqual(seen.sort(),['GATE:BTCUSDT.P','KUCOIN:BTCUSDT.P']);
  assert.equal((await standby('GOOGL','5m')).available,false);
});
