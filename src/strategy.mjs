/**
 * XBYT Super-Analyst Sniper Strategy Engine v4.0 for TRON (SunSwap V2) & TON/GRAM (STON.fi / DeDust).
 *
 * Precision Entry & Exit ("Тонкие места покупки и продажи"):
 * 1) AMM Net-Edge Breakeven Gate: target TP MUST exceed (2x DEX fees + buy/sell impact + 2x gas% + margin).
 * 2) Multi-Timeframe Confluence: 1h macro regime + 5m/15m entry timing.
 * 3) Precision Bottom Sniper: Bullish RSI Divergence + Pivot Support + Pin-Bar Absorption +
 *    MACD Histogram inflection + StochRSI turn + VWAP discount + Live Swap Orderflow.
 * 4) Precision Top Exit: Scaled Partial TP (50% at resistance / bearish divergence / overbought exhaustion)
 *    + Breakeven Shield + ATR-Adaptive Trailing Take-Profit + Hard Stop-Loss + 30m Cooldown + Daily Circuit Breaker.
 * 5) Full RU / EN localization (`lang: 'ru' | 'en'`).
 */

import { analyzeCandles, pctChange } from './ta.mjs';

export const STRATEGY_DEFAULTS = {
  mode: 'signal',
  strategy: 'smart',      // 'smart' | 'sniper' | 'dca' | 'trend'
  usdtLimit: 20,
  buyDropPct: 2.5,
  sellRisePct: 5.0,
  stopLossPct: 12.0,
  trailingTp: true,
  maxImpactPct: 3.0,      // Hard cap <= 5%
  minNetMarginPct: 0.5,
  slCooldownMs: 30 * 60 * 1000,
  tradeCooldownMs: 60 * 1000,
  maxDailyLossPct: 15.0,
  maxDcaAdds: 2,
};

/**
 * Compute AMM round-trip economics for a candidate buy order.
 */
export function computeTradeEconomics({
  chain,
  orderUsd,
  reserveUsdt,
  dexFeePct = 0.3,
  gasOneLegUsd = 0.5,
  targetTpPct = 5.0,
  maxImpactPct = 3.0,
  minNetMarginPct = 0.5,
  buyImpactOverridePct = null,
  sellImpactOverridePct = null,
  lang = 'ru',
}) {
  const en = lang === 'en';
  const maxImp = Math.max(0.5, Math.min(5.0, Number(maxImpactPct) || 3.0));
  const resU = Math.max(0, Number(reserveUsdt) || 0);
  const rawOrder = Math.max(0, Number(orderUsd) || 0);

  const maxOrderByPoolUsd = resU > 0 ? resU * ((maxImp / 100) / (1 - maxImp / 100)) : 0;
  const effectiveOrderUsd = resU > 0 && maxOrderByPoolUsd > 0
    ? Math.min(rawOrder, maxOrderByPoolUsd)
    : rawOrder;

  const estImpact = (amt) => (resU > 0 && amt > 0 ? (amt / (resU + amt)) * 100 : 100);
  const buyImpactPct = buyImpactOverridePct != null ? Number(buyImpactOverridePct) : estImpact(effectiveOrderUsd);
  const sellImpactPct = sellImpactOverridePct != null ? Number(sellImpactOverridePct) : estImpact(effectiveOrderUsd);

  const feeRoundTripPct = Number(dexFeePct) * 2;
  const gasRoundTripUsd = Math.max(0, Number(gasOneLegUsd) || 0) * 2;
  const gasRoundTripPct = effectiveOrderUsd > 0 ? (gasRoundTripUsd / effectiveOrderUsd) * 100 : 999;

  const totalRoundTripCostPct = feeRoundTripPct + buyImpactPct + sellImpactPct + gasRoundTripPct;
  const minProfitableTpPct = totalRoundTripCostPct + Number(minNetMarginPct || 0.5);
  const expectedNetPct = Number(targetTpPct) - totalRoundTripCostPct;

  const blockers = [];
  if (resU < 20) {
    blockers.push(en
      ? `very thin pool (reserve $${resU.toFixed(1)} < $20)`
      : `очень тонкий пул (резерв $${resU.toFixed(1)} < $20)`);
  }
  if (effectiveOrderUsd < 0.5) {
    blockers.push(en
      ? `pool-safe order $${effectiveOrderUsd.toFixed(2)} < $0.50`
      : `безопасный ордер под пул $${effectiveOrderUsd.toFixed(2)} < $0.50`);
  }
  if (buyImpactPct > maxImp + 0.15) {
    blockers.push(en
      ? `price impact ${buyImpactPct.toFixed(1)}% > max ${maxImp.toFixed(1)}%`
      : `price impact ${buyImpactPct.toFixed(1)}% > макс. ${maxImp.toFixed(1)}%`);
  }
  if (expectedNetPct < Number(minNetMarginPct || 0.5)) {
    const needTp = Math.ceil(minProfitableTpPct * 10) / 10;
    blockers.push(en
      ? `round-trip cost ${totalRoundTripCostPct.toFixed(1)}% (DEX ${feeRoundTripPct.toFixed(1)}% + impact ${(buyImpactPct + sellImpactPct).toFixed(1)}% + gas ${gasRoundTripPct.toFixed(1)}%) ≥ TP target +${Number(targetTpPct).toFixed(1)}% (need TP ≥ +${needTp}%)`
      : `издержки круга ${totalRoundTripCostPct.toFixed(1)}% (DEX ${feeRoundTripPct.toFixed(1)}% + impact ${(buyImpactPct + sellImpactPct).toFixed(1)}% + газ ${gasRoundTripPct.toFixed(1)}%) ≥ цель TP +${Number(targetTpPct).toFixed(1)}% (нужен TP ≥ +${needTp}%)`);
  }

  return {
    chain,
    requestedOrderUsd: Number(rawOrder.toFixed(2)),
    maxOrderByPoolUsd: Number(maxOrderByPoolUsd.toFixed(2)),
    effectiveOrderUsd: Number(effectiveOrderUsd.toFixed(2)),
    reserveUsdt: Number(resU.toFixed(2)),
    buyImpactPct: Number(buyImpactPct.toFixed(2)),
    sellImpactPct: Number(sellImpactPct.toFixed(2)),
    feeRoundTripPct: Number(feeRoundTripPct.toFixed(2)),
    gasOneLegUsd: Number(gasOneLegUsd.toFixed(3)),
    gasRoundTripUsd: Number(gasRoundTripUsd.toFixed(3)),
    gasRoundTripPct: Number(Math.min(999, gasRoundTripPct).toFixed(2)),
    totalRoundTripCostPct: Number(Math.min(999, totalRoundTripCostPct).toFixed(2)),
    minProfitableTpPct: Number(Math.min(999, minProfitableTpPct).toFixed(1)),
    expectedNetPct: Number(expectedNetPct.toFixed(2)),
    viable: blockers.length === 0,
    blockers,
  };
}

