import { calculatePosition, DEFAULT_POSITION_SETTINGS, isPosition, positionLevels } from '../src/position-risk.js';

const finite = v => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round = (v, digits = 4) => (finite(v) ? Number(v.toFixed(digits)) : null);

const REGIME_WEIGHTS = Object.freeze({
  trending_up: { technical: 0.42, portfolio_derivatives: 0.12, sentiment_research: 0.14, options_positioning: 0.10, funding_arb: 0.06, ib_research: 0.16 },
  trending_down: { technical: 0.42, portfolio_derivatives: 0.12, sentiment_research: 0.14, options_positioning: 0.10, funding_arb: 0.06, ib_research: 0.16 },
  range: { technical: 0.36, portfolio_derivatives: 0.12, sentiment_research: 0.14, options_positioning: 0.20, funding_arb: 0.08, ib_research: 0.10 },
  squeeze: { technical: 0.28, portfolio_derivatives: 0.20, sentiment_research: 0.10, options_positioning: 0.18, funding_arb: 0.16, ib_research: 0.08 },
  high_vol: { technical: 0.30, portfolio_derivatives: 0.18, sentiment_research: 0.12, options_positioning: 0.18, funding_arb: 0.12, ib_research: 0.10 },
  event_risk: { technical: 0.22, portfolio_derivatives: 0.18, sentiment_research: 0.24, options_positioning: 0.16, funding_arb: 0.06, ib_research: 0.14 },
});

const INTERVAL_HOLDING_DAYS = Object.freeze({
  '1m': 0.125, '5m': 0.25, '15m': 0.5, '30m': 0.75, '1h': 1.5, '4h': 3.0, '1d': 7.0, '1w': 21.0,
});

function computeBarMetrics(bars) {
  const valid = (Array.isArray(bars) ? bars : []).filter(b => b && finite(b.open) && finite(b.high) && finite(b.low) && finite(b.close) && b.close > 0);
  if (valid.length < 5) {
    return { valid, last: valid.at(-1) || null, atr: null, atrPct: null, adx: null, emaFast: [], emaSlow: [], atrSeries: [] };
  }
  const n = valid.length;
  const tr = new Array(n).fill(0);
  const plusDm = new Array(n).fill(0);
  const minusDm = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const b = valid[i];
    const prev = i > 0 ? valid[i - 1] : b;
    tr[i] = Math.max(b.high - b.low, Math.abs(b.high - prev.close), Math.abs(b.low - prev.close));
    if (i > 0) {
      const up = b.high - prev.high;
      const dn = prev.low - b.low;
      plusDm[i] = up > dn && up > 0 ? up : 0;
      minusDm[i] = dn > up && dn > 0 ? dn : 0;
    }
  }
  const period = Math.min(14, Math.max(3, Math.floor(n / 3)));
  const atrSeries = new Array(n).fill(null);
  let atrSum = 0;
  for (let i = 0; i < n; i++) {
    if (i < period) {
      atrSum += tr[i];
      if (i === period - 1) atrSeries[i] = atrSum / period;
    } else {
      atrSeries[i] = (atrSeries[i - 1] * (period - 1) + tr[i]) / period;
    }
  }
  // Wilder ADX
  let smTr = 0, smPlus = 0, smMinus = 0;
  const dx = [];
  for (let i = 1; i < n; i++) {
    if (i <= period) {
      smTr += tr[i]; smPlus += plusDm[i]; smMinus += minusDm[i];
      if (i === period && smTr > 0) {
        const pdi = 100 * smPlus / smTr, mdi = 100 * smMinus / smTr;
        dx.push((pdi + mdi) > 0 ? 100 * Math.abs(pdi - mdi) / (pdi + mdi) : 0);
      }
    } else {
      smTr = smTr - smTr / period + tr[i];
      smPlus = smPlus - smPlus / period + plusDm[i];
      smMinus = smMinus - smMinus / period + minusDm[i];
      if (smTr > 0) {
        const pdi = 100 * smPlus / smTr, mdi = 100 * smMinus / smTr;
        dx.push((pdi + mdi) > 0 ? 100 * Math.abs(pdi - mdi) / (pdi + mdi) : 0);
      }
    }
  }
  const adx = dx.length ? dx.slice(-period).reduce((s, v) => s + v, 0) / Math.min(dx.length, period) : null;

  const emaCalc = (p) => {
    const out = new Array(n);
    const k = 2 / (p + 1);
    out[0] = valid[0].close;
    for (let i = 1; i < n; i++) out[i] = valid[i].close * k + out[i - 1] * (1 - k);
    return out;
  };
  const emaFast = emaCalc(Math.min(10, Math.max(3, Math.floor(n / 4))));
  const emaSlow = emaCalc(Math.min(30, Math.max(6, Math.floor(n / 2))));
  const last = valid.at(-1);
  const atr = atrSeries.at(-1);
  const atrPct = finite(atr) && last.close > 0 ? (atr / last.close) * 100 : null;
  return { valid, last, atr, atrPct, adx, emaFast, emaSlow, atrSeries };
}

