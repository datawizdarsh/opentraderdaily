---
name: trading-options
description: >-
  Options Trading Pack. Expert rules for buying long calls and long puts
  (no selling, no spreads, no margin) on the $500 paper account: greeks
  (delta, gamma, theta, vega), the theta decay curve, implied volatility and
  IV crush, OCC symbols, exercise and assignment, why a 15% premium stop is
  very tight and which strikes, expiries and holding periods make it
  workable (in-the-money, 21-60 days to expiry, 1-5 day holds), converting
  a chart stop into a premium stop, liquidity filters, the trading-sim gate
  and contract sizing. Use when the user or TradingBot says "options",
  "calls", "puts", "buy a call", "buy a put", "strike", "expiry", "DTE",
  "greeks", "delta", "theta", "IV crush", "implied volatility", "OCC
  symbol", "leverage play", or wants a bearish trade without shorting.
---

# trading-options

Long calls (bullish) and long puts (bearish) only. Options are the
LOWEST-priority strategy on a $500 account: the contract size and the 15%
premium stop make most trades unworkable. Skipping is the normal outcome.
Always follow `trading-playbook`. Not financial advice. Theory and worked
math: `reference.md`.

## Commands (project root)

The variables (P, S, SC...) are shorthand: each command runs in a fresh shell, so type the full path, e.g. `python3 .claude/skills/trader-paper/paper.py status --json`.

```bash
P=".claude/skills/trader-paper/paper.py"; S=".claude/skills/trading-sim/sim.py"
NW=".claude/skills/trader-news/news.py"
python3 $P market --json                               # options fill only in "regular"
python3 $P quote AAPL AAPL261218C00200000 --json       # underlying + contract (bid/ask if available)
python3 $NW --tickers AAPL --hours 72 --all --json     # earnings / events inside the hold?
python3 $S trade AAPL261218C00200000 --entry 1.20 --stop 1.02 --target 1.56 --horizon 3d --type option --json   # OCC symbol is parsed automatically
python3 $S trade AAPL --entry 25.40 --stop 25.05 --target 26.10 --horizon 3d --type stock --json   # underlying check
python3 $P buy AAPL261218C00200000 --qty 1 --stop 1.02 --target 1.56 --strategy options --reason "..."
python3 $P sell AAPL261218C00200000 --reason "..."
```

(`--option-spec call,STRIKE,YYYY-MM-DD` is only needed when you pass the
underlying symbol instead of the OCC symbol.) Prices in option commands are PREMIUM per share
(x100 per contract).

## OCC symbol (how Yahoo and the paper broker name a contract)

`ROOT + YYMMDD + C|P + strike*1000 (8 digits)`.
`AAPL261218C00200000` = AAPL, 2026-12-18, Call, $200.00.
`F270115P00011500` = F, 2027-01-15, Put, $11.50.
Standard monthly expiry = third Friday. Validate any symbol you build with
`paper.py quote`; no quote = does not exist or no data → skip.

## Greeks in one table (long option holder's view)

| greek | meaning | for you |
|---|---|---|
| delta | $ change in premium per $1 move in stock (call 0..1, put 0..-1) | also ~ rough probability of expiring ITM |
| gamma | change in delta per $1 move | highest ATM near expiry: P&L swings violently |
| theta | $ premium lost per day, all else equal (negative for you) | daily rent; accelerates near expiry |
| vega | $ change per 1 point of implied vol | IV falling hurts you even if stock is flat |
| rho | rates sensitivity | negligible for short holds |

Premium = intrinsic value (ITM amount) + time value (all of an OTM premium).
Only time value decays.

## Why 15% of premium is a very tight stop

Leverage = delta x stock price / premium. Example: stock $25, 30-DTE
at-the-money call ~$1.15, delta 0.53 → leverage ~11x. A 15% premium loss
($0.17) happens on a ~1.3% stock move, or ~8 days of theta, or the spread
alone ($0.05 = 4%). Far-OTM and weekly options hit -15% within minutes.

What makes it workable (all required):
1. **In the money**: delta 0.60-0.80 (call strike ~3-8% below price; put
   ~3-8% above). More intrinsic, less theta %, less IV sensitivity.
2. **21-60 DTE at entry**: theta per day is a small % of premium. Never
   0DTE or weeklies. Exit by 10 DTE no matter what.
3. **Short hold: 1-5 sessions**, entered on a day/short-swing setup with a
   TIGHT structural stop on the stock (about 1-2%).
