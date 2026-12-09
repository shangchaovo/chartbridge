import { spawn } from 'node:child_process';
import { createPrivateKey, randomBytes, sign } from 'node:crypto';
import { homedir } from 'node:os';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { deflateSync } from 'node:zlib';
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';

const requests = new AsyncLocalStorage();
const here = process.platform === 'win32' ? 'Windows' : '图桥主机';
export const marketHostLabel = here;
const peerName = 'Mac mini';
const publicPaths = new Map([
  ['api.bitget.com',/^\/api\/v3\/market\/(?:candles|history-candles|tickers)$/],
  ['api.gateio.ws',/^\/api\/v4\/(?:spot\/(?:candlesticks|tickers)|futures\/usdt\/(?:candlesticks|tickers|contracts\/[A-Z0-9_]+))$/],
  ['api.kucoin.com',/^\/api\/(?:v1\/market\/candles|ua\/v1\/market\/ticker)$/],
  ['api-futures.kucoin.com',/^\/api\/v1\/(?:kline\/query|contracts\/[A-Z0-9]+)$/],
  ['query1.finance.yahoo.com',/^\/v8\/finance\/chart\/[^/]+$/],['query2.finance.yahoo.com',/^\/v8\/finance\/chart\/[^/]+$/],
  ['data-api.binance.vision',/^\/api\/v3\/(?:klines|ticker\/(?:24hr|price)|exchangeInfo)$/],
  ['www.binance.com',/^\/(?:fapi\/v1\/(?:klines|ticker\/24hr|premiumIndex|fundingRate)|futures\/data\/(?:openInterestHist|globalLongShortAccountRatio|topLongShortPositionRatio|takerlongshortRatio))$/],
  ['www.deribit.com',/^\/api\/v2\/public\/get_volatility_index_data$/],
  ['stablecoins.llama.fi',/^\/stablecoincharts\/all$/],
  ['cdn.cboe.com',/^\/api\/global\/us_indices\/daily_prices\/VIX_History\.csv$/],
  ['www.okx.com',/^\/api\/v5\/market\/(?:candles|history-candles|ticker)$/],['api.kraken.com',/^\/0\/public\/(?:OHLC|Ticker)$/],
  ['hq.sinajs.cn',/^\/rn=\d+&list=[A-Za-z0-9_,.-]+$/],
]);
export function allowedMarketRequest(url, options={}) {
  const u=new URL(url);
  return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&(!options.method||options.method==='GET')&&
    !Array.from(u.searchParams.keys()).some(k=>/signature|apikey|api_key|listenkey|recvwindow|token|secret/i.test(k))&&
    !options.body&&!Array.from(new Headers(options.headers).keys()).some(k=>!['accept','user-agent','referer'].includes(k))&&
    publicPaths.get(u.hostname)?.test(u.pathname)===true;
}

// A private transport carries the same public market protocol on both worker types.
class MarketPeer {
  constructor(id, device, system, initial) {
    this.id=id;
    this.device=device;
    this.system=system;
    this.transport=initial;
    this.target='';
    this.child=null;
    this.pending=new Map();
    this.queue=[];
    this.retryAt=0;
    this.retryDelay=2000;
    this.lastDisconnect=null;
    this.nextId=0;
    this.lastContact=null;
    this.lastHeartbeatAt=null;
    this.verificationUrl=null;
  }

  configure(host,command) {
    if(!host)return;
    if(!/^(?:[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}@)?[a-zA-Z0-9][a-zA-Z0-9.-]{0,99}$/.test(host)){this.transport='配置无效';return;}
    this.target=host;
    this.command=command;
    this.transport='待连接';
    this.connect();
  }

