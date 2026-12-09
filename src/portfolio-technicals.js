import {INTERVAL_MS} from './bar-countdown.js';
import {isBinPerpSymbol} from './crypto-venues.js';
import {ema, wilderRsi} from './technical-indicators.js';
import {analyzeChart} from './ta-engine/index.js';

const WINDOW = 240;
// The chart's stream status uses the same 5-second bound for exchange clock skew.
const MAX_SOURCE_CLOCK_LEAD_MS = 5_000;
const schools = {trend:'趋势与关键位', wyckoff:'威科夫', chan:'缠论', wave:'波浪理论', smc:'SMC'};
const format = new Intl.NumberFormat('zh-CN',{maximumSignificantDigits:10,useGrouping:false});
const price = n => format.format(n);
const level = (label,priceValue,time) => ({label,price:priceValue,time});
const study = (id,status,summary,levels=[],invalidation='',extra={}) => ({id,label:schools[id],status,summary,levels,invalidation,...extra});
const missing = (id,why) => study(id,'insufficient',why);
const emptyMetrics = () => ({ema5:null,ema20:null,rsi14:null,volumeRatio20:null,rangeHigh20:null,rangeLow20:null});

function validBar(b) {
  return b && [b.timestamp,b.open,b.high,b.low,b.close].every(Number.isFinite) && b.timestamp>0 &&
    b.high>=Math.max(b.open,b.close) && b.low<=Math.min(b.open,b.close);
}
function ohlcv(b) {
  return {timestamp:b.timestamp,open:b.open,high:b.high,low:b.low,close:b.close,
    volume:Number.isFinite(b.volume)&&b.volume>=0 ? b.volume : null};
}
function extrema(bars,field,high) {
  return bars.reduce((best,b)=>(high ? b[field]>=best[field] : b[field]<=best[field])?b:best);
}

// 只从最近一个有连续、已收盘记录的窗口计算指标。明确标为未收盘的旧快照不能靠时钟自动转正。
function windowFor(input,interval,now,continuous,meta) {
  const span = INTERVAL_MS[interval], warnings = [];
  const future = input.some(b => b?.timestamp > now);
  // Keep invalid interior records as a boundary. Dropping them here would join two unrelated histories.
  const rows = input.filter(b => !(b?.timestamp > now)).slice(-WINDOW);
  const timed = rows.filter(b => Number.isFinite(b?.timestamp));
  if (future) warnings.push('已排除未来开盘的 K 线。');
  const gapCount = continuous ? timed.slice(1).filter((b, i) => {
    const delta = b.timestamp - timed[i].timestamp;
    return delta > 0 && delta !== span;
  }).length : 0;
  const sourceReportedGap = meta.historyGap === true || meta.gapCount > 0;
  if (gapCount) warnings.push(`最近 ${rows.length} 根内有 ${gapCount} 处时间缺口，指标从最后一个缺口之后计算。`);
  else if (sourceReportedGap && continuous) {
    warnings.push(`行情源的完整历史有空档，当前 ${timed.length} 根的开盘时间连续。`);
  } else if (sourceReportedGap) {
    warnings.push('行情源的完整历史有空档，此市场需要交易时段资料才能定位缺口。');
  }
  let closed = [], forming = null, invalid = false, unconfirmed = false, previousTime = null;
  for (let i = 0; i < rows.length; i++) {
    const b = rows[i], hasNext = i + 1 < rows.length;
    if (Number.isFinite(b?.timestamp)) {
      if (previousTime !== null && b.timestamp <= previousTime) {
        warnings.push('样本时间重复或乱序，无法确认各根先后关系。');
        return {closed:[], forming:null, warnings, gapCount, limited:true};
      }
      if (continuous && previousTime !== null && b.timestamp - previousTime !== span) closed = [];
      previousTime = b.timestamp;
    }
    const deadline = Number.isFinite(b?.closeTime) ? b.closeTime + 1 : b?.timestamp + span;
    const receivedOpenTick = !hasNext && b?.closed === false && now < deadline &&
      Number.isFinite(b.receivedAt) && b.receivedAt >= b.timestamp && b.receivedAt <= now &&
      b.sourceTime - b.receivedAt <= MAX_SOURCE_CLOCK_LEAD_MS;
    if (!validBar(b) || (b.sourceTime > now && !receivedOpenTick) || b.receivedAt > now ||
        (Number.isFinite(b.closeTime) && b.closeTime < b.timestamp)) {
      if (hasNext) closed = [];
      invalid = true;
      continue;
    }
    const bar = ohlcv(b);
    const fetchedAfterClose = Number.isFinite(meta.fetchedAt) && meta.fetchedAt >= deadline && meta.fetchedAt <= now;
    const sessionClosed = b.closed === true && !continuous && !Number.isFinite(b.closeTime);
    const ended = sessionClosed || now >= deadline;
    if (ended && (b.closed === true || (b.closed !== false && (hasNext || fetchedAfterClose)))) {
      closed.push(bar);
    } else if (!hasNext && !ended) {
      forming = bar;
    } else {
      if (hasNext) closed = [];
      unconfirmed = true;
    }
  }
  if (invalid) warnings.push('已排除无效或晚于观察时刻的记录，指标只取连续有效样本。');
  if (unconfirmed) warnings.push('部分记录缺少最终收盘证据，已从确认计算中排除。');
  if (forming) warnings.push('正在形成的 K 线单列，结构确认使用已收盘 K 线。');
  return {closed, forming, warnings, gapCount, limited:future || invalid || unconfirmed || (sourceReportedGap && !continuous)};
}

