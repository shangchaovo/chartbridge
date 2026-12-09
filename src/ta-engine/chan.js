// Pure isomorphic ESM Authentic Chan Theory (缠论) Engine.
// Implements directional K-line inclusion merging (fixing the initial !direction bar-drop bug),
// strict 3-bar fractals, strict New-Definition strokes (新笔 + intermediate extreme validation),
// true Line Segments (线段 via 特征序列 with Case 1 & Case 2 gap handling),
// full-history Zhongshu (中枢) lifecycle (ZG/ZD/GG/DD, 延伸/扩张/新生),
// Zhongshu-anchored MACD area divergence (a vs b + DIF/DEA zero-axis pullback),
// and 1B/2B/3B & 1S/2S/3S Buy/Sell Points with exact invalidation prices.

import {
  normalizeClosedBars,
  calcMACD,
  formatPriceCompact,
} from './primitives.js';

/**
 * Step 1: Directional K-line inclusion merging (包含处理).
 * Preserves original ht (high timestamp), lt (low timestamp), and raw bar indices.
 * Fixes the legacy !direction bar-drop bug by directionally merging bars[0] & bars[1]
 * using bar 0's polarity when an inclusion occurs before trend direction is established.
 */
export function mergeChanKlines(bars) {
  if (!Array.isArray(bars) || !bars.length) return [];
  const merged = [];
  let direction = 0;

  const isIncluded = (a, b) =>
    (a.high >= b.high && a.low <= b.low) || (b.high >= a.high && b.low <= a.low);

  for (let idx = 0; idx < bars.length; idx++) {
    const b = bars[idx];
    const next = {
      high: b.high,
      low: b.low,
      open: b.open,
      close: b.close,
      ht: b.timestamp,
      lt: b.timestamp,
      highIndex: idx,
      lowIndex: idx,
      startIndex: idx,
      endIndex: idx,
      count: 1,
    };

    const last = merged.at(-1);
    if (!last) {
      merged.push(next);
      continue;
    }

    if (!isIncluded(last, next)) {
      direction = next.high > last.high ? 1 : -1;
      merged.push(next);
      continue;
    }

    // Inclusion detected: never drop the initial bar when direction === 0.
    // Infer initial merge direction from prior bar's polarity (or close progression if doji).
    const mergeDir = direction !== 0
      ? direction
      : (last.close > last.open ? 1 : last.close < last.open ? -1 : (next.close >= last.close ? 1 : -1));

    if (mergeDir === 1) {
      if (next.high >= last.high) {
        last.high = next.high;
        last.ht = next.ht;
        last.highIndex = next.highIndex;
      }
      if (next.low >= last.low) {
        last.low = next.low;
        last.lt = next.lt;
        last.lowIndex = next.lowIndex;
      }
    } else {
      if (next.high <= last.high) {
        last.high = next.high;
        last.ht = next.ht;
        last.highIndex = next.highIndex;
      }
      if (next.low <= last.low) {
        last.low = next.low;
        last.lt = next.lt;
        last.lowIndex = next.lowIndex;
      }
    }
    last.close = next.close;
    last.endIndex = idx;
    last.count++;
  }

  return merged;
}

/**
 * Step 2: Strict 3-bar merged Top/Bottom Fractals (顶/底分型).
 */
export function extractChanFractals(merged) {
  if (!Array.isArray(merged) || merged.length < 3) return [];
  const fractals = [];

  for (let i = 1; i < merged.length - 1; i++) {
    const a = merged[i - 1];
    const b = merged[i];
    const c = merged[i + 1];

    const isTop = b.high > a.high && b.high > c.high && b.low > a.low && b.low > c.low;
    const isBottom = b.low < a.low && b.low < c.low && b.high < a.high && b.high < c.high;

    if (isTop && !isBottom) {
      fractals.push({
        mergedIndex: i,
        top: true,
        price: b.high,
        timestamp: b.ht,
        rawIndex: b.highIndex,
        high: b.high,
        low: b.low,
      });
    } else if (isBottom && !isTop) {
      fractals.push({
        mergedIndex: i,
        top: false,
        price: b.low,
        timestamp: b.lt,
        rawIndex: b.lowIndex,
        high: b.high,
        low: b.low,
      });
    }
  }

  return fractals;
}

/**
 * Validate intermediate merged bars inside a candidate stroke [prev -> next].
 * Ensures no intermediate bar breaches the stroke's endpoint extremes.
 */
function hasValidIntermediateExtremes(merged, prev, next) {
  const start = prev.mergedIndex;
  const end = next.mergedIndex;
  if (next.top) {
    // Up stroke: bottom -> top
    for (let k = start + 1; k < end; k++) {
      if (merged[k].high > next.price) return false;
      if (merged[k].low < prev.price) return false;
    }
  } else {
    // Down stroke: top -> bottom
    for (let k = start + 1; k < end; k++) {
      if (merged[k].low < next.price) return false;
      if (merged[k].high > prev.price) return false;
    }
  }
  return true;
}

/**
 * Step 3: Strict New-Definition Strokes (新笔).
 * Enforces:
 *   1) >= 4 merged bars separation (at least 1 independent merged K-line between fractals)
 *   2) Non-overlapping fractal center highs/lows (top.high > bottom.high && top.low > bottom.low)
 *   3) Intermediate-bar extreme validation inside every stroke
 */
