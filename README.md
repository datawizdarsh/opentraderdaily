# OpenTraderDaily

A local trading-desk dashboard on top of the eleven `/trader-*` skills (`.claude/skills/`).
Claude is the master brain: every button launches a Claude Code agent (`claude -p`) on your
own Claude login, with the skills, web search/fetch and allowed MCP tools, plus the desk rules
in `dashboard/master-brain.md`.

## Run

```
node dashboard/server.mjs
```
Open http://127.0.0.1:4747 (or double-click `start.cmd`).

## What's on it
- **Agent map** — the 11 skills as a pipeline (scanner → news → entry → exit → timemachine → budget → risk → broker, plus alerts and scheduled intel). Live status, one-click runs.
- **Master brain console** — give the desk a goal; Claude splits it across parallel skill sub-agents and merges the answer. Stream, reply, stop.
- **Routines** — the 5 daily prompts: pre-market checklist, chart analysis, order flow/DOM, macro news, journal reflection. Each has variations and a live prompt preview (`dashboard/routines.json`).
- **Desk data** — charts of whatever the skills wrote to `trader/` (plan, Time Machine odds, scans, orders, risk, journal).

## Settings — `dashboard/config.json`
`maxConcurrent` parallel agents, `model`, `mcpAllow` (MCP servers agents may use), `disallow` (always includes the brokerage MCP).

## Safety
Local only (127.0.0.1). Dashboard agents cannot place orders — brokerage tools are blocked;
approve tickets yourself in an interactive Claude Code session. Not financial advice. Paper first.
Agent runs use your Claude plan's usage.
