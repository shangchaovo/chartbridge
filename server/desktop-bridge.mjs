import { Worker } from 'node:worker_threads';
import { z } from 'zod';
const short=z.string().max(200),source=z.string().max(200000),empty=z.object({}).strict();
const def=(module,method,label,shape={},write=false)=>({module,method,label,write,schema:z.object(shape).strict()});
export const desktopActions={
  state:def('chart','getState','当前图表'),symbol:def('chart','setSymbol','切换品种',{symbol:short},true),timeframe:def('chart','setTimeframe','切换周期',{timeframe:z.enum(['1','5','15','30','60','240','D','W'])},true),
  bars:def('data','getOhlcv','读取 K 线',{count:z.number().int().min(2).max(5000).default(500)}),strategy:def('data','getStrategyResults','策略报告'),trades:def('data','getTrades','交易明细',{max_trades:z.number().int().min(1).max(1000).default(100)}),equity:def('data','getEquity','权益曲线'),
  'pine-read':def('pine','getSource','读取 Pine'), 'pine-write':def('pine','setSource','写入 Pine 编辑器',{source},true), 'pine-compile':def('pine','smartCompile','编译并添加至图表',{},true), 'pine-errors':def('pine','getErrors','编译错误'), 'pine-console':def('pine','getConsole','Pine 日志'), 'pine-save':def('pine','save','请求保存 Pine',{},true), 'pine-list':def('pine','listScripts','我的脚本'), 'pine-source':def('pine','readScript','读取指定脚本',{name:short}),'pine-check':def('pine','analyze','静态检查',{source}),
  tabs:def('tab','list','窗口与标签'), 'tab-switch':def('tab','switchTab','切换标签',{index:z.number().int().min(0).max(50)},true),'tab-new':def('tab','newTab','新建标签',{name:short.optional(),layout:short.optional()},true),
  panes:def('pane','list','分屏状态'),'pane-layout':def('pane','setLayout','分屏布局',{layout:z.enum(['s','2h','2v','2-1','1-2','3h','3v','4','6','8'])},true),layouts:def('ui','layoutList','保存的布局'),'layout-open':def('ui','layoutSwitch','打开布局',{name:short},true),
  'replay-status':def('replay','status','回放状态'),'replay-start':def('replay','start','开始回放',{date:z.string().regex(/^\d{4}-\d{2}-\d{2}(T[0-9:.+-]+Z?)?$/)},true),'replay-step':def('replay','step','回放下一根',{},true),'replay-play':def('replay','autoplay','自动回放',{speed:z.enum(['100','143','200','300','1000','2000','3000','5000','10000']).transform(Number)},true),'replay-stop':def('replay','stop','退出回放',{},true),
  drawings:def('drawing','listDrawings','图形列表'),'drawing-get':def('drawing','getProperties','图形坐标与样式',{entity_id:short}),
  watchlist:def('watchlist','get','读取自选'),'watchlist-add':def('watchlist','add','加入自选',{symbol:short},true),
  alerts:def('alerts','list','读取警报'),capture:def('capture','capturePreview','图表截图',{region:z.enum(['chart','full']).default('chart')}),
};
export class DesktopBridge {
  constructor(config){this.config=config;this.busy=false;}
  catalog(){return Object.entries(desktopActions).map(([id,a])=>({id,label:a.label,write:a.write,fields:Object.entries(a.schema.shape).map(([name,type])=>({name,type:name==='source'?'source':['count','index','max_trades'].includes(name)?'number':'text'}))}));}
  async status(){
    const port=this.config().desktopPort;
    try{
      const response=await fetch(`http://127.0.0.1:${port}/json/list`,{signal:AbortSignal.timeout(2000)});
      if(!response.ok)throw new Error('Desktop target discovery failed');
      const targets=await response.json();
      const tabs=targets.filter(target=>target.type==='page'&&typeof target.id==='string'&&/^https:\/\/(?:[a-z]+\.)?tradingview\.com\/chart\//i.test(target.url))
        .map(({id,title,url})=>({id,title,url}));
      return {connected:tabs.length>0,port,tabs,message:tabs.length?'已发现 TradingView 图表。':`调试端口 ${port} 没有可读取的 TradingView 图表。请打开图表，或在接入设置中改用其他本机调试端口。`};
    }catch{return {connected:false,port,tabs:[],message:`请以 --remote-debugging-port=${port} 启动本机 TradingView Desktop，并打开图表。`};}
  }
  async run(action,input={},targetId){
    const entry=desktopActions[action];if(!entry)throw Object.assign(new Error('不支持的 Desktop 操作。'),{status:400});
    const args=entry.schema.safeParse(input);if(!args.success)throw Object.assign(new Error('Desktop 参数无效：'+args.error.issues[0].message),{status:400});
    if(this.busy)throw Object.assign(new Error('另一个 Desktop 操作正在执行。'),{status:409});
    if(action!=='pine-check'){const status=await this.status();if(!status.connected)throw Object.assign(new Error(status.message),{status:422});if(targetId&&!status.tabs.some(t=>t.id===targetId))throw Object.assign(new Error('所选图表已关闭。'),{status:409});targetId ||= status.tabs[0].id;}
    if(this.busy)throw Object.assign(new Error('另一个 Desktop 操作正在执行。'),{status:409});
    this.busy=true;
    try{return await this.runWorker(entry,args.data,targetId);}finally{this.busy=false;}
  }
  async importSnapshot(){
    const status=await this.status();
    if(!status.connected)return {lists:[],charts:[],warnings:[`当前未连接 TradingView Desktop，标注仅能从现有缓存读取。${status.message}`]};
    if(this.busy)return {lists:[],charts:[],warnings:['Desktop 正在执行其他操作，稍后可重新导入图表标注。']};
    this.busy=true;
    try{
      const snapshot={lists:[],charts:[],warnings:[]};
      const entry={module:'tv-import',method:'readDesktopImportSnapshot'};
      const tabs=status.tabs.slice(0,24);
      for(let start=0;start<tabs.length;start+=4){
        const group=tabs.slice(start,start+4);
        const results=await Promise.allSettled(group.map(tab=>this.runWorker(entry,{title:tab.title,url:tab.url,targetId:tab.id},tab.id,8500)));
        for(const [index,result] of results.entries()){
          if(result.status==='fulfilled'){
            snapshot.lists.push(...result.value.lists);snapshot.charts.push(...result.value.charts);
            if(!result.value.charts.length)snapshot.warnings.push(`图表标签 ${start+index+1} 尚未读到图表。`);
          }else snapshot.warnings.push(`图表标签 ${start+index+1} 读取失败，可在图表加载完成后重试。`);
        }
      }
      if(status.tabs.length>tabs.length)snapshot.warnings.push('本次读取前 24 个已打开的图表标签。');
      return snapshot;
    }finally{this.busy=false;}
  }
  runWorker(entry,args,targetId,timeout=45000){
    return new Promise((resolve,reject)=>{
      const worker=new Worker(new URL('./desktop-worker.mjs',import.meta.url),{execArgv:[],workerData:{module:entry.module,method:entry.method,args,targetId},env:{TV_CDP_HOST:'127.0.0.1',TV_CDP_PORT:String(this.config().desktopPort)},stdout:true,stderr:true,resourceLimits:{maxOldGenerationSizeMb:128}});worker.stdout.resume();worker.stderr.resume();let done=false;
      const finish=(e,value)=>{if(done)return;done=true;clearTimeout(timer);void worker.terminate();e?reject(e):resolve(value);};
      const timer=setTimeout(()=>finish(Object.assign(new Error('Desktop 操作超时。请核对目标窗口后再操作，未自动重试写入。'),{status:504})),timeout);
      worker.once('message',v=>v.error?finish(new Error(v.error)):finish(null,v.result));worker.once('error',()=>finish(new Error('Desktop 工作线程异常。')));worker.once('exit',()=>{if(!done)finish(new Error('Desktop 操作未返回结果。'));});
    });
  }
}
