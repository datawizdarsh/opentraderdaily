---
name: trading-daytrading
description: >-
  Day Trading Pack. Expert intraday rules for US stocks and ETFs on the $500
  paper account: session timing (opening range, lunch chop, power hour),
  objective long-only setups (opening-range breakout, level breakout,
  pullback-and-reclaim) with exact entry, stop and target rules built on
  trader-scanner, trader-entry and trader-exit, the trading-sim gate,
  sizing under the 15% rule, flat-by-15:55, the daily quota trade, PDT
  context, and when NOT to day trade. Use when the user or TradingBot says
  "day trade", "intraday", "scalp", "opening range breakout", "ORB",
  "breakout this morning", "what's moving today", "momentum play", "power
  hour", "quota trade", or during the regular session for a same-day trade.
---

# trading-daytrading

Same-day long trades in liquid US stocks/ETFs, flat by the close. Always
follow `trading-playbook` (sequence, sizing, limits). Not financial advice.
Deeper notes: `reference.md`.

## Commands (project root)

The variables (P, S, SC...) are shorthand: each command runs in a fresh shell, so type the full path, e.g. `python3 .claude/skills/trader-paper/paper.py status --json`.

```bash
SC=".claude/skills/trader-scanner/scan.py"; EN=".claude/skills/trader-entry/entry.py"
EX=".claude/skills/trader-exit/exit.py";   NW=".claude/skills/trader-news/news.py"
P=".claude/skills/trader-paper/paper.py";  S=".claude/skills/trading-sim/sim.py"
python3 $P market --json                                      # must be "regular"
python3 $SC orb --symbols SPY,QQQ,AAPL,MSFT,NVDA,AMD,TSLA,META,AMZN,GOOGL --json   # after 9:50 ET
python3 $SC orb --watchlist trader/watchlist.json --json      # or the morning watchlist
python3 $EN check SYM --json                                  # ORB trigger state
python3 $EN check SYM --setup level --level 123.45 --json     # level breakout trigger
python3 $EX plan --symbol SYM --entry E --or-high H --or-low L --stop or-mid --target 2R
python3 $EX plan --stop atr:1.5 --target 2R                   # ATR stop from session bars
python3 $NW --tickers SYM --hours 12 --all --json             # --all: include already-seen items
python3 $S trade SYM --entry E --stop S --target T --horizon day --type stock --json
python3 $P buy SYM --dollars D --stop S --target T --strategy day --reason "..."
```

## Session clock (New York time)

| time ET | behavior | rule |
|---|---|---|
| 9:30-9:45 | opening range forms; widest spreads, fake moves | NO new entries |
| 9:45-11:30 | best momentum window; ORB triggers | primary entry window |
| 11:30-13:30 | lunch: low volume, chop, false breakouts | avoid; only A+ |
| 13:30-15:15 | trend resumption, afternoon breakouts | secondary window |
| 14:00 | quota cutoff: if no trade today → quota procedure | see below |
| 15:15-15:30 | late; only tight scalps that can work in 15 min | rare |
| after 15:30 | no new day entries | manage only |
| 15:45 | paper.py moves stops to breakeven if day is green | |
| 15:55 | paper.py flattens all `day` positions | never hold overnight |

## Universe filter (skip anything that fails)

- Price >= $5; average volume >= 1M shares; spread <= 0.1% for ETFs/mega
  caps, <= 0.3% otherwise (compare bid/ask from `quote` if present).
- Relative volume >= 1.5x (use `entry.py check --min-volume-x 1.5`).
- A reason to move ("in play"): news/catalyst today, gap >= 2%, or a clean
  break of a multi-day level. No catalyst + no volume = no day trade.
- Market tailwind: for longs, SPY not making new intraday lows. If SPY is
  below its opening range low, long day trades need A+ quality.

## Setup 1 — Opening-range breakout (ORB), long

1. After 9:50 ET: `scan.py orb ...` (or `entry.py check SYM`) shows a
   completed 5-minute bar CLOSED above the 15-minute range high.
2. Entry = current price, only if within 0.5R of the trigger close (no
   chasing).
3. Stop = opening-range midpoint (`--stop or-mid`, default). Use range low
   (`or-low`) only if stop_pct still <= 2%.
4. Target = 2R (min 1.5R). If the range is wider than 3% of price, skip:
   the stop is too far for a day trade.
5. Invalidation: a 5m close back inside the range below the midpoint → exit
   even before the stop (`sell --reason "ORB failed, back in range"`).

## Setup 2 — Level breakout, long

1. Level = prior-day high, 20-day closing high from the daily scan
   (`breakout_20d`), or a round number tested 2+ times.
2. Trigger: `entry.py check SYM --setup level --level L` says triggered
   (5m close above L) with volume >= 1.5x.
3. Stop = below the trigger bar low or `atr:1.0`-`atr:1.5` from `exit.py`,
   whichever is tighter but >= 0.3% (survive the spread).
4. Target = 2R or the next level, whichever is first; require >= 1.5R.

