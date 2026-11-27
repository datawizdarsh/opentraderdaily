---
name: trader-paper
description: >-
  Paper broker. A local simulated account (default $500) that fills market
  orders on real, delayed Yahoo prices: stocks/ETFs in the regular session
  plus pre-market and after-hours, long options in the regular session only,
  crypto 24/7. HARD RULE enforced in code: no trade may
  lose more than 15% - every buy needs a stop no more than 15% below the
  actual fill (options: 15% of the premium), or it is rejected. Also enforces
  max 50% of equity per position, max 5 positions, cash only, a daily loss
  limit, a sticky account halt at -10% from the start, and a daily quota.
  Use when the user or TradingBot says "paper trade", "buy on paper",
  "paper account", "sell my paper position", "tighten the stop", "paper
  status", "how is the paper account doing", "run the monitor", "is the
  market open", or "start a $500 paper account".
argument-hint: "[status | market | buy SYM ... | sell SYM ...]"
---

# trader-paper

A simulated broker. No real money, no brokerage connection. Data lives in
`trader/paper/` (`account.json`, `positions.json`, `trades.jsonl`,
`equity.jsonl`). The dashboard's monitor loop runs `monitor` every minute and
the Paper Desk tab reads `status`.

`${CLAUDE_SKILL_DIR}` below is this skill's folder (where this SKILL.md lives).

## THE RULE: never lose more than 15% on any trade

This is the user's non-negotiable objective, and `paper.py` enforces it. You
cannot turn it off:

- A buy with **no `--stop` is rejected** (exit 2).
- A buy whose stop is **more than 15% below the actual fill price** is
  rejected. The fill includes slippage (stocks +0.05%, crypto +0.1%,
  options the ask or last +1%), so measure from the fill, not the quote.
  The rejection message tells you the lowest allowed stop.
- Options: the 15% is on the **premium** (a 2.10 premium needs a stop at
  1.785 or higher).
- `modify` can only **raise** a stop (tighten). A lower stop is rejected.
- Editing `account.json` cannot raise the cap: the code clamps it to 15.
- **Shorts mirror it:** a short with no `--stop` is rejected; the stop must be
  ABOVE the short fill (quote -0.05%) and at most 15% above it; `modify` can
  only LOWER a short's stop.
- A stop can still gap (price opens far below it). `monitor` then sells at
  the current price and records `gap:true`. That is why you also size
  small: see below.

## More hard rules (code-enforced)

| rule | default | effect |
| --- | --- | --- |
| `max_position_pct` | 50 | one position costs at most 50% of equity |
| `max_open_positions` | 5 | a 6th buy is rejected |
| shorts | `max_short_positions` 2, `max_short_position_pct` 20 | stocks/ETFs only, regular session only (short and cover), 100% of the short's value reserved from cash as collateral; counts toward `max_open_positions`; can't short what you hold long or buy what you hold short |
| `cash_only` | true | cost must fit in cash; no margin, no shorting, no futures fills |
| `daily_loss_limit_pct` | 10 | day P&L at or below -10% blocks new buys for the rest of the NY day (sells/stops still work) |
| `max_account_loss_pct` | 10 | equity at or below start x 0.90 ($450 on $500) **halts the account**: every buy rejected, sticky until a human resets it |
| `min_trades_per_day` / `quota_cutoff_et` | 1 / 14:00 | daily quota: at least one buy per NY market day; `status.day.quota_due` turns true after 14:00 if unmet |
| `profit_protect_et` | 15:45 | after 15:45 on a green day, `monitor` raises the stop of every position in profit to breakeven (once per day) |
| `extended_hours` | true | stocks/ETFs may also fill pre-market (04:00-09:30 ET) and after-hours (16:00-20:00; 13:00-17:00 on early-close days) on market days, at the latest extended-hours price with 0.25% slippage. Options: regular session only. Overnight, weekends, holidays: no stock fills |
| no day trades after the close | - | in the post session a `day` stock buy is rejected (use `swing`); `day` is allowed pre-market |
| day flatten | 15:55 ET | `day` positions are sold 5 minutes before the close (12:55 on early-close days) |

**Agents must NEVER run `rules --set`.** Only the human user runs it (it is
the only way, besides `init --force`, to clear an account halt). If the
account is halted, stop trading and tell the user.

The quota trade (`buy ... --quota`) follows every rule above. The quota never
justifies a trade the sim rejects: if no trade passes `/trading-sim trade`,
skip the quota and say why.

## Before EVERY buy: run the simulation gate

Every buy must first pass `/trading-sim trade` (verdict `TAKE`):

```bash
python3 "${CLAUDE_SKILL_DIR}/../trading-sim/sim.py" trade TSLA --entry 364.20 --stop 340.00 --target 400.00 --horizon 5d --json
```

