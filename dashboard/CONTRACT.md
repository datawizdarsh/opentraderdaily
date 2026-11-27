# OpenTraderDaily dashboard — build contract

Project root: the repo root (skills in `.claude/skills/trader-*`, data in `trader/`).
Dashboard: `dashboard/`. Node 24, **zero npm dependencies**, ESM. Windows 11 host.

## Files
- `dashboard/server.mjs` — HTTP server + agent runner (server agent owns)
- `dashboard/public/index.html`, `public/app.js`, `public/styles.css` — UI (UI agent owns)
- `dashboard/routines.json` — the 5 routines (fixed, do not edit)
- `dashboard/master-brain.md` — guidelines appended to every agent run (fixed)
- `dashboard/config.json` — created by server on first run if missing
- `dashboard/runs/` — persisted runs (`<id>.json` meta, `<id>.jsonl` events)

## Server
- `node dashboard/server.mjs` → listens on **127.0.0.1:4747 only**. Serves `public/` statically.
- config.json defaults: `{ "port": 4747, "maxConcurrent": 4, "model": null, "mcpAllow": ["mcp__playwright"], "disallow": ["mcp__alpaca"] }`

### Agent runner
Each run spawns the Claude Code CLI in the project root (uses the user's existing login — no API key):
```
claude -p --output-format stream-json --verbose
  --append-system-prompt-file dashboard/master-brain.md
  --permission-mode acceptEdits
  --allowedTools "Bash(python3:*)" "Bash(python:*)" Read Write Edit Glob Grep WebSearch WebFetch Skill <mcpAllow...> [Agent for orchestrate]
  --disallowedTools <disallow...>
  [--model <model>] [--resume <session_id> for replies]
```
Prompt goes on **stdin** (avoids Windows quoting). On Windows spawn `claude` with `shell: true` or resolve `claude.cmd`; verify it works. Kill whole process tree on stop (`taskkill /pid <pid> /T /F` on win32).
Concurrency cap = maxConcurrent; extra runs queue with status `queued`.

### Prompt composition (server-side)
- `skill`: `/<skill> <prompt>` (prompt may be empty → `/<skill>` runs its default)
- `routine`: pick `routines[id].variations[variation]`, replace `{{field}}` with inputs (empty → "(not provided)"), `{{date}}` → today `YYYY-MM-DD` America/New_York; append `\n\nGuardrail: ` + `guardrail`.
- `orchestrate`: `"Orchestrate this goal as master brain using the trader skills and parallel sub-agents: " + prompt`; adds `Agent` to allowedTools.
- `free`: prompt as-is.

### Run object
```json
{ "id": "r_<time36><rand>", "kind": "skill|routine|orchestrate|free", "skill": "trader-scanner"|null,
  "routine": "premarket"|null, "variation": "standard"|null, "title": "short label", "prompt": "composed prompt",
  "status": "queued|running|done|error|stopped", "sessionId": "..."|null, "createdAt": iso, "endedAt": iso|null,
  "costUsd": number|null, "durationMs": number|null, "activeSkills": ["trader-news", ...], "result": "final text"|null }
```
`activeSkills`: detected from stream events — `Skill` tool_use input, Bash commands containing `trader-<name>/`, or `/trader-<name>` text. Every detection emits an `activity` event.

### Event (SSE `data:` JSON lines, also appended to `<id>.jsonl`)
```json
{ "t": iso, "type": "status|text|tool|tool_result|activity|result|stderr|user", "runId": "...", ...payload }
```
- `status`: `{status}`; `text`: `{text}` (assistant text block); `tool`: `{name, input}` (input truncated to 2KB);
  `tool_result`: `{text, isError}` (truncated 4KB); `activity`: `{skill}`; `result`: `{text, costUsd, durationMs}`; `stderr`: `{text}`; `user`: `{text}` (replies).

### API
| method | path | body / result |
|---|---|---|
| GET | `/api/skills` | `[{name, title, description, tools:["scan.py",...]}]` from `.claude/skills/*/SKILL.md` frontmatter (title = text before first "." of description) |
| GET | `/api/routines` | contents of routines.json |
| GET | `/api/runs` | run objects, newest first (max 100) |
| POST | `/api/runs` | `{kind, skill?, routine?, variation?, inputs?, prompt?}` → run object |
| GET | `/api/runs/:id` | `{run, events}` |
| GET | `/api/runs/:id/stream` | SSE: replays past events then live; closes after final status |
| POST | `/api/runs/:id/reply` | `{message}` → resumes session with `--resume`, same run id, status back to running |
| POST | `/api/runs/:id/stop` | kills it → status `stopped` |
| GET | `/api/events` | global SSE: `{type:"run", run}` whenever any run changes; `{type:"activity", runId, skill}` |
| GET | `/api/trader` | `{exists, files:[{path, size, mtime, json?|text?}]}` recursive under `trader/`; inline parsed JSON for .json ≤ 512KB, text for .md/.txt ≤ 64KB, skip others (meta only) |
| GET | `/api/health` | `{ok, claude: "<claude --version output>"|null}` |

Validation: reject unknown skill/routine/variation ids (400), reject bodies > 64KB, JSON errors → 400 with message. Paths in static serving must not escape `public/`.

## Data shapes in `trader/` (for viz)
Read the Python tools in `.claude/skills/trader-*/` to learn exact shapes (`--write` targets: `trader/plan.json`, `trader/orders.json`, `trader/state/*.json`, scanner/timemachine outputs). UI must fall back to a generic JSON tree for unknown files and show empty states when `trader/` doesn't exist yet.

## Safety (non-negotiable)
- Bind 127.0.0.1 only. No auth needed because local-only, but reject requests whose `Origin` header is set and isn't `http://127.0.0.1:4747` or `http://localhost:4747` (CSRF guard).
- Brokerage MCP tools always in `--disallowedTools`. Dashboard never places orders.
- UI shows a persistent "Not financial advice · Paper by default · Orders need your yes in Claude Code" note.
