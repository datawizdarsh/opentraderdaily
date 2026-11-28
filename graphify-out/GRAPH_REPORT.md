# Graph Report - opentraderdaily  (2026-11-27)

## Corpus Check
- 74 files · ~157,310 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 7 file(s) not represented in the graph (top: (none) 4, .css 1, .Modelfile 1)

## Summary
- 3441 nodes · 8500 edges · 163 communities (101 shown, 62 thin omitted)
- Extraction: 97% EXTRACTED · 3% INFERRED · 0% AMBIGUOUS · INFERRED: 286 edges (avg confidence: 0.86)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `08dd5c4b`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- paper.py
- scan.py
- datetime
- timemachine.py
- json
- news.py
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
- app.js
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
- dev.js
- trader-scanner
- trading-options — reference
- trading-options
- trading-playbook — reference
- test_chart.py
- createTradingbotRun
- trader-budget
- memory.js
- qn
- Server
- lightweight-charts.standalone.production.js
- trader-risk
- trading-crypto — reference
- trading-daytrading — reference
- memory.py
- trader-exit
- trader-timemachine
- trading-swing — reference
- trader-paper
- pollChart
- ni
- OpenTraderDaily
- playwright
- ask-master-brain/SKILL.md
- master-brain.md
- trunc
- OpenTraderDaily — guide for coding agents (Hermes / TradingBot dev mode, Claude)
- trading-memory
- json
- trader-pelosi
- math
- analysis.js
- ji
- summarize
- trader-entry
- sim_rank
- rs
- time_machine
- verdict
- compute
- Ci
- TMError
- history_replay
- ss
- .el
- dn
- h
- zt
- chart.py
- j
- Xn
- bt
- de
- fn
- _e
- Indicators
- U
- Dt
- ue
- it
- ht
- .i
- ChartError
- mr
- .Bo
- y
- a
- oe
- Mt
- Fr
- ae
- Ee
- vi
- snapshot
- zn
- qe
- cr
- hr
- o
- _t
- En
- .jt
- ft
- Ws
- .constructor
- test_sim.py
- p
- Bi
- x
- qn
- nr
- Ge
- OpenTraderDaily dashboard redesign — design
- .Em
- Os
- r
- datetime
- je
- Ln
- Or
- pt
- Yr
- g
- M
- Ye
- zi
- trader-chart
- ct
- L
- lr
- Zr
- Wr
- .S_
- v3 — Stock Analysis tab (TradingView Lightweight Charts + shared chart data for TradingBot)
- clock12
- .constructor
- Vendored third-party code
- listTrader
- trader-analyst
- trader-news
- .Et
- Mt
- qe
- rr
- .Vt
- updateMission

## God Nodes (most connected - your core abstractions)
1. `$` - 118 edges
2. `h()` - 89 edges
3. `ji` - 81 edges
4. `ni` - 80 edges
5. `si` - 75 edges
6. `a()` - 71 edges
7. `PaperTest` - 67 edges
8. `Xn` - 63 edges
9. `zt` - 62 edges
10. `clear()` - 53 edges

## Surprising Connections (you probably didn't know these)
- `Review mode (`mode: "review"`, once a day after the US close)` --references--> `active()`  [INFERRED]
  dashboard/tradingbot.md → .claude/skills/trader-alerts/alerts.py
- `Each cycle — do these steps in order` --references--> `sell()`  [INFERRED]
  dashboard/tradingbot.md → .claude/skills/trading-memory/test_memory.py
- `E. Simulation skill — `.claude/skills/trading-sim/` (SKILL.md + sim.py, stdlib only)` --references--> `kelly()`  [INFERRED]
  dashboard/CONTRACT-v2.md → .claude/skills/trading-sim/sim.py
- `Step 3: read a report` --references--> `fetch()`  [INFERRED]
  .claude/skills/trader-pelosi/SKILL.md → .claude/skills/trader-alerts/alerts.py
- `What it reads and writes` --references--> `sec_user_agent()`  [INFERRED]
  .claude/skills/trader-news/SKILL.md → .claude/skills/trader-news/news.py

