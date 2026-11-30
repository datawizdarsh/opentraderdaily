# Graph Report - opentraderdaily  (2026-11-30)

## Corpus Check
- 83 files · ~166,725 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 8 file(s) not represented in the graph (top: (none) 4, .css 2, .Modelfile 1)

## Summary
- 3601 nodes · 8963 edges · 157 communities (112 shown, 45 thin omitted)
- Extraction: 97% EXTRACTED · 3% INFERRED · 0% AMBIGUOUS · INFERRED: 303 edges (avg confidence: 0.86)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `01e87d11`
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
- stream.js
- qn
- startProcess
- sim_ruin
- math
- palette.js
- sim_trade
- sim.py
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
- chart.py
- createTradingbotRun
- trader-budget
- research.js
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
- OpenTraderDaily
- playwright
- ask-master-brain/SKILL.md
- master-brain.md
- trunc
- OpenTraderDaily — guide for coding agents (Hermes / TradingBot dev mode, Claude)
- trading-memory
- json
- trader-pelosi
- snapshot
- analysis.js
- summarize
- ni
- sim_rank
- rs
- time_machine
- verdict
- compute
- Ci
- TMError
- history_replay
- ss
- ft
- dn
- R
- zt
- run
- j
- Xn
- bt
- de
- fn
- _e
- Indicators
- h
- Dt
- ue
- it
- argparse
- trader-analyst
- ChartError
- mr
- .Bo
- y
- a
- infer_bias
- SimClock
- Fr
- ae
- Ee
- vi
- clock12
- x
- zn
- research.py
- cr
- hr
- o
- _t
- En
- a
- ft
- Ws
- ut
- test_sim.py
- schedulerTick
- Bi
- q
- parse_feed
- MemoryTest
- Os
- OpenTraderDaily dashboard redesign — design
- a
- memory.js
- ji
- ht
- Ln
- sys
- Base
- pt
- Yr
- .constructor
- datetime
- M
- Ye
- trader-chart
- L
- lr
- Zr
- nt
- v3 — Stock Analysis tab (TradingView Lightweight Charts + shared chart data for TradingBot)
- .jt
- xr
- Vendored third-party code
- listTrader
- trader-entry
- he
- trader-news
- to_eastern
- _Text
- trading-research
- TradingBot — study session

## God Nodes (most connected - your core abstractions)
1. `$` - 133 edges
2. `h()` - 97 edges
3. `ji` - 81 edges
4. `ni` - 80 edges
5. `si` - 75 edges
6. `a()` - 71 edges
7. `PaperTest` - 68 edges
8. `Xn` - 63 edges
9. `zt` - 62 edges
10. `clear()` - 61 edges

## Surprising Connections (you probably didn't know these)
- `Review mode (`mode: "review"`, once a day after the US close)` --references--> `active()`  [INFERRED]
  dashboard/tradingbot.md → .claude/skills/trader-alerts/alerts.py
- `Each cycle — do these steps in order` --references--> `sell()`  [INFERRED]
  dashboard/tradingbot.md → .claude/skills/trading-memory/test_memory.py
- `E. Simulation skill — `.claude/skills/trading-sim/` (SKILL.md + sim.py, stdlib only)` --references--> `kelly()`  [INFERRED]
  dashboard/CONTRACT-v2.md → .claude/skills/trading-sim/sim.py
- `What it reads and writes` --references--> `fill()`  [INFERRED]
  .claude/skills/trader-broker/SKILL.md → dashboard/public/hero.js
- `Step 3: read a report` --references--> `fetch()`  [INFERRED]
  .claude/skills/trader-pelosi/SKILL.md → .claude/skills/trader-alerts/alerts.py

## Import Cycles
- None detected.

## Communities (157 total, 45 thin omitted)

