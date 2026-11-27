#!/usr/bin/env python3
"""Ask the master brain (Claude, via the local OpenTraderDaily dashboard). Stdlib only.

    python3 ask.py "question"
    python3 ask.py - < question.txt          # read the question from stdin
    python3 ask.py "question" --json         # {ok, run_id, status, result, costUsd, durationMs}

POSTs {kind:"free", source:"tradingbot", prompt} to http://127.0.0.1:4747/api/runs,
follows /api/runs/<id>/stream (SSE) until the run ends, prints the result text.
Each call counts against the dashboard's escalationDailyLimit (America/New_York day).

Exit codes: 0 answered, 2 daily escalation cap reached (HTTP 429) or bad input,
1 error (dashboard down, run failed, timeout).
Env: MASTER_BRAIN_URL (default http://127.0.0.1:4747).
"""

import argparse
import json
import os
import socket
import sys
import time
import urllib.error
import urllib.request

DEFAULT_URL = os.environ.get("MASTER_BRAIN_URL", "http://127.0.0.1:4747")
FINAL = ("done", "error", "stopped")


class AskError(Exception):
    def __init__(self, msg, code=1):
        super().__init__(msg)
        self.code = code


def _err_body(e):
    try:
        body = e.read().decode("utf-8", "replace")
    except Exception:
        return ""
    try:
        return json.loads(body).get("error") or body
    except ValueError:
        return body


def request_json(url, data=None, timeout=30):
    req = urllib.request.Request(url, data=json.dumps(data).encode() if data is not None else None,
                                 headers={"Content-Type": "application/json", "Accept": "application/json"},
                                 method="POST" if data is not None else "GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        msg = _err_body(e)
        if e.code == 429:
            raise AskError("master brain unavailable: %s" % (msg or "daily escalation limit reached"), 2)
        raise AskError("dashboard answered HTTP %d: %s" % (e.code, msg), 2 if e.code == 400 else 1)
    except (urllib.error.URLError, ConnectionError, socket.timeout) as e:
        raise AskError("cannot reach the dashboard at %s (%s). Start it with: node dashboard/server.mjs"
                       % (url.split("/api")[0], getattr(e, "reason", e)))


def follow(base, run_id, deadline):
    """Read the run's SSE stream. Returns (status, result_event or None)."""
    url = "%s/api/runs/%s/stream" % (base, run_id)
    req = urllib.request.Request(url, headers={"Accept": "text/event-stream"})
    status, result = None, None
    remaining = max(1.0, deadline - time.time())
    try:
        with urllib.request.urlopen(req, timeout=remaining) as r:
            data_lines = []
            while True:
                if time.time() > deadline:
                    raise AskError("timed out waiting for the master brain (run %s still going)" % run_id)
                raw = r.readline()
                if not raw:
                    break
                line = raw.decode("utf-8", "replace").rstrip("\r\n")
                if line.startswith("data:"):
                    data_lines.append(line[5:].lstrip())
                    continue
                if line == "" and data_lines:
                    payload = "\n".join(data_lines)
                    data_lines = []
                    try:
                        ev = json.loads(payload)
                    except ValueError:
                        continue
                    if ev.get("type") == "result":
                        result = ev
                    elif ev.get("type") == "status":
                        status = ev.get("status")
                        if status in FINAL:
                            break
    except socket.timeout:
        raise AskError("timed out waiting for the master brain (run %s)" % run_id)
    except urllib.error.HTTPError as e:
        raise AskError("stream answered HTTP %d: %s" % (e.code, _err_body(e)))
    except urllib.error.URLError as e:
        raise AskError("stream failed: %s" % getattr(e, "reason", e))
    return status, result


def ask(prompt, base=DEFAULT_URL, source="tradingbot", timeout_s=900):
    base = base.rstrip("/")
    deadline = time.time() + timeout_s
    run = request_json(base + "/api/runs", {"kind": "free", "source": source, "prompt": prompt})
    run_id = run.get("id")
    if not run_id:
        raise AskError("dashboard did not return a run id: %s" % json.dumps(run)[:300])
    status, result = follow(base, run_id, deadline)
    text = result.get("text") if result else None
    cost = result.get("costUsd") if result else None
    dur = result.get("durationMs") if result else None
    if status not in FINAL or text is None:
        # stream ended early (or no result event): read the persisted run
        info = request_json("%s/api/runs/%s" % (base, run_id)).get("run") or {}
        status = info.get("status", status)
        text = text if text is not None else info.get("result")
        cost = cost if cost is not None else info.get("costUsd")
        dur = dur if dur is not None else info.get("durationMs")
    if status != "done":
        raise AskError("master brain run %s ended with status %s%s" % (run_id, status, (": " + text) if text else ""))
    return {"ok": True, "run_id": run_id, "status": status, "result": text or "", "costUsd": cost, "durationMs": dur}


def main(argv=None):
    ap = argparse.ArgumentParser(description="Ask the master brain (Claude) through the local dashboard.")
    ap.add_argument("question", help='the question, or "-" to read stdin')
    ap.add_argument("--url", default=DEFAULT_URL)
    ap.add_argument("--source", default="tradingbot", choices=("tradingbot", "user"))
    ap.add_argument("--timeout", type=float, default=15, help="minutes to wait (default 15)")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    q = sys.stdin.read() if a.question == "-" else a.question
    if not q.strip():
        print("empty question", file=sys.stderr)
        return 2
    try:
        res = ask(q.strip(), a.url, a.source, a.timeout * 60)
    except AskError as e:
        if a.json:
            print(json.dumps({"ok": False, "error": str(e), "capped": e.code == 2}))
        else:
            print(str(e), file=sys.stderr)
        return e.code
    print(json.dumps(res) if a.json else res["result"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
