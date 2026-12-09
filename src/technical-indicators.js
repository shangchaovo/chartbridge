// All series retain the input bar index. null means warmup / missing data, never zero.
function checkPeriod(period) {
  if (!Number.isInteger(period) || period < 1 || period > 10000) {
    throw new RangeError('指标周期必须是 1 至 10000 的整数。');
  }
}

export function wilderRsi(values, period = 14) {
  checkPeriod(period);
  let previous = null, count = 0, gain = 0, loss = 0;
  return values.map(value => {
    if (!Number.isFinite(value)) {
      previous = null; count = 0; gain = 0; loss = 0;
      return null;
    }
    if (previous === null) { previous = value; return null; }
    const change = value - previous;
    previous = value;
    count++;
    if (count <= period) {
      gain += Math.max(change, 0) / period;
      loss += Math.max(-change, 0) / period;
    } else {
      gain = (gain * (period - 1) + Math.max(change, 0)) / period;
      loss = (loss * (period - 1) + Math.max(-change, 0)) / period;
    }
    if (count < period) return null;
    // Match the RSI study / PineTS convention, including an entirely flat seed.
    return loss === 0 ? 100 : gain === 0 ? 0 : 100 - 100 / (1 + gain / loss);
  });
}

// SMA-seeded EMA, shared with the local PineTS engine's initialization convention.
export function ema(values, period) {
  checkPeriod(period);
  let count = 0, sum = 0, average = null;
  const alpha = 2 / (period + 1);
  return values.map(value => {
    if (!Number.isFinite(value)) return null;
    if (average === null) {
      sum += value / period;
      if (++count < period) return null;
      average = sum;
    } else {
      average = alpha * value + (1 - alpha) * average;
    }
    return average;
  });
}

export function macd(values, fast = 12, slow = 26, signal = 9) {
  const fastEma = ema(values, fast), slowEma = ema(values, slow);
  const difference = values.map((_, i) => fastEma[i] === null || slowEma[i] === null ? null : fastEma[i] - slowEma[i]);
  const signalLine = ema(difference, signal);
  return difference.map((dif, i) => ({
    dif, dea: signalLine[i], macd: dif === null || signalLine[i] === null ? null : dif - signalLine[i],
  }));
}

export function sma(values, period) {
  checkPeriod(period);
  let sum = 0, count = 0;
  return values.map((value, i) => {
    if (Number.isFinite(value)) { sum += value; count++; }
    if (i >= period && Number.isFinite(values[i - period])) { sum -= values[i - period]; count--; }
    return count === period ? sum / period : null;
  });
}

export function priceVolumeTrend(bars) {
  let total = 0;
  return bars.map((bar, i) => {
    if (!i) return { pvt: 0 };
    const previous = bars[i - 1].close;
    if (!Number.isFinite(previous) || previous === 0 || !Number.isFinite(bar.close) || !Number.isFinite(bar.volume)) return {};
    total += (bar.close - previous) / previous * bar.volume;
    return { pvt: total };
  });
}

// CR uses the previous high/low midpoint and N-bar sums, not today's ratio.
export function energyRatio(bars, params = [26, 10, 20, 40, 60]) {
  const [period, ...averages] = params;
  const midpoints = bars.map(bar => (bar.high + bar.low) / 2);
  const up = sma(bars.map((bar, i) => i ? Math.max(bar.high - midpoints[i - 1], 0) : null), period);
  const down = sma(bars.map((bar, i) => i ? Math.max(midpoints[i - 1] - bar.low, 0) : null), period);
  const values = up.map((value, i) => value === null || down[i] === null || down[i] <= 0 ? null : value / down[i] * 100);
  const smoothed = averages.map(p => sma(values, p));
  return values.map((value, i) => {
    const result = value === null ? {} : { cr: value };
    averages.forEach((p, j) => {
      // Preserve the existing CR moving-average displacement convention.
      const shifted = smoothed[j][i - Math.ceil(p / 2.5 + 1)];
      if (Number.isFinite(shifted)) result[`ma${j + 1}`] = shifted;
    });
    return result;
  });
}

export function averageTradePrice(bars) {
  let turnover = 0, volume = 0, complete = true;
  return bars.map(bar => {
    // Missing turnover is not a zero-price trade. Never fabricate it from close * volume.
    if (!Number.isFinite(bar.turnover) || bar.turnover < 0 || !Number.isFinite(bar.volume) || bar.volume < 0) complete = false;
    if (!complete) return {};
    turnover += bar.turnover; volume += bar.volume;
    return volume > 0 ? { avp: turnover / volume } : {};
  });
}