### Community 0 - "paper.py"
Cohesion: 0.06
Nodes (83): Example: the reel, Safety, Setup A: Alpaca (official MCP server, Claude Desktop), Setup B: Interactive Brokers (connector in Claude's directory), Steps: the entry, Steps: while it is open, and out by the close, trader-broker, What it never does (+75 more)

### Community 1 - "scan.py"
Cohesion: 0.06
Nodes (49): _absorb(), build_universe(), chart_path(), classify(), clock_label(), cmd_daily(), cmd_orb(), confirm() (+41 more)

### Community 2 - "datetime"
Cohesion: 0.07
Nodes (47): ampm(), bar_line(), chart_path(), chart_range(), cmd_check(), cmd_watch(), emit(), on_trigger() (+39 more)

### Community 3 - "timemachine.py"
Cohesion: 0.17
Nodes (11): chart_url(), eastern_offset(), eastern_to_utc(), fetch_chart(), _get(), _nth_sunday(), parse_bars(), parse_now() (+3 more)

### Community 4 - "json"
Cohesion: 0.11
Nodes (31): active(), AlertError, cmd_add(), cmd_check(), cmd_clock(), cmd_list(), cmd_quote(), cmd_reset() (+23 more)

### Community 5 - "news.py"
Cohesion: 0.10
Nodes (23): cik_map(), collect(), collect_moves(), dedupe(), Fetcher, fingerprint(), _json_ready(), load_json() (+15 more)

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
Cohesion: 0.08
Nodes (73): renderSub(), $, clockPT(), dataTable(), etWallTime(), fmtET(), fmtETRange(), fmtIn() (+65 more)

### Community 12 - "ptr.py"
Cohesion: 0.11
Nodes (22): _amount(), describe(), download(), _fetch_and_read(), _finish(), iso(), load_index(), load_state() (+14 more)

### Community 13 - "app.js"
Cohesion: 0.11
Nodes (45): boot(), CHAIN, checkHealth(), composePreview(), connectGlobal(), createRun(), FALLBACK_TITLES, fieldValues (+37 more)

### Community 14 - "server.mjs"
Cohesion: 0.03
Nodes (64): ALLOWED_HOSTS, ALLOWED_ORIGINS, ANN_KINDS, BRAIN_PATH, calCache, CHART_INTERVALS, CHART_PY, CHART_RANGES (+56 more)

### Community 15 - "facts.py"
Cohesion: 0.08
Nodes (25): analyse(), changes(), clean_title(), _date(), exhibit_name(), facts_for(), FactsError, Fetcher (+17 more)

### Community 16 - "stream.js"
Cohesion: 0.23
Nodes (21): renderRunHead(), runUsageText(), FINAL, fmtClock(), fmtCompact(), fmtDur(), renderBotRunHead(), classifyTool() (+13 more)

### Community 17 - "qn"
Cohesion: 0.10
Nodes (3): jn(), qn, yn()

### Community 18 - "startProcess"
Cohesion: 0.15
Nodes (26): addTokens(), blockText(), buildArgs(), claudeUsageTokens(), detectSkill(), emit(), eventsPath(), firstStr() (+18 more)

### Community 19 - "sim_ruin"
Cohesion: 0.10
Nodes (17): growth_rate(), kelly(), sim_ruin(), Honest limits, How it works, rank: sorting is code, not judgment, Testing, trade: the TAKE / SKIP gate (+9 more)

### Community 20 - "math"
Cohesion: 0.24
Nodes (6): bs_inverse_S(), bs_price(), implied_vol(), ncdf(), parse_horizon(), run_gbm()

### Community 21 - "palette.js"
Cohesion: 0.15
Nodes (28): analysisSymbol(), askAnalyze(), heldSymbols(), isSymbol(), openSymbol(), toast(), build(), close() (+20 more)

### Community 22 - "sim_trade"
Cohesion: 0.16
Nodes (9): bars_per_year(), recent_window(), rel_moves(), run_bootstrap(), sim_trade(), walk_history(), args(), Short (+1 more)

### Community 23 - "sim.py"
Cohesion: 0.11
Nodes (21): atr_pct(), cache_dir(), eastern_offset(), fetch_chart(), _fixture(), _fixture_rows(), _get(), load_bars() (+13 more)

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
Cohesion: 0.17
Nodes (28): activeMission(), addAnnotation(), bad(), broadcastGlobal(), chartData(), chartInds(), chartInterval(), chartPy() (+20 more)

### Community 29 - "dev.js"
Cohesion: 0.16
Nodes (29): What it reads and writes, renderAnnotateForm(), D, devOnEvent(), devOnRun(), discard(), initDev(), latestDevRun() (+21 more)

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
Cohesion: 0.15
Nodes (12): 1. Expectancy, R and why small losses matter, 2. Risk of ruin and Kelly, 3. Sizing details, 4. Checklists, 5. Stop-management detail, 6. Psychology rules (what 20 years teaches), 7. Escalation question templates (keep them precise, include numbers), Post-trade (+4 more)

### Community 34 - "chart.py"
Cohesion: 0.20
Nodes (13): _clip(), eastern_offset(), et_of(), et_str(), fmt_plain(), main(), _nth_sunday(), _num() (+5 more)

### Community 35 - "createTradingbotRun"
Cohesion: 0.26
Nodes (20): busyMessage(), cleanText(), composeRun(), createAnalysisRun(), createDevRun(), createRun(), createStudyRun(), createTradingbotRun() (+12 more)

### Community 36 - "trader-budget"
Cohesion: 0.18
Nodes (10): Example: the reel, Rules, Safety, Step 1: set the rules once, Step 2: size the trade, Step 3: show the user, trader-budget, Weights mode (kept from v1) (+2 more)

### Community 37 - "research.js"
Cohesion: 0.16
Nodes (24): DESKS, initResearch(), load(), R, render(), renderNotes(), renderStatus(), renderTiles() (+16 more)

### Community 38 - "qn"
Cohesion: 0.15
Nodes (7): Dn(), In(), kn(), Rn(), tn, Vn(), xn()

### Community 39 - "Server"
Cohesion: 0.18
Nodes (10): Agent runner, API, Data shapes in `trader/` (for viz), Event (SSE `data:` JSON lines, also appended to `<id>.jsonl`), Files, OpenTraderDaily dashboard — build contract, Prompt composition (server-side), Run object (+2 more)

### Community 40 - "lightweight-charts.standalone.production.js"
Cohesion: 0.04
Nodes (34): as(), be(), bs(), ce(), cs(), ds(), Es(), f() (+26 more)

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
Cohesion: 0.07
Nodes (48): build_digest(), build_trades(), _clip(), cmd_add(), cmd_digest(), cmd_list(), cmd_promote(), cmd_retire() (+40 more)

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
Cohesion: 0.18
Nodes (14): alignLastBar(), isCryptoSym(), isExtended(), isRegular(), marketMode(), memoryDigestText(), memorySnapshot(), pollChart() (+6 more)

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
Cohesion: 0.16
Nodes (9): ask(), AskError, _err_body(), follow(), main(), request_json(), build_parser(), symbol() (+1 more)

### Community 59 - "trader-pelosi"
Cohesion: 0.18
Nodes (10): Example: a real alert, Safety, Step 1: what has been filed, Step 2: watch for new ones, Step 3: read a report, The rules, The Senate: the manual route, trader-pelosi (+2 more)

### Community 60 - "snapshot"
Cohesion: 0.19
Nodes (10): atr(), cluster(), compute_levels(), _last(), pivots(), px(), ref_levels(), rma() (+2 more)

### Community 61 - "analysis.js"
Cohesion: 0.07
Nodes (79): A, addLine(), aligned(), analysisOnEvent(), analysisOnRun(), applyBar(), applyVisibility(), ask() (+71 more)

### Community 63 - "summarize"
Cohesion: 0.33
Nodes (5): history_stats(), pct(), T_at(), valuer(), summarize()

### Community 65 - "sim_rank"
Cohesion: 0.22
Nodes (10): build_parser(), fmt_portfolio(), fmt_rank(), fmt_ruin(), fmt_trade(), main(), num(), short_reason() (+2 more)

### Community 67 - "time_machine"
Cohesion: 0.17
Nodes (7): build_pool(), clock24(), full_sessions(), pct(), simulate(), split_sessions(), time_machine()

### Community 68 - "verdict"
Cohesion: 0.17
Nodes (9): lean(), _until12(), verdict(), verdict_notes(), The mandatory decision sequence (every new trade, in order), Each cycle — do these steps in order, Hard rules (never break), Review mode (`mode: "review"`, once a day after the US close) (+1 more)

### Community 69 - "compute"
Cohesion: 0.20
Nodes (7): cmd_chart(), cmd_run(), compute(), main(), read_offline(), render_chart(), _write()

### Community 70 - "Ci"
Cohesion: 0.06
Nodes (4): Ci, gs(), Vt(), xi()

### Community 71 - "TMError"
Cohesion: 0.27
Nodes (6): chart_result(), load_plan(), normalize_plan(), _num(), parse_clock(), TMError

### Community 72 - "history_replay"
Cohesion: 0.25
Nodes (5): cents_away(), history_replay(), opening_range(), resolve_rule(), rule_stop()

### Community 73 - "ss"
Cohesion: 0.08
Nodes (4): g(), ps(), ss, xs()

### Community 74 - "ft"
Cohesion: 0.14
Nodes (7): ai(), ci(), dt(), ft, hi(), li(), oi()

### Community 75 - "dn"
Cohesion: 0.09
Nodes (9): an(), cn(), d(), dn, Gi(), hn(), ln(), on() (+1 more)

### Community 76 - "R"
Cohesion: 0.10
Nodes (7): C, D, I, ls(), R, T(), zs()

### Community 78 - "run"
Cohesion: 0.15
Nodes (18): bad(), cmd_analysis(), cmd_annotate(), cmd_annotations(), cmd_clear(), cmd_save_analysis(), data_dir(), dpath() (+10 more)

### Community 81 - "bt"
Cohesion: 0.14
Nodes (6): bt, e(), kr(), Lr(), Wr, zr()

### Community 83 - "fn"
Cohesion: 0.11
Nodes (4): fn(), Jn, $n(), pn()

### Community 84 - "_e"
Cohesion: 0.06
Nodes (3): _e, Le(), oe

### Community 85 - "Indicators"
Cohesion: 0.17
Nodes (10): bollinger(), compute_series(), ema(), macd(), rsi(), sma(), to_series(), true_range() (+2 more)

### Community 86 - "h"
Cohesion: 0.22
Nodes (28): alertsCard(), brokerCard(), card(), chartW(), entryCard(), fanSvg(), historyBlock(), journalCard() (+20 more)

### Community 89 - "it"
Cohesion: 0.07
Nodes (10): Er, it, ki(), Pi(), Ri(), st, u(), U (+2 more)

### Community 90 - "argparse"
Cohesion: 0.18
Nodes (7): Bars, Base, daily_rows(), Levels, quiet(), Snapshot, Store

### Community 91 - "trader-analyst"
Cohesion: 0.25
Nodes (7): Example: the reel's stock, Safety, Steps, The rules, trader-analyst, What it never does, What it reads and writes

### Community 92 - "ChartError"
Cohesion: 0.16
Nodes (13): bars_payload(), cache_dir(), ChartError, et_date(), fetch_chart(), _fixture(), _fixture_bars(), _get() (+5 more)

### Community 93 - "mr"
Cohesion: 0.11
Nodes (11): Ar(), br(), gr, ii(), Ir(), js(), mr, pr() (+3 more)

### Community 95 - "y"
Cohesion: 0.13
Nodes (4): bi(), lt, p(), y

### Community 99 - "Fr"
Cohesion: 0.12
Nodes (4): Fr, Nr(), Or, Rr()

### Community 101 - "Ee"
Cohesion: 0.10
Nodes (3): Ee, Ie(), ze

### Community 102 - "vi"
Cohesion: 0.21
Nodes (4): fi(), pi, ti(), vi

### Community 103 - "clock12"
Cohesion: 0.67
Nodes (3): clock12(), pc(), report()

### Community 104 - "x"
Cohesion: 0.13
Nodes (3): Jt, l(), x

### Community 106 - "research.py"
Cohesion: 0.14
Nodes (24): f(), append_jsonl(), cmd_digest(), cmd_next(), cmd_note(), cmd_notes(), cmd_read(), _counts() (+16 more)

### Community 107 - "cr"
Cohesion: 0.17
Nodes (4): cr, dr(), fr(), ur

### Community 112 - "a"
Cohesion: 0.13
Nodes (4): a(), di(), mi(), ui()

### Community 113 - "ft"
Cohesion: 0.14
Nodes (3): nr, sr, tr

### Community 116 - "test_sim.py"
Cohesion: 0.24
Nodes (4): Base, CLI, Portfolio, series()

### Community 117 - "schedulerTick"
Cohesion: 0.13
Nodes (24): downsample(), fmtPT(), getMarket(), hermesVersion(), lastStudyRun(), lastTradingbotRun(), loadConfig(), maybeStudy() (+16 more)

### Community 119 - "q"
Cohesion: 0.29
Nodes (3): K, q(), Q

### Community 120 - "parse_feed"
Cohesion: 0.13
Nodes (12): _AllowlistRedirects, arxiv_query(), cmd_feed(), cmd_search(), cmd_sources(), domain_of(), http_get(), load_sources() (+4 more)

### Community 122 - "Os"
Cohesion: 0.06
Nodes (8): Ce, Ge, gt, je, Os, qe, Re, Te

### Community 123 - "OpenTraderDaily dashboard redesign — design"
Cohesion: 0.18
Nodes (10): Anti-goals (failure even if it "works"), Approaches considered, Builder's calls (Claude's proposals, not user-approved specifics), Constraints, Decided with the user, Goals, Intent, Non-goals (+2 more)