function normalizeSignals(signals) {
  if (!signals) return [];
  if (Array.isArray(signals)) return signals.filter(Boolean);
  if (Array.isArray(signals.pillars)) return signals.pillars.filter(Boolean);
  if (signals.byPillar && typeof signals.byPillar === 'object') return Object.values(signals.byPillar).filter(Boolean);
  if (typeof signals === 'object') return Object.values(signals).filter(p => p && typeof p === 'object' && p.pillar);
  return [];
}

function detectRegime(packets, barMetrics) {
  const byPillar = Object.fromEntries(packets.map(p => [p.pillar, p]));
  const tech = byPillar.technical;
  const deriv = byPillar.portfolio_derivatives;
  const opt = byPillar.options_positioning;
  const fund = byPillar.funding_arb;

  const atrPct = tech?.metrics?.atrPct ?? barMetrics.atrPct;
  const adx = tech?.metrics?.adx ?? barMetrics.adx;
  const vix = deriv?.metrics?.vix ?? null;
  const dvol = deriv?.metrics?.dvol ?? null;
  const fundingRate8h = fund?.metrics?.fundingRate8h ?? deriv?.metrics?.fundingRate8h ?? null;
  const gexSign = opt?.metrics?.gexSign ?? null;

  const allVetoes = packets.flatMap(p => p.eventVetoes || []);
  const hasHardEvent = allVetoes.some(v => v.category === 'event_risk' && v.severity === 'hard');

  let code = 'range';
  let label = '区间震荡';
  const reasons = [];

  if (hasHardEvent) {
    code = 'event_risk';
    label = '高波动事件窗口';
    reasons.push('24h 内存在重大事件/财报风险');
  } else if ((finite(fundingRate8h) && Math.abs(fundingRate8h) >= 0.0005) || (gexSign === 'negative' && finite(atrPct) && atrPct >= 2.5)) {
    code = 'squeeze';
    label = '拥挤挤压 / 负 Gamma 放大';
    if (finite(fundingRate8h)) reasons.push(`8h 资金费率 ${(fundingRate8h * 100).toFixed(3)}%`);
    if (gexSign === 'negative') reasons.push('期权 Net GEX 为负');
  } else if ((finite(atrPct) && atrPct >= 4.0) || (finite(vix) && vix >= 25) || (finite(dvol) && dvol >= 70)) {
    code = 'high_vol';
    label = '高波动扩张';
    if (finite(atrPct)) reasons.push(`ATR% ${atrPct.toFixed(2)}%`);
    if (finite(vix)) reasons.push(`VIX ${vix.toFixed(1)}`);
    if (finite(dvol)) reasons.push(`DVOL ${dvol.toFixed(1)}`);
  } else if (gexSign === 'positive' && (!finite(adx) || adx < 25)) {
    code = 'range';
    label = '正 Gamma 钉住区间';
    reasons.push('期权 Net GEX 为正，偏向均值回归');
  } else if (finite(adx) && adx >= 24) {
    const dir = tech?.direction ?? (barMetrics.emaFast.at(-1) >= barMetrics.emaSlow.at(-1) ? 1 : -1);
    code = dir >= 0 ? 'trending_up' : 'trending_down';
    label = dir >= 0 ? '上行趋势延续' : '下行趋势延续';
    reasons.push(`ADX ${adx.toFixed(1)} ≥ 24`);
  } else {
    if (finite(adx)) reasons.push(`ADX ${adx.toFixed(1)} < 24`);
    if (finite(atrPct)) reasons.push(`ATR% ${atrPct.toFixed(2)}%`);
  }

  return {
    code,
    label,
    reasons,
    atrPct: round(atrPct, 3),
    adx: round(adx, 2),
    vix: round(vix, 2),
    dvol: round(dvol, 2),
    gexSign,
    fundingRate8h,
    baseWeights: REGIME_WEIGHTS[code] || REGIME_WEIGHTS.range,
  };
}

