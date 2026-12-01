# OpenTraderDaily

**A local AI trading desk.** Claude does the thinking and a local Hermes model does the chores. A team of
agents trades **paper money** around the clock in stocks, ETFs, options, 0DTE, crypto and Polymarket
predictions. Every trade passes a Monte Carlo gate and hard-coded risk rules first.

It runs entirely on your machine (127.0.0.1) with zero npm dependencies, and it **never places real orders**.

![Dashboard tour](docs/images/tour.gif)

---

## Why it's different

- **Two brains, low cost.** Claude (Sonnet) makes the trading decisions. A local model running in
  [Hermes](https://github.com/NousResearch/hermes-agent) on Ollama handles overnight crypto cycles and
  small sub-tasks for free. A full day of agents costs about **$8 of Claude usage on a weekday**, and spending
  auto-pauses at a cap you set ($1,000 by default).
- **Rules live in code, not in prompts.** The paper broker refuses any trade that breaks the risk rules, whatever
  the model says: max 15% loss per trade, account halt at −10%, −10% daily loss limit, stops can only tighten.
  0DTE options get a fixed exception (70% of premium, $200/day).
- **Odds before every trade.** Each entry is simulated first (bootstrap + GBM Monte Carlo: expected R,
  P(target first), CVaR). Agents write their own odds next to the simulation's, which keeps them calibrated.
- **Agents that learn.** Lessons go to persistent memory after each trade. A study session every 48 hours reads
  verified sources only, learns which sources pay off, and hands a brief to the trading agents.
- **You can see everything.** Live charts show every bot entry and exit. Each Claude cycle's full command log
  and its cost are on the Dev page, and you can see what every agent did and why.
- **Times in Pacific.** Schedules and timestamps are shown in Vancouver time (PT).

## Agents

| Agent | What it does | Brain |
|---|---|---|
| **TradingBot** | Its own $500 paper account. Every 2 h: scans, simulates, enters and manages stocks, ETFs, options and crypto. Works toward a weekly goal (e.g. $500 → $600) | Claude Sonnet, Hermes overnight |
| **TradingBot 0DTE** | Same-day SPY/QQQ/IWM options from a separate $200 account. A ranker runs 5 minutes of Monte Carlo before the session, and positions close before expiry | Claude Sonnet |
| **Phil** | A calibration-first trader with its own $500 account. It writes its own probability before every trade and compares it with the simulation | Claude Sonnet, Hermes overnight |
| **Phil · Polymarket** | Paper bets against live public Polymarket prices, scored on calibration (Brier). No wallet, no keys | Claude Sonnet |
| **Study** | Every 48 h: research from an allowlist (regulators, exchanges, central banks, arXiv), self-grading, a source playbook and a brief handed to the other agents | Claude Sonnet |
| **Daily review** | After the close: turns the day's trades into lessons | Claude Sonnet |
| **Hermes worker** | Runs scans, lookups and account checks when Claude hands them off, plus the overnight crypto cycles | Local model (gpt-oss 20B) |
| **Master brain console** | Give the desk a goal in plain English. Claude splits it across skill sub-agents and merges the answers | Claude |

## Screens

**Paper desk.** Account, weekly goal, equity curve, positions and agent controls.
![Paper desk](docs/images/paper.png)

**Stock analysis.** Live charts (Lightweight Charts), indicators, support and resistance levels, a Monte Carlo
overlay, and every bot entry and exit for the loaded ticker. Option trades show on the underlying's chart.
![Bot trades on the chart](docs/images/bot-trades.gif)
![Stock analysis](docs/images/analysis.png)

**0DTE desk.** Its own account, today's budget, trades, the latest ranking and an activity log.
![0DTE](docs/images/zerodte.png)

| Phil | Phil · Polymarket |
|---|---|
| ![Phil](docs/images/phil.png) | ![Polymarket](docs/images/philpm.png) |

| Research | Agents and skills |
|---|---|
| ![Research](docs/images/research.png) | ![Agents](docs/images/desk.png) |

**Usage and the Claude brain log.** Cost per day, tokens by engine, and the command log for each cycle.
![Brain log](docs/images/brain-log.gif)

| Usage | Dev |
|---|---|
| ![Usage](docs/images/usage.png) | ![Dev](docs/images/dev.png) |

## Skills

These are Claude Code skills in `.claude/skills/`. All of them are Python stdlib only, with no pip installs.

| Group | Skills |
|---|---|
| **Trade pipeline** (MIT, by Jake Schincariol) | `trader-scanner`, `trader-news`, `trader-entry`, `trader-exit`, `trader-timemachine`, `trader-budget`, `trader-risk`, `trader-broker`, `trader-alerts`, `trader-analyst`, `trader-pelosi` |
| **Desk engine** | `trader-paper` (paper broker with code-enforced rules), `trading-sim` (Monte Carlo gate and ranking), `trader-chart` (bars, indicators, levels, annotations), `trading-memory` (lessons and patterns), `trading-research` (allowlisted study, playbook, briefs) |
| **Knowledge packs** | `trading-daytrading`, `trading-swing`, `trading-options`, `trading-crypto`, `trading-playbook` |
| **Agents and escalation** | `phil-polymarket` (paper Polymarket ledger, adapted from [bennyjo/phil](https://github.com/bennyjo/phil), Apache-2.0), `ask-master-brain` (Hermes escalates hard calls to Claude) |

## Use it yourself (with your own accounts)

Nothing in this repo is tied to the author. All account data, config and runtime files are created locally and
are gitignored.

### 1. What you need
- **Node.js 18+** and **Python 3.10+** (no packages to install).
- **[Claude Code](https://docs.anthropic.com/en/docs/claude-code)**, signed in with **your own** Claude plan or
  `ANTHROPIC_API_KEY`. Every Claude run is a `claude -p` call billed to you.
- *Optional:* **[Ollama](https://ollama.com)** + **Hermes Agent** for the free local worker. Without them, set the
  brain to Claude only (step 3).
- **No market data keys needed:** quotes and charts come from public Yahoo endpoints, and Polymarket from its
  public API.

### 2. Clone and run
```bash
git clone https://github.com/datawizdarsh/opentraderdaily.git
cd opentraderdaily
node dashboard/server.mjs        # Windows: double-click start.cmd
```
Open **http://127.0.0.1:4747**. On first start the server writes `dashboard/config.json` with defaults.

### 3. Configure (`dashboard/config.json`, created on first run)
```jsonc
{
  "tradingbot": {
    "enabled": true,            // TradingBot cycles on (default off)
    "brain": "claude",          // "claude" = Claude decides, Hermes does chores; "hermes" = local only
    "claudeModel": "sonnet",    // model for trading cycles
    "studyClaudeModel": "sonnet",
    "cycleMinutes": 120,        // regular session; also extendedCycleMinutes / cryptoCycleMinutes
    "studyMinutes": 2880,       // study every 48 h
    "claudeSpendCapUsd": 1000   // Claude cycles pause at this total
  },
  "phil":   { "enabled": true, "cycleMinutes": 120 },
  "philpm": { "enabled": true, "cycleMinutes": 240 }
}
```
- Create the paper accounts from the dashboard ("Create account" on each desk). The broker's CLI works too:
  `python .claude/skills/trader-paper/paper.py init --balance 500`.
- **Hermes (optional):** install Hermes Agent, pull a model with Ollama (e.g. `gpt-oss:20b`) and give it a ≥64k
  context. Then set `model`/`fastModel` in `config.json` and load or pin it from the Paper desk's Models panel.
  `HERMES_BIN` and `OLLAMA_HOST` override where they're found.
- **SEC filings in the news skill (optional):** SEC asks automated clients to identify themselves. Set
  `SEC_USER_AGENT="your-app your-contact@example.com"` with **your own** contact.
- **Brokerage:** the dashboard blocks brokerage MCP tools for every agent (`disallow` in config). If you connect a
  broker to Claude Code yourself, orders still need your typed "yes" in an interactive session.

### 4. Keep your data yours
`dashboard/config.json`, `dashboard/runs/`, `dashboard/claude-spend.json`, logs and everything under `trader/`
(accounts, trades, memory, research) are **gitignored**. Don't commit them if you fork, and keep keys in
environment variables, never in files.

## Development

```bash
node --test dashboard/*.test.mjs
python -m unittest discover -s .claude/skills/trader-paper -p "test_*.py"
python .claude/skills/trading-sim/test_sim.py
python .claude/skills/trading-research/test_research.py
```
Coding agents should read [`AGENTS.md`](AGENTS.md). It covers the code map, the protected rules and the dev
worktree flow. A code graph is in `graphify-out/`, and a function index is in `.claude/codemap/CODEMAP.md`.

## Safety

**Not financial advice. Paper trading only.** The dashboard never places real orders. Brokerage tools are blocked
for agents, the risk rules are enforced in code, and the real-money paths of upstream projects were removed. Past
paper results, good or bad, say little about future results.

## Credits and licenses

- `trader-*` pipeline skills: MIT © 2026 Jake Schincariol (`.claude/skills/LICENSE-day-trader-skill`).
- `phil-polymarket`: portions derived from [Phil](https://github.com/bennyjo/phil) by bennyjo, Apache-2.0, and
  modified to paper-only (see its `NOTICE`).
- Charts: [TradingView Lightweight Charts](https://github.com/tradingview/lightweight-charts).
