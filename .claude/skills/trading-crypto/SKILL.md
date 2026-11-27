---
name: trading-crypto
description: >-
  Crypto Trading Pack. Expert rules for long-only spot crypto (BTC-USD,
  ETH-USD, SOL-USD style Yahoo symbols) on the $500 paper account, 24/7:
  liquidity by hour and weekday, weekend thin books and CME gaps, funding
  rates and leverage flushes, volatility-scaled stops (1.5-2x daily ATR,
  inside the 15% cap), objective setups (trend pullback, range breakout,
  flush reclaim), the trading-sim gate with hour/day horizons, sizing, the
  exposure cap, and when NOT to trade. Use when the user or TradingBot says
  "crypto", "bitcoin", "BTC", "ETH", "ethereum", "solana", "altcoin",
  "weekend trade", "market is closed what can I trade", "overnight trade",
  or when the US stock market is closed.
---

# trading-crypto

Spot crypto, long only, no leverage, 24/7. The only strategy available when
the US market is closed. Always follow `trading-playbook`. Not financial
advice. Deeper notes: `reference.md`.

## Commands (project root)

The variables (P, S, SC...) are shorthand: each command runs in a fresh shell, so type the full path, e.g. `python3 .claude/skills/trader-paper/paper.py status --json`.

```bash
P=".claude/skills/trader-paper/paper.py"; S=".claude/skills/trading-sim/sim.py"
NW=".claude/skills/trader-news/news.py";  SC=".claude/skills/trader-scanner/scan.py"
python3 $P market --json                     # crypto_open is always true
python3 $P quote BTC-USD ETH-USD SOL-USD --json
python3 $SC daily --symbols BTC-USD,ETH-USD,SOL-USD --min-price 0 --min-volume 0 --no-write --json   # setups on daily closes (if supported)
python3 $NW --tickers BTC-USD ETH-USD --no-sec --hours 24 --all --json
python3 $S trade BTC-USD --entry E --stop S --target T --horizon 3d --type crypto --json
python3 $S trade ETH-USD --entry E --stop S --target T --horizon 48h --type crypto --json
python3 $P buy BTC-USD --dollars D --stop S --target T --strategy crypto --reason "..."
```
If the daily scan errors on crypto symbols, rely on quotes, news and the sim.

## Universe

| tier | symbols | rule |
|---|---|---|
| 1 | BTC-USD, ETH-USD | default; deepest liquidity |
| 2 | SOL-USD | allowed, half size; more volatile |
| no | small caps, meme coins, new listings, stablecoins | never |

BTC and ETH are ~0.8 correlated: holding both counts as one theme for risk.
Max crypto exposure: 45% of equity combined. Max 2 crypto positions.

## Volatility and stops (the key difference from stocks)

Typical daily ranges: BTC 2-4%, ETH 3-5%, SOL 4-7% (higher in stress).
Stops inside daily noise get hit by wicks, especially at night/weekends.

- Stop = 1.5-2x daily ATR below entry, placed below structure (swing low,
  range low). Typical: BTC 4-7%, ETH 5-9%, SOL 7-12%.
- Hard max 12% (gives room under the 15% cap for a fast move through the
  stop between monitor checks). If structure needs more → SKIP.
- No daily ATR tool? Proxy 1x daily ATR: BTC 3%, ETH 4%, SOL 6%; or use
  the sim's `max_adverse_pct_p95` as a noise check.
- Paper fills cost 0.1% slippage each way: stops < 2% are pure noise.

## Setups (daily closes decide; entries any hour)

### A. Trend pullback
- Trend up: daily close above the 20-day average and 20-day avg rising
  (scanner `reclaim_ma20` recently, or price above its 20-day high from 1-3
  weeks ago).
- Pullback of 1-2x daily ATR toward the 20-day average on falling volume.
- Entry: a 4h/daily close back up (price above the prior day's high).
- Stop: below the pullback low (1.5-2x ATR). Target 2R or the prior high.
- Horizon 3-7 days (`--horizon 5d`).

### B. Range breakout
- `breakout_20d`: daily close above the 20-day closing high after a
  tight multi-week range.
- Entry within 1x ATR of the breakout close; skip if extended beyond.
- Stop: back inside the range, below its midpoint. Target 2R+.
- Weekend breakouts on thin volume fail more often: half size, or wait for
  the Monday US session to confirm.

### C. Flush reclaim (counter-trend, half size)
- A sharp liquidation drop (> 2x ATR in hours, often a leverage flush with
  funding flipping negative), then price reclaims the level it broke.
- Entry: on the reclaim (hourly close back above the breakdown level).
- Stop: below the flush low. Target 2R or the pre-flush level. Horizon
  24-72h (`--horizon 48h`).
- Skip if the flush came from an exchange failure, hack, depeg or
  regulatory action: escalate instead.

## Plan → gate → size → buy

1. Stop 4-12% (by symbol, above). Target >= 2R.
2. `sim.py trade SYM --entry E --stop S --target T --horizon 3d|5d|48h
   --type crypto`. TAKE required.
3. Size per playbook: risk 2% equity (half for tier 2, setup C, weekends),
   `dollars = risk / stop_pct`, cap so total crypto <= 45% equity.
   Example: $500, risk $10, stop 6% → $166.
4. `paper.py buy BTC-USD --dollars 166 --stop S --target T --strategy
   crypto --reason "BTC trend pullback; sim ev_r b=0.22 g=0.14 p_stop=0.41
   cvar95=7.8%; risk $10 (2% eq)"`.

## Managing open crypto (each cycle, any hour)

| state | action |
|---|---|
| +1R | `modify --stop <entry>` |
| +2R / target | broker sells; or sell half and trail |
| trailing | stop = max(current, last higher low, price - 2x ATR) |
| no +0.5R in 5-7 days (setup C: 72h) | time stop: sell |
| daily close back inside range / below 20-day avg | sell "setup failed" |
| exchange hack, depeg, major regulatory headline | sell first, escalate |
| Friday ~17:00 ET, position in profit >= +1R | tighten stop to the trail level before the thin weekend |
| position near its stop | let the stop work; never average down |

## Session map (New York time)

| period | liquidity | notes |
|---|---|---|
| Mon-Fri 8:00-17:00 | highest (US + EU overlap 8-11) | ETF flows, macro data hit at 8:30 |
| Mon-Fri 17:00-20:00 | lower | |
| 20:00-03:00 (Asia) | moderate | can trend overnight |
| Sat-Sun | thinnest | wicks, stop runs; CME BTC futures closed |
| Sun 18:00 | CME reopens | "CME gap" vs Friday close often attracts price |

## When NOT to trade crypto

- Within 30 min of US CPI/NFP (8:30 ET) or FOMC (14:00 ET): crypto reacts.
- During an exchange outage, hack, stablecoin depeg, or major enforcement
  headline (escalate; do not guess).
- After a > 15% move in 24h (stops would be too wide / chasing).
- Weekend breakouts without volume (half size at most; often wait).
- Total crypto would exceed 45% equity, or BTC+ETH both already held.
- Funding extremely positive and price parabolic (crowded longs →
  liquidation cascade risk). Funding is not in the tools: escalate if it
  matters.

## Failure modes

1. Stops at 1-2% that 24/7 wicks take out. 2. Weekend FOMO on thin books.
3. Buying alts "because BTC is up" — alts fall harder in risk-off. 4. Holding
a stop-out loser "for the long term". 5. Treating crypto as uncorrelated:
in selloffs it trades like leveraged Nasdaq. 6. Trusting one feed: Yahoo
crypto prices are aggregated; exchange prices differ slightly.