function computeConfluence(packets, regime) {
  const active = packets.filter(p => p.coverage !== 'unavailable');
  const baseWeights = regime.baseWeights;
  const rawWeightSum = active.reduce((s, p) => s + (baseWeights[p.pillar] || 0.1), 0);

  let bullishRaw = 0;
  let bearishRaw = 0;
  let signedSum = 0;
  let directionalWeight = 0;
  const contributions = [];

  for (const p of packets) {
    const isAvail = p.coverage !== 'unavailable';
    const normWeight = isAvail && rawWeightSum > 0 ? (baseWeights[p.pillar] || 0.1) / rawWeightSum : 0;
    const effConfidence = isAvail ? clamp(p.confidence * (p.stale ? 0.75 : 1), 0.1, 1) : 0;
    const scoreDelta = normWeight * p.direction * effConfidence;
    if (isAvail && Math.abs(p.direction) >= 0.1) {
      directionalWeight += normWeight;
      if (p.direction > 0) bullishRaw += normWeight * p.direction * effConfidence;
      else bearishRaw += normWeight * Math.abs(p.direction) * effConfidence;
    }
    signedSum += scoreDelta;
    contributions.push({
      pillar: p.pillar,
      label: p.label,
      coverage: p.coverage,
      status: p.status,
      weight: round(normWeight, 3),
      direction: round(p.direction, 3),
      confidence: round(effConfidence, 3),
      contribution: round(scoreDelta * 100, 1),
    });
  }

  const bullishScore = round(clamp(bullishRaw * 100, 0, 100), 1);
  const bearishScore = round(clamp(bearishRaw * 100, 0, 100), 1);
  const netScore = round(clamp(signedSum * 100, -100, 100), 1);
  const totalDirEnergy = bullishRaw + bearishRaw;
  const alignmentRatio = totalDirEnergy > 0 ? round(Math.abs(bullishRaw - bearishRaw) / totalDirEnergy, 3) : 0;
  const bias = netScore >= 12 ? 'bullish' : netScore <= -12 ? 'bearish' : 'neutral';

  // Detect explicit conflicts
  const conflicts = [];
  const byPillar = Object.fromEntries(packets.map(p => [p.pillar, p]));
  const tech = byPillar.technical;
  const sent = byPillar.sentiment_research;
  const fund = byPillar.funding_arb;
  const deriv = byPillar.portfolio_derivatives;
  const opt = byPillar.options_positioning;

  if (tech && tech.coverage !== 'unavailable' && sent && sent.coverage !== 'unavailable') {
    if (tech.direction >= 0.25 && sent.direction <= -0.25) {
      conflicts.push('技术结构偏多，但情绪与行业情报偏空（逆风环境）');
    } else if (tech.direction <= -0.25 && sent.direction >= 0.25) {
      conflicts.push('技术结构偏空，但情绪与行业情报偏多（存在反弹博弈）');
    }
  }
  const fundingRate8h = fund?.metrics?.fundingRate8h ?? deriv?.metrics?.fundingRate8h ?? null;
  if (finite(fundingRate8h) && Math.abs(fundingRate8h) >= 0.0004) {
    if (bias === 'bullish' && fundingRate8h > 0) {
      conflicts.push(`多头共识但资金费率偏高 (+${(fundingRate8h * 100).toFixed(3)}%/8h)，多头拥挤存在回踩挤仓风险`);
    } else if (bias === 'bearish' && fundingRate8h < 0) {
      conflicts.push(`空头共识但资金费率为负 (${(fundingRate8h * 100).toFixed(3)}%/8h)，空头拥挤存在轧空风险`);
    }
  }
  if (tech?.metrics?.conflicts?.length) {
    for (const c of tech.metrics.conflicts.slice(0, 2)) {
      conflicts.push(typeof c === 'string' ? c : (c.message || c.reason || JSON.stringify(c)));
    }
  }
  if (opt && opt.coverage !== 'unavailable' && tech && tech.coverage !== 'unavailable') {
    const callWall = opt.metrics?.callWall;
    const putWall = opt.metrics?.putWall;
    const refClose = tech.metrics?.close;
    if (bias === 'bullish' && finite(callWall) && finite(refClose) && callWall > refClose && (callWall - refClose) / refClose < 0.025) {
      conflicts.push(`多头方向但在上方 ${(((callWall - refClose) / refClose) * 100).toFixed(1)}% 处存在期权 Call Wall (${callWall}) 强压制`);
    }
    if (bias === 'bearish' && finite(putWall) && finite(refClose) && putWall < refClose && (refClose - putWall) / refClose < 0.025) {
      conflicts.push(`空头方向但在下方 ${(((refClose - putWall) / refClose) * 100).toFixed(1)}% 处存在期权 Put Wall (${putWall}) 强托底`);
    }
  }

  return {
    bias,
    bullishScore,
    bearishScore,
    netScore,
    alignmentRatio,
    activePillars: active.length,
    totalPillars: packets.length,
    directionalWeight: round(directionalWeight, 3),
    contributions,
    conflicts,
  };
}