function indicators(bars) {
  const closes = bars.map(b => b.close);
  const last = bars.at(-1), prior = bars.slice(-21, -1);
  const metrics = emptyMetrics();
  metrics.ema5 = ema(closes, 5).at(-1) ?? null;
  metrics.ema20 = ema(closes, 20).at(-1) ?? null;
  metrics.rsi14 = wilderRsi(closes, 14).at(-1) ?? null;
  if (prior.length !== 20) return {metrics, upper:null, lower:null};
  const upper = extrema(prior, 'high', true), lower = extrema(prior, 'low', false);
  metrics.rangeHigh20 = upper.high;
  metrics.rangeLow20 = lower.low;
  if (prior.every(b => b.volume !== null) && last.volume !== null) {
    const average = prior.reduce((v, b) => v + b.volume / 20, 0);
    if (average > 0) metrics.volumeRatio20 = last.volume / average;
  }
  return {metrics, upper, lower};
}

function formatInvalidation(inv) {
  if (!inv) return '';
  if (typeof inv === 'string') return inv.slice(0, 180);
  if (typeof inv === 'object') {
    if (inv.reason) return String(inv.reason).slice(0, 180);
    if (Number.isFinite(inv.price)) return `结构失效位 ${price(inv.price)}`;
  }
  return '';
}

function mapKeyLevels(keyLevels, fallbackTs, basisTs) {
  if (!Array.isArray(keyLevels)) return [];
  const out = [];
  for (const item of keyLevels) {
    const val = Number(item?.price ?? item?.value);
    if (!Number.isFinite(val)) continue;
    const rawTs = Number(item?.timestamp ?? item?.time ?? fallbackTs);
    const ts = Number.isSafeInteger(rawTs) && rawTs > 0 ? Math.min(rawTs, basisTs) : basisTs;
    out.push(level(String(item.label || item.role || '关键位').slice(0, 28), val, ts));
    if (out.length >= 6) break;
  }
  return out;
}

function mapStatus(theoryResult, minBars, count) {
  if (count < minBars) return 'insufficient';
  if (!theoryResult) return 'insufficient';
  if (theoryResult.regime === 'insufficient' || theoryResult.bias === 'insufficient') return 'insufficient';
  const hasSignals = Array.isArray(theoryResult.signals) && theoryResult.signals.length > 0;
  if (hasSignals || (Number(theoryResult.confidence) >= 0.45 && theoryResult.direction !== 0)) return 'candidate';
  return 'observed';
}

// Legacy short-window helpers for deterministic micro-sample edge cases (3-25 bars)
function microSwings(bars) {
  const raw=[];
  for(let i=2;i+2<bars.length;i++){
    const b=bars[i],others=[bars[i-2],bars[i-1],bars[i+1],bars[i+2]];
    const high=others.every(x=>b.high>x.high),low=others.every(x=>b.low<x.low);
    if(high===low)continue;
    raw.push({dir:high?1:-1,price:high?b.high:b.low,time:b.timestamp,i,confirmed:i+2});
  }
  return raw;
}
function alternated(raw) {
  const pivots=[];
  for(const p of raw){
    const prev=pivots.at(-1);
    if(!prev||prev.dir!==p.dir)pivots.push(p);
    else if(p.dir*(p.price-prev.price)>0)pivots[pivots.length-1]=p;
  }
  return pivots;
}

