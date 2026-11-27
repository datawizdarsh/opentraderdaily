# trading-playbook — reference

Deep detail behind SKILL.md. Not financial advice; paper-trading education.

## 1. Expectancy, R and why small losses matter

- **R** = the dollar (or %) distance from entry to stop. A trade's result is
  measured in R: +2R = made twice what was risked.
- **Expectancy per trade** = `W * avgWin - L * avgLoss` (in R), W = win rate,
  L = 1 - W. A 40% win rate with 2R winners and 1R losers:
  `0.4*2 - 0.6*1 = +0.2R` per trade. A 60% win rate with 0.5R winners and
  1R losers: `0.6*0.5 - 0.4*1 = -0.1R`. Win rate alone means nothing.
- **Breakeven win rate** for payoff `b` (avgWin/avgLoss) = `1 / (1 + b)`.
  b = 2 → 33.3%; b = 1.5 → 40%; b = 1 → 50%. Costs (slippage 0.05% stocks,
  0.1% crypto, option spreads) push this up. A 1% day-trade stop with 0.1%
  round-trip slippage loses 0.1R to costs on every trade.
- **Drawdown math**: a loss of x needs a gain of `x/(1-x)` to recover.
  -10% → +11.1%, -20% → +25%, -33% → +50%, -50% → +100%. This is why the
  15% per-trade cap and 2% risk per trade exist.

## 2. Risk of ruin and Kelly

- Kelly fraction for a bet with win prob p and payoff b: `f* = p - (1-p)/b`.
  p = 0.45, b = 2 → f* = 0.175 (17.5% of equity risked per trade). Full
  Kelly has brutal drawdowns and assumes you know p and b exactly (you
  don't). Professionals use 1/4 to 1/2 Kelly, and cap it far lower in
  practice. Our 2% base is well under half-Kelly for any realistic edge.
- `sim.py ruin --balance 500 --risk-pct 2 --win-rate 0.45 --payoff 2`
  estimates P(drawdown 25%/50%) and ruin; compare 2% vs 5% risk to see why
  sizing up on a small account is how small accounts die.
- Losing streaks are normal: at a 45% win rate, P(5 losses in a row
  somewhere in 100 trades) is very high (> 80%). Plan for it: 5 x 2% = -10%,
  survivable. 5 x 10% = -41%, not.

## 3. Sizing details

- Size from the stop, not from conviction. Same $ risk, different share
  counts: tight stop → more shares; wide stop → fewer.
- On $500 the 50% position cap often binds before the risk budget (tight
  day-trade stops). That just means the trade risks less than 2%. Fine.
- Fractional shares/crypto are allowed (6 dp) so `--dollars` is precise.
- Options come in 100-multiplier contracts: one $1.20 contract costs $120.
  At a 15% premium stop it risks $18 = 3.6% of $500. That granularity is why
  options get a 4% cap and are the lowest-priority strategy here.
- **Gap risk**: the stop is a market order when touched. A stock that
  closes at 50 with a 47 stop and opens at 44 fills near 44 (-12%), not 47.
  Paper broker records `gap:true` when the loss beats the rule. The defence
  is (a) normal swing stops at 3-8% so a gap still lands inside 15%,
  (b) no earnings/binary events in the holding window, (c) smaller size on
  Friday swing entries (weekend news).
- **Correlation**: SPY, QQQ, NVDA, AMD, SMH move together; BTC and ETH have
  ~0.8 daily correlation. Two correlated positions at 2% risk each are close
  to one 4% bet. `sim.py portfolio` shows the joint 1-day VaR/CVaR; if
  account CVaR95 > 6% of equity, do not add.

## 4. Checklists

### Pre-session (first cycle of the day)
1. `market --json`: regular session today? early close? (holidays handled).
2. `status --json`: equity vs peak, open positions, stops, day P&L, quota.
3. Overnight: `news.py --tickers <held symbols> SPY QQQ --hours 16`.
4. Macro calendar risk (FOMC/CPI/NFP/PCE today?) — if unknown and you plan
   to trade near 8:30 or 14:00 ET, escalate once.
5. Daily scan (swing candidates) on a focused list (see trading-swing).

### Pre-trade (every trade) — all must be YES
1. Named setup from a strategy pack?
2. Session allows this instrument?
3. Entry, stop, target written; stop_pct <= 15% and within the strategy's
   normal range; target >= 1.5R (day) / 2R (others)?
4. No earnings/binary event before planned exit?
5. Spread/liquidity OK?
6. Sim verdict TAKE (or quota relaxed gate, quota only)?
7. Account limits OK (open risk, day P&L, slots, crypto cap, options cap)?
8. Size computed and rounded down?

### Post-trade
1. Exit reason recorded in the sell `--reason`.
2. R multiple computed: `(exit - entry) / (entry - stop)`.
3. Did I follow the plan? (Y/N). Rule breaks matter more than P&L.

## 5. Stop-management detail

- **Breakeven at +1R** reduces the variance; it also stops you out of some
  winners. That trade-off is accepted on a small account.
- **Trailing**: swing — below the most recent higher low on the daily chart,
  or close - 2x ATR(14); day — below the prior completed 5-minute bar low
  after +1.5R; crypto — close - 2x daily ATR.
- **Partial exits**: selling half at 2R and trailing the rest locks in a
  minimum +1R on the trade (if the trail stop is at breakeven or better).
- **Time stops**: day trade not working by 60-90 minutes after entry → exit.
  Swing not +0.5R in 5-7 sessions → exit. Option not working in 2-3 sessions
  → exit (theta is a daily cost).

## 6. Psychology rules (what 20 years teaches)

- The plan is made when calm; the trade is executed when emotional. So the
  plan wins every argument.
- Accept small losses fast. The big loss always started as a small loss
  that was not taken.
- Flat is a position. Most good traders sit out most of the time.
- After 3 losses: cut size, not rules. After a big win: same size, same rules.
- Never trade to "make back" a loss today. Today's P&L is noise; the
  process over 100 trades is the signal.
- The daily quota rule is a user requirement, not an edge. It is half size
  and day-only to contain its cost.

## 7. Escalation question templates (keep them precise, include numbers)

- "News check: NVDA -4% premarket on headline '<headline>'. I hold 1.2 sh,
  entry 180.10, stop 172.00. Is this a thesis-breaking event or noise? Any
  earnings or guidance date in the next 10 days?"
- "Earnings read: AMD reported last night. Summarize revenue/EPS vs
  consensus, guidance, and the after-hours reaction. Is a swing long reasonable
  this week or is it a gap-and-fade setup?"
- "Options chain: I want a 21-45 DTE call on F with delta 0.6-0.75, premium
  <= $1.30, spread <= 5% of mid, OI >= 1000. Give OCC symbols, IV, delta, and
  the next earnings date."
- "Tools disagree: sim TAKE on ETH-USD (ev_r 0.21/0.15) but news shows
  an exchange hack headline. Is there systemic risk this weekend?"
