---
name: trading-sim
description: >-
  Trading Sim. The numbers-first decision gate that runs before any buy on
  the paper desk, by TradingBot or by Claude. It simulates one long trade
  10,000 times two ways (a block bootstrap of the symbol's own OHLC bars,
  and GBM with an exact touch check), plus a walk-forward over real history.
  It prints the odds of target first or stop first, EV in R, VaR/CVaR95,
  worst adverse move, and a TAKE or SKIP verdict with plain reasons. Stocks,
  ETFs, crypto (24/7, hours or days) and long options (Black-Scholes
  repricing with time decay). Also does risk of ruin, Kelly sizing and a
  1-day VaR of the whole paper account. Shorts (stocks/ETFs, strict gate) and
  `rank` (simulate a watchlist and sort it in code). Use when the user or the bot says
  "monte carlo", "simulate", "simulate this trade", "what are the odds",
  "expected value", "EV of this trade", "rank these", "which is best",
  "short this", "risk of ruin", "kelly", "how much
  should I risk", "portfolio VaR", "how much can I lose", or before any buy.
argument-hint: "trade SYMBOL --stop-pct 3 --target-pct 6 --horizon 5d | ruin ... | kelly ... | portfolio"
---

# trading-sim

A decision gate, not a crystal ball. Before any paper buy, this skill
replaces "it looks good" with numbers: how often the plan hits the target
before the stop, what it earns per trade on average in R, and how bad the
worst 5 % of outcomes are. The user's hard rule: **no trade may lose more
than 15 % of its value.** The account is $500 of paper money.

`${CLAUDE_SKILL_DIR}` below is this skill's folder (where this SKILL.md lives).

```bash
python3 "${CLAUDE_SKILL_DIR}/sim.py" trade SPY --stop-pct 3 --target-pct 6 --horizon 5d
python3 "${CLAUDE_SKILL_DIR}/sim.py" trade SPY --entry 728.3 --stop 706.5 --target 772 --horizon 5d --json
python3 "${CLAUDE_SKILL_DIR}/sim.py" trade TSLA --stop-pct 1.5 --target-pct 3 --horizon day   # rest of today's session, 5m bars
python3 "${CLAUDE_SKILL_DIR}/sim.py" trade BTC-USD --stop-pct 2 --target-pct 4 --horizon 24h  # crypto, 24/7 hourly bars
python3 "${CLAUDE_SKILL_DIR}/sim.py" trade AAPL261218C00200000 --entry 6.10 --stop 5.40 --target 8.00 --horizon 5d
python3 "${CLAUDE_SKILL_DIR}/sim.py" trade AAPL --option-spec call,200,2026-12-18 --entry 6.10 --stop-pct 12 --target-pct 30 --horizon 3d
python3 "${CLAUDE_SKILL_DIR}/sim.py" trade SPY --side short --stop-pct 3 --target-pct 6 --horizon 5d   # strict gate
python3 "${CLAUDE_SKILL_DIR}/sim.py" rank --symbols SPY,QQQ,NVDA,BTC-USD --horizon 3d --stop-atr 1.5 --target-r 2
python3 "${CLAUDE_SKILL_DIR}/sim.py" ruin --balance 500 --risk-pct 5 --win-rate 0.45 --payoff 2
python3 "${CLAUDE_SKILL_DIR}/sim.py" kelly --win-rate 0.45 --payoff 2
python3 "${CLAUDE_SKILL_DIR}/sim.py" portfolio          # reads trader/paper/positions.json + account.json
```

Every command takes `--json` (one JSON object on stdout). The default output
is a short human summary. Exit code 0 = ran (TAKE or SKIP), 2 = bad input,
1 = data or network error. `--seed N` (default 19): same data, same seed,
same numbers. Always quote the seed.

## When to run what