function adaptTrendStudy(bars, m, engineTheory, basisTs) {
  if (m.ema20 === null) return missing('trend', '趋势比较需要至少 20 根连续已收盘 K 线。');
  if (engineTheory && engineTheory.summary) {
    const lvls = mapKeyLevels(engineTheory.keyLevels, basisTs, basisTs);
    return study(
      'trend',
      mapStatus(engineTheory, 20, bars.length),
      engineTheory.summary,
      lvls.length ? lvls : [level('EMA5', m.ema5, basisTs), level('EMA20', m.ema20, basisTs)],
      formatInvalidation(engineTheory.invalidation) || '下一次收盘后重新核对趋势与关键位。',
      {
        bias: engineTheory.bias,
        direction: engineTheory.direction,
        confidence: engineTheory.confidence,
        regime: engineTheory.regime,
        headline: engineTheory.headline,
        signals: engineTheory.signals,
        evidence: engineTheory.evidence,
        marks: engineTheory.marks || [],
        details: engineTheory.details,
      },
    );
  }
  const b = bars.at(-1), direction = m.ema5 > m.ema20 ? '高于' : m.ema5 < m.ema20 ? '低于' : '等于';
  const volume = m.volumeRatio20 === null ? '量比待确认' : `成交量为前 20 根均量的 ${price(m.volumeRatio20)} 倍`;
  return study('trend', 'observed', `EMA5 ${price(m.ema5)} ${direction} EMA20 ${price(m.ema20)}，RSI14 ${price(m.rsi14)}。${volume}。`,
    [level('EMA5', m.ema5, b.timestamp), level('EMA20', m.ema20, b.timestamp)],
    '下一次收盘后重新比较两条均线。');
}

function adaptWyckoffStudy(bars, upper, lower, engineTheory, basisTs) {
  if (!lower) return missing('wyckoff', '需要最新收盘和此前 20 根已收盘 K 线建立参考区间。');
  const last = bars.at(-1), top = upper.high, floor = lower.low;
  const reclaimed = last.close >= floor && last.close <= top;
  const boxLevels = [level('前20根区间上沿', top, upper.timestamp), level('前20根区间下沿', floor, lower.timestamp)];
  // Engulfing bar piercing both ends of the reference range: OHLC cannot determine order.
  if (reclaimed && last.low < floor && last.high > top) {
    return study('wyckoff', 'observed', '同一根 K 线越过区间两端后收回区间。OHLC 无法确定触及先后，方向待确认。', boxLevels, '', {
      bias: 'neutral', direction: 0, marks: engineTheory?.marks || [],
    });
  }
  // Short-window (<26 bars) Spring/UT fallback when dynamic TR needs more history
  const engineHasStructure = Boolean(engineTheory && engineTheory.details?.tradingRange && bars.length >= 26);
  if (!engineHasStructure) {
    if (reclaimed && last.low < floor) {
      return study('wyckoff', 'candidate', `最低触及 ${price(last.low)}，收盘回到前 20 根区间，属于 Spring 候选。吸筹阶段仍待更大结构与后续测试验证。`,
        [...boxLevels, level('下探低点', last.low, last.timestamp)],
        `后续收盘重新跌破 ${price(floor)} 时，收回下沿的条件失效。`,
        { bias: 'bullish', direction: 1, headline: 'Spring 候选（短窗口区间收回）', marks: engineTheory?.marks || [] });
    }
    if (reclaimed && last.high > top) {
      return study('wyckoff', 'candidate', `最高触及 ${price(last.high)}，收盘回落到前 20 根区间，属于 Upthrust 候选。派发阶段仍待更大结构与后续测试验证。`,
        [...boxLevels, level('上探高点', last.high, last.timestamp)],
        `后续收盘重新站上 ${price(top)} 时，跌回上沿的条件失效。`,
        { bias: 'bearish', direction: -1, headline: 'Upthrust 候选（短窗口区间收回）', marks: engineTheory?.marks || [] });
    }
    const where = last.close > top ? '高于上沿' : last.close < floor ? '低于下沿' : '仍在区间内';
    return study('wyckoff', 'observed', engineTheory?.summary || `前 20 根价格区间为 ${price(floor)} 至 ${price(top)}，最新收盘${where}。阶段划分仍需测试和成交量证据。`,
      mapKeyLevels(engineTheory?.keyLevels, basisTs, basisTs).length ? mapKeyLevels(engineTheory.keyLevels, basisTs, basisTs) : boxLevels,
      formatInvalidation(engineTheory?.invalidation),
      { bias: engineTheory?.bias || 'neutral', direction: engineTheory?.direction || 0, confidence: engineTheory?.confidence, regime: engineTheory?.regime, headline: engineTheory?.headline, marks: engineTheory?.marks || [], details: engineTheory?.details });
  }
  const lvls = mapKeyLevels(engineTheory.keyLevels, basisTs, basisTs);
  return study(
    'wyckoff',
    mapStatus(engineTheory, 21, bars.length),
    engineTheory.summary,
    lvls.length ? lvls : boxLevels,
    formatInvalidation(engineTheory.invalidation),
    {
      bias: engineTheory.bias,
      direction: engineTheory.direction,
      confidence: engineTheory.confidence,
      regime: engineTheory.regime,
      headline: engineTheory.headline,
      signals: engineTheory.signals,
      evidence: engineTheory.evidence,
      marks: engineTheory.marks || [],
      details: engineTheory.details,
    },
  );
}

