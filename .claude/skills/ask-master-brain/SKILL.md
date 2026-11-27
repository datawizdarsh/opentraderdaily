---
name: ask-master-brain
description: >-
  Escalate a question from TradingBot (the local Hermes model) to the master
  brain (Claude) through the local OpenTraderDaily dashboard, wait for the
  answer and print it. Limited per New York day (escalationDailyLimit); when
  the cap is hit it exits 2 with the server's message. Use when TradingBot
  says "ask the master brain", "escalate", "get a second opinion", "I'm not
  sure about this trade", or when the account is halted, news is big, or
  signals conflict.
argument-hint: "\"question\""
---

# ask-master-brain

`${CLAUDE_SKILL_DIR}` below is this skill's folder (where this SKILL.md lives).

```bash
python3 "${CLAUDE_SKILL_DIR}/ask.py" "TSLA gapped 9% on earnings; my sim says TAKE (ev_r 0.25, p_stop 0.41). Enter or wait?"
python3 "${CLAUDE_SKILL_DIR}/ask.py" "question" --json     # {ok, run_id, status, result, costUsd, durationMs}
python3 "${CLAUDE_SKILL_DIR}/ask.py" - < question.txt       # long question from stdin
```

It POSTs `{kind:"free", source:"tradingbot", prompt}` to
`http://127.0.0.1:4747/api/runs` (override with `--url` or
`MASTER_BRAIN_URL`), follows the run's SSE stream until it ends (up to 15
minutes, `--timeout` minutes to change), and prints the answer.

- Exit 0: answered. Exit 2: the daily escalation limit is reached (HTTP 429;
  the server's message is printed) or the question was empty. Exit 1: the
  dashboard is not running, the run failed, or it timed out.
- Escalations cost real API money and are capped: ask one clear question
  with the facts (symbol, price, sim numbers, account status), not a chat.
- On exit 2, do not retry today. Act conservatively: no new entries for the
  doubtful trade.
- The master brain's answer is advice. Every paper trade still goes through
  `/trading-sim trade` and the paper broker's hard rules (15% max loss per
  trade, account halt).