| moment | command |
| --- | --- |
| Choosing among several candidates | `rank`: never sort or compare sim results by hand; take the order the code prints |
| Before **every** paper buy or short (stock, crypto, option) | `trade` with the exact entry, stop, target and horizon you plan to use |
| Choosing the risk per trade, or after 20+ journaled trades | `ruin` with the real win rate and payoff from `trader-paper trades`, then `kelly` |
| Once per cycle when positions are open, and before adding a new one | `portfolio` |

## trade: the TAKE / SKIP gate

Flags: `--entry` (default: last price; for options the model premium),
`--stop`/`--stop-pct`, `--target`/`--target-pct`, `--horizon day|Nd|Nh`,
`--paths 10000`, `--method both|bootstrap|gbm`, `--type stock|crypto|option`
(inferred: OCC symbols are options, `-USD` pairs are crypto), `--iv 0.35`,
`--bars N`, `--gbm-drift recent|zero`, `--side long|short`, `--gate default|strict`.

**TAKE only if all four pass** (the defaults; `--min-ev`, `--max-pstop`,
`--max-cvar` can tighten them, and CVaR can never go above 15):

1. EV > +0.10R in **both** bootstrap and gbm.
2. P(stop first) < 50 % (the worse of the two methods).
3. CVaR95 ≤ 15 % of the position: the average of the worst 5 % of outcomes,
   gaps included.
4. The stop is no more than 15 % below the entry (the paper broker rejects
   anything wider anyway).

**`--gate strict`** (the default for `--side short`): TAKE only if EV ≥ +0.30R
in both methods, P(stop first) ≤ 35 % and CVaR95 ≤ 10 %, with the same
15 % stop rule.

**Shorts** (`--side short`) are allowed only at very high confidence and only
on stocks/ETFs. Crypto or option shorts exit 2 with "shorts: stocks/ETFs only".
The stop is above the entry and the target below it, and `--stop-pct`/`--target-pct`
are measured that way. Touches are mirrored: the bar's high hits the stop and
its low hits the target. A gap-up open through the stop fills at the open,
which is worse than the stop, and that is how a short's CVaR grows past its
stop distance. EV, R and CVaR are computed on the short's P&L. The rule is a
stop no more than 15 % above the entry. gbm keeps the same half-lookback drift,
which counts against a short in an uptrend. That is on purpose. Output has `side`.

Every line of `reasons` starts with PASS, FAIL or INFO, for example:

```
VERDICT: SKIP
  - FAIL EV +0.03R bootstrap / +0.04R gbm (need > +0.10R in both)
  - PASS P(stop first) 28% (need < 50%); 1.4% gap through it
  - PASS CVaR95 3.1% <= 15% (the worst 5% of outcomes lose 3.1% of the position on average)
  - PASS stop is 3.0% below entry (rule: max 15%)
  - INFO history: 494 past entries -> target 1%, stop 14%, neither 85%, avg +0.03R
```

Top-level numbers are the cautious blend: the lowest EV, the highest
P(stop first) and the highest VaR/CVaR/MAE of the methods. The other odds are
averaged. Each method's own numbers are under `methods`. `history` is the
real walk-forward record and is not part of the gate.

**Rule for trader-paper buys:** a buy must quote the verdict in its
`--reason`, e.g. `--reason "sim TAKE seed 19: EV +0.18R/+0.12R, Pstop 41%, CVaR95 9.8%; <thesis>"`.
A SKIP means do not buy. You may re-plan (a tighter stop, a nearer target, a
different horizon) and simulate again. Shopping parameters until something
passes is curve fitting, so say so when you do it. If the sim cannot run (no
data, error), do not buy.

## rank: sorting is code, not judgment

`rank --symbols A,B,C [--type stock|crypto|auto] [--side long|short]
[--horizon 3d] [--stop-pct P | --stop-atr K] [--target-r 2] [--gate ...]
[--paths 4000] [--top N] [--json]`

