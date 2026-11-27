/**
 * XBYT Super-Analyst Quantitative Technical Analysis Engine (v4.0)
 *
 * Designed to pinpoint precision micro-entry & exit zones ("тонкие места покупки и продажи")
 * on TRON (SunSwap V2) & TON/GRAM (STON.fi / DeDust) DEX pools:
 *  - Wilder's RMA RSI(14) + Bullish & Bearish RSI Divergence detector
 *  - MACD (12, 26, 9) + Histogram inflection detector
 *  - Stochastic RSI (14, 14, 3, 3) micro-turn detector
 *  - Bollinger Bands (20, 2) + Volatility Squeeze & %B
 *  - Session VWAP + Deviation %
 *  - Pivot Support / Resistance clusters (S1/R1) + distance %
 *  - Stop-Hunt / Pin-Bar Lower & Upper Wick Absorption vs Falling-Knife Guard
 *  - Live Swap-Tape Orderflow (buy/sell volume imbalance & whale absorption)
 *  - Multi-Timeframe (MTF) macro regime analysis (1h trend + 5m/15m entry timing)
 */

export function normalizeCandles(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const row of input) {
    if (!row) continue;
    if (typeof row === 'number' && row > 0) {
      out.push({ t: out.length, o: row, h: row, l: row, c: row, v: 0 });
      continue;
    }
    const c = Number(row.c ?? row.close ?? row.price ?? 0);
    if (!(c > 0)) continue;
    const o = Number(row.o ?? row.open ?? c) || c;
    const h = Math.max(Number(row.h ?? row.high ?? c) || c, o, c);
    const l = Math.min(Number(row.l ?? row.low ?? c) || c, o, c);
    const t = Number(row.t ?? row.time ?? 0);
    const v = Math.max(0, Number(row.v ?? row.volume ?? 0) || 0);
    out.push({ t, o, h, l, c, v });
  }
  return out;
}

export function pctChange(from, to) {
  if (!(from > 0) || !(to > 0)) return 0;
  return ((to - from) / from) * 100;
}

export function emaSeries(values, period) {
  if (!Array.isArray(values) || values.length < period || period < 1) return [];
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let e = sum / period;
  const out = new Array(period - 1).fill(null);
  out.push(e);
  for (let i = period; i < values.length; i++) {
    e = values[i] * k + e * (1 - k);
    out.push(e);
  }
  return out;
}

export function ema(values, period) {
  const s = emaSeries(values, period);
  return s.length ? s[s.length - 1] : null;
}

/** True Wilder's RMA-smoothed RSI (not naive SMA). */
export function wilderRsiSeries(closes, period = 14) {
  if (!Array.isArray(closes) || closes.length < period + 1) return [];
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gainSum += d;
    else lossSum -= d;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  const out = new Array(period).fill(null);
  const calc = (ag, al) => {
    if (al === 0 && ag === 0) return 50;
    if (al === 0) return 100;
    const rs = ag / al;
    return 100 - 100 / (1 + rs);
  };
  out.push(calc(avgGain, avgLoss));
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out.push(calc(avgGain, avgLoss));
  }
  return out;
}

export function wilderRsi(closes, period = 14) {
  const s = wilderRsiSeries(closes, period);
  return s.length ? s[s.length - 1] : null;
}

/** True Average True Range (Wilder's RMA) as % of latest close. */
export function trueAtrPct(candles, period = 14) {
  if (!Array.isArray(candles) || candles.length < period + 1) return null;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prevC = candles[i - 1].c;
    const tr = Math.max(cur.h - cur.l, Math.abs(cur.h - prevC), Math.abs(cur.l - prevC));
    trs.push(tr);
  }
  if (trs.length < period) return null;
  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  const lastC = candles[candles.length - 1].c;
  if (!(lastC > 0)) return null;
  return (atr / lastC) * 100;
}

