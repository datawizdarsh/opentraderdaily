# Graph Report - opentraderdaily  (2026-11-27)

## Corpus Check
- 59 files · ~117,967 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 5 file(s) not represented in the graph (top: (none) 2, .css 1, .Modelfile 1)

## Summary
- 1480 nodes · 3786 edges · 55 communities (52 shown, 3 thin omitted)
- Extraction: 98% EXTRACTED · 2% INFERRED · 0% AMBIGUOUS · INFERRED: 67 edges (avg confidence: 0.87)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- paper.py
- scan.py
- datetime
- timemachine.py
- json
- re
- ticket.py
- exit.py
- check.py
- size.py
- $
- PaperTest
- ptr.py
- app.js
- server.mjs
- facts.py
- h
- usage.js
- startProcess
- sim_ruin
- sim.py
- stream.js
- sim_trade
- SimError
- trading-crypto
- trading-daytrading
- trading-playbook
- trading-swing
- handle
- schedulerTick
- trader-scanner
- trading-options — reference
- trading-options
- trading-playbook — reference
- test_sim.py
- createTradingbotRun
- trader-budget
- trader-pelosi
- math
- Server
- trader-broker
- trader-risk
- trading-crypto — reference
- trading-daytrading — reference
- time
- trader-exit
- trader-timemachine
- trading-swing — reference
- trader-paper
- monitorTick
- emit
- OpenTraderDaily
- playwright
- ask-master-brain/SKILL.md
- master-brain.md

## God Nodes (most connected - your core abstractions)
1. `$` - 72 edges
2. `h()` - 61 edges
3. `PaperTest` - 54 edges
4. `sim_trade()` - 35 edges
5. `cmd_buy()` - 29 edges
6. `clear()` - 28 edges
7. `cmd_monitor()` - 26 edges
8. `boot()` - 25 edges
9. `cmd_orb()` - 23 edges
10. `evaluate()` - 20 edges

## Surprising Connections (you probably didn't know these)
- `Each cycle — do these steps in order` --references--> `verdict()`  [INFERRED]
  dashboard/tradingbot.md → .claude/skills/trader-timemachine/timemachine.py
- `E. Simulation skill — `.claude/skills/trading-sim/` (SKILL.md + sim.py, stdlib only)` --references--> `kelly()`  [INFERRED]
  dashboard/CONTRACT-v2.md → .claude/skills/trading-sim/sim.py
- `Step 3: read a report` --references--> `fetch()`  [INFERRED]
  .claude/skills/trader-pelosi/SKILL.md → .claude/skills/trader-alerts/alerts.py
- `Setup A: Alpaca (official MCP server, Claude Desktop)` --references--> `close_position()`  [INFERRED]
  .claude/skills/trader-broker/SKILL.md → .claude/skills/trader-paper/paper.py
- `The mandatory decision sequence (every new trade, in order)` --references--> `verdict()`  [INFERRED]
  .claude/skills/trading-playbook/SKILL.md → .claude/skills/trader-timemachine/timemachine.py

## Import Cycles
- None detected.

## Communities (55 total, 3 thin omitted)

### Community 0 - "paper.py"
Cohesion: 0.07
Nodes (70): append_jsonl(), build_parser(), buy_fill(), check_halt(), clock_market(), close_position(), cmd_buy(), cmd_init() (+62 more)

### Community 1 - "scan.py"
Cohesion: 0.05
Nodes (52): _absorb(), build_universe(), chart_path(), classify(), clock_label(), cmd_daily(), cmd_orb(), confirm() (+44 more)

### Community 2 - "datetime"
Cohesion: 0.06
Nodes (48): ampm(), bar_line(), chart_path(), chart_range(), cmd_check(), cmd_watch(), emit(), on_trigger() (+40 more)

### Community 3 - "timemachine.py"
Cohesion: 0.05
Nodes (46): build_pool(), cents_away(), chart_result(), chart_url(), clock12(), clock24(), cmd_chart(), cmd_run() (+38 more)

### Community 4 - "json"
Cohesion: 0.07
Nodes (44): ask(), AskError, _err_body(), follow(), main(), request_json(), active(), AlertError (+36 more)

### Community 5 - "re"
Cohesion: 0.05
Nodes (42): Example: the reel's stock, Safety, Steps, The rules, trader-analyst, What it never does, What it reads and writes, cik_map() (+34 more)

