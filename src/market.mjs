/**
 * Multi-Source Live Market Data, Multi-Timeframe OHLCV & Orderflow Loader (Node 22 native fetch).
 * Reads xbyt.org catalog, direct SunSwap V2 (TRON) & STON.fi / DeDust (TON/GRAM) pool reserves,
 * GeckoTerminal MTF candles (5m + 15m + 1h), and live swap tape trades.
 */

export const XBYT_TOKENS_URL = 'https://xbyt.org/api/bot/tokens.php';
export const TRON_USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
export const TRON_XBYT = 'TPDi5RCC9JTcvhfmjapRUyGi8BMuKAFuJi';
export const TRON_XBYT_POOL = 'TUUPV5nvAAquyVrmk8T2XAAZKiwx265w7z';
export const TON_USDT = 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs';
export const TON_XBYT = 'EQDD34ug_1VvFnsqg0WPRyznwf5l2r-Na10_hsM--0ijEYSs';
export const TON_XBYT_POOL = 'EQAyhoZB5B1OTzCeoQ_5ICEb7jBUS01idD_2Lmm2WuGa5xFf';

async function fetchJson(url, opts = {}, timeoutMs = 9000) {
  const ctrl = new AbortController();
  const tm = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      ...opts,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'xbyt-sniper-engine/4.0',
        ...(opts.headers || {}),
      },
      signal: ctrl.signal,
    });
    const t = await r.text();
    if (!r.ok || !t || (t[0] !== '{' && t[0] !== '[')) return null;
    return JSON.parse(t);
  } catch (_) {
    return null;
  } finally {
    clearTimeout(tm);
  }
}

export async function fetchXbytCatalog() {
  const j = await fetchJson(XBYT_TOKENS_URL + '?ohlcv=1', {}, 10000);
  if (j && j.ok && Array.isArray(j.tokens) && j.tokens.length) {
    return {
      ok: true,
      tokens: j.tokens,
      nativeUsd: {
        ton: Number(j.native_usd && j.native_usd.ton) || 1.6,
        trx: Number(j.native_usd && j.native_usd.trx) || 0.30,
      },
    };
  }
  return { ok: false, tokens: [], nativeUsd: { ton: 1.6, trx: 0.30 } };
}

/** Read live SunSwap V2 reserves directly via TronGrid (visible: true, zero TronWeb dependency). */
export async function fetchTronReserves(pairAddr, tokenDecimals = 6, token0IsUsdtHint = null) {
  if (!pairAddr || !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(pairAddr)) return { ok: false };
  const callView = async (fnSig) => {
    const j = await fetchJson('https://api.trongrid.io/wallet/triggerconstantcontract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        owner_address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
        contract_address: pairAddr,
        function_selector: fnSig,
        parameter: '',
        visible: true,
      }),
    }, 7000);
    return (j && Array.isArray(j.constant_result) && j.constant_result[0]) ? String(j.constant_result[0]) : '';
  };

  const resHex = await callView('getReserves()');
  if (!resHex || resHex.length < 128) return { ok: false };
  const r0 = BigInt('0x' + resHex.slice(0, 64));
  const r1 = BigInt('0x' + resHex.slice(64, 128));
  if (r0 <= 0n || r1 <= 0n) return { ok: false };

  let token0IsUsdt = token0IsUsdtHint;
  if (token0IsUsdt === null) {
    // TRON USDT hex20 = a614f803b6fd780986a42c78ec9c7f77e6ded13c
    const t0Hex = (await callView('token0()')).slice(-40).toLowerCase();
    token0IsUsdt = (t0Hex === 'a614f803b6fd780986a42c78ec9c7f77e6ded13c');
  }
  const rawUsdt = token0IsUsdt ? r0 : r1;
  const rawTok = token0IsUsdt ? r1 : r0;
  const reserveUsdt = Number(rawUsdt) / 1e6;
  const reserveToken = Number(rawTok) / Math.pow(10, tokenDecimals);
  const priceUsd = reserveToken > 0 ? reserveUsdt / reserveToken : 0;
  return {
    ok: priceUsd > 0,
    priceUsd,
    reserveUsdt,
    reserveToken,
    liquidityUsd: reserveUsdt * 2,
    pool: pairAddr,
    decimals: tokenDecimals,
  };
}

/** Read live TON/GRAM pool reserves directly from STON.fi v1/v2. */
export async function fetchTonReserves(tokenAddr, poolAddr = '', tokenDecimals = 9) {
  const url = poolAddr
    ? `https://api.ston.fi/v1/pools/${encodeURIComponent(poolAddr)}`
    : `https://api.ston.fi/v1/pools/by_market/${encodeURIComponent(tokenAddr)}/${encodeURIComponent(TON_USDT)}`;
  const j = await fetchJson(url, {}, 7000);
  const p = j ? (j.pool || (Array.isArray(j.pool_list) && j.pool_list[0]) || j) : null;
  if (p && p.reserve0 && p.reserve1) {
    const r0 = Number(p.reserve0);
    const r1 = Number(p.reserve1);
    const a0 = String(p.token0_address || '');
    const a1 = String(p.token1_address || '');
    let resUsdt = 0;
    let resTok = 0;
    if (a0 === TON_USDT) {
      resUsdt = r0 / 1e6;
      resTok = r1 / Math.pow(10, tokenDecimals);
    } else if (a1 === TON_USDT) {
      resUsdt = r1 / 1e6;
      resTok = r0 / Math.pow(10, tokenDecimals);
    }
    if (resUsdt > 0 && resTok > 0) {
      return {
        ok: true,
        priceUsd: resUsdt / resTok,
        reserveUsdt: resUsdt,
        reserveToken: resTok,
        liquidityUsd: Number(p.lp_total_supply_usd || resUsdt * 2),
        pool: String(p.address || poolAddr),
        decimals: tokenDecimals,
      };
    }
  }
  return { ok: false };
}