function resolveTradeSetup({ setup, drawings, drawingAudit, packets, barMetrics, bias }) {
  const lastPrice = barMetrics.last?.close ?? null;
  const atr = barMetrics.atr ?? (finite(lastPrice) ? lastPrice * 0.02 : null);

  // 1. Explicit setup input
  if (setup && ['long', 'short'].includes(setup.direction) && finite(setup.entry) && finite(setup.stop) && finite(setup.target)) {
    const d = setup.direction === 'long' ? 1 : -1;
    if (d * (setup.entry - setup.stop) > 0 && d * (setup.target - setup.entry) > 0) {
      return { direction: setup.direction, entry: setup.entry, stop: setup.stop, target: setup.target, source: 'user_input', drawingId: setup.drawingId || null };
    }
  }

  // 2. Active longPosition / shortPosition drawing
  const posDrawing = (Array.isArray(drawings) ? drawings : []).filter(d => d && isPosition(d.name) && d.visible !== false).at(-1);
  if (posDrawing) {
    const lvls = positionLevels(posDrawing.points);
    const direction = posDrawing.name === 'longPosition' ? 'long' : 'short';
    const d = direction === 'long' ? 1 : -1;
    if (finite(lvls.entry) && finite(lvls.stop) && finite(lvls.target) && d * (lvls.entry - lvls.stop) > 0 && d * (lvls.target - lvls.entry) > 0) {
      return { direction, entry: lvls.entry, stop: lvls.stop, target: lvls.target, source: 'position_drawing', drawingId: posDrawing.id || null, drawingSettings: posDrawing.extendData || null };
    }
  }

  // 2b. Position item inside drawingAudit
  const auditedPos = (drawingAudit?.items || []).find(it => isPosition(it?.tool) && finite(it?.entry) && finite(it?.stop) && finite(it?.target));
  if (auditedPos) {
    const direction = auditedPos.tool === 'longPosition' ? 'long' : 'short';
    return { direction, entry: auditedPos.entry, stop: auditedPos.stop, target: auditedPos.target, source: 'position_drawing', drawingId: auditedPos.id || null };
  }

  // 3. Structural default proposal from live close + key levels / ATR
  if (!finite(lastPrice) || !finite(atr) || lastPrice <= 0 || atr <= 0) return null;
  const direction = bias === 'bearish' ? 'short' : 'long';
  const d = direction === 'long' ? 1 : -1;
  const allLevels = packets.flatMap(p => p.levels || []).filter(l => finite(l?.price) && l.price > 0);

  // Stop: nearest structural invalidation/support on protective side within [0.8*ATR, 3.5*ATR], else 1.5*ATR
  const protectiveCandidates = allLevels
    .filter(l => d * (lastPrice - l.price) > 0.7 * atr && d * (lastPrice - l.price) <= 3.5 * atr)
    .sort((a, b) => Math.abs(a.price - lastPrice) - Math.abs(b.price - lastPrice));
  const stop = protectiveCandidates[0]
    ? protectiveCandidates[0].price - d * (0.15 * atr)
    : Math.max(lastPrice * 0.01, lastPrice - d * 1.5 * atr);

  const riskDist = Math.abs(lastPrice - stop);
  // Target: nearest opposing level >= 1.5R away, else 2.2R
  const targetCandidates = allLevels
    .filter(l => d * (l.price - lastPrice) >= Math.max(1.5 * riskDist, 1.5 * atr) && d * (l.price - lastPrice) <= 6 * riskDist)
    .sort((a, b) => Math.abs(a.price - lastPrice) - Math.abs(b.price - lastPrice));
  const target = targetCandidates[0]
    ? targetCandidates[0].price
    : Math.max(lastPrice * 0.01, lastPrice + d * 2.2 * riskDist);

  if (d * (lastPrice - stop) <= 0 || d * (target - lastPrice) <= 0) return null;
  return {
    direction,
    entry: round(lastPrice, 6),
    stop: round(stop, 6),
    target: round(target, 6),
    source: 'structural_default',
    drawingId: null,
  };
}

function wilsonBounds(wins, n, z = 1.645) {
  if (n <= 0) return { low: 0.25, high: 0.75 };
  const p = wins / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / denom;
  return { low: clamp(center - margin, 0.02, 0.98), high: clamp(center + margin, 0.02, 0.98) };
}

/**
 * Strictly causal historical analog win-rate baseline on `bars`.
 * Matches past bars sharing the same trend/vol regime (zero future lookahead),
 * simulates exact setup R-geometry (stop-first conservative tie-breaker).
 */
function computeHistoricalAnalogBaseline({ barMetrics, setup, horizon = 16 }) {
  const { valid, atr, atrSeries, emaFast, emaSlow } = barMetrics;
  if (!setup || !valid.length || !finite(atr) || atr <= 0 || valid.length < horizon + 25) {
    return {
      n: 0,
      wins: 0,
      losses: 0,
      timeouts: 0,
      pHist: null,
      pLow: null,
      pHigh: null,
      sampleInsufficient: true,
      label: '无足够历史样本 · 仅结构评分',
      horizon,
    };
  }

  const d = setup.direction === 'long' ? 1 : -1;
  const stopAtr = Math.abs(setup.entry - setup.stop) / atr;
  const targetAtr = Math.abs(setup.target - setup.entry) / atr;
  const currTrendSign = emaFast.at(-1) >= emaSlow.at(-1) ? 1 : -1;
  const currAtrPct = (atr / valid.at(-1).close) * 100;

  let wins = 0;
  let losses = 0;
  let timeouts = 0;
  let nextAllowed = 20;
  const minStep = Math.max(4, Math.floor(horizon / 2));

  // Strictly causal: only simulate i where i + horizon < valid.length
  for (let i = 20; i < valid.length - horizon - 1; i++) {
    if (i < nextAllowed) continue;
    const localAtr = atrSeries[i];
    if (!finite(localAtr) || localAtr <= 0) continue;
    const localAtrPct = (localAtr / valid[i].close) * 100;
    const localTrendSign = emaFast[i] >= emaSlow[i] ? 1 : -1;
    // Match trend alignment & volatility regime bucket (0.45x to 2.2x of current ATR%)
    if (localTrendSign !== currTrendSign) continue;
    if (localAtrPct < currAtrPct * 0.45 || localAtrPct > currAtrPct * 2.2) continue;

    const entry = valid[i + 1].open;
    if (!finite(entry) || entry <= 0) continue;
    const simStop = entry - d * stopAtr * localAtr;
    const simTarget = entry + d * targetAtr * localAtr;
    if (simStop <= 0 || simTarget <= 0) continue;

    let outcome = 'timeout';
    for (let j = i + 1; j <= i + horizon; j++) {
      const b = valid[j];
      const hitStop = d === 1 ? b.low <= simStop : b.high >= simStop;
      const hitTarget = d === 1 ? b.high >= simTarget : b.low <= simTarget;
      // Conservative tie-breaker: if both hit in same candle, count as stop-out
      if (hitStop) { outcome = 'loss'; break; }
      if (hitTarget) { outcome = 'win'; break; }
    }
    if (outcome === 'win') wins++;
    else if (outcome === 'loss') losses++;
    else {
      // Mark timeout by final close directional sign relative to entry
      const endClose = valid[i + horizon].close;
      if (d * (endClose - entry) > 0.25 * stopAtr * localAtr) wins++;
      else losses++;
      timeouts++;
    }
    nextAllowed = i + minStep;
  }

  const n = wins + losses;
  const sampleInsufficient = n < 20;
  const pHist = n > 0 ? wins / n : null;
  const bounds = wilsonBounds(wins, n);
  return {
    n,
    wins,
    losses,
    timeouts,
    pHist: round(pHist, 4),
    pLow: n > 0 ? round(bounds.low, 4) : null,
    pHigh: n > 0 ? round(bounds.high, 4) : null,
    sampleInsufficient,
    label: sampleInsufficient ? `无足够历史样本 (n=${n}<20) · 仅结构评分` : `历史同类状态样本 n=${n} (${(bounds.low * 100).toFixed(0)}%–${(bounds.high * 100).toFixed(0)}%)`,
    horizon,
  };
}

