import {
  calcADX,
  calcATR,
  calcEMA,
  calcMACD,
  calcRSI,
  calcVolumeProfile,
  extractSwings,
  formatPriceCompact,
} from './primitives.js';

const LAYER = 'levels';

function lastFinite(arr) {
  if (!Array.isArray(arr)) return null;
  for (let i = arr.length - 1; i >= 0; i--) {
    if (Number.isFinite(arr[i])) return arr[i];
  }
  return null;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function fmt(price, precision) {
  return Number.isFinite(price) ? formatPriceCompact(price, precision) : '--';
}

function emptyTrend(reason, bars = []) {
  return {
    theory: 'trend',
    layer: LAYER,
    label: '趋势与关键位',
    bias: 'neutral',
    direction: 0,
    confidence: 0,
    regime: 'insufficient',
    status: 'insufficient',
    headline: '样本不足，暂无法评估趋势与关键位',
    summary: reason,
    invalidation: null,
    keyLevels: [],
    signals: [],
    evidence: [reason],
    marks: [],
    details: {
      ema: { ema20: null, ema50: null, ema200: null, alignment: 'unknown', slope20Atr: null },
      volatility: { atr14: null, atrPct: null, regime: 'unknown' },
      momentum: { adx14: null, rsi14: null, macdHist: null },
      swingStructure: 'unknown',
      srZones: [],
      volumeProfile: null,
      vwap: null,
      barCount: bars.length,
    },
  };
}

/**
 * Compute anchored/rolling VWAP over the lookback window (or from major swing anchor) + std band.
 */
function calcVWAP(bars, anchorIdx = 0) {
  const start = clamp(anchorIdx, 0, Math.max(0, bars.length - 1));
  let sumPV = 0;
  let sumV = 0;
  let sumP2V = 0;
  let validCount = 0;
  for (let i = start; i < bars.length; i++) {
    const b = bars[i];
    if (!Number.isFinite(b.volume) || b.volume <= 0) continue;
    const tp = (b.high + b.low + b.close) / 3;
    sumPV += tp * b.volume;
    sumV += b.volume;
    sumP2V += tp * tp * b.volume;
    validCount++;
  }
  if (!(sumV > 0) || validCount < 5) return null;
  const vwap = sumPV / sumV;
  const variance = Math.max(0, sumP2V / sumV - vwap * vwap);
  const std = Math.sqrt(variance);
  return {
    value: vwap,
    upper1: vwap + std,
    lower1: vwap - std,
    anchorIndex: start,
    anchorTimestamp: bars[start].timestamp,
  };
}

/**
 * Multi-touch clustered S/R zones (replaces single 1+1 nearest swing).
 */
function buildClusteredSRZones(bars, swings, atr, lastClose) {
  const band = Math.max(atr * 0.45, lastClose * 0.0035);
  const rawPoints = [];

  for (const s of swings) {
    rawPoints.push({
      price: s.price,
      index: s.index,
      timestamp: s.timestamp,
      origRole: s.type === 'high' ? 'resistance' : 'support',
      weight: 2.0,
    });
  }

  // Also include local 2-bar pivot rejections not captured by major swings
  for (let i = 2; i < bars.length - 2; i++) {
    const b = bars[i];
    const isH = b.high > bars[i - 1].high && b.high > bars[i + 1].high && b.high >= bars[i - 2].high && b.high >= bars[i + 2].high;
    const isL = b.low < bars[i - 1].low && b.low < bars[i + 1].low && b.low <= bars[i - 2].low && b.low <= bars[i + 2].low;
    if (isH) rawPoints.push({ price: b.high, index: i, timestamp: b.timestamp, origRole: 'resistance', weight: 1.0 });
    if (isL) rawPoints.push({ price: b.low, index: i, timestamp: b.timestamp, origRole: 'support', weight: 1.0 });
  }

  if (!rawPoints.length) return [];

  rawPoints.sort((a, b) => a.price - b.price);
  const clusters = [];
  for (const pt of rawPoints) {
    const last = clusters.at(-1);
    if (!last || pt.price - last.high > band) {
      clusters.push({
        low: pt.price,
        high: pt.price,
        points: [pt],
      });
    } else {
      last.high = Math.max(last.high, pt.price);
      last.points.push(pt);
    }
  }

  const n = bars.length;
  const zones = [];
  for (const c of clusters) {
    // Deduplicate temporally close points (within 3 bars) to count genuine distinct touches
    const sorted = [...c.points].sort((a, b) => a.index - b.index);
    const distinct = [];
    for (const p of sorted) {
      if (!distinct.length || p.index - distinct.at(-1).index >= 3) {
        distinct.push(p);
      } else if (p.weight > distinct.at(-1).weight) {
        distinct[distinct.length - 1] = p;
      }
    }
    const mid = distinct.reduce((acc, p) => acc + p.price * p.weight, 0) / distinct.reduce((acc, p) => acc + p.weight, 0);
    const zoneLow = Math.min(c.low, mid - band * 0.25);
    const zoneHigh = Math.max(c.high, mid + band * 0.25);

    // Count actual bar reactions & S<->R polarity flips across history
    let touchesFromBelow = 0;
    let touchesFromAbove = 0;
    let lastTouchBar = -10;
    for (let i = 0; i < n; i++) {
      const b = bars[i];
      if (b.high >= zoneLow && b.low <= zoneHigh) {
        if (i - lastTouchBar >= 3) {
          if (b.close <= zoneHigh && b.open < mid) touchesFromBelow++;
          else if (b.close >= zoneLow && b.open > mid) touchesFromAbove++;
          lastTouchBar = i;
        }
      }
    }
    const totalTouches = Math.max(distinct.length, touchesFromBelow + touchesFromAbove);
    if (totalTouches < 2 && distinct.every((p) => p.weight < 2)) continue;

    const flipped = touchesFromBelow >= 1 && touchesFromAbove >= 1;
    const role = lastClose > zoneHigh ? 'support' : lastClose < zoneLow ? 'resistance' : 'pivot';
    const distAtr = Math.abs(lastClose - mid) / Math.max(atr, 1e-8);
    const recency = (distinct.at(-1).index + 1) / n;
    const strength = Number(((totalTouches * 1.4 + (flipped ? 2.0 : 0) + recency * 2.0) / (1 + distAtr * 0.12)).toFixed(2));

    zones.push({
      low: zoneLow,
      high: zoneHigh,
      mid,
      role,
      touches: totalTouches,
      flipped,
      distAtr: Number(distAtr.toFixed(2)),
      strength,
      firstTimestamp: distinct[0].timestamp,
      lastTimestamp: distinct.at(-1).timestamp,
    });
  }

  zones.sort((a, b) => b.strength - a.strength);
  const supports = zones.filter((z) => z.role === 'support').sort((a, b) => a.distAtr - b.distAtr).slice(0, 3);
  const resistances = zones.filter((z) => z.role === 'resistance').sort((a, b) => a.distAtr - b.distAtr).slice(0, 3);
  const pivots = zones.filter((z) => z.role === 'pivot').slice(0, 1);

  return [...pivots, ...supports, ...resistances].sort((a, b) => b.mid - a.mid);
}

/**
 * Analyze Trend & Key Levels (EMA20/50/200, ATR%, ADX, HH/HL/LH/LL, multi-touch S/R, Volume Profile, VWAP).
 */
export function analyzeTrendLevels(bars, options = {}) {
  const precision = options.precision;
  if (!Array.isArray(bars) || bars.length < 20) {
    return emptyTrend('趋势与多触点关键位评估需要至少 20 根已收盘 K 线。', bars || []);
  }

  const n = bars.length;
  const lastBar = bars[n - 1];
  const closes = bars.map((b) => b.close);
  const atrArr = calcATR(bars, 14);
  const ema20Arr = calcEMA(closes, 20);
  const ema50Arr = n >= 50 ? calcEMA(closes, 50) : [];
  const ema200Arr = n >= 200 ? calcEMA(closes, 200) : [];
  const adxArr = calcADX(bars, 14);
  const rsiArr = calcRSI(closes, 14);
  const macd = calcMACD(closes, 12, 26, 9);

  const atr14 = lastFinite(atrArr) || Math.max(1e-8, lastBar.high - lastBar.low);
  const atrPct = lastBar.close > 0 ? (atr14 / lastBar.close) * 100 : 0;
  const ema20 = lastFinite(ema20Arr);
  const ema50 = lastFinite(ema50Arr);
  const ema200 = lastFinite(ema200Arr);
  const adx14 = lastFinite(adxArr);
  const rsi14 = lastFinite(rsiArr);
  const macdHist = lastFinite(macd?.hist);

  // EMA20 slope normalized by ATR over last 5 bars
  let slope20Atr = 0;
  if (ema20Arr.length >= 6 && Number.isFinite(ema20Arr[n - 1]) && Number.isFinite(ema20Arr[n - 6])) {
    slope20Atr = (ema20Arr[n - 1] - ema20Arr[n - 6]) / (5 * Math.max(atr14, 1e-8));
  }

  // EMA alignment classification
  let alignment = 'mixed';
  let emaVote = 0;
  if (Number.isFinite(ema20) && Number.isFinite(ema50) && Number.isFinite(ema200)) {
    if (ema20 > ema50 && ema50 > ema200) { alignment = 'bull_stack'; emaVote = 2; }
    else if (ema20 < ema50 && ema50 < ema200) { alignment = 'bear_stack'; emaVote = -2; }
    else if (lastBar.close > ema20 && ema20 > ema50) { alignment = 'bull_partial'; emaVote = 1; }
    else if (lastBar.close < ema20 && ema20 < ema50) { alignment = 'bear_partial'; emaVote = -1; }
  } else if (Number.isFinite(ema20) && Number.isFinite(ema50)) {
    if (lastBar.close > ema20 && ema20 > ema50) { alignment = 'bull_stack'; emaVote = 2; }
    else if (lastBar.close < ema20 && ema20 < ema50) { alignment = 'bear_stack'; emaVote = -2; }
    else if (ema20 > ema50) { alignment = 'bull_partial'; emaVote = 1; }
    else if (ema20 < ema50) { alignment = 'bear_partial'; emaVote = -1; }
  } else if (Number.isFinite(ema20)) {
    if (lastBar.close > ema20 && slope20Atr > 0.05) { alignment = 'bull_partial'; emaVote = 1; }
    else if (lastBar.close < ema20 && slope20Atr < -0.05) { alignment = 'bear_partial'; emaVote = -1; }
  }

  // ATR% volatility regime
  const finiteAtrs = atrArr.filter(Number.isFinite);
  const avgAtr = finiteAtrs.length ? finiteAtrs.reduce((a, b) => a + b, 0) / finiteAtrs.length : atr14;
  const atrRel = avgAtr > 0 ? atr14 / avgAtr : 1;
  const volRegime = atrRel >= 1.35 ? 'expansion' : atrRel <= 0.72 ? 'contraction' : 'normal';

  // Swings & HH/HL/LH/LL structure
  const swings = extractSwings(bars, { atr: atrArr, atrMult: 1.15, minBars: 3, radius: 2 });
  const highs = swings.filter((s) => s.type === 'high');
  const lows = swings.filter((s) => s.type === 'low');
  let swingStructure = 'mixed';
  let swingVote = 0;
  if (highs.length >= 2 && lows.length >= 2) {
    const hh = highs.at(-1).price > highs.at(-2).price;
    const hl = lows.at(-1).price > lows.at(-2).price;
    const lh = highs.at(-1).price < highs.at(-2).price;
    const ll = lows.at(-1).price < lows.at(-2).price;
    if (hh && hl) { swingStructure = 'HH_HL'; swingVote = 2; }
    else if (lh && ll) { swingStructure = 'LH_LL'; swingVote = -2; }
    else if (hh && ll) { swingStructure = 'expanding'; swingVote = 0; }
    else if (lh && hl) { swingStructure = 'contracting'; swingVote = 0; }
  }

  // Multi-touch clustered S/R zones
  const srZones = buildClusteredSRZones(bars, swings, atr14, lastBar.close);

  // Volume Profile & Anchored/Rolling VWAP
  const hasVol = bars.filter((b) => Number.isFinite(b.volume) && b.volume > 0).length >= 8;
  const vp = hasVol ? calcVolumeProfile(bars, 24) : null;
  const anchorSwing = swings.length >= 2 ? swings.at(-2).index : Math.max(0, n - 50);
  const vwapRolling = hasVol ? calcVWAP(bars, Math.max(0, n - Math.min(n, 60))) : null;
  const vwapAnchored = hasVol ? calcVWAP(bars, anchorSwing) : null;

  // Overall trend vote & regime
  let totalVote = emaVote + swingVote;
  if (Number.isFinite(slope20Atr)) {
    if (slope20Atr > 0.12) totalVote += 1;
    else if (slope20Atr < -0.12) totalVote -= 1;
  }
  if (vwapRolling) {
    if (lastBar.close > vwapRolling.value) totalVote += 0.5;
    else if (lastBar.close < vwapRolling.value) totalVote -= 0.5;
  }
  if (Number.isFinite(macdHist)) {
    if (macdHist > 0) totalVote += 0.5;
    else if (macdHist < 0) totalVote -= 0.5;
  }

  const strongAdx = Number.isFinite(adx14) && adx14 >= 25;
  const weakAdx = Number.isFinite(adx14) && adx14 < 18;
  let direction = 0;
  let regime = 'ranging';
  if (totalVote >= 2.0) {
    direction = 1;
    regime = strongAdx ? 'strong_uptrend' : 'uptrend';
  } else if (totalVote <= -2.0) {
    direction = -1;
    regime = strongAdx ? 'strong_downtrend' : 'downtrend';
  } else {
    direction = Math.abs(totalVote) >= 1.2 && !weakAdx ? Math.sign(totalVote) : 0;
    regime = volRegime === 'expansion' ? 'volatile_chop' : 'ranging';
  }

  const bias = direction > 0 ? 'bullish' : direction < 0 ? 'bearish' : 'neutral';
  const confidence = Number(
    clamp(0.4 + Math.min(Math.abs(totalVote), 5) * 0.08 + (strongAdx ? 0.1 : 0) - (weakAdx ? 0.08 : 0), 0.3, 0.9).toFixed(2)
  );

  // Structural invalidation
  const nearestSupport = srZones.filter((z) => z.role === 'support').sort((a, b) => a.distAtr - b.distAtr)[0] || null;
  const nearestResistance = srZones.filter((z) => z.role === 'resistance').sort((a, b) => a.distAtr - b.distAtr)[0] || null;
  const lastLow = lows.at(-1) || null;
  const lastHigh = highs.at(-1) || null;

  let invalidation = null;
  if (direction > 0) {
    const invP = lastLow ? lastLow.price : (nearestSupport ? nearestSupport.low : ema50 ?? ema20);
    if (Number.isFinite(invP)) {
      invalidation = { price: invP, side: 'below', reason: `收盘跌破最近结构低点/支撑 ${fmt(invP, precision)} 则多头趋势受损` };
    }
  } else if (direction < 0) {
    const invP = lastHigh ? lastHigh.price : (nearestResistance ? nearestResistance.high : ema50 ?? ema20);
    if (Number.isFinite(invP)) {
      invalidation = { price: invP, side: 'above', reason: `收盘站上最近结构高点/阻力 ${fmt(invP, precision)} 则空头趋势受损` };
    }
  }

  const alignLabels = {
    bull_stack: '多头排列',
    bear_stack: '空头排列',
    bull_partial: '偏多排列',
    bear_partial: '偏空排列',
    mixed: '均线缠绕',
  };
  const swingLabels = {
    HH_HL: 'HH/HL 上升结构',
    LH_LL: 'LH/LL 下降结构',
    expanding: '喇叭扩散',
    contracting: '收敛整理',
    mixed: '震荡结构',
  };
  const regimeLabels = {
    strong_uptrend: '强多头趋势',
    uptrend: '多头趋势',
    strong_downtrend: '强空头趋势',
    downtrend: '空头趋势',
    ranging: '区间震荡',
    volatile_chop: '高波拉锯',
  };

  const headline = `${regimeLabels[regime]} · ${alignLabels[alignment]} · ${swingLabels[swingStructure]}`;

  const evidence = [
    `均线体系：EMA20=${fmt(ema20, precision)}${ema50 != null ? ` / EMA50=${fmt(ema50, precision)}` : ''}${ema200 != null ? ` / EMA200=${fmt(ema200, precision)}` : ''}（${alignLabels[alignment]}，EMA20 斜率 ${slope20Atr >= 0 ? '+' : ''}${slope20Atr.toFixed(2)} ATR/根）。`,
    `动能与波动：ADX14=${adx14 != null ? adx14.toFixed(1) : '--'}，RSI14=${rsi14 != null ? rsi14.toFixed(1) : '--'}，ATR%=${atrPct.toFixed(2)}%（${volRegime === 'expansion' ? '波动扩张' : volRegime === 'contraction' ? '波动收缩' : '常态波动'}）。`,
    `摆动结构：${swingLabels[swingStructure]}；聚类识别 ${srZones.length} 处多触点关键区。`,
  ];
  if (vp && Number.isFinite(vp.poc)) {
    evidence.push(`成交量分布：VAL=${fmt(vp.val, precision)} / POC=${fmt(vp.poc, precision)} / VAH=${fmt(vp.vah, precision)}${vwapRolling ? `；滚动 VWAP=${fmt(vwapRolling.value, precision)}` : ''}。`);
  }

  // Build keyLevels
  const keyLevels = [];
  for (const z of srZones) {
    keyLevels.push({
      label: `${z.role === 'support' ? '支撑区' : z.role === 'resistance' ? '阻力区' : '枢轴区'}(${z.touches}触${z.flipped ? '·互换' : ''})`,
      price: z.mid,
      low: z.low,
      high: z.high,
      role: z.role,
      timestamp: z.lastTimestamp,
      strength: z.strength,
      source: 'trend',
    });
  }
  if (vp && Number.isFinite(vp.poc)) {
    keyLevels.push(
      { label: 'POC 控制点', price: vp.poc, role: 'equilibrium', timestamp: lastBar.timestamp, strength: 3, source: 'trend' },
      { label: 'VAH 价值区上沿', price: vp.vah, role: lastBar.close < vp.vah ? 'resistance' : 'support', timestamp: lastBar.timestamp, strength: 2.2, source: 'trend' },
      { label: 'VAL 价值区下沿', price: vp.val, role: lastBar.close > vp.val ? 'support' : 'resistance', timestamp: lastBar.timestamp, strength: 2.2, source: 'trend' }
    );
  }
  if (vwapRolling) {
    keyLevels.push({
      label: '滚动 VWAP',
      price: vwapRolling.value,
      role: lastBar.close >= vwapRolling.value ? 'support' : 'resistance',
      timestamp: vwapRolling.anchorTimestamp,
      strength: 2,
      source: 'trend',
    });
  }

  // Build agentStructure-compatible marks (layer: 'levels')
  const marks = [];
  const topRes = srZones.filter((z) => z.role === 'resistance').sort((a, b) => a.distAtr - b.distAtr).slice(0, 2);
  const topSup = srZones.filter((z) => z.role === 'support').sort((a, b) => a.distAtr - b.distAtr).slice(0, 2);
  for (const z of [...topRes, ...topSup]) {
    marks.push({
      kind: 'zone',
      layer: LAYER,
      label: `${z.role === 'support' ? '支撑' : '阻力'} ${z.touches}×${z.flipped ? '互换' : ''}`,
      points: [
        { timestamp: z.firstTimestamp, value: z.high },
        { timestamp: lastBar.timestamp, value: z.low },
      ],
    });
  }
  if (vp && Number.isFinite(vp.poc)) {
    marks.push({
      kind: 'level',
      layer: LAYER,
      label: 'POC',
      dashed: true,
      points: [
        { timestamp: bars[0].timestamp, value: vp.poc },
        { timestamp: lastBar.timestamp, value: vp.poc },
      ],
    });
  }
  if (vwapRolling) {
    marks.push({
      kind: 'level',
      layer: LAYER,
      label: 'VWAP',
      dashed: true,
      points: [
        { timestamp: vwapRolling.anchorTimestamp, value: vwapRolling.value },
        { timestamp: lastBar.timestamp, value: vwapRolling.value },
      ],
    });
  }

  return {
    theory: 'trend',
    layer: LAYER,
    label: '趋势与关键位',
    bias,
    direction,
    confidence,
    regime,
    status: 'ready',
    headline,
    summary: evidence.join(' '),
    invalidation,
    keyLevels,
    signals: [
      {
        type: regime,
        label: headline,
        direction,
        price: lastBar.close,
        timestamp: lastBar.timestamp,
        index: n - 1,
      },
    ],
    evidence,
    marks,
    details: {
      ema: {
        ema20,
        ema50,
        ema200,
        alignment,
        slope20Atr: Number(slope20Atr.toFixed(3)),
      },
      volatility: {
        atr14,
        atrPct: Number(atrPct.toFixed(3)),
        atrRel: Number(atrRel.toFixed(2)),
        regime: volRegime,
      },
      momentum: {
        adx14: adx14 != null ? Number(adx14.toFixed(2)) : null,
        rsi14: rsi14 != null ? Number(rsi14.toFixed(2)) : null,
        macdHist: macdHist != null ? Number(macdHist.toFixed(5)) : null,
      },
      swingStructure,
      srZones,
      volumeProfile: vp ? { poc: vp.poc, vah: vp.vah, val: vp.val } : null,
      vwap: vwapRolling ? { rolling: vwapRolling, anchored: vwapAnchored } : null,
    },
  };
}

const THEORY_WEIGHTS = {
  smc: 1.25,
  chan: 1.2,
  wyckoff: 1.15,
  wave: 1.0,
  trend: 1.15,
};

const THEORY_NAMES = {
  smc: 'SMC',
  chan: '缠论',
  wyckoff: '威科夫',
  wave: '波浪',
  trend: '趋势与关键位',
};

/**
 * Deterministic `综合研判` Confluence Matrix across all 5 theories.
 */
export function synthesizeConfluence({ theories = {}, bars = [], precision } = {}) {
  const list = Array.isArray(theories)
    ? theories.filter(Boolean)
    : ['smc', 'chan', 'wyckoff', 'wave', 'trend'].map((k) => theories[k]).filter(Boolean);

  const lastBar = Array.isArray(bars) && bars.length ? bars.at(-1) : null;
  const lastClose = lastBar?.close ?? null;
  const atrArr = Array.isArray(bars) && bars.length >= 5 ? calcATR(bars, 14) : [];
  const atr = lastFinite(atrArr) || (lastClose ? lastClose * 0.01 : 1);

  const votes = [];
  let bullWeight = 0;
  let bearWeight = 0;
  let totalWeight = 0;
  let bullishCount = 0;
  let bearishCount = 0;
  let neutralCount = 0;

  for (const t of list) {
    const id = t.theory || t.id || 'unknown';
    const baseW = THEORY_WEIGHTS[id] ?? 1.0;
    const conf = Number.isFinite(t.confidence) ? clamp(t.confidence, 0, 1) : 0.4;
    const dir = t.direction === 1 || t.bias === 'bullish' ? 1 : t.direction === -1 || t.bias === 'bearish' ? -1 : 0;
    const effW = baseW * Math.max(0.2, conf);

    if (dir > 0) {
      bullishCount++;
      bullWeight += effW;
    } else if (dir < 0) {
      bearishCount++;
      bearWeight += effW;
    } else {
      neutralCount++;
    }
    totalWeight += effW;

    votes.push({
      theory: id,
      label: t.label || THEORY_NAMES[id] || id,
      bias: dir > 0 ? 'bullish' : dir < 0 ? 'bearish' : 'neutral',
      direction: dir,
      confidence: Number(conf.toFixed(2)),
      weight: Number(effW.toFixed(2)),
      regime: t.regime || 'unknown',
      headline: t.headline || t.summary || '',
      invalidation: t.invalidation?.price ?? null,
    });
  }

  const weightedScore = totalWeight > 0 ? Number(((bullWeight - bearWeight) / totalWeight).toFixed(3)) : 0;
  const dominantCount = Math.max(bullishCount, bearishCount);
  const activeCount = Math.max(1, bullishCount + bearishCount);
  const alignmentRatio = Number((dominantCount / Math.max(1, list.length)).toFixed(2));
  const activeAlignment = Number((dominantCount / activeCount).toFixed(2));

  let direction = 0;
  if (weightedScore >= 0.18) direction = 1;
  else if (weightedScore <= -0.18) direction = -1;
  const bias = direction > 0 ? 'bullish' : direction < 0 ? 'bearish' : 'neutral';

  const confidence = Number(
    clamp(Math.abs(weightedScore) * 0.72 + activeAlignment * 0.25 - (bullishCount > 0 && bearishCount > 0 ? 0.08 : 0), 0.15, 0.95).toFixed(2)
  );

  // Explicit conflict detection
  const conflicts = [];
  const byId = Object.fromEntries(votes.map((v) => [v.theory, v]));

  // Direct high-impact pair conflicts
  const pairs = [
    ['trend', 'smc', 'high', '趋势结构与 SMC 流动性/CHoCH 方向冲突'],
    ['trend', 'wyckoff', 'high', '趋势延续与威科夫阶段（派发/吸筹）冲突'],
    ['smc', 'chan', 'high', 'SMC 结构方向与缠论笔段/买卖点冲突'],
    ['wyckoff', 'wave', 'medium', '威科夫阶段与艾略特波浪计数方向冲突'],
    ['chan', 'wave', 'medium', '缠论结构与波浪推进方向冲突'],
    ['trend', 'wave', 'medium', '均线趋势与波浪末端反转预期冲突'],
  ];

  for (const [aId, bId, severity, title] of pairs) {
    const a = byId[aId];
    const b = byId[bId];
    if (a && b && a.direction !== 0 && b.direction !== 0 && a.direction === -b.direction) {
      conflicts.push({
        severity,
        theories: [aId, bId],
        title,
        detail: `${a.label}偏${a.direction > 0 ? '多' : '空'}（${a.headline}），但 ${b.label}偏${b.direction > 0 ? '多' : '空'}（${b.headline}）。`,
      });
    }
  }

  // Flag split consensus even if pairwise didn't cover every combination
  if (bullishCount >= 2 && bearishCount >= 2) {
    conflicts.push({
      severity: 'high',
      theories: votes.filter((v) => v.direction !== 0).map((v) => v.theory),
      title: '多学派方向严重分歧',
      detail: `看多 ${bullishCount} 票 vs 看空 ${bearishCount} 票，属于高分歧博弈区，建议缩减仓位或等待关键位突破确认。`,
    });
  }

  // Cluster overlapping key levels across theories (e.g. SMC OB + Chan ZG + Fib + POC)
  const rawLevels = [];
  for (const t of list) {
    const id = t.theory || t.id || 'unknown';
    const tLabel = t.label || THEORY_NAMES[id] || id;
    for (const lv of t.keyLevels || []) {
      if (!Number.isFinite(lv?.price)) continue;
      rawLevels.push({
        theory: id,
        theoryLabel: tLabel,
        label: lv.label || tLabel,
        price: lv.price,
        low: Number.isFinite(lv.low) ? lv.low : lv.price,
        high: Number.isFinite(lv.high) ? lv.high : lv.price,
        role: lv.role || 'level',
        strength: Number.isFinite(lv.strength) ? lv.strength : 1.5,
      });
    }
  }

  const clusterTol = Math.max(atr * 0.55, lastClose ? lastClose * 0.004 : 1e-6);
  rawLevels.sort((a, b) => a.price - b.price);
  const levelClusters = [];
  for (const lv of rawLevels) {
    const prev = levelClusters.at(-1);
    if (!prev || lv.low - prev.high > clusterTol) {
      levelClusters.push({
        low: lv.low,
        high: lv.high,
        items: [lv],
      });
    } else {
      prev.low = Math.min(prev.low, lv.low);
      prev.high = Math.max(prev.high, lv.high);
      prev.items.push(lv);
    }
  }

  const confluenceZones = levelClusters
    .map((c) => {
      const theorySet = new Set(c.items.map((x) => x.theory));
      const mid = c.items.reduce((acc, x) => acc + x.price, 0) / c.items.length;
      const role = lastClose != null ? (lastClose > c.high ? 'support' : lastClose < c.low ? 'resistance' : 'pivot') : c.items[0].role;
      const distAtr = lastClose != null ? Math.abs(lastClose - mid) / Math.max(atr, 1e-8) : null;
      return {
        low: c.low,
        high: c.high,
        mid,
        role,
        theoryCount: theorySet.size,
        theories: [...theorySet],
        labels: [...new Set(c.items.map((x) => `${x.theoryLabel}:${x.label}`))].slice(0, 5),
        strength: Number((theorySet.size * 2.5 + c.items.length * 0.6).toFixed(2)),
        distAtr: distAtr != null ? Number(distAtr.toFixed(2)) : null,
      };
    })
    .filter((z) => z.theoryCount >= 2)
    .sort((a, b) => b.theoryCount - a.theoryCount || (a.distAtr ?? 99) - (b.distAtr ?? 99))
    .slice(0, 6);

  // Structured invalidation (aligned with consensus direction)
  const validInvs = list
    .filter((t) => Number.isFinite(t.invalidation?.price))
    .map((t) => ({
      theory: t.theory || t.id,
      label: t.label || THEORY_NAMES[t.theory] || t.theory,
      price: t.invalidation.price,
      side: t.invalidation.side,
      reason: t.invalidation.reason,
      dir: t.direction,
    }));

  let primaryInvalidation = null;
  if (direction > 0 && lastClose != null) {
    const below = validInvs.filter((x) => x.price < lastClose).sort((a, b) => b.price - a.price);
    primaryInvalidation = below[0] || validInvs[0] || null;
  } else if (direction < 0 && lastClose != null) {
    const above = validInvs.filter((x) => x.price > lastClose).sort((a, b) => a.price - b.price);
    primaryInvalidation = above[0] || validInvs[0] || null;
  } else {
    primaryInvalidation = validInvs[0] || null;
  }

  const nearestSupportZone = confluenceZones.find((z) => z.role === 'support') || null;
  const nearestResistanceZone = confluenceZones.find((z) => z.role === 'resistance') || null;

  const biasText = bias === 'bullish' ? '偏多共振' : bias === 'bearish' ? '偏空共振' : '多空拉锯/中性';
  const headline = `综合研判：${biasText}（多 ${bullishCount} / 空 ${bearishCount} / 中性 ${neutralCount}，共振度 ${Math.round(alignmentRatio * 100)}%）`;

  const summaryParts = [
    `五大理论投票：看多 ${bullishCount}、看空 ${bearishCount}、中性 ${neutralCount}，加权偏置得分 ${weightedScore >= 0 ? '+' : ''}${weightedScore.toFixed(2)}。`,
  ];
  if (confluenceZones.length) {
    const topZ = confluenceZones[0];
    summaryParts.push(
      `最强多理论共振区 ${fmt(topZ.low, precision)}–${fmt(topZ.high, precision)}（${topZ.theoryCount} 大理论叠加：${topZ.labels.slice(0, 3).join(' + ')}）。`
    );
  }
  if (primaryInvalidation) {
    summaryParts.push(`主结构失效位：${fmt(primaryInvalidation.price, precision)}（来自 ${primaryInvalidation.label}）。`);
  }
  if (conflicts.length) {
    summaryParts.push(`存在 ${conflicts.length} 处学派分歧：${conflicts[0].title}。`);
  }

  return {
    bias,
    direction,
    confidence,
    weightedScore,
    alignmentRatio,
    votesCount: { bullish: bullishCount, bearish: bearishCount, neutral: neutralCount, total: list.length },
    matrix: votes,
    conflicts,
    confluenceZones,
    invalidation: primaryInvalidation
      ? {
          price: primaryInvalidation.price,
          side: primaryInvalidation.side || (direction > 0 ? 'below' : direction < 0 ? 'above' : null),
          source: primaryInvalidation.theory,
          reason: primaryInvalidation.reason || `${primaryInvalidation.label} 结构失效位`,
        }
      : null,
    keyZoneSummary: {
      nearestSupport: nearestSupportZone,
      nearestResistance: nearestResistanceZone,
      topZones: confluenceZones.slice(0, 4),
    },
    headline,
    summary: summaryParts.join(' '),
  };
}
