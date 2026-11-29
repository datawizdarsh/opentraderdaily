#!/usr/bin/env python3
"""trader-chart: chart data, indicators, support/resistance and shared annotations.

One source of chart truth for the Stock Analysis tab and for TradingBot. Bars
come from Yahoo's chart JSON (cached a few seconds in the temp folder), the
indicators are computed here in plain Python (no pandas), and annotations /
saved analyses live in trader/analysis/ so the UI, Claude and TradingBot all
see the same lines and notes.

Commands (every one takes --json):
  bars SYM --interval 5m [--range 1d] [--prepost]
  indicators SYM --interval 1d [--range 6mo] [--ind sma20,sma50,ema9,ema21,vwap,bb20,rsi14,macd,atr14]
  levels SYM [--interval 1d] [--range 6mo]
  snapshot SYM                      compact text for an agent (or --json)
  annotate SYM --kind level|marker|note --price P [--time T] [--text ..] [--color role] [--author ..]
  annotations SYM / clear SYM [--id ID]
  save-analysis SYM --text ".." [--bias bullish|bearish|neutral] [--author ..] / analysis SYM

Env: TRADER_CHART_PRICES=<fixture json> (offline), TRADER_ANALYSIS_DIR=<data dir>.
Exit codes: 0 ok, 2 bad input, 1 data/network/file error.
Python 3.11 stdlib only.
"""

import argparse
import calendar
import datetime
import json
import math
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

