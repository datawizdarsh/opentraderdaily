#!/usr/bin/env python3
"""TradingBot memory: lessons from closed paper trades, per-setup stats, a cycle digest.

Commands (every one takes --json):
  add --kind lesson|mistake|pattern|rule-of-thumb --text "..." [--symbol S] [--strategy day|swing|options|crypto]
      [--setup NAME] [--trade-id ID] [--tags a,b] [--human]
  review [--date YYYY-MM-DD|today] [--all]   closed trades (sell fills) with no lesson yet
  stats                                      per strategy / per setup results
  digest [--max-chars 2500]                  compact text for the cycle prompt
  promote --id ID [--human]                  lesson -> active rule-of-thumb (agents: count >= 3)
  retire --id ID                             deactivate a rule-of-thumb
  list [--kind K] [--limit N]                stored lessons

Data: <project>/trader/memory/lessons.jsonl (TRADER_MEMORY_DIR overrides).
Trades: <project>/trader/paper/trades.jsonl (TRADER_PAPER_DIR overrides, same as paper.py).
TRADER_MEMORY_NOW pins the clock (ISO, UTC if it ends in Z). Exit codes: 0 ok, 2 rejected, 1 error.
Python 3.11 stdlib only.
"""

import argparse
import datetime
import json
import os
import re
import sys
import time

KINDS = ("lesson", "mistake", "pattern", "rule-of-thumb")
STRATEGIES = ("day", "swing", "options", "crypto")
PROMOTE_MIN_COUNT = 3
FLAG_MIN_TRADES = 5
HALF_LIFE_DAYS = 14.0
EPS = 1e-9


class Rejected(Exception):
    """Bad input or a rule refusal. Exit 2."""


class MemError(Exception):
    """Files or environment broke. Exit 1."""


# ---------------------------------------------------------------- paths

def project_root():
    return os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))


def mem_dir():
    d = os.environ.get("TRADER_MEMORY_DIR")
    return os.path.abspath(d) if d else os.path.join(project_root(), "trader", "memory")


def paper_dir():
    d = os.environ.get("TRADER_PAPER_DIR")
    return os.path.abspath(d) if d else os.path.join(project_root(), "trader", "paper")


def lessons_path():
    return os.path.join(mem_dir(), "lessons.jsonl")


# ---------------------------------------------------------------- time

def now_utc():
    text = os.environ.get("TRADER_MEMORY_NOW")
    if not text:
        return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0, tzinfo=None)
    return parse_t(text)


def parse_t(text):
    dt = datetime.datetime.fromisoformat(str(text).strip().replace("Z", "+00:00"))
    if dt.tzinfo is not None:
        dt = (dt - dt.utcoffset()).replace(tzinfo=None)
    return dt


def iso_z(utc):
    return utc.strftime("%Y-%m-%dT%H:%M:%SZ")


def _nth_sunday(year, month, n):
    d = datetime.date(year, month, 1)
    d += datetime.timedelta(days=(6 - d.weekday()) % 7)
    return d + datetime.timedelta(weeks=n - 1)


def ny_date(utc):
    """New York calendar date of a naive-UTC datetime (US DST rules)."""
    y = utc.year
    start = datetime.datetime.combine(_nth_sunday(y, 3, 2), datetime.time(7))
    end = datetime.datetime.combine(_nth_sunday(y, 11, 1), datetime.time(6))
    off = -4 if start <= utc < end else -5
    return (utc + datetime.timedelta(hours=off)).date()


def pt_str(utc):
    """Vancouver time (America/Vancouver, US DST rules) for human-facing text: '2026-11-27 12:45 PT'."""
    if isinstance(utc, str):
        try:
            utc = parse_t(utc)
        except ValueError:
            return utc
    y = utc.year
    start = datetime.datetime.combine(_nth_sunday(y, 3, 2), datetime.time(10))
    end = datetime.datetime.combine(_nth_sunday(y, 11, 1), datetime.time(9))
    off = -7 if start <= utc < end else -8
    return (utc + datetime.timedelta(hours=off)).strftime("%Y-%m-%d %H:%M") + " PT"


# ---------------------------------------------------------------- storage

