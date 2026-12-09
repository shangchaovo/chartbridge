import {
  calcATR,
  calcEMA,
  extractSwings,
  formatPriceCompact,
} from './primitives.js';

const LAYER = 'wyckoff';

function lastFinite(arr) {
  if (!Array.isArray(arr)) return null;
  for (let i = arr.length - 1; i >= 0; i--) {
    if (Number.isFinite(arr[i])) return arr[i];
  }
  return null;
}

function median(values) {
  const clean = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!clean.length) return null;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function fmt(price, precision) {
  return Number.isFinite(price) ? formatPriceCompact(price, precision) : '--';
}

function emptyResult(reason, bars = []) {
  return {
    theory: 'wyckoff',
    layer: LAYER,
    label: '威科夫',
    bias: 'neutral',
    direction: 0,
    confidence: 0,
    regime: 'insufficient',
    status: 'insufficient',
    headline: '样本不足，暂无法构建威科夫阶段',
    summary: reason,
    invalidation: null,
    keyLevels: [],
    signals: [],
    evidence: [reason],
    marks: [],
    details: {
      schematic: 'insufficient',
      phase: null,
      priorTrend: 'unknown',
      tradingRange: null,
      events: [],
      vsaSummary: null,
      volumeAvailable: false,
      barCount: bars.length,
    },
  };
}

/**
 * Per-bar Effort-vs-Result / VSA scoring.
 * Computes spread/ATR, volume/rollingMedianVol, CLV = (C-L)/(H-L),
 * and classifies Stopping Volume, Climax, Absorption, No Supply, No Demand, Effort to Rise/Fall.
 */
function scoreVSA(bars, atrArr) {
  const n = bars.length;
  const posVolumes = bars.filter((b) => Number.isFinite(b.volume) && b.volume > 0);
  const volumeAvailable = posVolumes.length >= Math.max(8, Math.floor(n * 0.4));
  const fallbackAtr = median(bars.map((b) => Math.max(0, b.high - b.low))) || 1e-8;
  const out = new Array(n);

  for (let i = 0; i < n; i++) {
    const b = bars[i];
    const spread = Math.max(0, b.high - b.low);
    const atr = Number.isFinite(atrArr[i]) && atrArr[i] > 0 ? atrArr[i] : fallbackAtr;
    const spreadRatio = atr > 0 ? spread / atr : 1;
    const clv = spread > 1e-12 ? clamp((b.close - b.low) / spread, 0, 1) : 0.5;
    const body = b.close - b.open;
    const dir = body > 0 ? 1 : body < 0 ? -1 : (i > 0 ? Math.sign(b.close - bars[i - 1].close) : 0);

    let volRatio = null;
    if (volumeAvailable && Number.isFinite(b.volume) && b.volume > 0) {
      const start = Math.max(0, i - 20);
      const ref = [];
      for (let j = start; j < i; j++) {
        if (Number.isFinite(bars[j].volume) && bars[j].volume > 0) ref.push(bars[j].volume);
      }
      if (ref.length < 5) {
        for (let j = 0; j < Math.min(n, 20); j++) {
          if (Number.isFinite(bars[j].volume) && bars[j].volume > 0) ref.push(bars[j].volume);
        }
      }
      const medVol = median(ref);
      if (medVol && medVol > 0) volRatio = b.volume / medVol;
    }

    const tags = [];
    const hasVol = Number.isFinite(volRatio);
    const highVol = hasVol ? volRatio >= 1.5 : spreadRatio >= 1.5;
    const climaxVol = hasVol ? volRatio >= 1.85 : spreadRatio >= 1.75;
    const lowVol = hasVol ? volRatio <= 0.75 : spreadRatio <= 0.72;
    const wideSpread = spreadRatio >= 1.25;
    const narrowSpread = spreadRatio <= 0.85;

    // Selling Climax / Stopping Volume
    if ((climaxVol || (highVol && wideSpread)) && (dir <= 0 || (i > 0 && b.close < bars[i - 1].close))) {
      if (clv >= 0.35 && b.low < (bars[i - 1]?.low ?? b.low)) {
        tags.push('stopping_volume');
      } else if (climaxVol && wideSpread) {
        tags.push('selling_climax_bar');
      }
    }
    // Buying Climax
    if ((climaxVol || (highVol && wideSpread)) && (dir >= 0 || (i > 0 && b.close > bars[i - 1].close))) {
      if (clv <= 0.65 && b.high > (bars[i - 1]?.high ?? b.high)) {
        tags.push('buying_climax_bar');
      }
    }
    // Effort without Result (Absorption)
    if (highVol && narrowSpread) {
      tags.push(clv >= 0.5 ? 'bullish_absorption' : 'bearish_absorption');
    }
    // No Supply (narrow down bar on low volume, closing off lows)
    if (lowVol && narrowSpread && dir <= 0 && clv >= 0.4) {
      tags.push('no_supply');
    }
    // No Demand (narrow up bar on low volume, closing off highs)
    if (lowVol && narrowSpread && dir >= 0 && clv <= 0.6) {
      tags.push('no_demand');
    }
    // Effort to Rise / Effort to Fall
    if ((hasVol ? volRatio >= 1.25 : true) && wideSpread && clv >= 0.72 && dir > 0) {
      tags.push('effort_to_rise');
    }
    if ((hasVol ? volRatio >= 1.25 : true) && wideSpread && clv <= 0.28 && dir < 0) {
      tags.push('effort_to_fall');
    }

    // Effort-vs-Result score: > 0 favors demand, < 0 favors supply
    const effortWeight = hasVol ? clamp(volRatio, 0.3, 3.0) : clamp(spreadRatio, 0.4, 2.5);
    const resultSignal = (clv - 0.5) * 2 * clamp(spreadRatio, 0.3, 2.0);
    const evrScore = resultSignal * effortWeight;

    out[i] = {
      index: i,
      timestamp: b.timestamp,
      spread,
      spreadRatio,
      volRatio,
      clv,
      dir,
      tags,
      evrScore,
    };
  }

  return { barsVsa: out, volumeAvailable };
}