### Community 6 - "ticket.py"
Cohesion: 0.09
Nodes (44): amount_numbers(), apply_fill(), _clock(), cmd_approve(), cmd_decline(), cmd_fill(), cmd_flatten(), cmd_log() (+36 more)

### Community 7 - "exit.py"
Cohesion: 0.08
Nodes (39): ampm(), atr_of(), build_plan(), cents(), cmd_plan(), cmd_show(), compute(), D() (+31 more)

### Community 8 - "check.py"
Cohesion: 0.06
Nodes (39): Example: the reel, Quotes, Rule types, Rules, Safety, Steps, The NYSE clock, trader-alerts (+31 more)

### Community 9 - "size.py"
Cohesion: 0.07
Nodes (35): allocate(), bracket_order(), eastern_offset(), eastern_to_utc(), _f(), fresh_price(), load_config(), load_prices() (+27 more)

### Community 10 - "$"
Cohesion: 0.12
Nodes (55): checkHealth(), $, api(), clear(), fmtET(), fmtIn(), fmtWhenET(), hideTip() (+47 more)

### Community 12 - "ptr.py"
Cohesion: 0.07
Nodes (31): Example: the reel, Rules, Safety, Steps, The rule, trader-entry, What it never does, What it reads and writes (+23 more)

### Community 13 - "app.js"
Cohesion: 0.12
Nodes (43): boot(), CHAIN, composePreview(), connectGlobal(), createRun(), FALLBACK_TITLES, fieldValues, flashNode() (+35 more)

### Community 14 - "server.mjs"
Cohesion: 0.05
Nodes (36): ALLOWED_HOSTS, ALLOWED_ORIGINS, BRAIN_PATH, childEnv, CLAUDE, config, DASH, DEFAULT_CONFIG (+28 more)

### Community 15 - "facts.py"
Cohesion: 0.08
Nodes (24): analyse(), changes(), clean_title(), _date(), exhibit_name(), facts_for(), FactsError, Fetcher (+16 more)

### Community 16 - "h"
Cohesion: 0.22
Nodes (28): alertsCard(), brokerCard(), card(), chartW(), entryCard(), fanSvg(), historyBlock(), journalCard() (+20 more)

### Community 17 - "usage.js"
Cohesion: 0.18
Nodes (24): dataTable(), fmtCompact(), s(), currentTab(), initTabs(), listeners, onTab(), select() (+16 more)

### Community 18 - "startProcess"
Cohesion: 0.14
Nodes (24): addTokens(), blockText(), buildArgs(), claudeUsageTokens(), detectSkill(), enqueue(), firstStr(), flushHermesText() (+16 more)

### Community 19 - "sim_ruin"
Cohesion: 0.10
Nodes (16): growth_rate(), kelly(), sim_ruin(), Honest limits, How it works, Testing, trade: the TAKE / SKIP gate, trading-sim (+8 more)

### Community 20 - "sim.py"
Cohesion: 0.18
Nodes (16): bars_per_year(), build_parser(), eastern_offset(), fmt_portfolio(), fmt_ruin(), fmt_trade(), main(), now_utc() (+8 more)

### Community 21 - "stream.js"
Cohesion: 0.21
Nodes (19): runUsageText(), FINAL, fmtClock(), fmtDur(), renderBotRunHead(), classifyTool(), costText(), createStreamView() (+11 more)

### Community 22 - "sim_trade"
Cohesion: 0.21
Nodes (9): history_stats(), pct(), sim_trade(), T_at(), valuer(), summarize(), walk_history(), args() (+1 more)

### Community 23 - "SimError"
Cohesion: 0.15
Nodes (9): _fixture(), _fixture_rows(), load_bars(), parse_chart(), parse_option_spec(), read_json(), rel_moves(), run_bootstrap() (+1 more)

### Community 24 - "trading-crypto"
Cohesion: 0.14
Nodes (13): A. Trend pullback, B. Range breakout, C. Flush reclaim (counter-trend, half size), Commands (project root), Failure modes, Managing open crypto (each cycle, any hour), Plan → gate → size → buy, Session map (New York time) (+5 more)