class Lock:
    """Cross-process lock file (O_EXCL). Stale after 60 s."""

    def __init__(self, timeout=30.0):
        self.p = os.path.join(mem_dir(), ".lock")
        self.timeout = timeout
        self.fd = None

    def __enter__(self):
        os.makedirs(mem_dir(), exist_ok=True)
        deadline = time.time() + self.timeout
        while True:
            try:
                self.fd = os.open(self.p, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                os.write(self.fd, str(os.getpid()).encode())
                return self
            except (FileExistsError, PermissionError):
                try:
                    if time.time() - os.path.getmtime(self.p) > 60:
                        os.remove(self.p)
                        continue
                except OSError:
                    pass
                if time.time() > deadline:
                    raise MemError("memory is locked (%s); another memory.py is running" % self.p)
                time.sleep(0.05)

    def __exit__(self, *exc):
        try:
            os.close(self.fd)
        except OSError:
            pass
        for _ in range(50):
            try:
                os.remove(self.p)
                break
            except FileNotFoundError:
                break
            except PermissionError:
                time.sleep(0.02)


def read_jsonl(p):
    out = []
    if not os.path.exists(p):
        return out
    for _ in range(20):
        try:
            with open(p, encoding="utf-8") as fh:
                for line in fh:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        out.append(json.loads(line))
                    except ValueError:
                        continue    # skip a torn line rather than fail the whole cycle
            return out
        except PermissionError:
            out = []
            time.sleep(0.05)
    raise MemError("cannot read %s" % p)


def write_jsonl_atomic(p, rows):
    tmp = "%s.%d.tmp" % (p, os.getpid())
    with open(tmp, "w", encoding="utf-8") as fh:
        for r in rows:
            fh.write(json.dumps(r) + "\n")
        fh.flush()
        os.fsync(fh.fileno())
    for i in range(40):     # Windows: a reader holding p open makes os.replace fail briefly
        try:
            os.replace(tmp, p)
            return
        except PermissionError:
            time.sleep(0.05 * (1 + i // 10))
    os.replace(tmp, p)


def load_lessons():
    return read_jsonl(lessons_path())


def load_trades():
    return read_jsonl(os.path.join(paper_dir(), "trades.jsonl"))


# ---------------------------------------------------------------- helpers

def norm_text(text):
    return re.sub(r"[^a-z0-9]+", " ", str(text).lower()).strip()


def r2(x):
    return None if x is None else round(float(x), 2)


def r3(x):
    return None if x is None else round(float(x), 3)


def setup_of(reason):
    """Setup name = first word of the buy reason ('ORB SPY; sim ...' -> 'orb')."""
    m = re.match(r"\s*([A-Za-z0-9][A-Za-z0-9_+\-/.]*)", reason or "")
    return m.group(1).strip(".;:,").lower() if m else "unknown"


_NUM = r"(-?\d+(?:\.\d+)?)"


def parse_sim(reason):
    """Pull sim numbers quoted in a buy reason. Missing pieces are simply absent."""
    s = reason or ""
    out = {}
    m = re.search(r"ev_r\s*[:=]?\s*b\s*[=:]\s*" + _NUM + r"[\s,/]*g\s*[=:]\s*" + _NUM, s)
    if m:
        out["ev_r_b"], out["ev_r_g"] = float(m.group(1)), float(m.group(2))
        out["ev_r"] = (out["ev_r_b"] + out["ev_r_g"]) / 2
    else:
        m = re.search(r"\bev(?:_r)?\s*[=:]\s*" + _NUM, s)
        if m:
            out["ev_r"] = float(m.group(1))
    m = re.search(r"p_stop(?:_first)?\s*[=:]\s*" + _NUM, s)
    if m:
        out["p_stop"] = float(m.group(1))
    m = re.search(r"cvar95\s*[=:]\s*" + _NUM, s)
    if m:
        out["cvar95_pct"] = float(m.group(1))
    return out


def trade_id(sell):
    digits = re.sub(r"[^0-9T]", "", str(sell.get("t", "")))[:15]
    return "%s-%s" % (sell.get("symbol", "?"), digits)


MULT = {"option": 100}


OPEN_SIDES = ("buy", "short")       # paper.py: `buy` opens a long, `short` opens a short
CLOSE_SIDES = ("sell", "cover")     # `sell` closes a long, `cover` closes a short


def _direction(r):
    """+1 long, -1 short. Shorts: side 'short'/'cover', or position_side/direction 'short', or short: true."""
    if r.get("side") in ("short", "cover") or r.get("short") is True:
        return -1
    if str(r.get("position_side") or r.get("direction") or "").lower() == "short":
        return -1
    return 1


def build_trades(rows, lessons=None):
    """Pair closing fills (sell/cover) with their opening fill (buy/short). Returns (fills, round_trips).

    fills: one per sell fill (what `review` lists). round_trips: one per closed (or partly closed)
    position, P&L summed over its fills, R = pnl / initial $ risk (what `stats` counts).
    """
    setup_override = {}
    for l in lessons or []:
        if l.get("setup"):
            for tid in l.get("trade_ids") or []:
                setup_override[tid] = l["setup"].lower()
    open_lots = {}
    fills, trips = [], []
    seen_ids = {}
    for r in rows:
        sym = r.get("symbol")
        if not sym:
            continue
        side = r.get("side")
        if side in OPEN_SIDES:
            lot = open_lots.get(sym)
            if lot is None:
                lot = {"buy": r, "qty": 0.0, "buy_qty": 0.0, "fills": [], "dir": _direction(r)}
                open_lots[sym] = lot
            lot["qty"] += float(r.get("qty") or 0)
            lot["buy_qty"] += float(r.get("qty") or 0)
            continue
        if side not in CLOSE_SIDES:
            continue
        lot = open_lots.get(sym)
        buy = lot["buy"] if lot else {}
        d = lot["dir"] if lot else (-1 if side == "cover" or _direction(r) < 0 else 1)
        if "realized_pnl" not in r:
            if not (lot and buy.get("price") is not None and r.get("price") is not None):
                continue
            r = dict(r, realized_pnl=r2(d * (float(r["price"]) - float(buy["price"])) * float(r.get("qty") or 0)
                                        * MULT.get(buy.get("type"), 1)))
        tid = trade_id(r)
        if tid in seen_ids:
            seen_ids[tid] += 1
            tid = "%s-%d" % (tid, seen_ids[tid])
        else:
            seen_ids[tid] = 1
        entry = buy.get("price")
        stop = buy.get("stop")
        exitp = r.get("price")
        rmult = None
        if entry is not None and stop is not None and exitp is not None and d * (entry - stop) > EPS:
            # long: (exit - entry) / (entry - stop); short: (entry - exit) / (stop - entry)
            rmult = d * (float(exitp) - float(entry)) / (d * (float(entry) - float(stop)))
        hold_min = None
        if buy.get("t") and r.get("t"):
            try:
                hold_min = int(round((parse_t(r["t"]) - parse_t(buy["t"])).total_seconds() / 60))
            except ValueError:
                pass
        reason = buy.get("reason") or ""
        setup = setup_override.get(tid) or setup_of(reason)
        if lot:
            lot["qty"] -= float(r.get("qty") or 0)
        partial = bool(lot) and lot["qty"] > EPS
        f = {"trade_id": tid, "symbol": sym, "side": "short" if d < 0 else "long",
             "type": r.get("type") or buy.get("type"),
             "strategy": r.get("strategy") or buy.get("strategy"), "setup": setup,
             "entry_t": buy.get("t"), "exit_t": r.get("t"), "entry": entry, "exit": exitp,
             "stop": stop, "target": buy.get("target"), "qty": r.get("qty"),
             "pnl": r.get("realized_pnl"), "pnl_pct": r.get("pnl_pct"), "r": r3(rmult),
             "trigger": r.get("trigger") or "manual", "gap": bool(r.get("gap")),
             "quota": bool(buy.get("quota")), "hold_min": hold_min, "partial": partial,
             "exit_pt": pt_str(r["t"]) if r.get("t") else None, "buy_reason": reason, "exit_reason": r.get("reason") or "", "sim": parse_sim(reason),
             "matched_buy": bool(lot)}
        fills.append(f)
        if lot:
            lot["fills"].append(f)
            if not partial:
                trips.append(_trip(lot))
                del open_lots[sym]
        else:
            trips.append(_trip({"buy": {}, "buy_qty": 0.0, "fills": [f], "dir": d}))
    for lot in open_lots.values():      # partly sold, still open: count what has been realized
        if lot["fills"]:
            trips.append(_trip(lot))
    trips.sort(key=lambda t: t["exit_t"] or "")
    return fills, trips


def _trip(lot):
    fs = lot["fills"]
    first, last = fs[0], fs[-1]
    buy = lot["buy"]
    pnl = sum(float(f["pnl"] or 0) for f in fs)
    risk = None
    if buy.get("price") is not None and buy.get("stop") is not None and lot["buy_qty"] > 0:
        per = lot.get("dir", 1) * (float(buy["price"]) - float(buy["stop"]))
        if per > EPS:
            risk = per * lot["buy_qty"] * MULT.get(buy.get("type"), 1)
    return {"trade_ids": [f["trade_id"] for f in fs], "symbol": first["symbol"], "side": first["side"],
            "strategy": first["strategy"],
            "setup": first["setup"], "entry_t": first["entry_t"], "exit_t": last["exit_t"],
            "pnl": round(pnl, 2), "r": r3(pnl / risk) if risk else first["r"],
            "trigger": last["trigger"], "stopped": any(f["trigger"] == "stop" for f in fs),
            "gap": any(f["gap"] for f in fs), "quota": first["quota"], "sim": first["sim"],
            "open": lot.get("qty", 0) > EPS}


# ---------------------------------------------------------------- stats

def summarize(trips):
    n = len(trips)
    out = {"trades": n, "wins": 0, "win_rate": None, "avg_r": None, "expectancy_r": None,
           "expectancy_usd": None, "total_pnl": 0.0, "best": None, "worst": None, "gaps": 0,
           "stops": 0, "sim": None}
    if not n:
        return out
    wins = [t for t in trips if (t["pnl"] or 0) > 0]
    losses = [t for t in trips if (t["pnl"] or 0) <= 0]
    out["wins"] = len(wins)
    out["win_rate"] = r3(len(wins) / n)
    out["total_pnl"] = r2(sum(t["pnl"] or 0 for t in trips))
    out["expectancy_usd"] = r2(out["total_pnl"] / n)
    out["gaps"] = sum(1 for t in trips if t["gap"])
    out["stops"] = sum(1 for t in trips if t["stopped"])
    withr = [t for t in trips if t["r"] is not None]
    if withr:
        rw = [t["r"] for t in withr if (t["pnl"] or 0) > 0]
        rl = [t["r"] for t in withr if (t["pnl"] or 0) <= 0]
        k = len(withr)
        out["avg_r"] = r3(sum(t["r"] for t in withr) / k)
        avg_win = sum(rw) / len(rw) if rw else 0.0
        avg_loss = -sum(rl) / len(rl) if rl else 0.0
        out["expectancy_r"] = r3(len(rw) / k * avg_win - len(rl) / k * avg_loss)
        b = max(withr, key=lambda t: t["r"])
        w = min(withr, key=lambda t: t["r"])
    else:
        b = max(trips, key=lambda t: t["pnl"] or 0)
        w = min(trips, key=lambda t: t["pnl"] or 0)
    out["best"] = {"symbol": b["symbol"], "r": b["r"], "pnl": b["pnl"], "trade_id": b["trade_ids"][0]}
    out["worst"] = {"symbol": w["symbol"], "r": w["r"], "pnl": w["pnl"], "trade_id": w["trade_ids"][0]}
    ps = [t for t in trips if "p_stop" in t["sim"]]
    ev = [t for t in trips if "ev_r" in t["sim"] and t["r"] is not None]
    if ps or ev:
        sim = {"n_p_stop": len(ps), "n_ev": len(ev)}
        if ps:
            sim["p_stop_pred"] = r3(sum(t["sim"]["p_stop"] for t in ps) / len(ps))
            sim["stop_rate_real"] = r3(sum(1 for t in ps if t["stopped"]) / len(ps))
        if ev:
            sim["ev_r_pred"] = r3(sum(t["sim"]["ev_r"] for t in ev) / len(ev))
            sim["r_real"] = r3(sum(t["r"] for t in ev) / len(ev))
        out["sim"] = sim
    return out


def flag_of(s):
    if s["trades"] < FLAG_MIN_TRADES:
        return None
    e = s["expectancy_r"] if s["expectancy_r"] is not None else s["expectancy_usd"]
    if e is None:
        return None
    if e < 0:
        return "AVOID"
    if e > 0:
        return "FAVOR"
    return None


def compute_stats(trips):
    def group(key):
        g = {}
        for t in trips:
            g.setdefault(t[key] or "unknown", []).append(t)
        out = {}
        for k, v in sorted(g.items()):
            s = summarize(v)
            s["flag"] = flag_of(s)
            out[k] = s
        return out
    return {"overall": summarize(trips), "by_side": group("side"), "by_strategy": group("strategy"),
            "by_setup": group("setup"),
            "quota": summarize([t for t in trips if t["quota"]]),
            "non_quota": summarize([t for t in trips if not t["quota"]])}


# ---------------------------------------------------------------- commands

def cmd_add(a):
    text = (a.text or "").strip()
    if len(norm_text(text)) < 8:
        raise Rejected("--text is too short; write one concrete sentence (what happened, why, what to do next time)")
    if len(text) > 600:
        raise Rejected("--text is over 600 characters; keep one lesson short and concrete")
    tags = [t.strip().lower() for t in (a.tags or "").split(",") if t.strip()]
    utc = now_utc()
    with Lock():
        rows = load_lessons()
        n = norm_text(text)
        hit = next((r for r in rows if r.get("norm") == n), None)
        if hit:
            hit["count"] = int(hit.get("count", 1)) + 1
            hit["last_seen"] = iso_z(utc)
            if a.trade_id and a.trade_id not in hit.setdefault("trade_ids", []):
                hit["trade_ids"].append(a.trade_id)
            for t in tags:
                if t not in hit.setdefault("tags", []):
                    hit["tags"].append(t)
            for k in ("symbol", "strategy", "setup"):
                if getattr(a, k) and not hit.get(k):
                    hit[k] = getattr(a, k).lower() if k == "setup" else getattr(a, k)
            rec, dup = hit, True
        else:
            nums = [int(m.group(1)) for r in rows for m in [re.match(r"L(\d+)$", str(r.get("id", "")))] if m]
            rec = {"id": "L%04d" % ((max(nums) if nums else 0) + 1), "t": iso_z(utc), "kind": a.kind,
                   "text": text, "norm": n, "symbol": (a.symbol or "").upper() or None, "strategy": a.strategy,
                   "setup": a.setup.lower() if a.setup else None,
                   "trade_ids": [a.trade_id] if a.trade_id else [], "tags": tags, "count": 1,
                   "last_seen": iso_z(utc), "active": bool(a.kind == "rule-of-thumb" and a.human),
                   "by": "human" if a.human else "agent"}
            rows.append(rec)
            dup = False
        write_jsonl_atomic(lessons_path(), rows)
    msg = ("seen again: %s now x%d" % (rec["id"], rec["count"])) if dup else ("added %s (%s)" % (rec["id"], rec["kind"]))
    if a.kind == "rule-of-thumb" and not rec.get("active"):
        msg += "; not active yet - promote it once it has been seen >= %d times" % PROMOTE_MIN_COUNT
    return {"ok": True, "duplicate": dup, "lesson": public(rec)}, msg


def public(rec):
    return {k: v for k, v in rec.items() if k != "norm"}


def cmd_review(a):
    lessons = load_lessons()
    fills, _ = build_trades(load_trades(), lessons)
    reviewed = {tid for l in lessons for tid in (l.get("trade_ids") or [])}
    day = None
    if a.date:
        day = ny_date(now_utc()) if a.date == "today" else _date(a.date)
    out = []
    for f in fills:
        if day and (not f["exit_t"] or ny_date(parse_t(f["exit_t"])) != day):
            continue
        f = dict(f, reviewed=f["trade_id"] in reviewed)
        if f["reviewed"] and not a.all:
            continue
        out.append(f)
    res = {"date": day.isoformat() if day else None, "count": len(out),
           "unreviewed": sum(1 for f in out if not f["reviewed"]), "trades": out}
    if not out:
        return res, "No %sclosed trades%s." % ("" if a.all else "unreviewed ",
                                               (" on %s" % day.isoformat()) if day else "")
    lines = ["%d closed trade(s)%s:" % (len(out), (" on %s" % day.isoformat()) if day else "")]
    for f in out:
        lines.append("%s %s %s%s %s/%s entry %s exit %s stop %s | R %s pnl %s | %s%s%s | held %s min%s" % (
            f["exit_pt"] or "?", f["trade_id"], f["symbol"], " SHORT" if f["side"] == "short" else "", f["strategy"], f["setup"], f["entry"], f["exit"], f["stop"],
            "?" if f["r"] is None else "%+.2f" % f["r"], f["pnl"], f["trigger"],
            " GAP" if f["gap"] else "", " QUOTA" if f["quota"] else "", f["hold_min"],
            " (reviewed)" if f["reviewed"] else ""))
        lines.append("   buy reason: %s" % (f["buy_reason"] or "-"))
    lines.append("Write ONE lesson per trade: memory.py add --kind lesson|mistake|pattern --trade-id ID --setup S --text \"...\"")
    return res, "\n".join(lines)


def _date(s):
    try:
        return datetime.date.fromisoformat(s)
    except ValueError:
        raise Rejected("--date must be YYYY-MM-DD or 'today'")


def _fmt_r(x):
    return "?" if x is None else "%+.2fR" % x


def stat_line(name, s):
    if not s["trades"]:
        return "%s: no trades" % name
    wr = "?" if s["win_rate"] is None else "%d%%" % round(s["win_rate"] * 100)
    t = "%s: n=%d win %s exp %s ($%+.2f/trade)" % (name, s["trades"], wr, _fmt_r(s["expectancy_r"]),
                                                   s["expectancy_usd"] or 0)
    if s.get("sim") and "p_stop_pred" in s["sim"]:
        t += " p_stop pred %.2f real %.2f" % (s["sim"]["p_stop_pred"], s["sim"]["stop_rate_real"])
    if s.get("sim") and "ev_r_pred" in s["sim"]:
        t += " ev pred %s real %s" % (_fmt_r(s["sim"]["ev_r_pred"]), _fmt_r(s["sim"]["r_real"]))
    if s["gaps"]:
        t += " gaps %d" % s["gaps"]
    if s.get("flag"):
        t += " " + s["flag"]
    return t


def short_line(name, s):
    """Compact per-setup line for the digest."""
    wr = "?" if s["win_rate"] is None else "%d%%" % round(s["win_rate"] * 100)
    t = "%s n=%d win %s exp %s" % (name, s["trades"], wr, _fmt_r(s["expectancy_r"]))
    sim = s.get("sim") or {}
    if "p_stop_pred" in sim:
        t += " stop-rate sim %.2f/real %.2f" % (sim["p_stop_pred"], sim["stop_rate_real"])
    if s["gaps"]:
        t += " gaps %d" % s["gaps"]
    return t + (" " + s["flag"] if s.get("flag") else "")


def cmd_stats(a):
    lessons = load_lessons()
    _, trips = build_trades(load_trades(), lessons)
    st = compute_stats(trips)
    lines = ["STATS as of %s" % pt_str(now_utc()), stat_line("ALL", st["overall"])]
    for k, s in st["by_side"].items():
        lines.append(stat_line("side " + k, s))
    for k, s in st["by_strategy"].items():
        lines.append(stat_line("strategy " + k, s))
    for k, s in st["by_setup"].items():
        lines.append(stat_line("setup " + k, s))
    lines.append(stat_line("quota trades", st["quota"]))
    lines.append(stat_line("gated trades", st["non_quota"]))
    return st, "\n".join(lines)


def _weight(l, utc):
    try:
        age = max(0.0, (utc - parse_t(l.get("last_seen") or l.get("t"))).total_seconds() / 86400)
    except (ValueError, TypeError):
        age = 0.0
    return int(l.get("count", 1)) * 0.5 ** (age / HALF_LIFE_DAYS)


def _clip(s, n):
    s = " ".join(str(s).split())
    return s if len(s) <= n else s[:max(0, n - 3)] + "..."


def build_digest(max_chars=2500):
    lessons = load_lessons()
    fills, trips = build_trades(load_trades(), lessons)
    st = compute_stats(trips)
    utc = now_utc()
    reviewed = {tid for l in lessons for tid in (l.get("trade_ids") or [])}
    rules = [l for l in lessons if l.get("active") and not l.get("retired")]
    mistakes = sorted([l for l in lessons if l.get("kind") == "mistake" and not l.get("active")],
                      key=lambda l: -_weight(l, utc))
    counts = {"lessons": len(lessons), "active_rules": len(rules),
              "mistakes": sum(1 for l in lessons if l.get("kind") == "mistake"),
              "closed_trades": len(trips), "unreviewed": sum(1 for f in fills if f["trade_id"] not in reviewed)}
    sections = []     # (header, [lines]) in priority order; lower sections are dropped first
    head = "MEMORY (as of %s): %d closed trades, %d lessons, %d unreviewed" % (
        pt_str(utc), counts["closed_trades"], counts["lessons"], counts["unreviewed"])
    flags = []
    for k, s in st["by_setup"].items():
        if s["flag"]:
            flags.append("%s setup %s (n=%d, exp %s)" % (s["flag"], k, s["trades"], _fmt_r(s["expectancy_r"])))
    if "short" in st["by_side"] and st["by_side"]["short"]["flag"] == "AVOID":
        s = st["by_side"]["short"]
        flags.append("AVOID shorts (n=%d, exp %s)" % (s["trades"], _fmt_r(s["expectancy_r"])))
    for k, s in st["by_strategy"].items():
        if s["flag"] == "AVOID":
            flags.append("AVOID strategy %s (n=%d, exp %s)" % (k, s["trades"], _fmt_r(s["expectancy_r"])))
    if flags:
        sections.append(("FLAGS (obey):", flags))
    if rules:
        sections.append(("RULES OF THUMB (obey):", ["[%s] %s" % (l["id"], _clip(l["text"], 220)) for l in rules]))
    if mistakes:
        sections.append(("RECURRING MISTAKES:", ["[%s x%d] %s" % (l["id"], l.get("count", 1), _clip(l["text"], 200))
                                                 for l in mistakes[:5]]))
    ranked = sorted(st["by_setup"].items(), key=lambda kv: (-kv[1]["trades"], kv[0]))
    setup_lines = [short_line(k, s) for k, s in ranked]
    if "short" in st["by_side"]:
        setup_lines.append(short_line("SHORTS", st["by_side"]["short"]))
    if st["quota"]["trades"] and "quota" not in st["by_setup"]:
        setup_lines.append(short_line("QUOTA trades", st["quota"]))
    if setup_lines:
        sections.append(("SETUP STATS:", setup_lines))
    recent = sorted(lessons, key=lambda l: l.get("last_seen") or l.get("t") or "", reverse=True)[:5]
    if recent:
        sections.append(("LAST LESSONS:", ["[%s %s%s] %s" % (l["id"], l.get("kind"),
                                                            (" " + l["setup"]) if l.get("setup") else "",
                                                            _clip(l["text"], 180)) for l in recent]))
    if not lessons and not trips:
        sections.append(("", ["No history yet. Follow the playbook; write a lesson after every closed trade."]))
    text = _fit(head, sections, max_chars)
    return {"text": text, "stats": st, "counts": counts}


def _fit(head, sections, max_chars):
    max_chars = max(80, int(max_chars))
    out = _clip(head, max_chars)
    for hdr, lines in sections:
        block = ("\n" + hdr) if hdr else ""
        for ln in lines:
            room = max_chars - len(out) - len(block) - 3      # 3 = "\n- "
            if room < 40:
                break
            block += "\n- " + _clip(ln, room)
        if block.count("\n- "):
            out += block
    return out[:max_chars]


def cmd_digest(a):
    d = build_digest(a.max_chars)
    return d, d["text"]


def _find(rows, lid):
    for r in rows:
        if str(r.get("id", "")).upper() == lid.upper():
            return r
    raise Rejected("no lesson with id %s" % lid)


def cmd_promote(a):
    with Lock():
        rows = load_lessons()
        r = _find(rows, a.id)
        if not a.human and int(r.get("count", 1)) < PROMOTE_MIN_COUNT:
            raise Rejected("%s has been seen %d time(s); agents may promote only lessons seen >= %d times. "
                           "This refusal is final: do not retry it (the count rises only when the same lesson "
                           "is added again after a new trade)." % (r["id"], int(r.get("count", 1)), PROMOTE_MIN_COUNT))
        r["active"] = True
        r["retired"] = False
        r["promoted_t"] = iso_z(now_utc())
        r["promoted_by"] = "human" if a.human else "agent"
        write_jsonl_atomic(lessons_path(), rows)
    return {"ok": True, "lesson": public(r)}, "promoted %s to an active rule-of-thumb" % r["id"]


def cmd_retire(a):
    with Lock():
        rows = load_lessons()
        r = _find(rows, a.id)
        r["active"] = False
        r["retired"] = True
        r["retired_t"] = iso_z(now_utc())
        write_jsonl_atomic(lessons_path(), rows)
    return {"ok": True, "lesson": public(r)}, "retired %s" % r["id"]


def cmd_list(a):
    rows = [public(r) for r in load_lessons() if not a.kind or r.get("kind") == a.kind]
    rows = rows[-a.limit:] if a.limit else rows
    lines = ["[%s %s x%d%s, last %s] %s" % (r["id"], r.get("kind"), r.get("count", 1),
                                            " ACTIVE" if r.get("active") else "", pt_str(r.get("last_seen") or "?"),
                                            r.get("text")) for r in rows] or ["no lessons"]
    return {"lessons": rows}, "\n".join(lines)


# ---------------------------------------------------------------- cli

def parser():
    p = argparse.ArgumentParser(prog="memory.py", description="TradingBot memory: lessons, stats, digest.")
    sub = p.add_subparsers(dest="cmd", required=True)

    def add(name, **kw):
        s = sub.add_parser(name, **kw)
        s.add_argument("--json", action="store_true", help="machine-readable output")
        return s

    s = add("add", help="store a lesson (dedupes by normalized text)")
    s.add_argument("--kind", required=True, choices=KINDS)
    s.add_argument("--text", required=True)
    s.add_argument("--symbol")
    s.add_argument("--strategy", choices=STRATEGIES)
    s.add_argument("--setup")
    s.add_argument("--trade-id", dest="trade_id")
    s.add_argument("--tags")
    s.add_argument("--human", action="store_true", help="added by a human (a rule-of-thumb is active at once)")
    s = add("review", help="closed trades without a lesson")
    s.add_argument("--date", help="YYYY-MM-DD or 'today' (New York date of the exit)")
    s.add_argument("--all", action="store_true", help="include trades that already have a lesson")
    add("stats", help="per strategy / setup results")
    s = add("digest", help="compact memory text for the cycle prompt")
    s.add_argument("--max-chars", dest="max_chars", type=int, default=2500)
    s = add("promote", help="make a lesson an active rule-of-thumb")
    s.add_argument("--id", required=True)
    s.add_argument("--human", action="store_true", help="a human is promoting (no count requirement)")
    s = add("retire", help="deactivate a rule-of-thumb")
    s.add_argument("--id", required=True)
    s = add("list", help="stored lessons")
    s.add_argument("--kind", choices=KINDS)
    s.add_argument("--limit", type=int, default=0)
    return p


CMDS = {"add": cmd_add, "review": cmd_review, "stats": cmd_stats, "digest": cmd_digest,
        "promote": cmd_promote, "retire": cmd_retire, "list": cmd_list}


def main(argv=None):
    a = parser().parse_args(argv)
    try:
        res, text = CMDS[a.cmd](a)
    except Rejected as e:
        _emit(a, {"ok": False, "error": str(e)}, "REJECTED: %s" % e, sys.stderr)
        return 2
    except (MemError, OSError) as e:
        _emit(a, {"ok": False, "error": str(e)}, "ERROR: %s" % e, sys.stderr)
        return 1
    _emit(a, res, text, sys.stdout)
    return 0


def _emit(a, obj, text, stream):
    if getattr(a, "json", False):
        print(json.dumps(obj, indent=None if a.cmd == "digest" else 1), file=sys.stdout)
    else:
        print(text, file=stream)


if __name__ == "__main__":
    sys.exit(main())