/**
 * Classify prior trend leading into `endIdx` (exclusive).
 */
function classifyPriorTrend(bars, endIdx, ema20, ema50, atrArr) {
  const lookbackStart = Math.max(0, endIdx - 50);
  const segLen = endIdx - lookbackStart;
  if (segLen < 8) {
    // Fallback to early portion of range
    const probeEnd = Math.min(bars.length - 1, Math.max(8, endIdx));
    const change = bars[probeEnd].close - bars[0].close;
    const atr = lastFinite(atrArr.slice(0, probeEnd + 1)) || (bars[0].close * 0.01);
    const norm = atr > 0 ? change / (atr * Math.sqrt(probeEnd + 1)) : 0;
    if (norm > 0.6) return { trend: 'up', strength: clamp(norm / 2, 0, 1) };
    if (norm < -0.6) return { trend: 'down', strength: clamp(-norm / 2, 0, 1) };
    return { trend: 'sideways', strength: 0 };
  }

  const startBar = bars[lookbackStart];
  const endBar = bars[Math.max(0, endIdx - 1)];
  const atr = lastFinite(atrArr.slice(lookbackStart, endIdx)) || (endBar.close * 0.01) || 1;
  const move = endBar.close - startBar.close;
  const moveAtr = move / atr;

  // Check peak/trough progression
  let highBefore = -Infinity;
  let lowBefore = Infinity;
  for (let i = lookbackStart; i < endIdx; i++) {
    if (bars[i].high > highBefore) highBefore = bars[i].high;
    if (bars[i].low < lowBefore) lowBefore = bars[i].low;
  }
  const span = Math.max(highBefore - lowBefore, atr);
  const posAtEnd = (endBar.close - lowBefore) / span;

  const e20 = ema20[endIdx - 1];
  const e50 = ema50[endIdx - 1];
  const emaVote = (Number.isFinite(e20) && Number.isFinite(e50)) ? Math.sign(e20 - e50) : 0;

  let score = 0;
  if (moveAtr >= 2.2) score += 2;
  else if (moveAtr >= 1.0) score += 1;
  else if (moveAtr <= -2.2) score -= 2;
  else if (moveAtr <= -1.0) score -= 1;

  if (posAtEnd >= 0.72) score += 1;
  else if (posAtEnd <= 0.28) score -= 1;
  score += emaVote;

  if (score >= 2) return { trend: 'up', strength: clamp(Math.abs(moveAtr) / 6, 0.3, 1), moveAtr };
  if (score <= -2) return { trend: 'down', strength: clamp(Math.abs(moveAtr) / 6, 0.3, 1), moveAtr };
  return { trend: 'sideways', strength: 0.2, moveAtr };
}

/**
 * Dynamic Trading Range (TR) detector using swing-anchored bounds + volatility contraction.
 * Scans adaptive windows instead of hardcoded 20-bar or [-58, -10].
 */