/** Fetch live GeckoTerminal MTF candles (5m + 15m + 1h) + live swap-tape trades in parallel. */
export async function fetchDeepMarketSnapshot(tokenObj) {
  const chain = String(tokenObj.chain || 'ton').toLowerCase();
  const contract = String(tokenObj.contract || tokenObj.address || '');
  const pool = String(tokenObj.pool || '');
  const decimals = Number(tokenObj.decimals ?? (chain === 'ton' ? 9 : 6));
  const net = chain === 'ton' ? 'ton' : 'tron';

  const spotRes = chain === 'tron'
    ? await fetchTronReserves(pool, decimals)
    : await fetchTonReserves(contract, pool, decimals);

  const priceUsd = (spotRes.ok ? spotRes.priceUsd : 0) || Number(tokenObj.price_usd || 0);
  const reserveUsdt = (spotRes.ok ? spotRes.reserveUsdt : 0) || Number(tokenObj.reserve_usdt || 0);
  const reserveToken = (spotRes.ok ? spotRes.reserveToken : 0) || Number(tokenObj.reserve_token || 0);
  const liquidityUsd = (spotRes.ok ? spotRes.liquidityUsd : 0) || Number(tokenObj.liquidity_usd || 0);
  const poolAddr = (spotRes.ok && spotRes.pool) || pool;

  const parseOhlcv = (j) => {
    const list = (j && j.data && j.data.attributes && j.data.attributes.ohlcv_list) || [];
    const out = [];
    for (const row of list) {
      if (!Array.isArray(row) || row.length < 6) continue;
      const t = Number(row[0]) * 1000;
      const o = Number(row[1]);
      const h = Number(row[2]);
      const l = Number(row[3]);
      const c = Number(row[4]);
      const v = Number(row[5]) || 0;
      if (t > 0 && c > 0) out.push({ t, o, h, l, c, v });
    }
    out.sort((a, b) => a.t - b.t);
    return out;
  };

  let ltf = Array.isArray(tokenObj.ohlcv) ? tokenObj.ohlcv.slice() : [];
  let htf = [];
  let recentTrades = [];

  if (poolAddr) {
    const [r5, r15, r1h, rTr] = await Promise.all([
      fetchJson(`https://api.geckoterminal.com/api/v2/networks/${net}/pools/${encodeURIComponent(poolAddr)}/ohlcv/minute?aggregate=5&limit=90&currency=usd`),
      fetchJson(`https://api.geckoterminal.com/api/v2/networks/${net}/pools/${encodeURIComponent(poolAddr)}/ohlcv/minute?aggregate=15&limit=90&currency=usd`),
      fetchJson(`https://api.geckoterminal.com/api/v2/networks/${net}/pools/${encodeURIComponent(poolAddr)}/ohlcv/hour?aggregate=1&limit=72&currency=usd`),
      fetchJson(`https://api.geckoterminal.com/api/v2/networks/${net}/pools/${encodeURIComponent(poolAddr)}/trades`),
    ]);
    const c5 = parseOhlcv(r5);
    const c15 = parseOhlcv(r15);
    const c1h = parseOhlcv(r1h);
    if (c5.length >= 24) ltf = c5;
    else if (c15.length >= 16) ltf = c15;
    else if (c1h.length > ltf.length) ltf = c1h;
    if (c1h.length >= 22) htf = c1h;

    const trRows = (rTr && Array.isArray(rTr.data)) ? rTr.data : [];
    for (const r of trRows) {
      const a = r && r.attributes;
      if (!a) continue;
      const kind = String(a.kind || '').toLowerCase();
      if (kind !== 'buy' && kind !== 'sell') continue;
      recentTrades.push({
        side: kind,
        usd: Number(a.volume_in_usd || 0) || 0,
        t: a.block_timestamp ? Date.parse(a.block_timestamp) : Date.now(),
      });
    }
    recentTrades.sort((a, b) => a.t - b.t);
    recentTrades = recentTrades.slice(-30);
  }

  // Merge live spot price into latest candle
  if (priceUsd > 0) {
    const now = Date.now();
    if (ltf.length) {
      const last = ltf[ltf.length - 1];
      if (now - last.t < 300_000) {
        last.c = priceUsd;
        if (priceUsd > last.h) last.h = priceUsd;
        if (priceUsd < last.l) last.l = priceUsd;
      } else {
        ltf.push({ t: now, o: last.c, h: Math.max(last.c, priceUsd), l: Math.min(last.c, priceUsd), c: priceUsd, v: 0 });
      }
    } else {
      ltf.push({ t: now, o: priceUsd, h: priceUsd, l: priceUsd, c: priceUsd, v: 0 });
    }
  }

  return {
    priceUsd,
    reserveUsdt,
    reserveToken,
    liquidityUsd,
    volume24h: Number(tokenObj.volume_24h || 0),
    pool: poolAddr,
    decimals,
    candles: ltf.slice(-100),
    htfCandles: htf.slice(-72),
    recentTrades,
  };
}