export function buildChanStrokes(merged, fractals) {
  if (!Array.isArray(fractals) || fractals.length < 2) {
    return { pivots: fractals ? fractals.slice(0, 1) : [], strokes: [] };
  }

  const pivots = [];

  for (const f of fractals) {
    const last = pivots.at(-1);
    if (!last) {
      pivots.push(f);
      continue;
    }

    if (f.top === last.top) {
      // Same-side fractal: extend the current stroke endpoint if strictly more extreme.
      const moreExtreme = f.top ? f.price > last.price : f.price < last.price;
      if (!moreExtreme) continue;
      if (pivots.length >= 2) {
        const prevStart = pivots.at(-2);
        // Ensure extending last -> f does not break prevStart's extreme in between.
        let breachedStart = false;
        for (let k = last.mergedIndex; k < f.mergedIndex; k++) {
          if (f.top && merged[k].low < prevStart.price) { breachedStart = true; break; }
          if (!f.top && merged[k].high > prevStart.price) { breachedStart = true; break; }
        }
        if (breachedStart) continue;
      }
      pivots[pivots.length - 1] = f;
      continue;
    }

    // Opposite-side fractal: check strict 新笔 rules.
    const spacingOk = f.mergedIndex - last.mergedIndex >= 4;
    if (!spacingOk) continue;

    const rangeOk = f.top
      ? (f.high > last.high && f.low > last.low && f.price > last.price)
      : (f.low < last.low && f.high < last.high && f.price < last.price);
    if (!rangeOk) continue;

    if (!hasValidIntermediateExtremes(merged, last, f)) continue;

    pivots.push(f);
  }

  const strokes = [];
  for (let i = 0; i < pivots.length - 1; i++) {
    const start = pivots[i];
    const end = pivots[i + 1];
    const direction = end.top ? 1 : -1;
    strokes.push({
      index: i,
      direction,
      start,
      end,
      high: Math.max(start.price, end.price),
      low: Math.min(start.price, end.price),
      startMergedIndex: start.mergedIndex,
      endMergedIndex: end.mergedIndex,
      rawStartIndex: start.rawIndex,
      rawEndIndex: end.rawIndex,
      startTime: start.timestamp,
      endTime: end.timestamp,
    });
  }

  return { pivots, strokes };
}

/**
 * Standardize a characteristic sequence with directional inclusion merging.
 * dir === 1 (upward segment -> upward merge of counter-trend down strokes, looking for top fractal)
 * dir === -1 (downward segment -> downward merge of counter-trend up strokes, looking for bottom fractal)
 */
function standardizeCharacteristicSequence(rawElements, dir) {
  const out = [];
  for (const el of rawElements) {
    const next = { ...el };
    const prev = out.at(-1);
    if (!prev) {
      out.push(next);
      continue;
    }

    const prevContainsNext = prev.high >= next.high && prev.low <= next.low;
    const nextContainsPrev = next.high >= prev.high && next.low <= prev.low;

    if (!prevContainsNext && !nextContainsPrev) {
      out.push(next);
      continue;
    }

    // Critical Chan rule: if `next` sets a new segment extreme AND engulfs `prev`
    // (breaking through prev's opposite bound from a new peak/trough), keep them
    // separate so the turning-point breakdown is not erased by inclusion merging.
    const isEngulfingBreakdown = dir === 1
      ? (next.high > prev.high && next.low < prev.low)
      : (next.low < prev.low && next.high > prev.high);

    if (isEngulfingBreakdown) {
      out.push(next);
      continue;
    }

    if (dir === 1) {
      // Upward merge: max(high), max(low)
      if (next.high >= prev.high) {
        prev.high = next.high;
        prev.peakStrokeIndex = next.peakStrokeIndex;
        prev.peakPivot = next.peakPivot;
      }
      if (next.low >= prev.low) {
        prev.low = next.low;
      }
      prev.endStrokeIndex = next.endStrokeIndex;
    } else {
      // Downward merge: min(high), min(low)
      if (next.low <= prev.low) {
        prev.low = next.low;
        prev.peakStrokeIndex = next.peakStrokeIndex;
        prev.peakPivot = next.peakPivot;
      }
      if (next.high <= prev.high) {
        prev.high = next.high;
      }
      prev.endStrokeIndex = next.endStrokeIndex;
    }
  }
  return out;
}

/**
 * Check whether the reverse characteristic sequence starting at `turnStrokeIdx`
 * confirms a fractal (used for Chan Theory Case 2 / 第二种情况 gap confirmation).
 */
function hasReverseCharacteristicFractal(strokes, turnStrokeIdx, reverseDir) {
  const revElements = [];
  for (let i = turnStrokeIdx + 1; i < strokes.length; i++) {
    const s = strokes[i];
    if (s.direction === -reverseDir) {
      revElements.push({
        high: s.high,
        low: s.low,
        strokeIndex: i,
        peakStrokeIndex: i,
        endStrokeIndex: i,
        peakPivot: s.start,
      });
    }
  }
  if (revElements.length < 3) return false;
  const std = standardizeCharacteristicSequence(revElements, reverseDir);
  for (let j = 1; j < std.length - 1; j++) {
    const a = std[j - 1];
    const b = std[j];
    const c = std[j + 1];
    if (reverseDir === -1) {
      // Looking for bottom fractal in reverse downward segment's upward elements
      if (b.low < a.low && b.low < c.low && b.high < a.high && b.high < c.high) return true;
    } else {
      // Looking for top fractal in reverse upward segment's downward elements
      if (b.high > a.high && b.high > c.high && b.low > a.low && b.low > c.low) return true;
    }
  }
  return false;
}

/**
 * Step 4: True Line Segments (线段) via Characteristic Sequence (特征序列).
 * Supports both Case 1 (第一种情况, no gap between e1 & e2) and Case 2 (第二种情况,
 * gap between e1 & e2 confirmed by reverse characteristic sequence fractal or full gap-close).
 */