UA = "Mozilla/5.0 (compatible; day-trader-skill/2.0; +https://github.com/Jakeschincariol/day-trader-skill)"
HOSTS = ("query2", "query1")
BACKOFF = 5.0
PAUSE = 0.5
INTERVALS = ("1m", "5m", "15m", "30m", "1h", "1d", "1wk")
INTRADAY = ("1m", "5m", "15m", "30m", "1h")
RANGES = ("1d", "5d", "1mo", "3mo", "6mo", "1y", "2y", "5y")
RANGE_DAYS = {"1d": 1, "5d": 5, "1mo": 31, "3mo": 92, "6mo": 183, "1y": 366, "2y": 731, "5y": 1827}
DEFAULT_RANGE = {"1m": "1d", "5m": "5d", "15m": "5d", "30m": "1mo", "1h": "1mo", "1d": "6mo", "1wk": "2y"}
YAHOO_INTERVAL = {"1h": "60m"}
INTERVAL_SEC = {"1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "1d": 86400, "1wk": 604800}
CACHE_TTL = 5          # seconds, intraday
CACHE_TTL_DAILY = 20   # seconds, 1d / 1wk
DEFAULT_IND = "sma20,sma50,ema9,ema21,vwap,bb20,rsi14,macd,atr14"
KINDS = ("level", "marker", "note")
BIASES = ("bullish", "bearish", "neutral")
MAX_ANNOTATIONS = 50
MAX_ANALYSES = 20
SNAPSHOT_MAX = 1200
SYM_RE = re.compile(r"^[A-Za-z0-9.^=\-]{1,24}$")
WORD_RE = re.compile(r"^[a-z][a-z0-9_-]{0,23}$")
OPEN_MIN, CLOSE_MIN, PRE_MIN, POST_MIN = 9 * 60 + 30, 16 * 60, 4 * 60, 20 * 60


class ChartError(Exception):
    def __init__(self, msg, code=1):
        super().__init__(msg)
        self.code = code


def bad(msg):
    return ChartError(msg, 2)


# ---------------------------------------------------------------- clock (copied from trading-sim)

def _nth_sunday(year, month, n):
    d = datetime.date(year, month, 1)
    d += datetime.timedelta(days=(6 - d.weekday()) % 7)
    return d + datetime.timedelta(weeks=n - 1)


def eastern_offset(utc):
    y = utc.year
    start = datetime.datetime.combine(_nth_sunday(y, 3, 2), datetime.time(7, 0))
    end = datetime.datetime.combine(_nth_sunday(y, 11, 1), datetime.time(6, 0))
    return -4 if start <= utc.replace(tzinfo=None) < end else -5


def et_of(ts):
    """unix seconds -> naive New York datetime."""
    utc = datetime.datetime(1970, 1, 1) + datetime.timedelta(seconds=int(ts))
    return utc + datetime.timedelta(hours=eastern_offset(utc))


def et_date(ts):
    return et_of(ts).date().isoformat()


def et_str(ts):
    return et_of(ts).strftime("%Y-%m-%d %H:%M") + " ET"


def session_at(ts, crypto=False):
    if crypto:
        return "24h"
    et = et_of(ts)
    m = et.hour * 60 + et.minute
    if et.weekday() >= 5:
        return "closed"
    if OPEN_MIN <= m < CLOSE_MIN:
        return "regular"
    if PRE_MIN <= m < OPEN_MIN:
        return "pre"
    if CLOSE_MIN <= m < POST_MIN:
        return "post"
    return "closed"


def parse_time(text):
    """unix seconds (or ms), or ISO date/time; naive ISO is New York time."""
    s = str(text).strip()
    try:
        v = float(s)
        return int(v / 1000) if v > 1e12 else int(v)
    except ValueError:
        pass
    try:
        dt = datetime.datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        raise bad("--time wants unix seconds or an ISO date/time, got %r" % s)
    if dt.tzinfo is not None:
        return int(dt.timestamp())
    guess = dt - datetime.timedelta(hours=eastern_offset(dt + datetime.timedelta(hours=5)))
    return calendar.timegm(guess.timetuple())


def iso_now():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------------------------------------------------------------- numbers

def px(x):
    if x is None:
        return None
    if isinstance(x, float) and not math.isfinite(x):
        return None
    return round(x, 4) if abs(x) >= 1 else float("%.6g" % x)


def pct(a, b):
    return (a - b) / b * 100.0 if b else 0.0


# ---------------------------------------------------------------- data (Yahoo, copied conventions from trading-sim)

def _get(url, timeout=20):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


def yahoo_get(path):
    """GET a Yahoo finance path. query2 first, one retry after 429, then query1."""
    last = None
    for n, host in enumerate(HOSTS):
        if n:
            time.sleep(PAUSE)
        for attempt in (0, 1):
            try:
                return _get("https://%s.finance.yahoo.com%s" % (host, path))
            except urllib.error.HTTPError as e:
                last = e.code
                if e.code == 429 and attempt == 0:
                    time.sleep(BACKOFF)
                    continue
                if e.code == 429 or e.code >= 500:
                    break
                if e.code == 404:
                    raise ChartError("Yahoo has no data at %s (HTTP 404): check the symbol" % path)
                raise ChartError("Yahoo answered HTTP %d for %s" % (e.code, path))
            except (urllib.error.URLError, OSError) as e:
                raise ChartError("could not reach Yahoo: %s" % getattr(e, "reason", e))
    raise ChartError("Yahoo answered HTTP %s on both hosts. Try again later." % last)


def cache_dir():
    d = os.path.join(tempfile.gettempdir(), "trader-chart-cache")
    os.makedirs(d, exist_ok=True)
    return d


def fetch_chart(sym, interval, rng, prepost):
    safe = re.sub(r"[^A-Za-z0-9=_-]", "_", sym)
    path = os.path.join(cache_dir(), "%s_%s_%s_%d.json" % (safe, interval, rng, int(prepost)))
    ttl = CACHE_TTL if interval in INTRADAY else CACHE_TTL_DAILY
    try:
        if time.time() - os.path.getmtime(path) < ttl:
            with open(path, encoding="utf-8") as fh:
                return json.load(fh)
    except (OSError, ValueError):
        pass
    q = "range=%s&interval=%s&includePrePost=%s" % (rng, YAHOO_INTERVAL.get(interval, interval),
                                                     "true" if prepost else "false")
    text = yahoo_get("/v8/finance/chart/%s?%s" % (urllib.parse.quote(sym), q))
    try:
        data = json.loads(text)
    except ValueError:
        raise ChartError("Yahoo returned something that is not JSON for %s" % sym)
    try:
        tmp = "%s.%d.tmp" % (path, os.getpid())
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(data, fh)
        os.replace(tmp, path)
    except OSError:
        pass
    return data


def parse_chart(data, sym):
    chart = (data or {}).get("chart") or {}
    res = chart.get("result")
    if not res:
        err = chart.get("error") or {}
        raise ChartError("Yahoo has no data for %s: %s" % (sym, err.get("description") or "unknown symbol"))
    r = res[0]
    meta = r.get("meta") or {}
    stamps = r.get("timestamp") or []
    q = ((r.get("indicators") or {}).get("quote") or [{}])[0] or {}
    cols = [q.get(k) or [] for k in ("open", "high", "low", "close", "volume")]
    bars = []
    for i, t in enumerate(stamps):
        o, h, l, c, v = [col[i] if i < len(col) else None for col in cols]
        if t is None or None in (o, h, l, c) or min(o, h, l, c) <= 0:
            continue
        bars.append({"t": int(t), "o": float(o), "h": float(h), "l": float(l), "c": float(c),
                     "v": float(v or 0)})
    return meta, bars


def _fixture():
    path = os.environ.get("TRADER_CHART_PRICES")
    if not path:
        return None
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError) as e:
        raise ChartError("could not read TRADER_CHART_PRICES %s: %s" % (path, e))


def _fixture_bars(rows, interval):
    step = INTERVAL_SEC[interval]
    base = 1767225600  # 2026-01-01 00:00 UTC, only used when rows carry no time
    out = []
    for i, r in enumerate(rows):
        if isinstance(r, (int, float)):
            t, o, h, l, c, v = base + i * step, r, r, r, r, 0
        elif isinstance(r, dict):
            c = r["c"]
            t, o, h, l, v = r.get("t", base + i * step), r.get("o", c), r.get("h", c), r.get("l", c), r.get("v", 0)
        elif len(r) == 6:
            t, o, h, l, c, v = r
        elif len(r) == 5:
            (t, o, h, l, c), v = r, 0
        else:
            raise ChartError("fixture row %d: want a close, {t,o,h,l,c,v} or [t,o,h,l,c(,v)]" % i)
        out.append({"t": int(t), "o": float(o), "h": float(h), "l": float(l), "c": float(c), "v": float(v or 0)})
    return out


