/**
 * XBYT.org Autonomous Crypto Marketer & Market Analyst for https://t.me/xbyt_org (@xbyt_org)
 * + Static RSS 2.0 & JSON Signal Feed Generator for dlvr.it / Twitter(X) cross-posting.
 *
 * COMPLETELY SEPARATE LOGIC from user trading ticks (runs via channel-marketer.yml):
 *  - Detects brand-new token listings on xbyt.org and announces them immediately (never duplicates).
 *  - Rotates 5 engaging Russian crypto-marketer rubrics powered by LIVE on-chain TRON & TON/GRAM data + Sniper v4.0 TA.
 *  - Persists anti-duplicate state in Cloudflare KV (`marketer_state_v1`) with fallback to docs/signals.json.
 *  - Writes docs/feed.xml (RSS 2.0) + docs/signals.json for dlvr.it -> X/Twitter with zero load on xbyt.org!
 */

import fs from 'node:fs';
import path from 'node:path';
import { fetchXbytCatalog, fetchDeepMarketSnapshot, TRON_XBYT, TON_XBYT } from './market.mjs';
import { analyzeCandles } from './ta.mjs';

const WORKER_URL = String(process.env.XBYT_WORKER_URL || 'https://xbyt-tick.traff.workers.dev/').trim();
const WORKER_SECRET = String(process.env.XBYT_WORKER_SECRET || '').trim();
const BOT_TOKEN = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
const CHANNEL_ID = String(process.env.TELEGRAM_CHANNEL_ID || '@xbyt_org').trim();
const DRY_RUN = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';
const FORCE_RUBRIC = String(process.env.FORCE_RUBRIC || '').trim();
const COOLDOWN_HOURS = Math.max(0, Number(process.env.MARKETER_COOLDOWN_HOURS ?? 5.2));

const DOCS_DIR = path.resolve(process.cwd(), 'docs');
const FEED_EN_XML_PATH = path.join(DOCS_DIR, 'feed-en.xml');
const FEED_RU_XML_PATH = path.join(DOCS_DIR, 'feed-ru.xml');
const FEED_XML_PATH = path.join(DOCS_DIR, 'feed.xml');
const SIGNALS_JSON_PATH = path.join(DOCS_DIR, 'signals.json');

const RUBRIC_ORDER = [
  'market_pulse',
  'creator_launchpad',
  'sniper_bot',
  'ecosystem_tools',
  'xbyt_utility',
];

function escHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escXml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function fmtPx(p) {
  const n = Number(p || 0);
  if (!(n > 0)) return '—';
  if (n >= 1) return '$' + n.toFixed(4);
  if (n >= 0.01) return '$' + n.toFixed(5);
  return '$' + n.toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
}

function fmtUsd(v) {
  const n = Number(v || 0);
  if (n >= 1_000_000) return '$' + (n / 1_000_000).toFixed(2) + 'M';
  if (n >= 1_000) return '$' + (n / 1_000).toFixed(2) + 'K';
  return '$' + n.toFixed(2);
}

function trendLabelRu(tr) {
  if (tr === 'uptrend') return '🟢 Восходящий';
  if (tr === 'downtrend') return '🔴 Коррекция';
  if (tr === 'ranging') return '🟡 Флэт / накопление';
  return '⚪ Нейтральный';
}

function trendLabelEn(tr) {
  if (tr === 'uptrend') return 'Bullish';
  if (tr === 'downtrend') return 'Pullback';
  if (tr === 'ranging') return 'Accumulation';
  return 'Neutral';
}

async function loadState() {
  if (WORKER_SECRET) {
    try {
      const r = await fetch(WORKER_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Worker-Secret': WORKER_SECRET },
        body: JSON.stringify({ action: 'marketer_state', op: 'get' }),
      });
      const j = await r.json().catch(() => null);
      if (j && j.ok && j.state && typeof j.state === 'object') return j.state;
    } catch (_) {}
  }
  try {
    if (fs.existsSync(SIGNALS_JSON_PATH)) {
      const prev = JSON.parse(fs.readFileSync(SIGNALS_JSON_PATH, 'utf8'));
      if (prev && prev.state) return prev.state;
    }
  } catch (_) {}
  return {};
}

