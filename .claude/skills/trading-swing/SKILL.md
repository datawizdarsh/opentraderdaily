---
name: trading-swing
description: >-
  Swing Trading Pack. Expert multi-day (2-15 session) long-only rules for US
  stocks and ETFs on the $500 paper account: market regime filter, daily
  setups from trader-scanner (20-day breakout, bull flag, 20-day average
  reclaim, oversold bounce) with exact entry, stop and target rules, ATR
  and structure stops kept far inside the 15% cap because of overnight gaps,
  earnings avoidance, trailing stops, time stops, the trading-sim gate and
  sizing. Use when the user or TradingBot says "swing trade", "hold for a
  few days", "multi-day", "breakout on the daily", "bull flag", "pullback
  buy", "oversold bounce", "position trade", "what to hold overnight", or
  when a setup needs more than one session to work.
---

# trading-swing

Long positions held 2-15 sessions. Always follow `trading-playbook`
(sequence, sizing, limits, daily quota). Not financial advice.
Deeper notes: `reference.md`.

## Commands (project root)

The variables (P, S, SC...) are shorthand: each command runs in a fresh shell, so type the full path, e.g. `python3 .claude/skills/trader-paper/paper.py status --json`.

```bash
SC=".claude/skills/trader-scanner/scan.py"; NW=".claude/skills/trader-news/news.py"
AN=".claude/skills/trader-analyst/facts.py"; EX=".claude/skills/trader-exit/exit.py"
P=".claude/skills/trader-paper/paper.py";  S=".claude/skills/trading-sim/sim.py"
# focused daily scan (fast; full universe takes minutes):
python3 $SC daily --symbols SPY,QQQ,IWM,XLK,XLF,XLE,XLV,SMH,AAPL,MSFT,NVDA,AMD,AVGO,META,AMZN,GOOGL,TSLA,NFLX,JPM,BAC,XOM,LLY,COST,PLTR,UBER --json
python3 $SC daily --json                                   # full universe, before open / after close
python3 $NW --tickers SYM --hours 72 --all --json          # catalysts, 8-Ks, earnings tags
python3 $AN SYM                                            # reported numbers; "does it report this week"
python3 $P quote SYM --json
python3 $S trade SYM --entry E --stop S --target T --horizon 10d --type stock --json
python3 $P buy SYM --dollars D --stop S --target T --strategy swing --reason "..."
python3 $P modify SYM --stop NEW_HIGHER_STOP
```

## Step 0 — Regime filter (once per day)

| SPY state (daily) | swing longs allowed |
|---|---|
| above 20-day avg and 20-day avg rising | yes, full size |
| above 20-day avg, avg flat | yes, A setups only |
| below 20-day avg | only `oversold_bounce` / reclaim setups, half size |
| down > 2% today or a fresh 20-day closing low | no new swing longs |

Proxy if no average is shown: SPY `reclaim_ma20` in the scan = improving;
SPY `oversold` = weak tape (bounces only). If unsure, treat as "avg flat".

## Setups (daily closes; scanner names in backticks)