It runs `trade` on each symbol with the same rules and seed. The stop is
K × 14-day ATR% from daily bars, kept between 0.5 and 15 %, or `--stop-pct`
(default: stock 4, crypto 8). The target is target-r × the stop. The sort
order is TAKE first, then the cautious-blend `ev_r` from high to low, then
`p_stop_first` from low to high. JSON:
`{ranked:[{rank, symbol, verdict, ev_r, p_stop_first, cvar95_pct, entry, stop, target, side, ...}], skipped:[{symbol, error}]}`.
Symbols with no data, or crypto with `--side short`, go to `skipped`.
15 symbols take about 6 s.

## How it works

- **Data:** Yahoo v8 chart, unofficial and free, cached a few minutes in the
  temp folder. `day` = rest of the regular session on 5-minute bars (60
  days of history, overnight gaps removed). `Nd` = N daily bars over 2 years.
  For crypto with N ≤ 14 it uses N×24 hourly bars. `Nh` = N hourly bars over
  1 year. Crypto bars run 24/7.
- **Bootstrap:** blocks of 5 consecutive real bars, glued together, which keeps
  volatility clustering. Each bar is checked against its open, then its low,
  then its high. An open beyond the stop is a **gap**: it fills at the open,
  worse than the stop, and that is what drives CVaR past the stop distance.
  A bar touching both sides counts as the stop. A path ends at the first touch.
- **GBM:** vol from recent close-to-close returns (60 days / 30 days of hours
  / 20 sessions of 5m). At least 64 sub-steps plus an exact Brownian-bridge
  touch check per sub-step. No gaps. Drift is half the lookback's mean return
  by default. `--gbm-drift zero` makes it a pure no-edge null whose EV is ~0
  by math, so with zero drift nothing can ever pass the EV gate.
- **Options:** long calls/puts only. The underlying is simulated. The
  option is repriced with Black-Scholes at every bar with the time that is
  left, so theta decay is in it. Vol comes from `--iv`, else the Yahoo
  options endpoint (usually needs auth, so expect the fallback), else
  30-day historical vol × 1.1. The reasons say which was used. The model is
  scaled to your entry premium. Rate 4 %, no dividends, no IV changes (no
  vol crush after earnings).
- **ruin:** Monte Carlo of `--trades` bets. `--sizing fractional` (risk % of
  the current balance) or `fixed` (% of the start). It reports P(drawdown ≥
  25 %), P(≥ 50 %) peak to trough, and P(ruin = balance ≤ `--ruin-floor` % of
  the start, default 10). Kelly = W − (1−W)/payoff. It recommends half-Kelly,
  capped at 15 %. Under the paper rules the real cap is about 7.5 % of
  equity (a 50 % max position × a 15 % max loss).
- **portfolio:** draws whole past days of all held symbols together, which
  keeps their correlation. It applies each stop (a gap fills at the open)
  and reprices options. Output: 1-day VaR95/CVaR95 in $ and % of equity,
  plus each position's share of the tail.

Performance: 10,000 paths per method run in about 0.2 to 1.3 s in pure
Python.

## Honest limits

- **Simulations are built from the past.** Regime changes, news, earnings,
  halts and gaps bigger than anything in the lookback are not in them.
- **A TAKE is not a prediction.** It means the plan's odds and tail looked
  acceptable in data that already happened. Most TAKEs will still lose
  sometimes, and that is part of what a positive EV means.
- EV estimates are noisy. +0.1R from 2 years of daily bars is within the
  noise. The gate's job is to block bad trades more than to find good ones.
- Fills, slippage, spreads (wide on options) and fees are not modeled beyond
  the gap logic.
- Yahoo data is unofficial and can lag or break.

## Testing

`python3 "${CLAUDE_SKILL_DIR}/test_sim.py"`: offline, deterministic. Fixtures
go through env `TRADING_SIM_PRICES=<json>`: `{"SYM": [[o,h,l,c], ...]}` or
`{"SYM": {"1d": [...], "1h": [...], "iv": 0.3, "last": 100}}`.
