---
name: trading-playbook
description: >-
  Veteran Trading Playbook. The master process every trade on the $500 paper
  account must follow: the mandatory decision sequence (data, setup, plan
  stop and target, trading-sim TAKE gate, size, trader-paper buy with a
  reason quoting the sim numbers, monitor, journal), position sizing math
  under the 15% max-loss rule, account risk limits, stop management (tighten,
  never loosen), when NOT to trade, the failure modes that blow up small
  accounts, journaling, and when to escalate to the master brain. Use when
  the user or TradingBot says "should I take this trade", "how much should I
  buy", "position size", "size this", "pre-trade checklist", "trading rules",
  "risk per trade", "when should I not trade", "journal this trade", "review
  my trades", "trading process", or before ANY paper buy.
---

# trading-playbook

The process of a disciplined 20-year trader, written as rules a small model
can follow. Edge comes from repeating a positive-expectancy process with small
losses, not from any single trade. Nothing here guarantees profit.
Not financial advice: a paper-trading education tool.

Strategy packs (load the one that fits the session and setup):
`trading-daytrading`, `trading-swing`, `trading-options`, `trading-crypto`.
Deep detail and worked examples: `reference.md` in this folder.

## Commands (run from the project root)

The variables (P, S, SC...) are shorthand: each command runs in a fresh shell, so type the full path, e.g. `python3 .claude/skills/trader-paper/paper.py status --json`.

```bash
P=".claude/skills/trader-paper/paper.py"; S=".claude/skills/trading-sim/sim.py"
python3 $P market --json                 # session: pre|regular|post|closed
python3 $P status --json                 # cash, equity, positions, stops
python3 $P quote SYM1 SYM2 --json
python3 $S trade SYM --entry E --stop S --target T --horizon day|Nd|Nh --type stock|crypto|option --json
python3 $P buy SYM --dollars D --stop S --target T --strategy day|swing|options|crypto --reason "..."
python3 $P buy SYM --qty Q --stop S --target T --strategy options --reason "..."   # options: whole contracts
python3 $P buy SYM --dollars D --stop S --target T --strategy day --quota --reason "QUOTA trade; ..."  # daily-quota trade, half size
python3 $P modify SYM --stop NEW_HIGHER_STOP [--target T]
python3 $P sell SYM [--qty Q] --reason "..."
python3 $P trades --limit 20 --json
python3 $S portfolio --json              # whole-account 1-day VaR/CVaR
python3 $S ruin --balance 500 --risk-pct 2 --win-rate 0.45 --payoff 2 --json
python3 .claude/skills/ask-master-brain/ask.py "question"   # escalation, daily cap
```

## Hard constraints (never break, never argue with)

1. Paper account, started at $500. Cash only: no margin, no futures fills.
   Bearish view = stay flat, buy a long put, or (very high confidence only) a
   stock/ETF short under the strict rules in "Short selling" below.
2. Every buy has a stop. Max loss per trade = 15% of the position's value:
   `(entry - stop) / entry <= 0.15`. For long options this is 15% of the
   PREMIUM. The broker rejects anything wider (exit code 2).
3. 15% is a ceiling, never a target. Plan stops where the setup is proven
   wrong; normal ranges are in the table below.
4. Stops only move UP. Never loosen, never remove, never "give it room".
5. Max 50% of equity in one position, max 5 open positions.
6. Stocks and options trade only in the regular session (9:30-16:00 ET).
   Crypto trades 24/7.
7. No buy without a `trading-sim trade` verdict of `TAKE` for the exact
   entry, stop and target you will submit (quota trade: relaxed gate below).
8. Account halt: once equity <= $450 (10% below the $500 start) the broker
   rejects every buy, sticky until the human resets. Check
   `status.day.account_halted` and `day.new_entries_blocked` FIRST. If
   halted: manage/exit open positions only, no quota, report "HALTED".
9. Never run `paper.py rules --set`, `paper.py init`, or edit account
   files. Rules belong to the human.

## The mandatory decision sequence (every new trade, in order)

1. **Data.** `market --json` (session), `status --json` (cash, open risk),
   then the strategy pack's scan/quote/news commands.