/** MACD (12, 26, 9) with histogram inflection detection (catches turns early). */
export function computeMacd(closes, fast = 12, slow = 26, sigPeriod = 9) {
  if (!Array.isArray(closes) || closes.length < slow + sigPeriod) return null;
  const ef = emaSeries(closes, fast);
  const es = emaSeries(closes, slow);
  const macdVals = [];
  for (let i = 0; i < closes.length; i++) {
    if (ef[i] != null && es[i] != null) macdVals.push(ef[i] - es[i]);
  }
  if (macdVals.length < sigPeriod + 2) return null;
  const sig = emaSeries(macdVals, sigPeriod);
  const n = macdVals.length;
  const line = macdVals[n - 1];
  const signal = sig[n - 1];
  const hist = line - signal;
  const prevHist = macdVals[n - 2] - sig[n - 2];
  const prev2Hist = n >= 3 && sig[n - 3] != null ? (macdVals[n - 3] - sig[n - 3]) : prevHist;

  const bullCross = prevHist <= 0 && hist > 0;
  const bearCross = prevHist >= 0 && hist < 0;
  const histTurningUp = hist > prevHist && prevHist >= prev2Hist * 1.02 && (hist < 0 || bullCross);
  const histFading = hist < prevHist && prevHist <= prev2Hist * 1.02 && (hist > 0 || bearCross);

  return {
    line,
    signal,
    hist,
    prevHist,
    bullCross,
    bearCross,
    histTurningUp,
    histFading,
  };
}

/** Stochastic RSI (14, 14, 3, 3) for micro overbought/oversold crossovers. */
export function computeStochRsi(rsiArr, stochPeriod = 14, kSmooth = 3, dSmooth = 3) {
  if (!Array.isArray(rsiArr)) return null;
  const valid = rsiArr.filter((x) => x != null);
  if (valid.length < stochPeriod + kSmooth + dSmooth) return null;
  const rawK = [];
  for (let i = stochPeriod - 1; i < valid.length; i++) {
    const win = valid.slice(i - stochPeriod + 1, i + 1);
    const lo = Math.min(...win);
    const hi = Math.max(...win);
    rawK.push(hi > lo ? ((valid[i] - lo) / (hi - lo)) * 100 : 50);
  }
  const sma = (arr, p) => {
    const out = [];
    for (let i = p - 1; i < arr.length; i++) {
      let s = 0;
      for (let j = i - p + 1; j <= i; j++) s += arr[j];
      out.push(s / p);
    }
    return out;
  };
  const kLine = sma(rawK, kSmooth);
  const dLine = sma(kLine, dSmooth);
  if (kLine.length < 2 || dLine.length < 2) return null;
  const k = kLine[kLine.length - 1];
  const kPrev = kLine[kLine.length - 2];
  const d = dLine[dLine.length - 1];
  const dPrev = dLine[dLine.length - 2];

  return {
    k: Number(k.toFixed(1)),
    d: Number(d.toFixed(1)),
    bullTurn: k < 28 && k > d && kPrev <= dPrev + 2,
    bearTurn: k > 75 && k < d && kPrev >= dPrev - 2,
    oversold: k <= 20,
    overbought: k >= 82,
  };
}

/** Bollinger Bands (period=20, mult=2) + Volatility Squeeze detection. */
export function bollingerBands(closes, period = 20, mult = 2) {
  if (!Array.isArray(closes) || closes.length < period) return null;
  const calcAt = (endIdx) => {
    const sl = closes.slice(endIdx - period + 1, endIdx + 1);
    const mean = sl.reduce((a, b) => a + b, 0) / period;
    let variance = 0;
    for (const v of sl) variance += (v - mean) * (v - mean);
    const std = Math.sqrt(variance / period);
    const upper = mean + mult * std;
    const lower = mean - mult * std;
    const bw = mean > 0 ? ((upper - lower) / mean) * 100 : 0;
    return { upper, mid: mean, lower, std, bandwidthPct: bw };
  };
  const cur = calcAt(closes.length - 1);
  const last = closes[closes.length - 1];
  const pctB = cur.upper > cur.lower ? (last - cur.lower) / (cur.upper - cur.lower) : 0.5;

  // Compare current bandwidth against recent average to spot a volatility squeeze
  let squeeze = false;
  if (closes.length >= period + 10) {
    let bwSum = 0;
    let cnt = 0;
    for (let i = closes.length - 10; i < closes.length - 1; i++) {
      bwSum += calcAt(i).bandwidthPct;
      cnt++;
    }
    const avgBw = cnt > 0 ? bwSum / cnt : cur.bandwidthPct;
    squeeze = avgBw > 0 && cur.bandwidthPct < avgBw * 0.78;
  }

  return {
    ...cur,
    bandwidthPct: Number(cur.bandwidthPct.toFixed(2)),
    pctB: Number(pctB.toFixed(3)),
    squeeze,
  };
}