## Setup 3 — Pullback and reclaim (trend day continuation)

1. Stock already broke out (setup 1 or 2) and ran >= 1R, then pulled back
   on lighter volume toward the breakout level / range high.
2. Trigger: a 5m bar closes back above the prior 5m bar high while holding
   above the breakout level (use `entry.py check --setup level --level
   <pullback high>`).
3. Stop = below the pullback low. Target = prior high of day, then 2R.

## Plan → gate → size → buy

1. Stop distance: typical 0.5-2%, hard max for day trades 3% (far inside
   the 15% cap). Below 0.3% = noise, widen to a structural level or skip.
2. `sim.py trade SYM --entry E --stop S --target T --horizon day --type stock`.
   TAKE required (quota exception below).
3. Size per playbook: risk 2% of equity, `dollars = risk / stop_pct`, capped
   at 45% equity. Tight stops mean the cap binds — that is normal.
4. `paper.py buy SYM --dollars D --stop S --target T --strategy day --reason
   "ORB SYM; sim ev_r b=0.31 g=0.22 p_stop=0.41 cvar95=1.9%; risk $4.10 (0.8% eq)"`.

## Setup 4 — Breakdown short (very high confidence only)

Rules, limits and banned names: playbook "Short selling". Day version:
- SPY red or flat (never against a strong SPY uptrend); SYM weaker than SPY today.
- Public negative catalyst already out; no earnings/event today; not meme,
  high short interest or low float.
- 5m close BELOW the opening-range low or a key support level, on rising volume.
- Entry on that close; stop above the OR mid / broken level (0.5-2%, max 3%);
  target >= 2R below.
- Gate: `python3 .claude/skills/trading-sim/sim.py trade SYM --side short --entry E --stop S --target T --horizon day --type stock --json`
  (strict gate, TAKE mandatory, never as the quota trade).
- `python3 .claude/skills/trader-paper/paper.py short SYM --dollars D --stop S --target T --strategy day --reason "breakdown SYM short; sim ev_r b=.. g=.. p_stop=.. cvar95=..%; risk $.. (1.0% eq)"`
  HALF size (risk 1%), <= 20% equity. Exit: `paper.py cover SYM --reason "..."`;
  5m close back above the level = cover. Stops on shorts only move DOWN.

## Managing an open day trade (each cycle)

| state | action |
|---|---|
| +1R | `modify SYM --stop <entry>` (breakeven) |
| +1.5R | trail stop below prior completed 5m bar low (only if higher) |
| target hit | broker sells; or sell half at 2R and trail the rest |
| 60-90 min, < +0.5R | time stop: sell, "dead trade" |
| back inside range / below level on a 5m close | sell, "setup failed" |
| day P&L >= +2% | tighten all stops toward breakeven |

## Daily quota trade (user rule: >= 1 trade per market day)

If `status.day.quota_due` is true (>= 14:00 ET, no trade yet) and no TAKE:
1. Best liquid candidate scanned today, prefer SPY/QQQ/mega cap, `day` only.
2. Stop: tight, ~1x 5m ATR or below the last 5m swing low (usually 0.3-1%).
   Target >= 1.5R.
3. Relaxed gate: sim `ev_r > -0.05` in BOTH methods, `p_stop_first < 0.55`.
   If none passes: smallest-risk SPY or QQQ day trade with a tight stop.
4. HALF size (risk 1% of equity). `paper.py buy ... --strategy day --quota
   --reason "QUOTA trade; <setup>; sim ...; risk $X"`.
5. Never break the 15% rule or the daily loss limit for it. Be honest in
   the report: quota trades are lower quality by design.

## PDT and settlement context

- FINRA removed the $25,000 pattern-day-trader minimum (Regulatory Notice
  26-10, effective June 4, 2026; firms may phase in until Oct 20, 2027).
  Some brokers still apply the old rule (4+ day trades in 5 business days
  in a margin account flagged PDT). The paper account is not subject to it.
- Real cash accounts: stocks settle T+1; buying and selling with unsettled
  funds can cause good-faith violations. The paper broker ignores
  settlement; keep the habit of not recycling the same cash many times a day.

## When NOT to day trade

- Not the regular session, or before 9:45 / after 15:30 ET.
- No catalyst and relative volume < 1.5x.
- Opening range > 3% of price (stop too wide) or < 0.3% (noise).
- Within 30 min before / 60 min after a scheduled macro release (8:30 CPI,
  NFP; 14:00 FOMC statement, 14:30 press conference).
- Halted or recently halted stock; sub-$5; huge spread.
- Already 2 day-trade losses today, or day P&L <= -4%.

## Failure modes

1. Buying the first 5 minutes' spike. 2. Chasing > 0.5R past the trigger.
3. Turning a failed day trade into a swing ("I'll hold it"). Forbidden.
4. Trading lunch chop out of boredom. 5. Stops under 0.3% that the spread
alone triggers. 6. Ignoring SPY direction.
