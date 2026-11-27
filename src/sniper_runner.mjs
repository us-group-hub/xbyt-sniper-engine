/**
 * XBYT On-Demand Super-Analyst Sniper Runner (GitHub Actions — smart-trader.yml)
 *
 * Strictly event-driven & zero-idle:
 *  - Woken by Cloudflare Vault (`xbyt-tick`) via workflow_dispatch ONLY when a user clicks "Start pair".
 *  - Checks active pairs every 45 seconds for up to 40 minutes per run.
 *  - THE INSTANT activeCount === 0 (all users stopped), exits cleanly in <2s (ZERO idle ticks!).
 *  - NEVER touches private keys or mnemonics — all signing executes inside Cloudflare's encrypted AES-256-GCM Vault.
 *  - NEVER logs user IDs, wallet addresses, or secrets.
 *  - At end of the 40-min window, self-chains ONLY if activeCount > 0.
 */

import { fetchDeepMarketSnapshot } from './market.mjs';
import { evaluateStrategy } from './strategy.mjs';

const WORKER_URL = String(process.env.XBYT_WORKER_URL || 'https://xbyt-tick.traff.workers.dev/').trim();
const WORKER_SECRET = String(process.env.XBYT_WORKER_SECRET || '').trim();
const GH_TOKEN = String(process.env.GH_DISPATCH_PAT || process.env.GITHUB_TOKEN || '').trim();
const GH_REPO = String(process.env.GITHUB_REPOSITORY || 'us-group-hub/xbyt-sniper-engine').trim();
const WORKFLOW_FILE = 'smart-trader.yml';

const CYCLE_SEC = Math.max(20, Math.min(180, Number(process.env.SNIPER_CYCLE_SEC) || 45));
const MAX_RUNTIME_MIN = Math.max(1, Math.min(50, Number(process.env.SNIPER_RUNTIME_MIN) || 40));
const SINGLE_SHOT = process.env.SNIPER_ONCE === '1';

async function callVault(action, payload = {}) {
  if (!WORKER_SECRET) throw new Error('XBYT_WORKER_SECRET is not set');
  const r = await fetch(WORKER_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Worker-Secret': WORKER_SECRET,
      'User-Agent': 'xbyt-github-sniper/4.0',
    },
    body: JSON.stringify({ action, ...payload }),
  });
  const text = await r.text();
  let j = null;
  try { j = JSON.parse(text); } catch (_) {}
  if (!r.ok || !j) {
    throw new Error(`Vault HTTP ${r.status}: ${text.slice(0, 120)}`);
  }
  return j;
}

