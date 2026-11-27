# trading-daytrading — reference

Not financial advice; paper-trading education.

## 1. Why the opening range works (and when it doesn't)

The first 15 minutes concentrate overnight news, market-on-open orders and
retail reaction. A 5-minute CLOSE above the range high says buyers absorbed
the opening supply. It works best on stocks "in play" (catalyst, gap,
relative volume >= 1.5-2x) in a market that is not falling. It fails most on:
- low relative volume (no one cares),
- wide ranges (> 3%: the midpoint stop is too far; R:R collapses),
- days when SPY reverses its own opening range,
- lunch-time breakouts (thin books, stop runs),
- stocks gapping > 10% (exhaustion risk; often fade).
A closing-basis trigger (bar close, not a wick) filters many fakeouts at the
cost of a slightly worse entry. That trade-off is intentional.

## 2. Stops for day trades

- **Range midpoint** (default): if price falls back to the middle of the
  opening range, the breakout has failed. Typical 0.5-1.5% on liquid names.
- **Range low**: wider, higher win rate, worse R. Use only when <= 2%.
- **ATR-based**: `exit.py plan --stop atr:1.5` uses the session's 5m ATR.
  1.0-1.5x 5m ATR is a common noise buffer.
- **Minimum**: never < 0.3% or < 3x the bid/ask spread. Spread + slippage
  (paper: 0.05% each way) is a fixed cost; a 0.2% stop loses ~50% of R to
  costs.
- **Maximum**: 3% for a day trade. If structure needs more, it is not a day
  trade.

## 3. Targets

- 2R default; 1.5R minimum. A day trade's expected range is limited: a
  stock with a 3% average daily range rarely gives 6% after a 15-minute
  breakout. Sanity check: target distance <= ~70% of the stock's average
  daily range remaining.
- Prior day high, premarket high, round numbers and the 20-day high are
  natural profit-taking zones; if one sits before 1.5R, skip the trade.

## 4. VWAP (concept)

VWAP = cumulative (price x volume) / cumulative volume since the open.
Institutions benchmark fills against it. Long-side practice: prefer longs
above VWAP; a breakout far above VWAP (> 2x ATR) is extended. The desk tools
do not compute VWAP; if needed, reason from the 5m bars or skip the filter.

## 5. Market internals and context

- SPY/QQQ direction sets the tide: ~60-70% of large-cap stocks move with the
  index on a given day.
- Gap days: gap up + holds above the opening range = strength; gap up then
  breaks the range low = gap-fill risk (avoid longs).
- Friday afternoons and pre-holiday sessions: thinner, more random.
- Early closes (1:00 p.m. ET): `paper.py market` shows `next_close`. The
  broker's automatic flatten is specified at 15:55 ET, which is after an
  early close, so sell `day` positions yourself by 12:55 ET. Shift all
  session windows 3 hours earlier.

## 6. Halts and news shocks

LULD halts pause trading for 5+ minutes when price moves outside bands. A
halted stock can reopen far past your stop. Never enter a stock that halted
today; if a held stock halts, the stop will fill wherever it reopens
(`gap:true`). News during a trade: if it is material and unclear, exit
first, then escalate.

## 7. PDT details (historic and current)

- Old FINRA Rule 4210 PDT: 4+ day trades within 5 business days in a margin
  account (and > 6% of trades) flagged the account; it then required
  $25,000 minimum equity to keep day trading.
- FINRA removed the $25,000 minimum (Regulatory Notice 26-10, effective
  June 4, 2026; firms may phase in until Oct 20, 2027). Brokers may still
  impose their own limits; trader-risk has an optional `pdt_guard`.
- Cash accounts were never subject to PDT but are limited by settlement
  (T+1 for stocks since May 28, 2024): using unsettled sale proceeds to buy
  and then selling before settlement is a good-faith violation.

## 8. Quota trades: honest framing

The user requires at least one trade per market day. Markets do not offer a
good setup every day; a forced trade has lower expectancy than a gated one.
Mitigations: half size, liquid ETF/mega-cap, tight structural stop, flat by
15:55, relaxed (not absent) sim gate. Expect quota trades to be near
breakeven on average after costs; their job is to satisfy the rule cheaply.