  async configurePipe(ticket) {
    if(!/^[a-z0-9]{40,4096}$/.test(ticket)){this.transport='云端端点配置无效';return;}
    const windows=process.platform==='win32';
    const folder=join(homedir(),'.chartbridge','market-relay');
    try{
      const key=createPrivateKey(await readFile(join(folder,'client-ed25519.pem')));
      if(key.asymmetricKeyType!=='ed25519')throw Error('key type');
      this.pipe={key,executable:join(folder,windows?'dumbpipe.exe':'dumbpipe')};
    }catch{this.transport='本机配对密钥不可用';return;}
    this.target=ticket;this.transport='待连接';this.connect();
  }

  connect() {
    if(!this.target||this.child||Date.now()<this.retryAt)return;
    clearTimeout(this.retryTimer);
    this.transport='连接中';this.lastHeartbeatAt=null;
    const io={stdio:['pipe','pipe','pipe'],windowsHide:true};
    const remote=this.pipe
      ?spawn(this.pipe.executable,['connect',this.target],{...io,env:{...process.env,IROH_SECRET:randomBytes(32).toString('hex')}})
      :spawn(process.platform==='win32'?'ssh.exe':'ssh',[
        '-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=5',
        '-o','ServerAliveInterval=10','-o','ServerAliveCountMax=2',
        ...(this.identity?['-o','IdentitiesOnly=yes','-i',this.identity]:[]),this.target,this.command
      ],io);
    let proofSent=false,heartbeat=null,reason='';
    this.child=remote;
    const expire=()=>{if(this.child===remote&&this.transport!=='已连接'){reason='私网连接握手超时';remote.kill();}};
    let timer=setTimeout(expire,this.pipe?35000:14000);
    timer.unref();
    const lines=createInterface({input:remote.stdout,crlfDelay:Infinity});
    lines.on('line',line=>{
      if(this.child!==remote)return;
      let frame;try{frame=JSON.parse(line);}catch{return;}
      if(this.pipe&&!proofSent&&typeof frame.challenge==='string'&&/^[a-f0-9]{64}$/.test(frame.challenge)){
        const signed=sign(null,Buffer.from('chartbridge-market-peer-v1:'+frame.challenge),this.pipe.key);
        proofSent=true;remote.stdin.write(JSON.stringify({signature:signed.toString('base64')})+'\n');return;
      }
      if(frame.ready===true){
        if(this.pipe&&!proofSent){this.transport='设备配对校验失败';remote.kill();return;}
        if(frame.system!==this.system){this.transport='设备系统不匹配';remote.kill();return;}
        clearTimeout(timer);this.verificationUrl=null;this.transport='已连接';this.lastContact=Date.now();
        if(frame.heartbeat&&!heartbeat){
          heartbeat=setInterval(()=>{
            if(Date.now()-this.lastContact>45000){reason='专线心跳超时';remote.kill();return;}
            remote.stdin.write('{"ping":true}\n');
          },12000);
          heartbeat.unref();
        }
        return;
      }
      if(this.transport==='已连接'){this.lastContact=Date.now();this.retryDelay=2000;}
      if(frame.pong){this.lastHeartbeatAt=Date.now();return;}
      const call=this.pending.get(frame.id);
      if(!call)return;
      this.pending.delete(frame.id);clearTimeout(call.wireTimer);
      if(frame.error)this.settle(call,false,Object.assign(new Error(this.device+' 取数失败 · '+frame.error),{code:frame.error==='WorkerBusy'?'MARKET_BUSY':'UPSTREAM_FAILED'}));
      else {
        try{this.settle(call,true,new Response(Buffer.from(frame.body,'base64'),{status:frame.status,headers:frame.headers}));}
        catch(error){this.settle(call,false,error);}
      }
      this.dispatch();
    });
    const messages=createInterface({input:remote.stderr,crlfDelay:Infinity});
    messages.on('line',line=>{
      if(this.child!==remote)return;
      if(this.pipe){
        if(/timed out|timeout/i.test(line))reason='云端专线超时';
        else if(/connection (?:reset|lost|closed)|closed by peer/i.test(line))reason='云端传输连接关闭';
        return;
      }
      if(this.transport==='已连接')return;
      if(this.identity&&/permission denied/i.test(line))reason='等待设备安装公开行情节点';
      const challenge=line.match(/(?:^|\s)(https:\/\/login\.tailscale\.com\/a\/[a-z0-9_-]+)(?:\s|$)/i);
      if(challenge){
        this.transport='待 SSH 身份验证';
        this.verificationUrl=challenge[1];
        clearTimeout(timer);timer=setTimeout(expire,30*60000);timer.unref();
      }else if(/additional check|to authenticate/i.test(line))this.transport='待 SSH 身份验证';
      else if(/host key verification|remote host identification/i.test(line))this.transport='SSH 主机密钥校验失败';
      else if(/permission denied/i.test(line))this.transport='SSH 登录被拒绝';
    });
    const done=(code,signal)=>{
      clearTimeout(timer);clearInterval(heartbeat);
      if(this.child!==remote)return;
      this.child=null;this.verificationUrl=null;
      if(!['待 SSH 身份验证','SSH 主机密钥校验失败','SSH 登录被拒绝','设备系统不匹配','设备配对校验失败'].includes(this.transport))this.transport='连接中断';
      this.lastDisconnect={at:Date.now(),reason:reason||(typeof code==='number'?'传输进程退出（'+code+'）':signal?'传输进程中断':'私网传输不可用')};
      const delay=this.transport==='连接中断'?this.retryDelay:30000;
      this.retryDelay=Math.min(delay*2,30000);this.retryAt=Date.now()+delay;
      for(const job of [...this.pending.values(),...this.queue]){
        clearTimeout(job.wireTimer);this.settle(job,false,new Error(this.device+' 私网连接中断。'));
      }
      this.pending.clear();this.queue=[];
      if(this.target){this.retryTimer=setTimeout(()=>this.connect(),delay+10);this.retryTimer.unref();}
    };
    remote.stdin.on('error',()=>remote.kill());
    remote.once('error',done);remote.once('close',done);
  }