/**
 * Main Super-Analyst Sniper decision engine for one (user, token) session.
 */
export function evaluateStrategy({
  chain,
  candles,
  htfCandles = null,
  recentTrades = null,
  livePrice,
  market = {},
  position = {},
  settings = {},
  risk = {},
  gasOneLegUsd = 0.5,
  now = Date.now(),
  lang = 'ru',
}) {
  const L = lang === 'en' ? 'en' : 'ru';
  const en = L === 'en';

  const cfg = {
    mode: settings.mode === 'auto' ? 'auto' : 'signal',
    strategy: ['smart', 'sniper', 'dca', 'trend'].includes(settings.strategy) ? settings.strategy : 'smart',
    usdtLimit: Math.max(1, Number(settings.usdtLimit) || STRATEGY_DEFAULTS.usdtLimit),
    buyDropPct: Math.max(0.5, Math.min(40, Number(settings.buyDropPct) || STRATEGY_DEFAULTS.buyDropPct)),
    sellRisePct: Math.max(0.5, Math.min(200, Number(settings.sellRisePct) || STRATEGY_DEFAULTS.sellRisePct)),
    stopLossPct: Math.max(1.5, Math.min(80, Number(settings.stopLossPct) || STRATEGY_DEFAULTS.stopLossPct)),
    trailingTp: settings.trailingTp !== false,
    maxImpactPct: Math.max(0.5, Math.min(5.0, Number(settings.maxImpactPct) || STRATEGY_DEFAULTS.maxImpactPct)),
    minNetMarginPct: Number(settings.minNetMarginPct ?? STRATEGY_DEFAULTS.minNetMarginPct),
    maxDailyLossPct: Number(settings.maxDailyLossPct ?? STRATEGY_DEFAULTS.maxDailyLossPct),
  };

  const ta = analyzeCandles(candles, livePrice, { htfCandles, recentTrades, lang: L });
  const price = ta.price || Number(livePrice) || 0;
  const qty = Math.max(0, Number(position.baseQty) || 0);
  const avg = Math.max(0, Number(position.avg) || 0);
  const used = Math.max(0, Number(position.usdtUsed) || 0);
  const adds = Math.max(0, Number(position.adds) || 0);
  const partialTaken = Boolean(position.partialTaken);
  const peakPrice = Math.max(Number(position.peakPrice) || 0, qty > 0 ? price : 0);
  const room = Math.max(0, cfg.usdtLimit - used);

  const reserveUsdt = Number(market.reserveUsdt) || (Number(market.liquidityUsd) ? Number(market.liquidityUsd) / 2 : 0);
  const dexFeePct = chain === 'ton' ? 0.32 : 0.30;

  const legFrac = cfg.strategy === 'dca'
    ? (qty <= 0 ? 0.40 : (adds === 0 ? 0.35 : 0.25))
    : (cfg.strategy === 'sniper' ? (qty <= 0 ? 0.55 : 0.45) : (qty <= 0 ? 0.60 : 0.40));
  const desiredOrderUsd = Math.min(room, Math.max(1, cfg.usdtLimit * legFrac));

  const econ = computeTradeEconomics({
    chain,
    orderUsd: desiredOrderUsd,
    reserveUsdt,
    dexFeePct,
    gasOneLegUsd,
    targetTpPct: cfg.sellRisePct,
    maxImpactPct: cfg.maxImpactPct,
    minNetMarginPct: cfg.minNetMarginPct,
    lang: L,
  });

  const baseResult = {
    action: 'wait',
    fraction: 0,
    orderUsd: econ.effectiveOrderUsd,
    confidence: 0,
    reason: '',
    price,
    peakPrice,
    ta: {
      points: ta.points,
      trend: ta.trend,
      htfTrend: ta.htfTrend,
      rsi14: ta.rsi14,
      atrPct: ta.atrPct,
      ema9: ta.ema9,
      ema21: ta.ema21,
      dipFromHighPct: ta.dipFromHighPct,
      isKnife: ta.knife.isKnife,
      bounce: ta.bounce.confirmed,
      pinBarBull: ta.bounce.pinBarBull,
      pinBarBear: ta.bounce.pinBarBear,
      bullDiv: ta.divergence.bullish,
      bearDiv: ta.divergence.bearish,
      macdTurningUp: Boolean(ta.macd && ta.macd.histTurningUp),
      macdFading: Boolean(ta.macd && ta.macd.histFading),
      stochK: ta.stochRsi ? ta.stochRsi.k : null,
      vwapDevPct: ta.vwap ? ta.vwap.devPct : null,
      support: ta.sr.support,
      resistance: ta.sr.resistance,
      distToSupportPct: ta.sr.distToSupportPct,
      distToResistancePct: ta.sr.distToResistancePct,
      bbSqueeze: Boolean(ta.bb && ta.bb.squeeze),
      orderflow: ta.orderflow,
    },
    economics: econ,
  };

  if (!(price > 0)) {
    return { ...baseResult, reason: en ? 'no live pool price' : 'нет актуальной цены пула' };
  }

  // =========================================================================
  // BRANCH A: PRECISION EXIT & OPEN POSITION MANAGEMENT
  // =========================================================================
  if (qty > 0 && avg > 0) {
    const grossPnlPct = pctChange(avg, price);
    const posValueUsd = qty * price;
    const exitImpactPct = reserveUsdt > 0 ? (posValueUsd / (reserveUsdt + posValueUsd)) * 100 : 0;
    const exitGasPct = posValueUsd > 0 ? (gasOneLegUsd / posValueUsd) * 100 : 0;
    const exitCostPct = dexFeePct + exitImpactPct + exitGasPct;
    const netPnlPct = grossPnlPct - exitCostPct;

    // 1) HARD STOP-LOSS (never blocked; splits 50% on very thin pools)
    if (grossPnlPct <= -cfg.stopLossPct) {
      const splitFrac = exitImpactPct > 15 ? 0.5 : 1.0;
      return {
        ...baseResult,
        action: 'sell',
        sellReason: 'stop_loss',
        fraction: splitFrac,
        confidence: 1.0,
        reason: en
          ? `Stop-Loss ${grossPnlPct.toFixed(2)}% ≤ −${cfg.stopLossPct}%${splitFrac < 1 ? ' (50% split)' : ''}`
          : `Стоп-лосс ${grossPnlPct.toFixed(2)}% ≤ −${cfg.stopLossPct}%${splitFrac < 1 ? ' (частями 50%)' : ''}`,
        netPnlPct: Number(netPnlPct.toFixed(2)),
        grossPnlPct: Number(grossPnlPct.toFixed(2)),
      };
    }

    const effectivePnl = cfg.mode === 'auto' ? netPnlPct : grossPnlPct;
    const peakGrossPct = pctChange(avg, peakPrice);
    const peakNetPct = peakGrossPct - exitCostPct;
    const peakEffective = cfg.mode === 'auto' ? peakNetPct : peakGrossPct;

    // Top exhaustion signals ("тонкие места продажи")
    const nearResistance = ta.sr.distToResistancePct != null && ta.sr.distToResistancePct <= 1.3;
    const nearUpperBb = ta.bb != null && ta.bb.pctB >= 0.90;
    const stochOverbought = ta.stochRsi != null && (ta.stochRsi.bearTurn || ta.stochRsi.overbought);
    const rsiHigh = ta.rsi14 != null && ta.rsi14 >= 74;
    const topSignals = [];
    if (ta.divergence.bearish) topSignals.push(en ? 'bearish RSI divergence' : 'медвежья дивергенция RSI');
    if (nearResistance) topSignals.push(en ? 'R1 resistance' : 'сопротивление R1');
    if (ta.bounce.pinBarBear) topSignals.push(en ? 'upper-wick rejection' : 'отбой верхней тенью');
    if (nearUpperBb && rsiHigh) topSignals.push(en ? `overbought RSI ${ta.rsi14}` : `перекупленность RSI ${ta.rsi14}`);
    if (stochOverbought && ta.macd && ta.macd.histFading) topSignals.push(en ? 'StochRSI/MACD reversal' : 'разворот StochRSI/MACD');
    if (ta.orderflow.pressure === 'dumping') {
      const sellShare = Math.round((1 - ta.orderflow.buyVolRatio) * 100);
      topSignals.push(en ? `sell-tape dump (${sellShare}% sell)` : `слив в ленте (${sellShare}% sell)`);
    }

    // 2) TRAILING TAKE-PROFIT or FIXED TAKE-PROFIT (full 100% exit when peak >= TP and pullback triggers)
    if (cfg.trailingTp) {
      if (peakEffective >= cfg.sellRisePct) {
        let trailCallback = Math.max(0.7, Math.min(3.5, (ta.atrPct || 1.5) * 0.62));
        if (topSignals.length >= 1) trailCallback = Math.max(0.45, trailCallback * 0.6);
        const dropFromPeak = -pctChange(peakPrice, price);
        const hardExhaustion = (ta.divergence.bearish || (ta.rsi14 != null && ta.rsi14 >= 78)) && dropFromPeak >= 0.35;
        if (dropFromPeak >= trailCallback || hardExhaustion) {
          return {
            ...baseResult,
            action: 'sell',
            sellReason: 'trailing_tp',
            fraction: 1.0,
            confidence: 0.96,
            reason: en
              ? `Trailing TP: peak +${peakEffective.toFixed(2)}%, pullback −${dropFromPeak.toFixed(2)}%${topSignals.length ? ` (${topSignals[0]})` : ''} · net ${netPnlPct >= 0 ? '+' : ''}${netPnlPct.toFixed(2)}%`
              : `Trailing TP: пик +${peakEffective.toFixed(2)}%, откат −${dropFromPeak.toFixed(2)}%${topSignals.length ? ` (${topSignals[0]})` : ''} · чистыми ${netPnlPct >= 0 ? '+' : ''}${netPnlPct.toFixed(2)}%`,
            netPnlPct: Number(netPnlPct.toFixed(2)),
            grossPnlPct: Number(grossPnlPct.toFixed(2)),
          };
        }
        // Still rising above TP: optionally lock 50% on strong resistance/divergence exhaustion while letting runner trail!
        if (!partialTaken && posValueUsd >= 3.0 && (ta.divergence.bearish || topSignals.length >= 2)) {
          return {
            ...baseResult,
            action: 'sell',
            sellReason: 'partial_sniper_tp',
            fraction: 0.5,
            confidence: 0.92,
            reason: en
              ? `Partial 50% exit at top (+${effectivePnl.toFixed(2)}%): ${topSignals.slice(0, 2).join(' + ')} (rest on Trailing TP)`
              : `Частичная фиксация 50% на хае (+${effectivePnl.toFixed(2)}%): ${topSignals.slice(0, 2).join(' + ')} (остаток под Trailing TP)`,
            netPnlPct: Number(netPnlPct.toFixed(2)),
            grossPnlPct: Number(grossPnlPct.toFixed(2)),
          };
        }
        return {
          ...baseResult,
          action: 'wait',
          reason: en
            ? `Trailing TP active: peak +${peakEffective.toFixed(2)}%, now ${effectivePnl >= 0 ? '+' : ''}${effectivePnl.toFixed(2)}% (exit on −${trailCallback.toFixed(1)}% pullback)`
            : `Trailing TP активен: пик +${peakEffective.toFixed(2)}%, сейчас ${effectivePnl >= 0 ? '+' : ''}${effectivePnl.toFixed(2)}% (выход при откате −${trailCallback.toFixed(1)}%)`,
          netPnlPct: Number(netPnlPct.toFixed(2)),
          grossPnlPct: Number(grossPnlPct.toFixed(2)),
        };
      }
    } else if (effectivePnl >= cfg.sellRisePct) {
      return {
        ...baseResult,
        action: 'sell',
        sellReason: 'take_profit',
        fraction: 1.0,
        confidence: 0.9,
        reason: `Take-Profit: ${effectivePnl >= 0 ? '+' : ''}${effectivePnl.toFixed(2)}% ≥ +${cfg.sellRisePct}%`,
        netPnlPct: Number(netPnlPct.toFixed(2)),
        grossPnlPct: Number(grossPnlPct.toFixed(2)),
      };
    }

    // 3) PRECISION PARTIAL PROFIT-TAKE AT RESISTANCE / TOP EXHAUSTION (before full TP is reached)
    if (
      !partialTaken &&
      posValueUsd >= 3.0 &&
      effectivePnl >= Math.max(1.2, cfg.sellRisePct * 0.65) &&
      (ta.divergence.bearish || topSignals.length >= 2)
    ) {
      return {
        ...baseResult,
        action: 'sell',
        sellReason: 'partial_sniper_tp',
        fraction: 0.5,
        confidence: 0.91,
        reason: en
          ? `Precision 50% partial exit (+${effectivePnl.toFixed(2)}%): ${topSignals.slice(0, 2).join(' + ')}`
          : `Тонкий частичный выход 50% (+${effectivePnl.toFixed(2)}%): ${topSignals.slice(0, 2).join(' + ')}`,
        netPnlPct: Number(netPnlPct.toFixed(2)),
        grossPnlPct: Number(grossPnlPct.toFixed(2)),
      };
    }

    // 3b) BREAKEVEN SHIELD: if trade previously ran >= 75% of target TP (or partial already taken), don't let it turn red!
    if (cfg.trailingTp && (partialTaken || peakEffective >= Math.max(2.5, cfg.sellRisePct * 0.75)) && effectivePnl <= 0.35 && effectivePnl > -1.0 && topSignals.length >= 1) {
      return {
        ...baseResult,
        action: 'sell',
        sellReason: 'breakeven_shield',
        fraction: 1.0,
        confidence: 0.89,
        reason: en
          ? `Breakeven shield: peaked +${peakEffective.toFixed(2)}%, closing at ${effectivePnl >= 0 ? '+' : ''}${effectivePnl.toFixed(2)}% (${topSignals[0]})`
          : `Защита безубытка: был пик +${peakEffective.toFixed(2)}%, закрываем в ${effectivePnl >= 0 ? '+' : ''}${effectivePnl.toFixed(2)}% (${topSignals[0]})`,
        netPnlPct: Number(netPnlPct.toFixed(2)),
        grossPnlPct: Number(grossPnlPct.toFixed(2)),
      };
    }

    // 4) SMART DCA SCALE-IN AT SUPPORT / OVERSOLD BOUNCE
    const maxAdds = cfg.strategy === 'dca' ? 2 : 1;
    const dcaStepPct = Math.max(cfg.buyDropPct, (ta.atrPct || 1.2) * 1.25);
    const farFromStop = Math.abs(grossPnlPct) < cfg.stopLossPct * 0.65;
    const dcaReady = ta.bounce.confirmed || ta.divergence.bullish || (ta.rsi14 != null && ta.rsi14 <= 32);
    if (
      adds < maxAdds &&
      room >= 1.0 &&
      farFromStop &&
      grossPnlPct <= -dcaStepPct &&
      !ta.knife.isKnife &&
      ta.orderflow.pressure !== 'dumping' &&
      dcaReady
    ) {
      if (!econ.viable && cfg.mode === 'auto') {
        return {
          ...baseResult,
          action: 'wait',
          reason: en ? `DCA deferred: ${econ.blockers[0]}` : `DCA отложен: ${econ.blockers[0]}`,
          netPnlPct: Number(netPnlPct.toFixed(2)),
          grossPnlPct: Number(grossPnlPct.toFixed(2)),
        };
      }
      return {
        ...baseResult,
        action: 'add',
        fraction: legFrac,
        orderUsd: econ.effectiveOrderUsd,
        confidence: 0.80,
        reason: en
          ? `Smart DCA #${adds + 1}: ${grossPnlPct.toFixed(2)}% (step −${dcaStepPct.toFixed(1)}%), RSI ${ta.rsi14 ?? 'n/a'}${ta.divergence.bullish ? ' + divergence' : ''}`
          : `Умный DCA #${adds + 1}: ${grossPnlPct.toFixed(2)}% (шаг −${dcaStepPct.toFixed(1)}%), RSI ${ta.rsi14 ?? 'n/a'}${ta.divergence.bullish ? ' + дивергенция' : ''}`,
        netPnlPct: Number(netPnlPct.toFixed(2)),
        grossPnlPct: Number(grossPnlPct.toFixed(2)),
      };
    }

    return {
      ...baseResult,
      action: 'wait',
      reason: en
        ? `Holding position: ${grossPnlPct >= 0 ? '+' : ''}${grossPnlPct.toFixed(2)}% (net ${netPnlPct >= 0 ? '+' : ''}${netPnlPct.toFixed(2)}% · TP +${cfg.sellRisePct}% / SL −${cfg.stopLossPct}%)`
        : `Держим позицию: ${grossPnlPct >= 0 ? '+' : ''}${grossPnlPct.toFixed(2)}% (чист. ${netPnlPct >= 0 ? '+' : ''}${netPnlPct.toFixed(2)}% · TP +${cfg.sellRisePct}% / SL −${cfg.stopLossPct}%)`,
      netPnlPct: Number(netPnlPct.toFixed(2)),
      grossPnlPct: Number(grossPnlPct.toFixed(2)),
    };
  }

  // =========================================================================
  // BRANCH B: NO OPEN POSITION — RISK GATES & PRECISION SNIPER ENTRY
  // =========================================================================

  // 1) Daily Max Loss Circuit Breaker
  const dailyLossUsd = Math.max(0, Number(risk.dailyLossUsd) || 0);
  const maxDailyLossUsd = cfg.usdtLimit * (cfg.maxDailyLossPct / 100);
  if (dailyLossUsd >= maxDailyLossUsd && maxDailyLossUsd > 0) {
    return {
      ...baseResult,
      action: 'wait',
      circuitBreaker: true,
      reason: en
        ? `Paused (daily loss limit): −$${dailyLossUsd.toFixed(2)} ≥ ${cfg.maxDailyLossPct}% limit`
        : `Пауза (лимит дневного убытка): −$${dailyLossUsd.toFixed(2)} ≥ ${cfg.maxDailyLossPct}% лимита`,
    };
  }

  // 2) Post-Stop-Loss Cooldown (30 min) & Trade Cooldown (60s)
  const lastSlAt = Number(risk.lastStopLossAt) || 0;
  if (lastSlAt && now - lastSlAt < STRATEGY_DEFAULTS.slCooldownMs) {
    const leftMin = Math.ceil((STRATEGY_DEFAULTS.slCooldownMs - (now - lastSlAt)) / 60000);
    return {
      ...baseResult,
      action: 'wait',
      reason: en
        ? `Post-stop-loss cooldown (${leftMin} min) — preventing loss streak`
        : `Остывание после стоп-лосса (${leftMin} мин) — защита от серии потерь`,
    };
  }
  const lastTradeAt = Number(risk.lastTradeAt) || 0;
  if (lastTradeAt && now - lastTradeAt < STRATEGY_DEFAULTS.tradeCooldownMs) {
    return { ...baseResult, action: 'wait', reason: en ? 'Short cooldown between trades' : 'Короткая пауза между сделками' };
  }

  // 3) Need enough OHLCV history
  if (ta.points < 5) {
    return {
      ...baseResult,
      action: 'wait',
      reason: en
        ? `Collecting candle history (${ta.points}/5) — blind-entry guard`
        : `Сбор истории свечей (${ta.points}/5) — защита от слепого входа`,
    };
  }

  // 4) Net-Edge & Liquidity Economics Gate
  if (!econ.viable && cfg.mode === 'auto') {
    return {
      ...baseResult,
      action: 'wait',
      reason: en
        ? `Entry blocked (DEX economics): ${econ.blockers[0]}`
        : `Блок входа (экономика DEX): ${econ.blockers[0]}`,
    };
  }

  // 5) Falling Knife Guard
  if (ta.knife.isKnife) {
    return {
      ...baseResult,
      action: 'wait',
      reason: en
        ? `Falling-knife guard: ${ta.knife.reason} — waiting for absorption`
        : `Защита от падающего ножа: ${ta.knife.reason} — ждём откуп`,
    };
  }

  // 6) Active Sell-Cascade Orderflow Veto
  if (ta.orderflow.pressure === 'dumping' && ta.orderflow.samples >= 5 && !ta.bounce.pinBarBull) {
    const buyPct = Math.round(ta.orderflow.buyVolRatio * 100);
    return {
      ...baseResult,
      action: 'wait',
      reason: en
        ? `Sell cascade on tape (buy ${buyPct}%) — waiting for buyer absorption`
        : `Слив в ленте сделок (buy ${buyPct}%) — ждём поглощение продавца`,
    };
  }

  // 7) Don't chase overbought pumps
  if (ta.rsi14 != null && ta.rsi14 >= 66) {
    return {
      ...baseResult,
      action: 'wait',
      reason: en
        ? `Overbought (RSI ${ta.rsi14}) — not chasing pump`
        : `Перекупленность (RSI ${ta.rsi14}) — не догоняем памп`,
    };
  }

  if (room < 0.5) {
    return { ...baseResult, action: 'wait', reason: en ? 'USDT limit reached' : 'Лимит USDT исчерпан' };
  }

  // 8) Precision Sniper Confluence Signals ("Тонкие места покупки")
  const dropFromHigh = ta.dipFromHighPct;
  const nearLowerBb = ta.bb != null && ta.bb.pctB <= 0.20;
  const nearSupport = ta.sr.distToSupportPct != null && ta.sr.distToSupportPct >= -0.6 && ta.sr.distToSupportPct <= 1.6;
  const belowVwap = ta.vwap != null && ta.vwap.devPct <= -0.8;
  const rsiGood = ta.rsi14 == null || ta.rsi14 <= 46;
  const rsiOversold = ta.rsi14 != null && ta.rsi14 <= 34;
  const macdTurn = Boolean(ta.macd && (ta.macd.bullCross || ta.macd.histTurningUp));
  const stochTurn = Boolean(ta.stochRsi && (ta.stochRsi.bullTurn || ta.stochRsi.oversold));
  const buyersIn = ta.orderflow.pressure === 'accumulating';

  if (cfg.strategy === 'trend') {
    if (ta.trend !== 'uptrend' || ta.htfTrend === 'downtrend') {
      return {
        ...baseResult,
        action: 'wait',
        reason: en
          ? `Trend strategy waiting for uptrend (now: ${ta.trend}, 1h: ${ta.htfTrend}, RSI ${ta.rsi14 ?? 'n/a'})`
          : `Тренд-стратегия ждёт аптренд (сейчас: ${ta.trend}, 1h: ${ta.htfTrend}, RSI ${ta.rsi14 ?? 'n/a'})`,
      };
    }
    const nearEma = ta.ema9 != null && price <= ta.ema9 * 1.006;
    if ((dropFromHigh >= cfg.buyDropPct * 0.75 || nearEma || nearSupport) && (ta.bounce.confirmed || macdTurn) && (ta.rsi14 == null || ta.rsi14 <= 56)) {
      return {
        ...baseResult,
        action: 'buy',
        fraction: legFrac,
        orderUsd: econ.effectiveOrderUsd,
        confidence: 0.90,
        reason: en
          ? `Trend-sniper pullback −${dropFromHigh.toFixed(1)}% · EMA9>EMA21${nearSupport ? ' · near support' : ''} · RSI ${ta.rsi14 ?? 'n/a'} · net edge +${econ.expectedNetPct.toFixed(1)}%`
          : `Тренд-снайпер на откате −${dropFromHigh.toFixed(1)}% · EMA9>EMA21${nearSupport ? ' · у поддержки' : ''} · RSI ${ta.rsi14 ?? 'n/a'} · запас +${econ.expectedNetPct.toFixed(1)}%`,
      };
    }
    return {
      ...baseResult,
      action: 'wait',
      reason: en
        ? `Uptrend · waiting for pullback to EMA/support (now −${dropFromHigh.toFixed(2)}%, RSI ${ta.rsi14 ?? 'n/a'})`
        : `Аптренд · ждём откат к EMA/поддержке (сейчас −${dropFromHigh.toFixed(2)}%, RSI ${ta.rsi14 ?? 'n/a'})`,
    };
  }

  if (cfg.strategy === 'dca') {
    if (dropFromHigh >= cfg.buyDropPct && (ta.bounce.confirmed || rsiOversold || ta.divergence.bullish)) {
      return {
        ...baseResult,
        action: 'buy',
        fraction: legFrac,
        orderUsd: econ.effectiveOrderUsd,
        confidence: 0.84,
        reason: en
          ? `DCA entry #1: pullback −${dropFromHigh.toFixed(2)}% · RSI ${ta.rsi14 ?? 'n/a'}${nearSupport ? ' · support' : ''} · cost ${econ.totalRoundTripCostPct.toFixed(1)}%`
          : `DCA вход #1: откат −${dropFromHigh.toFixed(2)}% · RSI ${ta.rsi14 ?? 'n/a'}${nearSupport ? ' · поддержка' : ''} · издержки ${econ.totalRoundTripCostPct.toFixed(1)}%`,
      };
    }
    return {
      ...baseResult,
      action: 'wait',
      reason: en
        ? `DCA waiting for −${cfg.buyDropPct}% pullback with confirmation (now −${dropFromHigh.toFixed(2)}%, RSI ${ta.rsi14 ?? 'n/a'})`
        : `DCA ждёт откат −${cfg.buyDropPct}% с подтверждением (сейчас −${dropFromHigh.toFixed(2)}%, RSI ${ta.rsi14 ?? 'n/a'})`,
    };
  }

  // 'smart' and 'sniper' (Multi-Confluence Quantitative Bottom Catcher)
  let score = 0;
  const reasons = [];

  if (dropFromHigh >= cfg.buyDropPct) {
    score += 2.0;
    reasons.push(en ? `pullback −${dropFromHigh.toFixed(1)}%` : `откат −${dropFromHigh.toFixed(1)}%`);
  }
  if (ta.divergence.bullish) {
    score += 2.5;
    reasons.push(ta.divergence.detail || (en ? 'bullish RSI divergence' : 'бычья дивергенция RSI'));
  }
  if (nearSupport && ta.bounce.pinBarBull) {
    score += 2.5;
    reasons.push(en ? 'support sweep absorption (Pin-Bar)' : 'выкуп прокола у поддержки (Pin-Bar)');
  } else if (nearSupport) {
    score += 1.5;
    reasons.push(en
      ? `near S1 support (${ta.sr.distToSupportPct >= 0 ? '+' : ''}${ta.sr.distToSupportPct}%)`
      : `у поддержки S1 (${ta.sr.distToSupportPct >= 0 ? '+' : ''}${ta.sr.distToSupportPct}%)`);
  } else if (ta.bounce.pinBarBull) {
    score += 1.5;
    reasons.push(en ? 'long lower wick (absorption)' : 'длинная нижняя тень (выкуп)');
  }
  if (rsiOversold) {
    score += 2.0;
    reasons.push(en ? `oversold RSI (${ta.rsi14})` : `RSI перепродан (${ta.rsi14})`);
  } else if (rsiGood) {
    score += 1.0;
    reasons.push(`RSI ${ta.rsi14 ?? 'n/a'}`);
  }
  if (nearLowerBb) {
    score += 1.0;
    reasons.push(ta.bb.squeeze
      ? (en ? 'BB squeeze + lower band' : 'сжатие BB + нижняя граница')
      : (en ? 'lower BB band' : 'нижняя полоса BB'));
  }
  if (macdTurn) {
    score += 1.5;
    reasons.push(en ? 'MACD turning up' : 'разворот MACD вверх');
  }
  if (stochTurn) {
    score += 1.0;
    reasons.push(`StochRSI↑ (${ta.stochRsi.k})`);
  }
  if (belowVwap) {
    score += 1.0;
    reasons.push(en ? `below VWAP (${ta.vwap.devPct}%)` : `ниже VWAP (${ta.vwap.devPct}%)`);
  }
  if (buyersIn) {
    score += 1.5;
    const buyPct = Math.round(ta.orderflow.buyVolRatio * 100);
    reasons.push(en ? `buy inflow (${buyPct}%)` : `приток покупок (${buyPct}%)`);
  }
  if (ta.trend === 'uptrend') {
    score += 1.0;
    reasons.push(en ? 'uptrend' : 'аптренд');
  }
  if (ta.bounce.confirmed && !ta.bounce.pinBarBull) {
    score += 1.0;
    reasons.push(en ? 'bounce confirmed' : 'отскок подтверждён');
  }

  // Higher-timeframe macro downtrend requires stronger sniper proof
  const macroDowntrend = ta.htfTrend === 'downtrend' || ta.trend === 'downtrend';
  const baseMinScore = cfg.strategy === 'sniper' ? 5.0 : 3.5;
  const minScore = macroDowntrend ? baseMinScore + 1.5 : baseMinScore;
  const microTrigger = ta.bounce.confirmed || rsiOversold || ta.divergence.bullish || macdTurn || stochTurn;
  const zoneMet = dropFromHigh >= cfg.buyDropPct || ta.divergence.bullish || (nearSupport && (ta.bounce.pinBarBull || rsiOversold)) || (rsiOversold && nearLowerBb);

  if (zoneMet && score >= minScore && microTrigger) {
    return {
      ...baseResult,
      action: 'buy',
      fraction: legFrac,
      orderUsd: econ.effectiveOrderUsd,
      confidence: Number(Math.min(0.97, 0.58 + score * 0.05).toFixed(2)),
      reason: en
        ? `Sniper entry (${reasons.slice(0, 4).join(', ')}) · net edge +${econ.expectedNetPct.toFixed(1)}%`
        : `Снайпер-вход (${reasons.slice(0, 4).join(', ')}) · запас +${econ.expectedNetPct.toFixed(1)}%`,
    };
  }

  return {
    ...baseResult,
    action: 'wait',
    reason: en
      ? `Scanning precision entry · dip −${dropFromHigh.toFixed(2)}% / −${cfg.buyDropPct}% · RSI ${ta.rsi14 ?? 'n/a'} · trend ${ta.trend} · score ${score.toFixed(1)}/${minScore}`
      : `Поиск тонкого входа · откат −${dropFromHigh.toFixed(2)}% / −${cfg.buyDropPct}% · RSI ${ta.rsi14 ?? 'n/a'} · тренд ${ta.trend} · очки ${score.toFixed(1)}/${minScore}`,
  };
}