### Community 25 - "trading-daytrading"
Cohesion: 0.14
Nodes (13): Commands (project root), Daily quota trade (user rule: >= 1 trade per market day), Failure modes, Managing an open day trade (each cycle), PDT and settlement context, Plan → gate → size → buy, Session clock (New York time), Setup 1 — Opening-range breakout (ORB), long (+5 more)

### Community 26 - "trading-playbook"
Cohesion: 0.14
Nodes (13): Account-level limits, Commands (run from the project root), Daily trade quota and green-day protection (user rules), Escalate to the master brain (limited per day; spend wisely), Failure modes that kill small accounts, Hard constraints (never break, never argue with), Journal format (in the sell/buy reason, and in the cycle report), Position sizing (the math that keeps you alive) (+5 more)

### Community 27 - "trading-swing"
Cohesion: 0.14
Nodes (13): A. `breakout_20d` — 20-day closing-high breakout, B. `bull_flag` — flag after a >10% pole, 5-day tight range, C. `reclaim_ma20` — close back above the 20-day average, Commands (project root), D. `oversold_bounce` — RSI(14) < 30 yesterday, closed up today, Daily quota interplay, Failure modes, Managing an open swing (each cycle; decisions on daily closes) (+5 more)

### Community 28 - "handle"
Cohesion: 0.26
Nodes (12): bad(), handle(), HttpError, listTrader(), walk(), openSse(), paperInit(), readBody() (+4 more)

### Community 29 - "schedulerTick"
Cohesion: 0.23
Nodes (13): broadcastGlobal(), findOnPath(), hermesRunning(), hermesVersion(), lastTradingbotRun(), ollamaStatus(), resolveHermes(), schedulerTick() (+5 more)

### Community 30 - "trader-scanner"
Cohesion: 0.17
Nodes (11): Data and limits, Example: the reel, Rules, Safety, Steps, The daily scan (before the open), The opening-range breakout scan (during the session), The universe (+3 more)

### Community 31 - "trading-options — reference"
Cohesion: 0.17
Nodes (11): 10. Settlement and hours, 1. Contract basics, 2. Black-Scholes intuition (what drives premium), 3. Theta decay curve, 4. Implied volatility and IV crush, 5. Gamma, 6. Converting a chart stop into a premium stop (worked), 7. Liquidity (+3 more)

