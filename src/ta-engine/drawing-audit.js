import { calcATR, formatPriceCompact } from './primitives.js';

const HORIZONTAL_TOOLS = new Set([
  'horizontalStraightLine',
  'horizontalRayLine',
  'horizontalSegment',
  'priceLine',
  'simpleTag',
]);

const ZONE_TOOLS = new Set(['rect', 'priceRange', 'datePriceRange']);

const TRENDLINE_TOOLS = new Set(['segment', 'rayLine', 'straightLine', 'infoLine', 'arrowLine']);

const CHANNEL_TOOLS = new Set(['parallelStraightLine', 'priceChannelLine']);

const POSITION_TOOLS = new Set(['longPosition', 'shortPosition']);

const FIB_TOOLS = new Set(['fibonacciLine', 'fibExtension']);

const TOOL_LABELS = {
  horizontalStraightLine: '水平线',
  horizontalRayLine: '水平射线',
  horizontalSegment: '水平线段',
  priceLine: '价格线',
  simpleTag: '价格标签',
  rect: '矩形区域',
  priceRange: '价格区间',
  datePriceRange: '时空区间',
  segment: '趋势线',
  rayLine: '射线',
  straightLine: '延长线',
  infoLine: '信息线',
  arrowLine: '箭头线',
  parallelStraightLine: '平行通道',
  priceChannelLine: '价格通道',
  longPosition: '多头仓位',
  shortPosition: '空头仓位',
  fibonacciLine: '斐波那契回撤',
  fibExtension: '斐波那契扩展',
};

function fmt(price, precision) {
  return Number.isFinite(price) ? formatPriceCompact(price, precision) : '--';
}

function lastFinite(arr) {
  if (!Array.isArray(arr)) return null;
  for (let i = arr.length - 1; i >= 0; i--) {
    if (Number.isFinite(arr[i])) return arr[i];
  }
  return null;
}

/**
 * Flatten drawings from either an array or a ChartBridge symbol-map `{ 'SYM|1h': [...] }`.
 */
function normalizeDrawingsInput(drawings) {
  if (!drawings) return [];
  if (Array.isArray(drawings)) return drawings.filter((d) => d && typeof d === 'object');
  if (typeof drawings === 'object') {
    const seen = new Set();
    const out = [];
    for (const list of Object.values(drawings)) {
      if (!Array.isArray(list)) continue;
      for (const d of list) {
        if (!d || typeof d !== 'object') continue;
        if (d.id && seen.has(d.id)) continue;
        if (d.id) seen.add(d.id);
        out.push(d);
      }
    }
    return out;
  }
  return [];
}

/**
 * Resolve fractional bar index for a drawing anchor point on `bars`.
 */
function resolveBarIndex(point, bars) {
  if (!point || !bars.length) return null;
  if (Number.isFinite(point.timestamp)) {
    const t = point.timestamp;
    const n = bars.length;
    if (t <= bars[0].timestamp) {
      if (n >= 2) {
        const step = bars[1].timestamp - bars[0].timestamp;
        if (step > 0) return (t - bars[0].timestamp) / step;
      }
      return 0;
    }
    if (t >= bars[n - 1].timestamp) {
      if (n >= 2) {
        const step = bars[n - 1].timestamp - bars[n - 2].timestamp;
        if (step > 0) return n - 1 + (t - bars[n - 1].timestamp) / step;
      }
      return n - 1;
    }
    // Binary search
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].timestamp < t) lo = mid + 1;
      else hi = mid;
    }
    if (bars[lo].timestamp === t) return lo;
    const left = Math.max(0, lo - 1);
    const span = bars[lo].timestamp - bars[left].timestamp;
    return span > 0 ? left + (t - bars[left].timestamp) / span : left;
  }
  if (Number.isFinite(point.dataIndex)) return point.dataIndex;
  return null;
}

/**
 * Build a searchable structural index from SMC, Chan, Wyckoff, Wave, Trend theories.
 */
