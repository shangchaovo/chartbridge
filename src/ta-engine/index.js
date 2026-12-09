import {
  normalizeClosedBars,
  calcATR,
  calcEMA,
  calcRSI,
  calcMACD,
  calcADX,
  extractSwings,
  calcVolumeProfile,
  formatPriceCompact,
} from './primitives.js';
import { analyzeSMC } from './smc.js';
import { analyzeChan } from './chan.js';
import { analyzeWyckoff } from './wyckoff.js';
import { analyzeWave } from './wave.js';
import { analyzeTrendLevels, synthesizeConfluence } from './trend-confluence.js';
import { auditUserDrawings } from './drawing-audit.js';

const UNIT_MS = {
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

function parseIntervalMs(interval) {
  if (Number.isFinite(interval) && interval > 0) return interval;
  if (typeof interval !== 'string') return undefined;
  const match = /^(\d+)(m|h|d|w)$/i.exec(interval.trim());
  if (!match) return undefined;
  const unit = UNIT_MS[match[2].toLowerCase()];
  return unit ? Number(match[1]) * unit : undefined;
}

function normalizeMethodKey(method) {
  if (method === 'levels') return 'trend';
  return method || 'all';
}

function selectMarks(theories, method) {
  const ordered = [theories.smc, theories.chan, theories.wyckoff, theories.wave, theories.trend].filter(Boolean);
  const allMarks = ordered.flatMap((t) =>
    (t.marks || []).map((m) => ({ ...m, layer: m.layer || t.layer || t.theory }))
  );

  if (!method || method === 'all') {
    return { marks: allMarks, allMarks };
  }

  let selectedSet;
  if (method instanceof Set) {
    selectedSet = new Set([...method].map(normalizeMethodKey));
  } else if (Array.isArray(method)) {
    selectedSet = new Set(method.map(normalizeMethodKey));
  } else {
    selectedSet = new Set([normalizeMethodKey(method)]);
  }

  if (selectedSet.has('all')) {
    return { marks: allMarks, allMarks };
  }

  const filtered = [];
  for (const t of ordered) {
    const tid = normalizeMethodKey(t.theory);
    if (selectedSet.has(tid) || selectedSet.has(t.layer)) {
      for (const m of t.marks || []) {
        filtered.push({ ...m, layer: m.layer || t.layer || t.theory });
      }
    }
  }
  return { marks: filtered, allMarks };
}

/**
 * Unified ChartBridge TA Facade.
 * Combines closed-bar normalization, all 5 institutional TA theories
 * (SMC, Chan, Wyckoff, Elliott Wave, Trend & Key Levels), deterministic Confluence Matrix,
 * User Drawing Audit, and agentStructure-compatible overlay marks.
 */
export function analyzeChart({
  bars = [],
  interval = '',
  symbol = '',
  method = 'all',
  drawings = [],
  precision,
  intervalMs,
  now,
  meta,
  continuous,
  maxBars,
} = {}) {
  const resolvedIntervalMs = Number.isFinite(intervalMs) && intervalMs > 0
    ? intervalMs
    : parseIntervalMs(interval);

  const normOpts = {};
  if (Number.isFinite(now)) normOpts.now = now;
  if (meta) normOpts.meta = meta;
  if (typeof continuous === 'boolean') normOpts.continuous = continuous;
  if (Number.isInteger(maxBars) && maxBars > 0) normOpts.maxBars = maxBars;

  const normalized = normalizeClosedBars(bars, resolvedIntervalMs, normOpts) || {
    closed: [],
    forming: null,
    droppedFuture: 0,
    gapReset: false,
  };
  const closed = Array.isArray(normalized.closed) ? normalized.closed : [];
  const opts = { interval, symbol, precision, intervalMs: resolvedIntervalMs, normalized: true };

  const smc = analyzeSMC(closed, opts);
  const chan = analyzeChan(closed, opts);
  const wyckoff = analyzeWyckoff(closed, opts);
  const wave = analyzeWave(closed, opts);
  const trend = analyzeTrendLevels(closed, opts);

  const theories = { smc, chan, wyckoff, wave, trend };
  const confluence = synthesizeConfluence({ theories, bars: closed, precision });
  const drawingAudit = auditUserDrawings({
    drawings,
    bars: closed,
    structures: { theories, confluence },
    interval,
    precision,
  });

  const { marks, allMarks } = selectMarks(theories, method);
  const activeKey = typeof method === 'string' ? normalizeMethodKey(method) : 'all';
  const activeTheory = activeKey !== 'all' && theories[activeKey] ? theories[activeKey] : null;

  return {
    symbol,
    interval,
    method: activeKey,
    precision: precision ?? null,
    data: {
      closedCount: closed.length,
      forming: normalized.forming ?? null,
      droppedFuture: normalized.droppedFuture ?? 0,
      gapReset: Boolean(normalized.gapReset),
      from: closed[0]?.timestamp ?? null,
      to: closed.at(-1)?.timestamp ?? null,
      lastBar: closed.at(-1) ?? null,
    },
    theories,
    confluence,
    drawingAudit,
    marks,
    allMarks,
    activeTheory,
  };
}

export {
  normalizeClosedBars,
  calcATR,
  calcEMA,
  calcRSI,
  calcMACD,
  calcADX,
  extractSwings,
  calcVolumeProfile,
  formatPriceCompact,
  analyzeSMC,
  analyzeChan,
  analyzeWyckoff,
  analyzeWave,
  analyzeTrendLevels,
  synthesizeConfluence,
  auditUserDrawings,
};