  fetch(url,signal,probe=false,selectionDone) {
    if(!this.child||this.transport!=='已连接')return Promise.reject(new Error(this.device+' 暂不可用。'));
    const host=new URL(url).hostname;
    if(!probe&&(this.queue.length>=64||this.queue.filter(j=>j.host===host).length>=8)){
      return Promise.reject(Object.assign(new Error(this.device+' 行情请求排队中。'),{code:'MARKET_BUSY'}));
    }
    return new Promise((resolve,reject)=>{
      const job={id:++this.nextId,url:String(url),host,probe,resolve,reject,signal,selectionDone};
      job.abort=()=>this.settle(job,false,new Error(this.device+' 行情请求超时。'));
      job.skip=()=>this.settle(job,false,Object.assign(new Error('已从同源设备取得行情。'),{code:'MARKET_SUPERSEDED'}));
      job.timer=setTimeout(job.abort,9500);job.timer.unref();
      if(signal?.aborted){job.abort();return;}
      signal?.addEventListener('abort',job.abort,{once:true});
      selectionDone?.addEventListener('abort',job.skip,{once:true});
      this.queue.push(job);
      this.dispatch();
    });
  }

  settle(job,success,value) {
    if(job.finished)return;
    job.finished=true;clearTimeout(job.timer);job.signal?.removeEventListener('abort',job.abort);
    job.selectionDone?.removeEventListener('abort',job.skip);
    if(!this.pending.has(job.id))this.queue=this.queue.filter(entry=>entry!==job);
    if(success)job.resolve(value);else job.reject(value);
  }

  dispatch() {
    if(this.transport!=='已连接'||!this.child)return;
    while(this.pending.size<8&&this.queue.length){
      const active=[...this.pending.values()];
      const canStart=job=>job.probe||(active.length<6&&active.filter(r=>r.host===job.host).length<2);
      const index=this.queue.findIndex(canStart);
      if(index<0)break;
      const [job]=this.queue.splice(index,1);
      job.selectionDone?.removeEventListener('abort',job.skip);
      this.pending.set(job.id,job);
      const remote=this.child;
      job.wireTimer=setTimeout(()=>{
        if(!this.pending.has(job.id))return;
        this.pending.delete(job.id);job.abort();this.dispatch();
      },22000);job.wireTimer.unref();
      remote.stdin.write(JSON.stringify({id:job.id,url:job.url})+'\n',error=>{if(error)remote.kill();});
    }
  }