def load(sym, interval, rng, prepost=False):
    """-> (meta, bars) oldest first; bars are dicts {t,o,h,l,c,v}."""
    fx = _fixture()
    if fx is not None:
        entry = fx.get(sym)
        if entry is None:
            raise ChartError("fixture has no series for %s" % sym)
        meta = {}
        if isinstance(entry, dict):
            meta = entry.get("meta") or {}
            rows = entry.get(interval) or entry.get("bars") or entry.get("any")
            if rows is None:
                raise ChartError("fixture has no %s bars for %s" % (interval, sym))
        else:
            rows = entry
        bars = _fixture_bars(rows, interval)
        if bars and rng in RANGE_DAYS and interval in ("1d", "1wk"):
            cut = bars[-1]["t"] - RANGE_DAYS[rng] * 86400
            bars = [b for b in bars if b["t"] > cut]
        return meta, bars
    meta, bars = parse_chart(fetch_chart(sym, interval, rng, prepost), sym)
    if not bars:
        raise ChartError("Yahoo returned no bars for %s %s %s" % (sym, interval, rng))
    if interval == "1d":    # Yahoo sometimes repeats today's daily bar with a live timestamp
        dedup = []
        for b in bars:
            if dedup and et_date(dedup[-1]["t"]) == et_date(b["t"]):
                dedup[-1] = b
            else:
                dedup.append(b)
        bars = dedup
    return meta, bars


def is_crypto(meta, sym):
    return (meta.get("instrumentType") == "CRYPTOCURRENCY") or sym.endswith("-USD")


def prev_close_of(meta, bars, interval, rng):
    for k in ("regularMarketPreviousClose", "previousClose", "prev_close"):
        if meta.get(k):
            return float(meta[k])
    if rng == "1d" and meta.get("chartPreviousClose"):
        return float(meta["chartPreviousClose"])
    if not bars:
        return None
    if interval in ("1d", "1wk"):
        return bars[-2]["c"] if len(bars) > 1 else None
    today = et_date(bars[-1]["t"])
    for b in reversed(bars):
        if et_date(b["t"]) < today:
            return b["c"]
    return meta.get("chartPreviousClose")


def bars_payload(sym, interval, rng, prepost=False):
    meta, bars = load(sym, interval, rng, prepost)
    crypto = is_crypto(meta, sym)
    last_bar = bars[-1] if bars else None
    price, ptime = meta.get("regularMarketPrice"), meta.get("regularMarketTime")
    if last_bar and (price is None or ptime is None or last_bar["t"] > int(ptime)):
        price, ptime = last_bar["c"], last_bar["t"]
    now = int(time.time()) if _fixture() is None else int(ptime or 0)
    session = session_at(now, crypto)
    if session == "regular" and ptime and now - int(ptime) > 1800:
        session = "closed"      # a weekday holiday: the clock says open, the tape says not
    out = {
        "symbol": sym, "interval": interval, "range": rng, "tz": "America/New_York",
        "currency": meta.get("currency") or "USD",
        "bars": [{"t": b["t"], "o": px(b["o"]), "h": px(b["h"]), "l": px(b["l"]), "c": px(b["c"]),
                  "v": int(b["v"])} for b in bars],
        "last": {"price": px(float(price)) if price is not None else None,
                 "time": int(ptime) if ptime else None, "session": session},
        "prev_close": px(prev_close_of(meta, bars, interval, rng)),
    }
    return out, meta, bars


# ---------------------------------------------------------------- indicators (lists aligned to input; None = undefined)

def sma(xs, n):
    out = [None] * len(xs)
    s = 0.0
    for i, x in enumerate(xs):
        s += x
        if i >= n:
            s -= xs[i - n]
        if i >= n - 1:
            out[i] = s / n
    return out


def ema(xs, n):
    """alpha = 2/(n+1), seeded by the SMA of the first n defined values. None inputs are skipped."""
    out = [None] * len(xs)
    a = 2.0 / (n + 1)
    seed, prev = [], None
    for i, x in enumerate(xs):
        if x is None:
            continue
        if prev is None:
            seed.append(x)
            if len(seed) == n:
                prev = sum(seed) / n
                out[i] = prev
            continue
        prev = a * x + (1 - a) * prev
        out[i] = prev
    return out


def rma(xs, n):
    """Wilder smoothing: seeded by the SMA of the first n values, then (prev*(n-1)+x)/n."""
    out = [None] * len(xs)
    seed, prev = [], None
    for i, x in enumerate(xs):
        if x is None:
            continue
        if prev is None:
            seed.append(x)
            if len(seed) == n:
                prev = sum(seed) / n
                out[i] = prev
            continue
        prev = (prev * (n - 1) + x) / n
        out[i] = prev
    return out


def rsi(closes, n=14):
    gains = [None] + [max(closes[i] - closes[i - 1], 0.0) for i in range(1, len(closes))]
    losses = [None] + [max(closes[i - 1] - closes[i], 0.0) for i in range(1, len(closes))]
    ag, al = rma(gains, n), rma(losses, n)
    out = [None] * len(closes)
    for i in range(len(closes)):
        if ag[i] is None:
            continue
        if al[i] == 0:
            out[i] = 50.0 if ag[i] == 0 else 100.0
        else:
            out[i] = 100.0 - 100.0 / (1.0 + ag[i] / al[i])
    return out