## Import Cycles
- None detected.

## Communities (163 total, 62 thin omitted)

### Community 0 - "paper.py"
Cohesion: 0.06
Nodes (84): Example: the reel, Safety, Setup A: Alpaca (official MCP server, Claude Desktop), Setup B: Interactive Brokers (connector in Claude's directory), Steps: the entry, Steps: while it is open, and out by the close, trader-broker, What it never does (+76 more)

### Community 1 - "scan.py"
Cohesion: 0.05
Nodes (50): _absorb(), build_universe(), chart_path(), classify(), clock_label(), cmd_daily(), cmd_orb(), confirm() (+42 more)

### Community 2 - "datetime"
Cohesion: 0.06
Nodes (48): ampm(), bar_line(), chart_path(), chart_range(), cmd_check(), cmd_watch(), emit(), on_trigger() (+40 more)

### Community 3 - "timemachine.py"
Cohesion: 0.17
Nodes (11): chart_url(), eastern_offset(), eastern_to_utc(), fetch_chart(), _get(), _nth_sunday(), parse_bars(), parse_now() (+3 more)

### Community 4 - "json"
Cohesion: 0.09
Nodes (35): active(), AlertError, cmd_add(), cmd_check(), cmd_clock(), cmd_list(), cmd_quote(), cmd_reset() (+27 more)

### Community 5 - "news.py"
Cohesion: 0.08
Nodes (28): cik_map(), collect(), collect_moves(), dedupe(), eastern_offset(), Fetcher, fingerprint(), _json_ready() (+20 more)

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
Cohesion: 0.11
Nodes (53): $, clockPT(), etWallTime(), fmtET(), fmtETRange(), hideTip(), LEVEL_ICON, levelOf() (+45 more)

### Community 12 - "ptr.py"
Cohesion: 0.11
Nodes (23): _amount(), describe(), download(), _fetch_and_read(), _finish(), iso(), load_index(), load_state() (+15 more)

### Community 13 - "app.js"
Cohesion: 0.19
Nodes (23): boot(), checkHealth(), connectGlobal(), createRun(), flashNode(), highlightSkills(), loadRuns(), nodeEl() (+15 more)

### Community 14 - "server.mjs"
Cohesion: 0.03
Nodes (64): ALLOWED_HOSTS, ALLOWED_ORIGINS, ANN_KINDS, BRAIN_PATH, calCache, CHART_INTERVALS, CHART_PY, CHART_RANGES (+56 more)

### Community 15 - "facts.py"
Cohesion: 0.08
Nodes (25): analyse(), changes(), clean_title(), _date(), exhibit_name(), facts_for(), FactsError, Fetcher (+17 more)

### Community 16 - "app.js"
Cohesion: 0.11
Nodes (48): alertsCard(), brokerCard(), card(), CHAIN, chartW(), composePreview(), entryCard(), FALLBACK_TITLES (+40 more)

### Community 17 - "usage.js"
Cohesion: 0.17
Nodes (25): dataTable(), niceStepFn(), s(), widthOf(), currentTab(), initTabs(), listeners, onTab() (+17 more)

### Community 18 - "startProcess"
Cohesion: 0.15
Nodes (26): addTokens(), blockText(), broadcastGlobal(), buildArgs(), claudeUsageTokens(), detectSkill(), emit(), eventsPath() (+18 more)

### Community 19 - "sim_ruin"
Cohesion: 0.10
Nodes (17): growth_rate(), kelly(), sim_ruin(), Honest limits, How it works, rank: sorting is code, not judgment, Testing, trade: the TAKE / SKIP gate (+9 more)

### Community 20 - "sim.py"
Cohesion: 0.12
Nodes (22): bars_per_year(), cache_dir(), eastern_offset(), fetch_chart(), fmt_portfolio(), fmt_rank(), fmt_ruin(), fmt_trade() (+14 more)

### Community 21 - "stream.js"
Cohesion: 0.22
Nodes (22): renderRunHead(), runUsageText(), fmtClock(), fmtCompact(), fmtDur(), renderBotRunHead(), classifyTool(), costText() (+14 more)

### Community 22 - "sim_trade"
Cohesion: 0.19
Nodes (7): rel_moves(), run_bootstrap(), sim_trade(), walk_history(), args(), Short, TradeGate

### Community 23 - "SimError"
Cohesion: 0.23
Nodes (7): atr_pct(), _fixture(), _fixture_rows(), load_bars(), parse_chart(), parse_option_spec(), SimError

### Community 24 - "trading-crypto"
Cohesion: 0.14
Nodes (13): A. Trend pullback, B. Range breakout, C. Flush reclaim (counter-trend, half size), Commands (project root), Failure modes, Managing open crypto (each cycle, any hour), Plan → gate → size → buy, Session map (New York time) (+5 more)

### Community 25 - "trading-daytrading"
Cohesion: 0.13
Nodes (14): Commands (project root), Daily quota trade (user rule: >= 1 trade per market day), Failure modes, Managing an open day trade (each cycle), PDT and settlement context, Plan → gate → size → buy, Session clock (New York time), Setup 1 — Opening-range breakout (ORB), long (+6 more)

### Community 26 - "trading-playbook"
Cohesion: 0.13
Nodes (14): Account-level limits, Commands (run from the project root), Daily trade quota and green-day protection (user rules), Escalate to the master brain (limited per day; spend wisely), Failure modes that kill small accounts, Hard constraints (never break, never argue with), Journal format (in the sell/buy reason, and in the cycle report), Learning loop (skill `trading-memory`) (+6 more)

### Community 27 - "trading-swing"
Cohesion: 0.13
Nodes (14): A. `breakout_20d` — 20-day closing-high breakout, B. `bull_flag` — flag after a >10% pole, 5-day tight range, C. `reclaim_ma20` — close back above the 20-day average, Commands (project root), D. `oversold_bounce` — RSI(14) < 30 yesterday, closed up today, Daily quota interplay, E. `breakdown_short` — 20-day closing-low breakdown (very high confidence only), Failure modes (+6 more)

### Community 28 - "handle"
Cohesion: 0.19
Nodes (24): addAnnotation(), bad(), chartData(), chartInds(), chartInterval(), chartPy(), chartRange(), chartSim() (+16 more)

### Community 29 - "dev.js"
Cohesion: 0.21
Nodes (24): D, devOnEvent(), devOnRun(), discard(), initDev(), latestDevRun(), load(), loadDiff() (+16 more)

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
Cohesion: 0.18
Nodes (10): 2. Risk of ruin and Kelly, 3. Sizing details, 4. Checklists, 5. Stop-management detail, 6. Psychology rules (what 20 years teaches), 7. Escalation question templates (keep them precise, include numbers), Post-trade, Pre-session (first cycle of the day) (+2 more)

### Community 34 - "test_chart.py"
Cohesion: 0.14
Nodes (8): cache_dir(), Bars, Base, daily_rows(), Levels, quiet(), Snapshot, Store

### Community 35 - "createTradingbotRun"
Cohesion: 0.16
Nodes (29): busyMessage(), cleanText(), composeRun(), createAnalysisRun(), createDevRun(), createRun(), createTradingbotRun(), enqueue() (+21 more)

### Community 36 - "trader-budget"
Cohesion: 0.18
Nodes (10): Example: the reel, Rules, Safety, Step 1: set the rules once, Step 2: size the trade, Step 3: show the user, trader-budget, Weights mode (kept from v1) (+2 more)

### Community 37 - "memory.js"
Cohesion: 0.19
Nodes (20): fmtAgo(), fmtIn(), fmtWhenET(), initMemory(), KIND_LABEL, kindBadge(), lessonMeta(), loadMemory() (+12 more)

### Community 38 - "qn"
Cohesion: 0.16
Nodes (7): Dn(), In(), kn(), Rn(), tn, Vn(), xn()

### Community 39 - "Server"
Cohesion: 0.18
Nodes (10): Agent runner, API, Data shapes in `trader/` (for viz), Event (SSE `data:` JSON lines, also appended to `<id>.jsonl`), Files, OpenTraderDaily dashboard — build contract, Prompt composition (server-side), Run object (+2 more)

### Community 40 - "lightweight-charts.standalone.production.js"
Cohesion: 0.05
Nodes (30): an(), as(), be(), bs(), ce(), ds(), Es(), f() (+22 more)

### Community 41 - "trader-risk"
Cohesion: 0.20
Nodes (9): Entries and exits, Example: the reel, Rules, Safety, Steps, The checks, trader-risk, What it never does (+1 more)

### Community 42 - "trading-crypto — reference"
Cohesion: 0.20
Nodes (9): 1. Market structure, 2. Perpetual futures and funding (why spot traders watch them), 3. Weekends and CME gaps, 4. Volatility facts, 5. Correlations and macro, 6. Crypto-specific event risks, 7. Position sizing examples ($500 equity, risk 2% = $10), 8. Why the 15% rule still needs headroom (+1 more)

### Community 43 - "trading-daytrading — reference"
Cohesion: 0.20
Nodes (9): 1. Why the opening range works (and when it doesn't), 2. Stops for day trades, 3. Targets, 4. VWAP (concept), 5. Market internals and context, 6. Halts and news shocks, 7. PDT details (historic and current), 8. Quota trades: honest framing (+1 more)

### Community 44 - "memory.py"
Cohesion: 0.05
Nodes (54): build_digest(), build_trades(), _clip(), cmd_add(), cmd_digest(), cmd_list(), cmd_promote(), cmd_retire() (+46 more)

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
Cohesion: 0.22
Nodes (8): Before EVERY buy: run the simulation gate, Commands, Escalation, More hard rules (code-enforced), Shorting: only when confidence is very high, Sizing under the 15% rule, THE RULE: never lose more than 15% on any trade, trader-paper

### Community 49 - "pollChart"
Cohesion: 0.15
Nodes (18): alignLastBar(), downsample(), getMarket(), isCryptoSym(), isExtended(), isRegular(), marketMode(), memoryDigestText() (+10 more)

### Community 51 - "OpenTraderDaily"
Cohesion: 0.33
Nodes (5): OpenTraderDaily, Run, Safety, Settings — `dashboard/config.json`, What's on it

### Community 52 - "playwright"
Cohesion: 0.50
Nodes (3): playwright, cmd, @playwright/mcp

### Community 55 - "trunc"
Cohesion: 0.21
Nodes (23): branchExists(), devAheadBehind(), devChanges(), devDiff(), devGuardIdle(), devInfo(), devRunActive(), devWorktreeExists() (+15 more)

### Community 56 - "OpenTraderDaily — guide for coding agents (Hermes / TradingBot dev mode, Claude)"
Cohesion: 0.40
Nodes (4): Dev rules, Find code with the graph first, Map, OpenTraderDaily — guide for coding agents (Hermes / TradingBot dev mode, Claude)

### Community 57 - "trading-memory"
Cohesion: 0.40
Nodes (4): Commands (project root; every command takes `--json`), How it works, trading-memory, Writing a good lesson (one sentence or two, <= 600 chars)

### Community 58 - "json"
Cohesion: 0.23
Nodes (9): ask(), AskError, _err_body(), follow(), main(), request_json(), build_parser(), add() (+1 more)

### Community 59 - "trader-pelosi"
Cohesion: 0.18
Nodes (10): Example: a real alert, Safety, Step 1: what has been filed, Step 2: watch for new ones, Step 3: read a report, The rules, The Senate: the manual route, trader-pelosi (+2 more)

### Community 60 - "math"
Cohesion: 0.24
Nodes (6): bs_inverse_S(), bs_price(), implied_vol(), ncdf(), parse_horizon(), run_gbm()

### Community 61 - "analysis.js"
Cohesion: 0.07
Nodes (77): A, addLine(), aligned(), analysisOnEvent(), analysisOnRun(), applyBar(), applyVisibility(), ask() (+69 more)

### Community 63 - "summarize"
Cohesion: 0.33
Nodes (5): history_stats(), pct(), T_at(), valuer(), summarize()

### Community 64 - "trader-entry"
Cohesion: 0.22
Nodes (8): Example: the reel, Rules, Safety, Steps, The rule, trader-entry, What it never does, What it reads and writes

### Community 65 - "sim_rank"
Cohesion: 0.43
Nodes (4): build_parser(), short_reason(), sim_rank(), Rank

### Community 67 - "time_machine"
Cohesion: 0.17
Nodes (7): build_pool(), clock24(), full_sessions(), pct(), simulate(), split_sessions(), time_machine()

### Community 68 - "verdict"
Cohesion: 0.17
Nodes (9): lean(), _until12(), verdict(), verdict_notes(), The mandatory decision sequence (every new trade, in order), Each cycle — do these steps in order, Hard rules (never break), Review mode (`mode: "review"`, once a day after the US close) (+1 more)

### Community 69 - "compute"
Cohesion: 0.20
Nodes (7): cmd_chart(), cmd_run(), compute(), main(), read_offline(), render_chart(), _write()

### Community 71 - "TMError"
Cohesion: 0.27
Nodes (6): chart_result(), load_plan(), normalize_plan(), _num(), parse_clock(), TMError

### Community 72 - "history_replay"
Cohesion: 0.25
Nodes (5): cents_away(), history_replay(), opening_range(), resolve_rule(), rule_stop()

### Community 74 - ".el"
Cohesion: 0.18
Nodes (4): ai(), hi(), li(), oi()

### Community 75 - "dn"
Cohesion: 0.14
Nodes (5): cn(), d(), dn, ln(), on()

### Community 76 - "h"
Cohesion: 0.17
Nodes (4): h(), P, ps(), qr()

### Community 78 - "chart.py"
Cohesion: 0.11
Nodes (31): bad(), _clip(), cmd_analysis(), cmd_annotate(), cmd_annotations(), cmd_clear(), cmd_save_analysis(), data_dir() (+23 more)

### Community 81 - "bt"
Cohesion: 0.18
Nodes (4): bt, kr(), Lr(), zr()

### Community 83 - "fn"
Cohesion: 0.10
Nodes (5): fn(), Jn, $n(), pn(), v()

### Community 85 - "Indicators"
Cohesion: 0.13
Nodes (12): bollinger(), compute_series(), ema(), macd(), rsi(), sma(), to_series(), true_range() (+4 more)

### Community 87 - "Dt"
Cohesion: 0.09
Nodes (4): C, Dt, R, T()

### Community 89 - "it"
Cohesion: 0.08
Nodes (10): Ar(), Er, it, js(), nt, Pi(), qs(), Ri() (+2 more)

### Community 90 - "ht"
Cohesion: 0.17
Nodes (3): at, ht, rt

### Community 91 - ".i"
Cohesion: 0.09
Nodes (10): cs(), D, e(), fs(), I, s(), Se(), un() (+2 more)

### Community 92 - "ChartError"
Cohesion: 0.17
Nodes (12): bars_payload(), ChartError, et_date(), fetch_chart(), _fixture(), _fixture_bars(), _get(), is_crypto() (+4 more)

### Community 93 - "mr"
Cohesion: 0.15
Nodes (8): br(), gr, ii(), Ir(), mr, pr(), Tr(), vr()

### Community 101 - "Ee"
Cohesion: 0.10
Nodes (3): Ee, Ie(), ze

### Community 102 - "vi"
Cohesion: 0.25
Nodes (3): pi, ti(), vi

### Community 104 - "snapshot"
Cohesion: 0.19
Nodes (10): atr(), cluster(), compute_levels(), _last(), pivots(), px(), ref_levels(), rma() (+2 more)

### Community 107 - "cr"
Cohesion: 0.17
Nodes (4): cr, dr(), fr(), ur

### Community 113 - "ft"
Cohesion: 0.12
Nodes (7): di(), dt(), ft, he, qi(), ui(), yi()

### Community 116 - "test_sim.py"
Cohesion: 0.24
Nodes (4): Base, CLI, Portfolio, series()

### Community 117 - "p"
Cohesion: 0.18
Nodes (5): bi(), Fe, me(), p(), ve()

### Community 119 - "x"
Cohesion: 0.11
Nodes (9): 1. Expectancy, R and why small losses matter, b(), c(), K, ki(), q(), Q, u() (+1 more)

### Community 120 - "qn"
Cohesion: 0.10
Nodes (3): jn(), qn, yn()

### Community 121 - "nr"
Cohesion: 0.16
Nodes (3): nr, sr, tr

### Community 122 - "Ge"
Cohesion: 0.20
Nodes (3): Ce, Ge, Re

### Community 123 - "OpenTraderDaily dashboard redesign — design"
Cohesion: 0.18
Nodes (10): Anti-goals (failure even if it "works"), Approaches considered, Builder's calls (Claude's proposals, not user-approved specifics), Constraints, Decided with the user, Goals, Intent, Non-goals (+2 more)

### Community 124 - ".Em"
Cohesion: 0.22
Nodes (4): Gn(), Mn(), z(), Zn()

### Community 127 - "datetime"
Cohesion: 0.36
Nodes (5): eastern_offset(), eastern_to_utc(), _nth_sunday(), eastern_offset(), _nth_sunday()

### Community 128 - "je"
Cohesion: 0.09
Nodes (5): gt, H, je, W, wt

### Community 139 - "trader-chart"
Cohesion: 0.33
Nodes (5): Commands, Data and files, Indicator definitions, Rule for TradingBot (and Claude on the paper desk), trader-chart

### Community 146 - ".S_"
Cohesion: 0.18
Nodes (3): ci(), fi(), _i()

### Community 147 - "v3 — Stock Analysis tab (TradingView Lightweight Charts + shared chart data for TradingBot)"
Cohesion: 0.50
Nodes (3): A. Skill `.claude/skills/trader-chart/` (SKILL.md, chart.py, test_chart.py) — Python stdlib, B. Server + UI, v3 — Stock Analysis tab (TradingView Lightweight Charts + shared chart data for TradingBot)

### Community 148 - "clock12"
Cohesion: 0.67
Nodes (3): clock12(), pc(), report()

### Community 155 - "trader-analyst"
Cohesion: 0.25
Nodes (7): Example: the reel's stock, Safety, Steps, The rules, trader-analyst, What it never does, What it reads and writes

### Community 156 - "trader-news"
Cohesion: 0.25
Nodes (7): Example: the reel, Safety, Steps, The rules, trader-news, What it never does, What it reads and writes

### Community 162 - "updateMission"
Cohesion: 0.60
Nodes (5): activeMission(), missionSnapshot(), readMission(), updateMission(), writeMission()

## Knowledge Gaps
- **2 isolated node(s):** `cmd`, `@playwright/mcp`
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 1008 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **62 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `PaperTest` connect `PaperTest` to `paper.py`, `test_chart.py`?**
  _High betweenness centrality (0.017) - this node is a cross-community bridge._
- **What connects `cmd`, `@playwright/mcp` to the rest of the system?**
  _2 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `paper.py` be split into smaller, more focused modules?**
  _Cohesion score 0.059845559845559844 - nodes in this community are weakly interconnected._
- **Why does `de` connect `de` to `rs`, `Ee`, `lightweight-charts.standalone.production.js`, `h`, `j`, `ft`, `.constructor`, `.i`?**
  _High betweenness centrality (0.015) - this node is a cross-community bridge._
- **Should `scan.py` be split into smaller, more focused modules?**
  _Cohesion score 0.054746835443037975 - nodes in this community are weakly interconnected._
- **Why does `si` connect `.Bo` to `a`, `qn`, `lightweight-charts.standalone.production.js`, `.el`, `.S_`, `.constructor`?**
  _High betweenness centrality (0.015) - this node is a cross-community bridge._
- **Should `datetime` be split into smaller, more focused modules?**
  _Cohesion score 0.06049213943950786 - nodes in this community are weakly interconnected._