export function buildChanSegments(strokes) {
  if (!Array.isArray(strokes) || strokes.length < 3) return [];

  const segments = [];
  let startIdx = 0;

  while (startIdx <= strokes.length - 3) {
    const dir = strokes[startIdx].direction;
    // Collect counter-trend strokes inside this candidate segment (starting at startIdx + 1).
    const rawElements = [];
    for (let i = startIdx + 1; i < strokes.length; i++) {
      const s = strokes[i];
      if (s.direction === -dir) {
        rawElements.push({
          high: s.high,
          low: s.low,
          strokeIndex: i,
          peakStrokeIndex: i,
          endStrokeIndex: i,
          peakPivot: s.start, // The segment turning point sits at the start of this counter-trend stroke
        });
      }
    }

    const std = standardizeCharacteristicSequence(rawElements, dir);
    let breakMatch = null;

    for (let j = 1; j < std.length - 1; j++) {
      const e1 = std[j - 1];
      const e2 = std[j];
      const e3 = std[j + 1];

      const isFractal = dir === 1
        ? (e2.high > e1.high && e2.high > e3.high && e2.low > e1.low && e2.low > e3.low) ||
          (e2.high > e1.high && e2.low < e1.low && e3.high < e2.high && e3.low < e2.low)
        : (e2.low < e1.low && e2.low < e3.low && e2.high < e1.high && e2.high < e3.high) ||
          (e2.low < e1.low && e2.high > e1.high && e3.low > e2.low && e3.high > e2.high);

      if (!isFractal) continue;

      // Ensure at least 3 strokes in the segment up to the turning point (peakStrokeIndex - startIdx >= 3).
      // (If peakStrokeIndex === startIdx + 1, only 1 stroke completed before peak — keep scanning unless unavoidable.)
      const turnIdx = e2.peakStrokeIndex;
      if (turnIdx - startIdx < 3) continue;

      // Verify e2.peakPivot is the true extreme of [startIdx .. turnIdx - 1]
      const endStrokeIdx = turnIdx - 1;
      const peakPrice = e2.peakPivot.price;
      let trueExtreme = true;
      for (let k = startIdx; k <= endStrokeIdx; k++) {
        if (dir === 1 && strokes[k].high > peakPrice) { trueExtreme = false; break; }
        if (dir === -1 && strokes[k].low < peakPrice) { trueExtreme = false; break; }
      }
      if (!trueExtreme) continue;

      // Check Case 1 (no gap) vs Case 2 (gap between e1 and e2)
      const hasGap = dir === 1 ? e1.high < e2.low : e1.low > e2.high;

      if (!hasGap) {
        breakMatch = {
          endStrokeIdx,
          nextStartIdx: turnIdx,
          breakCase: 'case1',
          confirmedAtStroke: e3.endStrokeIndex,
        };
        break;
      }

      // Case 2 (第二种情况): gap exists between e1 and e2.
      // Confirmed if reverse characteristic sequence from turnIdx forms a fractal,
      // OR a subsequent stroke breaks past e1's boundary without first exceeding e2's extreme.
      const revConfirmed = hasReverseCharacteristicFractal(strokes, turnIdx, -dir);
      let gapClosed = false;
      for (let k = turnIdx; k < strokes.length; k++) {
        if (dir === 1 && strokes[k].high > peakPrice) break;
        if (dir === -1 && strokes[k].low < peakPrice) break;
        if (dir === 1 && strokes[k].low <= e1.high) { gapClosed = true; break; }
        if (dir === -1 && strokes[k].high >= e1.low) { gapClosed = true; break; }
      }

      if (revConfirmed || gapClosed) {
        breakMatch = {
          endStrokeIdx,
          nextStartIdx: turnIdx,
          breakCase: 'case2',
          confirmedAtStroke: e3.endStrokeIndex,
        };
        break;
      }
    }

    if (breakMatch) {
      const startStroke = strokes[startIdx];
      const endStroke = strokes[breakMatch.endStrokeIdx];
      segments.push({
        index: segments.length,
        direction: dir,
        start: startStroke.start,
        end: endStroke.end,
        startStrokeIndex: startIdx,
        endStrokeIndex: breakMatch.endStrokeIdx,
        strokeCount: breakMatch.endStrokeIdx - startIdx + 1,
        breakCase: breakMatch.breakCase,
        confirmed: true,
        high: Math.max(startStroke.start.price, endStroke.end.price),
        low: Math.min(startStroke.start.price, endStroke.end.price),
        startTime: startStroke.startTime,
        endTime: endStroke.endTime,
        rawStartIndex: startStroke.rawStartIndex,
        rawEndIndex: endStroke.rawEndIndex,
      });
      startIdx = breakMatch.nextStartIdx;
    } else {
      // No break yet: emit the active (in-progress) segment to the furthest extreme in `dir`.
      let bestIdx = startIdx;
      for (let k = startIdx; k < strokes.length; k++) {
        if (strokes[k].direction !== dir) continue;
        if (dir === 1 ? strokes[k].end.price >= strokes[bestIdx].end.price : strokes[k].end.price <= strokes[bestIdx].end.price) {
          bestIdx = k;
        }
      }
      if (bestIdx - startIdx >= 2 || segments.length > 0) {
        const startStroke = strokes[startIdx];
        const endStroke = strokes[bestIdx];
        segments.push({
          index: segments.length,
          direction: dir,
          start: startStroke.start,
          end: endStroke.end,
          startStrokeIndex: startIdx,
          endStrokeIndex: bestIdx,
          strokeCount: bestIdx - startIdx + 1,
          breakCase: 'active',
          confirmed: false,
          high: Math.max(startStroke.start.price, endStroke.end.price),
          low: Math.min(startStroke.start.price, endStroke.end.price),
          startTime: startStroke.startTime,
          endTime: endStroke.endTime,
          rawStartIndex: startStroke.rawStartIndex,
          rawEndIndex: endStroke.rawEndIndex,
        });
      }
      break;
    }
  }

  return segments;
}

/**
 * Step 5: Full-History Zhongshu (中枢) Lifecycle.
 * Computes ZG = min(highs), ZD = max(lows), GG = max(highs), DD = min(lows) across >=3 overlapping strokes.
 * Tracks 延伸 (extension), 扩张 (expansion), 新生 (new-born trend), and 3B/3S exit confirmations.
 */