2. **Setup.** Name one setup from a strategy pack. No named setup = no trade.
3. **Plan.** Write entry, stop, target BEFORE anything else:
   stop = where the setup is invalid; target >= 2R preferred (min 1.5R day).
   `R = entry - stop`. `target = entry + k*R`.
4. **Gate.** Run `sim.py trade` with those exact numbers.
   - `verdict` must be `TAKE` (ev_r > 0.1 in bootstrap AND gbm,
     p_stop_first < 0.5, cvar95_pct <= 15).
   - If `history.fired < 30`, the sample is thin: use half size.
   - `SKIP` = no trade. Do not tweak stop/target to force a TAKE more than
     once; a setup that needs massaging is not a setup.
5. **Size.** Use the formula below. Round down.
6. **Buy.** `paper.py buy ... --reason "<setup>; sim ev_r b=X g=Y,
   p_stop=Z, cvar95=W%; risk $R (P% eq)"`. The reason must quote sim numbers.
7. **Monitor.** Each cycle: manage stops per the strategy pack (tighten
   only), take profits at target, exit on invalidation or time stop.
8. **Journal.** Every exit: `paper.py sell ... --reason` states WHY (target,
   stop, time stop, invalidation, news). Review with `trades --json`.

## Position sizing (the math that keeps you alive)

```
equity        = status.account.equity
risk_pct      = 2%  (base)  | 1% after 3 losses in a row or equity <= $465 (near halt)
                3% max for A+ setups | options up to 4% (contract granularity)
risk_dollars  = equity * risk_pct                  # $10 at 2% of $500
stop_pct      = (entry - stop) / entry             # must be <= 0.15
position_$    = risk_dollars / stop_pct
position_$    = min(position_$, 0.45 * equity, cash - $5)   # 45%: slippage buffer under the 50% cap
```

Stocks/crypto: `--dollars position_$`. Options:
`contracts = floor(risk_dollars / ((premium - stop_premium) * 100))`; if 0,
SKIP (the contract is too expensive for this account). Also require
`contracts * premium * 100 <= 0.45 * equity`.

Worked: equity $500, risk 2% = $10. Swing entry 50.00, stop 47.00 (6%) →
$10 / 0.06 = $166.67 → buy `--dollars 166`. Day trade entry 20.00, stop 19.70
(1.5%) → $666 → capped at $225 (45%). Loss at stop then = $3.38: tight stops
cap on position size, not on risk; that is fine.

## Account-level limits

| limit | value | action when hit |
|---|---|---|
| total open risk (sum of qty*(last-stop)) | <= 8% of equity ($40) | no new entries |
| day P&L (realized + unrealized) | <= -4% of equity | soft stop: only the quota trade (if still due) or A+ TAKEs |
| day P&L, code limit `daily_loss_limit_pct` | <= -10% | broker rejects new entries (`day.new_entries_blocked`); report and stop |
| losses in a row | 3 | risk drops to 1% until a win |
| equity <= $465 (within 3% of the halt level) | | half size on every new trade |
| ACCOUNT HALT: equity <= $450 (-10% from $500 start) | code-enforced, sticky | `day.account_halted`: no buys at all (quota skipped); manage/exit only; report HALTED; only the human resets |
| drawdown from equity peak | -8% | A+ TAKEs only; escalate once for a review |
| new trades per cycle | max 2 (usually 0 or 1) | |
| options positions | max 1 open | |
| crypto exposure | max 45% of equity combined | |
| same-theme positions (e.g. 2 chip stocks, BTC+ETH) | count as one for risk | |

## Daily trade quota and green-day protection (user rules)

`status --json` has `day:{trades_today, quota_met, quota_due, day_pnl,
day_pnl_pct, new_entries_blocked, block_reason}` and rules
`min_trades_per_day:1, quota_cutoff_et:"14:00", daily_loss_limit_pct:10,
profit_protect_et:"15:45"`.

Goal: at least ONE trade every US market day, and a green day by the close.
More trades are fine if each passes the normal TAKE gate.

