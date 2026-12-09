import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import tls from 'node:tls';
import net from 'node:net';
import {once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import nodemailer from 'nodemailer';
import {sendChannel,NotificationGateway} from '../server/notification-gateway.mjs';
import {TradingViewFeed} from '../server/tradingview-feed.mjs';
import {MarketLab} from '../server/market-lab.mjs';
const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');return s.address().port;};
const close=s=>new Promise(r=>s.close(r));

test('four HTTP adapters traverse a real local HTTP transport and durable queue',async()=>{
  const received=[];
  const server=http.createServer(async(req,res)=>{
    let text='';for await(const chunk of req)text+=chunk;
    received.push({path:req.url,headers:req.headers,body:JSON.parse(text)});
    res.setHeader('Content-Type','application/json');
    if(req.url.startsWith('/api.telegram.org/'))res.end('{"ok":true,"result":{"message_id":412}}');
    else if(req.url.startsWith('/discord.com/'))res.end('{"id":"discord-412"}');
    else if(req.url.startsWith('/hooks.slack.com/'))res.end('ok');
    else if(req.url.startsWith('/api.x.com/'))res.end('{"data":{"id":"x-412"}}');
    else {res.statusCode=404;res.end('{}');}
  });
  const port=await listen(server),channels=[
    {id:'telegram',type:'telegram',enabled:true,token:'123:local-fixture',chatId:'42'},
    {id:'discord',type:'discord',enabled:true,url:'https://discord.com/api/webhooks/1/local-fixture'},
    {id:'slack',type:'slack',enabled:true,url:'https://hooks.slack.com/services/A/B/local-fixture'},
    {id:'twitter',type:'twitter',enabled:true,token:'local-fixture'},
  ];
  const config={channels,webhookEnabled:true,webhookSecret:'1'.repeat(64)};
  const fetcher=(url,options)=>{const u=new URL(url);return fetch(`http://127.0.0.1:${port}/${u.host}${u.pathname}${u.search}`,options);};
  const g=new NotificationGateway({dir:await mkdtemp(join(tmpdir(),'chartbridge-transport-')),config:()=>config,send:(c,m)=>sendChannel(c,m,{fetcher})});
  try {
    g.accept(config.webhookSecret,{id:'transport-1',symbol:'TSLA',message:'@everyone 价格突破',price:410});await g.drain();await g.drain();
    assert.equal(received.length,4);assert.ok(g.list()[0].deliveries.every(d=>d.state==='sent'&&d.attempts===1&&d.receipt));
    assert.equal(received[0].body.chat_id,'42');assert.match(received[1].path,/\?wait=true$/);assert.deepEqual(received[1].body.allowed_mentions,{parse:[]});
    assert.equal(received[2].body.unfurl_links,false);assert.equal(received[3].headers.authorization,'Bearer local-fixture');
  } finally {g.close();await close(server);}
});

async function loadSmtpTestCert(){
  try {
    const [cert,key]=await Promise.all([
      readFile(new URL('./fixtures/notification-smtp-test.crt',import.meta.url)),
      readFile(new URL('./fixtures/notification-smtp-test.key',import.meta.url)),
    ]);
    return {cert,key,cleanup:async()=>{}};
  } catch (error) {
    if (error?.code!=='ENOENT') throw error;
    const dir=await mkdtemp(join(tmpdir(),'chartbridge-smtp-tls-'));
    const keyPath=join(dir,'test.key'),certPath=join(dir,'test.crt');
    execFileSync('openssl',[
      'req','-x509','-newkey','rsa:2048','-nodes',
      '-keyout',keyPath,'-out',certPath,
      '-days','1','-subj','/CN=localhost',
      '-addext','subjectAltName=DNS:localhost,IP:127.0.0.1',
    ],{stdio:'ignore'});
    const [cert,key]=await Promise.all([readFile(certPath),readFile(keyPath)]);
    return {cert,key,cleanup:()=>rm(dir,{recursive:true,force:true})};
  }
}

test('SMTP client negotiates real TLS and receives the server acceptance',async()=>{
  // Public localhost-only fixture; falls back to an ephemeral self-signed cert if the fixture key is excluded from sync.
  const {cert,key,cleanup}=await loadSmtpTestCert();
  let message='',encrypted=false,commands=[];const sockets=new Set();
  const server=tls.createServer({key,cert},socket=>{
    encrypted=socket.encrypted;sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.on('error',()=>{});
    socket.write('220 localhost SMTP test\r\n');let buffer='',data=false;
    socket.on('data',chunk=>{buffer+=chunk;while(buffer.includes('\r\n')){const at=buffer.indexOf('\r\n'),line=buffer.slice(0,at);buffer=buffer.slice(at+2);
      if(data){if(line==='.') {data=false;socket.write('250 queued fixture-id\r\n');}else message+=line+'\n';continue;}
      const cmd=line.split(' ')[0].toUpperCase();commands.push(cmd);
      if(cmd==='EHLO')socket.write('250-localhost\r\n250 SIZE 2000000\r\n');
      else if(cmd==='DATA'){data=true;socket.write('354 end with dot\r\n');}
      else if(cmd==='QUIT')socket.end('221 bye\r\n');
      else socket.write('250 OK\r\n');
    }});
  });
  const port=await listen(server),mailer={createTransport:options=>nodemailer.createTransport({...options,tls:{ca:cert,servername:'localhost'}})};
  try {
    const result=await sendChannel({type:'email',host:'127.0.0.1',port,secure:true,from:'chartbridge@localhost.test',to:'receiver@localhost.test'},'local transport fixture',{mailer});
    assert.ok(result.receipt);assert.equal(encrypted,true);assert.ok(commands.includes('MAIL'));assert.ok(commands.includes('RCPT'));assert.match(message,/local transport fixture/);
  } finally {for(const socket of sockets)socket.destroy();await close(server);await cleanup();}
});

test('SMTP refuses plaintext servers when STARTTLS is required',async()=>{
  let mail=false;const sockets=new Set(),server=net.createServer(socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.on('error',()=>{});socket.write('220 localhost\r\n');socket.on('data',chunk=>{const line=chunk.toString();if(line.startsWith('MAIL'))mail=true;socket.write(line.startsWith('EHLO')?'250 localhost\r\n':'500 TLS not supported\r\n');});});
  const port=await listen(server);
  try{await assert.rejects(sendChannel({type:'email',host:'127.0.0.1',port,secure:false,from:'chartbridge@localhost.test',to:'receiver@localhost.test'},'local fixture'),e=>e.code==='DELIVERY_UNCERTAIN');assert.equal(mail,false);}
  finally{for(const socket of sockets)socket.destroy();await close(server);}
});

