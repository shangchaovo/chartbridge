import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IntegrationConfig } from '../server/integration-config.mjs';
import { NotificationGateway,sendChannel } from '../server/notification-gateway.mjs';
import { tvBars,TradingViewFeed } from '../server/tradingview-feed.mjs';
import { DesktopBridge } from '../server/desktop-bridge.mjs';
import { tradingViewInstrument } from '../src/tradingview-symbols.js';
const temp=()=>mkdtemp(join(tmpdir(),'chartbridge-integrations-'));
const config={webhookEnabled:true,webhookSecret:'x'.repeat(64),channels:[{id:'test',type:'slack',enabled:true,url:'https://hooks.slack.com/services/A/B/C'}]};
test('secrets stay server-side and blank updates preserve them',async()=>{
  const dir=await temp(),c=await new IntegrationConfig(dir).init();await c.save({marketauxKey:'private-secret',channels:config.channels});
  assert.equal(c.public().marketauxKeyConfigured,true);assert.equal(JSON.stringify(c.public()).includes('private-secret'),false);assert.equal(JSON.stringify(c.public()).includes('/services/'),false);
  await c.save({marketauxKey:''});assert.equal(c.read().marketauxKey,'private-secret');await c.save({clear:['marketauxKey']});assert.equal(c.public().marketauxKeyConfigured,false);
  await assert.rejects(c.save({channels:[{id:'bad',type:'discord',enabled:true,url:'http://127.0.0.1:18888/secret'}]}));
});
test('webhook durable dedupe, payload conflict, authentication and restart recovery',async()=>{
  const dir=await temp();let sends=0,g=new NotificationGateway({dir,config:()=>config,send:async()=>{sends++;return {receipt:'ok-1'};}});
  assert.throws(()=>g.accept('wrong',{symbol:'TSLA',message:'test'}),e=>e.status===401);
  const input={id:'event-1',symbol:'TSLA',message:'alert',price:410};assert.equal(g.accept(config.webhookSecret,input).duplicate,false);assert.equal(g.accept(config.webhookSecret,input).duplicate,true);
  assert.throws(()=>g.accept(config.webhookSecret,{...input,price:411}),e=>e.status===409);g.close();
  g=new NotificationGateway({dir,config:()=>config,send:async()=>{sends++;return {receipt:'ok-1'};}});await g.drain();await g.drain();assert.equal(sends,1);assert.equal(g.list()[0].deliveries[0].state,'sent');assert.equal(g.list()[0].id,'tv:event-1');g.close();
});
test('ambiguous sends do not duplicate; explicit retry is available',async()=>{
  const dir=await temp();let sends=0;const g=new NotificationGateway({dir,config:()=>config,send:async()=>{sends++;throw Object.assign(new Error('timeout'),{code:'DELIVERY_UNCERTAIN'});}});
  g.accept(config.webhookSecret,{id:'e',symbol:'TSLA',message:'alert'});await g.drain();await g.drain();assert.equal(sends,1);assert.equal(g.list()[0].deliveries[0].state,'uncertain');g.retry('tv:e','test');g.send=async()=>({receipt:'verified'});await g.drain();assert.equal(g.list()[0].deliveries[0].state,'sent');g.close();
});
test('rate limit waits for retry-after and recipient changes block queued delivery',async()=>{
  let now=10000,current=structuredClone(config),calls=0;const g=new NotificationGateway({dir:await temp(),config:()=>current,clock:()=>now,send:async()=>{calls++;throw Object.assign(new Error('limited'),{code:'RATE_LIMITED',retryMs:5000});}});
  g.accept(config.webhookSecret,{id:'e',symbol:'TSLA',message:'alert'});await g.drain();await g.drain();assert.equal(calls,1);now+=5000;current.channels[0].url='https://hooks.slack.com/services/A/B/D';await g.drain();assert.equal(calls,1);assert.equal(g.list()[0].deliveries[0].state,'blocked');g.close();
});
test('notification channels require explicit platform receipt and suppress mentions',async()=>{
  let sent;
  const fetcher=async(url,options)=>{sent={url,body:JSON.parse(options.body)};return new Response(JSON.stringify({id:'receipt-123'}),{status:200});};
  assert.equal((await sendChannel({type:'discord',url:'https://discord.com/api/webhooks/1/abc'},'@everyone',{fetcher})).receipt,'receipt-123');assert.deepEqual(sent.body.allowed_mentions,{parse:[]});assert.ok(sent.url.endsWith('?wait=true'));
  await assert.rejects(sendChannel({type:'telegram',token:'t',chatId:'c'},'text',{fetcher:async()=>new Response('{}')}),e=>e.code==='DELIVERY_UNCERTAIN');
  await assert.rejects(sendChannel({type:'slack',url:'https://hooks.slack.com/services/A/B/C'},'text',{fetcher:async()=>new Response('limited',{status:429,headers:{'Retry-After':'9'}})}),e=>e.code==='RATE_LIMITED'&&e.retryMs===9000);
  assert.equal((await sendChannel({type:'slack',url:'https://hooks.slack.com/services/A/B/C'},'text',{fetcher:async()=>new Response('ok')})).receipt,'slack-accepted');
  assert.equal((await sendChannel({type:'twitter',token:'private'},'text',{fetcher:async()=>new Response('{"data":{"id":"tweet-id"}}')})).receipt,'tweet-id');
  assert.equal((await sendChannel({type:'telegram',token:'private',chatId:'c'},'text',{fetcher:async()=>new Response('{"ok":true,"result":{"message_id":123}}')})).receipt,'123');
});
test('SMTP partial acceptance stays uncertain',async()=>{
  const mailer={createTransport:()=>({sendMail:async()=>({accepted:['one'],rejected:['two']}),close(){}})};
  await assert.rejects(sendChannel({type:'email',host:'smtp.example.com',port:465},'text',{mailer}),e=>e.code==='DELIVERY_UNCERTAIN');
});
test('TradingView normalization preserves time units, dedupes, and leaves tail closure unknown',()=>{
  const rows=[{time:2,open:2,high:3,low:1,close:2,volume:5},{time:1,open:1,high:2,low:1,close:1,volume:4}];
  const result=tvBars([...rows,rows[0]]);assert.equal(result.length,2);assert.equal(result[0].timestamp,1000);assert.equal(result[0].closed,true);assert.equal(result[1].closed,undefined);
  assert.throws(()=>tvBars([{...rows[0],high:0}]));
});
test('TradingView reveals substituted feed and respects before cursor',async()=>{
  const rows=Array.from({length:4},(_,i)=>({time:100+i,open:2,high:3,low:1,close:2,volume:5}));let query;
  const feed=new TradingViewFeed({config:()=>({}),api:{getCandles:async q=>{query=q;return rows;},getSymbolInfo:async()=>({full_name:'BATS:TSLA',timezone:'America/New_York'})}});
  const result=await feed.candles({symbol:'TV:NASDAQ:TSLA',interval:'4h',limit:3,before:103000});assert.equal(query.timeframe,'240');assert.equal(query.to,102);assert.equal(result.candles.at(-1).timestamp,102000);assert.equal(result.meta.sourceSymbol,'BATS:TSLA');assert.equal(result.meta.delayMinutes,null);feed.close();
});
test('Desktop uses actual upstream static Pine analysis and rejects arbitrary evaluation',async()=>{
  const bridge=new DesktopBridge(()=>({desktopPort:19299}));const r=await bridge.run('pine-check',{source:'//@version=6\nindicator("test")\nplot(close)'});assert.ok(r);
  await assert.rejects(bridge.run('ui-evaluate',{expression:'1'}),e=>e.status===400);await assert.rejects(bridge.run('symbol',{symbol:'NASDAQ:TSLA',_deps:{}}),e=>e.status===400);
});
test('TradingView market identity does not label crypto and unknown exchanges as US stocks',()=>{
  assert.equal(tradingViewInstrument('TV:BINANCE:BTCUSDT').market,'crypto');
  assert.equal(tradingViewInstrument('TV:NASDAQ:TSLA').market,'us');
  assert.equal(tradingViewInstrument('TV:UNKNOWN:ABC').market,'global');
  assert.equal(tradingViewInstrument('TV:OANDA:EURUSD',{instrumentType:'forex'}).market,'forex');
  assert.equal(tradingViewInstrument('TV:AMEX:SPY',{instrumentType:'fund'}).type,'etf');
  assert.equal(tradingViewInstrument('BTCUSDT'),null);
});
test('TradingView study warmup points cannot escape the requested candle interval',async()=>{
  const api={getIndicatorData:async()=>({candles:[{time:10,open:2,high:3,low:1,close:2},{time:11,open:2,high:3,low:1,close:2}],values:[{$time:9,plot_0:0},{$time:11,plot_0:11},{$time:10,plot_0:10},{$time:12,plot_0:12}]})};
  const feed=new TradingViewFeed({config:()=>({}),api});
  try{const r=await feed.operation('indicators',{symbol:'NASDAQ:TSLA',indicator:'test',limit:2});assert.deepEqual(r.values.map(v=>v.$time),[10,11]);await assert.rejects(feed.operation('quote',{symbol:'bad'}),e=>e.status===400);}finally{feed.close();}
});