function detectDynamicTR(bars, swings, atrArr, vsaBars) {
  const n = bars.length;
  if (n < 22) return null;

  const currentAtr = lastFinite(atrArr) || median(bars.map((b) => b.high - b.low)) || 1e-8;
  const candidates = [];

  // Candidate anchor starts: from swings, climax VSA bars, and adaptive quantiles of lookback
  const anchorStarts = new Set();
  const maxTrLen = Math.min(180, n - 4);
  const minTrLen = 16;

  for (const s of swings) {
    if (s.index <= n - minTrLen && s.index >= Math.max(0, n - maxTrLen)) {
      anchorStarts.add(s.index);
    }
  }
  for (let i = Math.max(0, n - maxTrLen); i <= n - minTrLen; i++) {
    const tags = vsaBars[i]?.tags || [];
    if (tags.includes('selling_climax_bar') || tags.includes('buying_climax_bar') || tags.includes('stopping_volume')) {
      anchorStarts.add(i);
    }
  }
  // Adaptive step starts across recent history so we never miss a contraction even with sparse swings
  for (const frac of [0.2, 0.35, 0.5, 0.65, 0.75, 0.85]) {
    const idx = Math.floor(n * (1 - frac));
    if (idx >= 0 && n - idx >= minTrLen && n - idx <= maxTrLen) anchorStarts.add(idx);
  }
  for (const len of [24, 36, 52, 75, 105, 140]) {
    if (n - len >= 0 && len <= maxTrLen) anchorStarts.add(n - len);
  }

  // Also test possible TR endings (current end, or recent breakout up to 25 bars ago for Phase D/E)
  const endOffsets = [0];
  for (const off of [2, 3, 4, 6, 8, 12, 16, 22]) {
    if (n - off >= minTrLen + 4) endOffsets.push(off);
  }

  for (const startIdx of anchorStarts) {
    for (const endOff of endOffsets) {
      const endIdx = n - 1 - endOff;
      const len = endIdx - startIdx + 1;
      if (len < minTrLen || len > maxTrLen) continue;

      const slice = bars.slice(startIdx, endIdx + 1);
      // Use trimmed quantile boundaries so isolated SC/Spring or BC/UTAD spikes pierce Creek/Ice instead of inflating them
      const highs = slice.map((b) => b.high).sort((a, b) => a - b);
      const lows = slice.map((b) => b.low).sort((a, b) => a - b);
      const trim = len >= 24 ? 2 : 1;
      const resistance = highs[highs.length - 1 - trim];
      const support = lows[trim];

      const height = resistance - support;
      if (!(height > 0)) continue;
      const sliceAtr = median(atrArr.slice(startIdx, endIdx + 1).filter(Number.isFinite)) || currentAtr;
      const heightAtr = height / sliceAtr;
      if (heightAtr < 1.6 || heightAtr > 14) continue;

      // Reject windows whose left edge is still a monotonic lead-in trend leg
      const half = Math.floor(len / 2);
      const leftHalf = slice.slice(0, half);
      const rightHalf = slice.slice(half);
      const leftMed = median(leftHalf.map((b) => b.close));
      const rightMed = median(rightHalf.map((b) => b.close));
      const halfShift = Math.abs(rightMed - leftMed) / height;
      if (halfShift > 0.42) continue;

      // Containment check: majority of closes stay inside [support - 0.15*H, resistance + 0.15*H]
      let insideCloses = 0;
      const touchBand = Math.max(height * 0.15, sliceAtr * 0.35);
      const upperTouchIdx = [];
      const lowerTouchIdx = [];
      for (let k = 0; k < slice.length; k++) {
        const b = slice[k];
        if (b.close >= support - height * 0.12 && b.close <= resistance + height * 0.12) {
          insideCloses++;
        }
        if (b.high >= resistance - touchBand && b.low < resistance) {
          if (!upperTouchIdx.length || k - upperTouchIdx[upperTouchIdx.length - 1] >= 3) {
            upperTouchIdx.push(k);
          }
        }
        if (b.low <= support + touchBand && b.high > support) {
          if (!lowerTouchIdx.length || k - lowerTouchIdx[lowerTouchIdx.length - 1] >= 3) {
            lowerTouchIdx.push(k);
          }
        }
      }

      const containment = insideCloses / len;
      if (containment < 0.78) continue;
      if (upperTouchIdx.length < 2 || lowerTouchIdx.length < 2) continue;

      // Both Creek and Ice must be tested across both halves of the TR (prevents absorbing a prior trend leg)
      const upperSpan = upperTouchIdx.at(-1) - upperTouchIdx[0];
      const lowerSpan = lowerTouchIdx.at(-1) - lowerTouchIdx[0];
      const hasRightUpper = upperTouchIdx.some((k) => k >= half);
      const hasLeftUpper = upperTouchIdx.some((k) => k < half);
      const hasRightLower = lowerTouchIdx.some((k) => k >= half);
      const hasLeftLower = lowerTouchIdx.some((k) => k < half);
      if (upperSpan < len * 0.28 || lowerSpan < len * 0.28) continue;
      if (!(hasLeftUpper && hasRightUpper && hasLeftLower && hasRightLower)) continue;

      // Net drift inside TR must be horizontal-ish (not a clean linear trend channel)
      const drift = Math.abs(slice[slice.length - 1].close - slice[0].close) / height;
      if (drift > 0.65) continue;

      // Volatility contraction ratio: compare ATR inside TR tail vs start/prior
      const firstHalfAtr = median(atrArr.slice(startIdx, startIdx + half).filter(Number.isFinite)) || sliceAtr;
      const secondHalfAtr = median(atrArr.slice(startIdx + half, endIdx + 1).filter(Number.isFinite)) || sliceAtr;
      const contraction = firstHalfAtr > 0 ? secondHalfAtr / firstHalfAtr : 1;

      // If endOff > 0 (we truncated the TR early), require that post-TR bars actually broke out (Phase D/E)
      let breakoutDir = 0;
      if (endOff > 0) {
        const tail = bars.slice(endIdx + 1);
        const above = tail.filter((b) => b.close > resistance).length;
        const below = tail.filter((b) => b.close < support).length;
        if (above >= 2 && above > below) breakoutDir = 1;
        else if (below >= 2 && below > above) breakoutDir = -1;
        else continue; // don't artificially truncate an active TR
      }

      const touchScore = Math.min(upperTouchIdx.length, 5) * 7 + Math.min(lowerTouchIdx.length, 5) * 7;
      const containScore = containment * 30;
      const driftScore = (1 - drift) * 18 + (1 - halfShift) * 14;
      const contractionScore = contraction <= 0.95 ? clamp((1 - contraction) * 25, 0, 14) : 0;
      const spanScore = clamp(Math.log2(len / 12) * 7, 0, 15);
      const recencyBonus = endOff === 0 ? 10 : Math.max(4, 16 - endOff * 0.5);
      const score = touchScore + containScore + driftScore + contractionScore + spanScore + recencyBonus;

      candidates.push({
        startIdx,
        endIdx,
        len,
        support,
        resistance,
        mid: (support + resistance) / 2,
        height,
        heightAtr,
        containment,
        upperTouches: upperTouchIdx.length,
        lowerTouches: lowerTouchIdx.length,
        contraction,
        breakoutDir,
        endOff,
        score,
      });
    }
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0];
}

/**
 * Full Phase A-E Wyckoff Event State Machine over the detected TR + post-TR tail.
 */