function collectRiskVetoes({ packets, setup, barMetrics, drawingAudit, regime }) {
  const vetoes = [];
  const seen = new Set();
  const push = (v) => {
    const key = v.id || `${v.category}:${v.reason}`;
    if (seen.has(key)) return;
    seen.add(key);
    vetoes.push(v);
  };

  for (const p of packets) {
    for (const v of p.eventVetoes || []) push(v);
  }

  if (setup && finite(barMetrics.atr) && barMetrics.atr > 0) {
    const stopDist = Math.abs(setup.entry - setup.stop);
    const d = setup.direction === 'long' ? 1 : -1;
    // Check tight noise stop (< 0.5 ATR)
    if (stopDist < 0.5 * barMetrics.atr) {
      push({
        id: 'stop-inside-noise',
        severity: 'soft',
        category: 'stop_placement',
        reason: `止损距离仅 ${(stopDist / barMetrics.atr).toFixed(2)}×ATR (<0.5×ATR)，易被正常波动扫损`,
        source: 'decision_engine',
      });
    }
    // Check if stop sits inside a liquidity pool / opposing OB
    const techLevels = packets.find(p => p.pillar === 'technical')?.levels || [];
    for (const lvl of techLevels) {
      if (!finite(lvl?.price)) continue;
      const isSweepZone = /liq|sweep|ob|fvg/i.test(String(lvl.kind || '') + ' ' + String(lvl.label || ''));
      if (isSweepZone && Math.abs(lvl.price - setup.stop) <= 0.35 * barMetrics.atr) {
        push({
          id: `stop-in-zone-${Math.round(lvl.price)}`,
          severity: 'soft',
          category: 'stop_placement',
          reason: `止损位 (${setup.stop}) 紧贴 ${lvl.label || lvl.kind} (${lvl.price})，存在流动性扫损风险`,
          source: 'technical',
        });
        break;
      }
    }
    // Check if target is blocked by Options Call/Put Wall or major resistance
    const optLevels = packets.find(p => p.pillar === 'options_positioning')?.levels || [];
    for (const lvl of optLevels) {
      if (lvl.kind !== 'gamma_wall' || !finite(lvl.price)) continue;
      const between = d === 1 ? (lvl.price > setup.entry && lvl.price < setup.target) : (lvl.price < setup.entry && lvl.price > setup.target);
      if (between) {
        push({
          id: `target-blocked-wall-${Math.round(lvl.price)}`,
          severity: 'soft',
          category: 'opposing_wall',
          reason: `止盈前先遇期权墙 ${lvl.label} (${lvl.price}) 阻挡，建议分段止盈或下调目标`,
          source: 'options_positioning',
        });
      }
    }
    // Directional funding crowding veto when trade aligns with crowded side
    if (finite(regime.fundingRate8h) && d * regime.fundingRate8h >= 0.0008) {
      push({
        id: 'directional-crowding-hard',
        severity: 'hard',
        category: 'crowding',
        reason: `交易方向与极端拥挤资金费 (${(regime.fundingRate8h * 100).toFixed(3)}%/8h) 同侧，存在高概率挤仓风险`,
        source: 'funding',
      });
    }
  }

  // Propagate risk-level drawing audit findings
  for (const item of drawingAudit?.items || []) {
    if (item?.status === 'risk' && item?.headline) {
      push({
        id: `drawing-risk-${item.id || vetoes.length}`,
        severity: 'soft',
        category: 'drawing_audit',
        reason: `画线体检提示：${item.headline}`,
        source: 'drawing_audit',
      });
    }
  }

  return vetoes;
}

function mapOverlayRole(kind, bias) {
  if (kind === 'gamma_wall') return bias === 'support' ? 'put_wall' : 'call_wall';
  if (kind === 'gex_flip') return 'gex_flip';
  if (kind === 'max_pain') return 'max_pain';
  if (kind === 'research_target') return 'research_target';
  if (kind === 'decision_stop' || bias === 'stop') return 'stop';
  if (kind === 'decision_target' || bias === 'target') return 'target';
  return bias || kind || 'pivot';
}

