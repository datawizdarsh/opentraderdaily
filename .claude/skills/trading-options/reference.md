# trading-options — reference

Not financial advice; paper-trading education. Long calls/puts only.

## 1. Contract basics

- One equity option contract = rights on 100 shares. Quoted premium is per
  share: $1.20 quote = $120 per contract.
- Call: right to buy at the strike until expiry. Put: right to sell.
- ITM call: stock > strike. ITM put: stock < strike. ATM: strike ~ price.
- Intrinsic (call) = max(0, S - K); (put) = max(0, K - S).
  Time value = premium - intrinsic. At expiry time value = 0.
- Max loss for a long option = premium paid (here capped earlier by the 15%
  stop, gaps aside). No margin is needed to buy options.
- Put-call parity (European, no dividends): C - P = S - K*e^(-rT). It ties
  call and put prices together; a "cheap" call usually means a cheap put too
  (low IV), not a free lunch.

## 2. Black-Scholes intuition (what drives premium)

Inputs: stock price S, strike K, time T (years), rate r, implied vol sigma,
dividends. Rules of thumb:
- ATM premium ~ 0.4 * S * sigma * sqrt(T). Stock $25, IV 40%, 30 days
  (T = 0.082): 0.4 * 25 * 0.40 * 0.287 = $1.15.
- Expected 1-sd move over T ~ S * sigma * sqrt(T): $25 * 0.40 * 0.287 =
  $2.87 in 30 days; per day ~ S * sigma / sqrt(252) = $0.63 (2.5%).
- ATM delta ~ 0.5 (slightly above for calls). Delta of an ITM call rises
  toward 1 as expiry nears or as IV falls; OTM delta falls toward 0.
- Rough strike-for-delta guide for 30-45 DTE, IV 30-50%: strike ~5% ITM
  gives delta ~0.65-0.75; ~10% ITM ~0.80-0.90; ATM ~0.50-0.55;
  5% OTM ~0.30-0.40. Verify with a chain when possible.

## 3. Theta decay curve

Time value decays roughly with sqrt(T): halving the days left does not halve
the value; most value is lost in the final weeks. Approximate ATM time value
remaining vs days left, as a share of the 60-day value:
60d 100%, 45d 87%, 30d 71%, 21d 59%, 14d 48%, 7d 34%, 3d 22%, 1d 13%.
So daily theta as % of premium roughly: 60 DTE ~0.8%/day, 30 DTE
~1.7%/day, 14 DTE ~3.5%/day, 7 DTE ~7%/day, 1-2 DTE 20-50%/day for OTM.
Weekends: theta accrues over calendar days; quotes often price weekend decay
into Friday afternoon. Holding a long option Friday → Monday costs ~3 days
of theta.
ITM options carry less time value, so the same $ theta is a smaller %. OTM
options are 100% time value: they decay fastest in %.

## 4. Implied volatility and IV crush

- IV is the market's expected annualized volatility implied by the price.
  High IV = expensive options. IV rank/percentile compares current IV with
  its own past year.
- Before earnings and other scheduled events, IV rises (event premium).
  After the event, IV collapses ("crush"), often 30-60% of the pre-event
  level for front-month options. Vega x IV drop can exceed the gain from a
  correct directional move. Example: call $2.00, vega $0.04, IV falls from
  80 to 45 (-35 pts) = -$1.40 from vega alone; the stock must move enough
  to make up $1.40 through delta before you profit.
- The market's "expected move" for an event ~ ATM straddle price. Long
  options profit only if the realized move beats that — on average it does
  not. Hence: never hold long options through earnings here.

## 5. Gamma

Gamma makes long options convex: gains accelerate as the stock moves your
way, losses decelerate. Near expiry ATM gamma is huge: the option swings
from worthless to valuable on small moves — exciting, and incompatible with
a 15% stop. 21-60 DTE keeps gamma moderate and premium behaviour closer to
delta x stock move.

## 6. Converting a chart stop into a premium stop (worked)

Stock $25.40, setup stop $25.05 (1.4% stock risk), target $26.10 (2R).
Call: strike $24 (5.5% ITM), 35 DTE, premium $1.95 (intrinsic 1.40 + time
0.55), delta ~0.72, spread $1.93/$1.97 (2%).
- prem_stop = 1.95 - 0.72 * 0.35 = 1.70 → premium risk 12.8% (<= 15% OK).
- prem_target = 1.95 + 0.72 * 0.70 = 2.45 → +25.6%; R:R ~2.0.
- Theta ~$0.012/day (0.6%/day): small vs the setup's 1-3 day horizon.
- Risk per contract = (1.95 - 1.70) * 100 = $25 = 5% of $500 → above the
  4% cap → SKIP, or find a cheaper (lower-priced) underlying. This is
  typical: on $500, workable option trades are rare.
Same stock, 10% OTM weekly at $0.12: the 15% stop is $0.018 — below the
penny-wide spread's noise. Unworkable by construction.

## 7. Liquidity

- Spread % = (ask - bid) / mid. Paper buys fill at the ask (or last + 1%),
  so a 6% spread starts the trade -3% vs mid, a fifth of the 15% stop.
- Open interest = contracts outstanding; volume = contracts traded today.
  OI >= 500-1000 and volume >= 100 keep spreads tight.
- Prefer monthly expiries (third Friday): deepest liquidity.

## 8. Exercise and assignment details

- American-style equity/ETF options: exercisable any business day. Index
  options like SPX are European and cash-settled (not used here).
- Early exercise of a call is rarely rational (it throws away time value),
  except sometimes deep-ITM calls the day before an ex-dividend date. As a
  holder you simply sell instead.
- OCC exercise-by-exception: >= $0.01 ITM at expiry auto-exercises unless
  the holder instructs otherwise. A long call exercised = buy 100 shares at
  the strike; a long put exercised = sell 100 shares at the strike (would
  create a short position if you did not own them). Both are impossible or
  forbidden in this account: always close by 10 DTE.
- Pin risk / after-hours moves on expiration day make holding to the bell
  dangerous even for holders.
- Corporate actions (splits, special dividends, mergers) adjust contracts;
  the symbol may change. Avoid names with pending deals.

## 9. Long puts as the bearish tool

- No shorting is allowed; a long put gains as the stock falls and risks only
  the premium (and here, at most 15% of it via the stop).
- Puts on index ETFs are often pricier (skew: downside IV > upside IV).
- Bearish setups need the same objectivity: break below the opening-range
  low with volume, close below the 20-day low, failed breakout back inside
  the base. Stocks fall faster than they rise, but short-covering rallies
  are violent: keep the stock-equivalent stop tight and above structure.

## 10. Settlement and hours

Options settle T+1. Regular trading 9:30-16:00 ET; some broad ETF options
trade until 16:15, but the paper broker fills only in the regular session.
Option quotes on free feeds can be stale: if the quote time is old or bid/ask
missing, do not trade.
