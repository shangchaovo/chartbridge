// Pure isomorphic ESM Smart Money Concepts (SMC) Engine.
// Implements dual-tier External + Internal structure (BoS / CHoCH), displacement-gated
// Order Blocks & Breaker Blocks, full-window FVG / IFVG lifecycle, BSL/SSL + EQH/EQL
// liquidity pools & sweeps, PDH/PDL, and Dealing Range (Premium / EQ / Discount / OTE).

import {
  normalizeClosedBars,
  calcATR,
  extractSwings,
  formatPriceCompact,
} from './primitives.js';

const DAY_MS = 86_400_000;

function median(values) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function buildAtrAccessor(bars, atrSeries) {
  const ranges = bars.map(b => Math.max(0, b.high - b.low));
  const globalFallback = median(ranges) || (bars[0]?.close ? bars[0].close * 0.005 : 1);
  return index => {
    const i = Math.max(0, Math.min(bars.length - 1, index));
    if (Number.isFinite(atrSeries[i]) && atrSeries[i] > 0) return atrSeries[i];
    const local = median(ranges.slice(Math.max(0, i - 13), i + 1));
    return local > 0 ? local : globalFallback;
  };
}

function findExtremeBar(bars, startIdx, endIdx, findHigh) {
  const lo = Math.max(0, Math.min(startIdx, endIdx));
  const hi = Math.min(bars.length - 1, Math.max(startIdx, endIdx));
  let bestIdx = lo;
  let bestPrice = findHigh ? bars[lo].high : bars[lo].low;
  for (let i = lo + 1; i <= hi; i++) {
    const p = findHigh ? bars[i].high : bars[i].low;
    if (findHigh ? p >= bestPrice : p <= bestPrice) {
      bestPrice = p;
      bestIdx = i;
    }
  }
  return {
    index: bestIdx,
    timestamp: bars[bestIdx].timestamp,
    price: bestPrice,
  };
}

function measureLegDisplacement(bars, originIndex, breakIndex, direction, getAtr) {
  const lo = Math.max(0, Math.min(originIndex, breakIndex));
  const hi = Math.min(bars.length - 1, Math.max(originIndex, breakIndex));
  let maxBodyAtr = 0;
  let maxRangeAtr = 0;
  let displacementIndex = breakIndex;

  for (let i = lo; i <= hi; i++) {
    const b = bars[i];
    const atr = getAtr(i);
    if (!(atr > 0)) continue;
    const dirBody = direction * (b.close - b.open);
    const bodyAtr = dirBody > 0 ? dirBody / atr : 0;
    const rangeAtr = (b.high - b.low) / atr;
    if (bodyAtr > maxBodyAtr) {
      maxBodyAtr = bodyAtr;
      displacementIndex = i;
    }
    if (dirBody > 0 && rangeAtr > maxRangeAtr) {
      maxRangeAtr = rangeAtr;
    }
  }

  const originPrice = direction === 1 ? bars[lo].low : bars[lo].high;
  const breakClose = bars[hi].close;
  const legMoveAtr = getAtr(hi) > 0 ? Math.max(0, direction * (breakClose - originPrice)) / getAtr(hi) : 0;

  return {
    maxBodyAtr,
    maxRangeAtr,
    legMoveAtr,
    displacementIndex,
    displacementAtr: Math.max(maxBodyAtr, maxRangeAtr >= 1.2 && maxBodyAtr >= 0.75 ? maxRangeAtr : 0),
  };
}

/**
 * Persistent causal structure state machine (External or Internal tier).
 * Never suffers 1-bar amnesia: remembers trend, protected swing, and full BoS/CHoCH history.
 */