function adaptChanStudy(bars, engineTheory, basisTs) {
  if (bars.length < 10) {
    const merged=[];
    let direction=0;
    for(const b of bars){
      const next={high:b.high,low:b.low,ht:b.timestamp,lt:b.timestamp};
      const prev=merged.at(-1);
      if(!prev){merged.push(next);continue;}
      const included=(next.high<=prev.high && next.low>=prev.low)||(next.high>=prev.high && next.low<=prev.low);
      if(!included){direction=next.high>prev.high?1:-1;merged.push(next);continue;}
      if(!direction){merged[merged.length-1]=next;continue;}
      if(direction*(next.high-prev.high)>=0){prev.high=next.high;prev.ht=next.ht;}
      if(direction*(next.low-prev.low)>=0){prev.low=next.low;prev.lt=next.lt;}
    }
    if(merged.length<3)return missing('chan','方向包含合并后不足三根独立 K 线，等待分型。');
    const pts=[];
    for(let i=1;i+1<merged.length;i++){
      const [a,b,c]=merged.slice(i-1,i+2);
      if(b.high>a.high&&b.high>c.high&&b.low>a.low&&b.low>c.low)pts.push({i,dir:1,price:b.high,time:b.ht});
      if(b.low<a.low&&b.low<c.low&&b.high<a.high&&b.high<c.high)pts.push({i,dir:-1,price:b.low,time:b.lt});
    }
    if(!pts.length)return study('chan','observed','包含合并后，尚未观察到左右两侧均已收盘的严格顶底分型。');
    const latest=pts.at(-1);
    return study('chan','observed',`包含合并后最近确认${latest.dir===1?'顶':'底'}分型 ${price(latest.price)}。下一笔等待间距足够的反向分型。`,
      [level(latest.dir===1?'顶分型':'底分型',latest.price,latest.time)]);
  }
  const fractals = engineTheory?.details?.fractals || [];
  const strokes = engineTheory?.details?.strokes || [];
  if (!engineTheory || (engineTheory.details?.mergedCount ?? bars.length) < 3) {
    return missing('chan', '方向包含合并后不足三根独立 K 线，等待分型。');
  }
  // Short-window single fractal preservation
  if (!strokes.length && fractals.length) {
    const latest = fractals.at(-1);
    const isTop = latest.type === 'top' || latest.dir === 1 || latest.top === true;
    const ts = Math.min(latest.timestamp ?? latest.time ?? basisTs, basisTs);
    return study('chan', 'observed', `包含合并后最近确认${isTop ? '顶' : '底'}分型 ${price(latest.price)}。下一笔等待间距足够的反向分型。`,
      [level(isTop ? '顶分型' : '底分型', latest.price, ts)],
      formatInvalidation(engineTheory.invalidation),
      { bias: engineTheory.bias || 'neutral', direction: engineTheory.direction || 0, headline: engineTheory.headline, marks: engineTheory.marks || [], details: engineTheory.details });
  }
  const lvls = mapKeyLevels(engineTheory.keyLevels, basisTs, basisTs);
  return study(
    'chan',
    strokes.length ? (engineTheory.details?.activeBuySellPoints?.length || engineTheory.details?.zhongshus?.length ? 'candidate' : 'observed') : 'observed',
    engineTheory.summary || engineTheory.headline || '缠论结构已计算。',
    lvls,
    formatInvalidation(engineTheory.invalidation),
    {
      bias: engineTheory.bias,
      direction: engineTheory.direction,
      confidence: engineTheory.confidence,
      regime: engineTheory.regime,
      headline: engineTheory.headline,
      signals: engineTheory.signals,
      evidence: engineTheory.evidence,
      marks: engineTheory.marks || [],
      details: engineTheory.details,
    },
  );
}