function buildOverlayLevels({ packets, setup, refPrice }) {
  const raw = [];
  const priorityOrder = { gamma_wall: 1, gex_flip: 2, max_pain: 3, research_target: 4, invalidation: 5 };

  for (const p of packets) {
    if (p.pillar === 'technical') continue; // TA overlays already have their own dedicated layer
    for (const lvl of p.levels || []) {
      if (!finite(lvl?.price) || lvl.price <= 0) continue;
      raw.push({
        groupId: 'decision-levels',
        price: lvl.price,
        kind: lvl.kind || 'level',
        role: mapOverlayRole(lvl.kind, lvl.bias),
        label: lvl.label || p.label,
        source: p.pillar,
        bias: lvl.bias || 'neutral',
        priority: priorityOrder[lvl.kind] || 6,
      });
    }
  }

  // Add active setup invalidation & target if present
  if (setup && finite(setup.stop) && finite(setup.target)) {
    raw.push({
      groupId: 'decision-levels',
      price: setup.stop,
      kind: 'decision_stop',
      role: 'stop',
      label: `决策失效位 ${setup.stop}`,
      source: 'decision_engine',
      bias: 'stop',
      priority: 5,
    });
    raw.push({
      groupId: 'decision-levels',
      price: setup.target,
      kind: 'decision_target',
      role: 'target',
      label: `决策目标位 ${setup.target}`,
      source: 'decision_engine',
      bias: 'target',
      priority: 5,
    });
  }

  // Deduplicate close prices (within 0.15%) and sort by priority + proximity
  const deduped = [];
  raw.sort((a, b) => a.priority - b.priority || (finite(refPrice) ? Math.abs(a.price - refPrice) - Math.abs(b.price - refPrice) : 0));
  for (const item of raw) {
    if (deduped.some(e => Math.abs(e.price - item.price) / Math.max(1e-9, item.price) < 0.0015 && e.kind === item.kind)) continue;
    deduped.push({
      groupId: 'decision-levels',
      price: item.price,
      kind: item.kind,
      role: item.role,
      label: item.label,
      source: item.source,
      bias: item.bias,
      distancePct: finite(refPrice) && refPrice > 0 ? round((item.price - refPrice) / refPrice, 5) : null,
    });
    if (deduped.length >= 8) break;
  }
  return deduped;
}

