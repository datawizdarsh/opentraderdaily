# OpenTraderDaily v2 — TradingBot (Hermes), Paper Desk, Usage, Expert skills

Extends CONTRACT.md (still authoritative for v1 API). Repo root = project root. Zero npm deps; Python stdlib only.

## A. Paper broker skill — `.claude/skills/trader-paper/` (SKILL.md + paper.py)
Local simulated broker. Data dir `trader/paper/`. Prices from Yahoo chart endpoint (same UA/approach as other trader tools). Every command supports `--json` (single JSON object on stdout); exit code 0 ok, 2 rejected/validation, 1 error.

Instruments: `stock` (incl. ETFs, e.g. TSLA, SPY), `crypto` (Yahoo `BTC-USD` style, 24/7), `option` (OCC symbol as Yahoo uses it, e.g. `AAPL261218C00200000`; long calls/puts only, multiplier 100). No shorting, no margin, no futures fills (futures symbols like ES=F may be quoted but not traded).

Commands:
- `init --balance 500 [--force]` → creates account (refuse if exists unless --force; --force archives old files to `trader/paper/archive/<ts>/`).
- `market [--json]` → `{us_open, session:"pre|regular|post|closed", next_open, next_close, crypto_open:true}` using Yahoo SPY `currentTradingPeriod` (handles holidays/early closes); fallback to clock rules.
- `quote SYM... [--json]`
- `buy SYM (--dollars D | --qty Q) --stop P [--target P] --strategy day|swing|options|crypto --reason "text"` → market fill at last price + 0.05% slippage (crypto 0.1%, options use ask if available else last + 1%).
- `sell SYM [--qty Q] --reason "text"`
- `modify SYM [--stop P] [--target P]` — stop may only move UP (tighten); never below the 15% floor of the entry.
- `monitor [--json]` — idempotent, no LLM: refresh prices, fill stops (at current price if breached — record `gap:true` when loss > rule), fill targets, flatten `day` positions at/after 15:55 ET, expire options held to expiry, append equity point (at most one per minute). Returns actions taken.
- `status [--json]` → `{account:{cash, equity, start_balance, realized_pnl, unrealized_pnl, created}, rules, positions:[{symbol, type, qty, entry, last, stop, target, strategy, opened, unrealized_pnl, unrealized_pct, risk_to_stop_pct}], open_count}`
- `trades [--limit N] [--json]`

**Hard rules (code-enforced, in `trader/paper/account.json` `rules`, defaults):**
- `max_loss_pct_per_trade: 15` — buy REJECTED unless a stop is given and `(entry - stop)/entry <= 0.15` (options: on premium). Not user-overridable above 15 by the bot.
- `max_position_pct: 50` of equity per position; `max_open_positions: 5`; `cash_only: true`; stocks/options only fill when `us_open` regular session; crypto 24/7.
- Daily rules: `min_trades_per_day: 1` (quota trade via `buy --quota` after `quota_cutoff_et: "14:00"`, half size), `daily_loss_limit_pct: 10` (blocks new buys), `profit_protect_et: "15:45"` (monitor raises stops to breakeven if day P&L > 0). `status.day` = `{date, trades_today, quota_met, quota_due, day_pnl, day_pnl_pct, new_entries_blocked, block_reason}`.
- Account halt: `max_account_loss_pct: 10` from start_balance (≤ $450 on $500) → all buys rejected incl. quota, sticky `halted` in account.json until human reset (`init --force`) or human-only `rules --set`.
- Fractional qty allowed for stock/crypto (6 dp); options whole contracts.
Files: `account.json`, `positions.json`, `trades.jsonl` (each fill: `{t, side, symbol, type, qty, price, strategy, reason, realized_pnl?, pnl_pct?, gap?}`), `equity.jsonl` (`{t, equity, cash}`).
Also: `.claude/skills/ask-master-brain/` (SKILL.md + ask.py): `python3 ask.py "question"` POSTs `{kind:"free", source:"tradingbot", prompt}` to `http://127.0.0.1:4747/api/runs`, follows `/api/runs/:id/stream` until done, prints the result text. Handles 429 (daily cap) with a clear message.
Tests: `.claude/skills/trader-paper/test_paper.py` (unittest, offline via an injectable price function / env `TRADER_PAPER_PRICES=<json file>`).

## B. Expert knowledge skills (SKILL.md knowledge packs, no network)
`.claude/skills/trading-daytrading/`, `trading-swing/`, `trading-options/`, `trading-crypto/`, `trading-playbook/` (veteran process: checklist, position sizing under the 15% rule, journaling, when NOT to trade, escalation to master brain). Plus `dashboard/tradingbot.md` = TradingBot persona + per-cycle procedure.

