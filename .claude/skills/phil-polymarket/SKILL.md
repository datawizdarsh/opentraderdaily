---
name: phil-polymarket
description: >-
  Phil (Polymarket) PAPER prediction-market desk. Scans open Polymarket
  Yes/No markets from the public read-only API, quotes the live order book,
  places SIMULATED bets on a separate $500 paper bankroll (walks the real ask
  book + slippage + taker fee), settles them when markets resolve, and scores
  calibration (Brier vs the market). Hard caps in code: 15% of bankroll per
  bet, 10 open bets, halt at $450, edge >= 0.03 required. No wallet, no keys,
  no real orders, ever. Use when Phil / Hermes or the user says "Polymarket",
  "prediction market", "Phil bet", "phil status", "settle Phil", "scan
  markets", "Brier score", or runs dashboard/phil-pm.md.
---

# phil-polymarket

Paper-only. Python 3.11 stdlib. The only network traffic is HTTP GET to
`gamma-api.polymarket.com` and `clob.polymarket.com` (public, no keys).
Nothing here can place a real order or move money.
Data: `trader/phil-pm/` (`account.json`, `bets.jsonl`); env `TRADER_PHIL_PM_DIR` overrides.
Derived from https://github.com/bennyjo/phil (Apache-2.0), modified: see `NOTICE`, `LICENSE-phil`.

## Commands (project root; every command takes `--json`)

```
P=".claude/skills/phil-polymarket/phil_pm.py"
python3 $P init --balance 500                      # once; refuses if the account exists
python3 $P settle --json                           # settle resolved markets, credit payouts
python3 $P status --json                           # bankroll, equity (marked), open bets, P&L, Brier
python3 $P status --no-mark --json                 # same, offline (open bets at cost)
python3 $P markets --limit 20 [--query fed] [--max-days 14] --json   # open Yes/No markets
python3 $P quote MARKET_ID --stake 25 --json       # book for YES and NO, fill, min prob to bet
python3 $P place MARKET_ID YES|NO --stake 25 --prob 0.62 --reason "why" --json
python3 $P bets --limit 20 [--status open|settled|all] --json
```

Exit codes: 0 ok, 2 bet rejected by a cap (`{"ok": false, "rejected": "..."}`), 1 error.

## Rules enforced in code (ledger.py, protected — do not edit)

- Stake <= 15% of bankroll (lower of book and marked equity), <= cash, >= $1.
- At most 10 open bets; one open bet per market.
- No new bets once equity <= $450 (90% of the $500 start) — same as the main account.
- `--prob` is required (your honest probability that YOUR side wins).
  edge = prob - all-in cost per share (ask + $0.005 slippage + taker fee); edge < 0.03 is rejected.
- Fill walks the live ask book; no partial fills; entry price must be 0.02-0.95;
  below the book's min_order_size is rejected.
- Market must be open, accepting orders, Yes/No, and close more than 20 minutes from now.
  Short-term "Up or Down" coin-flip markets are banned.

## Settlement and score

- Closed market with a side priced >= 0.99: that side wins, $1 a share. Loser pays 0.
- 50/50 resolution: $0.50 a share, after a 48 h grace. No prices: stake returned (void).
- Brier = mean (prob - outcome)^2 over won/lost bets (lower is better, 0.25 = coin flip).
  `market_brier` uses the ask you paid; `skill = market_brier - brier` (> 0 = you beat the market).
  `calibration` buckets your probabilities by tenths with the actual hit rate.

## Tests

`python3 .claude/skills/phil-polymarket/test_phil_pm.py` (offline, fixture data).