### Community 124 - "a"
Cohesion: 0.12
Nodes (5): Gn(), Mn(), v(), z(), Zn()

### Community 125 - "memory.js"
Cohesion: 0.23
Nodes (15): initMemory(), KIND_LABEL, kindBadge(), lessonMeta(), loadMemory(), loadMission(), localInputValue(), M (+7 more)

### Community 128 - "ht"
Cohesion: 0.08
Nodes (6): at, H, ht, rt, W, wt

### Community 130 - "sys"
Cohesion: 0.26
Nodes (4): buy(), losing_orb(), sell(), winning_pullback()

### Community 131 - "Base"
Cohesion: 0.15
Nodes (7): build_parser(), main(), Allowlist, Base, fake(), Discovery, Notes

### Community 133 - "Yr"
Cohesion: 0.07
Nodes (7): ei, h(), jr, P, qr(), Yr, zi

### Community 135 - "datetime"
Cohesion: 0.20
Nodes (10): eastern_offset(), eastern_to_utc(), market_status(), _nth_sunday(), session(), to_eastern(), trading_day(), eastern_offset() (+2 more)

### Community 139 - "trader-chart"
Cohesion: 0.22
Nodes (7): vwap(), Commands, Data and files, Indicator definitions, JSON shapes, Rule for TradingBot (and Claude on the paper desk), trader-chart