function adaptWaveStudy(bars, rawMicro, engineTheory, basisTs) {
  // On small synthetic fixtures (<30 bars), preserve exact 6-confirmed-pivot impulse rules.
  if (bars.length < 30) {
    const points = alternated(rawMicro).slice(-6);
    const lvls = points.map(p => level(p.dir > 0 ? '摆动高点' : '摆动低点', p.price, p.time));
    if (points.length < 6) {
      return study('wave', 'insufficient', `普通五段推动计数需要六个交替的已确认摆点，目前只有 ${points.length} 个。`, lvls, '', {
        bias: 'neutral', direction: 0, marks: engineTheory?.marks || [],
      });
    }
    const direction = -points[0].dir;
    const prices = points.map(p => direction * p.price);
    const [origin, end1, end2, end3, end4, end5] = prices;
    const legs = prices.slice(1).map((v, i) => v - prices[i]);
    const alternating = legs.every((length, i) => i % 2 === 0 ? length > 0 : length < 0);
    const candidate = alternating && end2 > origin && end3 > end1 && end4 > end1 &&
      end5 > end3 && legs[2] >= Math.min(legs[0], legs[4]);
    if (!candidate) {
      return study('wave', 'observed', '有六个交替摆点，未同时满足所检查的普通五段推动条件。浪级、延长浪及调整形态待确认。', lvls, '', {
        bias: 'neutral', direction: 0, marks: engineTheory?.marks || [],
      });
    }
    return study('wave', 'candidate', `六个已确认摆点符合${direction > 0 ? '上涨' : '下跌'}普通推动的部分约束。二段守住起点，四段与一段无重叠，三段长度达到一段和五段中较短者，五段越过三段终点。内部子浪待验证。`,
      lvls, `若四浪进入一浪终点 ${price(points[1].price)} 或二浪破起点 ${price(points[0].price)} 则计数失效。`,
      { bias: direction > 0 ? 'bullish' : 'bearish', direction, headline: `${direction > 0 ? '上涨' : '下跌'}五浪推动候选`, marks: engineTheory?.marks || [] });
  }
  const lvls = mapKeyLevels(engineTheory?.keyLevels, basisTs, basisTs);
  return study(
    'wave',
    mapStatus(engineTheory, 15, bars.length),
    engineTheory?.summary || '等待更清晰的多级别波浪转折结构。',
    lvls,
    formatInvalidation(engineTheory?.invalidation),
    {
      bias: engineTheory?.bias || 'neutral',
      direction: engineTheory?.direction || 0,
      confidence: engineTheory?.confidence,
      regime: engineTheory?.regime,
      headline: engineTheory?.headline,
      signals: engineTheory?.signals,
      evidence: engineTheory?.evidence,
      marks: engineTheory?.marks || [],
      details: engineTheory?.details,
    },
  );
}