1. Before 14:00 ET: trade normally. Only TAKE-gated setups.
2. If `day.quota_due` is true (>= 14:00 ET, no trade yet today) and no TAKE
   setup exists, take ONE quota trade:
   - The single best candidate scanned today; prefer a liquid large-cap
     stock or ETF (SPY, QQQ, mega caps) as a `day` trade.
   - Stop <= 15% but much tighter in practice: ~1x 5-minute ATR / below the
     last 5m swing low, usually 0.3-1.0%. Target >= 1.5R, flat by 15:55.
   - Relaxed gate: sim `ev_r > -0.05` in BOTH methods and
     `p_stop_first < 0.55` (instead of TAKE).
   - If nothing passes: the smallest-risk liquid ETF day trade (SPY or QQQ)
     with a tight stop, still run through the sim and quote it.
   - HALF normal size (risk 1% of equity, $5 on $500).
   - `paper.py buy ... --strategy day --quota --reason "QUOTA trade; ..."`.
3. Never break the 15% rule or the daily loss limit to meet the quota. If
   `day.new_entries_blocked` is true, the quota is waived: report and stop.
4. Honesty: a quota trade is often lower quality than a gated trade. That is
   why it is half size and day-only. Say so in the cycle report.
5. Green-day protection: once `day.day_pnl_pct >= 2`, tighten every stop
   toward breakeven (never below the current stop). After the quota is met
   AND the day is green, only take A+ TAKEs (ev_r >= 0.25 both methods,
   p_stop_first <= 0.40). At 15:45 ET paper.py moves stops to breakeven if
   day_pnl > 0; at 15:55 it flattens `day` positions.

## Typical stop distances (inside the 15% cap)

| strategy | normal stop | why tighter than 15% |
|---|---|---|
| day | 0.5-3% | intraday noise is small; wide stops = no edge |
| swing | 3-8% | overnight gaps can jump the stop; leave room under 15% |
| crypto | 4-12% | 24/7 vol; use 1.5-2x daily ATR |
| options | 10-15% of premium | premium moves 3-10x the stock; see trading-options |

## Stop management (all strategies)

1. At +1R: move stop to breakeven (entry) or just below the last higher low.
2. At +2R or target: sell at least half (`sell SYM --qty half`), trail the
   rest below the prior swing low (swing/crypto) or prior 5m bar low (day).
3. Time stop: if the trade has not moved +0.5R within its planned horizon,
   exit. Dead money ties up the 5 slots and the 50% cap.
4. Never average down. Never loosen a stop (long: never lower; short: never
   higher). Never re-enter the same symbol the same day after a stop-out
   unless a NEW setup triggers.

## When NOT to trade (any one = stand aside)

- No named setup, or the sim says SKIP.
- First 15 minutes of the regular session (9:30-9:45 ET) for new stock buys.
- No new day trades after 15:30 ET; no new swing/options buys in the last
  15 minutes unless planned.
- Earnings for that stock before your planned exit (swing/options).
- Within 30 min before / 60 min after FOMC, CPI, NFP, PCE releases.
- Spread > 0.5% of price (stocks) or > 5% of premium (options).
- Price < $5 stock, or volume too thin to exit (< 1M shares/day avg).
- Data stale, missing, or tools disagree → escalate or skip.
- Account limit hit (table above). After a big win too: no revenge, no
  euphoria trades. Boredom is not a setup.

## Failure modes that kill small accounts

1. Moving or removing stops ("it will come back"). Forbidden by code.
2. Oversizing to "make it worth it" on $500. Size from risk, not hope.
3. Revenge trading after a loss. 3 losses in a row = risk cut to 1%.
4. Buying cheap far-OTM options/lottery tickets. Theta and IV eat them.
5. Holding a day trade overnight because it is red. Day = flat by 15:55.
6. Chasing: entering > 1R above the planned trigger. Skip it.
7. Correlated bets: three tech longs = one big bet.
8. Holding through earnings or a binary event with options (IV crush).
9. Ignoring the sim because the story is good. The gate is mandatory.

## Escalate to the master brain (limited per day; spend wisely)

`python3 .claude/skills/ask-master-brain/ask.py "<one precise question + the numbers>"`

Escalate when:
- News is ambiguous or macro (Fed, tariffs, guidance cut, halt, lawsuit,
  M&A) and could change the trade.