/** Session VWAP + deviation % (falls back to equal-weight TWAP if volume=0). */
export function computeVwap(candles, lookback = 36) {
  const sl = candles.slice(-lookback);
  if (sl.length < 3) return null;
  let pv = 0;
  let vol = 0;
  for (const b of sl) {
    const tp = (b.h + b.l + b.c) / 3;
    const w = b.v > 0 ? b.v : 1;
    pv += tp * w;
    vol += w;
  }
  const vwap = vol > 0 ? pv / vol : 0;
  const last = sl[sl.length - 1].c;
  return vwap > 0 ? { vwap, devPct: Number(pctChange(vwap, last).toFixed(2)) } : null;
}

/** Detect Pivot Support (S1) & Resistance (R1) levels from local fractal swings. */
export function detectSupportResistance(candles, lookback = 48) {
  const sl = candles.slice(-lookback);
  if (sl.length < 7) {
    return { support: null, resistance: null, distToSupportPct: null, distToResistancePct: null, touchesS: 0, touchesR: 0 };
  }
  const lastC = sl[sl.length - 1].c;
  const pivotLows = [];
  const pivotHighs = [];

  for (let i = 2; i < sl.length - 2; i++) {
    const lo = sl[i].l;
    const hi = sl[i].h;
    if (lo <= sl[i - 1].l && lo <= sl[i - 2].l && lo <= sl[i + 1].l && lo <= sl[i + 2].l) {
      pivotLows.push(lo);
    }
    if (hi >= sl[i - 1].h && hi >= sl[i - 2].h && hi >= sl[i + 1].h && hi >= sl[i + 2].h) {
      pivotHighs.push(hi);
    }
  }
  if (!pivotLows.length) pivotLows.push(Math.min(...sl.map((x) => x.l)));
  if (!pivotHighs.length) pivotHighs.push(Math.max(...sl.map((x) => x.h)));

  // Pick nearest meaningful support <= price * 1.015 and resistance >= price * 0.985
  const below = pivotLows.filter((v) => v <= lastC * 1.015).sort((a, b) => b - a);
  const above = pivotHighs.filter((v) => v >= lastC * 0.985).sort((a, b) => a - b);
  const support = below.length ? below[0] : Math.min(...pivotLows);
  const resistance = above.length ? above[0] : Math.max(...pivotHighs);

  const touchesS = pivotLows.filter((v) => Math.abs(pctChange(support, v)) <= 1.8).length;
  const touchesR = pivotHighs.filter((v) => Math.abs(pctChange(resistance, v)) <= 1.8).length;
  const distToSupportPct = support > 0 ? Number(pctChange(support, lastC).toFixed(2)) : null;
  const distToResistancePct = resistance > 0 ? Number(pctChange(lastC, resistance).toFixed(2)) : null;

  return { support, resistance, distToSupportPct, distToResistancePct, touchesS, touchesR };
}

/**
 * Bullish & Bearish RSI Divergence detector (one of the highest-accuracy sniper signals).
 * - Bullish: Price makes lower/equal low while RSI makes a noticeably higher low (RSI < 46).
 * - Bearish: Price makes higher/equal high while RSI makes a noticeably lower high (RSI > 60).
 */
