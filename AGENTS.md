# OpenTraderDaily — guide for coding agents (Hermes / TradingBot dev mode, Claude)

## Find code with the graph first
A code graph lives in `graphify-out/graph.json`. Before grepping or opening files, ask it:
```
graphify query "<question>"        # which files/functions matter
graphify explain "<symbol>"        # one node and its neighbours
graphify path "<A>" "<B>"          # how two things connect
```
Open raw files only for the lines the graph points to. After changing code run `graphify update .`.

## Map
- `dashboard/server.mjs` — zero-dependency Node server (127.0.0.1:4747): runs Claude (`claude -p`) and Hermes agents, scheduler, paper monitor loop, usage API.
- `dashboard/public/` — vanilla JS UI (`app.js`, `lib.js`, `stream.js`, `tabs.js`, `paper.js`, `usage.js`). DOM text via `textContent` only.
- `dashboard/study.md` — the hourly study session (research only, never trades; `trading-research` skill, verified-source allowlist in its `sources.json`, notes in `trader/research/`).
- `dashboard/tradingbot.md` — TradingBot's per-cycle procedure; `dashboard/master-brain.md` — rules for Claude runs; `dashboard/routines.json` — the 5 routines.
- `.claude/skills/trader-*` — data/trade tools (Python stdlib). `trader-paper/paper.py` is the paper broker. `trading-sim/sim.py` is the Monte Carlo gate. `trading-*` are knowledge packs. `ask-master-brain/ask.py` escalates to Claude.
- `trader/` — runtime data (gitignored). Never edit by hand.

## Dev rules
1. You work in the dev worktree on branch `hermes/dev`, never on `main`. Commit small, focused changes with clear messages.
2. Before every commit: `python3 -m unittest discover -s .claude/skills/trader-paper -p "test_*.py"`, `python3 .claude/skills/trading-sim/test_sim.py`, `python3 .claude/skills/trading-memory/test_memory.py`, `python3 .claude/skills/trading-research/test_research.py`, `python3 .claude/skills/trader-chart/test_chart.py`, and `node --check dashboard/server.mjs` (plus `node --check` on any JS you touched). All must pass.
3. Zero new dependencies (no npm/pip installs). Keep the existing style.
4. **Protected — never weaken:** the 15% max loss per trade, the account halt at −10% from start, the −10% daily loss limit, stop-only-tightens, regular-session rules for options, the brokerage block (`disallow`), the Origin/Host guards, the research allowlist (`trading-research/sources.json` is human-edited) and read-only paper.py for study/analysis runs, and `textContent`-only rendering. Changes under `.claude/skills/trader-paper/`, `dashboard/tradingbot.md`, `dashboard/master-brain.md` need a human's typed confirmation to merge — explain them plainly in the commit message.
5. Never place trades, reset the account, or run `paper.py rules --set` while developing.
6. Finish each dev task with a short report: what changed, why, test output, follow-ups.
