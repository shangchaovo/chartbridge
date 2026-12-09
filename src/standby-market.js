// 备用图使用独立的图表实例；原来的绘图、联机协作和警报都按原 symbol 处理。
export function createStandbyMarket({container,api,init,dispose,theme,retryPrimary,onChange}) {
  let session=null;
  function stop(){
    const s=session;if(!s)return;
    session=null;clearTimeout(s.timer);s.controller.abort();s.resize?.disconnect();
    if(s.chart)dispose(s.canvas);
    s.panel.remove();onChange();
  }
  async function refresh(s){
    if(session!==s)return;
    if(!document.hidden){
      try {
        const result=await api('/api/market-standby?'+new URLSearchParams({symbol:s.symbol,interval:s.interval}),{signal:s.controller.signal});
        if(session!==s)return;
        if(result.available){
          const data=result.market;
          s.value=data;s.live=true;
          s.heading.textContent=`自动备用 · ${data.symbol} · ${data.interval}`;
          s.detail.textContent=`${data.meta.providerName} · ${data.meta.device||'设备未记录'} · 最新价 ${data.quote.price} · 源时间 ${new Date(data.quote.timestamp).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})} 北京时间`;
          if(!s.chart){
            s.chart=init(s.canvas);s.chart.setStyles(theme());s.chart.setTimezone('UTC');
            s.resize=new ResizeObserver(()=>s.chart?.resize());s.resize.observe(s.canvas);
          }
          const precision=data.quote.price<1?6:data.quote.price<10?4:2;
          s.chart.setPriceVolumePrecision(precision,4);s.chart.applyNewData(data.candles,false);
          s.chart.scrollToRealTime();
        }else{
          s.live=false;s.detail.textContent=result.reason+(s.value?' · 上次备用快照已停止更新':'');
        }
      }catch(error){if(session===s){s.live=false;s.detail.textContent='备用查询失败 · '+error.message;}}
      if(session===s){onChange();if(Date.now()-s.lastRetry>=12000){s.lastRetry=Date.now();void retryPrimary();}}
    }
    if(session===s)s.timer=setTimeout(()=>refresh(s),8000);
  }
  function start(symbol,interval){
    if(session?.symbol===symbol&&session.interval===interval)return;
    stop();
    const panel=document.createElement('section');panel.className='standby-market';panel.setAttribute('aria-label','自动备用行情');
    panel.innerHTML='<div class="standby-head"><strong></strong><span></span><small></small></div><div class="standby-canvas"></div>';
    const s={symbol,interval,panel,heading:panel.querySelector('strong'),detail:panel.querySelector('span'),canvas:panel.lastElementChild,
      controller:new AbortController(),lastRetry:Date.now(),value:null};
    s.heading.textContent='正在寻找可用的同类市场';s.detail.textContent='正在比较交易所返回的行情时间。';
    panel.querySelector('small').textContent=`原市场 ${symbol} · 备用图只读 · 原市场恢复后自动返回`;
    container.append(panel);session=s;void refresh(s);
  }
  return {start,stop,get active(){return session;}};
}