async function saveState(state) {
  if (WORKER_SECRET && !DRY_RUN) {
    try {
      await fetch(WORKER_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Worker-Secret': WORKER_SECRET },
        body: JSON.stringify({ action: 'marketer_state', op: 'set', state }),
      });
    } catch (_) {}
  }
}

export function composePost({ rubric, newToken, tronXbyt, tonXbyt, nativeUsd, totalTokens }) {
  const buttons = [
    [
      { text: '📊 Торговать на XBYT', url: 'https://xbyt.org/trade' },
      { text: '🚀 Создать токен', url: 'https://xbyt.org/create_coin' },
    ],
    [
      { text: '🤖 Снайпер-бот @mytradixbot', url: 'https://t.me/mytradixbot' },
    ],
  ];

  if (rubric === 'new_token' && newToken) {
    const ch = String(newToken.chain || 'ton').toUpperCase();
    const pairHint = newToken.chain === 'tron' ? 'USDT / TRX' : 'USDT / GRAM';
    const tradeUrl = newToken.trade_url || `https://xbyt.org/trade?coin=${encodeURIComponent(newToken.contract)}&chain=${newToken.chain}`;
    return {
      rubric: 'new_token',
      title: `Новый токен ${newToken.symbol} (${ch}) на XBYT.org`,
      enTitle: `New On-Chain Listing: ${newToken.symbol} (${ch}) is live on XBYT.org`,
      link: tradeUrl,
      html:
        `🚀 <b>Новый токен в листинге XBYT.org!</b>\n\n` +
        `🪙 <b>${escHtml(newToken.name)} (${escHtml(newToken.symbol)})</b> · Сеть <b>${ch}</b>\n` +
        `💧 Ликвидность: <b>${fmtUsd(newToken.liquidity_usd)}</b> · Цена: <code>${fmtPx(newToken.price_usd)}</code>\n` +
        `🔄 Доступные пары: <b>${pairHint}</b>\n` +
        `📜 Контракт: <code>${escHtml(newToken.contract)}</code>\n\n` +
        `100% On-Chain торговля без кастодиальных депозитов + мониторинг и сигналы уже доступны в @mytradixbot.\n\n` +
        `#XBYT #${escHtml(newToken.symbol)} #${ch} #DeFi`,
      plain: `Новый токен ${newToken.name} (${newToken.symbol}) в сети ${ch} на XBYT.org! Цена ${fmtPx(newToken.price_usd)}, пары ${pairHint}. Торговать: ${tradeUrl}`,
      enTweet: `🚀 New listing on XBYT.org: ${newToken.name} ($${newToken.symbol}) on ${ch}! Spot ${fmtPx(newToken.price_usd)} | Liq ${fmtUsd(newToken.liquidity_usd)} | Pairs: ${pairHint}. 100% non-custodial on-chain DEX. #XBYT #${newToken.symbol} #${ch} #DeFi`,
      reply_markup: {
        inline_keyboard: [
          [{ text: `📊 Торговать ${newToken.symbol}`, url: tradeUrl }],
          [{ text: '🤖 Запустить сигналы @mytradixbot', url: 'https://t.me/mytradixbot' }],
        ],
      },
    };
  }

  if (rubric === 'market_pulse') {
    const trLine = tronXbyt
      ? `🔴 <b>XBYT (TRON · SunSwap):</b> <code>${fmtPx(tronXbyt.mkt.priceUsd)}</code> | TVL ${fmtUsd(tronXbyt.mkt.liquidityUsd)} | RSI ${tronXbyt.ta.rsi14 ?? '—'} · ${trendLabelRu(tronXbyt.ta.trend)}`
      : `🔴 <b>XBYT (TRON):</b> торгуется в парах USDT и TRX`;
    const tnLine = tonXbyt
      ? `💎 <b>XBYT (TON/GRAM · STON.fi):</b> <code>${fmtPx(tonXbyt.mkt.priceUsd)}</code> | TVL ${fmtUsd(tonXbyt.mkt.liquidityUsd)} | RSI ${tonXbyt.ta.rsi14 ?? '—'} · ${trendLabelRu(tonXbyt.ta.trend)}`
      : `💎 <b>XBYT (TON/GRAM):</b> торгуется в парах USDT и GRAM`;
    const enTr = tronXbyt ? `TRON ${fmtPx(tronXbyt.mkt.priceUsd)} (${trendLabelEn(tronXbyt.ta.trend)})` : 'TRON SunSwap';
    const enTn = tonXbyt ? `TON/GRAM ${fmtPx(tonXbyt.mkt.priceUsd)} (${trendLabelEn(tonXbyt.ta.trend)})` : 'TON STON.fi';

    return {
      rubric: 'market_pulse',
      title: `Пульс рынка XBYT (TRON & TON/GRAM) — ${new Date().toISOString().slice(0, 10)}`,
      enTitle: `XBYT Live On-Chain Market Pulse — TRON & TON/GRAM`,
      link: 'https://xbyt.org/trade',
      html:
        `📡 <b>On-Chain пульс рынка XBYT.org</b>\n\n` +
        `${trLine}\n${tnLine}\n\n` +
        `🌐 Базовые активы: <b>TRX</b> ${fmtPx(nativeUsd.trx)} · <b>GRAM/TON</b> ${fmtPx(nativeUsd.ton)}\n` +
        `🪙 Активных on-chain токенов в каталоге: <b>${totalTokens}</b>\n\n` +
        `⚡ На <b>xbyt.org/trade</b> работают прямые свопы и пулы в <b>USDT / TRX</b> (TRON) и <b>USDT / GRAM</b> (TON) с 0% комиссией платформы.\n\n` +
        `#XBYT #TRON #TON #GRAM #DEX`,
      plain: `Пульс рынка XBYT.org: XBYT TRON ${tronXbyt ? fmtPx(tronXbyt.mkt.priceUsd) : ''} · XBYT TON/GRAM ${tonXbyt ? fmtPx(tonXbyt.mkt.priceUsd) : ''}. Свопы USDT/TRX и USDT/GRAM на https://xbyt.org/trade`,
      enTweet: `📡 XBYT On-Chain Pulse: ${enTr} | ${enTn}. Direct non-custodial swaps & LP pools in USDT/TRX (TRON) and USDT/GRAM (TON) with 0% platform fee! #XBYT #TRON #TON #GRAM #DeFi`,
      reply_markup: { inline_keyboard: buttons },
    };
  }

  if (rubric === 'creator_launchpad') {
    return {
      rubric: 'creator_launchpad',
      title: 'Запустите свой токен на TRON или TON/GRAM — XBYT.org',
      enTitle: 'Launch your TRC-20 or TON/GRAM Jetton token in 2 minutes on XBYT.org',
      link: 'https://xbyt.org/create_coin',
      html:
        `🛠️ <b>Создайте свой токен на TRON (TRC-20) или TON/GRAM (Jetton) за 2 минуты</b>\n\n` +
        `Почему проекты выбирают <b>XBYT.org</b>:\n` +
        `• ⚡ <b>0% комиссия платформы на свопы</b> на старте — всё ради роста вашего комьюнити\n` +
        `• 💱 <b>Двойная экономика:</b> торговля и пулы в <b>TRX / USDT</b> и <b>GRAM / USDT</b>\n` +
        `• 🎁 <b>Встроенный Airdrop + рефералка</b> — привлекайте первых держателей автоматически\n` +
        `• 🤖 <b>Мгновенное подключение к @mytradixbot</b> — ваш токен сразу виден в торговом боте\n` +
        `• 🔒 <b>100% On-Chain:</b> вы подписываете деплой со своего кошелька TronLink или Telegram Wallet\n\n` +
        `Запускайте свой токен или добавляйте уже готовый контракт прямо сейчас 👇\n\n` +
        `#XBYT #Launchpad #TRC20 #Jetton #CryptoCreators`,
      plain: `Запустите токен на TRON (TRC-20) или TON/GRAM (Jetton) на XBYT.org: 0% комиссия платформы на свопы, пары USDT/TRX и USDT/GRAM, встроенный Airdrop. https://xbyt.org/create_coin`,
      enTweet: `🛠️ Launching a token on TRON (TRC-20) or TON/GRAM (Jetton)? Ship in 2 min on XBYT.org: 0% platform swap fee, dual USDT/TRX & USDT/GRAM pairs, built-in Airdrop + instant @mytradixbot tracking! #XBYT #TRON #TON #Web3`,
      reply_markup: { inline_keyboard: buttons },
    };
  }

  if (rubric === 'sniper_bot') {
    return {
      rubric: 'sniper_bot',
      title: 'Снайпер-бот @mytradixbot v4.0: ловит тонкие точки входа на TRON и TON',
      enTitle: 'XBYT Sniper Bot v4.0 (@mytradixbot): Precision DEX entries on TRON & TON/GRAM',
      link: 'https://t.me/mytradixbot',
      html:
        `🎯 <b>Обновление @mytradixbot v4.0 — Снайпер тонких точек входа и выхода!</b>\n\n` +
        `Что умеет новый аналитический движок на <b>TRON</b> и <b>TON/GRAM</b>:\n` +
        `• 📐 <b>Мульти-таймфрейм (5m + 15m + 1h):</b> Wilder RSI + <b>бычья/медвежья дивергенция</b>, MACD, StochRSI, VWAP и уровни поддержки/сопротивления\n` +
        `• 🔍 <b>Анализ ленты сделок (Orderflow):</b> отличает выкуп пролива от «падающего ножа»\n` +
        `• 🛡️ <b>Жёсткий Net-Edge фильтр:</b> бот <b>не входит в сделку</b>, если газ + комиссия DEX + price impact съедают прибыль\n` +
        `• 💰 <b>Частичный Take-Profit + ATR Trailing Stop:</b> фиксирует прибыль у сопротивления и держит сильные движения\n` +
        `• 🔐 <b>Режим «Сигналы» работает вообще без приватных ключей!</b>\n\n` +
        `Протестируйте бесплатные сигналы на любой паре в @mytradixbot 👇\n\n` +
        `#XBYT #TradingBot #CryptoSignals #TRON #TON`,
      plain: `Снайпер-бот @mytradixbot v4.0 для TRON и TON/GRAM: RSI-дивергенции, анализ ленты сделок, Net-Edge защита от убытков и бесплатные сигналы без ключей. https://t.me/mytradixbot`,
      enTweet: `🎯 Meet @mytradixbot v4.0 for TRON & TON/GRAM: multi-TF RSI divergence, live swap orderflow, Pivot S/R sniper entries, scaled TP + Net-Edge fee guard. Free zero-key signals mode live now! #XBYT #CryptoBot #DeFi #TON #TRON`,
      reply_markup: {
        inline_keyboard: [
          [{ text: '🤖 Открыть @mytradixbot', url: 'https://t.me/mytradixbot' }],
          [{ text: '📊 DEX XBYT.org', url: 'https://xbyt.org/trade' }],
        ],
      },
    };
  }

  if (rubric === 'ecosystem_tools') {
    return {
      rubric: 'ecosystem_tools',
      title: 'Экосистема XBYT.org: DEX, P2P, Merchant API и Web3-игры 100% On-Chain',
      enTitle: 'XBYT.org Ecosystem: 100% On-Chain DEX, P2P, Merchant API & Web3 Games',
      link: 'https://xbyt.org',
      html:
        `🌐 <b>XBYT.org — не просто обменник, а единая On-Chain крипто-экосистема</b>\n\n` +
        `Всё работает напрямую через блокчейны <b>TRON</b> и <b>TON / GRAM</b>:\n` +
        `1️⃣ <b>DEX Swap & Пулы</b> — мгновенный обмен <code>USDT / TRX</code> и <code>USDT / GRAM</code> через SunSwap V2 и STON.fi\n` +
        `2️⃣ <b>P2P-маркет</b> — прямые сделки между пользователями\n` +
        `3️⃣ <b>Merchant API & WordPress-плагин</b> — приём криптоплатежей на любом сайте с мгновенной проверкой в сети\n` +
        `4️⃣ <b>Web3-игры</b> — создавайте игры на базе своего токена для удержания комьюнити\n\n` +
        `Подключайте TronLink или Telegram Wallet за 1 клик на <b>xbyt.org</b> 👇\n\n` +
        `#XBYT #Web3 #MerchantAPI #P2P #DeFi`,
      plain: `Экосистема XBYT.org: 100% On-Chain DEX (TRON & TON/GRAM), P2P, Merchant API для приёма криптоплатежей и Web3-игры. https://xbyt.org`,
      enTweet: `🌐 XBYT.org is a 100% non-custodial on-chain crypto suite on TRON & TON/GRAM: Dual-quote DEX swaps & pools, P2P marketplace, Merchant Checkout API + WordPress plugin, and token-powered Web3 games. #XBYT #DeFi #Web3 #Payments`,
      reply_markup: { inline_keyboard: buttons },
    };
  }

  return {
    rubric: 'xbyt_utility',
    title: 'Токен XBYT (TRON + TON/GRAM): прозрачность, стейкинг и экономика платформы',
    enTitle: 'XBYT Token (TRON & TON/GRAM): Real-Yield Staking, Burn & Full On-Chain Proof',
    link: 'https://xbyt.org/trade',
    html:
      `💎 <b>Почему держатели выбирают токен XBYT?</b>\n\n` +
      `<b>XBYT</b> — главный утилитарный токен экосистемы сразу в двух сетях:\n` +
      `• 🔴 <b>TRON (TRC-20):</b> <code>${TRON_XBYT}</code>\n` +
      `• 💎 <b>TON / GRAM (Jetton):</b> <code>${TON_XBYT}</code>\n\n` +
      `🔥 <b>Драйверы ценности XBYT:</b>\n` +
      `• Использование для листинга, продвижения проектов и Web3-игр\n` +
      `• Архитектура единых смарт-контрактов экосистемы с дефляционным сжиганием и распределением доли дохода стейкерам XBYT\n` +
      `• 100% проверяемые пулы ликвидности в TronScan, SunSwap, Tonviewer и STON.fi\n\n` +
      `Изучайте графики и ликвидность напрямую на <b>xbyt.org</b> 👇\n\n` +
      `#XBYT #Tokenomics #TRON #TON #GRAM`,
    plain: `Токен XBYT работает в двух сетях: TRON (${TRON_XBYT}) и TON/GRAM (${TON_XBYT}). Проверяемые пулы на SunSwap и STON.fi: https://xbyt.org/trade`,
    enTweet: `💎 $XBYT powers the entire XBYT.org ecosystem across TRON & TON/GRAM: token listing, promotions, Web3 games, deflationary burn & real-yield staking architecture. Verify live pools on SunSwap & STON.fi! #XBYT #TRON #TON #GRAM`,
    reply_markup: { inline_keyboard: buttons },
  };
}

