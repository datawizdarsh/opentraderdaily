# trading-crypto — reference

Not financial advice; paper-trading education. Spot, long only, no leverage.

## 1. Market structure

- Trades 24/7/365 across many venues (Coinbase, Binance, Kraken, OKX...).
  There is no single official price; Yahoo `BTC-USD` is an aggregated
  reference. Paper fills use it plus 0.1% slippage.
- Spot settlement on an exchange is effectively immediate (on-chain
  withdrawals take minutes to hours, irrelevant here). No T+1.
- No circuit breakers, no closing auction, no halts (exchanges can go down,
  which is worse: you cannot exit).
- Most volume is in perpetual futures ("perps"), not spot. Perps drive
  short-term price even if you trade spot.

## 2. Perpetual futures and funding (why spot traders watch them)

- A perp has no expiry; a funding payment (typically every 8 hours) keeps
  its price near spot. Positive funding = longs pay shorts (perp above spot,
  longs crowded). Negative = shorts pay longs.
- Very high positive funding + rising open interest + parabolic price =
  crowded leverage. A small drop triggers liquidations, which force market
  sells, which trigger more liquidations: a "long squeeze" or flush, often
  5-15% in minutes to hours.
- Negative funding during a selloff + price reclaiming the breakdown level
  often marks a short squeeze / flush bottom (setup C).
- The desk tools do not show funding or open interest; ask the master brain
  when a trade depends on positioning.

## 3. Weekends and CME gaps

- Weekend spot volume is a fraction of weekday volume; order books are thin,
  so wicks of 3-5% on BTC can happen on modest flows and run stops.
- CME Bitcoin futures trade Sun 18:00 to Fri 17:00 ET with a daily break.
  If spot moves over the weekend, CME reopens with a "gap" vs Friday's
  close. Traders watch for "gap fills"; it is a tendency, not a law.
- Stocks gap over weekends; crypto doesn't gap on its own feed but it can
  move a lot while stocks are closed, and crypto-related stocks/ETFs then
  gap on Monday.

## 4. Volatility facts

- BTC realized vol is commonly 40-70% annualized (daily ~2.5-4.5%); ETH
  ~1.2-1.5x BTC; SOL ~1.5-2.5x BTC. In crashes, daily moves of 10-20% occur.
- Volatility clusters: after a large move, more large moves are likely for
  days. The sim's block bootstrap preserves this; trust its CVaR in
  stressed periods.
- Daily ATR(14) proxy if no data: BTC 3%, ETH 4%, SOL 6%. A stop at 1.5-2x
  ATR = BTC 4.5-6%, ETH 6-8%, SOL 9-12%.

## 5. Correlations and macro

- In risk-off episodes crypto behaves like high-beta tech (Nasdaq). Strong
  dollar and rising real yields are headwinds; liquidity easing a tailwind.
- US data releases (CPI, NFP 8:30 ET), FOMC (14:00 ET), and big ETF flow
  days move BTC. Spot BTC/ETH ETF flows are reported after the US close.
- Alts have beta > 1 to BTC; in selloffs they fall harder and recover later.

## 6. Crypto-specific event risks

- Token unlocks (supply hitting the market), network upgrades/forks,
  outages (SOL has had network halts historically), exchange insolvency or
  hacks, stablecoin depegs (USDT/USDC), regulatory actions (SEC/CFTC suits,
  country bans), large holder movements ("whale" transfers).
- Any of these on a held symbol: exit first, ask the master brain second.

## 7. Position sizing examples ($500 equity, risk 2% = $10)

| symbol | entry | stop | stop % | dollars | qty |
|---|---|---|---|---|---|
| BTC-USD | 90,000 | 85,500 | 5.0% | $200 | 0.002222 |
| ETH-USD | 3,000 | 2,790 | 7.0% | $142 | 0.047333 |
| SOL-USD (half: $5) | 150 | 135 | 10.0% | $50 | 0.333333 |
(Prices illustrative only.) Total must stay <= 45% equity ($225).

## 8. Why the 15% rule still needs headroom

The paper broker's monitor checks stops about once a minute. In a flush,
price can move several % between checks; the fill happens at the current
price and is flagged `gap:true` if the loss exceeds 15%. A 12% max stop
leaves ~3% for that slippage; a 6% BTC stop leaves 9%.