### Community 147 - "v3 — Stock Analysis tab (TradingView Lightweight Charts + shared chart data for TradingBot)"
Cohesion: 0.50
Nodes (3): A. Skill `.claude/skills/trader-chart/` (SKILL.md, chart.py, test_chart.py) — Python stdlib, B. Server + UI, v3 — Stock Analysis tab (TradingView Lightweight Charts + shared chart data for TradingBot)

### Community 149 - "xr"
Cohesion: 0.13
Nodes (3): Mt, Sr(), xr

### Community 154 - "trader-entry"
Cohesion: 0.20
Nodes (9): Example: the reel, Rules, Safety, Steps, The rule, trader-entry, What it never does, What it reads and writes (+1 more)

### Community 156 - "trader-news"
Cohesion: 0.25
Nodes (7): Example: the reel, Safety, Steps, The rules, trader-news, What it never does, What it reads and writes

### Community 160 - "to_eastern"
Cohesion: 0.33
Nodes (5): eastern_offset(), _nth_sunday(), render(), render_moves(), to_eastern()

### Community 164 - "trading-research"
Cohesion: 0.40
Nodes (4): Commands (run from the project root), Confidence, Rules, trading-research

### Community 167 - "TradingBot — study session"
Cohesion: 0.50
Nodes (3): Hard rules, Steps, TradingBot — study session

## Knowledge Gaps
- **2 isolated node(s):** `cmd`, `@playwright/mcp`
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 1045 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **45 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `trader-broker` connect `paper.py` to `dev.js`?**
  _High betweenness centrality (0.081) - this node is a cross-community bridge._
- **What connects `cmd`, `@playwright/mcp` to the rest of the system?**
  _2 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `paper.py` be split into smaller, more focused modules?**
  _Cohesion score 0.06064993564993565 - nodes in this community are weakly interconnected._
- **Should `scan.py` be split into smaller, more focused modules?**
  _Cohesion score 0.055501460564751706 - nodes in this community are weakly interconnected._
- **Should `datetime` be split into smaller, more focused modules?**
  _Cohesion score 0.06841046277665996 - nodes in this community are weakly interconnected._
- **Should `json` be split into smaller, more focused modules?**
  _Cohesion score 0.1091581868640148 - nodes in this community are weakly interconnected._
- **Should `news.py` be split into smaller, more focused modules?**
  _Cohesion score 0.0975609756097561 - nodes in this community are weakly interconnected._