def true_range(bars):
    tr = []
    for i, b in enumerate(bars):
        if i == 0:
            tr.append(b["h"] - b["l"])
        else:
            pc = bars[i - 1]["c"]
            tr.append(max(b["h"] - b["l"], abs(b["h"] - pc), abs(b["l"] - pc)))
    return tr


def atr(bars, n=14):
    return rma(true_range(bars), n)


def macd(closes, fast=12, slow=26, sig=9):
    ef, es = ema(closes, fast), ema(closes, slow)
    line = [f - s if f is not None and s is not None else None for f, s in zip(ef, es)]
    signal = ema(line, sig)
    hist = [m - s if m is not None and s is not None else None for m, s in zip(line, signal)]
    return line, signal, hist


def bollinger(closes, n=20, k=2.0):
    mid = sma(closes, n)
    up, lo = [None] * len(closes), [None] * len(closes)
    for i in range(n - 1, len(closes)):
        w = closes[i - n + 1:i + 1]
        m = mid[i]
        sd = math.sqrt(sum((x - m) ** 2 for x in w) / n)    # population stdev
        up[i], lo[i] = m + k * sd, m - k * sd
    return up, mid, lo


def vwap(bars):
    """Session VWAP of the typical price, reset on each New York date."""
    out = [None] * len(bars)
    day, pv, vol = None, 0.0, 0.0
    for i, b in enumerate(bars):
        d = et_date(b["t"])
        if d != day:
            day, pv, vol = d, 0.0, 0.0
        pv += (b["h"] + b["l"] + b["c"]) / 3.0 * b["v"]
        vol += b["v"]
        if vol > 0:
            out[i] = pv / vol
    return out


def to_series(bars, vals):
    return [{"t": b["t"], "v": px(v)} for b, v in zip(bars, vals) if v is not None]


IND_RE = re.compile(r"^(sma|ema|rsi|atr|bb)(\d{1,3})$|^(macd|vwap)$")


def parse_ind(text):
    out = []
    for name in (text or DEFAULT_IND).lower().split(","):
        name = name.strip()
        if not name:
            continue
        m = IND_RE.match(name)
        if not m or (m.group(2) and not 2 <= int(m.group(2)) <= 400):
            raise bad("unknown indicator %r (try sma20, ema9, rsi14, atr14, bb20, macd, vwap)" % name)
        if name not in out:
            out.append(name)
    return out


def compute_series(bars, names, interval):
    closes = [b["c"] for b in bars]
    series = {}
    for name in names:
        m = IND_RE.match(name)
        kind, n = (m.group(1), int(m.group(2))) if m.group(1) else (m.group(3), None)
        if kind == "sma":
            series[name] = to_series(bars, sma(closes, n))
        elif kind == "ema":
            series[name] = to_series(bars, ema(closes, n))
        elif kind == "rsi":
            series[name] = to_series(bars, rsi(closes, n))
        elif kind == "atr":
            series[name] = to_series(bars, atr(bars, n))
        elif kind == "bb":
            up, mid, lo = bollinger(closes, n, 2.0)
            series[name] = {"upper": to_series(bars, up), "mid": to_series(bars, mid), "lower": to_series(bars, lo)}
        elif kind == "macd":
            line, signal, hist = macd(closes)
            series[name] = {"macd": to_series(bars, line), "signal": to_series(bars, signal),
                            "hist": to_series(bars, hist)}
        elif kind == "vwap":
            series[name] = to_series(bars, vwap(bars)) if interval in INTRADAY else []
    return series


# ---------------------------------------------------------------- levels

def pivots(bars, k=2):
    """k-bar fractals (k=2 -> 5-bar). -> list of (index, price, 'high'|'low')."""
    out = []
    for i in range(k, len(bars) - k):
        h, l = bars[i]["h"], bars[i]["l"]
        left, right = bars[i - k:i], bars[i + 1:i + k + 1]
        if all(h > b["h"] for b in left) and all(h >= b["h"] for b in right):
            out.append((i, h, "high"))
        if all(l < b["l"] for b in left) and all(l <= b["l"] for b in right):
            out.append((i, l, "low"))
    return out


def cluster(points, tol, n):
    """Greedy price clusters of pivots within tol. Strength = sum of recency weights (0.5..1 per touch)."""
    clusters = []
    for i, p, _ in sorted(points, key=lambda x: x[1]):
        if clusters and abs(p - clusters[-1]["mean"]) <= tol:
            c = clusters[-1]
            c["pts"].append((i, p))
            c["mean"] = sum(q for _, q in c["pts"]) / len(c["pts"])
        else:
            clusters.append({"pts": [(i, p)], "mean": p})
    span = max(n - 1, 1)
    out = []
    for c in clusters:
        out.append({"price": c["mean"], "touches": len(c["pts"]),
                    "strength": sum(0.5 + 0.5 * i / span for i, _ in c["pts"]),
                    "last": max(i for i, _ in c["pts"])})
    return out


def swing_levels(bars, last_price, per_side=3):
    if len(bars) < 5:
        return []
    a = atr(bars, 14) if len(bars) >= 15 else [None]
    av = a[-1] if a[-1] else last_price * 0.01
    cl = cluster(pivots(bars), 0.5 * av, len(bars))
    sup = [c for c in cl if c["price"] < last_price]
    res = [c for c in cl if c["price"] >= last_price]
    key = lambda c: (-c["strength"], abs(c["price"] - last_price))
    out = []
    for kind, group in (("support", sup), ("resistance", res)):
        for c in sorted(group, key=key)[:per_side]:
            out.append({"price": px(c["price"]), "kind": kind, "strength": round(c["strength"], 2),
                        "touches": c["touches"]})
    return out