  close() {
    this.target='';this.verificationUrl=null;clearTimeout(this.retryTimer);this.child?.kill();
  }
}
const mac=new MarketPeer('mac',peerName,'darwin','未配置');
const grok=new MarketPeer('grok','GrokBot 云端','linux','待接入私网');
const peers=[mac,grok];
const routes=new Map();
let exchangeLimits;
let deviceCheck=null,lastDeviceCheck=null;
export async function configureMarketPeer(dir) {
  if(process.platform==='win32'&&process.env.LOCALAPPDATA){
    const file=join(process.env.LOCALAPPDATA,'BinanceMonitor','rate_limits.sqlite3');
    if(existsSync(file)&&!exchangeLimits){exchangeLimits=new DatabaseSync(file);exchangeLimits.exec('PRAGMA busy_timeout=2000');}
  }
  let cfg;
  try{cfg=JSON.parse(await readFile(join(dir,'market-peer.json'),'utf8'));}
  catch(error){if(error.code!=='ENOENT')mac.transport='配置无效';return;}
  const code=deflateSync(await readFile(new URL('../scripts/market-peer.py',import.meta.url))).toString('base64');
  const command="python3 -u -c 'import base64,zlib;exec(zlib.decompress(base64.b64decode(\""+code+"\")))'";
  mac.configure(cfg?.sshHost,command);
  for(const row of cfg?.extraPeers||[]){
    if(!/^[a-z0-9-]{1,32}$/.test(row.id)||peers.some(peer=>peer.id===row.id)||!['darwin','linux'].includes(row.system))continue;
    const peer=new MarketPeer(row.id,String(row.label||row.id).slice(0,40),row.system,'未配置');
    if(row.dedicatedKey)peer.identity=join(homedir(),'.chartbridge','market-relay',row.id+'-ed25519');
    peers.push(peer);peer.configure(row.sshHost,command);
  }
  if(cfg?.grokTicket)await grok.configurePipe(cfg.grokTicket);
}
export function closeMarketPeer(){for(const peer of peers)peer.close();}
export function peerVerificationUrl(id){return peers.find(peer=>peer.id===id)?.verificationUrl||null;}

export async function peerSetupScript(id){
  const peer=peers.find(p=>p.id===id&&p.identity&&p.system==='darwin');
  if(!peer)return null;
  const key=(await readFile(peer.identity+'.pub','utf8')).trim().split(/\s+/).slice(0,2).join(' ');
  if(!/^ssh-ed25519 [a-zA-Z0-9+/=]+$/.test(key))throw Error('备用节点公钥格式错误');
  const code=(await readFile(new URL('../scripts/market-peer.py',import.meta.url))).toString('base64');
  const line='restrict,command="python3 -I -u ~/.local/share/chartbridge-market/market-peer.py" '+key+' chartbridge-public-market';
  return ['#!/bin/sh','set -eu','umask 077','command -v python3 >/dev/null',
    'mkdir -p "$HOME/.local/share/chartbridge-market" "$HOME/.ssh"',
    "printf '%s' '"+code+"' | /usr/bin/base64 -D > \"$HOME/.local/share/chartbridge-market/market-peer.py.tmp\"",
    'mv "$HOME/.local/share/chartbridge-market/market-peer.py.tmp" "$HOME/.local/share/chartbridge-market/market-peer.py"',
    'touch "$HOME/.ssh/authorized_keys"','chmod 700 "$HOME/.ssh"','chmod 600 "$HOME/.ssh/authorized_keys"',
    "grep -qxF '"+line+"' \"$HOME/.ssh/authorized_keys\" || printf '\\n%s\\n' '"+line+"' >> \"$HOME/.ssh/authorized_keys\"",
    'echo "图桥公开行情节点已配对，可回到取数设备面板验证。"',''].join('\n');
}