### Community 32 - "trading-options"
Cohesion: 0.17
Nodes (11): Account-size reality ($500), Commands (project root), Exercise, assignment, settlement, Failure modes, Greeks in one table (long option holder's view), Managing an open option (each cycle), OCC symbol (how Yahoo and the paper broker name a contract), Procedure (call example; puts mirror it) (+3 more)

### Community 33 - "trading-playbook — reference"
Cohesion: 0.17
Nodes (11): 1. Expectancy, R and why small losses matter, 2. Risk of ruin and Kelly, 3. Sizing details, 4. Checklists, 5. Stop-management detail, 6. Psychology rules (what 20 years teaches), 7. Escalation question templates (keep them precise, include numbers), Post-trade (+3 more)

### Community 34 - "test_sim.py"
Cohesion: 0.21
Nodes (4): Base, CLI, Portfolio, series()

### Community 35 - "createTradingbotRun"
Cohesion: 0.27
Nodes (12): composeRun(), computeUsage(), createRun(), createTradingbotRun(), escalationsToday(), loadRoutines(), newId(), nyDate() (+4 more)

### Community 36 - "trader-budget"
Cohesion: 0.18
Nodes (10): Example: the reel, Rules, Safety, Step 1: set the rules once, Step 2: size the trade, Step 3: show the user, trader-budget, Weights mode (kept from v1) (+2 more)

### Community 37 - "trader-pelosi"
Cohesion: 0.18
Nodes (10): Example: a real alert, Safety, Step 1: what has been filed, Step 2: watch for new ones, Step 3: read a report, The rules, The Senate: the manual route, trader-pelosi (+2 more)

### Community 38 - "math"
Cohesion: 0.24
Nodes (6): bs_inverse_S(), bs_price(), implied_vol(), ncdf(), parse_horizon(), run_gbm()

### Community 39 - "Server"
Cohesion: 0.18
Nodes (10): Agent runner, API, Data shapes in `trader/` (for viz), Event (SSE `data:` JSON lines, also appended to `<id>.jsonl`), Files, OpenTraderDaily dashboard — build contract, Prompt composition (server-side), Run object (+2 more)

### Community 40 - "trader-broker"
Cohesion: 0.20
Nodes (9): Example: the reel, Safety, Setup A: Alpaca (official MCP server, Claude Desktop), Setup B: Interactive Brokers (connector in Claude's directory), Steps: the entry, Steps: while it is open, and out by the close, trader-broker, What it never does (+1 more)

### Community 41 - "trader-risk"
Cohesion: 0.20
Nodes (9): Entries and exits, Example: the reel, Rules, Safety, Steps, The checks, trader-risk, What it never does (+1 more)

### Community 42 - "trading-crypto — reference"
Cohesion: 0.20
Nodes (9): 1. Market structure, 2. Perpetual futures and funding (why spot traders watch them), 3. Weekends and CME gaps, 4. Volatility facts, 5. Correlations and macro, 6. Crypto-specific event risks, 7. Position sizing examples ($500 equity, risk 2% = $10), 8. Why the 15% rule still needs headroom (+1 more)

### Community 43 - "trading-daytrading — reference"
Cohesion: 0.20
Nodes (9): 1. Why the opening range works (and when it doesn't), 2. Stops for day trades, 3. Targets, 4. VWAP (concept), 5. Market internals and context, 6. Halts and news shocks, 7. PDT details (historic and current), 8. Quota trades: honest framing (+1 more)

### Community 44 - "time"
Cohesion: 0.22
Nodes (5): cache_dir(), fetch_chart(), _get(), yahoo_get(), yahoo_iv()

### Community 45 - "trader-exit"
Cohesion: 0.22
Nodes (8): Example: the reel, Rules, Safety, Steps, Stops and targets, trader-exit, What it never does, What it reads and writes

### Community 46 - "trader-timemachine"
Cohesion: 0.22
Nodes (8): Example: the reel, How it works, Rules, Safety, Steps, trader-timemachine, What it never does, What it reads and writes

### Community 47 - "trading-swing — reference"
Cohesion: 0.22
Nodes (8): 1. What a swing trade is, 2. Overnight gap risk and the 15% rule, 3. Setup mechanics in more detail, 4. Relative strength, 5. Stops and trails, 6. Earnings and events checklist, 7. Position count and capital on $500, trading-swing — reference

### Community 48 - "trader-paper"
Cohesion: 0.25
Nodes (7): Before EVERY buy: run the simulation gate, Commands, Escalation, More hard rules (code-enforced), Sizing under the 15% rule, THE RULE: never lose more than 15% on any trade, trader-paper

### Community 49 - "monitorTick"
Cohesion: 0.32
Nodes (8): downsample(), getMarket(), monitorTick(), paperAccountExists(), paperSnapshot(), readJsonl(), runPaper(), scheduleMonitor()

### Community 50 - "emit"
Cohesion: 0.39
Nodes (8): emit(), eventsPath(), killTree(), loadPersistedRuns(), nowIso(), setStatus(), shutdown(), stopRun()

### Community 51 - "OpenTraderDaily"
Cohesion: 0.33
Nodes (5): OpenTraderDaily, Run, Safety, Settings — `dashboard/config.json`, What's on it

### Community 52 - "playwright"
Cohesion: 0.50
Nodes (3): playwright, cmd, @playwright/mcp

## Knowledge Gaps
- **2 isolated node(s):** `cmd`, `@playwright/mcp`
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 548 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **3 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `PaperTest` connect `PaperTest` to `paper.py`, `ptr.py`?**
  _High betweenness centrality (0.049) - this node is a cross-community bridge._
- **What connects `cmd`, `@playwright/mcp` to the rest of the system?**
  _2 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `paper.py` be split into smaller, more focused modules?**
  _Cohesion score 0.07035998129967275 - nodes in this community are weakly interconnected._
- **Why does `kelly()` connect `sim_ruin` to `sim.py`?**
  _High betweenness centrality (0.019) - this node is a cross-community bridge._
- **Should `scan.py` be split into smaller, more focused modules?**
  _Cohesion score 0.0526006464883926 - nodes in this community are weakly interconnected._
- **Should `datetime` be split into smaller, more focused modules?**
  _Cohesion score 0.06260406260406261 - nodes in this community are weakly interconnected._
- **Should `timemachine.py` be split into smaller, more focused modules?**
  _Cohesion score 0.050351721584598295 - nodes in this community are weakly interconnected._