def ref_levels(daily):
    """prior day H/L/C (the bar before the latest daily bar) and 52-week high/low."""
    out = []
    if len(daily) >= 2:
        p = daily[-2]
        out += [{"price": px(p["h"]), "kind": "pdh", "strength": 0, "touches": 0},
                {"price": px(p["l"]), "kind": "pdl", "strength": 0, "touches": 0},
                {"price": px(p["c"]), "kind": "pdc", "strength": 0, "touches": 0}]
    if daily:
        cut = daily[-1]["t"] - 365 * 86400
        yr = [b for b in daily if b["t"] > cut]
        out += [{"price": px(max(b["h"] for b in yr)), "kind": "52wh", "strength": 0, "touches": 0},
                {"price": px(min(b["l"] for b in yr)), "kind": "52wl", "strength": 0, "touches": 0}]
    return out


def compute_levels(sym, interval, rng):
    big = rng if RANGE_DAYS[rng] > 366 else "1y"
    dmeta, daily = load(sym, "1d", big)
    if interval == "1d":
        cut = daily[-1]["t"] - RANGE_DAYS[rng] * 86400
        bars, meta = [b for b in daily if b["t"] > cut], dmeta
    else:
        meta, bars = load(sym, interval, rng)
    last = float(dmeta.get("regularMarketPrice") or daily[-1]["c"])
    if interval != "1d" and bars and bars[-1]["t"] > daily[-1]["t"]:
        last = bars[-1]["c"]
    lv = swing_levels(bars, last) + ref_levels(daily)
    lv.sort(key=lambda x: -x["price"])
    a = atr(daily, 14)[-1] if len(daily) >= 15 else None
    return {"symbol": sym, "interval": interval, "range": rng, "last": px(last),
            "atr14_daily": px(a), "levels": lv}


# ---------------------------------------------------------------- storage (atomic write + lock, copied from trader-paper)

def data_dir():
    d = os.environ.get("TRADER_ANALYSIS_DIR")
    if d:
        return os.path.abspath(d)
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
    return os.path.join(root, "trader", "analysis")


def dpath(name):
    return os.path.join(data_dir(), name)


