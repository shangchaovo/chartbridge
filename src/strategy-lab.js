import { ema, sma, wilderRsi, macd } from './technical-indicators.js';

export const STRATEGIES = Object.freeze({
  'ema-cross': 'EMA 双均线', rsi: 'RSI 超买超卖', bollinger: '布林带回归', macd: 'MACD 交叉',
  supertrend: 'Supertrend 趋势', donchian: '唐奇安突破', 'rsi-pullback': '上升趋势 RSI 回撤',
  'keltner-breakout': '肯特纳突破', 'triple-ema': '三 EMA 趋势过滤', 'buy-hold': '买入持有',
});
export const LAB_DEFAULTS = Object.freeze({ fast: 12, slow: 26, period: 20, rsiPeriod: 14, oversold: 30, overbought: 70,
  multiplier: 2, initialCapital: 100000, feeBps: 10, slippageBps: 5, stopPct: 0, targetPct: 0, trailingPct: 0, atrStop: 0, maxHoldBars: 0 });
export function validateBars(bars) {
  if (!Array.isArray(bars) || bars.length < 3 || bars.length > 5000) throw new Error('需要 3 至 5000 根 K 线。');
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (![b.timestamp,b.open,b.high,b.low,b.close,b.volume].every(Number.isFinite) || b.open <= 0 || b.low <= 0 || b.high < Math.max(b.open,b.close) || b.low > Math.min(b.open,b.close) || b.volume < 0 || (i && b.timestamp <= bars[i-1].timestamp)) throw new Error('历史数据存在无效价格、重复时间或乱序。');
  }
}
export function labOptions(input = {}) {
  const c = { ...LAB_DEFAULTS, ...input };
  for (const k of Object.keys(LAB_DEFAULTS)) if (!Number.isFinite(c[k])) throw new Error(`${k} 必须是有限数字。`);
  for (const k of ['fast','slow','period','rsiPeriod']) if (!Number.isInteger(c[k]) || c[k] < 2 || c[k] > 500) throw new Error(`${k} 范围为 2 至 500。`);
  if (c.fast >= c.slow || c.oversold < 0 || c.overbought > 100 || c.oversold >= c.overbought || c.initialCapital <= 0 || c.initialCapital > 1e12 || c.multiplier <= 0 || c.multiplier > 20) throw new Error('策略周期、阈值或本金无效。');
  for (const k of ['feeBps','slippageBps']) if (c[k] < 0 || c[k] >= 1000) throw new Error('费率和滑点必须在 0 至 1000 bp 之间。');
  for (const k of ['stopPct','targetPct','trailingPct']) if (c[k] < 0 || c[k] >= 100) throw new Error('退出百分比必须在 0 至 100 之间。');
  if (c.atrStop < 0 || c.atrStop > 100 || !Number.isInteger(c.maxHoldBars) || c.maxHoldBars < 0 || c.maxHoldBars > 5000) throw new Error('ATR 或持仓期限无效。');
  return c;
}
export function atr(bars, period = 14) {
  let avg = null, sum = 0;
  return bars.map((b,i) => {
    const tr = i ? Math.max(b.high-b.low,Math.abs(b.high-bars[i-1].close),Math.abs(b.low-bars[i-1].close)) : b.high-b.low;
    if (i < period) { sum += tr; if (i === period-1) avg = sum / period; }
    else avg = (avg*(period-1)+tr)/period;
    return avg;
  });
}
export function strategySeries(bars, config = {}) {
  const c = labOptions(config), closes = bars.map(b=>b.close);
  const fast = ema(closes,c.fast), slow = ema(closes,c.slow), mid = sma(closes,c.period), e20 = ema(closes,c.period), s50 = sma(closes,50), s200 = sma(closes,200), e200 = ema(closes,200);
  const rsi = wilderRsi(closes,c.rsiPeriod), momentum = macd(closes,c.fast,c.slow,9), ranges = atr(bars,14);
  let upper = null, lower = null, direction = 1;
  return bars.map((b,i) => {
    const deviation = mid[i] === null ? null : Math.sqrt(closes.slice(i-c.period+1,i+1).reduce((s,x)=>s+(x-mid[i])**2,0)/c.period);
    const hi = i < c.period ? null : Math.max(...bars.slice(i-c.period,i).map(x=>x.high));
    const lo = i < c.period ? null : Math.min(...bars.slice(i-c.period,i).map(x=>x.low));
    const previousDirection = direction;
    if (ranges[i] !== null) {
      const u = (b.high+b.low)/2+c.multiplier*ranges[i], l = (b.high+b.low)/2-c.multiplier*ranges[i];
      const pu = upper, pl = lower;
      upper = pu === null || u < pu || bars[i-1]?.close > pu ? u : pu;
      lower = pl === null || l > pl || bars[i-1]?.close < pl ? l : pl;
      if (pu !== null && b.close > pu) direction = 1;
      else if (pl !== null && b.close < pl) direction = -1;
    }
    const crossUp = i > 0 && slow[i-1] !== null && fast[i-1] !== null && fast[i] > slow[i] && fast[i-1] <= slow[i-1];
    const crossDown = i > 0 && slow[i-1] !== null && fast[i-1] !== null && fast[i] < slow[i] && fast[i-1] >= slow[i-1];
    const mh = momentum[i].macd, pmh = momentum[i-1]?.macd;
    return { timestamp:b.timestamp,close:b.close,rsi:rsi[i],emaFast:fast[i],emaSlow:slow[i],sma200:s200[i],atr:ranges[i],macd:mh,
      signals: {
        'ema-cross': [crossUp,crossDown], rsi:[rsi[i] !== null && rsi[i] <= c.oversold,rsi[i] !== null && rsi[i] >= c.overbought],
        bollinger:[deviation !== null && b.close < mid[i]-c.multiplier*deviation,mid[i] !== null && b.close >= mid[i]],
        macd:[mh !== null && pmh != null && mh > 0 && pmh <= 0,mh !== null && pmh != null && mh < 0 && pmh >= 0],
        supertrend:[ranges[i] !== null && previousDirection < 0 && direction > 0,ranges[i] !== null && previousDirection > 0 && direction < 0],
        donchian:[hi !== null && b.close > hi,lo !== null && b.close < lo],
        'rsi-pullback':[s200[i] !== null && s50[i] > s200[i] && rsi[i] <= c.oversold,rsi[i] !== null && (rsi[i] >= c.overbought || (s200[i] !== null && b.close < s200[i]))],
        'keltner-breakout':[ranges[i] !== null && e20[i] !== null && b.close > e20[i]+c.multiplier*ranges[i],e20[i] !== null && b.close < e20[i]],
        'triple-ema':[e200[i] !== null && b.close > e200[i] && crossUp,crossDown || (e200[i] !== null && b.close < e200[i])],
        'buy-hold':[true,false],
      } };
  });
}