## E. Simulation skill — `.claude/skills/trading-sim/` (SKILL.md + sim.py, stdlib only)
Decision gate used before EVERY paper buy (by TradingBot and Claude). Data from Yahoo chart (daily for swing/crypto, 5m for day; options price via underlying with Black-Scholes repricing using implied vol if available, else historical vol). All commands `--json`, deterministic with `--seed`.
- `trade SYM --entry P --stop P --target P --horizon day|Nd|Nh [--paths 10000] [--method bootstrap|gbm|both] [--type stock|crypto|option] [--option-spec ...]` → `{p_target_first, p_stop_first, p_neither, ev_r, ev_pct, median_close, p5, p95, var95_pct, cvar95_pct, max_adverse_pct_p95, methods:{bootstrap:{...}, gbm:{...}}, history:{fired, target, stop, neither}, verdict:"TAKE|SKIP", reasons:[...]}`. Bootstrap = block bootstrap of the symbol's own returns (block size ~ 5 bars) to keep volatility clustering; gbm = drift 0, vol from recent returns. `history` = walk-forward: same entry/stop/target distances applied at every past bar of the lookback.
- Gate (defaults, overridable flags): TAKE only if `ev_r > 0.1` in BOTH methods, `p_stop_first < 0.5`, and `cvar95_pct <= 15` (never beyond the 15% rule).
- `ruin --balance 500 --risk-pct X --win-rate W --payoff R [--trades 100] [--paths 10000]` → probability of drawdowns of 25/50% and ruin, median ending balance; and `kelly` fraction (report half-Kelly, capped by the 15% rule).
- `portfolio` → reads `trader/paper/positions.json`, simulates the joint 1-day P&L using bootstrap of aligned daily returns (preserves correlation) → VaR/CVaR of the whole account.
Tests offline with fixture series (env `TRADING_SIM_PRICES=<json>`).

## C. Server additions (dashboard/server.mjs)
config.json gains:
```json
"tradingbot": { "enabled": false, "model": "qwen3:8b", "provider": "ollama", "cycleMinutes": 15, "cryptoCycleMinutes": 60, "monitorSeconds": 60, "escalationDailyLimit": 5, "hermesBin": null }
```
- Runs gain `engine: "claude"|"hermes"`, `source: "user"|"tradingbot"|"scheduler"`, `tokens: {input, output, cacheRead, cacheWrite, total}`. Claude tokens from stream-json `result.usage` (`input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`). Hermes cost is 0 (local).
- New kind `tradingbot`: spawns Hermes: `hermes chat -q <prompt> --quiet --format stream-json --provider <provider> -m <model>` (cwd = project root; resolve `hermes.exe` from `%LOCALAPPDATA%\hermes\bin` or config.hermesBin). Prompt = contents of `dashboard/tradingbot.md` + "\n\nCycle context:\n" + JSON of `paper.py status --json` and `paper.py market --json`. Hermes stream-json events: `system`, `text`, `tool_use`, `tool_result`, `result` (`session_id, exit_code, text, tokens{input,output,total,cache_read,cache_write}, duration_ms`) → map to existing event schema. Never overlap two tradingbot runs.
- Escalation: `POST /api/runs` with `source:"tradingbot"` counts against `escalationDailyLimit` per NY calendar day → 429 when over.
- Loops (start with server): **monitor** every `monitorSeconds`: if `trader/paper/account.json` exists run `python3 .claude/skills/trader-paper/paper.py monitor --json` (no LLM; log actions as events in a synthetic run? No — append to `trader/paper/monitor.log` and broadcast `{type:"paper"}` on /api/events). **scheduler** (only when tradingbot.enabled): if market regular session → a tradingbot run every `cycleMinutes`; otherwise every `cryptoCycleMinutes` (crypto only).
- Endpoints:
  - `GET /api/paper` → `{status, trades (last 200), equity (all points, downsample to ≤1000), market}` (calls paper.py; `{exists:false}` if no account)
  - `POST /api/paper/init` `{balance, confirm:"RESET"}` (confirm required only if account exists)
  - `GET /api/tradingbot` → `{enabled, model, provider, hermes:{installed, version}, ollama:{up, models:[...]}, running, lastCycle, nextCycle, escalationsToday, escalationDailyLimit}`
  - `POST /api/tradingbot` `{enabled?, model?, cycleMinutes?}` → updates config
  - `POST /api/tradingbot/cycle` → start a cycle now (409 if one is running)
  - `GET /api/usage` → `{claude:{costUsd, tokens, runs}, hermes:{tokens, runs, costUsd:0}, today:{...same split}, byDay:[{date, claudeCostUsd, claudeTokens, hermesTokens, runs}], byKind:[{kind, engine, runs, costUsd, tokens}]}` from persisted runs.
  - Global `/api/events` also emits `{type:"paper"}` after monitor actions and `{type:"tradingbot", state}`.

## D. UI (dashboard/public)
Top-level tabs: **Desk** (existing), **Paper Desk**, **Usage**. Keep existing style system.
- Paper Desk: account tiles (equity, cash, P&L $ and %, vs $500 start), equity curve, open positions table (type, strategy, qty, entry, last, stop, target, unrealized, risk-to-stop % with a bar against the 15% limit), trade log, rules card ("Max loss 15% per trade — enforced by code"), market session. TradingBot panel: on/off switch, model, Hermes/Ollama health, last/next cycle, "Run cycle now", latest cycle stream (reuse run stream component), escalations today x/limit. Init/reset account form ($500 default, reset requires typing RESET).
- Usage: tiles (Claude cost today / 7d / all; tokens Claude vs TradingBot local; runs), cost-per-day bars, tokens by engine stacked, table by kind. Note: "TradingBot runs locally — $0 API cost".
- Show tokens + cost on each run card/result in the console too.