export function buildChanZhongshus(strokes) {
  if (!Array.isArray(strokes) || strokes.length < 3) return [];

  const zhongshus = [];
  let idx = 0;

  while (idx <= strokes.length - 3) {
    // Prefer an entering stroke before the 3 core strokes when starting at idx === 0,
    // falling back to coreStart === 0 only if [1,2,3] do not overlap.
    let coreStart = idx === 0 && strokes.length >= 4 ? 1 : idx;
    let c1 = strokes[coreStart];
    let c2 = strokes[coreStart + 1];
    let c3 = strokes[coreStart + 2];
    if (!c1 || !c2 || !c3) break;

    let zg = Math.min(c1.high, c2.high, c3.high);
    let zd = Math.max(c1.low, c2.low, c3.low);

    if (!(zg > zd)) {
      if (idx === 0 && coreStart === 1) {
        const z0g = Math.min(strokes[0].high, strokes[1].high, strokes[2].high);
        const z0d = Math.max(strokes[0].low, strokes[1].low, strokes[2].low);
        if (z0g > z0d) {
          coreStart = 0;
          c1 = strokes[0];
          c2 = strokes[1];
          c3 = strokes[2];
          zg = z0g;
          zd = z0d;
        } else {
          idx = 2;
          continue;
        }
      } else {
        idx++;
        continue;
      }
    }

    const enterStrokeIndex = coreStart > 0 ? coreStart - 1 : null;
    const direction = enterStrokeIndex !== null ? strokes[enterStrokeIndex].direction : c1.direction;

    let gg = Math.max(c1.high, c2.high, c3.high);
    let dd = Math.min(c1.low, c2.low, c3.low);
    let endStrokeIndex = coreStart + 2;
    let strokeCount = 3;
    let lifecycle = 'formed'; // 'formed' | 'extension' | 'upgrade_9'
    let leaveStrokeIndex = null;
    let exitDirection = 0;
    let thirdPointStrokeIndex = null;
    let thirdPointType = null;
    let closed = false;

    for (let k = coreStart + 3; k < strokes.length; k++) {
      const sk = strokes[k];
      const overlaps = sk.high >= zd && sk.low <= zg;

      if (overlaps) {
        endStrokeIndex = k;
        strokeCount++;
        if (sk.high > gg) gg = sk.high;
        if (sk.low < dd) dd = sk.low;
        lifecycle = strokeCount >= 9 ? 'upgrade_9' : 'extension';
      } else {
        // Stroke sk is strictly outside [ZD, ZG] -> confirms departure & 3B / 3S!
        leaveStrokeIndex = k - 1;
        exitDirection = sk.low > zg ? 1 : -1;
        thirdPointStrokeIndex = k;
        thirdPointType = sk.low > zg ? '3B' : '3S';
        closed = true;
        // Exclude the confirmed leaving stroke (k - 1) from the Zhongshu body if core >= 3 remains,
        // so GG/DD accurately reflects the Zhongshu itself (preventing false expansion vs newborn).
        if (leaveStrokeIndex >= coreStart + 3) {
          endStrokeIndex = leaveStrokeIndex - 1;
          strokeCount = endStrokeIndex - coreStart + 1;
          gg = -Infinity;
          dd = Infinity;
          for (let m = coreStart; m <= endStrokeIndex; m++) {
            if (strokes[m].high > gg) gg = strokes[m].high;
            if (strokes[m].low < dd) dd = strokes[m].low;
          }
          lifecycle = strokeCount >= 9 ? 'upgrade_9' : strokeCount > 3 ? 'extension' : 'formed';
        }
        break;
      }
    }

    // If still open, check if the latest stroke is an active leaving leg extending beyond ZG/ZD.
    let activeLeaveStrokeIndex = leaveStrokeIndex;
    if (!closed) {
      const lastS = strokes[endStrokeIndex];
      if (lastS && lastS.direction === direction &&
          (direction === 1 ? lastS.high > zg : lastS.low < zd)) {
        activeLeaveStrokeIndex = endStrokeIndex;
      }
    }

    // Classify relation against previous Zhongshu (新生 vs 扩张 vs 反向)
    const prev = zhongshus.at(-1) || null;
    let relation = 'initial';
    if (prev) {
      if (prev.direction === direction) {
        const ddggOverlap = prev.gg >= dd && gg >= prev.dd;
        relation = ddggOverlap ? 'expansion' : 'newborn';
      } else {
        relation = 'reversal';
      }
    }

    zhongshus.push({
      index: zhongshus.length,
      direction,
      zg,
      zd,
      gg,
      dd,
      mid: (zg + zd) / 2,
      enterStrokeIndex,
      coreStartIndex: coreStart,
      endStrokeIndex,
      strokeCount,
      lifecycle,
      relation,
      closed,
      leaveStrokeIndex,
      activeLeaveStrokeIndex,
      exitDirection,
      thirdPointStrokeIndex,
      thirdPointType,
      startTime: strokes[coreStart].startTime,
      endTime: strokes[endStrokeIndex].endTime,
      rawStartIndex: strokes[coreStart].rawStartIndex,
      rawEndIndex: strokes[endStrokeIndex].rawEndIndex,
    });

    if (closed && thirdPointStrokeIndex !== null) {
      idx = thirdPointStrokeIndex;
    } else {
      break;
    }
  }

  return zhongshus;
}

function sumDirectionalHistArea(hist, startIdx, endIdx, dir) {
  const lo = Math.max(0, Math.min(startIdx, endIdx));
  const hi = Math.min(hist.length - 1, Math.max(startIdx, endIdx));
  let area = 0;
  let validCount = 0;
  for (let i = lo; i <= hi; i++) {
    if (!Number.isFinite(hist[i])) continue;
    validCount++;
    const v = dir * hist[i];
    if (v > 0) area += v;
  }
  return validCount > 0 ? area : null;
}

function maxDirectionalDif(dif, startIdx, endIdx, dir) {
  const lo = Math.max(0, Math.min(startIdx, endIdx));
  const hi = Math.min(dif.length - 1, Math.max(startIdx, endIdx));
  let peak = 0;
  let found = false;
  for (let i = lo; i <= hi; i++) {
    if (!Number.isFinite(dif[i])) continue;
    found = true;
    const v = dir * dif[i];
    if (v > peak) peak = v;
  }
  return found ? peak : null;
}

function checkZeroAxisPullback(dif, dea, startIdx, endIdx, dir, peakDifA) {
  const lo = Math.max(0, Math.min(startIdx, endIdx));
  const hi = Math.min(dif.length - 1, Math.max(startIdx, endIdx));
  if (hi < lo) return false;
  let minAbsDif = Infinity;
  let minAbsDea = Infinity;
  let crossedZero = false;
  let prevDif = null;

  for (let i = lo; i <= hi; i++) {
    const d = dif[i];
    const s = dea[i];
    if (Number.isFinite(d)) {
      if (Math.abs(d) < minAbsDif) minAbsDif = Math.abs(d);
      if (dir * d <= 0) crossedZero = true;
      if (prevDif !== null && ((prevDif > 0 && d <= 0) || (prevDif < 0 && d >= 0))) {
        crossedZero = true;
      }
      prevDif = d;
    }
    if (Number.isFinite(s)) {
      if (Math.abs(s) < minAbsDea) minAbsDea = Math.abs(s);
    }
  }

  if (crossedZero) return true;
  if (Number.isFinite(peakDifA) && peakDifA > 0) {
    if (minAbsDif <= peakDifA * 0.35 || minAbsDea <= peakDifA * 0.45) return true;
  }
  return false;
}