Only buy on `"verdict": "TAKE"`, and the buy's `--reason` must quote the sim
numbers, e.g. `--reason "sim TAKE: ev_r 0.32 (boot) / 0.21 (gbm), p_stop 0.38, cvar95 9.1%; pullback to 20dma"`.
A `SKIP` means no trade.

## Shorting: only when confidence is very high

The user allows shorts only on very high confidence: a `/trading-sim trade`
TAKE with a clearly positive edge in both methods, a clear downtrend or
breakdown, and no squeeze risk (heavy short interest, earnings, big news
pending). When in doubt, do not short; ask `/ask-master-brain` first. Losses
on a short are unlimited in theory, which is exactly why the stop is
mandatory and capped at 15% above the fill. `monitor` covers at the stop
(also pre/post, at extended prices), at the target, and flattens `day`
shorts at 15:55 ET. The daily loss limit and the account halt block new
shorts; covers are never blocked. In trades.jsonl the opening fill is
`side:"short"` and the close is `side:"cover"`, both with `position_side:"short"`.

## Sizing under the 15% rule

1. Pick the stop from the chart (support, ATR), then check it is within 15%
   of the expected fill. If the natural stop is further away, **do not
   trade** (a fake tighter stop just gets hit).
2. Risk per trade = position size x stop distance. With $500 keep risk per
   trade to about 1-2% of equity ($5-$10). Example: stop 8% away, risk $8
   -> position $100.
3. Never more than 50% of equity in one position, never more than cash.
4. Options: 1 contract = 100 x premium; a $2.10 option costs $210, which is
   already 42% of $500. Prefer cheap, liquid contracts or skip.

## Commands

```bash
python3 "${CLAUDE_SKILL_DIR}/paper.py" init --balance 500            # --force archives the old account
python3 "${CLAUDE_SKILL_DIR}/paper.py" market --json                 # us_open, session, next_open/close, crypto_open
python3 "${CLAUDE_SKILL_DIR}/paper.py" quote BTC-USD SPY --json
python3 "${CLAUDE_SKILL_DIR}/paper.py" buy SPY --dollars 100 --stop 690 --target 760 --strategy swing --reason "sim TAKE: ..." --json
python3 "${CLAUDE_SKILL_DIR}/paper.py" buy BTC-USD --dollars 50 --stop 54000 --strategy crypto --reason "sim TAKE: ..." --quota
python3 "${CLAUDE_SKILL_DIR}/paper.py" buy AAPL261218C00200000 --qty 1 --stop 1.80 --strategy options --reason "..."
python3 "${CLAUDE_SKILL_DIR}/paper.py" sell SPY [--qty 0.5] --reason "target reached early" --json
python3 "${CLAUDE_SKILL_DIR}/paper.py" short SPY --dollars 60 --stop 760 --target 700 --strategy swing --reason "sim TAKE: ..." --json
python3 "${CLAUDE_SKILL_DIR}/paper.py" cover SPY [--qty 0.05] --reason "target reached early" --json
python3 "${CLAUDE_SKILL_DIR}/paper.py" modify SPY --stop 705 [--target 770]   # stop only moves up
python3 "${CLAUDE_SKILL_DIR}/paper.py" monitor --json                # stops, targets, flatten, expiry, equity point
python3 "${CLAUDE_SKILL_DIR}/paper.py" status --json [--refresh]     # account, rules, positions, day {quota, day P&L, blocks}
python3 "${CLAUDE_SKILL_DIR}/paper.py" trades --limit 20 --json
python3 "${CLAUDE_SKILL_DIR}/paper.py" rules                          # show rules (--set: HUMANS ONLY)
```

- Strategy must match the instrument: stocks `day` or `swing`, crypto
  `crypto`, options `options`; shorts `day` or `swing`.
- Sessions come from Yahoo SPY `currentTradingPeriod`, checked against the
  NYSE holiday/early-close table (the table wins for extended hours and is
  the fallback). `market --json` has `us_open`, `extended_open` and
  `stock_trading_open`: check `stock_trading_open` before a stock buy, and
  `us_open` before an option buy. Crypto (`BTC-USD` style) trades 24/7.
- Extended hours are thin: wide spreads, fast moves. The fill has 0.25%
  slippage and the 15% stop check uses that fill. `monitor` still fires stock
  stops and targets pre/post at extended prices, so after-hours stops protect
  you. If Yahoo has no extended-hours price, the order is rejected.
  `quote` shows `session` / `session_price` during pre/post.
- An option with no Yahoo price is rejected. Options held past expiry are
  settled at intrinsic value by `monitor`.
- Exit codes: 0 ok, 2 rejected (read the message: it says which rule), 1 error.
  With `--json` a rejection is `{"ok": false, "rejected": true, "error": "..."}`.

## Escalation

When unsure (big news, conflicting signals, a halt, repeated stops), ask the
master brain with `/ask-master-brain` instead of guessing.

Paper trading results do not predict live results. Not financial advice.
