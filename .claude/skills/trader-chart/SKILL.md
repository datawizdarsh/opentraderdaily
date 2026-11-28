---
name: trader-chart
description: >-
  Trader Chart. Shared chart data and technical analysis for the Stock
  Analysis tab, TradingBot and Claude. Pulls OHLCV bars from Yahoo (1m to
  1wk, optional pre/post market), computes indicators in plain Python (SMA,
  EMA, session VWAP, Bollinger 20/2, Wilder RSI and ATR, MACD 12/26/9),
  finds support and resistance from clustered swing pivots plus prior-day
  high/low/close and 52-week high/low, and prints a compact snapshot an
  agent can read in one glance. Annotations (levels, markers, notes) and
  written analyses are stored in trader/analysis/ so the chart UI and every
  agent see the same lines. Use when the user or the bot says "chart",
  "technical analysis", "support and resistance", "RSI", "MACD", "VWAP",
  "moving average", "draw a level", "annotate", "mark this on the chart",
  "snapshot", "what does the chart say", or before any buy.
argument-hint: "snapshot SYMBOL | bars SYMBOL --interval 5m | indicators SYMBOL --ind sma20,rsi14,macd | levels SYMBOL | annotate SYMBOL --kind level --price P"
---

# trader-chart

One source of chart truth. The Stock Analysis tab draws what this tool
returns, and TradingBot reads the same numbers, levels and notes, so a line
Claude draws is a line the bot sees on its next cycle.

`${CLAUDE_SKILL_DIR}` below is this skill's folder (where this SKILL.md lives).

## Commands

```bash
python3 "${CLAUDE_SKILL_DIR}/chart.py" snapshot NVDA                       # compact text (<1200 chars) for an agent
python3 "${CLAUDE_SKILL_DIR}/chart.py" snapshot NVDA --json                # same, structured (+ "text")
python3 "${CLAUDE_SKILL_DIR}/chart.py" bars SPY --interval 5m --range 1d --prepost --json
python3 "${CLAUDE_SKILL_DIR}/chart.py" indicators AAPL --interval 1d --range 6mo --ind sma20,sma50,ema9,ema21,vwap,bb20,rsi14,macd,atr14 --json
python3 "${CLAUDE_SKILL_DIR}/chart.py" levels BTC-USD --interval 1d --range 6mo --json
python3 "${CLAUDE_SKILL_DIR}/chart.py" annotate NVDA --kind level --price 160 --text "reclaim = trend change" --color resistance --author tradingbot --json
python3 "${CLAUDE_SKILL_DIR}/chart.py" annotate NVDA --kind marker --price 151.2 --time 2026-11-27T10:05 --text "entry" --author tradingbot
python3 "${CLAUDE_SKILL_DIR}/chart.py" annotations NVDA --json
python3 "${CLAUDE_SKILL_DIR}/chart.py" clear NVDA --id 1a2b3c4d             # one; without --id clears the symbol
python3 "${CLAUDE_SKILL_DIR}/chart.py" save-analysis NVDA --bias bearish --author tradingbot --json --text "ONE line, parts separated by | "
python3 "${CLAUDE_SKILL_DIR}/chart.py" analysis NVDA --json
```

- Intervals: `1m 5m 15m 30m 1h 1d 1wk`. Ranges: `1d 5d 1mo 3mo 6mo 1y 2y 5y`
  (Yahoo limits: 1m up to 5d, 5m-30m up to 1mo, 1h up to 2y). Default range
  per interval: 1m 1d, 5m/15m 5d, 30m/1h 1mo, 1d 6mo, 1wk 2y.
- Every command takes `--json` (one JSON object on stdout). Exit 0 = ok,
  2 = bad input, 1 = data/network/file error (`{"error": "..."}` with `--json`).
- Times are unix seconds; the display time zone is `America/New_York`.
  `--time` also takes ISO (`2026-11-27T10:05`, read as New York time, or with `Z`/offset).

## JSON shapes

- `bars` → `{symbol, interval, range, tz, currency, bars:[{t,o,h,l,c,v}], last:{price, time, session}, prev_close}`;
  `session` is `pre|regular|post|closed|24h` (24h = crypto).
- `indicators` → the bars object plus `series`: `sma20/ema9/rsi14/atr14/vwap: [{t,v}]`,
  `bb20: {upper, mid, lower}`, `macd: {macd, signal, hist}`. Points start where the
  indicator is defined (sma20 at bar 20). `vwap` is intraday only (empty list on 1d/1wk), reset each New York date.
- `levels` → `{symbol, interval, range, last, atr14_daily, levels:[{price, kind, strength, touches}]}`
  sorted high to low; `kind` is `support|resistance|pdh|pdl|pdc|52wh|52wl`.
  Swing levels are 5-bar fractal pivots clustered within 0.5 ATR, top 3 each side,
  ranked by `strength` (each touch weighted 0.5-1.0 by recency). Reference levels have strength 0.
- `annotations` → `{symbol, annotations:[{id, kind, price, time, text, color, author, created}]}`; max 50 per symbol, oldest dropped.
- `analysis` → `{symbol, analyses:[{id, time, text, bias, author}]}`; last 20 kept.

## Indicator definitions

SMA(n) plain mean. EMA(n) alpha = 2/(n+1), seeded by the SMA of the first n
closes. RSI(n) and ATR(n) use Wilder smoothing seeded by an SMA (TR of the first
bar = high-low). MACD = EMA12 - EMA26, signal = EMA9 of MACD, hist = MACD - signal.
Bollinger = SMA20 ± 2 population standard deviations. VWAP = cumulative
typical price × volume / volume, reset each New York date.

## Rule for TradingBot (and Claude on the paper desk)

1. **Before any buy or short, run `snapshot SYMBOL`** and read trend, RSI, MACD,
   ATR% and the nearest support/resistance. Put the stop beyond a real level, not a round number.
2. **Record the analysis** you acted on (or the reason you passed):
   `save-analysis SYMBOL --bias ... --author tradingbot --text "<setup | levels | invalidation>"` (flags first, text last, all on ONE line),
   and draw the levels that matter: `annotate SYMBOL --kind level --price <stop/target/key level> --text "..." --author tradingbot`.
   Mark the entry with `--kind marker`.
3. Keep annotations tidy: `clear SYMBOL --id ID` for lines that no longer matter.

The snapshot is a description, not a signal. The trading-sim gate and the
paper broker's risk rules still decide whether a trade happens.

## Data and files

- Bars: Yahoo chart JSON (query2 then query1, one retry after HTTP 429), cached
  5 s (intraday) / 20 s (daily) in the temp folder (`trader-chart-cache`).
- Store: `trader/analysis/annotations.json` and `trader/analysis/<SYMBOL>.json`
  (atomic writes under a lock file). Override with `TRADER_ANALYSIS_DIR`.
- Offline: `TRADER_CHART_PRICES=<fixture.json>` → `{"SYM": {"1d": [[t,o,h,l,c,v], ...], "meta": {...}}}`.
- Tests: `python3 "${CLAUDE_SKILL_DIR}/test_chart.py"`.