async function selfChainNextRun() {
  if (!GH_TOKEN || !GH_REPO) {
    console.log('[CHAIN] Skipping self-dispatch (no GH_DISPATCH_PAT)');
    return false;
  }
  const r = await fetch(`https://api.github.com/repos/${GH_REPO}/actions/workflows/${WORKFLOW_FILE}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${GH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'xbyt-github-sniper/4.0',
    },
    body: JSON.stringify({ ref: 'main', inputs: { trigger_reason: 'active_pair_continuation' } }),
  });
  console.log(`[CHAIN] Self-dispatch status=${r.status}`);
  return r.status === 204 || r.ok;
}

function sleep(ms) {
  return new Promise((res) => setTimeout(res, ms));
}

async function runOneCycle(cycleNum) {
  const snap = await callVault('engine_snapshot', { refresh: cycleNum % 4 === 1 });
  const activeCount = Number(snap.activeCount || 0);
  if (activeCount <= 0 || !Array.isArray(snap.jobs) || !snap.jobs.length) {
    console.log(`[CYCLE #${cycleNum}] activeCount=0 -> No active pairs running. Exiting cleanly (0 idle ticks).`);
    return { activeCount: 0, executed: 0 };
  }

  const tokenMap = new Map((snap.tokens || []).map((t) => [t.id, t]));
  const marketCache = new Map();

  // Fetch deep MTF + Orderflow once per unique active token
  for (const [pid, tok] of tokenMap.entries()) {
    const mkt = await fetchDeepMarketSnapshot(tok);
    marketCache.set(pid, mkt);
  }

  let executed = 0;
  for (const job of snap.jobs) {
    const tok = tokenMap.get(job.pairId);
    const mkt = marketCache.get(job.pairId);
    if (!tok || !mkt || !(mkt.priceUsd > 0)) continue;

    const decision = evaluateStrategy({
      chain: job.chain,
      candles: mkt.candles,
      htfCandles: mkt.htfCandles,
      recentTrades: mkt.recentTrades,
      livePrice: mkt.priceUsd,
      market: mkt,
      position: job.position,
      settings: job.settings,
      risk: job.risk,
      gasOneLegUsd: job.gasOneLegUsd,
      lang: job.lang === 'en' ? 'en' : 'ru',
    });

    const isActionable = ['buy', 'add', 'sell'].includes(decision.action) || Boolean(decision.circuitBreaker);
    const newPeak = job.position.baseQty > 0 && mkt.priceUsd > (Number(job.position.peakPrice) || 0) * 1.002;
    const shouldSyncState = isActionable || newPeak || cycleNum % 3 === 1;

    console.log(
      `[CYCLE #${cycleNum}] ${tok.symbol}/${job.chain.toUpperCase()} (${job.mode}/${job.strategy}) ` +
      `px=$${mkt.priceUsd.toPrecision(5)} rsi=${decision.ta.rsi14 ?? 'n/a'} trend=${decision.ta.trend}/${decision.ta.htfTrend} ` +
      `flow=${decision.ta.orderflow.pressure} -> ${decision.action.toUpperCase()} (${decision.reason.slice(0, 90)})`
    );

    if (shouldSyncState) {
      const compactMarket = {
        priceUsd: mkt.priceUsd,
        reserveUsdt: mkt.reserveUsdt,
        reserveToken: mkt.reserveToken,
        liquidityUsd: mkt.liquidityUsd,
        volume24h: mkt.volume24h,
        pool: mkt.pool,
        decimals: mkt.decimals,
      };
      const execRes = await callVault('engine_execute', {
        userId: job.userId,
        pairId: job.pairId,
        decision,
        market: compactMarket,
      });
      if (execRes && execRes.traded) executed++;
    }
  }

  return { activeCount, executed };
}

async function main() {
  const startedAt = Date.now();
  const maxMs = MAX_RUNTIME_MIN * 60_000;
  console.log(`[XBYT SNIPER v4.0] Starting on-demand engine (cycle=${CYCLE_SEC}s, maxRuntime=${MAX_RUNTIME_MIN}m, singleShot=${SINGLE_SHOT})`);

  let cycle = 0;
  let lastActive = 0;

  while (true) {
    cycle++;
    try {
      const res = await runOneCycle(cycle);
      lastActive = res.activeCount;
      if (lastActive <= 0) {
        return; // Zero active pairs -> terminate immediately!
      }
    } catch (e) {
      console.error(`[CYCLE #${cycle}] Error:`, String(e && e.message || e).slice(0, 180));
    }

    if (SINGLE_SHOT) return;
    if (Date.now() - startedAt + CYCLE_SEC * 1000 >= maxMs) {
      break;
    }
    await sleep(CYCLE_SEC * 1000);
  }

  // Final check before ending window: self-chain ONLY if active pairs remain!
  try {
    const finalSnap = await callVault('engine_snapshot', { refresh: false });
    if (Number(finalSnap.activeCount || 0) > 0) {
      console.log(`[XBYT SNIPER v4.0] ${finalSnap.activeCount} active pair(s) still running -> chaining next session.`);
      await selfChainNextRun();
    } else {
      console.log('[XBYT SNIPER v4.0] All pairs stopped before handoff -> sleeping (0 idle runs).');
    }
  } catch (e) {
    console.error('[HANDOFF] Error:', String(e && e.message || e).slice(0, 140));
  }
}

main().catch((e) => {
  console.error('[FATAL]', String(e && e.message || e));
  process.exit(1);
});