export function detectRsiDivergence(candles, rsiArr, lang = 'ru') {
  const en = lang === 'en';
  if (!Array.isArray(candles) || !Array.isArray(rsiArr) || candles.length < 20) {
    return { bullish: false, bearish: false, detail: '' };
  }
  const n = candles.length;
  const start = Math.max(15, n - 32);

  // Collect local pivot lows & highs with valid RSI
  const lows = [];
  const highs = [];
  for (let i = start + 1; i < n - 1; i++) {
    const r = rsiArr[i];
    if (r == null) continue;
    if (candles[i].l <= candles[i - 1].l && candles[i].l <= candles[i + 1].l) {
      lows.push({ i, p: candles[i].l, r });
    }
    if (candles[i].h >= candles[i - 1].h && candles[i].h >= candles[i + 1].h) {
      highs.push({ i, p: candles[i].h, r });
    }
  }
  // Include latest candle as candidate pivot if near extreme
  if (rsiArr[n - 1] != null) {
    const last = candles[n - 1];
    if (last.l <= candles[n - 2].l * 1.003) lows.push({ i: n - 1, p: last.l, r: rsiArr[n - 1] });
    if (last.h >= candles[n - 2].h * 0.997) highs.push({ i: n - 1, p: last.h, r: rsiArr[n - 1] });
  }

  let bullish = false;
  let bearish = false;
  let detail = '';

  if (lows.length >= 2) {
    const b = lows[lows.length - 1];
    // Find an earlier distinct low at least 3 bars before b
    for (let k = lows.length - 2; k >= 0; k--) {
      const a = lows[k];
      if (b.i - a.i < 3) continue;
      if (b.i >= n - 4 && b.p <= a.p * 1.004 && b.r >= a.r + 2.5 && b.r <= 46) {
        bullish = true;
        detail = en
          ? `bullish RSI divergence (${a.r.toFixed(0)}→${b.r.toFixed(0)})`
          : `бычья дивергенция RSI (${a.r.toFixed(0)}→${b.r.toFixed(0)})`;
      }
      break;
    }
  }

  if (highs.length >= 2) {
    const b = highs[highs.length - 1];
    for (let k = highs.length - 2; k >= 0; k--) {
      const a = highs[k];
      if (b.i - a.i < 3) continue;
      if (b.i >= n - 4 && b.p >= a.p * 0.996 && b.r <= a.r - 2.5 && b.r >= 58) {
        bearish = true;
        detail = detail || (en
          ? `bearish RSI divergence (${a.r.toFixed(0)}→${b.r.toFixed(0)})`
          : `медвежья дивергенция RSI (${a.r.toFixed(0)}→${b.r.toFixed(0)})`);
      }
      break;
    }
  }

  return { bullish, bearish, detail };
}

export function swingHigh(candles, lookback = 20) {
  const sl = candles.slice(-lookback);
  if (!sl.length) return null;
  return Math.max(...sl.map((x) => x.h || x.c));
}

export function swingLow(candles, lookback = 20) {
  const sl = candles.slice(-lookback);
  if (!sl.length) return null;
  return Math.min(...sl.map((x) => x.l || x.c));
}

/** Detect a "falling knife" (active panic dump with no buyer absorption yet). */
export function detectFallingKnife(candles, atrPctVal, lang = 'ru') {
  const en = lang === 'en';
  if (!Array.isArray(candles) || candles.length < 4) {
    return { isKnife: false, drop3Pct: 0, reason: '' };
  }
  const recent = candles.slice(-4);
  const startPx = recent[0].c;
  const last = recent[recent.length - 1];
  const prev = recent[recent.length - 2];
  const drop3 = pctChange(startPx, last.c);
  const lastBarChg = pctChange(prev.c, last.c);
  const threshold = -Math.max(4.5, Math.min(18, (Number(atrPctVal) || 1.5) * 2.5));

  let redStreak = 0;
  for (let i = recent.length - 1; i >= 1; i--) {
    if (recent[i].c < recent[i - 1].c) redStreak++;
    else break;
  }

  const barRange = Math.max(last.h - last.l, 1e-18);
  const bodyLow = Math.min(last.o, last.c);
  const lowerWickRatio = (bodyLow - last.l) / barRange;

  const sharpDump = drop3 <= threshold && lastBarChg < -0.35 && lowerWickRatio < 0.38;
  const waterfall = redStreak >= 3 && drop3 <= -3.0 && lastBarChg < -0.6 && lowerWickRatio < 0.40;
  const isKnife = sharpDump || waterfall;
  return {
    isKnife,
    drop3Pct: Number(drop3.toFixed(2)),
    redStreak,
    lowerWickRatio: Number(lowerWickRatio.toFixed(2)),
    reason: isKnife
      ? (en ? `sharp drop ${drop3.toFixed(1)}% with no bounce` : `резкое падение ${drop3.toFixed(1)}% без отскока`)
      : '',
  };
}