/**
 * Step 6: Zhongshu-anchored MACD Area Divergence (进入段 a vs 离开段 b + DIF/DEA zero-axis pullback).
 */
function detectZhongshuDivergences(strokes, zhongshus, macd) {
  const divergences = [];

  for (const z of zhongshus) {
    if (z.enterStrokeIndex === null) continue;
    const enterStroke = strokes[z.enterStrokeIndex];
    if (!enterStroke) continue;
    const dir = enterStroke.direction;

    // Candidate leaving strokes: confirmed leaveStrokeIndex, activeLeaveStrokeIndex,
    // or any stroke after coreStart+2 in direction `dir` that breaks out beyond ZG/ZD.
    const candidateIndices = new Set();
    if (z.leaveStrokeIndex !== null && strokes[z.leaveStrokeIndex]?.direction === dir) {
      candidateIndices.add(z.leaveStrokeIndex);
    }
    if (z.activeLeaveStrokeIndex !== null && strokes[z.activeLeaveStrokeIndex]?.direction === dir) {
      candidateIndices.add(z.activeLeaveStrokeIndex);
    }
    for (let k = z.coreStartIndex + 2; k <= z.endStrokeIndex; k++) {
      const sk = strokes[k];
      if (!sk || sk.direction !== dir) continue;
      if (dir === 1 ? sk.high > z.zg : sk.low < z.zd) {
        candidateIndices.add(k);
      }
    }

    for (const leaveIdx of [...candidateIndices].sort((a, b) => a - b)) {
      const leaveStroke = strokes[leaveIdx];
      if (!leaveStroke || leaveIdx <= z.enterStrokeIndex + 1) continue;

      // Require new price extreme beyond entering leg a (or Zhongshu boundary)
      const priceNewExtreme = dir === 1
        ? (leaveStroke.high > enterStroke.high && leaveStroke.high > z.zg)
        : (leaveStroke.low < enterStroke.low && leaveStroke.low < z.zd);
      if (!priceNewExtreme) continue;

      const areaA = sumDirectionalHistArea(macd.hist, enterStroke.rawStartIndex, enterStroke.rawEndIndex, dir);
      const areaB = sumDirectionalHistArea(macd.hist, leaveStroke.rawStartIndex, leaveStroke.rawEndIndex, dir);
      const peakDifA = maxDirectionalDif(macd.dif, enterStroke.rawStartIndex, enterStroke.rawEndIndex, dir);
      const peakDifB = maxDirectionalDif(macd.dif, leaveStroke.rawStartIndex, leaveStroke.rawEndIndex, dir);

      if (areaA === null || areaB === null || !(areaA > 0)) continue;

      // Divergence: leaving leg MACD histogram area shrinks relative to entering leg
      // (or DIF peak visibly declines alongside area decay).
      const areaRatio = areaB / areaA;
      const areaDiverged = areaB < areaA * 0.92;
      const difDiverged = Number.isFinite(peakDifA) && Number.isFinite(peakDifB) && peakDifA > 0 && peakDifB < peakDifA * 0.95;

      if (!areaDiverged && !(areaB < areaA && difDiverged)) continue;

      const zeroAxisPullback = checkZeroAxisPullback(
        macd.dif,
        macd.dea,
        enterStroke.rawEndIndex,
        leaveStroke.rawStartIndex,
        dir,
        peakDifA
      );

      const kind = z.relation === 'newborn' ? 'trend_divergence' : 'consolidation_divergence';

      divergences.push({
        zhongshuIndex: z.index,
        direction: dir, // trend direction that is exhausting (+1 top div, -1 bottom div)
        signalDirection: -dir, // resulting trade bias (+1 buy on bottom div, -1 sell on top div)
        type: dir === -1 ? 'bottom_divergence' : 'top_divergence',
        kind,
        enterStrokeIndex: enterStroke.index,
        leaveStrokeIndex: leaveStroke.index,
        areaA: Number(areaA.toFixed(4)),
        areaB: Number(areaB.toFixed(4)),
        areaRatio: Number(areaRatio.toFixed(3)),
        peakDifA: peakDifA !== null ? Number(peakDifA.toFixed(4)) : null,
        peakDifB: peakDifB !== null ? Number(peakDifB.toFixed(4)) : null,
        zeroAxisPullback,
        price: dir === -1 ? leaveStroke.end.price : leaveStroke.end.price,
        timestamp: leaveStroke.endTime,
        rawIndex: leaveStroke.rawEndIndex,
      });
    }
  }

  return divergences;
}

/**
 * Step 7: 1B/2B/3B & 1S/2S/3S Buy/Sell Points with Exact Invalidation Prices.
 */
