import { alternativeCryptoMarkets, cryptoVenueInstrument } from './crypto-venues.js';

const clock = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
const time = stamp => Number.isFinite(stamp) && stamp > 0 ? clock.format(stamp) : '—';

export function candleSourceState(meta) {
  if (!meta) return '未取得数据';
  if (meta.cache==='stale') return '离线缓存';
  if (meta.provider==='csv') return '本地导入';
  if (meta.cache==='fresh') return '近期缓存';
  return '在线取得';
}

function hostOf(url) { try { return new URL(url).host; } catch { return ''; } }

export function openMarketSources({openModal,api,esc,current,selectSymbol,catalog}) {
  const initial=current(), item=initial.item;
  const base=item?.market==='crypto' ? item.baseAsset || /^([A-Z0-9]+)USDT$/.exec(item.symbol)?.[1] || 'BTC' : 'BTC';
  const interval=initial.interval;
  openModal('行情来源与状态',`<section id="market-source-panel" class="market-sources">
    <h3>当前图表</h3><div data-current-source></div><div class="source-shortcuts" data-shortcuts></div>
    <div data-source-devices></div><div class="source-section-title"><div><h3>交易所连通性</h3><small>检测品种 ${esc(base)} / USDT · ${esc(interval)} · 时间为北京时间</small></div><button type="button" class="secondary" data-check-sources>重新检测</button></div>
    <p class="search-hint" data-source-progress role="status"></p><div data-source-list></div>
    <p class="search-hint">K 线时间为该条记录的开盘时间。报价时间来自交易所行情快照。打开其他市场会切换到该交易所自己的图表。</p>
    </section>`);
  const panel=document.querySelector('#market-source-panel'), dialog=panel.closest('dialog');
  const button=panel.querySelector('[data-check-sources]'),progress=panel.querySelector('[data-source-progress]');
  const currentBox=panel.querySelector('[data-current-source]'),list=panel.querySelector('[data-source-list]');
  const shortcuts=panel.querySelector('[data-shortcuts]');
  let currentHtml='', shortcutHtml='', lastRead=0;
  const active=()=>panel.isConnected&&dialog.open;
  function renderCurrent(){
    const {symbol,original,interval:timeframe,item:instrument,barMeta,quoteMeta,lastBar,quoteTime,quoteStatus,barError,loading}=current();
    const info=(label,meta,status,stamp,description)=>{
      const host=hostOf(meta?.sourceUrl);
      const received=meta?.receivedAt??meta?.fetchedAt??meta?.cachedAt;
      return `<div class="source-card"><small>${label}</small><strong>${esc(meta?.providerName||'来源待确认')}</strong><span>${esc(status)}</span><small>取数设备 · ${esc(meta?.device||'未记录')}</small><small>${description} ${time(stamp)}</small><small>最近取数 ${time(received)}</small>${host?`<small>${esc(host)}</small>`:''}</div>`;
    };
    const alternatives=alternativeCryptoMarkets(instrument,catalog);
    const quick=alternatives.length>1?`<small>同类市场</small>${alternatives.map(v=>`<button type="button" class="secondary" data-open-venue="${esc(v.symbol)}" ${v.symbol===symbol?'disabled':''}>${esc(v.exchange)}</button>`).join('')}`:'';
    const html=`<p class="source-instrument">${esc(symbol)} · ${esc(timeframe)}${original?' · 自动接替 '+esc(original):''}</p><div class="source-current-grid">${info('K 线',barMeta,barError|| (loading?'正在加载':candleSourceState(barMeta)),lastBar,'最近 K 线')}${info('最新报价',quoteMeta,quoteStatus,quoteTime,'源时间')}</div>`;
    if(currentHtml!==html){currentBox.innerHTML=html;currentHtml=html;}
    if(shortcutHtml!==quick){shortcuts.innerHTML=quick;shortcutHtml=quick;}
  }
  function observation(value,label){
    const s=value||{state:'untested'},old=s.checkedAt&&Date.now()-s.checkedAt>60000;
    const name=({untested:'未检测',checking:'检测中',ok:old?'上次成功':'已返回数据',empty:'该时段无记录',delayed:'源时间较早',error:'请求失败'})[s.state]||'未知';
    const elapsed=s.latencyMs>=1000?`${(s.latencyMs/1000).toFixed(1)} 秒`:`${s.latencyMs} ms`;
    const when=s.checkedAt?`${time(s.checkedAt)} · ${elapsed}`:'';
    const hint=[s.error,s.sourceTime?`${label==='K 线'?'最近开盘':'报价源时间'} ${time(s.sourceTime)}`:'',s.device,hostOf(s.sourceUrl)].filter(Boolean).join(' · ');
    return `<div class="source-observation" data-state="${esc(s.state)}"><span>${label} <b>${esc(name)}</b></span><small>${esc(when)}</small>${hint?`<small>${esc(hint)}</small>`:''}</div>`;
  }
  function renderSources(result){
    if(result.devices){
      const d=result.devices;
      const last=v=>v?`${esc(v.host)} · ${esc(v.state)} · ${time(v.checkedAt)} · ${v.latencyMs} ms`:'尚无交易所响应记录';
      const proof=device=>{
        const row=d.comparison?.devices.find(s=>s.device===device);
        if(!row)return '';
        if(!row.feeds?.length)return `<small>同源对照 · ${esc(row.state)}</small>`;
        return row.feeds.map(f=>`<small>${esc(f.exchange)} · ${esc(f.state)} · ${time(f.sourceTime||f.checkedAt)}</small>`).join('');
      };
      const cards=[{device:d.primary},...(d.peers||[{device:d.peer,transport:d.transport}])].map(peer=>{
        const recent=d.observations.filter(v=>v.device===peer.device).sort((a,b)=>b.checkedAt-a.checkedAt)[0];
        const verify=peer.canVerify?`<a href="/api/market-peer/verify?device=${encodeURIComponent(peer.id)}" target="_blank" rel="noreferrer">在 Tailscale 验证这台设备 ↗</a>`:peer.setupRequired?`<a href="/api/market-peer/setup?device=${encodeURIComponent(peer.id)}" download>在 ${esc(peer.device)} 上下载配对脚本</a>`:'';
        const recovery=peer.id==='grok'&&peer.connectionType&&peer.transport==='连接中断'?'<small>图桥正在自动重连。若云电脑刚重启，可让 GrokBot 启动已配对的图桥行情桥接。</small>':'';
        const wire=peer.transport==='已连接'&&peer.lastHeartbeatAt?'专线心跳 '+time(peer.lastHeartbeatAt):peer.transport!=='已连接'&&peer.lastDisconnect?'最近中断 '+time(peer.lastDisconnect.at)+' · '+peer.lastDisconnect.reason:'';
        return `<div class="source-card"><strong>${esc(peer.device)}${peer.transport?' · '+esc(peer.transport):''}</strong>${peer.connectionType?'<small>'+esc(peer.connectionType)+'</small>':''}${wire?'<small>'+esc(wire)+'</small>':''}${proof(peer.device)}<small>${last(recent)}</small>${verify}${recovery}</div>`;
      });
      panel.querySelector('[data-source-devices]').innerHTML=`<h3 class="device-heading">取数设备</h3><small>每个数据源优先使用近期回包稳定、数据新鲜的设备。线路超时会尝试备用设备，交易所限流时等待恢复。</small><div class="source-current-grid source-device-grid">${cards.join('')}</div>`;
    }
    if(!list.children.length)list.innerHTML=result.sources.map(s=>`<article class="source-market-row"><div><strong>${esc(s.exchange)}</strong><small>${s.type==='perpetual'?'USDT 永续':'现货'}</small></div><div data-bars></div><div data-quote></div><button type="button" class="quiet" data-open-venue="${esc(s.symbol)}" aria-label="打开 ${esc(s.symbol)}">打开</button></article>`).join('');
    result.sources.forEach((s,i)=>{
      list.children[i].querySelector('[data-bars]').innerHTML=observation(s.candles,'K 线');
      list.children[i].querySelector('[data-quote]').innerHTML=observation(s.quote,'报价');
    });
  }
  panel.onclick=event=>{
    const symbol=event.target.closest('[data-open-venue]')?.dataset.openVenue;
    if(symbol){dialog.close();void selectSymbol(symbol);}
  };
  const path='/api/market-sources?'+new URLSearchParams({base,interval});
  async function check(){
    if(button.disabled || !active())return;
    button.disabled=true;progress.textContent='正在检查六条通道的 K 线与报价…';
    try{const result=await api(path+'&check=1');if(active()){renderSources(result);lastRead=result.at;progress.textContent='各通道显示实际检测时间，15 秒内复用已有观测。';}}
    catch(error){if(active())progress.textContent='检测失败 · '+error.message;}
    finally{button.disabled=false;}
  }
  button.onclick=check;
  renderCurrent();
  renderSources({sources:['BITGET','GATE','KUCOIN'].flatMap(v=>['','.P'].map(s=>cryptoVenueInstrument(`${v}:${base}USDT${s}`)))});
  void check();
  let reading=false;
  const timer=setInterval(async()=>{
    if(!active()){clearInterval(timer);return;}
    renderCurrent();
    if(reading||button.disabled||Date.now()-lastRead<5000)return;
    reading=true;lastRead=Date.now();
    try{const status=await api(path);if(active()&&!button.disabled)renderSources(status);}
    catch(error){if(active())progress.textContent='读取状态失败 · '+error.message;}
    finally{reading=false;}
  },1000);
  dialog.addEventListener('close',()=>clearInterval(timer),{once:true});
}
