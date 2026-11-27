# trading-swing — reference

Not financial advice; paper-trading education.

## 1. What a swing trade is

A trade that captures one "swing" of a trend: 2-15 sessions, decided on
daily bars, held overnight. You give up intraday precision and accept gap
risk in exchange for larger moves per unit of attention. Typical numbers for
liquid large caps: win rate 35-50%, winners 2-3R, losers ~1R (more on gaps).

## 2. Overnight gap risk and the 15% rule

The stop is not a guarantee. Stocks can open beyond it:
- Earnings gaps on large caps: commonly 5-10%, sometimes 15-25%.
- Macro shocks (surprise CPI, Fed, geopolitics): index gaps 1-3%, high-beta
  names 3-8%.
- Company events: FDA decisions, lawsuits, guidance cuts, secondary
  offerings (dilution) — 10-40%.
Hence: normal stops 3-8%, never > 10%, no earnings in the hold, half size on
Friday entries and in weak regimes. The paper broker marks `gap:true` when a
fill loses more than the rule; every gap fill is a journal lesson.

## 3. Setup mechanics in more detail

- **Breakout from a base**: price consolidates (the base) while volume
  dries up, then closes at a new 20-day high. Longer, tighter bases are more
  reliable. A breakout on volume >= 1.5x the 50-day average is better.
  Failed breakouts (close back inside the base within 1-3 days) are common:
  exit them quickly.
- **Bull flag**: a sharp advance (pole) followed by a tight, low-volume
  drift sideways/down (flag). The scanner's rule: > 10% over 10 sessions,
  then 5 closes within 5%. Entry on the break of the flag high; the flag low
  is the natural stop.
- **20-day average reclaim**: the 20-day simple average approximates the
  one-month trend. Reclaiming it after a pullback in an uptrend is a
  continuation buy; reclaiming it in a downtrend is often a bear-market rally.
- **Oversold bounce**: RSI(14, Wilder) < 30 means a statistically stretched
  decline. Mean reversion works best in stocks that are in a longer uptrend
  (above their 200-day average) and in index ETFs; it fails in stocks with
  broken fundamentals. Keep it small and quick.

## 4. Relative strength

Prefer the strongest stocks in the strongest sectors. A rough check: over
the last 20 sessions, the stock's % change beats SPY's and its sector ETF's
(XLK, XLF, XLE, XLV, SMH...). In a selloff, stocks that hold near highs are
the next leaders.

## 5. Stops and trails

- Initial stop below structure (breakout level, flag low, reclaim-day low)
  with ~0.5-1x ATR of buffer. Round numbers attract stops: place yours a few
  cents below the obvious level, not on it.
- Breakeven at +1R; after +2R trail under higher lows or close - 2x ATR.
- Never widen. If the daily close invalidates the setup, sell at the next
  opportunity even if the stop is not hit.

## 6. Earnings and events checklist

- `news.py` tags earnings items; `facts.py` shows report history (quarters
  are roughly 13 weeks apart, so the next report is ~91 days after the last
  one, reported within a similar week). If uncertain, escalate: "When does
  SYM report next?"
- Ex-dividend dates lower the price by roughly the dividend (small, but it
  can trip a tight stop on high-yield names).
- FOMC days (8 per year, 14:00 ET statement): avoid new swing entries in the
  final hours before the statement.

## 7. Position count and capital on $500

With a 45% cap and 2% risk, $500 supports ~2-3 swing positions at once.
Stocks above ~$200 are bought fractionally. Keep at least one slot and some
cash free for the daily-quota day trade.
