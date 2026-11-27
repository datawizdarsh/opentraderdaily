---
name: trading-memory
description: >-
  TradingBot's persistent memory. Turns closed paper trades into lessons,
  tracks per-strategy and per-setup results (win rate, R, expectancy,
  sim-predicted vs realized, quota trades, gaps), and builds a short digest
  that goes into every cycle prompt with AVOID/FAVOR flags and
  rules-of-thumb. Use when TradingBot or the user says "write a lesson",
  "review my trades", "what did I learn", "which setups work", "setup stats",
  "memory digest", "promote this lesson", "rule of thumb", or after any
  position closes.
---

# trading-memory

The bot learns only if every closed trade leaves a written lesson and the
lessons come back into the next decision. Python 3.11 stdlib, no network.
Data: `trader/memory/lessons.jsonl` (env `TRADER_MEMORY_DIR` overrides).
Trades are read from `trader/paper/trades.jsonl` (env `TRADER_PAPER_DIR`, as paper.py).

## Commands (project root; every command takes `--json`)

```
M=".claude/skills/trading-memory/memory.py"
python3 $M review --json                  # closed trades with no lesson yet
python3 $M review --date today --all --json   # all of today's closed trades (NY date)
python3 $M add --kind lesson|mistake|pattern|rule-of-thumb --text "..." \
    [--trade-id ID] [--setup NAME] [--symbol S] [--strategy day|swing|options|crypto] [--tags a,b]
python3 $M stats --json                   # per strategy / setup, quota, gaps, sim vs real
python3 $M digest [--max-chars 2500] [--json]   # the text injected as `memory` in each cycle
python3 $M promote --id L0007             # make it an active rule-of-thumb (needs count >= 3)
python3 $M retire --id L0007              # deactivate it
python3 $M list [--kind mistake] [--limit 20]
```
Exit codes: 0 ok, 2 rejected (bad input, promote refused), 1 error.

## How it works

- **Trade id** = `SYMBOL-YYYYMMDDTHHMMSS` of the sell fill (`review` prints it).
  One lesson per id; `review` hides ids that already have a lesson.
- **R** = (exit - entry) / (entry - stop) for longs; shorts (`short` ... `cover`)
  use (entry - exit) / (stop - entry). Stats use round trips: realized P&L /
  initial $ risk, so partial exits count once. `stats` has a `by_side`
  (long/short) group; tag short lessons `--tags short`.
- **Setup** = first word of the buy reason (`"ORB SPY; sim ..."` -> `orb`,
  quota trades -> `quota`), or `--setup` given on a lesson for that trade id.
- **Sim vs real**: `p_stop=` and `ev_r b=.. g=..` are parsed from the buy
  reason and compared with the real stop-out rate and realized R.
- **Dedupe**: the same text (case/punctuation ignored) bumps `count` and
  `last_seen` instead of adding a row. Repeating a lesson word for word is how
  it earns promotion, so reuse the exact wording of an existing lesson when
  the same thing happens again.
- **Flags**: a setup (or strategy) with >= 5 closed trades and negative
  expectancy is `AVOID`; positive is `FAVOR`.
- **Promotion**: agents may promote only lessons seen >= 3 times; a human adds
  `--human` to promote anything. `add --kind rule-of-thumb` by an agent is
  stored inactive until promoted.
- **Digest** order (lowest dropped first when over `--max-chars`): flags,
  active rules-of-thumb, recurring mistakes (count weighted by recency,
  14-day half-life), setup stats, last 5 lessons.

## Writing a good lesson (one sentence or two, <= 600 chars)

What happened + why (compare to the sim numbers) + what to do differently.
- mistake: a rule or process was broken, or the stop was badly placed.
  `"Bought ORB NVDA 0.8R above the trigger (chase); stopped -1R. Skip entries > 0.5R past the trigger."`
- lesson / pattern: process followed, outcome informative.
  `"SPY level reclaim hit 2R target in 40 min; sim p_stop 0.38 matched. Level setups work 10:00-11:00."`
Never write vague lessons ("be careful", "market was choppy").

Tests: `python3 .claude/skills/trading-memory/test_memory.py`