function detectBuySellPoints(bars, strokes, zhongshus, divergences, segments) {
  const points = [];
  const seen = new Set();

  const evaluateStatus = (rawIndex, side, invPrice) => {
    for (let i = rawIndex + 1; i < bars.length; i++) {
      if (side === 1 && bars[i].close < invPrice) return 'invalidated';
      if (side === -1 && bars[i].close > invPrice) return 'invalidated';
    }
    return 'active';
  };

  const pushPoint = pt => {
    const key = `${pt.code}:${pt.strokeIndex}`;
    if (seen.has(key)) return;
    seen.add(key);
    points.push({
      ...pt,
      status: evaluateStatus(pt.rawIndex, pt.direction, pt.invalidation),
    });
  };

  // 1) 1B / 1S from Zhongshu MACD divergences + subsequent 2B / 2S
  for (const div of divergences) {
    const isBuy = div.signalDirection === 1;
    const code = isBuy ? '1B' : '1S';
    const leaveStroke = strokes[div.leaveStrokeIndex];
    if (!leaveStroke) continue;

    pushPoint({
      code,
      category: 1,
      direction: div.signalDirection,
      strokeIndex: div.leaveStrokeIndex,
      zhongshuIndex: div.zhongshuIndex,
      price: leaveStroke.end.price,
      invalidation: leaveStroke.end.price,
      timestamp: leaveStroke.endTime,
      rawIndex: leaveStroke.rawEndIndex,
      zeroAxisPullback: div.zeroAxisPullback,
      areaRatio: div.areaRatio,
      detail: `${div.kind === 'trend_divergence' ? '趋势背驰' : '盘整背驰'}（离开段/进入段面积比 ${(div.areaRatio * 100).toFixed(0)}%${div.zeroAxisPullback ? '，黄白线回抽零轴' : ''}）`,
    });

    // Check 2B / 2S: two strokes after 1B / 1S (rebound + pullback that holds above 1B / below 1S)
    const s2 = strokes[div.leaveStrokeIndex + 2];
    if (s2) {
      if (isBuy && s2.direction === -1 && s2.end.price > leaveStroke.end.price) {
        pushPoint({
          code: '2B',
          category: 2,
          direction: 1,
          strokeIndex: s2.index,
          zhongshuIndex: div.zhongshuIndex,
          price: s2.end.price,
          invalidation: leaveStroke.end.price,
          timestamp: s2.endTime,
          rawIndex: s2.rawEndIndex,
          detail: `1B 后首次回踩不破前低`,
        });
      } else if (!isBuy && s2.direction === 1 && s2.end.price < leaveStroke.end.price) {
        pushPoint({
          code: '2S',
          category: 2,
          direction: -1,
          strokeIndex: s2.index,
          zhongshuIndex: div.zhongshuIndex,
          price: s2.end.price,
          invalidation: leaveStroke.end.price,
          timestamp: s2.endTime,
          rawIndex: s2.rawEndIndex,
          detail: `1S 后首次反抽不过前高`,
        });
      }
    }
  }

  // 2) Structural 2B / 2S after confirmed segment reversals (if no 1B-linked 2B already emitted at that stroke)
  for (const seg of segments) {
    if (!seg.confirmed) continue;
    const pullbackIdx = seg.endStrokeIndex + 2;
    const pullback = strokes[pullbackIdx];
    if (!pullback) continue;

    if (seg.direction === -1 && pullback.direction === -1 && pullback.end.price > seg.end.price) {
      pushPoint({
        code: '2B',
        category: 2,
        direction: 1,
        strokeIndex: pullback.index,
        zhongshuIndex: null,
        price: pullback.end.price,
        invalidation: seg.end.price,
        timestamp: pullback.endTime,
        rawIndex: pullback.rawEndIndex,
        detail: `向下线段终结后首次回踩不破线段低点`,
      });
    } else if (seg.direction === 1 && pullback.direction === 1 && pullback.end.price < seg.end.price) {
      pushPoint({
        code: '2S',
        category: 2,
        direction: -1,
        strokeIndex: pullback.index,
        zhongshuIndex: null,
        price: pullback.end.price,
        invalidation: seg.end.price,
        timestamp: pullback.endTime,
        rawIndex: pullback.rawEndIndex,
        detail: `向上线段终结后首次反抽不过线段高点`,
      });
    }
  }

  // 3) 3B / 3S from Zhongshu exits whose pullback does NOT re-enter [ZD, ZG]
  for (const z of zhongshus) {
    if (!z.thirdPointType || z.thirdPointStrokeIndex === null) continue;
    const s3 = strokes[z.thirdPointStrokeIndex];
    if (!s3) continue;

    if (z.thirdPointType === '3B') {
      pushPoint({
        code: '3B',
        category: 3,
        direction: 1,
        strokeIndex: s3.index,
        zhongshuIndex: z.index,
        price: s3.end.price,
        invalidation: z.zg,
        timestamp: s3.endTime,
        rawIndex: s3.rawEndIndex,
        detail: `向上离开中枢后回踩不进入中枢上沿 ZG`,
      });
    } else if (z.thirdPointType === '3S') {
      pushPoint({
        code: '3S',
        category: 3,
        direction: -1,
        strokeIndex: s3.index,
        zhongshuIndex: z.index,
        price: s3.end.price,
        invalidation: z.zd,
        timestamp: s3.endTime,
        rawIndex: s3.rawEndIndex,
        detail: `向下离开中枢后反抽不进入中枢下沿 ZD`,
      });
    }
  }

  points.sort((a, b) => a.rawIndex - b.rawIndex || a.category - b.category);
  return points;
}

function emptyResult(reason, precision) {
  return {
    theory: 'chan',
    label: '缠论',
    bias: 'neutral',
    direction: 0,
    confidence: 0,
    regime: 'insufficient',
    headline: '缠论样本不足',
    summary: reason,
    invalidation: null,
    keyLevels: [],
    signals: [],
    evidence: [reason],
    marks: [],
    details: {
      precision: precision ?? null,
      mergedCount: 0,
      fractals: [],
      pivots: [],
      strokes: [],
      segments: [],
      zhongshus: [],
      divergences: [],
      buySellPoints: [],
    },
  };
}

/**
 * Authentic Chan Theory (缠论) analyzer.
 * @param {Array} bars
 * @param {object} [options]
 */