export function evaluateDecision({
  symbol = '',
  interval = '1h',
  bars = [],
  signals = [],
  drawingAudit = null,
  drawings = [],
  setup = null,
  accountConfig = {},
  assetGraph = null,
} = {}) {
  const packets = normalizeSignals(signals);
  const resolvedAudit = drawingAudit || signals?.drawingAudit || packets.find(p => p.pillar === 'technical')?.metrics?.drawingAudit || { count: 0, items: [] };
  const barMetrics = computeBarMetrics(bars);
  const regime = detectRegime(packets, barMetrics);
  const confluence = computeConfluence(packets, regime);
  const resolvedSetup = resolveTradeSetup({
    setup,
    drawings,
    drawingAudit: resolvedAudit,
    packets,
    barMetrics,
    bias: confluence.bias,
  });

  // Add conflict if user's position drawing opposes composite bias
  if (resolvedSetup && confluence.bias !== 'neutral') {
    const setupBias = resolvedSetup.direction === 'long' ? 'bullish' : 'bearish';
    if (setupBias !== confluence.bias) {
      confluence.conflicts.push(`当前${resolvedSetup.direction === 'long' ? '做多' : '做空'}计划与多维综合偏置 (${confluence.bias === 'bullish' ? '偏多' : '偏空'}) 相反`);
    }
  }

  const vetoes = collectRiskVetoes({ packets, setup: resolvedSetup, barMetrics, drawingAudit: resolvedAudit, regime });
  const hardVetoCount = vetoes.filter(v => v.severity === 'hard').length;
  const softVetoCount = vetoes.filter(v => v.severity === 'soft').length;

  const posSettings = {
    ...DEFAULT_POSITION_SETTINGS,
    feeBps: 5,
    slippageBps: 2,
    ...(resolvedSetup?.drawingSettings || {}),
    ...(accountConfig || {}),
  };

  let positionCalc = null;
  let grossRR = null;
  let netRR = null;
  let carryCostR = 0;
  let breakevenWinRate = null;

  if (resolvedSetup) {
    try {
      positionCalc = calculatePosition({
        direction: resolvedSetup.direction,
        entry: resolvedSetup.entry,
        stop: resolvedSetup.stop,
        target: resolvedSetup.target,
        settings: posSettings,
        mark: barMetrics.last?.close ?? null,
      });
      grossRR = positionCalc.grossRatio;
      // Subtract expected funding carry over holding horizon when perp funding rate is known
      const holdingDays = INTERVAL_HOLDING_DAYS[interval] ?? 2.0;
      const d = resolvedSetup.direction === 'long' ? 1 : -1;
      const funding8h = finite(regime.fundingRate8h) ? regime.fundingRate8h : 0;
      const expectedCarryPct = d * funding8h * 3 * holdingDays; // positive = cost paid by trader
      const stopPctFrac = Math.abs(resolvedSetup.entry - resolvedSetup.stop) / resolvedSetup.entry;
      carryCostR = stopPctFrac > 0 ? expectedCarryPct / stopPctFrac : 0;
      netRR = Math.max(0.01, positionCalc.netRatio - Math.max(0, carryCostR));
      breakevenWinRate = 1 / (1 + netRR);
    } catch {
      positionCalc = null;
    }
  }

  const analog = computeHistoricalAnalogBaseline({ barMetrics, setup: resolvedSetup });

  // Conservative bounded Bayes calibration (never hallucinates extreme probabilities!)
  const priorWeight = 12;
  const priorWin = finite(breakevenWinRate) ? clamp(breakevenWinRate, 0.30, 0.55) : 0.45;
  const empiricalMid = analog.n > 0 && finite(analog.pHist)
    ? (analog.wins + priorWeight * priorWin) / (analog.n + priorWeight)
    : priorWin;

  // Bounded confluence tilt: max ±0.08 probability points
  const setupDirSign = resolvedSetup ? (resolvedSetup.direction === 'long' ? 1 : -1) : (confluence.bias === 'bearish' ? -1 : 1);
  const alignedScore = (confluence.netScore / 100) * setupDirSign; // -1 to +1
  const confluenceTilt = clamp(alignedScore * 0.08, -0.08, 0.08);
  const vetoPenalty = hardVetoCount * 0.08 + softVetoCount * 0.025;

  const pCalibrated = clamp(empiricalMid + confluenceTilt - vetoPenalty, 0.05, 0.85);
  const bandHalfWidth = analog.sampleInsufficient
    ? 0.10
    : Math.max(0.04, ((analog.pHigh ?? pCalibrated) - (analog.pLow ?? pCalibrated)) / 2);
  const pLow = clamp(pCalibrated - bandHalfWidth, 0.03, pCalibrated);
  const pHigh = clamp(pCalibrated + bandHalfWidth, pCalibrated, 0.90);

  const expectancyR = finite(netRR) ? pCalibrated * netRR - (1 - pCalibrated) : null;
  const expectancyLowR = finite(netRR) ? pLow * netRR - (1 - pLow) : null;
  const expectancyHighR = finite(netRR) ? pHigh * netRR - (1 - pHigh) : null;

  // Deterministic Decision Grade (A+ / A / B / C / Avoid)
  let grade = 'C';
  let actionLabel = '观望 / 等待更好结构';
  if (!resolvedSetup || !finite(netRR) || hardVetoCount > 0 || netRR < 1.0 || (finite(expectancyR) && expectancyR <= -0.05)) {
    grade = 'Avoid';
    actionLabel = hardVetoCount > 0 ? '回避 · 触发硬风控熔断' : '回避 · 净盈亏比或期望为负';
  } else {
    let score = 0;
    if (expectancyR >= 0.45) score += 40;
    else if (expectancyR >= 0.25) score += 30;
    else if (expectancyR >= 0.10) score += 20;
    else if (expectancyR > 0) score += 10;

    if (netRR >= 2.5) score += 25;
    else if (netRR >= 1.8) score += 18;
    else if (netRR >= 1.3) score += 10;

    if (alignedScore >= 0.35 && confluence.alignmentRatio >= 0.7) score += 25;
    else if (alignedScore >= 0.15 && confluence.alignmentRatio >= 0.5) score += 16;
    else if (alignedScore > 0) score += 8;

    score -= softVetoCount * 10;
    score -= confluence.conflicts.length * 5;

    if (score >= 82 && !analog.sampleInsufficient && expectancyLowR > 0) grade = 'A+';
    else if (score >= 66 && !analog.sampleInsufficient) grade = 'A';
    else if (score >= 48) grade = 'B';
    else if (score >= 28) grade = 'C';
    else grade = 'Avoid';

    // Cap at B when historical sample is insufficient (honest structure-only discipline)
    if (analog.sampleInsufficient && (grade === 'A+' || grade === 'A')) grade = 'B';

    actionLabel = ({
      'A+': '高共识正期望 · 可按计划执行',
      'A': '结构与期望达标 · 可执行',
      'B': analog.sampleInsufficient ? '结构占优 · 样本不足建议轻仓' : '中等优势 · 严格控仓执行',
      'C': '优势微弱 · 建议继续观察',
      'Avoid': '不具备统计优势 · 回避',
    })[grade];
  }

  // Risk-adjusted position sizing (Capped Quarter-Kelly + drawdown/veto haircut)
  const derivMetrics = packets.find(p => p.pillar === 'portfolio_derivatives')?.metrics || {};
  const drawdownPct = derivMetrics.dailyDrawdownPct;
  let haircut = 1.0;
  if (hardVetoCount > 0) haircut = 0;
  else {
    haircut *= Math.pow(0.75, softVetoCount);
    if (analog.sampleInsufficient) haircut *= 0.7;
    if (finite(drawdownPct) && drawdownPct <= -3) haircut *= 0.5;
    haircut = clamp(haircut, 0.2, 1.0);
  }

  const conservativeP = 0.5 * (pCalibrated + pLow);
  const kellyRaw = finite(netRR) && netRR > 0 ? Math.max(0, (conservativeP * netRR - (1 - conservativeP)) / netRR) : 0;
  const maxRiskPct = posSettings.riskMode === 'percent' ? posSettings.riskValue : (posSettings.riskValue / Math.max(1, posSettings.accountSize)) * 100;
  const quarterKellyPct = kellyRaw * 25; // 0.25 * kellyRaw * 100
  const suggestedRiskPct = grade === 'Avoid'
    ? 0
    : round(Math.min(maxRiskPct, Math.max(quarterKellyPct > 0 ? quarterKellyPct : maxRiskPct * 0.35, 0) * haircut), 3);
  const suggestedRiskAmount = round((posSettings.accountSize * suggestedRiskPct) / 100, 2);
  const suggestedQuantity = positionCalc && positionCalc.riskPerUnit > 0 && suggestedRiskAmount > 0
    ? round(suggestedRiskAmount / positionCalc.riskPerUnit, posSettings.quantityPrecision ?? 3)
    : 0;

  const overlayLevels = buildOverlayLevels({ packets, setup: resolvedSetup, refPrice: barMetrics.last?.close ?? null });
  const resolvedGraph = assetGraph || signals?.assetGraph || null;
  const directionScalar = round(confluence.netScore / 100, 3);
  const expectancySummary = {
    grade,
    grossRR: round(grossRR, 3),
    netRR: round(netRR, 3),
    carryCostR: round(carryCostR, 4),
    breakevenWinRate: round(breakevenWinRate, 4),
    winRateBand: [round(pLow, 4), round(pHigh, 4)],
    pLow: round(pLow, 4),
    pHigh: round(pHigh, 4),
    pCalibrated: round(pCalibrated, 4),
    sampleCount: analog.n,
    sampleInsufficient: analog.sampleInsufficient,
    baselineLabel: analog.label,
    expectancyR: round(expectancyR, 4),
    expectancyLowR: round(expectancyLowR, 4),
    expectancyHighR: round(expectancyHighR, 4),
  };
  const catalysts = [
    ...vetoes.map(v => ({ title: v.reason, pillar: v.source || v.category || '风控', severity: v.severity || 'soft', at: v.at || null })),
    ...packets
      .filter(p => p.pillar === 'sentiment_research' || p.pillar === 'ib_research')
      .flatMap(p => (p.evidence || []).slice(0, 2).map(ev => ({ title: ev.title || ev.summary || '', pillar: p.label, severity: 'info', at: ev.at || null })))
      .filter(c => c.title),
  ].slice(0, 8);

  return {
    symbol,
    canonical: resolvedGraph?.canonical || symbol,
    interval,
    asOf: Date.now(),
    assetGraph: resolvedGraph,
    grade,
    direction: directionScalar,
    headline: actionLabel,
    actionLabel,
    summary: `${regime.label} · 活跃维度 ${confluence.activePillars}/${confluence.totalPillars} · ${analog.label}`,
    regime: {
      code: regime.code,
      label: regime.label,
      reasons: regime.reasons,
      atrPct: regime.atrPct,
      adx: regime.adx,
      vix: regime.vix,
      dvol: regime.dvol,
      gexSign: regime.gexSign,
      fundingRate8h: regime.fundingRate8h,
    },
    confluence: { ...confluence, direction: directionScalar },
    conflicts: confluence.conflicts,
    vetoes,
    hardVetoCount,
    softVetoCount,
    setup: resolvedSetup,
    expectancy: expectancySummary,
    suggestedRiskPct,
    metrics: {
      grossRR: round(grossRR, 3),
      netRR: round(netRR, 3),
      carryCostR: round(carryCostR, 4),
      breakevenWinRate: round(breakevenWinRate, 4),
      breakevenWinRatePct: finite(breakevenWinRate) ? round(breakevenWinRate * 100, 1) : null,
      winRateBand: {
        calibrated: round(pCalibrated, 4),
        low: round(pLow, 4),
        high: round(pHigh, 4),
        calibratedPct: round(pCalibrated * 100, 1),
        lowPct: round(pLow * 100, 1),
        highPct: round(pHigh * 100, 1),
        sampleSize: analog.n,
        sampleInsufficient: analog.sampleInsufficient,
        baselineLabel: analog.label,
        empirical: analog,
      },
      expectancyR: round(expectancyR, 4),
      expectancyLowR: round(expectancyLowR, 4),
      expectancyHighR: round(expectancyHighR, 4),
    },
    sizing: {
      accountSize: posSettings.accountSize,
      maxRiskPct: round(maxRiskPct, 3),
      kellyRawPct: round(kellyRaw * 100, 2),
      haircutFactor: round(haircut, 2),
      suggestedRiskPct,
      suggestedRiskAmount,
      suggestedQuantity,
      rationale: grade === 'Avoid'
        ? '当前未通过风控或期望门槛，建议空仓观望 (0% 风险敞口)'
        : `按保守 1/4 Kelly 与风险折扣 (${Math.round(haircut * 100)}%) 约束，单笔风险上限 ${suggestedRiskPct}% (约 $${suggestedRiskAmount})`,
    },
    drawingAudit: resolvedAudit,
    catalysts,
    levels: overlayLevels,
    overlayLevels,
    signals: packets,
    pillars: packets,
  };
}