function adaptSmcStudy(bars, rawMicro, span, engineTheory, basisTs) {
  if (bars.length < 3) return missing('smc', '至少需要三根连续已收盘 K 线检查三根价格失衡区。');
  // Short-window (<15 bars) deterministic check: handles 3-bar FVG, closed-session gap guard, and single-pivot sweep/break.
  if (bars.length < 15) {
    const [first, middle, last] = bars.slice(-3);
    const lastIndex = bars.length - 1;
    const prior = rawMicro.filter(p => p.confirmed < lastIndex);
    const highs = prior.filter(p => p.dir > 0), lows = prior.filter(p => p.dir < 0);
    const high = highs.at(-1), low = lows.at(-1), lvls = [], events = [], inv = [];
    if (high) lvls.push(level('已确认结构高', high.price, high.time));
    if (low) lvls.push(level('已确认结构低', low.price, low.time));
    let trend = 0;
    if (highs.length >= 2 && lows.length >= 2) {
      const hc = Math.sign(high.price - highs.at(-2).price), lc = Math.sign(low.price - lows.at(-2).price);
      if (hc === lc) trend = hc;
    }
    for (const pivot of [high, low].filter(Boolean)) {
      const sign = pivot.dir, wick = sign === 1 ? 'high' : 'low', side = sign === 1 ? '高点' : '低点';
      const crosses = v => sign * (v - pivot.price) > 0;
      const intervening = bars.slice(pivot.confirmed, lastIndex);
      if (intervening.some(b => crosses(b.close))) continue;
      if (crosses(last.close)) {
        const type = trend === sign ? 'BOS 延续候选' : trend === -sign ? 'CHoCH 转向候选' : '结构突破';
        events.push(`收盘穿过结构${side} ${price(pivot.price)}，${type}`);
        inv.push(`收盘回到结构${side}内时复核突破`);
      } else if (crosses(last[wick]) && !intervening.some(b => crosses(b[wick]))) {
        events.push(`刺穿结构${side} ${price(pivot.price)} 后收回，扫流动性候选`);
        inv.push(`收盘越过被扫${side}时撤销收回条件`);
      }
    }
    const hasStruct = events.length > 0;
    const adjacent = last.timestamp - middle.timestamp === span && middle.timestamp - first.timestamp === span;
    const gapUp = adjacent && last.low > first.high, gapDown = adjacent && last.high < first.low;
    if (gapUp || gapDown) {
      const floor = gapUp ? first.high : last.high, cap = gapUp ? last.low : first.low;
      events.push(`三根 K 线留下${gapUp ? '向上' : '向下'} FVG ${price(floor)}–${price(cap)}`);
      lvls.push(level('失衡区下沿', floor, gapUp ? first.timestamp : last.timestamp));
      lvls.push(level('失衡区上沿', cap, gapUp ? last.timestamp : first.timestamp));
      inv.push('区间全部回补后该 FVG 失效');
    }
    const summary = events.length ? events.join('。') + '。' : '最新收盘未触发所检查的结构突破、收回或三根连续 K 线失衡条件。';
    return study('smc', hasStruct ? 'candidate' : 'observed', summary, lvls, inv.join('。'), {
      bias: engineTheory?.bias || 'neutral', direction: engineTheory?.direction || 0, marks: engineTheory?.marks || [],
    });
  }
  const lvls = mapKeyLevels(engineTheory?.keyLevels, basisTs, basisTs);
  return study(
    'smc',
    mapStatus(engineTheory, 10, bars.length),
    engineTheory?.summary || 'SMC 结构已计算。',
    lvls,
    formatInvalidation(engineTheory?.invalidation),
    {
      bias: engineTheory?.bias || 'neutral',
      direction: engineTheory?.direction || 0,
      confidence: engineTheory?.confidence,
      regime: engineTheory?.regime,
      headline: engineTheory?.headline,
      signals: engineTheory?.signals,
      evidence: engineTheory?.evidence,
      marks: engineTheory?.marks || [],
      details: engineTheory?.details,
    },
  );
}

