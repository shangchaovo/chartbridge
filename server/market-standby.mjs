import { standbyCryptoMarkets, cryptoVenueInstrument } from '../src/crypto-venues.js';

// 备用图有自己的 symbol、行情和缓存。原标的的图表操作与价格提醒仍由原标的驱动。
export function createMarketStandby({catalog,candles}) {
  const pending=new Map();
  return async function standby(symbol,interval) {
    const key=symbol+'|'+interval;
    if(pending.has(key))return pending.get(key);
    const work=async()=>{
      const list=catalog(),item=cryptoVenueInstrument(symbol)||list.find(v=>v.symbol===symbol);
      const choices=standbyCryptoMarkets(item);
      if(!choices.length)return {available:false,requestedSymbol:symbol,reason:'该市场没有已核实的同类备用标的。'};
      const candidates=[];
      const jobs=choices.map(async choice=>{
        const data=await candles(new URLSearchParams({symbol:choice.symbol,interval,limit:'120',refresh:'1'}));
        const last=data.candles.at(-1),now=Date.now();
        if(data.symbol!==choice.symbol||data.meta.cache==='stale'||!last||last.closeTime<now-60000||
           !(data.quote?.price>0)||!Number.isFinite(data.quote.timestamp)||Math.abs(now-data.quote.timestamp)>60000||
           data.meta.quoteSource?.feedType==='candle-close')throw Error('备用数据尚不够新。');
        candidates.push(data);
        return data;
      });
      try {await Promise.any(jobs);} catch {return {available:false,requestedSymbol:symbol,reason:'同类备用市场暂未返回新鲜行情。'};}
      await Promise.race([Promise.allSettled(jobs),new Promise(resolve=>setTimeout(resolve,180))]);
      candidates.sort((a,b)=>b.candles.at(-1).timestamp-a.candles.at(-1).timestamp || b.quote.timestamp-a.quote.timestamp);
      return {available:true,requestedSymbol:symbol,market:candidates[0],checkedAt:Date.now()};
    };
    const task=work().finally(()=>pending.delete(key));pending.set(key,task);return task;
  };
}
