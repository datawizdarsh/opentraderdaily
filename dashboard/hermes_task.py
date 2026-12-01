#!/usr/bin/env python3
"""Delegate one chore to the Hermes worker (local model) through the dashboard and print its final reply.

    python dashboard/hermes_task.py --agent phil [--timeout 540] "task text"

Exit 0 = Hermes replied (text on stdout); exit 1 = error / timeout (reason on stderr).
Hermes may only read data, run quotes/scans/sim.py and add memory notes; the server stops any worker that tries to trade.
stdlib only.
"""
import argparse
import json
import math
import sys
import time
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:4747"
FINAL = {"done", "error", "stopped"}
POLL_SECONDS = 5


def call(method, path, body=None, timeout=20):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method, headers={
        "Origin": BASE, "Content-Type": "application/json", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read().decode() or "null")
    except urllib.error.HTTPError as e:
        try:
            payload = json.loads(e.read().decode() or "null")
        except Exception:
            payload = None
        return e.code, payload
    except (urllib.error.URLError, OSError, TimeoutError) as e:
        raise RuntimeError(f"dashboard not reachable at {BASE}: {e}")


def main(argv=None):
    ap = argparse.ArgumentParser(description="Run a chore on the Hermes worker via the dashboard")
    ap.add_argument("--agent", default="tradingbot", help="tradingbot | phil | philpm")
    ap.add_argument("--timeout", type=int, default=540, help="max seconds to wait in total (default 540, keep under 600)")
    ap.add_argument("task", help="what Hermes should do (exact commands + what to report)")
    a = ap.parse_args(argv)
    timeout = max(60, min(a.timeout, 590))
    # the worker's own wall-clock cap leaves headroom for queueing/startup
    task_minutes = max(1, min(10, math.ceil(timeout / 60) - 1))
    try:
        code, res = call("POST", "/api/hermes/task", {"agent": a.agent, "prompt": a.task, "timeoutMinutes": task_minutes})
        if code != 200 or not isinstance(res, dict) or "id" not in res:
            print(f"hermes_task: could not start the task (HTTP {code}): {(res or {}).get('error') if isinstance(res, dict) else res}", file=sys.stderr)
            return 1
        rid = res["id"]
        deadline = time.time() + timeout
        while True:
            code, res = call("GET", f"/api/runs/{rid}/result")
            if code == 200 and isinstance(res, dict) and res.get("status") in FINAL:
                break
            if code not in (200, 404) and code >= 500:
                print(f"hermes_task: server error {code} while polling", file=sys.stderr)
                return 1
            if time.time() >= deadline:
                call("POST", f"/api/runs/{rid}/stop", {})
                print(f"hermes_task: timed out after {timeout}s (run {rid} stopped)", file=sys.stderr)
                return 1
            time.sleep(POLL_SECONDS)
    except RuntimeError as e:
        print(f"hermes_task: {e}", file=sys.stderr)
        return 1
    text = (res.get("text") or "").strip()
    if res["status"] != "done":
        why = res.get("note") or res["status"]
        print(f"hermes_task: worker run {rid} ended as {res['status']} ({why})" + (f"\n{text}" if text else ""), file=sys.stderr)
        return 1
    print(text if text else "(Hermes returned no text)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