function runWyckoffStateMachine({ bars, tr, vsaBars, atrArr, priorTrend, volumeAvailable }) {
  const n = bars.length;
  const { startIdx, endIdx, support: ice, resistance: creek, height } = tr;
  const trAtr = median(atrArr.slice(startIdx, endIdx + 1).filter(Number.isFinite)) || height / 4 || 1e-8;
  const edgeTol = Math.max(height * 0.14, trAtr * 0.35);

  const events = [];
  const pushEvent = (code, label, index, price, side, note, phase) => {
    events.push({
      code,
      label,
      index,
      timestamp: bars[index].timestamp,
      price,
      side, // 1 = bullish/demand, -1 = bearish/supply, 0 = neutral
      phase,
      vsa: vsaBars[index],
      note,
    });
  };

  // Determine initial bias hypothesis from prior trend + TR breakout + internal VSA balance
  const trVsa = vsaBars.slice(startIdx, n);
  const netEvr = trVsa.reduce((acc, v) => acc + (v?.evrScore || 0), 0) / Math.max(1, trVsa.length);

  // Scan Phase A events in the first ~40% of the TR
  const phaseAEnd = Math.min(endIdx, startIdx + Math.max(8, Math.floor(tr.len * 0.45)));

  // Find candidate SC (lowest low or climax volume down bar in Phase A)
  let scIdx = -1;
  let scScore = -Infinity;
  for (let i = startIdx; i <= phaseAEnd; i++) {
    const b = bars[i];
    const v = vsaBars[i];
    if (b.low > ice + edgeTol * 1.4) continue;
    const prox = 1 - clamp((b.low - ice) / Math.max(height, 1e-8), -0.5, 1);
    const volBoost = Number.isFinite(v.volRatio) ? Math.min(v.volRatio, 3.5) * 1.2 : v.spreadRatio;
    const tagBoost = (v.tags.includes('selling_climax_bar') || v.tags.includes('stopping_volume')) ? 2.5 : 0;
    const sc = prox * 2 + volBoost + tagBoost + (v.dir <= 0 ? 0.6 : 0);
    if (sc > scScore) {
      scScore = sc;
      scIdx = i;
    }
  }

  // Find candidate BC (highest high or climax volume up bar in Phase A)
  let bcIdx = -1;
  let bcScore = -Infinity;
  for (let i = startIdx; i <= phaseAEnd; i++) {
    const b = bars[i];
    const v = vsaBars[i];
    if (b.high < creek - edgeTol * 1.4) continue;
    const prox = 1 - clamp((creek - b.high) / Math.max(height, 1e-8), -0.5, 1);
    const volBoost = Number.isFinite(v.volRatio) ? Math.min(v.volRatio, 3.5) * 1.2 : v.spreadRatio;
    const tagBoost = v.tags.includes('buying_climax_bar') ? 2.5 : 0;
    const bc = prox * 2 + volBoost + tagBoost + (v.dir >= 0 ? 0.6 : 0);
    if (bc > bcScore) {
      bcScore = bc;
      bcIdx = i;
    }
  }

  // Scan Phase C & D events across the second half of TR + post-TR tail
  const searchStart = Math.min(endIdx, startIdx + Math.max(6, Math.floor(tr.len * 0.35)));
  const springs = [];
  const uts = [];
  let sosEvent = null;
  let sowEvent = null;
  let lpsEvent = null;
  let lpsyEvent = null;

  for (let i = searchStart; i < n; i++) {
    const b = bars[i];
    const v = vsaBars[i];
    const next1 = bars[i + 1];

    // Spring: pierce below Ice, close back inside TR (or recover on next bar)
    const piercedBelow = b.low < ice - trAtr * 0.08;
    const closedInsideFromLow = b.close >= ice - trAtr * 0.12 && b.close <= creek;
    const nextRecoversLow = next1 && next1.close > ice && b.close >= ice - trAtr * 0.5;
    if (piercedBelow && (closedInsideFromLow || nextRecoversLow) && !(b.high > creek + trAtr * 0.15)) {
      const volText = Number.isFinite(v.volRatio) ? `${v.volRatio.toFixed(2)}×均量` : '无量能数据';
      const quality = Number.isFinite(v.volRatio) && v.volRatio < 1.15 ? '缩量 Spring' : '放量震仓 Spring';
      springs.push({ index: i, price: b.low, volRatio: v.volRatio, clv: v.clv, quality, volText });
    }

    // UT / UTAD: pierce above Creek, close back inside TR (or fail on next bar)
    const piercedAbove = b.high > creek + trAtr * 0.08;
    const closedInsideFromHigh = b.close <= creek + trAtr * 0.12 && b.close >= ice;
    const nextFailsHigh = next1 && next1.close < creek && b.close <= creek + trAtr * 0.5;
    if (piercedAbove && (closedInsideFromHigh || nextFailsHigh) && !(b.low < ice - trAtr * 0.15)) {
      const volText = Number.isFinite(v.volRatio) ? `${v.volRatio.toFixed(2)}×均量` : '无量能数据';
      const isLate = i >= startIdx + Math.floor(tr.len * 0.55);
      uts.push({ index: i, price: b.high, volRatio: v.volRatio, clv: v.clv, isLate, volText });
    }

    // SOS (Sign of Strength / JAC): decisive close above Creek with strong effort & high CLV
    if (!sosEvent && b.close > creek + trAtr * 0.15 && v.clv >= 0.58 && (v.spreadRatio >= 1.0 || (Number.isFinite(v.volRatio) && v.volRatio >= 1.15))) {
      sosEvent = { index: i, price: b.close, high: b.high, volRatio: v.volRatio, clv: v.clv };
    }
    // SOW (Sign of Weakness): decisive close below Ice with strong effort & low CLV
    if (!sowEvent && b.close < ice - trAtr * 0.15 && v.clv <= 0.42 && (v.spreadRatio >= 1.0 || (Number.isFinite(v.volRatio) && v.volRatio >= 1.15))) {
      sowEvent = { index: i, price: b.close, low: b.low, volRatio: v.volRatio, clv: v.clv };
    }
  }

  // Check if SOS happened and later was invalidated by SOW (or vice versa) — keep the latest dominant breakout
  if (sosEvent && sowEvent) {
    if (sowEvent.index > sosEvent.index && bars[n - 1].close < ice) {
      sosEvent = null;
    } else if (sosEvent.index > sowEvent.index && bars[n - 1].close > creek) {
      sowEvent = null;
    }
  }

  // LPS after SOS: pullback toward Creek (above mid-TR) on lower volume, holding support
  if (sosEvent) {
    for (let i = sosEvent.index + 1; i < n; i++) {
      const b = bars[i];
      const v = vsaBars[i];
      const nearCreek = b.low <= creek + trAtr * 0.65 && b.close >= tr.mid;
      const lowVolTest = Number.isFinite(v.volRatio)
        ? (v.volRatio <= 0.95 || (Number.isFinite(sosEvent.volRatio) && v.volRatio < sosEvent.volRatio * 0.78))
        : v.spreadRatio <= 0.9;
      if (nearCreek && lowVolTest && b.close >= creek - trAtr * 0.45) {
        lpsEvent = { index: i, price: b.low, volRatio: v.volRatio };
      }
    }
  }

  // LPSY after SOW: weak bounce toward Ice (below mid-TR) on lower volume, failing to reclaim
  if (sowEvent) {
    for (let i = sowEvent.index + 1; i < n; i++) {
      const b = bars[i];
      const v = vsaBars[i];
      const nearIce = b.high >= ice - trAtr * 0.65 && b.close <= tr.mid;
      const lowVolTest = Number.isFinite(v.volRatio)
        ? (v.volRatio <= 0.95 || (Number.isFinite(sowEvent.volRatio) && v.volRatio < sowEvent.volRatio * 0.78))
        : v.spreadRatio <= 0.9;
      if (nearIce && lowVolTest && b.close <= ice + trAtr * 0.45) {
        lpsyEvent = { index: i, price: b.high, volRatio: v.volRatio };
      }
    }
  }

  // Decide Accumulation vs Re-accumulation vs Distribution vs Re-distribution
  const lastSpring = springs.at(-1) || null;
  const lastUt = uts.at(-1) || null;
  const lastClose = bars[n - 1].close;

  let accumVotes = 0;
  let distVotes = 0;
  if (priorTrend.trend === 'down') accumVotes += 1.5;
  if (priorTrend.trend === 'up') distVotes += 1.5;
  if (lastSpring && (!lastUt || lastSpring.index > lastUt.index)) accumVotes += 2.2;
  if (lastUt && (!lastSpring || lastUt.index > lastSpring.index)) distVotes += 2.2;
  if (sosEvent) accumVotes += 3.0;
  if (sowEvent) distVotes += 3.0;
  if (lpsEvent) accumVotes += 1.5;
  if (lpsyEvent) distVotes += 1.5;
  if (lastClose > tr.mid) accumVotes += 0.6;
  else if (lastClose < tr.mid) distVotes += 0.6;
  if (netEvr > 0.08) accumVotes += 0.8;
  else if (netEvr < -0.08) distVotes += 0.8;

  const isAccum = accumVotes >= distVotes;
  let schematic;
  if (isAccum) {
    schematic = priorTrend.trend === 'up' ? 're_accumulation' : 'accumulation';
  } else {
    schematic = priorTrend.trend === 'down' ? 're_distribution' : 'distribution';
  }

  // Build ordered Phase A-E events for the chosen schematic
  let phase = 'B';
  let testEvent = null;

  if (isAccum) {
    // Phase A: SC -> AR -> ST
    if (scIdx >= 0) {
      pushEvent('SC', 'SC 恐慌抛售', scIdx, bars[scIdx].low, 1, '放量下探确立区间下沿(Ice)', 'A');
      // AR: highest bounce after SC within next 15 bars
      let arIdx = -1;
      let arHigh = -Infinity;
      for (let i = scIdx + 1; i <= Math.min(endIdx, scIdx + 18); i++) {
        if (bars[i].high > arHigh) {
          arHigh = bars[i].high;
          arIdx = i;
        }
      }
      if (arIdx > scIdx && arHigh >= tr.mid) {
        pushEvent('AR', 'AR 自然反弹', arIdx, arHigh, 1, '止跌后空头回补界定上沿(Creek)', 'A');
        // ST: retest near Ice after AR on lower volume
        for (let i = arIdx + 2; i <= Math.min(endIdx, arIdx + 24); i++) {
          const b = bars[i];
          const v = vsaBars[i];
          const scVol = vsaBars[scIdx].volRatio;
          const lowerVol = !Number.isFinite(v.volRatio) || !Number.isFinite(scVol) || v.volRatio < scVol * 0.9;
          if (b.low <= ice + edgeTol && b.low >= bars[scIdx].low - trAtr * 0.25 && lowerVol) {
            pushEvent('ST', 'ST 二次测试', i, b.low, 1, '缩量回测下沿确认卖压衰减', 'A');
            break;
          }
        }
      }
    }

    // Phase C: Spring + Low-Vol Test
    if (lastSpring) {
      phase = 'C';
      pushEvent('Spring', `Spring (${lastSpring.quality})`, lastSpring.index, lastSpring.price, 1, `刺破下沿后收回区间，${lastSpring.volText}`, 'C');
      // Look for Low-Vol Test of Spring
      for (let i = lastSpring.index + 2; i < n; i++) {
        const b = bars[i];
        const v = vsaBars[i];
        const holdsLow = b.low > lastSpring.price && b.low <= ice + edgeTol * 0.9;
        const lowerVol = Number.isFinite(v.volRatio)
          ? (v.volRatio <= 0.85 && (!Number.isFinite(lastSpring.volRatio) || v.volRatio < lastSpring.volRatio))
          : v.spreadRatio <= 0.82;
        if (holdsLow && lowerVol && b.close >= ice - trAtr * 0.15) {
          testEvent = { index: i, price: b.low, volRatio: v.volRatio };
          pushEvent('Test', 'Test 缩量回测', i, b.low, 1, 'Spring 后缩量回踩不破前低，供应枯竭', 'C');
          break;
        }
      }
    }

    // Phase D: SOS / LPS
    if (sosEvent) {
      phase = 'D';
      pushEvent('SOS', 'SOS 强势信号', sosEvent.index, sosEvent.high, 1, '放量实体突破上沿(Creek)，需求主导', 'D');
    }
    if (lpsEvent) {
      phase = 'D';
      pushEvent('LPS', 'LPS 最后支撑点', lpsEvent.index, lpsEvent.price, 1, '突破后缩量回踩上沿不破，确认支撑转换', 'D');
    }

    // Phase E: sustained closes above Creek
    const barsAboveCreek = sosEvent ? bars.slice(sosEvent.index).filter((b) => b.close > creek).length : 0;
    if (sosEvent && barsAboveCreek >= 3 && lastClose > creek + trAtr * 0.5) {
      phase = 'E';
    } else if (!lastSpring && !sosEvent && events.length <= 2) {
      phase = events.length >= 2 ? 'A' : 'B';
    }
  } else {
    // Distribution / Re-distribution
    if (bcIdx >= 0) {
      pushEvent('BC', 'BC 抢购高潮', bcIdx, bars[bcIdx].high, -1, '放量冲高确立区间上沿(Creek)', 'A');
      let arIdx = -1;
      let arLow = Infinity;
      for (let i = bcIdx + 1; i <= Math.min(endIdx, bcIdx + 18); i++) {
        if (bars[i].low < arLow) {
          arLow = bars[i].low;
          arIdx = i;
        }
      }
      if (arIdx > bcIdx && arLow <= tr.mid) {
        pushEvent('AR', 'AR 自然回落', arIdx, arLow, -1, '买盘耗尽后急跌界定下沿(Ice)', 'A');
        for (let i = arIdx + 2; i <= Math.min(endIdx, arIdx + 24); i++) {
          const b = bars[i];
          const v = vsaBars[i];
          const bcVol = vsaBars[bcIdx].volRatio;
          const lowerVol = !Number.isFinite(v.volRatio) || !Number.isFinite(bcVol) || v.volRatio < bcVol * 0.9;
          if (b.high >= creek - edgeTol && b.high <= bars[bcIdx].high + trAtr * 0.25 && lowerVol) {
            pushEvent('ST', 'ST 二次测试', i, b.high, -1, '缩量回测上沿确认需求衰竭', 'A');
            break;
          }
        }
      }
    }

    // Phase B/C: UT / UTAD + Test
    if (lastUt) {
      const code = lastUt.isLate ? 'UTAD' : 'UT';
      phase = lastUt.isLate ? 'C' : 'B';
      pushEvent(code, code === 'UTAD' ? 'UTAD 派发后上冲' : 'UT 上冲回落', lastUt.index, lastUt.price, -1, `刺破上沿后跌回区间，${lastUt.volText}`, phase);
      for (let i = lastUt.index + 2; i < n; i++) {
        const b = bars[i];
        const v = vsaBars[i];
        const holdsHigh = b.high < lastUt.price && b.high >= creek - edgeTol * 0.9;
        const lowerVol = Number.isFinite(v.volRatio)
          ? (v.volRatio <= 0.85 && (!Number.isFinite(lastUt.volRatio) || v.volRatio < lastUt.volRatio))
          : v.spreadRatio <= 0.82;
        if (holdsHigh && lowerVol && b.close <= creek + trAtr * 0.15) {
          testEvent = { index: i, price: b.high, volRatio: v.volRatio };
          pushEvent('Test', 'Test 缩量反抽', i, b.high, -1, 'UTAD 后缩量反抽不过前高，需求枯竭', 'C');
          break;
        }
      }
    }

    // Phase D: SOW / LPSY
    if (sowEvent) {
      phase = 'D';
      pushEvent('SOW', 'SOW 弱势信号', sowEvent.index, sowEvent.low, -1, '放量实体跌破下沿(Ice)，供应主导', 'D');
    }
    if (lpsyEvent) {
      phase = 'D';
      pushEvent('LPSY', 'LPSY 最后供应点', lpsyEvent.index, lpsyEvent.price, -1, '破位后缩量反抽下沿受阻，确认阻力转换', 'D');
    }

    const barsBelowIce = sowEvent ? bars.slice(sowEvent.index).filter((b) => b.close < ice).length : 0;
    if (sowEvent && barsBelowIce >= 3 && lastClose < ice - trAtr * 0.5) {
      phase = 'E';
    } else if (!lastUt && !sowEvent && events.length <= 2) {
      phase = events.length >= 2 ? 'A' : 'B';
    }
  }

  events.sort((a, b) => a.index - b.index);

  // Compute bias, confidence, invalidation
  let direction = 0;
  let confidence = 0.42;
  if (isAccum) {
    if (phase === 'E' || phase === 'D') {
      direction = 1;
      confidence = lpsEvent ? 0.82 : 0.74;
    } else if (phase === 'C') {
      direction = 1;
      confidence = testEvent ? 0.78 : 0.66;
    } else {
      direction = lastClose >= tr.mid ? 1 : 0;
      confidence = 0.48;
    }
  } else {
    if (phase === 'E' || phase === 'D') {
      direction = -1;
      confidence = lpsyEvent ? 0.82 : 0.74;
    } else if (phase === 'C') {
      direction = -1;
      confidence = testEvent ? 0.78 : 0.66;
    } else {
      direction = lastClose <= tr.mid ? -1 : 0;
      confidence = 0.48;
    }
  }

  if (!volumeAvailable) confidence = Math.max(0.25, confidence - 0.14);

  const invalidation = isAccum
    ? {
        price: lpsEvent ? Math.min(lpsEvent.price, creek) : (lastSpring ? lastSpring.price : ice),
        side: 'below',
        reason: lpsEvent
          ? '收盘跌破 LPS/Creek 支撑位则强势拉升假设失效'
          : lastSpring
            ? '收盘跌破 Spring 低点则吸筹测试失效'
            : '有效跌破区间下沿(Ice)则吸筹结构转弱',
      }
    : {
        price: lpsyEvent ? Math.max(lpsyEvent.price, ice) : (lastUt ? lastUt.price : creek),
        side: 'above',
        reason: lpsyEvent
          ? '收盘站回 LPSY/Ice 上方则破位派发假设失效'
          : lastUt
            ? '收盘突破 UTAD 高点则派发假突破失效'
            : '有效站上区间上沿(Creek)则派发结构转弱',
      };

  return {
    schematic,
    phase,
    isAccum,
    direction,
    confidence: Number(confidence.toFixed(2)),
    events,
    invalidation,
    lastSpring,
    lastUt,
    sosEvent,
    sowEvent,
    lpsEvent,
    lpsyEvent,
    testEvent,
  };
}