function runStructureStateMachine(bars, swings, getAtr, tier) {
  const events = [];
  if (!swings.length || bars.length < 5) {
    return {
      tier,
      trend: 0,
      events,
      protectedLow: null,
      protectedHigh: null,
      activeHigh: null,
      activeLow: null,
      lastEvent: null,
    };
  }

  const sorted = [...swings].sort((a, b) => a.confirmedAt - b.confirmedAt || a.index - b.index);
  let cursor = 0;
  let trend = 0; // 1 bullish, -1 bearish, 0 undecided
  let activeHigh = null;
  let activeLow = null;
  let protectedLow = null;
  let protectedHigh = null;
  let lastBreakIndex = -1;

  for (let i = 0; i < bars.length; i++) {
    while (cursor < sorted.length && sorted[cursor].confirmedAt <= i) {
      const s = sorted[cursor++];
      const entry = { ...s, broken: false };
      if (s.type === 'high') {
        activeHigh = entry;
        if (trend === -1 && !protectedHigh) protectedHigh = { ...entry };
      } else {
        activeLow = entry;
        if (trend === 1 && !protectedLow) protectedLow = { ...entry };
      }
    }

    const bar = bars[i];

    if (trend === 0) {
      const brokeHigh = activeHigh && !activeHigh.broken && bar.close > activeHigh.price;
      const brokeLow = activeLow && !activeLow.broken && bar.close < activeLow.price;

      if (brokeHigh && !brokeLow) {
        const origin = findExtremeBar(bars, activeHigh.index, i, false);
        const disp = measureLegDisplacement(bars, origin.index, i, 1, getAtr);
        events.push({
          tier,
          kind: 'BoS',
          direction: 1,
          breakIndex: i,
          breakTime: bar.timestamp,
          breakClose: bar.close,
          pivotIndex: activeHigh.index,
          pivotTime: activeHigh.timestamp,
          pivotPrice: activeHigh.price,
          originIndex: origin.index,
          originTime: origin.timestamp,
          originPrice: origin.price,
          ...disp,
        });
        activeHigh.broken = true;
        trend = 1;
        protectedLow = { ...origin };
        lastBreakIndex = i;
      } else if (brokeLow && !brokeHigh) {
        const origin = findExtremeBar(bars, activeLow.index, i, true);
        const disp = measureLegDisplacement(bars, origin.index, i, -1, getAtr);
        events.push({
          tier,
          kind: 'BoS',
          direction: -1,
          breakIndex: i,
          breakTime: bar.timestamp,
          breakClose: bar.close,
          pivotIndex: activeLow.index,
          pivotTime: activeLow.timestamp,
          pivotPrice: activeLow.price,
          originIndex: origin.index,
          originTime: origin.timestamp,
          originPrice: origin.price,
          ...disp,
        });
        activeLow.broken = true;
        trend = -1;
        protectedHigh = { ...origin };
        lastBreakIndex = i;
      }
      continue;
    }

    if (trend === 1) {
      // External CHoCH requires breaking the protected strong low (origin of last BoS).
      // Internal CHoCH also triggers on a close below the most recent confirmed internal swing low.
      const chochTargetLow =
        tier === 'internal' &&
        activeLow &&
        !activeLow.broken &&
        (!protectedLow || activeLow.index > protectedLow.index)
          ? activeLow
          : protectedLow;

      // Check Bearish CHoCH first.
      if (chochTargetLow && bar.close < chochTargetLow.price) {
        const origin = findExtremeBar(bars, chochTargetLow.index, i, true);
        const disp = measureLegDisplacement(bars, origin.index, i, -1, getAtr);
        events.push({
          tier,
          kind: 'CHoCH',
          direction: -1,
          breakIndex: i,
          breakTime: bar.timestamp,
          breakClose: bar.close,
          pivotIndex: chochTargetLow.index,
          pivotTime: chochTargetLow.timestamp,
          pivotPrice: chochTargetLow.price,
          originIndex: origin.index,
          originTime: origin.timestamp,
          originPrice: origin.price,
          ...disp,
        });
        trend = -1;
        protectedHigh = { ...origin };
        protectedLow = null;
        if (activeLow && activeLow.price >= bar.close) activeLow.broken = true;
        lastBreakIndex = i;
        continue;
      }

      // Check Bullish BoS (close above unbroken swing high formed after protectedLow).
      if (
        activeHigh &&
        !activeHigh.broken &&
        (!protectedLow || activeHigh.index > protectedLow.index) &&
        bar.close > activeHigh.price
      ) {
        const origin = findExtremeBar(bars, activeHigh.index, i, false);
        const disp = measureLegDisplacement(bars, origin.index, i, 1, getAtr);
        events.push({
          tier,
          kind: 'BoS',
          direction: 1,
          breakIndex: i,
          breakTime: bar.timestamp,
          breakClose: bar.close,
          pivotIndex: activeHigh.index,
          pivotTime: activeHigh.timestamp,
          pivotPrice: activeHigh.price,
          originIndex: origin.index,
          originTime: origin.timestamp,
          originPrice: origin.price,
          ...disp,
        });
        activeHigh.broken = true;
        protectedLow = { ...origin };
        lastBreakIndex = i;
      }
      continue;
    }

    if (trend === -1) {
      // External CHoCH requires breaking the protected strong high (origin of last BoS).
      // Internal CHoCH also triggers on a close above the most recent confirmed internal swing high.
      const chochTargetHigh =
        tier === 'internal' &&
        activeHigh &&
        !activeHigh.broken &&
        (!protectedHigh || activeHigh.index > protectedHigh.index)
          ? activeHigh
          : protectedHigh;

      // Check Bullish CHoCH first.
      if (chochTargetHigh && bar.close > chochTargetHigh.price) {
        const origin = findExtremeBar(bars, chochTargetHigh.index, i, false);
        const disp = measureLegDisplacement(bars, origin.index, i, 1, getAtr);
        events.push({
          tier,
          kind: 'CHoCH',
          direction: 1,
          breakIndex: i,
          breakTime: bar.timestamp,
          breakClose: bar.close,
          pivotIndex: chochTargetHigh.index,
          pivotTime: chochTargetHigh.timestamp,
          pivotPrice: chochTargetHigh.price,
          originIndex: origin.index,
          originTime: origin.timestamp,
          originPrice: origin.price,
          ...disp,
        });
        trend = 1;
        protectedLow = { ...origin };
        protectedHigh = null;
        if (activeHigh && activeHigh.price <= bar.close) activeHigh.broken = true;
        lastBreakIndex = i;
        continue;
      }

      // Check Bearish BoS (close below unbroken swing low formed after protectedHigh).
      if (
        activeLow &&
        !activeLow.broken &&
        (!protectedHigh || activeLow.index > protectedHigh.index) &&
        bar.close < activeLow.price
      ) {
        const origin = findExtremeBar(bars, activeLow.index, i, true);
        const disp = measureLegDisplacement(bars, origin.index, i, -1, getAtr);
        events.push({
          tier,
          kind: 'BoS',
          direction: -1,
          breakIndex: i,
          breakTime: bar.timestamp,
          breakClose: bar.close,
          pivotIndex: activeLow.index,
          pivotTime: activeLow.timestamp,
          pivotPrice: activeLow.price,
          originIndex: origin.index,
          originTime: origin.timestamp,
          originPrice: origin.price,
          ...disp,
        });
        activeLow.broken = true;
        protectedHigh = { ...origin };
        lastBreakIndex = i;
      }
    }
  }

  return {
    tier,
    trend,
    events,
    protectedLow,
    protectedHigh,
    activeHigh,
    activeLow,
    lastEvent: events.at(-1) || null,
    lastBreakIndex,
  };
}

/**
 * Full-window 3-candle FVG (BISI / SIBI) detection with ATR min-size filter and live fill/IFVG tracking.
 */