// Signals use closed bars. A new position always fills at the next open.
// The previous bar's high is the latest information allowed to tighten a trailing stop.
export function simulateStrategy(bars, strategy, input = {}, { start = 0, end = bars.length, series } = {}) {
  validateBars(bars); if (!(strategy in STRATEGIES)) throw new Error('未知策略。');
  const c = labOptions(input);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > bars.length || end-start < 3) throw new Error('测试窗口无效。');
  const values = series || strategySeries(bars.slice(0,end),c), fee=c.feeBps/10000, slip=c.slippageBps/10000;
  let cash=c.initialCapital, position=null, pending=null, peak=c.initialCapital, maxDrawdown=0, totalFees=0, exposureBars=0;
  const trades=[],equity=[];
  function exit(i,reference,reason) {
    const price=reference*(1-slip), proceeds=position.quantity*price, cost=proceeds*fee;
    cash+=proceeds-cost; totalFees+=cost;
    trades.push({...position,exitTimestamp:bars[i].timestamp,exitBarIndex:i,exitPrice:price,exitFee:cost,pnl:proceeds-cost-position.cost,returnPct:(proceeds-cost)/position.cost-1,exitReason:reason,forcedExit:reason==='end-of-data',holdBars:i-position.entryBarIndex});
    position=null;
  }
  for (let i=start;i<end;i++) {
    const b=bars[i];
    if (pending === 'buy' && !position) {
      const price=b.open*(1+slip), quantity=cash/(price*(1+fee)), entryFee=quantity*price*fee;
      position={entryTimestamp:b.timestamp,entryBarIndex:i,signalTimestamp:bars[i-1].timestamp,entryPrice:price,quantity,cost:cash,entryFee,peak:price,atr:values[i-1].atr};
      totalFees+=entryFee;cash=0;
    } else if (pending === 'sell' && position) exit(i,b.open,'signal');
    pending=null;
    if (position) {
      exposureBars++;
      const stops=[c.stopPct?position.entryPrice*(1-c.stopPct/100):null,c.trailingPct?position.peak*(1-c.trailingPct/100):null,c.atrStop&&position.atr!==null?position.entryPrice-c.atrStop*position.atr:null].filter(x=>x!==null && x>0);
      const stop=stops.length?Math.max(...stops):null,target=c.targetPct?position.entryPrice*(1+c.targetPct/100):null;
      // Gaps fill at the open. If both levels occur inside one candle, stop wins.
      if (stop !== null && b.open <= stop) exit(i,b.open,'gap-stop');
      else if (target !== null && b.open >= target) exit(i,b.open,'gap-target');
      else if (stop !== null && b.low <= stop) exit(i,stop,'stop');
      else if (target !== null && b.high >= target) exit(i,target,'target');
      else if (i === end-1) exit(i,b.close,'end-of-data');
      else position.peak=Math.max(position.peak,b.high);
    }
    const value=cash+(position?position.quantity*b.close:0);peak=Math.max(peak,value);const drawdown=(peak-value)/peak;maxDrawdown=Math.max(maxDrawdown,drawdown);
    equity.push({timestamp:b.timestamp,equity:value,drawdown});
    if (i < end-1) {
      const [buy,sell]=values[i].signals[strategy];
      if (position && (sell || (c.maxHoldBars && i-position.entryBarIndex+1 >= c.maxHoldBars))) pending='sell';
      else if (!position && buy && !(strategy==='buy-hold' && trades.length)) pending='buy';
    }
  }
  const grossProfit=trades.reduce((s,t)=>s+Math.max(0,t.pnl),0),grossLoss=-trades.reduce((s,t)=>s+Math.min(0,t.pnl),0);
  const finalEquity=equity.at(-1).equity;
  return { strategy,label:STRATEGIES[strategy],options:c,from:bars[start].timestamp,to:bars[end-1].timestamp,bars:end-start,trades,equity,
    metrics:{initialCapital:c.initialCapital,finalEquity,totalReturn:finalEquity/c.initialCapital-1,netProfit:finalEquity-c.initialCapital,maxDrawdown,tradeCount:trades.length,winRate:trades.length?trades.filter(t=>t.pnl>0).length/trades.length:null,profitFactor:grossLoss?grossProfit/grossLoss:null,totalFees,exposureBars},
    warnings:[...(trades.length<10?['完成交易少于 10 笔，统计样本不足。']:[]),'长仓全仓研究；双边费用和滑点；同柱止损优先；期末清算；不含杠杆、融券、换汇或交易所整手规则。'] };
}
export function compareStrategies(bars, input = {}) {
  validateBars(bars);const c=labOptions(input.options),strategies=input.strategies||Object.keys(STRATEGIES),series=strategySeries(bars,c);
  if (!strategies.length || strategies.length>11 || strategies.some(s=>!(s in STRATEGIES))) throw new Error('策略列表无效。');
  return {kind:'compare',results:[...new Set(strategies)].map(s=>simulateStrategy(bars,s,c,{series})).sort((a,b)=>b.metrics.totalReturn-a.metrics.totalReturn),warnings:['同一历史区间的排序仅用于比较，不是样本外收益预测。']};
}
export function walkForward(bars,input={}) {
  validateBars(bars); const train=input.trainBars??250,test=input.testBars??100;
  const strategies=input.strategies||Object.keys(STRATEGIES).filter(s=>s!=='buy-hold');
  if (!Number.isInteger(train)||!Number.isInteger(test)||train<30||test<10||train+test>bars.length||strategies.length<1||strategies.length>10) throw new Error('滚动窗口需要至少 30 根训练和 10 根测试数据，且不超过样本长度。');
  const c=labOptions(input.options),windows=[];let capital=c.initialCapital;
  // Bounded, expanding training windows; selection never sees the next test slice.
  for (let split=train;split+test<=bars.length && windows.length<20;split+=test) {
    const training=bars.slice(0,split),rank=compareStrategies(training,{options:c,strategies}).results.filter(r=>r.metrics.tradeCount>=2);
    const selected=rank[0];
    if (!selected) { windows.push({trainFrom:bars[0].timestamp,trainTo:bars[split-1].timestamp,testFrom:bars[split].timestamp,testTo:bars[split+test-1].timestamp,skipped:true,reason:'训练区间没有完成至少两笔交易的候选策略。'});continue; }
    const result=simulateStrategy(bars.slice(0,split+test),selected.strategy,{...c,initialCapital:capital},{start:split,end:split+test});capital=result.metrics.finalEquity;
    windows.push({trainFrom:bars[0].timestamp,trainTo:bars[split-1].timestamp,testFrom:bars[split].timestamp,testTo:bars[split+test-1].timestamp,selected: selected.strategy,trainingReturn:selected.metrics.totalReturn,testReturn:result.metrics.totalReturn,result});
  }
  return {kind:'walk-forward',trainBars:train,testBars:test,windows,unusedBars:bars.length-(train+windows.length*test),initialCapital:c.initialCapital,finalEquity:capital,totalReturn:capital/c.initialCapital-1,warnings:['每段只用此前训练数据选策略；测试从空仓开始，指标沿用训练数据预热；窗口末尾清算。','最多 20 个完整测试窗口；未完成窗口不计入结果。']};
}