function extractStructuralFeatures(structures) {
  const features = [];
  if (!structures || typeof structures !== 'object') return features;

  const theoriesObj = structures.theories || structures;
  const theoryList = ['smc', 'chan', 'wyckoff', 'wave', 'trend']
    .map((k) => theoriesObj[k])
    .filter((t) => t && typeof t === 'object');

  const addFeature = (f) => {
    if (!Number.isFinite(f.low) || !Number.isFinite(f.high)) return;
    const low = Math.min(f.low, f.high);
    const high = Math.max(f.low, f.high);
    features.push({
      ...f,
      low,
      high,
      mid: (low + high) / 2,
    });
  };

  for (const t of theoryList) {
    const tid = t.theory || t.id || 'ta';
    // General keyLevels
    for (const lv of t.keyLevels || []) {
      if (!Number.isFinite(lv?.price)) continue;
      const low = Number.isFinite(lv.low) ? lv.low : lv.price;
      const high = Number.isFinite(lv.high) ? lv.high : lv.price;
      const label = lv.label || tid;
      const upper = label.toUpperCase();
      let kind = 'level';
      if (upper.includes('OB') || upper.includes('订单块') || upper.includes('BREAKER')) kind = 'ob';
      else if (upper.includes('FVG') || upper.includes('失衡') || upper.includes('BISI') || upper.includes('SIBI')) kind = 'fvg';
      else if (upper.includes('BSL') || upper.includes('SSL') || upper.includes('EQH') || upper.includes('EQL') || upper.includes('流动性')) kind = 'liquidity';
      else if (upper.includes('ZG') || upper.includes('ZD') || upper.includes('中枢')) kind = 'zhongshu';
      else if (upper.includes('CREEK') || upper.includes('ICE') || upper.includes('SPRING') || upper.includes('UTAD')) kind = 'wyckoff';
      else if (upper.includes('POC') || upper.includes('VAH') || upper.includes('VAL') || upper.includes('VWAP')) kind = 'profile';
      addFeature({
        theory: tid,
        kind,
        label,
        role: lv.role || 'level',
        low,
        high,
      });
    }

    // Specific rich details from SMC
    const d = t.details || {};
    if (tid === 'smc') {
      const obs = Array.isArray(d.activeOrderBlocks)
        ? d.activeOrderBlocks
        : (Array.isArray(d.orderBlocks) ? d.orderBlocks : (Array.isArray(d.obs) ? d.obs : []));
      for (const ob of obs) {
        const lo = ob.low ?? ob.bottom ?? ob.priceLow;
        const hi = ob.high ?? ob.top ?? ob.priceHigh;
        const st = ob.status ?? ob.state;
        if (Number.isFinite(lo) && Number.isFinite(hi) && st !== 'mitigated') {
          const dir = ob.activeDirection ?? ob.direction;
          const isBull = dir === 1 || ob.type === 'bullish' || ob.side === 'bullish';
          addFeature({
            theory: 'smc',
            kind: ob.isBreaker || st === 'breaker' ? 'breaker' : 'ob',
            label: `${isBull ? '看涨' : '看跌'}${ob.isBreaker ? 'Breaker' : 'OB'}`,
            role: isBull ? 'support' : 'resistance',
            low: lo,
            high: hi,
          });
        }
      }
      const breakers = Array.isArray(d.breakers) ? d.breakers : [];
      for (const br of breakers) {
        const lo = br.low ?? br.bottom;
        const hi = br.high ?? br.top;
        if (Number.isFinite(lo) && Number.isFinite(hi)) {
          const isBull = (br.activeDirection ?? br.direction) === 1;
          addFeature({
            theory: 'smc',
            kind: 'breaker',
            label: `${isBull ? '看涨' : '看跌'}Breaker`,
            role: isBull ? 'support' : 'resistance',
            low: lo,
            high: hi,
          });
        }
      }
      const fvgs = Array.isArray(d.activeFvgs)
        ? d.activeFvgs
        : (Array.isArray(d.fvgs) ? d.fvgs : (Array.isArray(d.fairValueGaps) ? d.fairValueGaps : []));
      for (const fvg of fvgs) {
        const lo = fvg.low ?? fvg.bottom;
        const hi = fvg.high ?? fvg.top;
        const st = fvg.status ?? fvg.state;
        if (Number.isFinite(lo) && Number.isFinite(hi) && st !== 'filled') {
          const isBull = (fvg.activeDirection ?? fvg.direction) === 1 || fvg.type === 'bullish' || fvg.type === 'BISI';
          addFeature({
            theory: 'smc',
            kind: 'fvg',
            label: `${isBull ? '看涨' : '看跌'}FVG`,
            role: isBull ? 'support' : 'resistance',
            low: lo,
            high: hi,
          });
        }
      }
      const pools = Array.isArray(d.liquidityPools)
        ? d.liquidityPools
        : (Array.isArray(d.liquidity?.pools)
          ? d.liquidity.pools
          : (Array.isArray(d.liquidity) ? d.liquidity : []));
      for (const lp of pools) {
        if (lp.status === 'swept') continue;
        const p = lp.price ?? lp.level;
        if (Number.isFinite(p)) {
          const isHigh = lp.side === 'BSL' || lp.side === 'buy' || lp.type === 'BSL' || lp.kind === 'EQH' || lp.type === 'EQH';
          addFeature({
            theory: 'smc',
            kind: 'liquidity',
            label: lp.label || lp.kind || lp.type || (isHigh ? 'BSL买方流动性' : 'SSL卖方流动性'),
            role: isHigh ? 'resistance' : 'support',
            low: p,
            high: p,
          });
        }
      }
    }

    // Specific rich details from Chan Zhongshu
    if (tid === 'chan') {
      const zss = d.zhongshus || d.centers || (d.activeZhongshu ? [d.activeZhongshu] : []);
      for (const zs of zss) {
        const lo = zs.zd ?? zs.ZD ?? zs.low;
        const hi = zs.zg ?? zs.ZG ?? zs.high;
        if (Number.isFinite(lo) && Number.isFinite(hi)) {
          addFeature({
            theory: 'chan',
            kind: 'zhongshu',
            label: '缠论中枢(ZD–ZG)',
            role: 'zone',
            low: lo,
            high: hi,
          });
        }
      }
    }

    // Specific rich details from Wyckoff TR
    if (tid === 'wyckoff' && d.tradingRange) {
      const tr = d.tradingRange;
      if (Number.isFinite(tr.ice) && Number.isFinite(tr.creek)) {
        addFeature({
          theory: 'wyckoff',
          kind: 'wyckoff_tr',
          label: `威科夫区间(Phase ${d.phase || '?'})`,
          role: 'zone',
          low: tr.ice,
          high: tr.creek,
        });
      }
    }

    // Specific rich details from Trend Volume Profile
    if (tid === 'trend' && d.volumeProfile) {
      const vp = d.volumeProfile;
      if (Number.isFinite(vp.val) && Number.isFinite(vp.vah)) {
        addFeature({
          theory: 'trend',
          kind: 'profile',
          label: '成交量价值区(VAL–VAH)',
          role: 'zone',
          low: vp.val,
          high: vp.vah,
        });
      }
    }
  }

  // Deduplicate near-identical features from same theory+label
  const deduped = [];
  for (const f of features) {
    const dup = deduped.some(
      (x) => x.theory === f.theory && x.label === f.label && Math.abs(x.low - f.low) <= 1e-8 && Math.abs(x.high - f.high) <= 1e-8
    );
    if (!dup) deduped.push(f);
  }
  return deduped;
}