function detectFVGs(bars, getAtr, minAtrRatio = 0.2) {
  const fvgs = [];
  for (let i = 2; i < bars.length; i++) {
    const b0 = bars[i - 2];
    const b1 = bars[i - 1];
    const b2 = bars[i];
    const atr = getAtr(i - 1);
    const minGap = atr * minAtrRatio;

    let direction = 0;
    let low = 0;
    let high = 0;

    if (b2.low > b0.high && b2.low - b0.high >= minGap) {
      direction = 1; // BISI (bullish FVG)
      low = b0.high;
      high = b2.low;
    } else if (b2.high < b0.low && b0.low - b2.high >= minGap) {
      direction = -1; // SIBI (bearish FVG)
      low = b2.high;
      high = b0.low;
    } else {
      continue;
    }

    const ce = (low + high) / 2;
    const size = high - low;
    let status = 'open'; // 'open' | 'ce_tested' | 'filled' | 'ifvg' | 'invalidated_ifvg'
    let fillPct = 0;
    let testedAt = null;
    let filledAt = null;
    let invertedAt = null;
    let inversionDirection = 0;

    for (let j = i + 1; j < bars.length; j++) {
      const bj = bars[j];
      if (status === 'ifvg') {
        // Track whether the Inversion FVG itself gets closed back across.
        if (inversionDirection === -1 && bj.close > high) {
          status = 'invalidated_ifvg';
          break;
        }
        if (inversionDirection === 1 && bj.close < low) {
          status = 'invalidated_ifvg';
          break;
        }
        continue;
      }

      if (direction === 1) {
        if (bj.low < high) {
          const pen = Math.min(1, Math.max(0, (high - bj.low) / size));
          if (pen > fillPct) fillPct = pen;
        }
        if (bj.close < low) {
          status = 'ifvg';
          fillPct = 1;
          filledAt = filledAt ?? j;
          invertedAt = j;
          inversionDirection = -1;
        } else if (bj.low <= low) {
          status = 'filled';
          fillPct = 1;
          filledAt = filledAt ?? j;
        } else if (bj.low <= ce && status === 'open') {
          status = 'ce_tested';
          testedAt = testedAt ?? j;
        }
      } else {
        if (bj.high > low) {
          const pen = Math.min(1, Math.max(0, (bj.high - low) / size));
          if (pen > fillPct) fillPct = pen;
        }
        if (bj.close > high) {
          status = 'ifvg';
          fillPct = 1;
          filledAt = filledAt ?? j;
          invertedAt = j;
          inversionDirection = 1;
        } else if (bj.high >= high) {
          status = 'filled';
          fillPct = 1;
          filledAt = filledAt ?? j;
        } else if (bj.high >= ce && status === 'open') {
          status = 'ce_tested';
          testedAt = testedAt ?? j;
        }
      }
    }

    fvgs.push({
      id: `fvg-${direction > 0 ? 'bisi' : 'sibi'}-${i}`,
      type: direction === 1 ? 'BISI' : 'SIBI',
      direction,
      activeDirection: status === 'ifvg' ? inversionDirection : direction,
      index: i - 1,
      confirmedIndex: i,
      startTime: b0.timestamp,
      confirmedTime: b2.timestamp,
      low,
      high,
      ce,
      size,
      sizeAtr: atr > 0 ? size / atr : 0,
      status,
      isIFVG: status === 'ifvg',
      fillPct: Number(fillPct.toFixed(3)),
      testedAt,
      filledAt,
      invertedAt,
    });
  }
  return fvgs;
}

/**
 * Displacement-gated Order Blocks with mitigation tracking and Breaker Block promotion.
 */