/** Detect stabilization, pin-bar absorption (stop-hunt reversal), or upper rejection. */
export function detectBounceConfirmation(candles, rsiArr) {
  if (!Array.isArray(candles) || candles.length < 3) {
    return { confirmed: false, pinBarBull: false, pinBarBear: false, signals: [] };
  }
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const prev2 = candles[candles.length - 3];
  const signals = [];

  if (last.c > prev.c) signals.push('higher_close');
  if (last.c >= last.o && prev.c < prev.o) signals.push('green_reversal');

  const range = Math.max(last.h - last.l, 1e-18);
  const body = Math.abs(last.c - last.o);
  const lowerWick = (Math.min(last.o, last.c) - last.l) / range;
  const upperWick = (last.h - Math.max(last.o, last.c)) / range;

  const pinBarBull = lowerWick >= 0.45 && body / range <= 0.42 && last.c >= prev.c * 0.992;
  const pinBarBear = upperWick >= 0.48 && body / range <= 0.42 && last.c <= prev.c * 1.005;

  if (pinBarBull) signals.push('pin_bar_absorption');
  else if (lowerWick >= 0.38 && last.c >= prev.c * 0.995) signals.push('lower_wick_support');
  if (last.c >= prev.c * 0.999 && prev.c <= prev2.c) signals.push('base_forming');

  if (Array.isArray(rsiArr) && rsiArr.length >= 2) {
    const rNow = rsiArr[rsiArr.length - 1];
    const rPrev = rsiArr[rsiArr.length - 2];
    if (rNow != null && rPrev != null && rNow > rPrev + 0.5 && rNow < 55) {
      signals.push('rsi_hook_up');
    }
  }
  return { confirmed: signals.length > 0, pinBarBull, pinBarBear, signals };
}

/**
 * Analyze live on-chain swap tape [{side:'buy'|'sell', usd:number, t:number}].
 * Detects smart-money accumulation vs active sell-cascade dumps.
 */
export function analyzeOrderflow(recentTrades) {
  if (!Array.isArray(recentTrades) || !recentTrades.length) {
    return { samples: 0, buyVolUsd: 0, sellVolUsd: 0, buyVolRatio: 0.5, netFlowUsd: 0, pressure: 'neutral' };
  }
  const sl = recentTrades.slice(-20);
  let buyVolUsd = 0;
  let sellVolUsd = 0;
  let buyCnt = 0;
  let sellCnt = 0;
  for (const tr of sl) {
    const usd = Math.max(0, Number(tr.usd ?? tr.volumeUsd ?? 0));
    if (tr.side === 'buy') { buyVolUsd += usd; buyCnt++; }
    else if (tr.side === 'sell') { sellVolUsd += usd; sellCnt++; }
  }
  const total = buyVolUsd + sellVolUsd;
  const buyVolRatio = total > 0 ? buyVolUsd / total : (buyCnt + sellCnt > 0 ? buyCnt / (buyCnt + sellCnt) : 0.5);
  const netFlowUsd = buyVolUsd - sellVolUsd;
  let pressure = 'neutral';
  if (sl.length >= 4) {
    if (buyVolRatio >= 0.62) pressure = 'accumulating';
    else if (buyVolRatio <= 0.32) pressure = 'dumping';
  }
  return {
    samples: sl.length,
    buyVolUsd: Number(buyVolUsd.toFixed(2)),
    sellVolUsd: Number(sellVolUsd.toFixed(2)),
    buyVolRatio: Number(buyVolRatio.toFixed(2)),
    netFlowUsd: Number(netFlowUsd.toFixed(2)),
    pressure,
  };
}

/**
 * Full Super-Analyst TA snapshot computed once per token evaluation.
 * Optional `htfCandles` (1h/4h) adds Multi-Timeframe trend context; `recentTrades` adds Orderflow.
 */
