# XBYT Super-Analyst Sniper Engine v4.0 + Autonomous Channel Marketer

100% open-source quantitative DEX analytics & marketing feed engine powering **[XBYT.org](https://xbyt.org)** (`TRON` SunSwap V2 & `TON/GRAM` STON.fi) and **[@mytradixbot](https://t.me/mytradixbot)**.

## Architecture (Zero Idle Ticks · Zero Key Exposure)
1. **On-Demand Trading Engine (`.github/workflows/smart-trader.yml`):**
   - Strictly event-driven (`workflow_dispatch` triggered ONLY when a user activates a trading pair).
   - Evaluates Multi-Timeframe OHLCV (`5m + 15m + 1h`), Wilder RSI + Bullish/Bearish Divergence, MACD Histogram Inflection, StochRSI, Bollinger Squeeze, VWAP, Pivot S/R Clusters, Pin-Bar Absorption, Live Swap-Tape Orderflow, and strict AMM Net-Edge economics.
   - Exits cleanly in `< 2s` whenever `0` active pairs remain (zero idle ticks).
   - **Security:** User keys NEVER touch GitHub — all signing runs inside an isolated AES-256-GCM encrypted vault.

2. **Autonomous Channel Marketer + X/Twitter RSS Feed (`.github/workflows/channel-marketer.yml`):**
   - **Telegram (`https://t.me/xbyt_org`):** Publishes Russian live market pulse, new token listing alerts, creator invites, and Sniper v4.0 updates via `@mytradixbot`.
   - **X / Twitter (`https://x.com/xbyt_org`) via `dlvr.it` (100% Free, no paid X API):**
     - English RSS Feed: `https://us-group-hub.github.io/xbyt-sniper-engine/feed-en.xml`
     - Russian RSS Feed: `https://us-group-hub.github.io/xbyt-sniper-engine/feed-ru.xml`
     - Live JSON Signals: `https://us-group-hub.github.io/xbyt-sniper-engine/signals.json`