test('switching TV subscriptions suppresses in-flight old data and closes late connections',async()=>{
  const callbacks=[],pending=[],events=[];let stops=0;
  const api={watchQuotes:(_q,h)=>{callbacks.push(h);return new Promise(r=>pending.push(r));}};
  const feed=new TradingViewFeed({config:()=>({}),api,publish:e=>events.push(e)});
  const watcher=()=>({stop(){stops++;},closed:new Promise(()=>{})});
  feed.reconcile([{symbol:'TV:NASDAQ:TSLA'}]);feed.reconcile([{symbol:'TV:NASDAQ:AAPL'}]);
  callbacks[0].onData('NASDAQ:TSLA',{lp:400});pending[0](watcher());await new Promise(r=>setImmediate(r));
  assert.equal(stops,1);assert.equal(events.length,0);
  callbacks[1].onData('NASDAQ:AAPL',{lp:200,lp_time:1700000000});pending[1](watcher());await new Promise(r=>setImmediate(r));
  assert.equal(events.find(e=>e.type==='quote').symbol,'TV:NASDAQ:AAPL');feed.close();assert.equal(stops,2);
  const count=events.length;callbacks[1].onData('NASDAQ:AAPL',{lp:201});assert.equal(events.length,count);
});

test('news query uses provider fields and safe links through a real HTTP response',async()=>{
  let query;const server=http.createServer((req,res)=>{query=new URL(req.url,'http://localhost').searchParams;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({data:[{uuid:'1',title:'Example',url:'https://example.com/article',source:'Example',published_at:'2026-11-04T00:00:00Z',entities:[{symbol:'TSLA',sentiment_score:0.5}]},{uuid:'2',title:'Invalid URL',url:'javascript:alert(1)',entities:[{symbol:'TSLA',sentiment_score:-0.1}]}]}));});
  const port=await listen(server),lab=new MarketLab({config:()=>({marketauxKey:'local-fixture'}),fetcher:(url,options)=>fetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`,options)});
  try{const r=await lab.run('news',{symbols:['TV:NASDAQ:TSLA'],limit:2});assert.equal(query.get('symbols'),'TSLA');assert.equal(query.get('api_token'),'local-fixture');assert.equal(r.sentiment,0.2);assert.equal(r.sentimentSamples,2);assert.equal(r.articles[1].url,null);assert.equal(JSON.stringify(r).includes('local-fixture'),false);}
  finally{await close(server);}
});