/**
 * Analyze bars with Authentic Wyckoff methodology.
 * @param {Array} bars - Closed OHLCV bars
 * @param {object} [options]
 */
export function analyzeWyckoff(bars, options = {}) {
  const precision = options.precision;
  if (!Array.isArray(bars) || bars.length < 22) {
    return emptyResult('威科夫动态区间与量价阶段划分需要至少 22 根已收盘 K 线。', bars || []);
  }

  const atrArr = calcATR(bars, 14);
  const closes = bars.map((b) => b.close);
  const ema20 = calcEMA(closes, 20);
  const ema50 = calcEMA(closes, Math.min(50, Math.max(21, Math.floor(bars.length / 2))));
  const swings = extractSwings(bars, { atr: atrArr, atrMult: 1.1, minBars: 3, radius: 2 });
  const { barsVsa, volumeAvailable } = scoreVSA(bars, atrArr);

  const tr = detectDynamicTR(bars, swings, atrArr, barsVsa);
  const lastBar = bars[bars.length - 1];
  const recentVsa = barsVsa.slice(-10);
  const recentTags = [];
  for (const v of recentVsa) {
    for (const t of v.tags) recentTags.push({ tag: t, index: v.index, timestamp: v.timestamp, volRatio: v.volRatio, clv: v.clv });
  }

  // Fallback when market is in a clean trending Phase E (Markup / Markdown) with no recent TR
  if (!tr) {
    const prior = classifyPriorTrend(bars, bars.length, ema20, ema50, atrArr);
    const e20 = lastFinite(ema20);
    const e50 = lastFinite(ema50);
    const isUp = prior.trend === 'up' || (Number.isFinite(e20) && Number.isFinite(e50) && e20 > e50 && lastBar.close > e20);
    const isDown = prior.trend === 'down' || (Number.isFinite(e20) && Number.isFinite(e50) && e20 < e50 && lastBar.close < e20);
    const direction = isUp ? 1 : isDown ? -1 : 0;
    const bias = direction > 0 ? 'bullish' : direction < 0 ? 'bearish' : 'neutral';
    const schematic = direction > 0 ? 'markup' : direction < 0 ? 'markdown' : 'transition';
    const phase = direction !== 0 ? 'E' : null;
    const lastSwingLow = [...swings].reverse().find((s) => s.type === 'low');
    const lastSwingHigh = [...swings].reverse().find((s) => s.type === 'high');
    const invPrice = direction > 0 ? (lastSwingLow?.price ?? e20) : direction < 0 ? (lastSwingHigh?.price ?? e20) : null;

    const evidence = [
      direction > 0
        ? '当前未形成收敛交易区间，价格处于威科夫 Phase E 拉升趋势(Markup)。'
        : direction < 0
          ? '当前未形成收敛交易区间，价格处于威科夫 Phase E 下跌趋势(Markdown)。'
          : '波动未收敛成有效交易区间，也缺乏单边推进，处于过渡期。',
      volumeAvailable
        ? `近 10 根量价 VSA 标签：${recentTags.length ? [...new Set(recentTags.map((t) => t.tag))].slice(0, 4).join(' / ') : '常态平衡'}。`
        : '当前数据源缺少有效成交量，VSA 量价校验降权处理。',
    ];

    const keyLevels = [];
    const marks = [];
    if (lastSwingHigh) {
      keyLevels.push({ label: '近期结构高点', price: lastSwingHigh.price, role: 'resistance', timestamp: lastSwingHigh.timestamp, source: 'wyckoff' });
    }
    if (lastSwingLow) {
      keyLevels.push({ label: '近期结构低点', price: lastSwingLow.price, role: 'support', timestamp: lastSwingLow.timestamp, source: 'wyckoff' });
    }
    if (Number.isFinite(invPrice)) {
      marks.push({
        kind: 'level',
        layer: LAYER,
        label: direction > 0 ? '趋势防守位' : '空头防守位',
        dashed: true,
        points: [
          { timestamp: bars[Math.max(0, bars.length - 20)].timestamp, value: invPrice },
          { timestamp: lastBar.timestamp, value: invPrice },
        ],
      });
    }

    return {
      theory: 'wyckoff',
      layer: LAYER,
      label: '威科夫',
      bias,
      direction,
      confidence: Number((direction !== 0 ? (volumeAvailable ? 0.56 : 0.44) : 0.3).toFixed(2)),
      regime: schematic,
      status: 'observed',
      headline: direction > 0 ? 'Phase E 拉升期 (Markup)，暂无新派发区间' : direction < 0 ? 'Phase E 下跌期 (Markdown)，暂无止跌吸筹区间' : '过渡震荡，尚无成熟威科夫交易区间',
      summary: evidence.join(' '),
      invalidation: Number.isFinite(invPrice)
        ? { price: invPrice, side: direction > 0 ? 'below' : 'above', reason: direction > 0 ? '跌破最近趋势结构低点可能转入派发/再吸筹区间' : '突破最近趋势结构高点可能转入止跌吸筹' }
        : null,
      keyLevels,
      signals: recentTags.slice(-3).map((t) => ({
        type: t.tag,
        label: t.tag,
        direction,
        price: bars[t.index].close,
        timestamp: t.timestamp,
        index: t.index,
      })),
      evidence,
      marks,
      details: {
        schematic,
        phase,
        priorTrend: prior.trend,
        tradingRange: null,
        events: [],
        vsaSummary: {
          volumeAvailable,
          recentTags: recentTags.slice(-5),
          latestBar: barsVsa[barsVsa.length - 1],
        },
        volumeAvailable,
      },
    };
  }

  // Full TR + Phase A-E State Machine
  const prior = classifyPriorTrend(bars, tr.startIdx, ema20, ema50, atrArr);
  const state = runWyckoffStateMachine({ bars, tr, vsaBars: barsVsa, atrArr, priorTrend: prior, volumeAvailable });

  const schematicLabels = {
    accumulation: '吸筹 (Accumulation)',
    re_accumulation: '再吸筹 (Re-accumulation)',
    distribution: '派发 (Distribution)',
    re_distribution: '再派发 (Re-distribution)',
  };
  const schematicText = schematicLabels[state.schematic] || state.schematic;
  const bias = state.direction > 0 ? 'bullish' : state.direction < 0 ? 'bearish' : 'neutral';
  const latestEvent = state.events.at(-1) || null;
  const eventChain = state.events.map((e) => e.code).join(' → ');

  const headline = `${schematicText} · Phase ${state.phase}${latestEvent ? ` (${latestEvent.code})` : ''}`;

  const evidence = [
    `前序趋势：${prior.trend === 'up' ? '上升' : prior.trend === 'down' ? '下跌' : '横盘'}；动态识别出 ${tr.len} 根 K 线交易区间 ${fmt(tr.support, precision)}–${fmt(tr.resistance, precision)}（宽度 ${tr.heightAtr.toFixed(1)}×ATR，上沿测试 ${tr.upperTouches} 次 / 下沿测试 ${tr.lowerTouches} 次）。`,
    eventChain
      ? `阶段演进 (Phase ${state.phase})：${eventChain}。`
      : `当前处于 Phase ${state.phase} 区间内部震荡构筑原因阶段。`,
  ];

  if (latestEvent) {
    evidence.push(`最新关键事件：${latestEvent.label} @ ${fmt(latestEvent.price, precision)}（${latestEvent.note}）。`);
  }
  const latestVsa = barsVsa[barsVsa.length - 1];
  if (volumeAvailable && latestVsa) {
    const vr = Number.isFinite(latestVsa.volRatio) ? `${latestVsa.volRatio.toFixed(2)}×均量` : '缺量';
    evidence.push(`最新努力与结果(VSA)：振幅 ${latestVsa.spreadRatio.toFixed(2)}×ATR，成交量 ${vr}，收盘位置 CLV=${(latestVsa.clv * 100).toFixed(0)}%${latestVsa.tags.length ? ` [${latestVsa.tags.join(', ')}]` : ''}。`);
  } else {
    evidence.push('当前缺少完整成交量数据，已基于价差与收盘位置(CLV)进行降权估算。');
  }

  const keyLevels = [
    { label: '威科夫 Creek (上沿)', price: tr.resistance, role: 'resistance', timestamp: bars[tr.startIdx].timestamp, strength: tr.upperTouches, source: 'wyckoff' },
    { label: '威科夫 Ice (下沿)', price: tr.support, role: 'support', timestamp: bars[tr.startIdx].timestamp, strength: tr.lowerTouches, source: 'wyckoff' },
    { label: '威科夫区间中轴', price: tr.mid, role: 'equilibrium', timestamp: bars[tr.endIdx].timestamp, source: 'wyckoff' },
  ];
  if (state.invalidation?.price != null) {
    keyLevels.push({
      label: '威科夫失效位',
      price: state.invalidation.price,
      role: 'invalidation',
      timestamp: lastBar.timestamp,
      source: 'wyckoff',
    });
  }

  // Build agentStructure-compatible marks
  const trFromTs = bars[tr.startIdx].timestamp;
  const trToTs = bars[tr.endIdx].timestamp;
  const marks = [
    {
      kind: 'zone',
      layer: LAYER,
      label: `威科夫 ${schematicText.split(' ')[0]} · Phase ${state.phase}`,
      points: [
        { timestamp: trFromTs, value: tr.resistance },
        { timestamp: trToTs, value: tr.support },
      ],
    },
    {
      kind: 'level',
      layer: LAYER,
      label: 'Creek',
      dashed: true,
      points: [
        { timestamp: trFromTs, value: tr.resistance },
        { timestamp: lastBar.timestamp, value: tr.resistance },
      ],
    },
    {
      kind: 'level',
      layer: LAYER,
      label: 'Ice',
      dashed: true,
      points: [
        { timestamp: trFromTs, value: tr.support },
        { timestamp: lastBar.timestamp, value: tr.support },
      ],
    },
  ];

  // Add key event tags (capped to 7 most informative events to prevent chart clutter)
  for (const ev of state.events.slice(-7)) {
    marks.push({
      kind: 'tag',
      layer: LAYER,
      label: ev.code,
      points: [{ timestamp: ev.timestamp, value: ev.price, text: ev.code }],
    });
  }

  return {
    theory: 'wyckoff',
    layer: LAYER,
    label: '威科夫',
    bias,
    direction: state.direction,
    confidence: state.confidence,
    regime: state.schematic,
    status: state.phase === 'C' || state.phase === 'D' || state.phase === 'E' ? 'candidate' : 'observed',
    headline,
    summary: evidence.join(' '),
    invalidation: state.invalidation,
    keyLevels,
    signals: state.events.map((ev) => ({
      type: ev.code,
      label: ev.label,
      direction: ev.side,
      price: ev.price,
      timestamp: ev.timestamp,
      index: ev.index,
      note: ev.note,
    })),
    evidence,
    marks,
    details: {
      schematic: state.schematic,
      phase: state.phase,
      priorTrend: prior.trend,
      tradingRange: {
        startIdx: tr.startIdx,
        endIdx: tr.endIdx,
        from: trFromTs,
        to: trToTs,
        ice: tr.support,
        creek: tr.resistance,
        mid: tr.mid,
        height: tr.height,
        heightAtr: Number(tr.heightAtr.toFixed(2)),
        upperTouches: tr.upperTouches,
        lowerTouches: tr.lowerTouches,
        contraction: Number(tr.contraction.toFixed(2)),
      },
      events: state.events.map(({ vsa, ...rest }) => ({
        ...rest,
        volRatio: Number.isFinite(vsa?.volRatio) ? Number(vsa.volRatio.toFixed(2)) : null,
        spreadRatio: Number.isFinite(vsa?.spreadRatio) ? Number(vsa.spreadRatio.toFixed(2)) : null,
        clv: Number.isFinite(vsa?.clv) ? Number(vsa.clv.toFixed(2)) : null,
      })),
      vsaSummary: {
        volumeAvailable,
        latestBar: latestVsa
          ? {
              spreadRatio: Number(latestVsa.spreadRatio.toFixed(2)),
              volRatio: Number.isFinite(latestVsa.volRatio) ? Number(latestVsa.volRatio.toFixed(2)) : null,
              clv: Number(latestVsa.clv.toFixed(2)),
              tags: latestVsa.tags,
            }
          : null,
        recentTags: recentTags.slice(-6).map(({ tag, timestamp, volRatio }) => ({ tag, timestamp, volRatio })),
      },
      volumeAvailable,
    },
  };
}
