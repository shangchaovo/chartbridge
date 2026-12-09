import { openEventSource } from './event-source.js';

export class LiveFeed {
  constructor({event,status}){this.event=event;this.status=status;this.watchSources=[];this.generation=0;}
  connect(symbol,interval,symbols=[],secondaryInterval=null){
    const key=JSON.stringify([symbol,interval,symbols,secondaryInterval]);if(this.key===key&&this.source)return;this.close();this.key=key;
    const generation=this.generation,active=()=>generation===this.generation;
    const watch=[...new Set(symbols)].filter(s=>s!==symbol&&!s.startsWith('CSV:'));
    const open=(params,types)=>{
      const source=openEventSource(`/api/stream?${new URLSearchParams(params)}`,types);
      for(const type of types)source.addEventListener(type,message=>{if(!active())return;try{const data=JSON.parse(message.data);if(type==='status')this.status(data);else this.event(data);}catch{/* Ignore invalid records. */}});
      return source;
    };
    const dual=secondaryInterval&&secondaryInterval!==interval;
    this.source=open({symbol,interval,...(dual?{secondaryInterval}:{}),symbols:watch.splice(0,dual?48:49).join(',')},['candle','quote','status','alert']);
    while(watch.length)this.watchSources.push(open({quotesOnly:'1',symbols:watch.splice(0,50).join(',')},['quote']));
    this.source.onopen=()=>{if(active())this.status({provider:'connection',status:'connected'});};
    this.source.onerror=()=>{if(active())this.status({provider:'connection',status:'reconnecting',message:'连接中断，正在重新连接。'});};
  }
  close(){this.generation++;this.source?.close();for(const source of this.watchSources)source.close();this.watchSources=[];this.source=null;this.key=null;}
}