class Lock:
    """Cross-process lock file (O_EXCL). Stale after 120 s."""

    def __init__(self, timeout=30.0):
        self.p = dpath(".lock")
        self.timeout = timeout
        self.fd = None

    def __enter__(self):
        os.makedirs(data_dir(), exist_ok=True)
        deadline = time.time() + self.timeout
        while True:
            try:
                self.fd = os.open(self.p, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                os.write(self.fd, ("%d %s" % (os.getpid(), iso_now())).encode())
                return self
            except FileExistsError:
                try:
                    if time.time() - os.path.getmtime(self.p) > 120:
                        os.remove(self.p)
                        continue
                except OSError:
                    pass
                if time.time() > deadline:
                    raise ChartError("analysis store is locked (%s); another chart.py is writing" % self.p)
                time.sleep(0.05)
            except PermissionError:
                if time.time() > deadline:
                    raise ChartError("cannot create lock %s" % self.p)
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


def _replace(src, dst):
    for i in range(40):     # Windows: a reader holding dst open makes os.replace fail briefly
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            time.sleep(0.05 * (1 + i // 10))
    os.replace(src, dst)


def write_json(name, obj):
    os.makedirs(data_dir(), exist_ok=True)
    p = dpath(name)
    tmp = "%s.%d.tmp" % (p, os.getpid())
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, indent=2)
        fh.flush()
        os.fsync(fh.fileno())
    _replace(tmp, p)


def read_json(name, default=None):
    p = dpath(name)
    if not os.path.exists(p):
        return default
    for _ in range(20):
        try:
            with open(p, encoding="utf-8") as fh:
                return json.load(fh)
        except PermissionError:
            time.sleep(0.05)
        except ValueError:
            raise ChartError("%s is not valid JSON" % p)
    raise ChartError("cannot read %s" % p)


def sym_file(sym):
    return re.sub(r"[^A-Z0-9.=-]", "_", sym) + ".json"


def get_annotations(sym):
    return (read_json("annotations.json", {}) or {}).get(sym, [])


def cmd_annotate(a):
    if a.kind not in KINDS:
        raise bad("--kind must be one of %s" % ", ".join(KINDS))
    try:
        price = float(a.price)
    except (TypeError, ValueError):
        raise bad("--price wants a number")
    if not math.isfinite(price) or price <= 0:
        raise bad("--price must be a positive number")
    for flag, v in (("--color", a.color), ("--author", a.author)):
        if v is not None and not WORD_RE.match(v):
            raise bad("%s wants a short lowercase word, got %r" % (flag, v))
    text = (a.text or "").strip()
    if len(text) > 500:
        raise bad("--text is limited to 500 characters")
    t = parse_time(a.time) if a.time is not None else (int(time.time()) if a.kind == "marker" else None)
    item = {"id": uuid.uuid4().hex[:8], "kind": a.kind, "price": px(price), "time": t, "text": text,
            "color": a.color or None, "author": a.author or "user", "created": iso_now()}
    with Lock():
        store = read_json("annotations.json", {}) or {}
        lst = (store.get(a.symbol) or []) + [item]
        store[a.symbol] = lst[-MAX_ANNOTATIONS:]
        write_json("annotations.json", store)
    return {"symbol": a.symbol, "added": item, "count": len(store[a.symbol])}


def cmd_annotations(a):
    return {"symbol": a.symbol, "annotations": get_annotations(a.symbol)}


def cmd_clear(a):
    with Lock():
        store = read_json("annotations.json", {}) or {}
        lst = store.get(a.symbol) or []
        keep = [x for x in lst if x.get("id") != a.id] if a.id else []
        if a.id and len(keep) == len(lst):
            raise bad("no annotation %s on %s" % (a.id, a.symbol))
        if keep:
            store[a.symbol] = keep
        else:
            store.pop(a.symbol, None)
        write_json("annotations.json", store)
    return {"symbol": a.symbol, "removed": len(lst) - len(keep), "annotations": keep}


def get_analyses(sym):
    return (read_json(sym_file(sym), {}) or {}).get("analyses", [])


def infer_bias(text):
    """Bias from the text when --bias was not passed (e.g. an agent split the command line)."""
    m = re.search(r"\bbias\s*[:=]\s*(bullish|bearish|neutral)\b", text, re.I)
    if m:
        return m.group(1).lower()
    hits = {b for b in ("bullish", "bearish") if re.search(r"\b%s\b" % b, text, re.I)}
    return hits.pop() if len(hits) == 1 else "neutral"


def cmd_save_analysis(a):
    text = re.sub(r"\s*[\r\n]+\s*", " | ", (a.text or "").strip())
    if not text:
        raise bad("--text is required")
    if len(text) > 4000:
        raise bad("--text is limited to 4000 characters")
    if a.bias and a.bias not in BIASES:
        raise bad("--bias must be one of %s" % ", ".join(BIASES))
    if a.author and not WORD_RE.match(a.author):
        raise bad("--author wants a short lowercase word")
    item = {"id": uuid.uuid4().hex[:8], "time": iso_now(), "text": text, "bias": a.bias or infer_bias(text),
            "author": a.author or "user"}
    with Lock():
        doc = read_json(sym_file(a.symbol), {}) or {}
        lst = (doc.get("analyses") or []) + [item]
        doc = {"symbol": a.symbol, "analyses": lst[-MAX_ANALYSES:]}
        write_json(sym_file(a.symbol), doc)
    return {"symbol": a.symbol, "saved": item, "count": len(doc["analyses"])}


def cmd_analysis(a):
    return {"symbol": a.symbol, "analyses": get_analyses(a.symbol)}


# ---------------------------------------------------------------- snapshot

def _last(xs, back=0):
    vals = [x for x in xs if x is not None]
    return vals[-1 - back] if len(vals) > back else None


def snapshot(sym):
    out, meta, daily = bars_payload(sym, "1d", "1y")
    if len(daily) < 2:
        raise ChartError("not enough daily history for %s" % sym)
    closes = [b["c"] for b in daily]
    price = out["last"]["price"] or closes[-1]
    prev = out["prev_close"] or closes[-2]
    s = {"symbol": sym, "price": px(price), "prev_close": px(prev), "change_pct": round(pct(price, prev), 2),
         "time": out["last"]["time"], "session": out["last"]["session"]}
    trend = {}
    for n in (20, 50, 200):
        v = _last(sma(closes, n))
        if v is not None:
            trend["sma%d" % n] = {"v": px(v), "dist_pct": round(pct(price, v), 2)}
    s20 = sma(closes, 20)
    v0, v5 = _last(s20), _last(s20, 5)
    slope = round(pct(v0, v5), 2) if v0 and v5 else None
    trend["sma20_slope_5d_pct"] = slope
    above = [k for k in ("sma20", "sma50", "sma200") if k in trend and trend[k]["dist_pct"] > 0]
    below = [k for k in ("sma20", "sma50", "sma200") if k in trend and trend[k]["dist_pct"] < 0]
    v50 = trend.get("sma50", {}).get("v")
    if not below and slope is not None and slope > 0 and (v50 is None or v0 >= v50):
        trend["state"] = "up"
    elif not above and slope is not None and slope < 0 and (v50 is None or v0 <= v50):
        trend["state"] = "down"
    else:
        trend["state"] = "mixed"
    s["trend"] = trend
    r = _last(rsi(closes, 14))
    s["rsi14"] = round(r, 1) if r is not None else None
    s["rsi_state"] = None if r is None else ("overbought" if r >= 70 else "oversold" if r <= 30 else "neutral")
    line, sig, hist = macd(closes)
    m = {}
    if _last(hist) is not None:
        h = [x for x in hist if x is not None]
        m = {"macd": px(_last(line)), "signal": px(_last(sig)), "hist": px(h[-1]),
             "state": "bullish" if h[-1] > 0 else "bearish",
             "hist_dir": "rising" if len(h) > 1 and h[-1] > h[-2] else "falling"}
        for back in range(1, min(6, len(h))):
            if (h[-back] > 0) != (h[-back - 1] > 0):
                m["cross"] = {"dir": "up" if h[-back] > 0 else "down", "bars_ago": back - 1}
                break
    s["macd"] = m
    a = _last(atr(daily, 14))
    s["atr14"] = px(a)
    s["atr_pct"] = round(a / price * 100, 2) if a else None
    vols = [b["v"] for b in daily]
    if len(vols) > 20 and sum(vols[-21:-1]) > 0:
        s["vol_vs_20d"] = round(vols[-1] / (sum(vols[-21:-1]) / 20), 2)
    else:
        s["vol_vs_20d"] = None
    cut = daily[-1]["t"] - 183 * 86400
    lv = swing_levels([b for b in daily if b["t"] > cut], price, per_side=10) + ref_levels(daily)
    sup = sorted([x for x in lv if x["price"] < price], key=lambda x: -x["price"])[:3]
    res = sorted([x for x in lv if x["price"] >= price], key=lambda x: x["price"])[:3]
    s["levels"] = {"support": sup, "resistance": res}
    s["annotations"] = get_annotations(sym)[-3:]
    an = get_analyses(sym)
    s["analysis"] = an[-1] if an else None
    s["text"] = snapshot_text(s)
    return s


def _clip(t, n):
    t = " ".join(str(t).split())
    return t if len(t) <= n else t[:n - 1] + "~"


def _num(x):
    return "%g" % x if x is not None else "-"


def snapshot_text(s):
    L = []
    when = et_str(s["time"]) if s.get("time") else ""
    L.append("%s %s %+.2f%% (prev %s) %s %s" % (s["symbol"], _num(s["price"]), s["change_pct"],
                                                 _num(s["prev_close"]), when, s["session"]))
    tr = s["trend"]
    parts = ["Trend %s" % tr["state"]]
    for k in ("sma20", "sma50", "sma200"):
        if k in tr:
            parts.append("%s%s %s(%+.1f%%)" % (">" if tr[k]["dist_pct"] >= 0 else "<", k, _num(tr[k]["v"]),
                                               tr[k]["dist_pct"]))
    if tr.get("sma20_slope_5d_pct") is not None:
        parts.append("sma20 slope %+.2f%%/5d" % tr["sma20_slope_5d_pct"])
    L.append(" | ".join(parts))
    m = s["macd"]
    mtxt = "MACD -"
    if m:
        mtxt = "MACD %s, hist %s %s" % (m["state"], m["hist_dir"], _num(m["hist"]))
        if m.get("cross"):
            mtxt += ", cross %s %d bars ago" % (m["cross"]["dir"], m["cross"]["bars_ago"])
    L.append("RSI14 %s %s | %s" % (_num(s["rsi14"]), s["rsi_state"] or "", mtxt))
    L.append("ATR14 %s (%s%%) | Vol %sx 20d avg" % (_num(s["atr14"]), _num(s["atr_pct"]), _num(s["vol_vs_20d"])))
    a = s["atr14"] or 0

    def lvl(x):
        d = pct(x["price"], s["price"])
        extra = ("/%.1fATR" % (abs(x["price"] - s["price"]) / a)) if a else ""
        tag = x["kind"] if x["kind"] not in ("support", "resistance") else "x%d" % x["touches"]
        return "%s %s(%+.1f%%%s)" % (_num(x["price"]), tag, d, extra)

    L.append("Support: " + (", ".join(lvl(x) for x in s["levels"]["support"]) or "-"))
    L.append("Resistance: " + (", ".join(lvl(x) for x in s["levels"]["resistance"]) or "-"))
    for n in reversed(s["annotations"]):
        L.append("Note[%s %s %s]: %s" % (n.get("kind"), _num(n.get("price")), n.get("author"),
                                         _clip(n.get("text") or "", 90)))
    an = s.get("analysis")
    if an:
        L.append("Last analysis %s %s %s: %s" % ((an.get("time") or "")[:16].replace("T", " ") + "Z", an.get("author"), an.get("bias"),
                                               _clip(an.get("text") or "", 300)))
    text = "\n".join(L)
    return text if len(text) <= SNAPSHOT_MAX else text[:SNAPSHOT_MAX - 1] + "~"


# ---------------------------------------------------------------- CLI

def symbol(text):
    if not SYM_RE.match(text or ""):
        raise argparse.ArgumentTypeError("bad symbol %r" % text)
    return text.upper()


def symbol_list(text):
    """One symbol or a comma list (agents often pass A,B,C to snapshot)."""
    syms = [symbol(x.strip()) for x in (text or "").split(",") if x.strip()]
    if not syms:
        raise argparse.ArgumentTypeError("bad symbol %r" % text)
    return syms


def build_parser():
    p = argparse.ArgumentParser(prog="chart.py", description="trader-chart: bars, indicators, levels, annotations")
    sub = p.add_subparsers(dest="cmd", required=True)

    def add(name, help_, sym_type=symbol):
        sp = sub.add_parser(name, help=help_)
        sp.add_argument("symbol", type=sym_type)
        sp.add_argument("--json", action="store_true")
        return sp

    sp = add("bars", "OHLCV bars")
    sp.add_argument("--interval", choices=INTERVALS, default="1d")
    sp.add_argument("--range", choices=RANGES)
    sp.add_argument("--prepost", action="store_true")
    sp = add("indicators", "bars + indicator series")
    sp.add_argument("--interval", choices=INTERVALS, default="1d")
    sp.add_argument("--range", choices=RANGES)
    sp.add_argument("--prepost", action="store_true")
    sp.add_argument("--ind", default=None)
    sp = add("levels", "support/resistance")
    sp.add_argument("--interval", choices=INTERVALS, default="1d")
    sp.add_argument("--range", choices=RANGES, default="6mo")
    add("snapshot", "compact analysis text for agents (one symbol or A,B,C)", symbol_list)
    sp = add("annotate", "add a level, marker or note")
    sp.add_argument("--kind", required=True)
    sp.add_argument("--price", required=True)
    sp.add_argument("--time")
    sp.add_argument("--text")
    sp.add_argument("--color")
    sp.add_argument("--author")
    add("annotations", "list annotations")
    sp = add("clear", "remove annotations (all, or one by --id)")
    sp.add_argument("--id")
    sp = add("save-analysis", "store a written analysis (last 20 kept)")
    sp.add_argument("--text", required=True)
    sp.add_argument("--bias")
    sp.add_argument("--author")
    add("analysis", "read saved analyses")
    return p


def fmt_plain(cmd, res):
    if cmd == "snapshot":
        return res["text"]
    if cmd in ("bars", "indicators"):
        b = res["bars"]
        lines = ["%s %s %s: %d bars, last %s (%s), prev close %s" % (
            res["symbol"], res["interval"], res["range"], len(b), _num(res["last"]["price"]),
            res["last"]["session"], _num(res["prev_close"]))]
        for k, v in (res.get("series") or {}).items():
            if isinstance(v, dict):
                lines.append("  %s: " % k + ", ".join("%s %s" % (kk, _num(vv[-1]["v"]) if vv else "-")
                                                    for kk, vv in v.items()))
            else:
                lines.append("  %s: %s" % (k, _num(v[-1]["v"]) if v else "- (n/a)"))
        return "\n".join(lines)
    if cmd == "levels":
        lines = ["%s levels (%s %s), last %s, daily ATR14 %s" % (res["symbol"], res["interval"], res["range"],
                                                                 _num(res["last"]), _num(res["atr14_daily"]))]
        for x in res["levels"]:
            lines.append("  %-10s %-11s touches %d strength %s" % (_num(x["price"]), x["kind"], x["touches"],
                                                                   x["strength"]))
        return "\n".join(lines)
    if cmd == "annotations" or cmd == "clear":
        head = "%s: %d annotations" % (res["symbol"], len(res["annotations"]))
        if cmd == "clear":
            head = "%s: removed %d, %d left" % (res["symbol"], res["removed"], len(res["annotations"]))
        return "\n".join([head] + ["  %s %-6s %s %s %s" % (x["id"], x["kind"], _num(x["price"]), x["author"],
                                                           _clip(x.get("text") or "", 80))
                                   for x in res["annotations"]])
    if cmd == "annotate":
        x = res["added"]
        return "%s: added %s %s at %s (id %s, %d stored)" % (res["symbol"], x["kind"], x["text"] or "",
                                                            _num(x["price"]), x["id"], res["count"])
    if cmd == "save-analysis":
        return "%s: saved analysis %s (%d stored)" % (res["symbol"], res["saved"]["id"], res["count"])
    if cmd == "analysis":
        return "\n".join(["%s: %d analyses" % (res["symbol"], len(res["analyses"]))] +
                         ["  %s %s %s: %s" % (x["time"], x["author"], x["bias"], _clip(x["text"], 200))
                          for x in res["analyses"]])
    return json.dumps(res)


def run(a):
    if a.cmd in ("bars", "indicators"):
        rng = a.range or DEFAULT_RANGE[a.interval]
        names = parse_ind(a.ind) if a.cmd == "indicators" else None
        out, meta, bars = bars_payload(a.symbol, a.interval, rng, a.prepost)
        if names is not None:
            out["series"] = compute_series(bars, names, a.interval)
        return out
    if a.cmd == "levels":
        return compute_levels(a.symbol, a.interval, a.range)
    if a.cmd == "snapshot":
        if len(a.symbol) == 1:
            return snapshot(a.symbol[0])
        snaps, errors = [], []
        for sym in a.symbol:
            try:
                snaps.append(snapshot(sym))
            except ChartError as e:
                errors.append("%s: %s" % (sym, e))
        if not snaps:
            raise ChartError("; ".join(errors))
        return {"snapshots": snaps, "errors": errors,
                "text": "\n\n".join([x["text"] for x in snaps] + ["error: " + e for e in errors])}
    return {"annotate": cmd_annotate, "annotations": cmd_annotations, "clear": cmd_clear,
            "save-analysis": cmd_save_analysis, "analysis": cmd_analysis}[a.cmd](a)


def main(argv=None):
    a = build_parser().parse_args(argv)
    try:
        res = run(a)
    except ChartError as e:
        if a.json:
            print(json.dumps({"error": str(e)}))
        else:
            print("trader-chart: %s" % e, file=sys.stderr)
        return e.code
    print(json.dumps(res, separators=(",", ":")) if a.json else fmt_plain(a.cmd, res))
    return 0


if __name__ == "__main__":
    sys.exit(main())
