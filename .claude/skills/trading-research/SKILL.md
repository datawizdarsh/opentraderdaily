---
name: trading-research
description: >-
  TradingBot's study skill. Searches and reads ONLY verified sources
  (regulators, exchanges, central banks, arXiv quantitative finance and
  working-paper archives — the allowlist in sources.json) and stores short
  cited notes per future desk: crypto, stocks, options, ETFs, 0DTE. Use for
  hourly study sessions, "research X", "what does the evidence say about Y",
  "study session", "research notes", or building the knowledge for a new desk.
  Never trades.
---

# trading-research

Study verified sources and keep **cited, checkable notes** for five future desks:
`crypto`, `stocks`, `options`, `etfs`, `0dte`.

## Rules
- Fetch only through `research.py`. It refuses anything that is not https on an allowlisted
  domain (redirects included). Do not use other web tools, `curl` or `wget` for study.
- A note must cite a page you fetched with `research.py read` (in the last 14 days). Write only what
  that page says. Never invent numbers, authors or results; if the page shows only an abstract,
  say "abstract:" and do not claim details from the full paper.
- One note = one concrete takeaway a trader could test (effect, size, horizon, conditions, caveat).
- Study notes are background knowledge, NOT trade signals. Nothing here changes the paper desk
  rules, and a study session never places, modifies or closes trades.
- `sources.json` is human-edited. Do not change it.

## Commands (run from the project root)
```
python3 .claude/skills/trading-research/research.py next --json
python3 .claude/skills/trading-research/research.py search --query "words" --limit 6 --json
python3 .claude/skills/trading-research/research.py feed --desk DESK --limit 6 --json
python3 .claude/skills/trading-research/research.py read https://ALLOWLISTED/PAGE --max-chars 8000 --json
python3 .claude/skills/trading-research/research.py note --desk DESK --topic "topic" --kind finding|technique|risk|statistic|definition --confidence low|medium|high --source https://SAME/PAGE --text "one takeaway"
python3 .claude/skills/trading-research/research.py notes --desk DESK --limit 20 --json
python3 .claude/skills/trading-research/research.py digest --json
python3 .claude/skills/trading-research/research.py sources --json
```
- `search` = arXiv (q-fin categories). Use `https://arxiv.org/abs/ID` links with `read`; PDFs are refused.
- `feed` = recent items from regulator/central-bank feeds tagged for the desk (often macro; skip off-topic ones).

## Confidence
- `high`: peer-reviewed or official (regulator/exchange) and directly on topic.
- `medium`: working paper/preprint with a clear method and sample.
- `low`: abstract only, small sample, or indirect evidence.

Data lives in `trader/research/` (gitignored): `notes.jsonl`, `reads.jsonl`, `state.json`.
Tests: `python -m unittest test_research` in this folder (offline).