function buildRssXml({ title, description, lang, items }) {
  const nowRfc = new Date().toUTCString();
  const rssItems = items.map((it) =>
    `    <item>\n` +
    `      <title>${escXml(lang === 'en' ? (it.enTitle || it.title) : it.title)}</title>\n` +
    `      <link>${escXml(it.link)}</link>\n` +
    `      <guid isPermaLink="false">${escXml(it.guid)}</guid>\n` +
    `      <pubDate>${escXml(it.pubDate)}</pubDate>\n` +
    `      <description>${escXml(lang === 'en' ? (it.enTweet || it.description) : it.description)}</description>\n` +
    `    </item>`
  ).join('\n');

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<rss version="2.0">\n` +
    `  <channel>\n` +
    `    <title>${escXml(title)}</title>\n` +
    `    <link>https://xbyt.org</link>\n` +
    `    <description>${escXml(description)}</description>\n` +
    `    <language>${lang}</language>\n` +
    `    <lastBuildDate>${nowRfc}</lastBuildDate>\n` +
    `${rssItems}\n` +
    `  </channel>\n` +
    `</rss>\n`
  );
}

function writeFeeds({ post, catalog, tronXbyt, tonXbyt, state }) {
  fs.mkdirSync(DOCS_DIR, { recursive: true });
  const nowIso = new Date().toISOString();
  const nowRfc = new Date().toUTCString();

  let prevItems = [];
  try {
    if (fs.existsSync(SIGNALS_JSON_PATH)) {
      const old = JSON.parse(fs.readFileSync(SIGNALS_JSON_PATH, 'utf8'));
      if (Array.isArray(old.items)) prevItems = old.items;
    }
  } catch (_) {}

  const items = post
    ? [
        {
          guid: `xbyt-${post.rubric}-${Date.now()}`,
          title: post.title,
          enTitle: post.enTitle,
          link: post.link,
          description: post.plain,
          enTweet: post.enTweet,
          rubric: post.rubric,
          pubDate: nowRfc,
          isoDate: nowIso,
        },
        ...prevItems,
      ].slice(0, 20)
    : prevItems.slice(0, 20);

  const signalsPayload = {
    updatedAt: nowIso,
    channel: CHANNEL_ID,
    xAccount: 'https://x.com/xbyt_org',
    dlvrItFeedEn: 'https://us-group-hub.github.io/xbyt-sniper-engine/feed-en.xml',
    nativeUsd: catalog.nativeUsd,
    xbyt: {
      tron: tronXbyt ? { priceUsd: tronXbyt.mkt.priceUsd, liquidityUsd: tronXbyt.mkt.liquidityUsd, rsi14: tronXbyt.ta.rsi14, trend: tronXbyt.ta.trend } : null,
      ton: tonXbyt ? { priceUsd: tonXbyt.mkt.priceUsd, liquidityUsd: tonXbyt.mkt.liquidityUsd, rsi14: tonXbyt.ta.rsi14, trend: tonXbyt.ta.trend } : null,
    },
    tokenCount: catalog.tokens.length,
    state,
    items,
  };
  fs.writeFileSync(SIGNALS_JSON_PATH, JSON.stringify(signalsPayload, null, 2));

  const rssEn = buildRssXml({
    title: 'XBYT.org On-Chain Updates & Market Pulse (EN — for X / dlvr.it)',
    description: 'Live TRON & TON/GRAM DEX listings, market pulse, and Sniper v4.0 updates from XBYT.org',
    lang: 'en',
    items,
  });
  const rssRu = buildRssXml({
    title: 'XBYT.org On-Chain пульс рынка и листинги (RU)',
    description: 'Живые листинги, свопы TRON и TON/GRAM и обновления экосистемы XBYT.org',
    lang: 'ru',
    items,
  });
  fs.writeFileSync(FEED_EN_XML_PATH, rssEn);
  fs.writeFileSync(FEED_XML_PATH, rssEn); // default feed.xml = English for dlvr.it -> x.com/xbyt_org!
  fs.writeFileSync(FEED_RU_XML_PATH, rssRu);
}