export function buildPortfolioTechnicals({symbol='', interval, bars=[], now=Date.now(), meta={}, replay=false, drawings=[], precision} = {}) {
  const asOf = Number.isFinite(now) ? now : null;
  const quality = {warnings:[], gapCount:0, confirmedCount:0, from:null, to:null, stale:false, missingVolume:false};
  const result = {
    symbol, interval, asOf, source:String(meta?.providerName || meta?.provider || '图表K线').slice(0, 96),
    state:'unavailable', quality, basis:null, forming:null, metrics:emptyMetrics(), studies:[],
    confluence:null, drawingAudit:null, marks:[], marksByMethod:{}, engine:'unified-ta-v2',
  };
  const stop = reason => {
    quality.warnings.push(reason);
    result.studies = Object.keys(schools).map(id => missing(id, reason));
    return result;
  };
  if (replay) {
    result.state = 'replay';
    return stop('历史回放期间暂停当前行情分析。');
  }
  if (!asOf || !Object.hasOwn(INTERVAL_MS, interval) || !Array.isArray(bars) || !bars.length) {
    return stop('当前图表缺少可核验的周期或 K 线。');
  }
  meta = meta || {};
  const continuous = isBinPerpSymbol(symbol) || /^[A-Z0-9]+(USDT|USDC|USD1|FDUSD)$/.test(symbol);
  const data = windowFor(bars, interval, asOf, continuous, meta);
  quality.warnings.push(...data.warnings);
  quality.gapCount = data.gapCount;
  const {closed, forming} = data;
  result.forming = forming;
  quality.confirmedCount = closed.length;
  quality.from = closed[0]?.timestamp ?? null;
  quality.to = closed.at(-1)?.timestamp ?? null;
  result.basis = closed.at(-1) ?? null;
  const tail = forming || result.basis;
  const latestObservation = [bars.at(-1)?.receivedAt, meta.receivedAt, meta.fetchedAt]
    .filter(t => Number.isFinite(t) && t <= asOf && t >= (forming?.timestamp ?? Infinity));
  const observationOld = continuous && forming &&
    (!latestObservation.length || asOf - Math.max(...latestObservation) > 120_000);
  let freshness = '';
  if (meta.paused) freshness = '行情自动更新已暂停，以下为历史证据。';
  else if (meta.provider === 'csv') freshness = 'K 线来自用户导入的历史文件。';
  else if (meta.cache === 'stale' || meta.tailCurrent === false ||
    (continuous && tail && tail.timestamp + INTERVAL_MS[interval] <= asOf)) {
    freshness = '图表缓存或末根早于当前周期，以下为历史证据。';
  } else if (Number.isFinite(meta.delayMinutes) && meta.delayMinutes > 0) {
    freshness = `行情源标注延迟 ${price(meta.delayMinutes)} 分钟。`;
  } else if (observationOld) {
    freshness = '当前周期仍在形成，最近两分钟缺少可核验的行情接收时间。';
  }
  quality.stale = Boolean(freshness);
  if (freshness) quality.warnings.push(freshness);
  if (!closed.length) return stop('缺少可连续核验的已收盘 K 线。');
  quality.missingVolume = closed.slice(-21).some(b => b.volume === null);
  if (quality.missingVolume) quality.warnings.push('部分成交量未知，量能判断受限。');

  const {metrics, upper, lower} = indicators(closed);
  const rawMicro = microSwings(closed);
  const basisTs = result.basis.timestamp;

  // Run unified institutional TA engine (SMC, Chan, Wyckoff, Wave, Trend, Confluence, User Drawing Audit)
  const unified = analyzeChart({
    bars: closed,
    interval,
    symbol,
    method: 'all',
    drawings: Array.isArray(drawings) ? drawings : [],
    precision,
    intervalMs: INTERVAL_MS[interval],
    now: asOf,
    meta,
    continuous,
  });

  result.metrics = metrics;
  result.studies = [
    adaptTrendStudy(closed, metrics, unified.theories?.trend, basisTs),
    adaptWyckoffStudy(closed, upper, lower, unified.theories?.wyckoff, basisTs),
    adaptChanStudy(closed, unified.theories?.chan, basisTs),
    adaptWaveStudy(closed, rawMicro, unified.theories?.wave, basisTs),
    adaptSmcStudy(closed, rawMicro, INTERVAL_MS[interval], unified.theories?.smc, basisTs),
  ];
  result.confluence = unified.confluence || null;
  result.drawingAudit = unified.drawingAudit || null;
  result.marks = Array.isArray(unified.allMarks) ? unified.allMarks : (unified.marks || []);
  result.marksByMethod = {
    all: result.marks,
    trend: unified.theories?.trend?.marks || [],
    wyckoff: unified.theories?.wyckoff?.marks || [],
    chan: unified.theories?.chan?.marks || [],
    wave: unified.theories?.wave?.marks || [],
    smc: unified.theories?.smc?.marks || [],
  };

  const limited = quality.stale || quality.gapCount || quality.missingVolume || closed.length < 21 || data.limited;
  result.state = limited ? 'limited' : 'ready';
  return result;
}