- An earnings read is needed (beat/miss quality, guidance, the reaction).
- You need multi-source web research or an options chain/IV/greeks check.
- Tools disagree (scanner says breakout, news says downgrade; sim TAKE but
  `portfolio` CVaR is high).
- Drawdown review, or any rule seems to conflict with another.
If you get a 429 (cap reached): do NOT trade the ambiguous idea. Skip it.
Max 1 escalation per cycle.

## Journal format (in the sell/buy reason, and in the cycle report)

`setup | entry/stop/target | sim: ev_r b/g, p_stop, cvar95 | size $, risk $ (% eq) | exit reason | R result | lesson`
Weekly: `trades --limit 50 --json` → win rate, avg win R, avg loss R,
expectancy = win% * avgWinR - loss% * avgLossR. If expectancy < 0 over 20+
trades in a strategy, stop trading that strategy and escalate for review.

## Short selling (very high confidence only)

The owner allows shorts only when confidence is very high. Default answer: no short.
Broker limits (code): stocks/ETFs only, regular session only, max 2 shorts open,
<= 20% of equity each, stop <= 15% ABOVE the fill, 100% cash collateral.

Consider a short ONLY if ALL hold:
- Clear downtrend or breakdown: price below support / prior day low / 20-day
  closing low, lower highs and lower lows (daily for swing, 5m for day).
- Weak relative strength: down more than SPY today and over 5-20 days.
- The negative catalyst is already public (guidance cut, downgrade, failed
  breakout on news) - never short ahead of an unknown.
Never short: into earnings or a scheduled event inside the hold, meme names,
high short interest or low float (squeeze risk), price < $10, or against a
strong SPY uptrend (SPY above a rising 20-day average and green today).

Commands (stop ABOVE entry, target BELOW):
```bash
python3 .claude/skills/trading-sim/sim.py trade SYM --side short --entry E --stop S --target T --horizon day|Nd --type stock --json
python3 .claude/skills/trader-paper/paper.py short SYM --dollars D --stop S --target T --strategy day|swing --reason "..."
python3 .claude/skills/trader-paper/paper.py cover SYM --reason "..."
```
- Gate: `--side short` uses the STRICT gate (ev_r >= 0.30 in both methods,
  p_stop_first <= 0.35, cvar95 <= 10). Verdict TAKE is mandatory; no relaxed
  or quota gate ever applies to a short.
- Size: HALF of a long - risk 1% of equity; `stop_pct = (stop - entry) / entry`;
  `dollars = risk / stop_pct`, capped at 20% of equity.
- Reason quotes sim numbers: `"breakdown SYM short; sim ev_r b=0.36 g=0.31 p_stop=0.30 cvar95=4.2%; risk $4.90 (1.0% eq)"`.
- Manage: at +1R move the stop DOWN to entry; trail above the prior swing
  high; cover on a reclaim of the broken level, a time stop, or any squeeze.
- R for a short = (entry - exit) / (stop - entry). Tag every short lesson
  `--tags short`.

## Learning loop (skill `trading-memory`)

A mistake you do not write down, you repeat. Every cycle:
1. Read `memory` in the cycle context first. `AVOID` setup/strategy (>= 5 trades,
   negative expectancy) = do not trade it. `FAVOR` = prefer it. Active
   rules-of-thumb are rules. Cite the lesson id in the buy reason when one applies.
2. After managing positions: `python3 .claude/skills/trading-memory/memory.py review --json`,
   then ONE lesson per closed trade:
   `python3 .claude/skills/trading-memory/memory.py add --kind mistake|lesson|pattern --trade-id ID --setup S --text "..."`
   Text = what happened (R, trigger) + why, against the sim numbers (p_stop, ev_r)
   + what to do differently. `mistake` = a rule/process broke or the stop was badly placed.
3. Same lesson again → reuse the exact wording; repeats raise its count. Lessons
   seen >= 3 times get promoted (`memory.py promote --id ID`) into rules-of-thumb.
4. Daily review (after the close): `memory.py stats` → which setups earn, which bleed,
   where the sim was too optimistic. Start every buy reason with the setup name so
   stats can group it.