### A. `breakout_20d` — 20-day closing-high breakout
- Entry: buy during the regular session when price holds above the
  breakout close (prefer after 10:00 ET so the open's noise settles).
  Skip if price is > 3% above the breakout close (extended).
- Stop: below the breakout level by ~1x daily ATR, or below the last 5-day
  low, whichever is tighter. Typical 3-7%.
- Target: 2R minimum; 3R if the base was long (> 4 weeks).

### B. `bull_flag` — flag after a >10% pole, 5-day tight range
- Entry: price above the flag's 5-day high (the top of the range).
- Stop: below the flag low (the 5-day range bottom). Flag range is <= 5%,
  so stops are typically 4-6%.
- Target: 2R, or the pole's height projected from the breakout, whichever
  is closer.

### C. `reclaim_ma20` — close back above the 20-day average
- Entry: next session, if price stays above the 20-day average.
- Stop: below the reclaim day's low or 1.5x ATR under entry. Typical 3-6%.
- Target: 2R or the prior swing high.
- Weaker in a falling market; require regime "yes" or "A only".

### D. `oversold_bounce` — RSI(14) < 30 yesterday, closed up today
- Counter-trend: half size, shorter horizon (3-5 days).
- Entry: above the bounce day's high. Stop: below the low of the selloff.
  Typical 5-8%. Target: 2R or the 20-day average, whichever first.
- Never on a stock falling on fundamentally bad news (guidance cut, fraud,
  dilution). Check news first.

ATR = average true range of the last 14 daily bars. If no tool shows it,
use these proxies for 1x daily ATR: index ETFs 1.2%, mega caps 2%,
high-beta tech 3.5%, small/mid momentum 5%. Check the sim's
`max_adverse_pct_p95`: if it exceeds your stop by 2x, the stop is in noise.

### E. `breakdown_short` — 20-day closing-low breakdown (very high confidence only)
- Rules, limits and banned names: playbook "Short selling". Only when SPY is
  below its 20-day average (never against a strong SPY uptrend) and SYM
  underperformed SPY over 5-20 days, after a public negative catalyst.
- Close below the 20-day closing low / key support, lower highs; no earnings
  or event inside the hold; not meme, high short interest or low float.
- Stop above the broken level or last lower high (3-8%, <= 15%); target >= 2R below.
- Gate: `python3 .claude/skills/trading-sim/sim.py trade SYM --side short --entry E --stop S --target T --horizon 5d --type stock --json` (strict, TAKE mandatory).
- `python3 .claude/skills/trader-paper/paper.py short SYM --dollars D --stop S --target T --strategy swing --reason "breakdown_short SYM; sim ..."`;
  HALF size (risk 1%), <= 20% equity. Cover (`paper.py cover SYM --reason "..."`)
  on a daily close back above the level. Stops only move DOWN.

## Plan → gate → size → buy

1. Stop distance: normal 3-8%. Hard swing max 10% (gap buffer inside the
   15% cap: a 10% stop + a 5% gap still stays under 15%). Prefer <= 8%.
2. Earnings check: news tags or `facts.py` — if the stock reports before
   the planned exit, SKIP (or plan to exit the day before).
3. `sim.py trade SYM --entry E --stop S --target T --horizon 10d --type stock`
   (use `5d` for setup D). TAKE required.
4. Size per playbook (risk 2% equity; half for setup D or regime "below";
   `dollars = risk / stop_pct`, cap 45% equity). Friday entries: half size.
5. `paper.py buy SYM --dollars D --stop S --target T --strategy swing
   --reason "bull_flag SYM; sim ev_r b=0.24 g=0.17 p_stop=0.39 cvar95=6.2%; risk $9.60 (1.9% eq)"`.

## Managing an open swing (each cycle; decisions on daily closes)

| state | action |
|---|---|
| +1R | `modify --stop <entry>` (breakeven) |
| +2R / target | broker sells at target; or sell half, trail rest |
| trailing | stop = max(current stop, last higher low, close - 2x ATR) |
| no +0.5R after 5-7 sessions | time stop: sell "dead money" |
| daily close below the breakout level / 20-day avg (setup C) | sell "setup failed" |
| earnings announced inside the hold | sell before the report |
| material negative news | sell first, then escalate if unclear |
| day P&L >= +2% (account) | tighten stops toward breakeven |

Intraday wiggles are not a reason to sell before the stop; daily closes
decide invalidation. The stop protects intraday.

## Daily quota interplay

A swing buy counts as the day's trade (`day.trades_today`). If no swing or
day setup is TAKE by 14:00 ET, the quota trade is a half-size `day` trade
(see trading-daytrading / trading-playbook), never a forced swing.

## When NOT to swing trade

- Regime row says no; or VIX-type panic (SPY -2% days back to back).
- Earnings, FDA date, investor day, or major macro (FOMC) inside the hold
  for a position that cannot absorb a gap.
- Stock below $5, avg volume < 1M, or spread > 0.3%.
- The setup is extended (> 3% past trigger) or the stop must be > 10%.
- Already 3 swing positions open, or 2 in the same sector/theme.

## Failure modes

1. Holding through earnings "because it's a long-term winner". 2. Stops
inside daily noise (< 1x ATR) — stopped out, then it runs. 3. Stops too
wide (> 10%) — one gap breaks the 15% rule. 4. Buying breakouts in a falling
market. 5. Turning a failed swing into an "investment". 6. Selling winners
at +0.5R from fear while letting losers run to the stop.