/**
 * Find structural features overlapping/near a price or interval [low, high].
 */
function findConfluence(low, high, features, atr) {
  const tol = Math.max(atr * 0.5, ((low + high) / 2) * 0.0035);
  const hits = [];
  for (const f of features) {
    let dist = 0;
    if (high < f.low) dist = f.low - high;
    else if (low > f.high) dist = low - f.high;
    if (dist <= tol) {
      hits.push({
        label: f.label,
        theory: f.theory,
        kind: f.kind,
        role: f.role,
        price: f.mid,
        low: f.low,
        high: f.high,
        distanceAtr: Number((dist / Math.max(atr, 1e-8)).toFixed(2)),
      });
    }
  }
  hits.sort((a, b) => a.distanceAtr - b.distanceAtr);
  // Deduplicate by theory+label
  const seen = new Set();
  return hits.filter((h) => {
    const k = `${h.theory}|${h.label}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, 6);
}

/**
 * Audit a Horizontal Line or Price Level drawing.
 */
function auditHorizontal(drawing, bars, atr, features, precision) {
  const tool = drawing.name;
  const pts = drawing.points || [];
  const price = pts[0]?.value;
  if (!Number.isFinite(price)) return null;

  const lastBar = bars.at(-1);
  const lastClose = lastBar.close;
  const tol = Math.max(atr * 0.28, price * 0.002);
  const startIdx = tool === 'horizontalStraightLine' || tool === 'priceLine'
    ? 0
    : Math.max(0, Math.floor(resolveBarIndex(pts[0], bars) ?? 0));
  const endIdx = tool === 'horizontalSegment' && pts[1]
    ? Math.min(bars.length - 1, Math.ceil(resolveBarIndex(pts[1], bars) ?? bars.length - 1))
    : bars.length - 1;

  let touches = 0;
  let lastTouch = -10;
  let supportTouches = 0;
  let resistanceTouches = 0;
  let lastCrossBar = -1;
  let lastCrossDir = 0; // +1 broke above, -1 broke below
  let sweptBullish = false;
  let sweptBearish = false;

  for (let i = startIdx; i <= endIdx; i++) {
    const b = bars[i];
    const prev = i > 0 ? bars[i - 1] : null;
    if (b.low <= price + tol && b.high >= price - tol) {
      if (i - lastTouch >= 2) {
        touches++;
        lastTouch = i;
        if (b.close >= price && b.low <= price + tol) supportTouches++;
        if (b.close <= price && b.high >= price - tol) resistanceTouches++;
      }
    }
    if (prev && prev.close <= price && b.close > price) {
      lastCrossBar = i;
      lastCrossDir = 1;
    } else if (prev && prev.close >= price && b.close < price) {
      lastCrossBar = i;
      lastCrossDir = -1;
    }
    // Recent sweep check (within last 5 bars)
    if (i >= bars.length - 5) {
      if (b.low < price - tol * 0.35 && b.close >= price) sweptBullish = true;
      if (b.high > price + tol * 0.35 && b.close <= price) sweptBearish = true;
    }
  }

  const polarityFlip = supportTouches >= 1 && resistanceTouches >= 1;
  const distPrice = lastClose - price;
  const distPct = price > 0 ? (distPrice / price) * 100 : 0;
  const distAtr = Math.abs(distPrice) / Math.max(atr, 1e-8);

  // Determine live state
  let state = lastClose >= price ? 'holding_support' : 'holding_resistance';
  const recentCross = lastCrossBar >= bars.length - 8;
  if (sweptBullish) state = 'swept_bullish';
  else if (sweptBearish) state = 'swept_bearish';
  else if (recentCross && lastCrossDir === 1) {
    const retested = bars.slice(lastCrossBar + 1).some((b) => b.low <= price + tol && b.close >= price);
    state = retested ? 'retest_support' : 'breakout_up';
  } else if (recentCross && lastCrossDir === -1) {
    const retested = bars.slice(lastCrossBar + 1).some((b) => b.high >= price - tol && b.close <= price);
    state = retested ? 'retest_resistance' : 'breakdown';
  } else if (touches === 0) {
    state = 'untested';
  }

  const confluence = findConfluence(price, price, features, atr);
  const issues = [];
  if (touches === 0) issues.push('历史上尚未被 K 线有效测试（0 次触碰）');
  if (distAtr > 4.5) issues.push(`距离现价较远（${distAtr.toFixed(1)}×ATR / ${Math.abs(distPct).toFixed(1)}%）`);
  if (state === 'swept_bullish') issues.push('近期向下刺破后收回（扫流动性/假跌破信号）');
  if (state === 'swept_bearish') issues.push('近期向上刺破后收回（扫流动性/假突破信号）');
  if (state === 'breakdown') issues.push('近期已被收盘跌破，原支撑失效');
  if (state === 'breakout_up') issues.push('近期已被收盘突破，关注回踩确认');
  if (!confluence.length && touches < 2) issues.push('未与 SMC/缠论/威科夫/成交量分布关键位产生共振');

  let status = 'healthy';
  if (state === 'breakdown' || state === 'swept_bearish' || (touches === 0 && !confluence.length)) {
    status = touches === 0 && !confluence.length ? 'warning' : 'risk';
  } else if (issues.length >= 2 || distAtr > 4.5 || touches < 2) {
    status = confluence.length >= 1 ? 'healthy' : 'warning';
  }

  const stateLabels = {
    holding_support: '有效支撑',
    holding_resistance: '有效阻力',
    breakout_up: '已向上突破',
    breakdown: '已向下跌破',
    retest_support: '突破后回踩确认支撑',
    retest_resistance: '跌破后反抽确认阻力',
    swept_bullish: '下扫收回',
    swept_bearish: '上扫回落',
    untested: '未测试水平',
  };

  const label = drawing.label || `${TOOL_LABELS[tool] || '水平位'} ${fmt(price, precision)}`;
  const headline = `${stateLabels[state]} · ${touches}次触碰${polarityFlip ? ' · 顶底互换' : ''} · 距现价 ${distPct >= 0 ? '+' : ''}${distPct.toFixed(2)}% (${distAtr.toFixed(1)} ATR)`;

  return {
    id: drawing.id || `horiz-${price}`,
    tool,
    toolLabel: TOOL_LABELS[tool] || tool,
    label,
    status,
    headline,
    confluence,
    issues,
    metrics: {
      price,
      touches,
      polarityFlip,
      state,
      distancePct: Number(distPct.toFixed(2)),
      distanceAtr: Number(distAtr.toFixed(2)),
    },
  };
}

/**
 * Audit a Rectangle / Zone drawing.
 */
function auditZone(drawing, bars, atr, features, precision) {
  const tool = drawing.name;
  const pts = drawing.points || [];
  if (pts.length < 2 || !Number.isFinite(pts[0]?.value) || !Number.isFinite(pts[1]?.value)) return null;
  const low = Math.min(pts[0].value, pts[1].value);
  const high = Math.max(pts[0].value, pts[1].value);
  const mid = (low + high) / 2;
  const widthAtr = (high - low) / Math.max(atr, 1e-8);

  const lastClose = bars.at(-1).close;
  const startIdx = Math.max(0, Math.floor(Math.min(resolveBarIndex(pts[0], bars) ?? 0, resolveBarIndex(pts[1], bars) ?? 0)));

  let touches = 0;
  let lastTouch = -10;
  let fromAbove = 0;
  let fromBelow = 0;
  let swept = false;

  for (let i = startIdx; i < bars.length; i++) {
    const b = bars[i];
    if (b.high >= low && b.low <= high) {
      if (i - lastTouch >= 2) {
        touches++;
        lastTouch = i;
        if (b.open > high || b.close >= high) fromAbove++;
        if (b.open < low || b.close <= low) fromBelow++;
      }
    }
    if (i >= bars.length - 5) {
      if ((b.low < low && b.close >= low) || (b.high > high && b.close <= high)) swept = true;
    }
  }

  const inside = lastClose >= low && lastClose <= high;
  const distPrice = inside ? 0 : lastClose > high ? lastClose - high : lastClose - low;
  const distPct = mid > 0 ? (distPrice / mid) * 100 : 0;
  const distAtr = Math.abs(distPrice) / Math.max(atr, 1e-8);
  const polarityFlip = fromAbove >= 1 && fromBelow >= 1;
  const confluence = findConfluence(low, high, features, atr);

  let state = inside ? 'inside' : lastClose > high ? 'above_support' : 'below_resistance';
  if (swept && !inside) state = 'swept';
  else if (touches === 0) state = 'untested';

  const issues = [];
  if (widthAtr > 4.2) issues.push(`矩形区间过宽（${widthAtr.toFixed(1)}×ATR），作为精准入场/风控区偏粗`);
  if (touches === 0) issues.push('该区域尚未被价格测试');
  if (!confluence.length) issues.push('未与 SMC OB/FVG、缠论中枢或威科夫区间重合');
  if (inside) issues.push('现价正处于该区域内部，等待边界表态');

  let status = 'healthy';
  if (widthAtr > 5.5 || (touches === 0 && !confluence.length)) status = 'warning';
  if (swept) status = 'warning';

  const label = drawing.label || `${TOOL_LABELS[tool] || '区域'} ${fmt(low, precision)}–${fmt(high, precision)}`;
  const headline = `${inside ? '现价在区内' : lastClose > high ? '位于现价下方(支撑区)' : '位于现价上方(阻力区)'} · ${touches}次触碰${polarityFlip ? ' · 极性互换' : ''} · 宽 ${widthAtr.toFixed(1)} ATR`;

  return {
    id: drawing.id || `zone-${low}-${high}`,
    tool,
    toolLabel: TOOL_LABELS[tool] || tool,
    label,
    status,
    headline,
    confluence,
    issues,
    metrics: {
      low,
      high,
      mid,
      widthAtr: Number(widthAtr.toFixed(2)),
      touches,
      polarityFlip,
      inside,
      state,
      distancePct: Number(distPct.toFixed(2)),
      distanceAtr: Number(distAtr.toFixed(2)),
    },
  };
}

/**
 * Audit a Trendline or Parallel Channel drawing.
 */
function auditTrendlineOrChannel(drawing, bars, atr, features, precision) {
  const tool = drawing.name;
  const isChannel = CHANNEL_TOOLS.has(tool);
  const pts = drawing.points || [];
  if (pts.length < 2) return null;

  const idx0 = resolveBarIndex(pts[0], bars);
  const idx1 = resolveBarIndex(pts[1], bars);
  const y0 = pts[0]?.value;
  const y1 = pts[1]?.value;
  if (![idx0, idx1, y0, y1].every(Number.isFinite) || Math.abs(idx1 - idx0) < 1e-6) return null;

  const slope = (y1 - y0) / (idx1 - idx0);
  const lineAt = (idx) => y0 + slope * (idx - idx0);
  const lastIdx = bars.length - 1;
  const currentLinePrice = lineAt(lastIdx);
  const lastClose = bars[lastIdx].close;
  const tol = Math.max(atr * 0.32, Math.abs(currentLinePrice) * 0.0025);

  // Check anchor touch quality (are anchors seated near real candle highs/lows?)
  const checkAnchor = (idx, y) => {
    const i = Math.round(idx);
    if (i < 0 || i >= bars.length) return false;
    const b = bars[i];
    return Math.abs(b.high - y) <= tol * 1.2 || Math.abs(b.low - y) <= tol * 1.2;
  };
  const anchor0Quality = checkAnchor(idx0, y0);
  const anchor1Quality = checkAnchor(idx1, y1);

  // Scan along the line from min(idx0, idx1) to lastIdx
  const scanStart = Math.max(0, Math.floor(Math.min(idx0, idx1)));
  let touches = 0;
  let lastTouch = -10;
  let wickBreaks = 0;
  let closeBreakBar = -1;
  let closeBreakDir = 0;
  let retestDetected = false;

  // Infer original side (is line acting as support below price or resistance above price near anchors?)
  let aboveCount = 0;
  let belowCount = 0;
  for (let i = scanStart; i <= Math.min(lastIdx, Math.ceil(Math.max(idx0, idx1)) + 3); i++) {
    if (bars[i].close >= lineAt(i)) aboveCount++;
    else belowCount++;
  }
  const origSide = aboveCount >= belowCount ? 'support' : 'resistance';

  for (let i = scanStart; i <= lastIdx; i++) {
    const lv = lineAt(i);
    const b = bars[i];
    if (b.low <= lv + tol && b.high >= lv - tol) {
      if (i - lastTouch >= 2) {
        touches++;
        lastTouch = i;
      }
    }
    if (origSide === 'support') {
      if (b.low < lv - tol * 0.4 && b.close >= lv) wickBreaks++;
      if (b.close < lv - tol * 0.2) {
        if (closeBreakBar < 0) {
          closeBreakBar = i;
          closeBreakDir = -1;
        }
      }
    } else {
      if (b.high > lv + tol * 0.4 && b.close <= lv) wickBreaks++;
      if (b.close > lv + tol * 0.2) {
        if (closeBreakBar < 0) {
          closeBreakBar = i;
          closeBreakDir = 1;
        }
      }
    }
  }

  // Post-breakout retest detection
  if (closeBreakBar >= 0 && closeBreakBar < lastIdx) {
    for (let i = closeBreakBar + 1; i <= lastIdx; i++) {
      const lv = lineAt(i);
      const b = bars[i];
      if (b.low <= lv + tol && b.high >= lv - tol) {
        retestDetected = true;
        break;
      }
    }
  }

  // Parallel channel second rail
  let channelInfo = null;
  if (isChannel && pts.length >= 3) {
    const p2 = pts[2];
    const idx2 = resolveBarIndex(p2, bars);
    if (Number.isFinite(idx2) && Number.isFinite(p2?.value)) {
      const offset = p2.value - lineAt(idx2);
      const rail2AtNow = currentLinePrice + offset;
      const upperNow = Math.max(currentLinePrice, rail2AtNow);
      const lowerNow = Math.min(currentLinePrice, rail2AtNow);
      const chanHeight = upperNow - lowerNow;
      const posPct = chanHeight > 1e-8 ? ((lastClose - lowerNow) / chanHeight) * 100 : 50;
      const rail2Break = lastClose > upperNow + tol * 0.2 ? 'above_upper' : lastClose < lowerNow - tol * 0.2 ? 'below_lower' : 'inside';
      channelInfo = {
        upperNow,
        lowerNow,
        widthAtr: Number((chanHeight / Math.max(atr, 1e-8)).toFixed(2)),
        positionPct: Number(posPct.toFixed(1)),
        railState: rail2Break,
      };
    }
  }

  const distPrice = lastClose - currentLinePrice;
  const distPct = Math.abs(currentLinePrice) > 1e-8 ? (distPrice / currentLinePrice) * 100 : 0;
  const distAtr = Math.abs(distPrice) / Math.max(atr, 1e-8);
  const confluence = findConfluence(currentLinePrice, currentLinePrice, features, atr);

  const issues = [];
  if (!anchor0Quality || !anchor1Quality) {
    issues.push('部分锚点未贴合 K 线实体/影线极值，存在主观画线偏移');
  }
  if (touches < 3) {
    issues.push(`仅 ${touches} 次触碰（有效趋势线建议 ≥3 次验证）`);
  }
  if (closeBreakBar >= 0) {
    issues.push(
      `收盘已${closeBreakDir > 0 ? '向上突破' : '向下跌破'}趋势线（${retestDetected ? '且已出现回踩测试' : '暂未回踩'}）`
    );
  } else if (wickBreaks > 0) {
    issues.push(`出现 ${wickBreaks} 次影线刺破但收盘守住（扫流动性测试）`);
  }
  if (channelInfo && channelInfo.railState !== 'inside') {
    issues.push(`现价已脱离平行通道（${channelInfo.railState === 'above_upper' ? '突破上轨' : '跌破下轨'}）`);
  }

  let status = 'healthy';
  if (closeBreakBar >= 0 && !retestDetected) status = 'risk';
  else if (closeBreakBar >= 0 || (!anchor0Quality && !anchor1Quality) || (channelInfo && channelInfo.railState !== 'inside')) {
    status = 'warning';
  } else if (touches < 2) {
    status = 'warning';
  }

  const label = drawing.label || `${TOOL_LABELS[tool] || '趋势线'} (现价映射 ${fmt(currentLinePrice, precision)})`;
  const breakText = closeBreakBar >= 0
    ? (retestDetected ? '收盘破线并回踩' : '收盘已破线')
    : wickBreaks > 0
      ? '影线刺破但收盘守住'
      : '轨道完好';
  const headline = isChannel && channelInfo
    ? `通道 ${fmt(channelInfo.lowerNow, precision)}–${fmt(channelInfo.upperNow, precision)} · 现价位于 ${channelInfo.positionPct}% · ${breakText}`
    : `当前插值价 ${fmt(currentLinePrice, precision)} · ${touches}次触碰 · ${breakText} · 距现价 ${distAtr.toFixed(1)} ATR`;

  return {
    id: drawing.id || `trend-${Math.round(idx0)}-${Math.round(idx1)}`,
    tool,
    toolLabel: TOOL_LABELS[tool] || tool,
    label,
    status,
    headline,
    confluence,
    issues,
    metrics: {
      currentLinePrice,
      slopePerBar: Number(slope.toFixed(6)),
      origSide,
      anchorQuality: { anchor0: anchor0Quality, anchor1: anchor1Quality },
      touches,
      wickBreaks,
      closeBroken: closeBreakBar >= 0,
      closeBreakDir,
      retestDetected,
      distancePct: Number(distPct.toFixed(2)),
      distanceAtr: Number(distAtr.toFixed(2)),
      ...(channelInfo ? { channel: channelInfo } : {}),
    },
  };
}

/**
 * Audit a Long / Short Position drawing (`longPosition` / `shortPosition`).
 */
function auditPosition(drawing, bars, atr, features, confluenceSummary, precision) {
  const tool = drawing.name;
  const isLong = tool === 'longPosition';
  const d = isLong ? 1 : -1;
  const pts = drawing.points || [];

  const entry = Number.isFinite(pts[0]?.value) ? pts[0].value : drawing.entry;
  const stop = Number.isFinite(pts[1]?.value) ? pts[1].value : drawing.stop;
  const target = Number.isFinite(pts[2]?.value) ? pts[2].value : drawing.target;
  if (![entry, stop, target].every((v) => Number.isFinite(v) && v > 0)) return null;

  const lastClose = bars.at(-1).close;
  const settings = drawing.extendData && typeof drawing.extendData === 'object'
    ? drawing.extendData
    : (drawing.settings && typeof drawing.settings === 'object' ? drawing.settings : {});
  const feeBps = Number.isFinite(settings.feeBps) ? settings.feeBps : 0;
  const slippageBps = Number.isFinite(settings.slippageBps) ? settings.slippageBps : 0;
  const slip = slippageBps / 10000;
  const fee = feeBps / 10000;

  const issues = [];
  const validGeometry = d * (entry - stop) > 0 && d * (target - entry) > 0;
  if (!validGeometry) {
    return {
      id: drawing.id || `pos-${tool}`,
      tool,
      toolLabel: TOOL_LABELS[tool],
      label: drawing.label || `${TOOL_LABELS[tool]} @ ${fmt(entry, precision)}`,
      status: 'risk',
      headline: '仓位止损或止盈方向倒置，几何参数无效',
      confluence: [],
      issues: [isLong ? '多头仓位要求：止损 < 入场 < 止盈' : '空头仓位要求：止盈 < 入场 < 止损'],
      rr: { direction: isLong ? 'long' : 'short', entry, stop, target, grossRR: 0, netRR: 0, breakevenWinRate: null },
      metrics: { validGeometry: false },
    };
  }

  const entryFill = entry * (1 + d * slip);
  const stopFill = stop * (1 - d * slip);
  const targetFill = target * (1 - d * slip);
  const grossRisk = d * (entry - stop);
  const grossReward = d * (target - entry);
  const netRisk = d * (entryFill - stopFill) + fee * (entryFill + stopFill);
  const netReward = d * (targetFill - entryFill) - fee * (entryFill + targetFill);

  const grossRR = grossRisk > 0 ? grossReward / grossRisk : 0;
  const netRR = netRisk > 0 ? netReward / netRisk : 0;
  const breakevenWinRate = netReward > 0 ? (netRisk / (netRisk + netReward)) * 100 : null;
  const stopPct = (Math.abs(entry - stop) / entry) * 100;
  const targetPct = (Math.abs(target - entry) / entry) * 100;
  const stopAtr = Math.abs(entry - stop) / Math.max(atr, 1e-8);
  const targetAtr = Math.abs(target - entry) / Math.max(atr, 1e-8);

  // Live trade status vs lastClose
  let liveState = 'active';
  if (d * (lastClose - stop) <= 0) liveState = 'stopped_out';
  else if (d * (lastClose - target) >= 0) liveState = 'target_hit';
  else if (d * (lastClose - entry) > 0) liveState = 'in_profit';
  else liveState = 'in_drawdown';

  // 1. Check R:R quality
  if (netRR < 1.0) {
    issues.push(`净盈亏比仅 ${netRR.toFixed(2)}R（<1.0R，盈亏平衡胜率需 ${breakevenWinRate ? breakevenWinRate.toFixed(1) : '--'}%），期望值为负风险极高`);
  } else if (netRR < 1.5) {
    issues.push(`净盈亏比 ${netRR.toFixed(2)}R 偏低（建议 ≥1.5R）`);
  }

  // 2. Stop-Loss Structural Safety Check:
  // Is Stop exposed inside a liquidity sweep pocket / FVG / above nearby SSL (for Long) or below BSL (for Short)?
  const slTol = Math.max(atr * 0.45, entry * 0.003);
  let slExposed = false;
  let slProtected = false;

  for (const f of features) {
    if (isLong) {
      // Exposed if an unmitigated SSL/liquidity or FVG sits right AT or slightly BELOW stop (classic sweep magnet!)
      const insidePocket = stop >= f.low - slTol * 0.2 && stop <= f.high + slTol * 0.6;
      const magnetJustBelow = (f.kind === 'liquidity' || f.kind === 'fvg') && f.low < stop && stop - f.low <= atr * 0.9;
      if (magnetJustBelow || (insidePocket && (f.kind === 'liquidity' || f.kind === 'fvg'))) {
        slExposed = true;
        issues.push(`止损 ${fmt(stop, precision)} 暴露在 ${f.label} (${fmt(f.low, precision)}–${fmt(f.high, precision)}) 扫损/失衡区内，极易被扫流动性`);
        break;
      }
      // Protected if a solid support (OB / Zhongshu ZD / Wyckoff Ice / support zone) sits between entry and stop
      if ((f.role === 'support' || f.kind === 'ob' || f.kind === 'zhongshu' || f.kind === 'wyckoff') && f.low >= stop && f.high <= entry + slTol) {
        slProtected = true;
      }
    } else {
      const insidePocket = stop <= f.high + slTol * 0.2 && stop >= f.low - slTol * 0.6;
      const magnetJustAbove = (f.kind === 'liquidity' || f.kind === 'fvg') && f.high > stop && f.high - stop <= atr * 0.9;
      if (magnetJustAbove || (insidePocket && (f.kind === 'liquidity' || f.kind === 'fvg'))) {
        slExposed = true;
        issues.push(`止损 ${fmt(stop, precision)} 暴露在 ${f.label} (${fmt(f.low, precision)}–${fmt(f.high, precision)}) 扫损/失衡区内，极易被扫流动性`);
        break;
      }
      if ((f.role === 'resistance' || f.kind === 'ob' || f.kind === 'zhongshu' || f.kind === 'wyckoff') && f.high <= stop && f.low >= entry - slTol) {
        slProtected = true;
      }
    }
  }

  if (stopAtr < 0.55) {
    issues.push(`止损过窄（仅 ${stopAtr.toFixed(2)}×ATR），正常噪音波动即可触发止损`);
  } else if (stopAtr > 5.0) {
    issues.push(`止损过宽（${stopAtr.toFixed(1)}×ATR），资金使用效率偏低`);
  }

  // 3. Take-Profit Obstruction Check:
  // Does Take Profit run into opposing Supply/Resistance/OB/Zhongshu before reaching target?
  const obstructions = [];
  for (const f of features) {
    if (isLong) {
      const isOpposing = f.role === 'resistance' || f.kind === 'zhongshu' || f.kind === 'wyckoff_tr' || f.kind === 'profile';
      const barrier = f.low;
      if (isOpposing && barrier > entry + grossRisk * 0.25 && barrier < target - atr * 0.15) {
        const rrToBarrier = (barrier - entry) / grossRisk;
        obstructions.push({ label: f.label, theory: f.theory, price: barrier, rrToBarrier: Number(rrToBarrier.toFixed(2)) });
      }
    } else {
      const isOpposing = f.role === 'support' || f.kind === 'zhongshu' || f.kind === 'wyckoff_tr' || f.kind === 'profile';
      const barrier = f.high;
      if (isOpposing && barrier < entry - grossRisk * 0.25 && barrier > target + atr * 0.15) {
        const rrToBarrier = (entry - barrier) / grossRisk;
        obstructions.push({ label: f.label, theory: f.theory, price: barrier, rrToBarrier: Number(rrToBarrier.toFixed(2)) });
      }
    }
  }
  obstructions.sort((a, b) => a.rrToBarrier - b.rrToBarrier);
  const firstObstruction = obstructions[0] || null;
  if (firstObstruction) {
    issues.push(
      `止盈路径受阻：目标前存在 ${firstObstruction.label} @ ${fmt(firstObstruction.price, precision)}（仅 ${firstObstruction.rrToBarrier.toFixed(2)}R 处即遇强阻挡）`
    );
  }

  // 4. Confluence Direction Alignment
  if (confluenceSummary && confluenceSummary.direction !== 0 && confluenceSummary.direction === -d) {
    issues.push(`逆势开仓警告：当前综合研判偏${confluenceSummary.direction > 0 ? '多' : '空'}，与该${isLong ? '多头' : '空头'}计划相悖`);
  }
  if (liveState === 'stopped_out') {
    issues.push(`现价 ${fmt(lastClose, precision)} 已跌破/越过止损位 ${fmt(stop, precision)}`);
  }

  // Entry confluence
  const confluence = findConfluence(entry, entry, features, atr);

  let status = 'healthy';
  if (liveState === 'stopped_out' || netRR < 1.0 || slExposed || (firstObstruction && firstObstruction.rrToBarrier < 0.85)) {
    status = 'risk';
  } else if (netRR < 1.5 || stopAtr < 0.55 || firstObstruction || (confluenceSummary && confluenceSummary.direction === -d)) {
    status = 'warning';
  }

  const label = drawing.label || `${TOOL_LABELS[tool]} @ ${fmt(entry, precision)}`;
  const headline = `净 R:R ${netRR.toFixed(2)}（盈亏平衡胜率 ${breakevenWinRate ? breakevenWinRate.toFixed(0) : '--'}%）· 止损 ${stopAtr.toFixed(1)} ATR${slExposed ? ' · 止损暴露' : slProtected ? ' · 结构保护' : ''}${firstObstruction ? ` · ${firstObstruction.rrToBarrier}R遇阻` : ''}`;

  return {
    id: drawing.id || `pos-${tool}-${entry}`,
    tool,
    toolLabel: TOOL_LABELS[tool],
    label,
    status,
    headline,
    confluence,
    issues,
    rr: {
      direction: isLong ? 'long' : 'short',
      entry,
      stop,
      target,
      grossRR: Number(grossRR.toFixed(2)),
      netRR: Number(netRR.toFixed(2)),
      breakevenWinRate: breakevenWinRate != null ? Number(breakevenWinRate.toFixed(1)) : null,
      stopPct: Number(stopPct.toFixed(2)),
      targetPct: Number(targetPct.toFixed(2)),
      stopAtr: Number(stopAtr.toFixed(2)),
      targetAtr: Number(targetAtr.toFixed(2)),
      slProtected,
      slExposed,
      obstructedBy: firstObstruction,
    },
    metrics: {
      liveState,
      validGeometry: true,
    },
  };
}

/**
 * Audit a Fibonacci Retracement drawing.
 */
function auditFib(drawing, bars, atr, features, precision) {
  const tool = drawing.name;
  const pts = drawing.points || [];
  if (pts.length < 2 || !Number.isFinite(pts[0]?.value) || !Number.isFinite(pts[1]?.value)) return null;
  const p0 = pts[0].value;
  const p1 = pts[1].value;
  const span = p1 - p0;
  if (Math.abs(span) < 1e-12) return null;

  const lastClose = bars.at(-1).close;
  const retrace = (p1 - lastClose) / span;
  const fib618 = p1 - span * 0.618;
  const fib382 = p1 - span * 0.382;
  const confluence = findConfluence(Math.min(fib382, fib618), Math.max(fib382, fib618), features, atr);
  const inGolden = retrace >= 0.382 && retrace <= 0.786;

  const issues = [];
  if (retrace > 1.0) issues.push('现价已完全回吐该段斐波那契基准波段（>100%）');
  else if (retrace < 0) issues.push('现价已突破 0% 极值端，进入扩展区');

  const status = retrace > 1.0 ? 'risk' : inGolden ? 'healthy' : 'warning';
  return {
    id: drawing.id || `fib-${p0}-${p1}`,
    tool,
    toolLabel: TOOL_LABELS[tool] || tool,
    label: drawing.label || `斐波那契 ${fmt(p0, precision)}→${fmt(p1, precision)}`,
    status,
    headline: `当前回撤 ${(retrace * 100).toFixed(1)}%${inGolden ? '（处于黄金回撤/OTE区）' : ''} · 0.618位 ${fmt(fib618, precision)}`,
    confluence,
    issues,
    metrics: {
      retracePct: Number((retrace * 100).toFixed(1)),
      fib382,
      fib618,
    },
  };
}

/**
 * Audit all user chart drawings against live price & computed TA structures.
 */
export function auditUserDrawings({
  drawings = [],
  bars = [],
  structures = null,
  interval = '',
  precision,
} = {}) {
  const list = normalizeDrawingsInput(drawings);
  if (!list.length || !Array.isArray(bars) || !bars.length) {
    return {
      count: 0,
      summary: list.length ? '缺少已收盘 K 线数据，暂无法校验用户划线。' : '当前图表无用户划线或仓位计划。',
      counts: { healthy: 0, warning: 0, risk: 0 },
      items: [],
    };
  }

  const atrArr = bars.length >= 5 ? calcATR(bars, 14) : [];
  const lastBar = bars.at(-1);
  const atr = lastFinite(atrArr) || Math.max(1e-8, lastBar.high - lastBar.low, lastBar.close * 0.01);
  const features = extractStructuralFeatures(structures);
  const confluenceSummary = structures?.confluence || null;

  const items = [];
  for (const drawing of list) {
    const tool = drawing.name || drawing.type || '';
    let audited = null;
    if (POSITION_TOOLS.has(tool)) {
      audited = auditPosition(drawing, bars, atr, features, confluenceSummary, precision);
    } else if (HORIZONTAL_TOOLS.has(tool)) {
      audited = auditHorizontal(drawing, bars, atr, features, precision);
    } else if (ZONE_TOOLS.has(tool)) {
      audited = auditZone(drawing, bars, atr, features, precision);
    } else if (TRENDLINE_TOOLS.has(tool) || CHANNEL_TOOLS.has(tool)) {
      audited = auditTrendlineOrChannel(drawing, bars, atr, features, precision);
    } else if (FIB_TOOLS.has(tool)) {
      audited = auditFib(drawing, bars, atr, features, precision);
    }
    if (audited) items.push(audited);
  }

  // Sort risk first, then warning, then healthy
  const order = { risk: 0, warning: 1, healthy: 2 };
  items.sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3));

  const counts = {
    healthy: items.filter((i) => i.status === 'healthy').length,
    warning: items.filter((i) => i.status === 'warning').length,
    risk: items.filter((i) => i.status === 'risk').length,
  };

  let summary;
  if (!items.length) {
    summary = `图表有 ${list.length} 条标注，但均属于纯注释/非结构化绘图工具，无需结构校验。`;
  } else if (counts.risk > 0) {
    summary = `已体检 ${items.length} 条划线：${counts.risk} 条高风险、${counts.warning} 条需留意、${counts.healthy} 条健康。优先复核「${items[0].label}」。`;
  } else if (counts.warning > 0) {
    summary = `已体检 ${items.length} 条划线：${counts.warning} 条需留意、${counts.healthy} 条健康，无严重结构冲突。`;
  } else {
    summary = `已体检 ${items.length} 条划线：全部健康（${counts.healthy}/${items.length}），与市场结构对齐良好。`;
  }

  return {
    count: items.length,
    interval,
    summary,
    counts,
    items,
  };
}