async function sendToChannel(post) {
  if (!BOT_TOKEN) throw new Error('TELEGRAM_BOT_TOKEN is not set');
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: CHANNEL_ID,
      text: post.html,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: post.reply_markup,
    }),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !j.ok) {
    throw new Error(`Telegram sendMessage failed (${r.status}): ${JSON.stringify(j)}`);
  }
  return j.result && j.result.message_id;
}

async function main() {
  const catalog = await fetchXbytCatalog();
  const state = await loadState();
  if (!Array.isArray(state.announcedTokens)) {
    // Seed existing core XBYT tokens on first boot so we only fire "New Token" alerts for newly added ones
    state.announcedTokens = catalog.tokens.map((t) => t.contract).filter(Boolean);
  }

  // Enrich XBYT TRON & TON/GRAM with live reserves + Sniper v4.0 TA
  const trTok = catalog.tokens.find((t) => t.chain === 'tron' && t.contract === TRON_XBYT) || catalog.tokens.find((t) => t.chain === 'tron');
  const tnTok = catalog.tokens.find((t) => t.chain === 'ton' && t.contract === TON_XBYT) || catalog.tokens.find((t) => t.chain === 'ton');

  let tronXbyt = null;
  let tonXbyt = null;
  if (trTok) {
    const mkt = await fetchDeepMarketSnapshot(trTok);
    tronXbyt = { mkt, ta: analyzeCandles(mkt.candles, mkt.priceUsd, { htfCandles: mkt.htfCandles, recentTrades: mkt.recentTrades }) };
  }
  if (tnTok) {
    const mkt = await fetchDeepMarketSnapshot(tnTok);
    tonXbyt = { mkt, ta: analyzeCandles(mkt.candles, mkt.priceUsd, { htfCandles: mkt.htfCandles, recentTrades: mkt.recentTrades }) };
  }

  // Check if any brand-new token was listed on xbyt.org
  const known = new Set(state.announcedTokens);
  const freshToken = catalog.tokens.find((t) => t.contract && !known.has(t.contract));

  const hoursSinceLast = state.lastPostAt ? (Date.now() - Number(state.lastPostAt)) / 3_600_000 : 999;
  const shouldPost = Boolean(freshToken) || Boolean(FORCE_RUBRIC) || hoursSinceLast >= COOLDOWN_HOURS;

  if (!shouldPost) {
    console.log(`[MARKETER] Cooldown active (${hoursSinceLast.toFixed(1)}h < ${COOLDOWN_HOURS}h) and no new tokens. Updating feeds only.`);
    writeFeeds({ post: null, catalog, tronXbyt, tonXbyt, state });
    return;
  }

  let rubric = FORCE_RUBRIC;
  let newToken = null;
  if (freshToken && !FORCE_RUBRIC) {
    rubric = 'new_token';
    newToken = freshToken;
  } else if (!rubric || !RUBRIC_ORDER.includes(rubric)) {
    const lastIdx = RUBRIC_ORDER.indexOf(String(state.lastRubric || ''));
    rubric = RUBRIC_ORDER[(lastIdx + 1) % RUBRIC_ORDER.length];
  }

  const post = composePost({
    rubric,
    newToken,
    tronXbyt,
    tonXbyt,
    nativeUsd: catalog.nativeUsd,
    totalTokens: catalog.tokens.length,
  });

  if (DRY_RUN) {
    console.log('[MARKETER DRY_RUN] Would publish to', CHANNEL_ID, 'rubric=', post.rubric);
    console.log('--- POST PREVIEW ---\n' + post.html + '\n--------------------');
    writeFeeds({ post, catalog, tronXbyt, tonXbyt, state });
    return;
  }

  const msgId = await sendToChannel(post);
  console.log(`[MARKETER] Published rubric=${post.rubric} to ${CHANNEL_ID} (message_id=${msgId})`);

  state.lastPostAt = Date.now();
  if (post.rubric !== 'new_token') state.lastRubric = post.rubric;
  if (newToken && newToken.contract) {
    state.announcedTokens = Array.from(new Set([...state.announcedTokens, newToken.contract])).slice(-500);
  }
  state.lastMessageId = msgId;
  await saveState(state);
  writeFeeds({ post, catalog, tronXbyt, tonXbyt, state });
}

// Allow importing composePost for tests without auto-running main()
if (process.argv[1] && process.argv[1].endsWith('marketer.mjs')) {
  main().catch((e) => {
    console.error('[MARKETER FATAL]', String(e && e.message || e));
    process.exit(1);
  });
}
