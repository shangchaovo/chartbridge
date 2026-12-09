export function candleChange(candles, bar) {
  if(!Number.isFinite(bar?.timestamp)||!Number.isFinite(bar?.close))return {change:null,percent:null};
  let lo=0,hi=candles.length;
  while(lo<hi){const mid=Math.floor((lo+hi)/2);if(candles[mid].timestamp<bar.timestamp)lo=mid+1;else hi=mid;}
  const previous=lo>0&&candles[lo]?.timestamp===bar.timestamp?candles[lo-1].close:null;
  if(!Number.isFinite(previous))return {change:null,percent:null};
  const change=bar.close-previous;
  return {change,percent:previous!==0?change/Math.abs(previous)*100:null};
}