export function analyzeChan(bars, options = {}) {
  const precision = options?.precision;
  const fmt = v => formatPriceCompact(v, precision);

  let closed;
  if (options?.normalized && Array.isArray(bars)) {
    closed = bars;
  } else {
    const norm = normalizeClosedBars(bars, options?.intervalMs ?? options?.interval, options);
    closed = norm.closed;
  }

  if (!closed || closed.length < 10) {
    return emptyResult('缠论包含合并与新笔验证至少需要 10 根已收盘 K 线。', precision);
  }

  const merged = mergeChanKlines(closed);
  if (merged.length < 5) {
    return emptyResult('方向包含合并后独立 K 线不足 5 根，尚无法形成有效分型与新笔。', precision);
  }

  const fractals = extractChanFractals(merged);
  const { pivots, strokes } = buildChanStrokes(merged, fractals);
  const segments = buildChanSegments(strokes);
  const zhongshus = buildChanZhongshus(strokes);
  const macd = calcMACD(closed, 12, 26, 9);
  const divergences = detectZhongshuDivergences(strokes, zhongshus, macd);
  const buySellPoints = detectBuySellPoints(closed, strokes, zhongshus, divergences, segments);

  const lastBar = closed.at(-1);
  const lastPrice = lastBar.close;
  const lastStroke = strokes.at(-1) || null;
  const lastSegment = segments.at(-1) || null;
  const lastZhongshu = zhongshus.at(-1) || null;
  const activePoints = buySellPoints.filter(p => p.status === 'active');
  const latestActivePoint = activePoints.at(-1) || null;
  const latestPoint = latestActivePoint || buySellPoints.at(-1) || null;

  // Determine Direction, Bias, Regime, Confidence & Invalidation
  let direction = 0;
  let regime = 'consolidation';
  let invalidation = null;

  if (latestActivePoint) {
    direction = latestActivePoint.direction;
    regime = latestActivePoint.category === 1 ? 'divergence_reversal'
      : latestActivePoint.category === 3 ? (direction === 1 ? 'trending_up' : 'trending_down')
      : 'reversal_pullback';
    invalidation = {
      price: latestActivePoint.invalidation,
      side: direction === 1 ? 'below' : 'above',
      reason: `收盘${direction === 1 ? '跌破' : '突破'} ${latestActivePoint.code} 失效位 ${fmt(latestActivePoint.invalidation)} 则该类买卖点失效`,
    };
  } else if (lastZhongshu) {
    if (lastPrice > lastZhongshu.zg) {
      direction = 1;
      regime = lastZhongshu.relation === 'newborn' ? 'trending_up' : 'breakout_up';
      invalidation = {
        price: lastZhongshu.zg,
        side: 'below',
        reason: `收盘重新跌回中枢上沿 ZG ${fmt(lastZhongshu.zg)} 内将退化为中枢震荡`,
      };
    } else if (lastPrice < lastZhongshu.zd) {
      direction = -1;
      regime = lastZhongshu.relation === 'newborn' ? 'trending_down' : 'breakout_down';
      invalidation = {
        price: lastZhongshu.zd,
        side: 'above',
        reason: `收盘重新站回中枢下沿 ZD ${fmt(lastZhongshu.zd)} 内将退化为中枢震荡`,
      };
    } else {
      direction = lastSegment ? lastSegment.direction : (lastStroke ? lastStroke.direction : 0);
      regime = lastZhongshu.relation === 'expansion' ? 'zhongshu_expansion' : 'zhongshu_oscillation';
      invalidation = direction === 1
        ? { price: lastZhongshu.zd, side: 'below', reason: `收盘跌破中枢下沿 ZD ${fmt(lastZhongshu.zd)} 将破坏中枢震荡偏多假设` }
        : direction === -1
        ? { price: lastZhongshu.zg, side: 'above', reason: `收盘站上中枢上沿 ZG ${fmt(lastZhongshu.zg)} 将破坏中枢震荡偏空假设` }
        : null;
    }
  } else if (lastSegment) {
    direction = lastSegment.direction;
    regime = direction === 1 ? 'trending_up' : 'trending_down';
    invalidation = {
      price: lastSegment.start.price,
      side: direction === 1 ? 'below' : 'above',
      reason: `跌破当前线段起点 ${fmt(lastSegment.start.price)} 则线段方向失效`,
    };
  } else if (lastStroke) {
    direction = lastStroke.direction;
    regime = 'stroke_only';
    invalidation = {
      price: lastStroke.start.price,
      side: direction === 1 ? 'below' : 'above',
      reason: `回破当前笔起点 ${fmt(lastStroke.start.price)} 则末笔结构破坏`,
    };
  }

  const bias = direction === 1 ? 'bullish' : direction === -1 ? 'bearish' : 'neutral';

  // Calibrated confidence (0..1)
  let confidence = 0.2;
  if (strokes.length >= 3) confidence += 0.15;
  if (segments.length >= 1) confidence += 0.15;
  if (zhongshus.length >= 1) confidence += 0.15;
  if (latestActivePoint) {
    confidence += latestActivePoint.category === 3 ? 0.22 : latestActivePoint.category === 2 ? 0.2 : 0.18;
    if (latestActivePoint.zeroAxisPullback) confidence += 0.06;
  } else if (lastZhongshu && (lastPrice > lastZhongshu.zg || lastPrice < lastZhongshu.zd)) {
    confidence += 0.1;
  }
  if (direction === 0) confidence = Math.min(confidence, 0.35);
  confidence = Number(Math.max(0.05, Math.min(0.95, confidence)).toFixed(2));

  // Key levels, signals, and evidence
  const keyLevels = [];
  const signals = [];
  const evidence = [];

  evidence.push(
    `包含合并后余 ${merged.length} 根标准 K 线，识别 ${strokes.length} 笔、${segments.length} 条线段、${zhongshus.length} 个中枢。`
  );

  if (lastSegment) {
    const segDirText = lastSegment.direction === 1 ? '向上' : '向下';
    const caseText = lastSegment.breakCase === 'case1' ? '（第一种情况确认）'
      : lastSegment.breakCase === 'case2' ? '（第二种情况缺口确认）'
      : '（运行中）';
    evidence.push(
      `最新线段：${segDirText}线段 ${fmt(lastSegment.start.price)} → ${fmt(lastSegment.end.price)}（含 ${lastSegment.strokeCount} 笔）${caseText}。`
    );
  }

  if (lastZhongshu) {
    const relMap = {
      initial: '首个中枢',
      extension: '中枢延伸',
      expansion: '中枢扩张',
      newborn: '中枢新生(趋势)',
      reversal: '反向新中枢',
    };
    const lifeText = lastZhongshu.lifecycle === 'upgrade_9'
      ? '九段升级'
      : lastZhongshu.lifecycle === 'extension'
      ? '延伸中'
      : '三笔成枢';
    evidence.push(
      `最近中枢（${relMap[lastZhongshu.relation] || '中枢'} · ${lifeText}，共 ${lastZhongshu.strokeCount} 笔）：核心区间 [ZD ${fmt(lastZhongshu.zd)}, ZG ${fmt(lastZhongshu.zg)}]，外延 [DD ${fmt(lastZhongshu.dd)}, GG ${fmt(lastZhongshu.gg)}]。`
    );
    keyLevels.push(
      { label: '中枢上沿 ZG', price: lastZhongshu.zg, role: 'zone_high', kind: 'zhongshu_zg', timestamp: lastZhongshu.endTime, strength: 0.9 },
      { label: '中枢下沿 ZD', price: lastZhongshu.zd, role: 'zone_low', kind: 'zhongshu_zd', timestamp: lastZhongshu.endTime, strength: 0.9 },
      { label: '中枢最高 GG', price: lastZhongshu.gg, role: 'resistance', kind: 'zhongshu_gg', timestamp: lastZhongshu.endTime, strength: 0.7 },
      { label: '中枢最低 DD', price: lastZhongshu.dd, role: 'support', kind: 'zhongshu_dd', timestamp: lastZhongshu.endTime, strength: 0.7 }
    );
  }

  if (divergences.length) {
    const d = divergences.at(-1);
    evidence.push(
      `MACD 面积背驰（${d.type === 'bottom_divergence' ? '底背驰' : '顶背驰'} · ${d.kind === 'trend_divergence' ? '趋势级' : '盘整级'}）：进入段面积 ${d.areaA.toFixed(3)} → 离开段面积 ${d.areaB.toFixed(3)}（比值 ${(d.areaRatio * 100).toFixed(0)}%），${d.zeroAxisPullback ? '已验证 DIF/DEA 回抽零轴' : '零轴回抽偏浅'}。`
    );
  }

  for (const pt of buySellPoints.slice(-6)) {
    signals.push({
      type: `chan_${pt.code.toLowerCase()}`,
      label: `缠论 ${pt.code}${pt.status === 'active' ? '' : '(已失效)'}`,
      direction: pt.direction,
      price: pt.price,
      timestamp: pt.timestamp,
      strength: pt.category === 3 ? 0.88 : pt.category === 2 ? 0.82 : 0.76,
      status: pt.status,
      invalidation: pt.invalidation,
      detail: pt.detail,
    });
  }

  if (latestActivePoint) {
    evidence.push(
      `有效买卖点：${latestActivePoint.code} 于 ${fmt(latestActivePoint.price)}（${latestActivePoint.detail}），精确失效位 ${fmt(latestActivePoint.invalidation)}。`
    );
    keyLevels.push({
      label: `${latestActivePoint.code} 失效位`,
      price: latestActivePoint.invalidation,
      role: 'invalidation',
      kind: 'chan_invalidation',
      timestamp: latestActivePoint.timestamp,
      strength: 1,
    });
  } else if (latestPoint) {
    evidence.push(`最近买卖点 ${latestPoint.code}（${fmt(latestPoint.price)}）已被后续收盘破坏，等待新结构确认。`);
  }

  // Chart Overlay Marks (layer: 'chan')
  const marks = [];

  // 1) Zhongshu [ZD, ZG] Zones (up to 3 most recent)
  for (const z of zhongshus.slice(-3)) {
    const tag = z.relation === 'newborn' ? '中枢(新生)'
      : z.relation === 'expansion' ? '中枢(扩张)'
      : z.lifecycle === 'extension' || z.lifecycle === 'upgrade_9' ? '中枢(延伸)'
      : '中枢';
    marks.push({
      layer: 'chan',
      kind: 'zone',
      role: 'zhongshu',
      label: tag,
      points: [
        { timestamp: z.startTime, value: z.zg },
        { timestamp: z.endTime, value: z.zd },
      ],
    });
  }

  // 2) Strokes Polyline (dashed, recent up to 16 strokes so chart remains crisp)
  if (pivots.length >= 2) {
    const recentPivots = pivots.slice(-17);
    marks.push({
      layer: 'chan',
      kind: 'segment',
      dashed: true,
      role: 'strokes',
      label: '',
      points: recentPivots.map((p, i) => ({
        timestamp: p.timestamp,
        value: p.price,
        ...(i === recentPivots.length - 1 ? { text: p.top ? '顶' : '底' } : {}),
      })),
    });
  }

  // 3) Line Segments Polyline (solid)
  if (segments.length >= 1) {
    const recentSegs = segments.slice(-8);
    const segPoints = [
      { timestamp: recentSegs[0].startTime, value: recentSegs[0].start.price },
      ...recentSegs.map(s => ({
        timestamp: s.endTime,
        value: s.end.price,
        text: s.direction === 1 ? '段顶' : '段底',
      })),
    ];
    marks.push({
      layer: 'chan',
      kind: 'segment',
      dashed: false,
      role: 'segments',
      label: '线段',
      points: segPoints,
    });
  }

  // 4) Buy/Sell Point Markers (up to 4 most recent)
  for (const pt of buySellPoints.slice(-4)) {
    const text = pt.status === 'active' ? pt.code : `${pt.code}×`;
    marks.push({
      layer: 'chan',
      kind: 'marker',
      role: pt.direction === 1 ? 'buy_point' : 'sell_point',
      label: text,
      points: [{ timestamp: pt.timestamp, value: pt.price, text }],
    });
  }

  const headline = latestActivePoint
    ? `缠论 ${latestActivePoint.code} (${bias === 'bullish' ? '看多' : '看空'}) · ${zhongshus.length} 中枢 / ${segments.length} 线段`
    : lastZhongshu
    ? `缠论 ${lastPrice > lastZhongshu.zg ? '中枢上方偏多' : lastPrice < lastZhongshu.zd ? '中枢下方偏空' : '中枢震荡'} · [${fmt(lastZhongshu.zd)}–${fmt(lastZhongshu.zg)}]`
    : `缠论 ${strokes.length} 笔结构 · 等待中枢成型`;

  const summary = evidence.slice(0, 3).join(' ');

  return {
    theory: 'chan',
    label: '缠论',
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
      mergedCount: merged.length,
      fractals,
      pivots,
      strokes,
      segments,
      zhongshus,
      divergences,
      buySellPoints,
      activeBuySellPoints: activePoints,
    },
  };
}
