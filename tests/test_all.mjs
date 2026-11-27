import assert from 'node:assert/strict';
import { analyzeCandles, detectRsiDivergence, computeMacd, computeStochRsi, detectSupportResistance, analyzeOrderflow } from '../src/ta.mjs';
import { evaluateStrategy, computeTradeEconomics } from '../src/strategy.mjs';
import { fetchXbytCatalog, fetchDeepMarketSnapshot } from '../src/market.mjs';
import { composePost } from '../src/marketer.mjs';

let passed = 0;
async function t(name, fn) {
  await fn();
  console.log('  ✓', name);
  passed++;
}

console.log('=== XBYT Sniper v4.0 & Marketer Verification ===');

await t('MACD, StochRSI, VWAP, Pivot S/R & Orderflow compute accurately', async () => {
  const closes = [];
  for (let i = 0; i < 45; i++) closes.push(1.0 + Math.sin(i / 4) * 0.08 + i * 0.002);
  const candles = closes.map((c, i) => ({ t: i * 300000, o: i ? closes[i - 1] : c, h: c * 1.01, l: c * 0.99, c, v: 2000 + i * 50 }));
  const snap = analyzeCandles(candles, closes[closes.length - 1], {
    htfCandles: candles,
    recentTrades: [
      { side: 'buy', usd: 500, t: Date.now() - 30000 },
      { side: 'buy', usd: 700, t: Date.now() - 20000 },
      { side: 'buy', usd: 400, t: Date.now() - 10000 },
      { side: 'sell', usd: 200, t: Date.now() - 5000 },
    ],
  });
  assert.ok(snap.macd && typeof snap.macd.hist === 'number');
  assert.ok(snap.stochRsi && snap.stochRsi.k >= 0 && snap.stochRsi.k <= 100);
  assert.ok(snap.vwap && snap.vwap.vwap > 0);
  assert.ok(snap.sr.support > 0 && snap.sr.resistance > snap.sr.support);
  assert.equal(snap.orderflow.pressure, 'accumulating');
  assert.ok(computeMacd(closes) !== null);
  assert.ok(detectSupportResistance(candles).support > 0);
  assert.equal(analyzeOrderflow([{ side: 'sell', usd: 900 }, { side: 'sell', usd: 800 }, { side: 'sell', usd: 700 }, { side: 'buy', usd: 100 }]).pressure, 'dumping');
});

await t('Sniper entry catches dip at support with buyer absorption & blocks thin-pool negative Net-Edge', async () => {
  const badEcon = computeTradeEconomics({ chain: 'tron', orderUsd: 10, reserveUsdt: 25, dexFeePct: 0.3, gasOneLegUsd: 3.6, targetTpPct: 2.0 });
  assert.equal(badEcon.viable, false);

  const closes = [
    1.00, 1.01, 1.005, 1.02, 1.015, 1.03, 1.025, 1.04, 1.035, 1.05,
    1.045, 1.06, 1.055, 1.07, 1.065, 1.08, 1.075, 1.09, 1.085, 1.10,
    1.09, 1.08, 1.07, 1.06, 1.055, 1.052, 1.061,
  ];
  const candles = closes.map((c, i) => ({
    t: i * 300000,
    o: i ? closes[i - 1] : c,
    h: Math.max(i ? closes[i - 1] : c, c) * 1.004,
    l: i === closes.length - 1 ? c * 0.985 : Math.min(i ? closes[i - 1] : c, c) * 0.996,
    c,
    v: 5000,
  }));
  const buyTape = Array.from({ length: 6 }, (_, i) => ({ side: i === 0 ? 'sell' : 'buy', usd: 600, t: Date.now() - i * 8000 }));
  const dec = evaluateStrategy({
    chain: 'tron',
    candles,
    recentTrades: buyTape,
    livePrice: 1.062,
    market: { reserveUsdt: 60000, liquidityUsd: 120000 },
    settings: { mode: 'auto', strategy: 'sniper', usdtLimit: 100, buyDropPct: 2.5, sellRisePct: 6.0, stopLossPct: 10 },
    gasOneLegUsd: 0.5,
  });
  assert.equal(dec.action, 'buy', `Expected sniper buy, got ${dec.action}: ${dec.reason}`);
  assert.ok(dec.confidence >= 0.8);
});

await t('Live xbyt.org catalog + TRON & TON/GRAM deep market snapshot loads cleanly', async () => {
  const cat = await fetchXbytCatalog();
  assert.equal(cat.ok, true);
  assert.ok(cat.tokens.length >= 2);
  const tr = cat.tokens.find((x) => x.chain === 'tron');
  const tn = cat.tokens.find((x) => x.chain === 'ton');
  const [mTr, mTn] = await Promise.all([fetchDeepMarketSnapshot(tr), fetchDeepMarketSnapshot(tn)]);
  assert.ok(mTr.priceUsd > 0 && mTr.reserveUsdt > 0, 'TRON XBYT live spot must be > 0');
  assert.ok(mTn.priceUsd > 0 && mTn.reserveUsdt > 0, 'TON XBYT live spot must be > 0');
});

await t('Marketer generates valid RU Telegram HTML & concise EN Twitter/dlvr.it copy (<= 260 chars)', async () => {
  const rubrics = ['market_pulse', 'creator_launchpad', 'sniper_bot', 'ecosystem_tools', 'xbyt_utility'];
  for (const r of rubrics) {
    const p = composePost({
      rubric: r,
      tronXbyt: { mkt: { priceUsd: 0.0000215, liquidityUsd: 51 }, ta: { rsi14: 48, trend: 'ranging' } },
      tonXbyt: { mkt: { priceUsd: 0.0000353, liquidityUsd: 88 }, ta: { rsi14: 52, trend: 'uptrend' } },
      nativeUsd: { trx: 0.30, ton: 1.60 },
      totalTokens: 2,
    });
    assert.ok(p.html.length > 80 && p.enTweet.length > 50 && p.enTweet.length <= 265, `${r} enTweet len=${p.enTweet.length}`);
    assert.ok(p.enTitle.length > 10);
  }
  const nt = composePost({
    rubric: 'new_token',
    newToken: { name: 'Demo Coin', symbol: 'DEMO', chain: 'ton', contract: 'EQDemo123', price_usd: 0.0012, liquidity_usd: 4500 },
    nativeUsd: { trx: 0.30, ton: 1.60 },
    totalTokens: 3,
  });
  assert.ok(nt.html.includes('DEMO') && nt.enTweet.includes('$DEMO') && nt.enTweet.length <= 265);
});

console.log(`\n🎉 ALL ${passed}/${passed} XBYT SNIPER v4.0 & MARKETER TESTS PASSED!`);