4. **Tight market**: spread <= 5% of mid (prefer <= 3%), open interest >=
   500 (prefer 1000+), contract volume today >= 100.
5. **No event inside the hold**: no earnings, FDA, FOMC/CPI for the
   underlying's sector. IV crush can take 20-50% of premium overnight.
6. **IV not elevated**: if implied vol is far above the stock's normal
   (e.g. right before earnings), skip.

## Account-size reality ($500)

- 1 contract = premium x 100. Risk per contract at a 15% stop =
  premium x 15. With the 4% options risk cap ($20): premium <= ~$1.33.
  With a tighter premium stop (e.g. 10%): premium <= $2.00. Position cap
  45% of equity → premium <= $2.25 in any case.
- So realistic underlyings trade around $8-$40 with liquid option chains.
  Most ideas will fail this filter: SKIP, do not go OTM to make it cheap.
- Max 1 open option position. `contracts = floor(risk$ / ((prem - stop_prem) * 100))`;
  0 → SKIP.

## Procedure (call example; puts mirror it)

1. **Underlying setup** from `trading-daytrading` or `trading-swing` with a
   stock stop and target (R:R >= 2). Puts: only when SPY regime blocks
   longs AND the stock broke below its opening-range low / 20-day low on
   volume, or after a clear failed breakout.
2. **Pick contract**: 21-60 DTE monthly, delta 0.60-0.80 (strike 3-8% ITM).
   If you cannot verify delta, spread or OI → escalate once for a chain
   check, or SKIP.
3. **Convert the stock stop to a premium stop**:
   `prem_stop = prem - delta * (stock_entry - stock_stop)` (calls; for puts
   use `stock_stop - stock_entry`). Then:
   - if `(prem - prem_stop)/prem > 0.15` → the option would hit -15% before
     the chart is wrong → SKIP (or pick a deeper ITM strike and recompute).
   - if under 0.08 → spread noise will trigger it; widen to 0.10 only if
     the chart allows, else SKIP.
4. **Target**: `prem_target = prem + delta * (stock_target - stock_entry)`,
   min +2x the premium risk (e.g. 15% risk → >= +30%).
5. **Gate**: run BOTH sims (option and underlying). TAKE required on the
   option sim; the underlying sim must not be SKIP for p_stop_first >= 0.5.
6. **Size**: contracts formula above. Usually 1.
7. **Buy**: `paper.py buy OCC --qty N --stop prem_stop --target prem_target
   --strategy options --reason "ITM call on <setup>; d=0.70 DTE=35;
   sim ev_r b=X g=Y p_stop=Z cvar95=W%; risk $R (P% eq)"`.

## Managing an open option (each cycle)

| state | action |
|---|---|
| premium +15% (1R) | `modify --stop <entry premium>` |
| premium +30% / target | broker sells; or sell and do not re-buy |
| underlying hits its own stock stop first | sell now (do not wait for premium stop) |
| 2-3 sessions, not working | time stop: sell (theta is rent) |
| DTE <= 10 | sell, always |
| earnings/event announced inside hold | sell before it |
| never | hold to expiry, exercise, average down, roll down |

## Exercise, assignment, settlement

- You buy options, so you are never assigned. Assignment happens to sellers.
- Equity options are American-style (exercisable any day). At expiry OCC
  auto-exercises contracts >= $0.01 ITM. Exercising a call needs 100 x
  strike in cash ($1,150 for an $11.50 strike) — this account cannot. So
  always sell to close before expiry. The paper broker expires options held
  to expiry; do not rely on that.
- Selling an option before expiry captures intrinsic + remaining time value,
  which beats exercising almost always.
- Options settle T+1. They trade 9:30-16:00 ET (paper: regular session only).

## When NOT to buy options

- Any item in "what makes it workable" fails.
- Earnings within the hold or within 5 sessions (IV pumped, then crushed).
- Underlying setup is mediocre ("options will make it worth it" = no).
- The cheap OTM "lottery ticket" urge. Low price != cheap.
- Last 15 minutes or first 15 minutes of the session (spreads widen).
- Already 1 option position open.

## Failure modes

1. Buying OTM weeklies: theta + gamma + spread = fast -15%. 2. Buying
before earnings and losing on IV crush while right on direction. 3. Wide
spreads: instantly -5% on entry. 4. Holding into the last 10 days. 5.
Ignoring that a 1% stock wiggle is a 10% premium wiggle. 6. Thinking a long
put is "shorting" — it is allowed; selling options is not.