export function analyzeCandles(rawCandles, liveSpotPrice = 0, opts = {}) {
  const candles = normalizeCandles(rawCandles);
  if (liveSpotPrice > 0 && candles.length > 0) {
    const last = candles[candles.length - 1];
    if (Math.abs(last.c - liveSpotPrice) / Math.max(last.c, 1e-18) > 1e-9) {
      candles.push({
        t: Date.now(),
        o: last.c,
        h: Math.max(last.c, liveSpotPrice),
        l: Math.min(last.c, liveSpotPrice),
        c: liveSpotPrice,
        v: 0,
      });
    }
  } else if (liveSpotPrice > 0 && candles.length === 0) {
    candles.push({ t: Date.now(), o: liveSpotPrice, h: liveSpotPrice, l: liveSpotPrice, c: liveSpotPrice, v: 0 });
  }

  const closes = candles.map((x) => x.c);
  const price = closes.length ? closes[closes.length - 1] : 0;
  const ema9 = ema(closes, 9);
  const ema21 = ema(closes, 21);
  const ema50 = ema(closes, 50);
  const rsiArr = wilderRsiSeries(closes, 14);
  const rsi14 = rsiArr.length ? rsiArr[rsiArr.length - 1] : null;
  const atrPct = trueAtrPct(candles, 14);
  const bb = bollingerBands(closes, 20, 2);
  const macd = computeMacd(closes, 12, 26, 9);
  const stochRsi = computeStochRsi(rsiArr, 14, 3, 3);
  const vwap = computeVwap(candles, 36);
  const sr = detectSupportResistance(candles, 48);
  const lang = opts && opts.lang === 'en' ? 'en' : 'ru';
  const divergence = detectRsiDivergence(candles, rsiArr, lang);
  const hi20 = swingHigh(candles, 20);
  const lo20 = swingLow(candles, 20);
  const knife = detectFallingKnife(candles, atrPct, lang);
  const bounce = detectBounceConfirmation(candles, rsiArr);
  const orderflow = analyzeOrderflow(opts && opts.recentTrades);

  let trend = 'neutral';
  if (ema9 != null && ema21 != null) {
    const spread = pctChange(ema21, ema9);
    if (spread > 0.35) trend = 'uptrend';
    else if (spread < -0.35) trend = 'downtrend';
    else trend = 'ranging';
  }

  // Higher-timeframe (1h) macro regime if supplied
  let htfTrend = 'neutral';
  let htfRsi = null;
  if (opts && Array.isArray(opts.htfCandles) && opts.htfCandles.length >= 22) {
    const hc = normalizeCandles(opts.htfCandles);
    const hCloses = hc.map((x) => x.c);
    const he9 = ema(hCloses, 9);
    const he21 = ema(hCloses, 21);
    htfRsi = wilderRsi(hCloses, 14);
    if (he9 != null && he21 != null) {
      const hs = pctChange(he21, he9);
      if (hs > 0.4) htfTrend = 'uptrend';
      else if (hs < -0.4) htfTrend = 'downtrend';
      else htfTrend = 'ranging';
    }
  }

  const dipFromHighPct = hi20 ? -pctChange(hi20, price) : 0;
  const bounceFromLowPct = lo20 ? pctChange(lo20, price) : 0;

  return {
    points: candles.length,
    price,
    ema9,
    ema21,
    ema50,
    rsi14: rsi14 != null ? Number(rsi14.toFixed(1)) : null,
    atrPct: atrPct != null ? Number(atrPct.toFixed(2)) : null,
    bb,
    macd,
    stochRsi,
    vwap,
    sr,
    divergence,
    orderflow,
    swingHigh20: hi20,
    swingLow20: lo20,
    dipFromHighPct: Number(dipFromHighPct.toFixed(2)),
    bounceFromLowPct: Number(bounceFromLowPct.toFixed(2)),
    trend,
    htfTrend,
    htfRsi: htfRsi != null ? Number(htfRsi.toFixed(1)) : null,
    knife,
    bounce,
  };
}
