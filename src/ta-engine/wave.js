import {
  calcATR,
  extractSwings,
  formatPriceCompact,
} from './primitives.js';

const LAYER = 'wave';

function fmt(price, precision) {
  return Number.isFinite(price) ? formatPriceCompact(price, precision) : '--';
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function emptyResult(reason, bars = []) {
  return {
    theory: 'wave',
    layer: LAYER,
    label: '波浪理论',
    bias: 'neutral',
    direction: 0,
    confidence: 0,
    regime: 'insufficient',
    status: 'insufficient',
    headline: '摆动不足，暂无法完成艾略特波浪计数',
    summary: reason,
    invalidation: null,
    keyLevels: [],
    signals: [],
    evidence: [reason],
    marks: [],
    details: {
      primaryCount: null,
      alternateCount: null,
      nextTargetZone: null,
      pivotsCount: 0,
      degree: 'primary',
      barCount: bars.length,
    },
  };
}

/**
 * Normalize alternating swing pivots so consecutive highs/lows never repeat.
 */
function alternateSwings(raw) {
  const out = [];
  for (const s of raw || []) {
    const prev = out.at(-1);
    if (!prev) {
      out.push(s);
    } else if (prev.type === s.type) {
      if (s.type === 'high' ? s.price > prev.price : s.price < prev.price) {
        out[out.length - 1] = s;
      }
    } else {
      out.push(s);
    }
  }
  return out;
}

/**
 * Adaptive multi-degree pivot extraction using ATR-filtered extractSwings.
 * Replaces noisy radius=2 micro-fractals with clean structural swings.
 */
function extractAdaptivePivots(bars, atr) {
  const configs = [
    { degree: 'primary', atrMult: 1.8, minBars: 4, radius: 2 },
    { degree: 'intermediate', atrMult: 1.25, minBars: 3, radius: 2 },
    { degree: 'minor', atrMult: 0.85, minBars: 2, radius: 2 },
  ];
  let primary = [];
  let chosenDegree = 'primary';
  for (const cfg of configs) {
    const sw = alternateSwings(extractSwings(bars, { atr, atrMult: cfg.atrMult, minBars: cfg.minBars, radius: cfg.radius }));
    if (sw.length >= 4) {
      primary = sw;
      chosenDegree = cfg.degree;
      break;
    }
    if (sw.length > primary.length) {
      primary = sw;
      chosenDegree = cfg.degree;
    }
  }
  const minor = alternateSwings(extractSwings(bars, { atr, atrMult: 0.8, minBars: 2, radius: 2 }));
  return { primary, minor, degree: chosenDegree };
}

/**
 * Append a live (forming/unconfirmed) pivot from the last confirmed pivot to the latest closed bar extreme.
 */
function buildLiveLeg(bars, confirmedPivots) {
  if (!confirmedPivots.length || !bars.length) return null;
  const lastPivot = confirmedPivots.at(-1);
  const startIdx = Math.min(bars.length - 1, lastPivot.index + 1);
  if (startIdx >= bars.length) return null;

  const expectType = lastPivot.type === 'low' ? 'high' : 'low';
  let bestIdx = bars.length - 1;
  let bestPrice = expectType === 'high' ? -Infinity : Infinity;
  for (let i = startIdx; i < bars.length; i++) {
    const val = expectType === 'high' ? bars[i].high : bars[i].low;
    if (expectType === 'high' ? val >= bestPrice : val <= bestPrice) {
      bestPrice = val;
      bestIdx = i;
    }
  }
  const lastBar = bars.at(-1);
  // Require meaningful movement past lastPivot
  if (expectType === 'high' ? bestPrice <= lastPivot.price : bestPrice >= lastPivot.price) {
    return null;
  }
  return {
    index: bestIdx,
    timestamp: bars[bestIdx].timestamp,
    price: bestPrice,
    close: lastBar.close,
    type: expectType,
    live: true,
    bar: bars[bestIdx],
  };
}

/**
 * Score Fibonacci ratios & alternation for impulse waves.
 */
function scoreImpulseFib({ w1, w2, w3, w4, w5, dur2, dur4 }) {
  let score = 0;
  const notes = [];
  const ratios = {};

  if (w1 > 0 && w2 != null) {
    const r2 = w2 / w1;
    ratios.w2Retrace = Number(r2.toFixed(3));
    if (r2 >= 0.382 && r2 <= 0.618) {
      score += 24;
      notes.push(`2浪回撤 ${(r2 * 100).toFixed(1)}%（黄金区 38.2–61.8%）`);
    } else if (r2 >= 0.236 && r2 <= 0.786) {
      score += 15;
      notes.push(`2浪回撤 ${(r2 * 100).toFixed(1)}%（标准区）`);
    } else if (r2 < 1.0) {
      score += 6;
      notes.push(`2浪回撤 ${(r2 * 100).toFixed(1)}%`);
    }
  }

  if (w1 > 0 && w3 != null) {
    const r3 = w3 / w1;
    ratios.w3Ext = Number(r3.toFixed(3));
    if (r3 >= 1.5 && r3 <= 2.8) {
      score += 28;
      notes.push(`3浪扩展 ${r3.toFixed(2)}×1浪（强推进）`);
    } else if (r3 >= 1.2) {
      score += 20;
      notes.push(`3浪扩展 ${r3.toFixed(2)}×1浪`);
    } else if (r3 >= 1.0) {
      score += 12;
      notes.push(`3浪约 ${r3.toFixed(2)}×1浪`);
    }
  }

  if (w3 > 0 && w4 != null) {
    const r4 = w4 / w3;
    ratios.w4Retrace = Number(r4.toFixed(3));
    if (r4 >= 0.236 && r4 <= 0.382) {
      score += 20;
      notes.push(`4浪回撤 ${(r4 * 100).toFixed(1)}%（经典 23.6–38.2%）`);
    } else if (r4 <= 0.5) {
      score += 13;
      notes.push(`4浪回撤 ${(r4 * 100).toFixed(1)}%`);
    } else {
      score += 5;
    }

    // Alternation guideline (W2 sharp/deep vs W4 shallow/time-consuming or vice versa)
    if (ratios.w2Retrace != null) {
      const sharp2Shallow4 = ratios.w2Retrace >= 0.5 && r4 <= 0.382;
      const shallow2Deep4 = ratios.w2Retrace <= 0.382 && r4 >= 0.42;
      const timeAlt = dur2 > 0 && dur4 > 0 && (dur4 >= dur2 * 1.4 || dur2 >= dur4 * 1.4);
      if (sharp2Shallow4 || shallow2Deep4 || timeAlt) {
        score += 10;
        notes.push('2浪与4浪满足交替原则');
      }
    }
  }

  if (w1 > 0 && w5 != null) {
    const r5 = w5 / w1;
    ratios.w5ToW1 = Number(r5.toFixed(3));
    if ((r5 >= 0.55 && r5 <= 0.72) || (r5 >= 0.88 && r5 <= 1.15) || (r5 >= 1.5 && r5 <= 1.75)) {
      score += 14;
      notes.push(`5浪/1浪=${r5.toFixed(2)}×`);
    } else {
      score += 7;
    }
  }

  return { score, notes, ratios };
}

/**
 * Evaluate candidate Elliott Wave counts (in-progress W2/W3/W4/W5, completed 5-wave,
 * 5+ABC, standalone ABC Zigzag/Flat, Contracting Triangle, and Diagonal).
 */
function evaluateCandidates(pivots, livePivot, bars, precision) {
  const candidates = [];
  const lastBar = bars.at(-1);
  const lastClose = lastBar.close;

  // Sequence including live tail leg when available
  const fullSeq = livePivot ? [...pivots, livePivot] : [...pivots];

  const makeTarget = (low, high, label, ratios) => ({
    low: Math.min(low, high),
    high: Math.max(low, high),
    label,
    ratios,
  });

  // 1. Completed 5-Wave + ABC (9 pivots) or 5-Wave + active C (8 pivots + live)
  if (fullSeq.length >= 9) {
    const seq = fullSeq.slice(-9);
    const d = seq[0].type === 'low' ? 1 : -1;
    const p = seq.map((x) => x.price * d);
    const [p0, p1, p2, p3, p4, p5, pA, pB, pC] = p;
    const w1 = p1 - p0;
    const w2 = p1 - p2;
    const w3 = p3 - p2;
    const w4 = p3 - p4;
    const w5 = p5 - p4;
    const rule1 = p2 > p0;
    const rule2 = w3 >= Math.min(w1, w5) && p3 > p1;
    const rule3 = p4 > p1;
    const validABC = pA < p5 && pB > pA && pB < p5 && pC < pA;

    if (w1 > 0 && w3 > 0 && w5 > 0 && rule1 && rule2 && rule3 && validABC) {
      const fib = scoreImpulseFib({ w1, w2, w3, w4, w5, dur2: seq[2].index - seq[1].index, dur4: seq[4].index - seq[3].index });
      const legA = p5 - pA;
      const legB = pB - pA;
      const legC = pB - pC;
      const cToA = legA > 0 ? legC / legA : 1;
      const abcBonus = (cToA >= 0.85 && cToA <= 1.75 ? 16 : 8) + (legB / legA >= 0.35 && legB / legA <= 0.786 ? 10 : 4);
      const totalScore = Math.min(98, 22 + fib.score * 0.72 + abcBonus);
      const t1 = seq[8].price + d * (seq[5].price - seq[0].price) * 0.618 * d;
      const t2 = seq[5].price;
      candidates.push({
        id: 'impulse_plus_abc',
        pattern: '5浪推动 + ABC调整',
        phase: seq[8].live ? 'active_c' : 'completed_abc',
        direction: d, // ABC completes correction of d-trend -> next impulse resumes d
        bias: d > 0 ? 'bullish' : 'bearish',
        score: totalScore,
        pivots: seq,
        labels: ['0', '1', '2', '3', '4', '5', 'A', 'B', seq[8].live ? 'C?' : 'C'],
        invalidation: {
          price: seq[0].price,
          side: d > 0 ? 'below' : 'above',
          reason: `若跌破原始 0 浪起点 ${fmt(seq[0].price, precision)}，整段 5+ABC 计数失效`,
        },
        nextTargetZone: makeTarget(t1, t2, '新一轮推动目标区', ['0.618×大浪', '前5浪极值']),
        ratios: { ...fib.ratios, cToA: Number(cToA.toFixed(2)) },
        notes: [...fib.notes, `C浪/A浪=${cToA.toFixed(2)}×，调整结构接近完成`],
      });
    }
  }

  // 2. Completed 5-Wave Impulse (last 6 pivots)
  if (pivots.length >= 6) {
    const seq = pivots.slice(-6);
    const d = seq[0].type === 'low' ? 1 : -1;
    const p = seq.map((x) => x.price * d);
    const [p0, p1, p2, p3, p4, p5] = p;
    const w1 = p1 - p0;
    const w2 = p1 - p2;
    const w3 = p3 - p2;
    const w4 = p3 - p4;
    const w5 = p5 - p4;
    const rule1 = p2 > p0;
    const rule2 = w3 >= Math.min(w1, w5) && p3 > p1;
    const rule3 = p4 > p1;
    const truncated = p5 <= p3 && w5 >= w4 * 0.382;
    const validEnd5 = p5 > p3 || truncated;

    if (w1 > 0 && w3 > 0 && w5 > 0 && rule1 && rule2 && rule3 && validEnd5) {
      const fib = scoreImpulseFib({ w1, w2, w3, w4, w5, dur2: seq[2].index - seq[1].index, dur4: seq[4].index - seq[3].index });
      const totalSpan = Math.abs(seq[5].price - seq[0].price);
      const retrace382 = seq[5].price - d * totalSpan * 0.382;
      const retrace618 = seq[5].price - d * totalSpan * 0.618;
      // After completed 5-wave, immediate expectation is corrective counter-move (-d) unless live leg already broke p5
      const brokeBeyond5 = d * (lastClose - seq[5].price) > 0;
      const nextDir = brokeBeyond5 ? d : -d;
      candidates.push({
        id: 'completed_impulse_5',
        pattern: truncated ? '五浪推动(衰竭5浪)' : '五浪推动完成',
        phase: 'completed_w5',
        direction: nextDir,
        bias: nextDir > 0 ? 'bullish' : 'bearish',
        score: Math.min(95, 20 + fib.score - (truncated ? 8 : 0)),
        pivots: seq,
        labels: ['0', '1', '2', '3', '4', '5'],
        invalidation: {
          price: brokeBeyond5 ? seq[4].price : seq[5].price,
          side: brokeBeyond5 ? (d > 0 ? 'below' : 'above') : (d > 0 ? 'above' : 'below'),
          reason: brokeBeyond5
            ? `5浪延伸中，跌破4浪终点 ${fmt(seq[4].price, precision)} 失效`
            : `预期进入 ABC 回调；若有效突破 5 浪极值 ${fmt(seq[5].price, precision)}，则 5 浪仍在延伸`,
        },
        nextTargetZone: makeTarget(retrace382, retrace618, 'ABC 回调目标区 (38.2%–61.8%)', ['0.382', '0.618']),
        ratios: fib.ratios,
        notes: [...fib.notes, truncated ? '5浪未越过3浪极值（衰竭形态），警惕反转' : '完整五浪满足全部三条硬性铁律'],
      });
    }

    // 2b. Leading / Ending Diagonal (W4 overlaps W1, converging/wedge geometry, W3 not shortest)
    const diagonalOverlap = rule1 && rule2 && p4 <= p1 && p4 > p2 && p5 > p3 && w5 < w3;
    if (w1 > 0 && w3 > 0 && w5 > 0 && diagonalOverlap) {
      const fib = scoreImpulseFib({ w1, w2, w3, w4, w5, dur2: seq[2].index - seq[1].index, dur4: seq[4].index - seq[3].index });
      const totalSpan = Math.abs(seq[5].price - seq[0].price);
      candidates.push({
        id: 'diagonal_5',
        pattern: '终结/引导楔形 (Diagonal)',
        phase: 'diagonal',
        direction: -d,
        bias: -d > 0 ? 'bullish' : 'bearish',
        score: Math.min(82, 16 + fib.score * 0.7),
        pivots: seq,
        labels: ['0', '1', '2', '3', '4', '5(楔)'],
        invalidation: {
          price: seq[5].price,
          side: d > 0 ? 'above' : 'below',
          reason: `楔形末端若持续突破 ${fmt(seq[5].price, precision)} 并放量加速，则楔形反转假设失效`,
        },
        nextTargetZone: makeTarget(seq[2].price, seq[4].price, '楔形回吐目标 (2浪–4浪区)', ['W4', 'W2']),
        ratios: fib.ratios,
        notes: ['4浪进入1浪领地且呈收敛楔形（3浪非最短），属斜三角形/终结楔形特征'],
      });
    }
  }

  // 3. In-progress Wave 5 (5 confirmed pivots 0-1-2-3-4 + live push in W5)
  if (pivots.length >= 5) {
    const seq = pivots.slice(-5);
    const d = seq[0].type === 'low' ? 1 : -1;
    const p = seq.map((x) => x.price * d);
    const [p0, p1, p2, p3, p4] = p;
    const w1 = p1 - p0;
    const w2 = p1 - p2;
    const w3 = p3 - p2;
    const w4 = p3 - p4;
    const rule1 = p2 > p0;
    const rule3 = p4 > p1;
    const liveValid = d * (lastClose - seq[4].price) > 0;
    const liveW5 = Math.max(0, d * ((livePivot ? livePivot.price : lastClose) - seq[4].price));
    // W3 must not become shortest if liveW5 already exceeds W3 and W1 > W3
    const rule2Alive = w3 >= w1 || w3 >= liveW5;

    if (w1 > 0 && w3 > 0 && p3 > p1 && rule1 && rule3 && rule2Alive && liveValid) {
      const fib = scoreImpulseFib({ w1, w2, w3, w4, w5: null, dur2: seq[2].index - seq[1].index, dur4: seq[4].index - seq[3].index });
      const targetA = seq[4].price + d * w1 * 0.618;
      const targetB = seq[4].price + d * w1 * 1.0;
      const pts = livePivot ? [...seq, livePivot] : [...seq, { index: bars.length - 1, timestamp: lastBar.timestamp, price: lastClose, type: d > 0 ? 'high' : 'low', live: true }];
      candidates.push({
        id: 'active_w5',
        pattern: '5浪推进中 (Active W5)',
        phase: 'active_w5',
        direction: d,
        bias: d > 0 ? 'bullish' : 'bearish',
        score: Math.min(93, 24 + fib.score * 0.85),
        pivots: pts,
        labels: ['0', '1', '2', '3', '4', '5(进行中)'],
        invalidation: {
          price: seq[4].price,
          side: d > 0 ? 'below' : 'above',
          reason: `跌破 4 浪终点 ${fmt(seq[4].price, precision)}（或进入 1 浪高点 ${fmt(seq[1].price, precision)}）则 5 浪推进失效`,
        },
        nextTargetZone: makeTarget(targetA, targetB, '5浪目标区 (0.618–1.0×W1)', ['0.618×W1', '1.0×W1']),
        ratios: fib.ratios,
        notes: [...fib.notes, '4浪守住1浪边界后启动末端5浪推进'],
      });
    }
  }

  // 4. In-progress Wave 4 Consolidation (4 confirmed pivots 0-1-2-3 + live pullback holding above p1)
  if (pivots.length >= 4) {
    const seq = pivots.slice(-4);
    const d = seq[0].type === 'low' ? 1 : -1;
    const p = seq.map((x) => x.price * d);
    const [p0, p1, p2, p3] = p;
    const w1 = p1 - p0;
    const w2 = p1 - p2;
    const w3 = p3 - p2;
    const rule1 = p2 > p0;
    const currVal = livePivot && livePivot.type === (d > 0 ? 'low' : 'high') ? livePivot.price : lastClose;
    const pCurr = currVal * d;
    const pullingBack = pCurr < p3;
    const rule3Alive = pCurr > p1; // Strictly no overlap with W1

    if (w1 > 0 && w3 > w1 * 0.9 && p3 > p1 && rule1 && pullingBack && rule3Alive) {
      const w4Live = p3 - pCurr;
      const fib = scoreImpulseFib({ w1, w2, w3, w4: w4Live, w5: null, dur2: seq[2].index - seq[1].index, dur4: bars.length - 1 - seq[3].index });
      const idealW4a = seq[3].price - d * w3 * 0.236;
      const idealW4b = seq[3].price - d * w3 * 0.382;
      const w5Proj = currVal + d * w1 * 0.618;
      const pts = [...seq, { index: livePivot?.index ?? bars.length - 1, timestamp: livePivot?.timestamp ?? lastBar.timestamp, price: currVal, type: d > 0 ? 'low' : 'high', live: true }];
      candidates.push({
        id: 'active_w4',
        pattern: '4浪整理中 (Active W4)',
        phase: 'active_w4',
        direction: d,
        bias: d > 0 ? 'bullish' : 'bearish',
        score: Math.min(91, 22 + fib.score * 0.85),
        pivots: pts,
        labels: ['0', '1', '2', '3', '4(进行中)'],
        invalidation: {
          price: seq[1].price,
          side: d > 0 ? 'below' : 'above',
          reason: `标准推动浪铁律：4浪不得侵入 1 浪极值 ${fmt(seq[1].price, precision)}`,
        },
        nextTargetZone: makeTarget(idealW4a, w5Proj, '4浪支撑区→5浪预期', ['0.382回撤', '5浪0.618×W1']),
        ratios: fib.ratios,
        notes: [...fib.notes, `4浪回踩守住 1 浪边界 ${fmt(seq[1].price, precision)}，理想回踩区 ${fmt(Math.min(idealW4a, idealW4b), precision)}–${fmt(Math.max(idealW4a, idealW4b), precision)}`],
      });
    }
  }

  // 5. In-progress Wave 3 Extension (3 confirmed pivots 0-1-2 + live impulse breaking p1!)
  if (pivots.length >= 3) {
    const seq = pivots.slice(-3);
    const d = seq[0].type === 'low' ? 1 : -1;
    const p = seq.map((x) => x.price * d);
    const [p0, p1, p2] = p;
    const w1 = p1 - p0;
    const w2 = p1 - p2;
    const rule1 = p2 > p0;
    const liveExtreme = livePivot && livePivot.type === (d > 0 ? 'high' : 'low') ? livePivot.price : lastClose;
    const pLive = liveExtreme * d;
    const inWave3 = pLive > p2 && (pLive > p1 || d * (lastClose - seq[2].price) > w1 * 0.65);

    if (w1 > 0 && rule1 && inWave3) {
      const w3Live = pLive - p2;
      const fib = scoreImpulseFib({ w1, w2, w3: w3Live, w4: null, w5: null, dur2: seq[2].index - seq[1].index, dur4: 0 });
      const t1272 = seq[2].price + d * w1 * 1.272;
      const t1618 = seq[2].price + d * w1 * 1.618;
      const t2618 = seq[2].price + d * w1 * 2.618;
      const targetZone = w3Live >= w1 * 1.5
        ? makeTarget(t1618, t2618, '3浪延伸目标区 (1.618–2.618×W1)', ['1.618×W1', '2.618×W1'])
        : makeTarget(t1272, t1618, '3浪主升目标区 (1.272–1.618×W1)', ['1.272×W1', '1.618×W1']);
      const pts = [...seq, { index: livePivot?.index ?? bars.length - 1, timestamp: livePivot?.timestamp ?? lastBar.timestamp, price: liveExtreme, type: d > 0 ? 'high' : 'low', live: true }];
      candidates.push({
        id: 'active_w3',
        pattern: '3浪主推进中 (Active W3)',
        phase: 'active_w3',
        direction: d,
        bias: d > 0 ? 'bullish' : 'bearish',
        score: Math.min(92, 26 + fib.score * 0.9 + (pLive > p1 ? 10 : 0)),
        pivots: pts,
        labels: ['0', '1', '2', '3(进行中)'],
        invalidation: {
          price: seq[2].price,
          side: d > 0 ? 'below' : 'above',
          reason: `若跌破 2 浪终点 ${fmt(seq[2].price, precision)}，3 浪推进计数失效`,
        },
        nextTargetZone: targetZone,
        ratios: fib.ratios,
        notes: [...fib.notes, pLive > p1 ? '已越过1浪极值确认3浪主推进' : '自2浪终点发力上攻，关注突破1浪极值确认3浪'],
      });
    }
  }

  // 6. In-progress Wave 2 Pullback (2 confirmed pivots 0-1 + live pullback holding above p0)
  if (pivots.length >= 2) {
    const seq = pivots.slice(-2);
    const d = seq[0].type === 'low' ? 1 : -1;
    const p0 = seq[0].price * d;
    const p1 = seq[1].price * d;
    const w1 = p1 - p0;
    const currVal = livePivot && livePivot.type === (d > 0 ? 'low' : 'high') ? livePivot.price : lastClose;
    const pCurr = currVal * d;
    const w2Live = p1 - pCurr;
    const retrace = w1 > 0 ? w2Live / w1 : 0;

    if (w1 > 0 && retrace >= 0.2 && retrace < 0.96) {
      const fib = scoreImpulseFib({ w1, w2: w2Live, w3: null, w4: null, w5: null, dur2: 0, dur4: 0 });
      const z382 = seq[1].price - d * w1 * 0.382;
      const z618 = seq[1].price - d * w1 * 0.618;
      const pts = [...seq, { index: livePivot?.index ?? bars.length - 1, timestamp: livePivot?.timestamp ?? lastBar.timestamp, price: currVal, type: d > 0 ? 'low' : 'high', live: true }];
      candidates.push({
        id: 'active_w2',
        pattern: '2浪回踩中 (Active W2)',
        phase: 'active_w2',
        direction: d,
        bias: d > 0 ? 'bullish' : 'bearish',
        score: Math.min(82, 26 + fib.score),
        pivots: pts,
        labels: ['0', '1', '2(进行中)'],
        invalidation: {
          price: seq[0].price,
          side: d > 0 ? 'below' : 'above',
          reason: `推动浪铁律：2浪回撤不可跌破 0 浪起点 ${fmt(seq[0].price, precision)}`,
        },
        nextTargetZone: makeTarget(z382, z618, '2浪黄金支撑区 (38.2%–61.8%)', ['0.382', '0.618']),
        ratios: fib.ratios,
        notes: [...fib.notes, '等待2浪止跌确认后启动3浪主升'],
      });
    }
  }

  // 7. Standalone Corrective Patterns: ABC Zigzag / ABC Flat (4 pivots: 0-A-B-C, or 3 pivots + live C)
  const abcSources = [];
  if (pivots.length >= 4) abcSources.push({ seq: pivots.slice(-4), isLive: false });
  if (pivots.length >= 3 && livePivot) abcSources.push({ seq: [...pivots.slice(-3), livePivot], isLive: true });

  for (const { seq, isLive } of abcSources) {
    const d = seq[0].type === 'high' ? -1 : 1; // direction of A & C leg
    const [p0, pA, pB, pC] = seq.map((x) => x.price * d);
    const legA = pA - p0;
    const legB = pA - pB;
    const legC = pC - pB;
    if (!(legA > 0 && legB > 0 && legC > 0)) continue;
    const bRetrace = legB / legA;
    const cToA = legC / legA;

    // Zigzag: B retraces 23.6%..82% of A, C moves in direction d toward/past A
    if (bRetrace >= 0.236 && bRetrace <= 0.82 && (pC > pA || (isLive && cToA >= 0.55))) {
      let score = 48;
      if (bRetrace >= 0.382 && bRetrace <= 0.618) score += 16;
      else score += 8;
      if (cToA >= 0.85 && cToA <= 1.2) score += 16;
      else if (cToA >= 1.45 && cToA <= 1.75) score += 14;
      else score += 6;
      const target100 = seq[2].price + d * legA;
      const target1618 = seq[2].price + d * legA * 1.618;
      const doneC = !isLive && cToA >= 0.85;
      candidates.push({
        id: isLive ? 'active_abc_zigzag' : 'abc_zigzag',
        pattern: isLive ? 'ABC 锯齿调整 C浪运行中' : 'ABC 锯齿形调整 (Zigzag)',
        phase: isLive ? 'active_c' : 'completed_zigzag',
        direction: doneC ? -d : d,
        bias: (doneC ? -d : d) > 0 ? 'bullish' : 'bearish',
        score: Math.min(86, score),
        pivots: seq,
        labels: ['0', 'A', 'B', isLive ? 'C(进行中)' : 'C'],
        invalidation: {
          price: seq[2].price,
          side: d > 0 ? 'below' : 'above',
          reason: `若反向突破 B 浪终点 ${fmt(seq[2].price, precision)}，C 浪延续失效`,
        },
        nextTargetZone: makeTarget(target100, target1618, 'C浪等长/扩展目标 (1.0–1.618×A)', ['1.0×A', '1.618×A']),
        ratios: { bRetrace: Number(bRetrace.toFixed(3)), cToA: Number(cToA.toFixed(3)) },
        notes: [`B浪回撤 ${(bRetrace * 100).toFixed(1)}%`, `C浪/A浪=${cToA.toFixed(2)}×`],
      });
    }

    // Flat (Regular / Expanded / Running): B retraces >= 85% of A (up to 138.2%)
    if (bRetrace >= 0.85 && bRetrace <= 1.382 && cToA >= 0.65 && cToA <= 1.7) {
      const flatKind = bRetrace > 1.02 ? (pC > pA ? '扩散平台形 (Expanded Flat)' : '顺势平台形 (Running Flat)') : '规则平台形 (Regular Flat)';
      candidates.push({
        id: isLive ? 'active_abc_flat' : 'abc_flat',
        pattern: flatKind,
        phase: isLive ? 'active_flat_c' : 'completed_flat',
        direction: isLive ? d : -d,
        bias: (isLive ? d : -d) > 0 ? 'bullish' : 'bearish',
        score: 68 + (Math.abs(cToA - 1) <= 0.2 ? 10 : 4),
        pivots: seq,
        labels: ['0', 'A', 'B', isLive ? 'C?' : 'C'],
        invalidation: {
          price: seq[2].price,
          side: d > 0 ? 'below' : 'above',
          reason: `突破 B 浪极值 ${fmt(seq[2].price, precision)} 则平台形调整结构失效`,
        },
        nextTargetZone: makeTarget(seq[1].price, seq[2].price + d * legA * 1.272, '平台形 C 浪终结区', ['A浪极值', '1.272×A']),
        ratios: { bRetrace: Number(bRetrace.toFixed(3)), cToA: Number(cToA.toFixed(3)) },
        notes: [`B浪深回撤 ${(bRetrace * 100).toFixed(1)}% 符合平台形特征`, `C浪/A浪=${cToA.toFixed(2)}×`],
      });
    }
  }

  // 8. Contracting Triangle (A-B-C-D-E: 6 alternating pivots with converging highs & lows)
  if (fullSeq.length >= 6) {
    const seq = fullSeq.slice(-6);
    const highs = seq.filter((x) => x.type === 'high').map((x) => x.price);
    const lows = seq.filter((x) => x.type === 'low').map((x) => x.price);
    const legs = [];
    for (let i = 1; i < seq.length; i++) legs.push(Math.abs(seq[i].price - seq[i - 1].price));
    const highsFalling = highs.length >= 3 && highs[1] < highs[0] && highs[2] < highs[1];
    const lowsRising = lows.length >= 3 && lows[1] > lows[0] && lows[2] > lows[1];
    const legsShrinking = legs[2] < legs[0] && legs[4] < legs[2];

    if (highsFalling && lowsRising && legsShrinking) {
      const priorDir = seq[0].type === 'high' ? 1 : -1; // triangle tends to break in direction of prior thrust
      const height = Math.abs(seq[1].price - seq[0].price);
      candidates.push({
        id: 'contracting_triangle',
        pattern: '收敛三角形整理 (A-B-C-D-E)',
        phase: 'triangle_e',
        direction: priorDir,
        bias: priorDir > 0 ? 'bullish' : 'bearish',
        score: 77,
        pivots: seq,
        labels: ['0', 'A', 'B', 'C', 'D', seq[5].live ? 'E?' : 'E'],
        invalidation: {
          price: seq[4].price,
          side: priorDir > 0 ? 'below' : 'above',
          reason: `若跌破三角形 D/C 轨道 ${fmt(seq[4].price, precision)}，顺势突破计数失效`,
        },
        nextTargetZone: makeTarget(seq[5].price + priorDir * height * 0.618, seq[5].price + priorDir * height, '三角形量度突破目标', ['0.618×宽', '1.0×宽']),
        ratios: { contraction: Number((legs[4] / legs[0]).toFixed(2)) },
        notes: ['高点逐级降低、低点逐级抬高，处于三角形 E 浪末端蓄势'],
      });
    }
  }

  // Sort by score descending, deduplicating identical pattern ids
  const seen = new Set();
  return candidates
    .sort((a, b) => b.score - a.score)
    .filter((c) => {
      if (seen.has(c.id)) return false;
      seen.add(c.id);
      return true;
    });
}

/**
 * Analyze bars with Authentic Elliott Wave methodology.
 * @param {Array} bars - Closed OHLCV bars
 * @param {object} [options]
 */
export function analyzeWave(bars, options = {}) {
  const precision = options.precision;
  if (!Array.isArray(bars) || bars.length < 18) {
    return emptyResult('艾略特波浪自适应摆动计数需要至少 18 根已收盘 K 线。', bars || []);
  }

  const atr = calcATR(bars, 14);
  const { primary: pivots, minor: minorPivots, degree } = extractAdaptivePivots(bars, atr);
  if (pivots.length < 2) {
    return emptyResult('经 ATR 过滤后尚不足 2 个有效波段拐点，市场缺乏可识别浪型结构。', bars);
  }

  const livePivot = buildLiveLeg(bars, pivots);
  const candidates = evaluateCandidates(pivots, livePivot, bars, precision);
  const lastBar = bars.at(-1);

  if (!candidates.length) {
    const seq = (livePivot ? [...pivots, livePivot] : pivots).slice(-5);
    const lastTwo = seq.slice(-2);
    const dir = lastTwo.length === 2 ? Math.sign(lastTwo[1].price - lastTwo[0].price) : 0;
    const inv = lastTwo[0]?.price ?? null;
    return {
      theory: 'wave',
      layer: LAYER,
      label: '波浪理论',
      bias: dir > 0 ? 'bullish' : dir < 0 ? 'bearish' : 'neutral',
      direction: dir,
      confidence: 0.32,
      regime: 'complex_correction',
      status: 'observed',
      headline: '复杂修正结构，暂无高置信度标准浪型',
      summary: `自适应 ${degree} 级别识别出 ${pivots.length} 个拐点，当前摆动组合暂不满足标准推动浪或单一锯齿/平台/三角形约束，倾向联合调整浪(W-X-Y)。`,
      invalidation: Number.isFinite(inv)
        ? { price: inv, side: dir > 0 ? 'below' : 'above', reason: `破位前拐点 ${fmt(inv, precision)} 确认方向切换` }
        : null,
      keyLevels: seq.slice(-3).map((p) => ({
        label: p.type === 'high' ? '波段高点' : '波段低点',
        price: p.price,
        role: p.type === 'high' ? 'resistance' : 'support',
        timestamp: p.timestamp,
        source: 'wave',
      })),
      signals: [],
      evidence: [
        `自适应 ATR 过滤提取 ${pivots.length} 个主级拐点（子级 ${minorPivots.length} 个）。`,
        '当前未命中高置信度单一推动/调整模板，以虚线标注主摆动骨架。',
      ],
      marks: [
        {
          kind: 'path',
          layer: LAYER,
          dashed: true,
          label: '波段骨架',
          points: seq.map((p) => ({ timestamp: p.timestamp, value: p.price })),
        },
      ],
      details: {
        primaryCount: null,
        alternateCount: null,
        nextTargetZone: null,
        pivotsCount: pivots.length,
        minorPivotsCount: minorPivots.length,
        degree,
      },
    };
  }

  const primaryCount = candidates[0];
  // Prefer an alternate count with a distinct direction or pattern family
  const alternateCount =
    candidates.find((c) => c.id !== primaryCount.id && c.direction !== primaryCount.direction) ||
    candidates.find((c) => c.id !== primaryCount.id && c.phase !== primaryCount.phase) ||
    candidates[1] ||
    null;

  const confidence = Number(clamp(primaryCount.score / 100, 0.35, 0.92).toFixed(2));
  const dirLabel = primaryCount.direction > 0 ? '看多' : primaryCount.direction < 0 ? '看空' : '中性';
  const headline = `${primaryCount.pattern}（${dirLabel}）`;

  const evidence = [
    `主计数 [${primaryCount.pattern}]（评分 ${Math.round(primaryCount.score)}/100，${degree} 级 ${pivots.length} 拐点）：${primaryCount.notes.join('；')}。`,
    `硬性失效位：${fmt(primaryCount.invalidation.price, precision)}（${primaryCount.invalidation.reason}）。`,
  ];
  if (primaryCount.nextTargetZone) {
    evidence.push(
      `下一斐波那契目标区（${primaryCount.nextTargetZone.label}）：${fmt(primaryCount.nextTargetZone.low, precision)}–${fmt(primaryCount.nextTargetZone.high, precision)}。`
    );
  }
  if (alternateCount) {
    evidence.push(
      `备选计数 [${alternateCount.pattern}]（评分 ${Math.round(alternateCount.score)}/100，失效位 ${fmt(alternateCount.invalidation.price, precision)}）。`
    );
  }

  const keyLevels = [
    {
      label: '波浪失效位',
      price: primaryCount.invalidation.price,
      role: 'invalidation',
      timestamp: lastBar.timestamp,
      source: 'wave',
    },
  ];
  if (primaryCount.nextTargetZone) {
    keyLevels.push({
      label: primaryCount.nextTargetZone.label,
      price: (primaryCount.nextTargetZone.low + primaryCount.nextTargetZone.high) / 2,
      low: primaryCount.nextTargetZone.low,
      high: primaryCount.nextTargetZone.high,
      role: 'target',
      timestamp: lastBar.timestamp,
      source: 'wave',
    });
  }

  // Build agentStructure-compatible marks
  const marks = [
    {
      kind: 'path',
      layer: LAYER,
      label: primaryCount.pattern,
      points: primaryCount.pivots.map((p, i) => ({
        timestamp: p.timestamp,
        value: p.price,
        text: primaryCount.labels[i] || '',
      })),
    },
    {
      kind: 'level',
      layer: LAYER,
      label: `失效 ${fmt(primaryCount.invalidation.price, precision)}`,
      dashed: true,
      role: 'risk',
      points: [
        { timestamp: primaryCount.pivots[0].timestamp, value: primaryCount.invalidation.price },
        { timestamp: lastBar.timestamp, value: primaryCount.invalidation.price },
      ],
    },
  ];

  if (primaryCount.nextTargetZone) {
    const startTs = primaryCount.pivots.at(-2)?.timestamp ?? primaryCount.pivots[0].timestamp;
    marks.push({
      kind: 'zone',
      layer: LAYER,
      label: '目标区',
      points: [
        { timestamp: startTs, value: primaryCount.nextTargetZone.high },
        { timestamp: lastBar.timestamp, value: primaryCount.nextTargetZone.low },
      ],
    });
  }

  const serializeCount = (c) =>
    c
      ? {
          id: c.id,
          pattern: c.pattern,
          phase: c.phase,
          bias: c.bias,
          direction: c.direction,
          score: Math.round(c.score),
          invalidation: c.invalidation,
          nextTargetZone: c.nextTargetZone,
          ratios: c.ratios,
          notes: c.notes,
          labels: c.labels,
        }
      : null;

  return {
    theory: 'wave',
    layer: LAYER,
    label: '波浪理论',
    bias: primaryCount.bias,
    direction: primaryCount.direction,
    confidence,
    regime: primaryCount.phase,
    status: 'candidate',
    headline,
    summary: evidence.join(' '),
    invalidation: primaryCount.invalidation,
    keyLevels,
    signals: [
      {
        type: primaryCount.id,
        label: primaryCount.pattern,
        direction: primaryCount.direction,
        price: lastBar.close,
        timestamp: lastBar.timestamp,
        index: bars.length - 1,
        note: primaryCount.notes[0] || '',
      },
    ],
    evidence,
    marks,
    details: {
      primaryCount: serializeCount(primaryCount),
      alternateCount: serializeCount(alternateCount),
      nextTargetZone: primaryCount.nextTargetZone,
      pivotsCount: pivots.length,
      minorPivotsCount: minorPivots.length,
      degree,
    },
  };
}