function ms(value){
  const n=Number(value);if(!(n>0))return 0;
  return n>1e17?Math.floor(n/1e6):n>1e14?Math.floor(n/1000):n<1e11?Math.floor(n*1000):n;
}
function measure(url,bytes,response) {
  if(!response.ok)return {valid:false,stamp:0};
  if(url.hostname==='cdn.cboe.com')return {valid:/DATE,OPEN,HIGH,LOW,CLOSE/i.test(bytes.toString('utf8',0,150)),stamp:0};
  if(url.hostname==='hq.sinajs.cn')return {valid:bytes.includes('var hq_str_'),stamp:0};
  let data;try{data=JSON.parse(bytes.toString('utf8'));}catch{return {valid:false,stamp:0};}
  let valid=data!=null&&(!Object.hasOwn(data,'code')||['00000','200000','0'].includes(String(data.code)))&&
    !data.chart?.error&&!(Array.isArray(data.error)?data.error.length:data.error);
  const rows=data?.data?.list||data?.data||data?.chart?.result?.[0]?.timestamp||data;
  let stamp=ms(data?.data?.ts||data?.closeTime||data?.chart?.result?.[0]?.meta?.regularMarketTime);
  if(!stamp&&Array.isArray(rows)&&rows.length){
    const timeOf=row=>ms(Array.isArray(row)?row[0]:row?.ts??row?.t??row?.timestamp??row?.fundingTime??row?.date);
    stamp=Math.max(timeOf(rows[0]),timeOf(rows.at(-1)));
  }
  if(!stamp&&url.hostname==='api.gateio.ws'&&url.pathname.endsWith('/tickers'))stamp=ms(response.headers.get('x-out-time'));
  if(url.pathname.endsWith('/tickers')&&['api.bitget.com','api.gateio.ws'].includes(url.hostname)){
    const pair=url.searchParams.get('symbol')||url.searchParams.get('currency_pair')||url.searchParams.get('contract');
    valid=valid&&Array.isArray(rows)&&rows.some(r=>(r.symbol||r.currency_pair||r.contract)===pair&&Number(r.lastPrice??r.last)>0);
  }
  if(url.hostname==='api.kucoin.com'&&url.pathname.endsWith('/ticker'))valid=valid&&Array.isArray(rows)&&
    rows.some(r=>r.symbol===url.searchParams.get('symbol')&&Number(r.lastPrice)>0);
  return {valid:valid&&stamp<=Date.now()+60000,stamp};
}

function staleMarketSample(url,sample){
  if(!sample.stamp||!sample.valid)return false;
  if(/ticker/i.test(url.pathname))return Date.now()-sample.stamp>60000;
  if(!/candles|candlesticks|kline\/query|klines$/i.test(url.pathname)||url.pathname.includes('history-candles'))return false;
  const q=url.searchParams,upper=ms(q.get('to')||q.get('endAt')||q.get('endTime'));
  if(upper&&Date.now()-upper>60000)return false;
  const token=String(q.get('interval')||q.get('type')||q.get('granularity')||'').toLowerCase().replace('utc','');
  const m=/^(\d+)(min|hour|day|week|m|h|d|w)?$/.exec(token);
  if(!m)return false;
  const unit={h:60,hour:60,d:1440,day:1440,w:10080,week:10080}[m[2]]||1;
  return Date.now()-sample.stamp>Number(m[1])*unit*60000+60000;
}
function routeState(host,device){
  const key=host+'|'+device;
  if(!routes.has(key))routes.set(key,{device,host,state:'未检测'});
  return routes.get(key);
}

function recordRoute(state,quality,latency){
  state.samples=(state.samples||0)+1;
  state.reliability=state.samples===1?quality:0.75*state.reliability+0.25*quality;
  state.meanLatencyMs=state.samples===1?latency:Math.round(0.75*state.meanLatencyMs+0.25*latency);
}