function detectOrderBlocks(bars, events, fvgs, getAtr, minDisplacementAtr = 1.2) {
  const blocks = [];
  const seen = new Set();

  for (const ev of events) {
    const legFvgs = fvgs.filter(
      f => f.direction === ev.direction &&
        f.index >= ev.originIndex &&
        f.confirmedIndex <= Math.min(bars.length - 1, ev.breakIndex + 1)
    );
    const hasLegFvg = legFvgs.length > 0;
    const passedDisplacement = ev.displacementAtr >= minDisplacementAtr || hasLegFvg;
    if (!passedDisplacement) continue;

    // Locate the last opposing candle immediately prior to the displacement / impulse leg.
    const searchEnd = Math.max(ev.originIndex, Math.min(ev.displacementIndex - 1, ev.breakIndex - 1));
    const searchStart = Math.max(0, ev.originIndex - 1);
    let obIdx = -1;

    for (let k = searchEnd; k >= searchStart; k--) {
      const b = bars[k];
      const opposing = ev.direction === 1 ? b.close < b.open : b.close > b.open;
      if (opposing) {
        obIdx = k;
        break;
      }
    }
    // Secondary scan up to breakIndex - 1 if displacementIndex was at originIndex.
    if (obIdx === -1) {
      for (let k = ev.breakIndex - 1; k >= searchStart; k--) {
        const b = bars[k];
        const opposing = ev.direction === 1 ? b.close < b.open : b.close > b.open;
        if (opposing) {
          obIdx = k;
          break;
        }
      }
    }
    // Fallback to the origin extreme bar itself if the entire reversal had no opposing close.
    if (obIdx === -1) obIdx = ev.originIndex;

    const dedupeKey = `${ev.direction}:${obIdx}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const obBar = bars[obIdx];
    const low = obBar.low;
    const high = obBar.high;
    const mid = (low + high) / 2;

    let status = 'unmitigated'; // 'unmitigated' | 'touched' | 'mitigated' | 'breaker' | 'invalidated_breaker'
    let isBreaker = false;
    let activeDirection = ev.direction;
    let touchedAt = null;
    let mitigatedAt = null;
    let brokenAt = null;
    let breakerTestedAt = null;

    for (let j = ev.breakIndex + 1; j < bars.length; j++) {
      const bj = bars[j];
      if (!isBreaker) {
        if (ev.direction === 1) {
          if (bj.close < low) {
            isBreaker = true;
            status = 'breaker';
            activeDirection = -1;
            brokenAt = j;
          } else if (bj.low <= mid) {
            status = 'mitigated';
            mitigatedAt = mitigatedAt ?? j;
            touchedAt = touchedAt ?? j;
          } else if (bj.low <= high && status === 'unmitigated') {
            status = 'touched';
            touchedAt = touchedAt ?? j;
          }
        } else {
          if (bj.close > high) {
            isBreaker = true;
            status = 'breaker';
            activeDirection = 1;
            brokenAt = j;
          } else if (bj.high >= mid) {
            status = 'mitigated';
            mitigatedAt = mitigatedAt ?? j;
            touchedAt = touchedAt ?? j;
          } else if (bj.high >= low && status === 'unmitigated') {
            status = 'touched';
            touchedAt = touchedAt ?? j;
          }
        }
      } else {
        // Breaker Block lifecycle
        if (activeDirection === -1) {
          if (bj.close > high) {
            status = 'invalidated_breaker';
            break;
          }
          if (bj.high >= low) breakerTestedAt = breakerTestedAt ?? j;
        } else {
          if (bj.close < low) {
            status = 'invalidated_breaker';
            break;
          }
          if (bj.low <= high) breakerTestedAt = breakerTestedAt ?? j;
        }
      }
    }

    blocks.push({
      id: `ob-${ev.direction > 0 ? 'bull' : 'bear'}-${obIdx}`,
      tier: ev.tier,
      sourceEvent: ev.kind,
      direction: ev.direction,
      activeDirection,
      index: obIdx,
      timestamp: obBar.timestamp,
      breakIndex: ev.breakIndex,
      breakTime: ev.breakTime,
      low,
      high,
      mid,
      bodyHigh: Math.max(obBar.open, obBar.close),
      bodyLow: Math.min(obBar.open, obBar.close),
      displacementAtr: Number(ev.displacementAtr.toFixed(2)),
      hasFVG: hasLegFvg,
      status,
      isBreaker,
      touchedAt,
      mitigatedAt,
      brokenAt,
      breakerTestedAt,
      atrSize: getAtr(obIdx) > 0 ? Number(((high - low) / getAtr(obIdx)).toFixed(2)) : 0,
    });
  }

  return blocks;
}

/**
 * Liquidity pools (BSL / SSL / EQH / EQL), sweep detection, and intraday PDH / PDL.
 */
function detectLiquidity(bars, swings, getAtr, intervalMs) {
  const highs = swings.filter(s => s.type === 'high');
  const lows = swings.filter(s => s.type === 'low');
  const pools = [];

  function clusterSide(pivots, side) {
    const used = new Set();
    const isHigh = side === 'BSL';
    const eqKind = isHigh ? 'EQH' : 'EQL';

    for (let i = 0; i < pivots.length; i++) {
      if (used.has(i)) continue;
      const base = pivots[i];
      const tol = getAtr(base.index) * 0.15;
      const members = [base];
      used.add(i);

      for (let j = i + 1; j < pivots.length; j++) {
        if (used.has(j)) continue;
        const cand = pivots[j];
        if (cand.index - members.at(-1).index < 3) continue;
        if (Math.abs(cand.price - base.price) <= tol) {
          members.push(cand);
          used.add(j);
        }
      }

      const prices = members.map(m => m.price);
      const levelPrice = prices.reduce((a, b) => a + b, 0) / prices.length;
      const poolHigh = Math.max(...prices);
      const poolLow = Math.min(...prices);
      const lastMember = members.at(-1);
      const kind = members.length >= 2 ? eqKind : side;

      // Scan bars after pool formation for liquidity sweep (wick beyond + close back inside) or clean break.
      let status = 'resting'; // 'resting' | 'swept' | 'taken'
      let sweepIndex = null;
      let sweepTime = null;
      let sweepExtreme = null;
      let takenIndex = null;

      for (let bIdx = lastMember.confirmedAt + 1; bIdx < bars.length; bIdx++) {
        const b = bars[bIdx];
        if (isHigh) {
          if (b.close > poolHigh) {
            if (status === 'resting') {
              status = 'taken';
              takenIndex = bIdx;
            }
            break;
          }
          if (b.high > poolHigh && b.close <= poolHigh) {
            status = 'swept';
            sweepIndex = bIdx;
            sweepTime = b.timestamp;
            sweepExtreme = b.high;
          }
        } else {
          if (b.close < poolLow) {
            if (status === 'resting') {
              status = 'taken';
              takenIndex = bIdx;
            }
            break;
          }
          if (b.low < poolLow && b.close >= poolLow) {
            status = 'swept';
            sweepIndex = bIdx;
            sweepTime = b.timestamp;
            sweepExtreme = b.low;
          }
        }
      }

      pools.push({
        id: `liq-${kind.toLowerCase()}-${members[0].index}`,
        side, // 'BSL' | 'SSL'
        kind, // 'EQH' | 'EQL' | 'BSL' | 'SSL'
        price: levelPrice,
        high: poolHigh,
        low: poolLow,
        touches: members.length,
        startIndex: members[0].index,
        startTime: members[0].timestamp,
        lastIndex: lastMember.index,
        lastTime: lastMember.timestamp,
        status,
        swept: status === 'swept',
        sweepIndex,
        sweepTime,
        sweepExtreme,
        takenIndex,
      });
    }
  }

  clusterSide(highs, 'BSL');
  clusterSide(lows, 'SSL');

  // Intraday Prior Day High / Low (PDH / PDL)
  let priorDay = null;
  const isIntraday = Number.isFinite(intervalMs) && intervalMs > 0 && intervalMs < DAY_MS;
  if (isIntraday && bars.length >= 4) {
    const dayMap = new Map();
    for (let i = 0; i < bars.length; i++) {
      const dayKey = Math.floor(bars[i].timestamp / DAY_MS);
      if (!dayMap.has(dayKey)) dayMap.set(dayKey, []);
      dayMap.get(dayKey).push({ bar: bars[i], index: i });
    }
    const dayKeys = [...dayMap.keys()].sort((a, b) => a - b);
    if (dayKeys.length >= 2) {
      const prevRows = dayMap.get(dayKeys.at(-2));
      const currRows = dayMap.get(dayKeys.at(-1));
      let pdh = -Infinity;
      let pdhTime = prevRows[0].bar.timestamp;
      let pdl = Infinity;
      let pdlTime = prevRows[0].bar.timestamp;
      for (const r of prevRows) {
        if (r.bar.high > pdh) { pdh = r.bar.high; pdhTime = r.bar.timestamp; }
        if (r.bar.low < pdl) { pdl = r.bar.low; pdlTime = r.bar.timestamp; }
      }
      let pdhSwept = false;
      let pdlSwept = false;
      for (const r of currRows) {
        if (r.bar.high > pdh && r.bar.close < pdh) pdhSwept = true;
        if (r.bar.low < pdl && r.bar.close > pdl) pdlSwept = true;
      }
      priorDay = { pdh, pdhTime, pdl, pdlTime, pdhSwept, pdlSwept };
    }
  }

  const eqPools = pools.filter(p => p.kind === 'EQH' || p.kind === 'EQL');
  const sweeps = pools
    .filter(p => p.swept)
    .sort((a, b) => (b.sweepIndex ?? 0) - (a.sweepIndex ?? 0));

  return { pools, eqPools, sweeps, priorDay };
}

/**
 * Dealing Range: Premium (>50%), Equilibrium (50%), Discount (<50%), and OTE (61.8%–79%).
 */
function computeDealingRange(bars, extState, extSwings) {
  const lastClose = bars.at(-1).close;
  let rangeLow = null;
  let rangeHigh = null;
  let lowTime = bars[0].timestamp;
  let highTime = bars[0].timestamp;
  let direction = extState.trend;

  if (extState.trend === 1 && extState.protectedLow) {
    rangeLow = extState.protectedLow.price;
    lowTime = extState.protectedLow.timestamp;
    const peak = findExtremeBar(bars, extState.protectedLow.index, bars.length - 1, true);
    rangeHigh = peak.price;
    highTime = peak.timestamp;
  } else if (extState.trend === -1 && extState.protectedHigh) {
    rangeHigh = extState.protectedHigh.price;
    highTime = extState.protectedHigh.timestamp;
    const trough = findExtremeBar(bars, extState.protectedHigh.index, bars.length - 1, false);
    rangeLow = trough.price;
    lowTime = trough.timestamp;
  } else {
    const lastHigh = [...extSwings].reverse().find(s => s.type === 'high');
    const lastLow = [...extSwings].reverse().find(s => s.type === 'low');
    if (lastHigh && lastLow && lastHigh.price > lastLow.price) {
      rangeHigh = lastHigh.price;
      highTime = lastHigh.timestamp;
      rangeLow = lastLow.price;
      lowTime = lastLow.timestamp;
      direction = lastHigh.index > lastLow.index ? 1 : -1;
    } else {
      const tailStart = Math.max(0, bars.length - 40);
      const hi = findExtremeBar(bars, tailStart, bars.length - 1, true);
      const lo = findExtremeBar(bars, tailStart, bars.length - 1, false);
      rangeHigh = hi.price;
      highTime = hi.timestamp;
      rangeLow = lo.price;
      lowTime = lo.timestamp;
      direction = hi.index >= lo.index ? 1 : -1;
    }
  }

  const span = rangeHigh - rangeLow;
  if (!(span > 0)) return null;

  const equilibrium = (rangeLow + rangeHigh) / 2;
  const ratio = (lastClose - rangeLow) / span;
  const zone = ratio > 0.52 ? 'premium' : ratio < 0.48 ? 'discount' : 'equilibrium';

  // OTE = 61.8%–79% retracement of the active dealing leg.
  const oteLow = direction >= 0 ? rangeHigh - 0.79 * span : rangeLow + 0.618 * span;
  const oteHigh = direction >= 0 ? rangeHigh - 0.618 * span : rangeLow + 0.79 * span;
  const oteMid = (oteLow + oteHigh) / 2;
  const inOTE = lastClose >= oteLow && lastClose <= oteHigh;

  return {
    direction,
    low: rangeLow,
    high: rangeHigh,
    lowTime,
    highTime,
    startTime: Math.min(lowTime, highTime),
    equilibrium,
    ratio: Number(ratio.toFixed(4)),
    zone,
    ote: {
      low: oteLow,
      mid: oteMid,
      high: oteHigh,
      inOTE,
    },
  };
}

function emptyResult(reason, precision) {
  return {
    theory: 'smc',
    label: 'SMC',
    bias: 'neutral',
    direction: 0,
    confidence: 0,
    regime: 'insufficient',
    headline: 'SMC 样本不足',
    summary: reason,
    invalidation: null,
    keyLevels: [],
    signals: [],
    evidence: [reason],
    marks: [],
    details: {
      precision: precision ?? null,
      external: { trend: 0, events: [], protectedLow: null, protectedHigh: null },
      internal: { trend: 0, events: [], protectedLow: null, protectedHigh: null },
      orderBlocks: [],
      breakers: [],
      fvgs: [],
      ifvgs: [],
      liquidity: { pools: [], eqPools: [], sweeps: [], priorDay: null },
      dealingRange: null,
    },
  };
}

/**
 * Authentic Smart Money Concepts (SMC) analyzer.
 * @param {Array} bars
 * @param {object} [options]
 */
export function analyzeSMC(bars, options = {}) {
  const precision = options?.precision;
  const fmt = v => formatPriceCompact(v, precision);

  let closed;
  let intervalMs = null;
  if (options?.normalized && Array.isArray(bars)) {
    closed = bars;
    intervalMs = Number.isFinite(options.intervalMs) ? options.intervalMs : null;
  } else {
    const norm = normalizeClosedBars(bars, options?.intervalMs ?? options?.interval, options);
    closed = norm.closed;
    intervalMs = norm.intervalMs;
  }

  if (!closed || closed.length < 15) {
    return emptyResult('SMC 结构状态机至少需要 15 根已收盘 K 线以确认高低摆动与失衡区。', precision);
  }

  const lastBar = closed.at(-1);
  const lastPrice = lastBar.close;
  const atrSeries = calcATR(closed, 14);
  const getAtr = buildAtrAccessor(closed, atrSeries);
  const currentAtr = getAtr(closed.length - 1);

  // 1. Dual-tier Swing Extraction (External Major + Internal Minor)
  let extSwings = extractSwings(closed, {
    atr: atrSeries,
    atrMult: options?.externalAtrMult ?? 1.5,
    minBars: options?.externalMinBars ?? 5,
    radius: options?.externalRadius ?? 3,
  });
  if (extSwings.length < 4) {
    extSwings = extractSwings(closed, {
      atr: atrSeries,
      atrMult: 1.0,
      minBars: 3,
      radius: 2,
    });
  }
  const intSwings = extractSwings(closed, {
    atr: atrSeries,
    atrMult: options?.internalAtrMult ?? 0.65,
    minBars: options?.internalMinBars ?? 2,
    radius: options?.internalRadius ?? 1,
  });

  // 2. Persistent Dual-Layer Structure State Machine
  const external = runStructureStateMachine(closed, extSwings, getAtr, 'external');
  const internal = runStructureStateMachine(closed, intSwings, getAtr, 'internal');

  // 3. Full-Window FVGs (BISI / SIBI) & IFVGs
  const fvgs = detectFVGs(closed, getAtr, options?.fvgMinAtr ?? 0.2);
  const activeFvgs = fvgs.filter(f => f.status === 'open' || f.status === 'ce_tested');
  const activeIfvgs = fvgs.filter(f => f.status === 'ifvg');

  // 4. Displacement-Gated Order Blocks & Breaker Blocks
  const allStructureEvents = [...external.events, ...internal.events]
    .sort((a, b) => a.breakIndex - b.breakIndex || (a.tier === 'external' ? -1 : 1));
  const allBlocks = detectOrderBlocks(closed, allStructureEvents, fvgs, getAtr, options?.obDisplacementAtr ?? 1.2);
  const orderBlocks = allBlocks.filter(b => !b.isBreaker);
  const breakers = allBlocks.filter(b => b.isBreaker && b.status !== 'invalidated_breaker');
  const activeOrderBlocks = orderBlocks.filter(b => b.status === 'unmitigated' || b.status === 'touched');

  // 5. Liquidity Pools (BSL / SSL / EQH / EQL), Sweeps & PDH/PDL
  const combinedSwings = [...extSwings];
  for (const s of intSwings) {
    if (!combinedSwings.some(e => e.index === s.index && e.type === s.type)) {
      combinedSwings.push(s);
    }
  }
  combinedSwings.sort((a, b) => a.index - b.index);
  const liquidity = detectLiquidity(closed, combinedSwings, getAtr, intervalMs);

  // 6. Dealing Range (Premium / Equilibrium / Discount / OTE)
  const dealingRange = computeDealingRange(closed, external, extSwings);

  // 7. Synthesize Direction, Bias, Regime, Confidence & Invalidation
  let direction = external.trend !== 0 ? external.trend : internal.trend;
  let score = 0;
  if (external.trend !== 0) score += external.trend * 0.45;
  if (internal.trend !== 0) score += internal.trend * 0.2;

  const recentSweeps = liquidity.sweeps.filter(s => closed.length - 1 - (s.sweepIndex ?? 0) <= 12);
  const latestSweep = recentSweeps[0] || null;
  if (latestSweep) {
    // SSL sweep is bullish reversal fuel; BSL sweep is bearish reversal fuel.
    score += (latestSweep.side === 'SSL' ? 1 : -1) * 0.12;
  }

  // Dealing range alignment
  if (dealingRange && direction !== 0) {
    if ((direction === 1 && dealingRange.zone === 'discount') ||
        (direction === -1 && dealingRange.zone === 'premium')) {
      score += direction * 0.1;
    }
    if (dealingRange.ote.inOTE) {
      score += direction * 0.08;
    }
  }

  // Active OB / FVG confluence in trend direction near price (within 2.5 ATR)
  const nearAlignedOB = activeOrderBlocks.find(
    ob => ob.activeDirection === direction &&
      Math.abs(lastPrice - ob.mid) <= Math.max(currentAtr * 3, lastPrice * 0.03)
  );
  const nearAlignedFVG = activeFvgs.find(
    f => f.activeDirection === direction &&
      Math.abs(lastPrice - f.ce) <= Math.max(currentAtr * 3, lastPrice * 0.03)
  );
  if (nearAlignedOB) score += direction * 0.07;
  if (nearAlignedFVG) score += direction * 0.05;

  if (direction === 0 && Math.abs(score) >= 0.15) {
    direction = score > 0 ? 1 : -1;
  }

  const bias = direction === 1 ? 'bullish' : direction === -1 ? 'bearish' : 'neutral';

  // Confidence calibration (0..1)
  let confidence = 0.25;
  if (external.trend !== 0) confidence += 0.25;
  if (external.trend !== 0 && internal.trend === external.trend) confidence += 0.15;
  else if (external.trend !== 0 && internal.trend === -external.trend) confidence -= 0.1;
  if (external.lastEvent) confidence += 0.1;
  if (nearAlignedOB || nearAlignedFVG) confidence += 0.1;
  if (dealingRange?.ote.inOTE) confidence += 0.08;
  if (latestSweep && ((latestSweep.side === 'SSL' && direction === 1) || (latestSweep.side === 'BSL' && direction === -1))) {
    confidence += 0.07;
  }
  if (direction === 0) confidence = Math.min(confidence, 0.35);
  confidence = Number(Math.max(0.05, Math.min(0.95, confidence)).toFixed(2));

  // Regime classification
  let regime = 'ranging';
  if (external.lastEvent?.kind === 'CHoCH' && closed.length - 1 - external.lastEvent.breakIndex <= 15) {
    regime = 'reversal';
  } else if (external.trend === 1) {
    regime = internal.trend === -1 ? 'pullback_in_uptrend' : 'trending_up';
  } else if (external.trend === -1) {
    regime = internal.trend === 1 ? 'pullback_in_downtrend' : 'trending_down';
  }

  // Structural Invalidation (Protected Strong Low / High)
  let invalidation = null;
  if (direction === 1 && (external.protectedLow || internal.protectedLow)) {
    const p = external.protectedLow || internal.protectedLow;
    invalidation = {
      price: p.price,
      side: 'below',
      reason: `收盘跌破外部保护强低点 ${fmt(p.price)} 将触发看空 CHoCH，多头结构失效`,
    };
  } else if (direction === -1 && (external.protectedHigh || internal.protectedHigh)) {
    const p = external.protectedHigh || internal.protectedHigh;
    invalidation = {
      price: p.price,
      side: 'above',
      reason: `收盘突破外部保护强高点 ${fmt(p.price)} 将触发看多 CHoCH，空头结构失效`,
    };
  }

  // 8. Signals, Key Levels & Evidence
  const signals = [];
  const keyLevels = [];
  const evidence = [];

  if (external.lastEvent) {
    const ev = external.lastEvent;
    signals.push({
      type: ev.kind.toLowerCase(),
      label: `外部 ${ev.kind} (${ev.direction === 1 ? '看多' : '看空'})`,
      direction: ev.direction,
      price: ev.pivotPrice,
      timestamp: ev.breakTime,
      strength: Number(Math.min(1, 0.55 + ev.displacementAtr * 0.15).toFixed(2)),
      status: 'confirmed',
      invalidation: invalidation?.price ?? null,
      detail: `收盘 ${fmt(ev.breakClose)} 突破 ${fmt(ev.pivotPrice)}（位移 ${ev.displacementAtr.toFixed(2)}×ATR）`,
    });
    evidence.push(
      `外部结构${external.trend === 1 ? '看多' : '看空'}：最近事件为 ${ev.kind}（收盘 ${fmt(ev.breakClose)} 突破 ${fmt(ev.pivotPrice)}，位移 ${ev.displacementAtr.toFixed(2)}×ATR）。`
    );
  } else {
    evidence.push('外部结构尚未形成明确收盘突破（BoS/CHoCH），维持区间观察。');
  }

  if (internal.lastEvent) {
    const iev = internal.lastEvent;
    const aligned = external.trend !== 0 && internal.trend === external.trend;
    signals.push({
      type: `internal_${iev.kind.toLowerCase()}`,
      label: `内部 ${iev.kind} (${iev.direction === 1 ? '看多' : '看空'})`,
      direction: iev.direction,
      price: iev.pivotPrice,
      timestamp: iev.breakTime,
      strength: 0.55,
      status: 'confirmed',
      detail: aligned ? '与外部结构同向共振' : '内部次级回撤/反抽信号',
    });
    evidence.push(
      `内部结构${internal.trend === 1 ? '偏多' : internal.trend === -1 ? '偏空' : '中性'}（最近内部 ${iev.kind} 于 ${fmt(iev.pivotPrice)}），${aligned ? '与外部主结构同向' : '与外部主结构存在级别分歧'}。`
    );
  }

  if (invalidation) {
    keyLevels.push({
      label: direction === 1 ? '保护强低点' : '保护强高点',
      price: invalidation.price,
      role: 'invalidation',
      kind: 'protected_swing',
      strength: 1,
    });
  }

  // Dealing range evidence & levels
  if (dealingRange) {
    const zoneLabel = dealingRange.zone === 'premium' ? '溢价区(Premium)' : dealingRange.zone === 'discount' ? '折价区(Discount)' : '均衡位(EQ)';
    const pct = (dealingRange.ratio * 100).toFixed(1);
    evidence.push(
      `交易区间 ${fmt(dealingRange.low)}–${fmt(dealingRange.high)}，均衡位(50%) ${fmt(dealingRange.equilibrium)}，现价位于 ${pct}%（${zoneLabel}）${dealingRange.ote.inOTE ? '，已进入 OTE(61.8%–79%) 黄金区' : ''}。`
    );
    keyLevels.push({
      label: 'EQ 50%',
      price: dealingRange.equilibrium,
      role: 'equilibrium',
      kind: 'dealing_range',
      strength: 0.7,
    });
    keyLevels.push({
      label: 'OTE 中轴',
      price: dealingRange.ote.mid,
      role: direction === 1 ? 'support' : 'resistance',
      kind: 'ote',
      strength: 0.75,
    });
  }

  // Nearest relevant Order Blocks & Breakers
  const relevantOBs = [...activeOrderBlocks]
    .sort((a, b) => Math.abs(a.mid - lastPrice) - Math.abs(b.mid - lastPrice))
    .slice(0, 3);
  const relevantBreakers = [...breakers]
    .sort((a, b) => (b.brokenAt ?? 0) - (a.brokenAt ?? 0))
    .slice(0, 2);

  for (const ob of relevantOBs) {
    const tag = ob.direction === 1 ? '看多 OB' : '看空 OB';
    keyLevels.push({
      label: `${tag} (${ob.status === 'unmitigated' ? '未回补' : '已触及'})`,
      price: ob.mid,
      low: ob.low,
      high: ob.high,
      role: ob.direction === 1 ? 'support' : 'resistance',
      kind: 'order_block',
      timestamp: ob.timestamp,
      strength: ob.status === 'unmitigated' ? 0.9 : 0.7,
    });
  }
  for (const br of relevantBreakers) {
    const tag = br.activeDirection === 1 ? '看多 Breaker' : '看空 Breaker';
    keyLevels.push({
      label: tag,
      price: br.mid,
      low: br.low,
      high: br.high,
      role: br.activeDirection === 1 ? 'support' : 'resistance',
      kind: 'breaker_block',
      timestamp: br.timestamp,
      strength: 0.8,
    });
  }
  if (relevantOBs.length || relevantBreakers.length) {
    const obSummary = relevantOBs.map(ob => `${ob.direction === 1 ? '多' : '空'}OB ${fmt(ob.low)}–${fmt(ob.high)}(${ob.status === 'unmitigated' ? '未测' : '已测'})`).join('、');
    const brSummary = relevantBreakers.map(br => `${br.activeDirection === 1 ? '多' : '空'}Breaker ${fmt(br.low)}–${fmt(br.high)}`).join('、');
    evidence.push(`有效订单块/破坏块：${[obSummary, brSummary].filter(Boolean).join('；')}。`);
  }

  // Nearest active FVGs & IFVGs
  const relevantFvgs = [...activeFvgs]
    .sort((a, b) => Math.abs(a.ce - lastPrice) - Math.abs(b.ce - lastPrice))
    .slice(0, 3);
  const relevantIfvgs = [...activeIfvgs]
    .sort((a, b) => (b.invertedAt ?? 0) - (a.invertedAt ?? 0))
    .slice(0, 2);

  for (const f of relevantFvgs) {
    keyLevels.push({
      label: `${f.type} FVG (${f.status === 'open' ? '未补' : 'CE已测'})`,
      price: f.ce,
      low: f.low,
      high: f.high,
      role: f.direction === 1 ? 'support' : 'resistance',
      kind: 'fvg',
      timestamp: f.confirmedTime,
      strength: f.status === 'open' ? 0.8 : 0.65,
    });
  }
  if (relevantFvgs.length || relevantIfvgs.length) {
    const fvgParts = relevantFvgs.map(f => `${f.type} ${fmt(f.low)}–${fmt(f.high)}`);
    const ifvgParts = relevantIfvgs.map(f => `IFVG(${f.activeDirection === 1 ? '转多' : '转空'}) ${fmt(f.low)}–${fmt(f.high)}`);
    evidence.push(`失衡区(FVG/IFVG)：${[...fvgParts, ...ifvgParts].join('、')}。`);
  }

  // Liquidity pools & sweeps
  const restingBSL = liquidity.pools
    .filter(p => p.side === 'BSL' && p.status === 'resting' && p.price > lastPrice)
    .sort((a, b) => (b.kind === 'EQH' ? 1 : 0) - (a.kind === 'EQH' ? 1 : 0) || a.price - b.price)[0] || null;
  const restingSSL = liquidity.pools
    .filter(p => p.side === 'SSL' && p.status === 'resting' && p.price < lastPrice)
    .sort((a, b) => (b.kind === 'EQL' ? 1 : 0) - (a.kind === 'EQL' ? 1 : 0) || b.price - a.price)[0] || null;

  if (restingBSL) {
    keyLevels.push({
      label: `${restingBSL.kind} 买方流动性`,
      price: restingBSL.price,
      role: 'liquidity',
      kind: restingBSL.kind.toLowerCase(),
      timestamp: restingBSL.lastTime,
      strength: restingBSL.kind === 'EQH' ? 0.85 : 0.65,
    });
  }
  if (restingSSL) {
    keyLevels.push({
      label: `${restingSSL.kind} 卖方流动性`,
      price: restingSSL.price,
      role: 'liquidity',
      kind: restingSSL.kind.toLowerCase(),
      timestamp: restingSSL.lastTime,
      strength: restingSSL.kind === 'EQL' ? 0.85 : 0.65,
    });
  }
  if (liquidity.priorDay) {
    keyLevels.push({ label: 'PDH', price: liquidity.priorDay.pdh, role: 'liquidity', kind: 'pdh', timestamp: liquidity.priorDay.pdhTime, strength: 0.75 });
    keyLevels.push({ label: 'PDL', price: liquidity.priorDay.pdl, role: 'liquidity', kind: 'pdl', timestamp: liquidity.priorDay.pdlTime, strength: 0.75 });
  }
  if (latestSweep) {
    const dir = latestSweep.side === 'SSL' ? 1 : -1;
    signals.push({
      type: 'liquidity_sweep',
      label: `扫 ${latestSweep.kind} 流动性`,
      direction: dir,
      price: latestSweep.price,
      timestamp: latestSweep.sweepTime,
      strength: 0.78,
      status: 'confirmed',
      invalidation: latestSweep.sweepExtreme,
      detail: `影线刺穿 ${fmt(latestSweep.price)} 至 ${fmt(latestSweep.sweepExtreme)} 后收回区间内`,
    });
    evidence.push(`流动性猎杀：近期刺穿 ${latestSweep.kind} (${fmt(latestSweep.price)}) 后收盘收回，${dir === 1 ? '偏多反转催化' : '偏空反转催化'}。`);
  } else if (restingBSL || restingSSL) {
    const parts = [];
    if (restingBSL) parts.push(`上方 ${restingBSL.kind} ${fmt(restingBSL.price)}`);
    if (restingSSL) parts.push(`下方 ${restingSSL.kind} ${fmt(restingSSL.price)}`);
    evidence.push(`未猎取流动性池：${parts.join('，')}。`);
  }

  // 9. Chart Overlay Marks (layer: 'smc', cleanly capped for readability)
  const marks = [];
  const endTime = lastBar.timestamp;

  // Recent BoS / CHoCH break lines (up to 3 external + 1 latest internal)
  const markedEvents = [
    ...external.events.slice(-3),
    ...(internal.lastEvent && (!external.lastEvent || internal.lastEvent.breakIndex > external.lastEvent.breakIndex) ? [internal.lastEvent] : []),
  ];
  for (const ev of markedEvents) {
    const arrow = ev.direction === 1 ? '↑' : '↓';
    const prefix = ev.tier === 'internal' ? 'i' : '';
    marks.push({
      layer: 'smc',
      kind: 'segment',
      dashed: ev.tier === 'internal',
      role: ev.kind === 'CHoCH' ? 'reversal' : 'structure',
      label: `${prefix}${ev.kind}${arrow}`,
      points: [
        { timestamp: ev.pivotTime, value: ev.pivotPrice },
        { timestamp: ev.breakTime, value: ev.pivotPrice },
      ],
    });
  }

  // Active Order Blocks & Breakers (capped to 3 total)
  const zoneBlocks = [
    ...relevantOBs.slice(0, 2),
    ...relevantBreakers.slice(0, 1),
  ].slice(0, 3);
  for (const b of zoneBlocks) {
    const lbl = b.isBreaker
      ? (b.activeDirection === 1 ? 'Breaker+' : 'Breaker-')
      : (b.direction === 1 ? 'OB+' : 'OB-');
    marks.push({
      layer: 'smc',
      kind: 'zone',
      role: b.isBreaker ? 'breaker' : 'order_block',
      label: lbl,
      points: [
        { timestamp: b.timestamp, value: b.high },
        { timestamp: endTime, value: b.low },
      ],
    });
  }

  // Active FVGs & IFVGs (capped to 3 total)
  const zoneFvgs = [
    ...relevantFvgs.slice(0, 2),
    ...relevantIfvgs.slice(0, 1),
  ].slice(0, 3);
  for (const f of zoneFvgs) {
    const lbl = f.isIFVG
      ? (f.activeDirection === 1 ? 'IFVG+' : 'IFVG-')
      : (f.direction === 1 ? 'FVG+' : 'FVG-');
    marks.push({
      layer: 'smc',
      kind: 'zone',
      role: f.isIFVG ? 'ifvg' : 'fvg',
      label: lbl,
      points: [
        { timestamp: f.startTime, value: f.high },
        { timestamp: endTime, value: f.low },
      ],
    });
  }

  // Dealing Range EQ + OTE zone
  if (dealingRange) {
    marks.push({
      layer: 'smc',
      kind: 'level',
      dashed: true,
      role: 'equilibrium',
      label: 'EQ 50%',
      points: [
        { timestamp: dealingRange.startTime, value: dealingRange.equilibrium },
        { timestamp: endTime, value: dealingRange.equilibrium },
      ],
    });
    if (external.trend !== 0) {
      marks.push({
        layer: 'smc',
        kind: 'zone',
        role: 'ote',
        label: 'OTE',
        points: [
          { timestamp: dealingRange.startTime, value: dealingRange.ote.high },
          { timestamp: endTime, value: dealingRange.ote.low },
        ],
      });
    }
  }

  // Resting Liquidity Levels (BSL/EQH, SSL/EQL) + PDH/PDL
  if (restingBSL) {
    marks.push({
      layer: 'smc',
      kind: 'level',
      dashed: true,
      role: 'liquidity',
      label: restingBSL.kind,
      points: [
        { timestamp: restingBSL.startTime, value: restingBSL.price },
        { timestamp: endTime, value: restingBSL.price },
      ],
    });
  }
  if (restingSSL) {
    marks.push({
      layer: 'smc',
      kind: 'level',
      dashed: true,
      role: 'liquidity',
      label: restingSSL.kind,
      points: [
        { timestamp: restingSSL.startTime, value: restingSSL.price },
        { timestamp: endTime, value: restingSSL.price },
      ],
    });
  }
  if (liquidity.priorDay) {
    marks.push({
      layer: 'smc',
      kind: 'level',
      dashed: true,
      role: 'pdh',
      label: 'PDH',
      points: [
        { timestamp: liquidity.priorDay.pdhTime, value: liquidity.priorDay.pdh },
        { timestamp: endTime, value: liquidity.priorDay.pdh },
      ],
    });
    marks.push({
      layer: 'smc',
      kind: 'level',
      dashed: true,
      role: 'pdl',
      label: 'PDL',
      points: [
        { timestamp: liquidity.priorDay.pdlTime, value: liquidity.priorDay.pdl },
        { timestamp: endTime, value: liquidity.priorDay.pdl },
      ],
    });
  }

  // Recent Sweep Markers (up to 2)
  for (const sw of recentSweeps.slice(0, 2)) {
    const text = sw.side === 'SSL' ? `扫${sw.kind}` : `扫${sw.kind}`;
    marks.push({
      layer: 'smc',
      kind: 'marker',
      role: 'sweep',
      label: text,
      points: [{ timestamp: sw.sweepTime, value: sw.sweepExtreme, text }],
    });
  }

  const headline = external.lastEvent
    ? `SMC ${bias === 'bullish' ? '看多' : bias === 'bearish' ? '看空' : '中性'} · 外部 ${external.lastEvent.kind} (${dealingRange ? (dealingRange.zone === 'discount' ? '折价区' : dealingRange.zone === 'premium' ? '溢价区' : '均衡位') : '结构确认'})`
    : `SMC ${bias === 'bullish' ? '偏多' : bias === 'bearish' ? '偏空' : '区间整理'} · 等待外部结构突破`;

  const summary = evidence.slice(0, 3).join(' ');

  return {
    theory: 'smc',
    label: 'SMC',
    bias,
    direction,
    confidence,
    regime,
    headline,
    summary,
    invalidation,
    keyLevels,
    signals,
    evidence,
    marks,
    details: {
      external,
      internal,
      orderBlocks,
      activeOrderBlocks,
      breakers,
      fvgs,
      activeFvgs,
      ifvgs: activeIfvgs,
      liquidity,
      dealingRange,
      atr: currentAtr,
    },
  };
}