export function routeScore(state,local=false,now=Date.now()){
  const prior=local?0.7:0.65;
  if(!state?.samples)return prior;
  const recent=Math.exp(-Math.max(0,now-state.checkedAt)/1800000);
  return prior*(1-recent)+recent*(state.reliability-Math.min(0.18,state.meanLatencyMs/40000));
}

export async function selectStableRoute(devices,sample,isStale,signal){
  let selected;
  for(const device of devices){
    signal?.throwIfAborted();
    const result=await sample(device);
    if(result.terminal||result.valid&&!isStale(result))return result;
    if(!selected||(result.valid&&(!selected.valid||result.stamp>selected.stamp)))selected=result;
  }
  return selected;
}

const nextSample=new Map();
const rateHolds=new Map();
function binanceMarket(url){
  if(url.hostname==='www.binance.com'&&/^\/(?:fapi|futures)\//.test(url.pathname))return 'fapi';
  return url.hostname==='data-api.binance.vision'?'api':null;
}
function learnLimit(url,response,bytes){
  if(![418,429].includes(response.status))return;
  const now=Date.now(),raw=response.headers.get('retry-after');
  const retry=raw&&(/^\d+(\.\d+)?$/.test(raw)?now+Number(raw)*1000:Date.parse(raw));
  const ban=Number(/banned until (\d{13})/i.exec(bytes.toString('utf8',0,4096))?.[1])||0;
  const end=Math.max(retry||0,ban);
  const market=binanceMarket(url);
  if(!market&&end<=now)return;
  const until=end>now?end:now+(response.status===418?300000:60000);
  if(until>(rateHolds.get(url.hostname)?.until||0))rateHolds.set(url.hostname,{until,status:response.status});
  if(exchangeLimits&&market)exchangeLimits.prepare('INSERT INTO cooldown(market,until_s,status) VALUES(?,?,?) ON CONFLICT(market) DO UPDATE SET until_s=excluded.until_s,status=excluded.status WHERE excluded.until_s>cooldown.until_s')
    .run(market,until/1000,response.status);
}
export function marketRouteStatus(){
  if(lastDeviceCheck&&!deviceCheck&&lastDeviceCheck.signature!==peers.map(p=>p.transport).join('|'))void checkMarketDevices().catch(()=>{});
  return {primary:here,mode:'stability',peer:mac.device,transport:mac.transport,lastContact:mac.lastContact,
    peers:peers.map(({id,device,transport,lastContact,lastHeartbeatAt,lastDisconnect,target,pipe,identity})=>({
      id,device,transport,lastContact,lastHeartbeatAt,lastDisconnect,setupRequired:Boolean(identity)&&transport!=='已连接',connectionType:target?(pipe?'公钥配对 · 行情专线':'私网 SSH'):null
    })),
    comparison:lastDeviceCheck,observations:[...routes.values()].map(x=>({...x}))};
}

// Probe each device independently, including a second exchange when one route times out.
const tickerChecks=[
  {exchange:'Bitget',url:'https://api.bitget.com/api/v3/market/tickers?category=SPOT&symbol=BTCUSDT',stamp:(data)=>{
    const row=data?.data?.find(v=>v.category==='SPOT'&&v.symbol==='BTCUSDT');
    return data.code==='00000'&&Number(row?.lastPrice)>0?ms(row.ts):0;
  }},
  {exchange:'Gate',url:'https://api.gateio.ws/api/v4/spot/tickers?currency_pair=BTC_USDT',stamp:(data,response)=>{
    const row=Array.isArray(data)?data.find(v=>v.currency_pair==='BTC_USDT'):null;
    return Number(row?.last)>0?ms(response.headers.get('x-out-time')):0;
  }}
];
export async function checkMarketDevices(){
  for(const peer of peers)peer.connect();
  if(deviceCheck)return deviceCheck;
  const signature=peers.map(peer=>peer.transport).join('|');
  if(lastDeviceCheck&&Date.now()-lastDeviceCheck.at<15000&&lastDeviceCheck.signature===signature)return lastDeviceCheck;
  const check=async peer=>{
    const device=peer?.device||here;
    if(peer&&peer.transport!=='已连接')return {device,state:peer.transport,feeds:[]};
    const feeds=await Promise.all(tickerChecks.map(async ({exchange,url,stamp})=>{
      const start=Date.now(),signal=AbortSignal.timeout(6500);
      try{
        const r=peer?await peer.fetch(url,signal,true):await fetch(url,{signal});
        const sourceTime=stamp(await r.json(),r);
        if(!r.ok||!(sourceTime>0))throw Error('无有效交易所报价');
        const observed=routeState(new URL(url).hostname,device);
        Object.assign(observed,{checkedAt:Date.now(),http:r.status,latencyMs:Date.now()-start,state:Date.now()-sourceTime>60000?'源时间较早':'取数成功'});
        recordRoute(observed,Date.now()-sourceTime>60000?0.35:1,observed.latencyMs);
        return {exchange,state:Math.abs(Date.now()-sourceTime)>60000?'源时间较早':'取数成功',sourceTime,latencyMs:Date.now()-start,checkedAt:Date.now()};
      }catch(error){
        const observed=routeState(new URL(url).hostname,device);
        Object.assign(observed,{state:'取数失败',checkedAt:Date.now(),latencyMs:Date.now()-start});
        recordRoute(observed,0,observed.latencyMs);
        return {exchange,state:'取数失败',error:error.message,latencyMs:observed.latencyMs,checkedAt:observed.checkedAt};
      }
    }));
    const result=feeds.find(f=>f.state==='取数成功')||feeds.find(f=>f.state==='源时间较早')||feeds[0];
    return {device,...result,feeds};
  };
  deviceCheck=Promise.all([null,...peers].map(check)).then(devices=>(lastDeviceCheck={at:Date.now(),signature,transport:mac.transport,source:'Bitget、Gate BTC/USDT 现货',devices})).finally(()=>{deviceCheck=null;});
  return deviceCheck;
}

// All configured live devices start together. Only timely, valid replies compete for the current quote.
export async function chooseMarketResponse(attempts,{graceMs=180,isStale=()=>false}={}) {
  let wake;
  const firstReady=new Promise(resolve=>{wake=resolve;});
  const replies=[];
  const jobs=attempts.map(async (attempt,index)=>{
    let value;
    try{value=await attempt();}catch(error){value={valid:false,stamp:0,error};}
    const current=value.valid&&!isStale(value);
    replies.push({index,value,current});
    if(current||(index===0&&value.terminal))wake();
    return value;
  });
  const finished=Promise.all(jobs);
  await Promise.race([finished,firstReady]);
  if(replies.length<jobs.length)await Promise.race([finished,wait(graceMs,null,{ref:false})]);
  const local=replies.find(r=>r.index===0);
  if(local?.value.terminal)return local.value;
  let best;
  for(const reply of replies){
    if(!reply.value.valid)continue;
    if(!best||(reply.current&&!best.current)||(reply.current===best.current&&reply.value.stamp>best.value.stamp))best=reply;
  }
  return best?.value||local?.value||replies[0]?.value;
}

export async function marketFetch(input,options={}) {
  if(!allowedMarketRequest(input,options))return fetch(input,options);
  const configured=peers.filter(peer=>peer.target);
  for(const peer of configured)peer.connect();
  const url=new URL(input),host=url.hostname,selectionDone=new AbortController();
  let hold=rateHolds.get(host);
  const market=binanceMarket(url);
  if(exchangeLimits&&market){
    const row=exchangeLimits.prepare('SELECT until_s,status FROM cooldown WHERE market=?').get(market);
    if(row&&row.until_s*1000>(hold?.until||0))hold={until:row.until_s*1000,status:row.status};
  }
  if(hold?.until>Date.now())return new Response(market?'{"code":-1003,"msg":"rate limited"}':'{"error":"upstream rate limited"}',
    {status:hold.status,headers:{'retry-after':String(Math.ceil((hold.until-Date.now())/1000))}});
  if(!configured.length){
    const response=await fetch(input,options);
    if(market&&[418,429].includes(response.status))learnLimit(url,response,Buffer.from(await response.clone().arrayBuffer()));
    response.marketDevice=here;
    if(response.ok)requests.getStore()?.push({url:String(input),device:here});
    return response;
  }
  const connected=configured.filter(peer=>peer.transport==='已连接');
  const sample=async peer=>{
    const device=peer?.device||here,started=Date.now(),s=routeState(host,device);
    try{
      const signal=connected.length?AbortSignal.any([AbortSignal.timeout(4000),...[options.signal].filter(Boolean)]):options.signal;
      const r=peer?await peer.fetch(input,signal,false,selectionDone.signal):await fetch(input,{...options,signal,redirect:'manual'});
      const bytes=Buffer.from(await r.arrayBuffer()),quality=measure(url,bytes,r);
      learnLimit(url,r,bytes);
      const response=new Response(bytes,{status:r.status,headers:r.headers});
      response.marketDevice=device;
      const latencyMs=Date.now()-started;
      const state=quality.valid?(staleMarketSample(url,quality)?'源时间较早':'取数成功'):'请求失败';
      Object.assign(s,{state,checkedAt:Date.now(),latencyMs,http:r.status});
      recordRoute(s,quality.valid?(staleMarketSample(url,quality)?0.35:1):0,latencyMs);
      if(quality.valid)s.lastSuccessAt=Date.now();
      return {...quality,response,device,terminal:[400,401,403,404,418,422,429,451].includes(r.status)};
    }catch(error){
      if(error.code!=='MARKET_SUPERSEDED'){
        Object.assign(s,{state:error.code==='MARKET_BUSY'?'设备请求排队中':'请求失败',checkedAt:Date.now(),latencyMs:Date.now()-started,http:null});
        recordRoute(s,0,s.latencyMs);
      }
      return {valid:false,stamp:0,device,error};
    }
  };
  const devices=[null,...connected];
  const stateFor=p=>routeState(host,p?.device||here);
  devices.sort((a,b)=>routeScore(stateFor(b),!b)-routeScore(stateFor(a),!a));
  // Occasionally sample an unmeasured or long-idle route, one request at a time.
  if(devices.length>1&&Date.now()>=(nextSample.get(host)??Infinity)){
    const due=devices.slice(1).sort((a,b)=>(stateFor(a).checkedAt||0)-(stateFor(b).checkedAt||0))[0];
    if(Date.now()-(stateFor(due).checkedAt||0)>300000)devices.unshift(...devices.splice(devices.indexOf(due),1));
    nextSample.set(host,Date.now()+300000);
  }
  if(!nextSample.has(host))nextSample.set(host,Date.now()+300000);
  const selected=await selectStableRoute(devices,sample,r=>staleMarketSample(url,r),options.signal);
  selectionDone.abort();
  if(selected.error)throw selected.error;
  if(selected.valid)requests.getStore()?.push({url:String(input),device:selected.device});
  return selected.response;
}

export async function withMarketDevices(work) {
  const traces=[];
  const value=await requests.run(traces,work);
  for(const item of Array.isArray(value)?value:[value]){
    if(!item||!traces.length)continue;
    if(item.meta){
      const path=String(item.meta.sourceUrl||'').split('?')[0];
      const candle=traces.find(t=>t.url===item.meta.sourceUrl)||traces.find(t=>t.url.split('?')[0]===path)||traces[0];
      item.meta.device??=candle.device;
      const quote=traces.find(t=>/\/ticker(?:s|\/24hr)?(?:\?|$)/i.test(t.url));
      if(item.quote&&quote&&!item.meta.quoteSource)item.meta.quoteSource={...item.meta,sourceUrl:quote.url,device:quote.device};
    }else if(item.price!=null)item.device=traces.at(-1).device;
  }
  return value;
}
