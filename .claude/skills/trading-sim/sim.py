#!/usr/bin/env python3
"""trading-sim: the numbers-first decision gate before any paper buy. Standard library only.

    python3 sim.py trade SPY --stop-pct 3 --target-pct 6 --horizon 5d
    python3 sim.py trade SPY --entry 600 --stop 582 --target 636 --horizon 5d --json
    python3 sim.py trade BTC-USD --type crypto --stop-pct 2 --target-pct 4 --horizon 24h
    python3 sim.py trade AAPL261218C00200000 --type option --entry 6.10 --stop 5.20 --target 8.00 --horizon 5d
    python3 sim.py ruin --balance 500 --risk-pct 5 --win-rate 0.45 --payoff 2
    python3 sim.py kelly --win-rate 0.45 --payoff 2
    python3 sim.py portfolio                       # trader/paper/positions.json -> 1-day VaR/CVaR

How `trade` works
  Data: Yahoo v8 chart (unofficial, free). Horizon "day" = rest of the regular
  session on 5-minute bars (60 days of history); "Nd" = N daily bars (2 years;
  crypto N<=14 uses hourly bars, N*24 of them); "Nh" = N hourly bars (1 year).
  Every bar becomes four log moves against the previous close: open, high, low,
  close. For "day", the overnight gap is removed (a day trade never holds it).

  bootstrap  Block bootstrap of the symbol's own bars (blocks of 5 consecutive
             bars keep volatility clustering). Each bar checks, in this order:
             open beyond the stop (a gap: filled at the open, worse than the
             stop), open beyond the target (filled at the target), low touches
             the stop, high touches the target. A bar that touches both counts
             as the stop (conservative). Paths stop early on a touch.
  gbm        Geometric Brownian motion with vol from recent close-to-close
             returns (last 60 daily / 30 days hourly / 20 sessions of 5m bars).
             At least 64 sub-steps per path, plus an exact Brownian-bridge
             barrier check per sub-step, so touches between steps count. No gaps.
             Drift: --gbm-drift recent (default) = half of the lookback's mean
             return (a skeptic's drift); zero = a pure no-edge null whose EV
             is ~0 by construction, so it can never pass the EV gate.
  history    Walk-forward: the same entry/stop/target distances applied at every
             past bar of the lookback, walked over the real bars that followed.

  Options (long calls/puts): the underlying is simulated as above; the option is
  repriced with Black-Scholes at every bar with the time left (theta decay).
  Because a premium is monotone in the underlying, the premium stop/target are
  turned into underlying barriers per bar (bisection), so the path loop stays
  fast. Vol: --iv, else Yahoo options endpoint IV (if reachable without auth),
  else 30-day historical vol x 1.1. The model premium is scaled to your entry
  premium so the trade starts exactly at your fill.

  Gate (TAKE only if all pass; flags change them, CVaR can never exceed 15):
    EV > +0.10R in every method run, P(stop first) < 50 %, CVaR95 <= 15 % of
    the position, and the stop itself no more than 15 % below the entry.
  Top-level numbers are the conservative blend: lowest EV, highest P(stop
  first), highest VaR/CVaR/MAE across methods; the other odds are averaged.

`ruin`: Monte Carlo of a fixed-fraction (or fixed-dollar) betting sequence.
`portfolio`: bootstrap of aligned daily rows of all held symbols (keeps their
correlation), stops applied per row (gap = open fill), options repriced.

Fixtures (offline): env TRADING_SIM_PRICES=<json file>:
  {"SPY": [[o,h,l,c], ...]}  or  {"SPY": {"1d": [...], "5m": [...], "iv": 0.3, "last": 600}}
  rows may be numbers (closes), [o,h,l,c], [t,o,h,l,c] or {t?,o,h,l,c}.
Simulations are built from the past. Gaps bigger than history, news and regime
changes are not in them. A TAKE is not a prediction.
"""

import argparse
import datetime
import json
import math
import os
import random
import re
import statistics
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

UA = "Mozilla/5.0 (compatible; day-trader-skill/2.0; +https://github.com/Jakeschincariol/day-trader-skill)"
HOSTS = ("query2", "query1")
BACKOFF = 5.0
PAUSE = 0.5
CACHE_TTL = {"5m": 300, "1h": 900, "1d": 3600}
RULE_MAX_LOSS = 15.0            # % of position, the user's hard rule
ZERODTE_MAX_LOSS = 70.0         # 0DTE long options only (matches trader-paper ZERODTE_MAX_LOSS_PCT)
RISK_FREE = 0.04                 # Black-Scholes rate (flat assumption)
BLOCK = 5
PATH_CAP = 5000000              # per method, with --time-budget
RESERVOIR_CAP = 200000          # outcomes kept for percentiles/VaR/CVaR
GATES = {  # TAKE thresholds; strict compares inclusively (>= / <=)
    "default": {"min_ev": 0.10, "max_pstop": 0.50, "max_cvar": 15.0, "inclusive": False},
    "strict": {"min_ev": 0.30, "max_pstop": 0.35, "max_cvar": 10.0, "inclusive": True},
}
GBM_MIN_STEPS = 64
SESSION_BARS = 78
OPEN_MIN, CLOSE_MIN, EARLY_MIN = 9 * 60 + 30, 16 * 60, 13 * 60
NYSE_EARLY_CLOSE = {"2026-11-27", "2026-12-24", "2027-11-26"}
EPOCH = datetime.datetime(1970, 1, 1)
OCC_RE = re.compile(r"^([A-Z.]{1,6})(\d{6})([CP])(\d{8})$")
INF = float("inf")
SQRT2 = math.sqrt(2.0)


class SimError(Exception):
    def __init__(self, msg, code=1):
        super().__init__(msg)
        self.code = code


# ---------------------------------------------------------------- clock (copied from trader-timemachine)

def _nth_sunday(year, month, n):
    d = datetime.date(year, month, 1)
    d += datetime.timedelta(days=(6 - d.weekday()) % 7)
    return d + datetime.timedelta(weeks=n - 1)


def eastern_offset(utc):
    y = utc.year
    start = datetime.datetime.combine(_nth_sunday(y, 3, 2), datetime.time(7, 0))
    end = datetime.datetime.combine(_nth_sunday(y, 11, 1), datetime.time(6, 0))
    return -4 if start <= utc.replace(tzinfo=None) < end else -5


def now_utc():
    return datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)


def to_eastern(utc):
    return utc + datetime.timedelta(hours=eastern_offset(utc))


def session_bars_left(now=None):
    """5-minute bars left in today's regular session; a full session if the market is shut."""
    et = to_eastern(now or now_utc())
    close = EARLY_MIN if et.date().isoformat() in NYSE_EARLY_CLOSE else CLOSE_MIN
    m = et.hour * 60 + et.minute
    if et.weekday() < 5 and OPEN_MIN <= m < close:
        return max(1, (close - m) // 5)
    return SESSION_BARS


# ---------------------------------------------------------------- data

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
                    raise SimError("Yahoo has no data at %s (HTTP 404): check the symbol" % path)
                raise SimError("Yahoo answered HTTP %d for %s" % (e.code, path))
            except (urllib.error.URLError, OSError) as e:
                raise SimError("could not reach Yahoo: %s" % getattr(e, "reason", e))
    raise SimError("Yahoo answered HTTP %s on both hosts. Try again later." % last)


def cache_dir():
    d = os.path.join(tempfile.gettempdir(), "trading-sim-cache")
    os.makedirs(d, exist_ok=True)
    return d


def fetch_chart(sym, interval, rng):
    """Raw Yahoo chart JSON, cached in the temp folder for a few minutes."""
    safe = re.sub(r"[^A-Za-z0-9=_-]", "_", sym.upper())
    path = os.path.join(cache_dir(), "%s_%s_%s.json" % (safe, interval, rng))
    try:
        if time.time() - os.path.getmtime(path) < CACHE_TTL.get(interval, 900):
            with open(path, encoding="utf-8") as fh:
                return json.load(fh)
    except (OSError, ValueError):
        pass
    text = yahoo_get("/v8/finance/chart/%s?range=%s&interval=%s" % (
        urllib.parse.quote(sym.upper()), rng, interval))
    try:
        data = json.loads(text)
    except ValueError:
        raise SimError("Yahoo returned something that is not JSON for %s" % sym)
    try:
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(data, fh)
    except OSError:
        pass
    return data


def parse_chart(data, sym):
    chart = (data or {}).get("chart") or {}
    res = chart.get("result")
    if not res:
        err = chart.get("error") or {}
        raise SimError("Yahoo has no data for %s: %s" % (sym, err.get("description") or "unknown symbol"))
    r = res[0]
    meta = r.get("meta") or {}
    stamps = r.get("timestamp") or []
    q = ((r.get("indicators") or {}).get("quote") or [{}])[0] or {}
    cols = [q.get(k) or [] for k in ("open", "high", "low", "close")]
    bars = []
    for i, t in enumerate(stamps):
        o, h, l, c = [col[i] if i < len(col) else None for col in cols]
        if t is None or None in (o, h, l, c) or min(o, h, l, c) <= 0:
            continue
        bars.append((int(t), float(o), float(h), float(l), float(c)))
    return meta, bars


def _fixture():
    path = os.environ.get("TRADING_SIM_PRICES")
    if not path:
        return None
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError) as e:
        raise SimError("could not read TRADING_SIM_PRICES %s: %s" % (path, e))


def _fixture_rows(rows):
    bars = []
    for i, r in enumerate(rows):
        t = i - len(rows)                       # no timestamps: align by the tail
        if isinstance(r, (int, float)):
            o = h = l = c = float(r)
        elif isinstance(r, dict):
            t = r.get("t", t)
            c = float(r["c"])
            o, h, l = float(r.get("o", c)), float(r.get("h", c)), float(r.get("l", c))
        elif len(r) == 5:
            t, o, h, l, c = r
        elif len(r) == 4:
            o, h, l, c = r
        else:
            raise SimError("fixture row %d: want a close, [o,h,l,c] or [t,o,h,l,c]" % i)
        bars.append((t, float(o), float(h), float(l), float(c)))
    return bars


def load_bars(sym, interval, rng):
    """-> (bars, info). bars = [(t, o, h, l, c)] oldest first. info: last price, ohlc flag, source."""
    fx = _fixture()
    if fx is not None:
        entry = fx.get(sym) or fx.get(sym.upper())
        if entry is None:
            raise SimError("fixture has no series for %s" % sym)
        extra = {}
        if isinstance(entry, dict):
            extra = entry
            rows = entry.get(interval) or entry.get("bars") or entry.get("1d") or entry.get("any")
        else:
            rows = entry
        if not rows:
            raise SimError("fixture has no %s rows for %s" % (interval, sym))
        bars = _fixture_rows(rows)
        ohlc = any(b[2] != b[4] or b[3] != b[4] for b in bars)
        return bars, {"last": float(extra.get("last", bars[-1][4])), "ohlc": ohlc, "source": "fixture",
                      "iv": extra.get("iv")}
    meta, bars = parse_chart(fetch_chart(sym, interval, rng), sym)
    if len(bars) < 30:
        raise SimError("only %d %s bars for %s: not enough history" % (len(bars), interval, sym))
    last = meta.get("regularMarketPrice") or bars[-1][4]
    return bars, {"last": float(last), "ohlc": True, "source": "yahoo %s/%s" % (rng, interval), "iv": None}


def rel_moves(bars, interval, drop_gaps):
    """Each bar -> (log o/pc, log h/pc, log l/pc, log c/pc). With drop_gaps, a bar that opens a
    new session (time jump > 1.5 bars) is measured from its own open: no overnight gap."""
    step = {"5m": 300, "1h": 3600, "1d": 86400}.get(interval, 0)
    out = []
    log = math.log
    for i in range(1, len(bars)):
        pt, _, _, _, pc = bars[i - 1]
        t, o, h, l, c = bars[i]
        if drop_gaps and step and isinstance(t, int) and isinstance(pt, int) and t - pt > 1.5 * step:
            pc = o
        lo_ = min(l, o, c)
        hi_ = max(h, o, c)
        out.append((log(o / pc), log(hi_ / pc), log(lo_ / pc), log(c / pc)))
    return out


# ---------------------------------------------------------------- Black-Scholes

def ncdf(x):
    return 0.5 * (1.0 + math.erf(x / SQRT2))


def bs_price(S, K, T, r, sig, call):
    if T <= 1e-9 or sig <= 1e-9:
        return max(0.0, S - K) if call else max(0.0, K - S)
    st = sig * math.sqrt(T)
    d1 = (math.log(S / K) + (r + 0.5 * sig * sig) * T) / st
    d2 = d1 - st
    if call:
        return S * ncdf(d1) - K * math.exp(-r * T) * ncdf(d2)
    return K * math.exp(-r * T) * ncdf(-d2) - S * ncdf(-d1)


def bs_inverse_S(P, K, T, r, sig, call):
    """Underlying price at which the option is worth P (premium is monotone in S)."""
    lo, hi = K * 1e-4, K * 50.0
    f = lambda S: bs_price(S, K, T, r, sig, call) - P
    flo, fhi = f(lo), f(hi)
    if call:
        if flo >= 0:
            return lo
        if fhi <= 0:
            return hi
    else:
        if flo <= 0:
            return lo
        if fhi >= 0:
            return hi
    for _ in range(80):
        mid = math.sqrt(lo * hi)
        fm = f(mid)
        if (fm < 0) == call:
            lo = mid
        else:
            hi = mid
    return math.sqrt(lo * hi)


def implied_vol(P, S, K, T, r, call):
    lo, hi = 0.01, 5.0
    if T <= 0:
        return None
    if not (bs_price(S, K, T, r, lo, call) <= P <= bs_price(S, K, T, r, hi, call)):
        return None
    for _ in range(80):
        mid = 0.5 * (lo + hi)
        if bs_price(S, K, T, r, mid, call) < P:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def parse_occ(sym):
    m = OCC_RE.match(sym.upper())
    if not m:
        return None
    und, ymd, cp, k = m.groups()
    exp = datetime.date(2000 + int(ymd[:2]), int(ymd[2:4]), int(ymd[4:]))
    return {"underlying": und, "expiry": exp.isoformat(), "call": cp == "C", "strike": int(k) / 1000.0}


def parse_option_spec(text):
    """'call,200,2026-12-18' (or C:200:2026-12-18)."""
    parts = [p.strip() for p in re.split(r"[,:\s]+", text or "") if p.strip()]
    if len(parts) != 3:
        raise SimError("--option-spec wants call|put,STRIKE,YYYY-MM-DD", 2)
    cp = parts[0].lower()
    if cp not in ("call", "put", "c", "p"):
        raise SimError("--option-spec: first part must be call or put", 2)
    try:
        datetime.date.fromisoformat(parts[2])
        return {"call": cp.startswith("c"), "strike": float(parts[1]), "expiry": parts[2]}
    except ValueError:
        raise SimError("--option-spec: bad strike or date", 2)


def yahoo_iv(occ_sym, und, expiry):
    """Implied vol for the contract from Yahoo's options endpoint. None when it needs auth or fails."""
    try:
        ts = int((datetime.datetime.fromisoformat(expiry) - EPOCH).total_seconds())
        text = _get("https://query2.finance.yahoo.com/v7/finance/options/%s?date=%d" % (
            urllib.parse.quote(und), ts), timeout=8)
        data = json.loads(text)
        for chain in data["optionChain"]["result"][0]["options"]:
            for side in ("calls", "puts"):
                for c in chain.get(side, []):
                    if c.get("contractSymbol") == occ_sym and c.get("impliedVolatility"):
                        return float(c["impliedVolatility"])
    except Exception:
        return None
    return None


# ---------------------------------------------------------------- engines

def run_bootstrap(rel, N, sb, tb, long_dir, paths, rng, block=BLOCK):
    """Block bootstrap over OHLC log moves. sb/tb = per-step stop/target barriers (log, from start).
    long_dir: stop below (calls, stocks). Returns list of (kind, j, x, adv, advj):
    kind 0 neither, 1 target, 2 stop, 3 stop through a gap (filled at the open x)."""
    n = len(rel)
    block = max(1, min(block, n))
    nb = n - block + 1
    randrange = rng.randrange
    out = []
    append = out.append
    for _ in range(paths):
        x = 0.0
        j = 0
        kind = 0
        adv = 0.0
        advj = 0
        while j < N and not kind:
            s = randrange(nb)
            for k in range(s, s + block):
                if j >= N:
                    break
                o, h, l, c = rel[k]
                st = sb[j]
                tg = tb[j]
                if long_dir:
                    xo = x + o
                    if xo <= st:
                        kind, x = 3, xo
                        break
                    if xo >= tg:
                        kind, x = 1, tg
                        break
                    xl = x + l
                    if xl <= st:
                        kind, x = 2, st
                        break
                    if x + h >= tg:
                        kind, x = 1, tg
                        break
                    if xl < adv:
                        adv, advj = xl, j
                else:
                    xo = x + o
                    if xo >= st:
                        kind, x = 3, xo
                        break
                    if xo <= tg:
                        kind, x = 1, tg
                        break
                    xh = x + h
                    if xh >= st:
                        kind, x = 2, st
                        break
                    if x + l <= tg:
                        kind, x = 1, tg
                        break
                    if xh > adv:
                        adv, advj = xh, j
                x += c
                j += 1
        if kind >= 2:
            adv, advj = x, j
        append((kind, min(j, N - 1), x, adv, advj))
    return out


def run_gbm(N, sig_bar, mu_bar, sb, tb, long_dir, paths, rng):
    """GBM in log space with sub-steps and a Brownian-bridge touch check per sub-step."""
    sub = max(1, int(math.ceil(GBM_MIN_STEPS / float(N))))
    s = sig_bar / math.sqrt(sub)
    m = mu_bar / sub
    k2 = 2.0 / (s * s) if s > 0 else INF
    gauss = rng.gauss
    rnd = rng.random
    exp = math.exp
    out = []
    append = out.append
    for _ in range(paths):
        x = 0.0
        kind = 0
        adv = 0.0
        advj = 0
        j = 0
        for j in range(N):
            st = sb[j]
            tg = tb[j]
            for _s in range(sub):
                x1 = x + m + s * gauss(0.0, 1.0)
                if long_dir:
                    if x1 <= st:
                        kind = 2
                        break
                    if x1 >= tg:
                        kind = 1
                        break
                    e = (x - st) * (x1 - st) * k2
                    if e < 25 and rnd() < exp(-e):
                        kind = 2
                        break
                    e = (tg - x) * (tg - x1) * k2
                    if e < 25 and rnd() < exp(-e):
                        kind = 1
                        break
                    if x1 < adv:
                        adv, advj = x1, j
                else:
                    if x1 >= st:
                        kind = 2
                        break
                    if x1 <= tg:
                        kind = 1
                        break
                    e = (st - x) * (st - x1) * k2
                    if e < 25 and rnd() < exp(-e):
                        kind = 2
                        break
                    e = (x - tg) * (x1 - tg) * k2
                    if e < 25 and rnd() < exp(-e):
                        kind = 1
                        break
                    if x1 > adv:
                        adv, advj = x1, j
                x = x1
            if kind:
                break
        if kind == 2:
            x = st
            adv, advj = st, j
        elif kind == 1:
            x = tg
        append((kind, j, x, adv, advj))
    return out


def walk_history(rel, N, sb, tb, long_dir, max_starts=3000):
    """The same barriers applied at past bars, walked over the bars that really followed."""
    n = len(rel)
    starts = n - N
    if starts < 1:
        return []
    stride = max(1, starts // max_starts)
    out = []
    for t in range(0, starts, stride):
        x = 0.0
        kind = 0
        adv = 0.0
        advj = 0
        j = 0
        for j in range(N):
            o, h, l, c = rel[t + 1 + j] if t + 1 + j < n else rel[-1]
            st, tg = sb[j], tb[j]
            if long_dir:
                if x + o <= st:
                    kind, x = 3, x + o
                elif x + o >= tg:
                    kind, x = 1, tg
                elif x + l <= st:
                    kind, x = 2, st
                elif x + h >= tg:
                    kind, x = 1, tg
                else:
                    adv = min(adv, x + l)
            else:
                if x + o >= st:
                    kind, x = 3, x + o
                elif x + o <= tg:
                    kind, x = 1, tg
                elif x + h >= st:
                    kind, x = 2, st
                elif x + l <= tg:
                    kind, x = 1, tg
                else:
                    adv = max(adv, x + h)
            if kind:
                break
            x += c
        if kind >= 2:
            adv, advj = x, j
        out.append((kind, j, x, adv, advj))
    return out


# ---------------------------------------------------------------- statistics

def pct(sorted_a, q):
    return sorted_a[min(len(sorted_a) - 1, max(0, int(q * len(sorted_a))))]


def summarize(results, valuer, entry, stop, target, short=False):
    """results -> stats dict. valuer(j, x, at_open) -> exit premium/price. short: P&L = entry - exit."""
    n = len(results)
    rets, exits, maes = [], [], []
    cnt = [0, 0, 0, 0]
    risk = abs(entry - stop) / entry
    for kind, j, x, adv, advj in results:
        cnt[kind] += 1
        if kind == 1:
            px = target
        elif kind == 2:
            px = stop
        elif kind == 3:
            po = valuer(j, x, True)
            px = max(stop, po) if short else min(stop, po)
        else:
            px = valuer(j, x, False)
        exits.append(px)
        a = valuer(advj, adv, False) if kind < 2 else px
        if short:
            rets.append(1.0 - px / entry)
            maes.append(max(0.0, max(a, entry) / entry - 1.0))
        else:
            rets.append(px / entry - 1.0)
            maes.append(max(0.0, 1.0 - min(a, entry) / entry))
    rets.sort()
    exits.sort()
    maes.sort()
    tail = rets[:max(1, int(0.05 * n))]
    ev = sum(rets) / n
    return {
        "paths": n,
        "p_target_first": round(cnt[1] / n, 4),
        "p_stop_first": round((cnt[2] + cnt[3]) / n, 4),
        "p_gap_through_stop": round(cnt[3] / n, 4),
        "p_neither": round(cnt[0] / n, 4),
        "ev_pct": round(ev * 100, 3),
        "ev_r": round(ev / risk, 3) if risk > 0 else None,
        "median_close": round(pct(exits, 0.5), 4),
        "p5": round(pct(exits, 0.05), 4),
        "p95": round(pct(exits, 0.95), 4),
        "var95_pct": round(max(0.0, -pct(rets, 0.05)) * 100, 2),
        "cvar95_pct": round(max(0.0, -sum(tail) / len(tail)) * 100, 2),
        "max_adverse_pct_p95": round(pct(maes, 0.95) * 100, 2),
    }


def history_stats(results, entry, stop, target, valuer, short=False):
    if not results:
        return {"fired": 0, "target": 0, "stop": 0, "neither": 0, "ev_r": None}
    s = summarize(results, valuer, entry, stop, target, short)
    n = len(results)
    return {"fired": n,
            "target": int(round(s["p_target_first"] * n)),
            "stop": int(round(s["p_stop_first"] * n)),
            "neither": int(round(s["p_neither"] * n)),
            "p_target_first": s["p_target_first"], "p_stop_first": s["p_stop_first"],
            "ev_r": s["ev_r"], "cvar95_pct": s["cvar95_pct"]}


# ---------------------------------------------------------------- trade

class Acc(object):
    """Streaming version of summarize(): counts and sums are exact, percentiles/VaR/CVaR come from a
    bounded reservoir sample so memory stays flat however many paths run."""

    def __init__(self, valuer, entry, stop, target, short, cap=RESERVOIR_CAP, seed=7):
        self.valuer, self.entry, self.stop, self.target, self.short = valuer, entry, stop, target, short
        self.cap = cap
        self.rng = random.Random(seed)
        self.n = 0
        self.cnt = [0, 0, 0, 0]
        self.sum_ret = 0.0
        self.res = []

    def add(self, results):
        valuer, entry, stop, target, short = self.valuer, self.entry, self.stop, self.target, self.short
        cnt, res, cap, rr = self.cnt, self.res, self.cap, self.rng.random
        for kind, j, x, adv, advj in results:
            cnt[kind] += 1
            if kind == 1:
                px = target
            elif kind == 2:
                px = stop
            elif kind == 3:
                po = valuer(j, x, True)
                px = max(stop, po) if short else min(stop, po)
            else:
                px = valuer(j, x, False)
            a = valuer(advj, adv, False) if kind < 2 else px
            if short:
                ret = 1.0 - px / entry
                mae = max(0.0, max(a, entry) / entry - 1.0)
            else:
                ret = px / entry - 1.0
                mae = max(0.0, 1.0 - min(a, entry) / entry)
            self.sum_ret += ret
            self.n += 1
            if len(res) < cap:
                res.append((ret, px, mae))
            else:
                i = int(rr() * self.n)
                if i < cap:
                    res[i] = (ret, px, mae)

    def stats(self):
        n, cnt = self.n, self.cnt
        risk = abs(self.entry - self.stop) / self.entry
        rets = sorted(r[0] for r in self.res)
        exits = sorted(r[1] for r in self.res)
        maes = sorted(r[2] for r in self.res)
        tail = rets[:max(1, int(0.05 * len(rets)))]
        ev = self.sum_ret / n
        return {
            "paths": n,
            "p_target_first": round(cnt[1] / n, 4),
            "p_stop_first": round((cnt[2] + cnt[3]) / n, 4),
            "p_gap_through_stop": round(cnt[3] / n, 4),
            "p_neither": round(cnt[0] / n, 4),
            "ev_pct": round(ev * 100, 3),
            "ev_r": round(ev / risk, 3) if risk > 0 else None,
            "median_close": round(pct(exits, 0.5), 4),
            "p5": round(pct(exits, 0.05), 4),
            "p95": round(pct(exits, 0.95), 4),
            "var95_pct": round(max(0.0, -pct(rets, 0.05)) * 100, 2),
            "cvar95_pct": round(max(0.0, -sum(tail) / len(tail)) * 100, 2),
            "max_adverse_pct_p95": round(pct(maes, 0.95) * 100, 2),
        }


def path_cap():
    try:
        return max(1, int(os.environ.get("SIM_PATH_CAP_TEST", PATH_CAP)))
    except ValueError:
        return PATH_CAP


def run_budgeted(runner, acc, budget, batch):
    """Run runner(paths) in batches into acc until `budget` seconds pass or the path cap is hit.
    -> (seconds, stopped_by)."""
    cap = path_cap()
    t0 = time.time()
    size = max(100, min(batch, cap))
    while True:
        size = min(size, cap - acc.n)
        tb = time.time()
        acc.add(runner(size))
        dt = max(1e-6, time.time() - tb)
        el = time.time() - t0
        if acc.n >= cap:
            return el, "path_cap"
        if el >= budget:
            return el, "time"
        # size the next batch to fit what is left, so one batch never blows the budget
        fit = int(size / dt * (budget - el) * 0.9)
        size = max(100, min(fit, 200000))


def parse_horizon(text, kind):
    """-> (interval, range, bars, label, drop_gaps)."""
    h = (text or "").strip().lower()
    crypto = kind == "crypto"
    if h == "day":
        if crypto:
            return "1h", "1y", 24, "24h (1h bars)", False
        return "5m", "60d", None, "rest of session (5m bars)", True
    m = re.match(r"^(\d+)\s*([dhw])$", h)
    if not m:
        raise SimError("--horizon wants day, Nd or Nh (e.g. 5d, 24h)", 2)
    n, u = int(m.group(1)), m.group(2)
    if n < 1:
        raise SimError("--horizon must be at least 1", 2)
    if u == "w":
        n, u = n * (7 if crypto else 5), "d"
    if u == "h":
        if crypto:
            return "1h", "1y", n, "%dh (1h bars, 24/7)" % n, False
        return "1h", "1y", max(1, int(math.ceil(n))), "%d trading hours (1h bars)" % n, False
    if crypto and n <= 14:
        return "1h", "1y", n * 24, "%dd = %dh (1h bars, 24/7)" % (n, n * 24), False
    return "1d", "2y", n, "%d %s (daily bars)" % (n, "days" if crypto else "trading days"), False


def bars_per_year(interval, kind):
    days = 365.0 if kind == "crypto" else 252.0
    per_day = {"1d": 1.0, "1h": 24.0 if kind == "crypto" else 6.5, "5m": 288.0 if kind == "crypto" else 78.0}
    return days * per_day[interval]


def recent_window(interval, kind):
    if interval == "1d":
        return 60
    if interval == "1h":
        return 720 if kind == "crypto" else 210
    return 20 * SESSION_BARS


def sim_trade(a):
    t0 = time.time()
    sym = a.symbol.upper()
    kind = a.type
    occ = parse_occ(sym)
    if kind is None:
        kind = "option" if occ else ("crypto" if re.search(r"-(USD|USDT|EUR|CAD)$", sym) else "stock")
    short = a.side == "short"
    if short and kind != "stock":
        raise SimError("shorts: stocks/ETFs only", 2)
    gate = a.gate or ("strict" if short else "default")
    pre = GATES[gate]
    min_ev = a.min_ev if a.min_ev is not None else pre["min_ev"]
    max_pstop = a.max_pstop if a.max_pstop is not None else pre["max_pstop"]
    max_cvar_in = a.max_cvar if a.max_cvar is not None else pre["max_cvar"]
    incl = pre["inclusive"]
    opt = None
    if kind == "option":
        opt = occ or (parse_option_spec(a.option_spec) if a.option_spec else None)
        if not opt:
            raise SimError("an option needs an OCC symbol (AAPL261218C00200000) or --option-spec call,200,2026-12-18", 2)
        und = opt.get("underlying") or sym
        if a.option_spec and occ is None:
            und = sym
        opt["underlying"] = und
    data_sym = opt["underlying"] if opt else sym
    interval, rng_, N, hlabel, drop_gaps = parse_horizon(a.horizon, "stock" if opt else kind)
    if N is None:
        N = a.bars or session_bars_left()
        hlabel = "%d bars to the close (5m)" % N
    if a.bars:
        N = a.bars
    bars, info = load_bars(data_sym, interval, rng_)
    rel = rel_moves(bars, interval, drop_gaps)
    if len(rel) < max(2 * BLOCK, 20):
        raise SimError("only %d bars of history for %s: too few to simulate" % (len(rel), data_sym))
    reasons, notes = [], []
    S0 = info["last"]
    bpy = bars_per_year(interval, "stock" if opt else kind)
    closes = [r[3] for r in rel]
    win = closes[-recent_window(interval, kind):]
    sig_bar = statistics.pstdev(win) if len(win) > 2 else 0.0
    mean_bar = sum(closes) / len(closes)          # drift from the whole lookback: a 30-day mean is noise

    # ---- what we are pricing: stock/crypto price or option premium
    if opt:
        exp_d = datetime.date.fromisoformat(opt["expiry"])
        today = datetime.date.fromisoformat(a.today) if a.today else to_eastern(now_utc()).date()
        T0 = max(0.0, ((exp_d - today).days + 0.25) / 365.0)
        if T0 <= 0:
            raise SimError("the option has expired", 2)
        bar_years = 1.0 / bpy
        bars_to_exp = int(T0 / bar_years)
        if bars_to_exp < N:
            notes.append("Horizon cut to %d bars: the option expires %s" % (max(1, bars_to_exp), opt["expiry"]))
            N = max(1, bars_to_exp)
        daily = [r[3] for r in rel_moves(load_bars(data_sym, "1d", "2y")[0], "1d", False)] if interval != "1d" else closes
        hv30 = statistics.pstdev(daily[-30:]) * math.sqrt(252) if len(daily) > 5 else 0.3
        iv, iv_src = None, None
        if a.iv:
            iv, iv_src = a.iv, "IV %.1f%% (given with --iv)" % (a.iv * 100)
        elif info.get("iv"):
            iv, iv_src = float(info["iv"]), "IV %.1f%% (fixture)" % (float(info["iv"]) * 100)
        elif occ and info["source"] != "fixture":
            y = yahoo_iv(sym, data_sym, opt["expiry"])
            if y:
                iv, iv_src = y, "IV %.1f%% from Yahoo options chain" % (y * 100)
        if iv is None:
            iv = hv30 * 1.1
            iv_src = "IV unavailable: used 30-day historical vol %.1f%% x 1.1 = %.1f%%" % (hv30 * 100, iv * 100)
        K, call = opt["strike"], opt["call"]
        model0 = bs_price(S0, K, T0, RISK_FREE, iv, call)
        if model0 <= 0.005:
            raise SimError("model premium is ~0 for this contract (far out of the money): cannot simulate", 2)
        entry = a.entry
        if entry is None:
            entry = model0
            notes.append("No --entry: used the model premium %.2f" % model0)
        scale = entry / model0
        if abs(scale - 1) > 0.02:
            notes.append("Model premium %.2f vs entry %.2f: repricing scaled x%.3f" % (model0, entry, scale))
        stop = a.stop if a.stop is not None else entry * (1 - (a.stop_pct or 0) / 100.0)
        target = a.target if a.target is not None else entry * (1 + (a.target_pct or 0) / 100.0)
        long_dir = call

        def T_at(j, at_open):
            return max(0.0, T0 - (j + (0 if at_open else 1)) * bar_years)

        def valuer(j, x, at_open=False):
            return scale * bs_price(S0 * math.exp(x), K, T_at(j, at_open), RISK_FREE, iv, call)

        sb, tb = [], []
        for j in range(N):
            T = T_at(j, False)
            sb.append(math.log(bs_inverse_S(stop / scale, K, T, RISK_FREE, iv, call) / S0))
            tb.append(math.log(bs_inverse_S(target / scale, K, T, RISK_FREE, iv, call) / S0))
        notes.append(iv_src)
    else:
        entry = a.entry if a.entry is not None else S0
        sg = -1.0 if short else 1.0
        stop = a.stop if a.stop is not None else (entry * (1 - sg * a.stop_pct / 100.0) if a.stop_pct else None)
        target = a.target if a.target is not None else (entry * (1 + sg * a.target_pct / 100.0) if a.target_pct else None)
        long_dir = not short
        iv = None

        def valuer(j, x, at_open=False):
            return entry * math.exp(x)

    if stop is None or target is None:
        raise SimError("give --stop/--stop-pct and --target/--target-pct", 2)
    if short and not (0 < target < entry < stop):
        raise SimError("short: need 0 < target < entry < stop (got stop %.4g / entry %.4g / target %.4g)" % (stop, entry, target), 2)
    if not short and not (0 < stop < entry < target):
        raise SimError("long: need 0 < stop < entry < target (got %.4g / %.4g / %.4g)" % (stop, entry, target), 2)
    if not opt:
        # stock/crypto barriers relative to where the path starts (the entry)
        sb = [math.log(stop / entry)] * N
        tb = [math.log(target / entry)] * N
        S0 = entry

    paths = a.paths
    methods = ["bootstrap", "gbm"] if a.method == "both" else [a.method]
    out_methods = {}
    timings = {}
    budget = getattr(a, "time_budget", None)
    budget_info = {}
    if budget is not None and not (1.0 <= budget <= 300.0):
        raise SimError("--time-budget must be between 1 and 300 seconds", 2)
    if "bootstrap" in methods:
        ts = time.time()
        if budget:
            rg = random.Random(a.seed)
            acc = Acc(valuer, entry, stop, target, short, seed=a.seed + 100)
            sec, why = run_budgeted(lambda n_: run_bootstrap(rel, N, sb, tb, long_dir, n_, rg), acc, budget / len(methods), paths)
            out_methods["bootstrap"] = acc.stats()
            budget_info["bootstrap"] = (acc.n, sec, why)
        else:
            res = run_bootstrap(rel, N, sb, tb, long_dir, paths, random.Random(a.seed))
            out_methods["bootstrap"] = summarize(res, valuer, entry, stop, target, short)
        timings["bootstrap"] = round(time.time() - ts, 2)
    if "gbm" in methods:
        ts = time.time()
        if a.gbm_drift == "zero":
            mu = -0.5 * sig_bar * sig_bar
        else:
            mu = 0.5 * (mean_bar + 0.5 * sig_bar * sig_bar) - 0.5 * sig_bar * sig_bar
        if budget:
            rg = random.Random(a.seed + 1)
            acc = Acc(valuer, entry, stop, target, short, seed=a.seed + 101)
            sec, why = run_budgeted(lambda n_: run_gbm(N, sig_bar, mu, sb, tb, long_dir, n_, rg), acc, budget / len(methods), paths)
            g = acc.stats()
            budget_info["gbm"] = (acc.n, sec, why)
        else:
            res = run_gbm(N, sig_bar, mu, sb, tb, long_dir, paths, random.Random(a.seed + 1))
            g = summarize(res, valuer, entry, stop, target, short)
        g["vol_annual_pct"] = round(sig_bar * math.sqrt(bpy) * 100, 1)
        g["drift_annual_pct"] = round((mu + 0.5 * sig_bar * sig_bar) * bpy * 100, 1)
        out_methods["gbm"] = g
        timings["gbm"] = round(time.time() - ts, 2)
    ts = time.time()
    hist = history_stats(walk_history(rel, N, sb, tb, long_dir), entry, stop, target, valuer, short)
    timings["history"] = round(time.time() - ts, 2)

    ms = list(out_methods.values())
    top = {
        "p_target_first": round(sum(m["p_target_first"] for m in ms) / len(ms), 4),
        "p_stop_first": max(m["p_stop_first"] for m in ms),
        "p_neither": round(sum(m["p_neither"] for m in ms) / len(ms), 4),
        "ev_r": min(m["ev_r"] for m in ms),
        "ev_pct": min(m["ev_pct"] for m in ms),
        "median_close": round(sum(m["median_close"] for m in ms) / len(ms), 4),
        "p5": min(m["p5"] for m in ms),
        "p95": max(m["p95"] for m in ms),
        "var95_pct": max(m["var95_pct"] for m in ms),
        "cvar95_pct": max(m["cvar95_pct"] for m in ms),
        "max_adverse_pct_p95": max(m["max_adverse_pct_p95"] for m in ms),
    }

    # ---- the gate
    zerodte = bool(opt and kind == "option" and exp_d == today)
    rule_max = ZERODTE_MAX_LOSS if zerodte else RULE_MAX_LOSS
    if zerodte:
        max_cvar = rule_max
        notes.append("0DTE option: the max-loss rule is %.0f%% of premium; CVaR cap %.0f%%" % (rule_max, rule_max))
    else:
        max_cvar = min(max_cvar_in, RULE_MAX_LOSS)
        if max_cvar_in > RULE_MAX_LOSS:
            notes.append("--max-cvar %.1f ignored above the 15%% rule: using 15" % max_cvar_in)
    stop_pct = abs(entry - stop) / entry * 100
    r_mult = abs(target - entry) / abs(entry - stop)
    ok = True
    evs = " / ".join("%+.2fR %s" % (out_methods[k]["ev_r"], k) for k in out_methods)
    ev_ok = all((m["ev_r"] >= min_ev) if incl else (m["ev_r"] > min_ev) for m in ms)
    reasons.append("%s EV %s (need %s %+.2fR in %s; %s gate)" % (
        "PASS" if ev_ok else "FAIL", evs, ">=" if incl else ">", min_ev,
        "both" if len(ms) > 1 else "the method run", gate))
    ok &= ev_ok
    ps_ok = (top["p_stop_first"] <= max_pstop) if incl else (top["p_stop_first"] < max_pstop)
    reasons.append("%s P(stop first) %.0f%% (need %s %.0f%%)%s" % (
        "PASS" if ps_ok else "FAIL", top["p_stop_first"] * 100, "<=" if incl else "<", max_pstop * 100,
        "; %.1f%% gap through it" % (out_methods["bootstrap"]["p_gap_through_stop"] * 100)
        if "bootstrap" in out_methods and out_methods["bootstrap"]["p_gap_through_stop"] > 0 else ""))
    ok &= ps_ok
    cv_ok = top["cvar95_pct"] <= max_cvar
    reasons.append("%s CVaR95 %.1f%% %s %.0f%% (the worst 5%% of outcomes lose %.1f%% of the position on average)" % (
        "PASS" if cv_ok else "FAIL", top["cvar95_pct"], "<=" if cv_ok else ">", max_cvar, top["cvar95_pct"]))
    ok &= cv_ok
    rule_ok = stop_pct <= rule_max + 1e-9
    reasons.append("%s stop is %.1f%% %s entry (rule: max %.0f%%)" % (
        "PASS" if rule_ok else "FAIL", stop_pct, "above" if short else "below", rule_max))
    ok &= rule_ok
    if hist["fired"]:
        reasons.append("INFO history: %d past entries -> target %.0f%%, stop %.0f%%, neither %.0f%%, avg %+.2fR" % (
            hist["fired"], hist["p_target_first"] * 100, hist["p_stop_first"] * 100,
            (1 - hist["p_target_first"] - hist["p_stop_first"]) * 100, hist["ev_r"]))
    be = 1.0 / (1.0 + r_mult)
    reasons.append("INFO %.2fR plan: break-even needs target-first in %.0f%% of decided paths" % (r_mult, be * 100))
    if top["p_neither"] > 0.4:
        reasons.append("INFO %.0f%% of paths hit neither by the horizon: the exit price decides those" % (top["p_neither"] * 100))
    if not info["ohlc"]:
        reasons.append("INFO data has closes only: intrabar touches are not visible to bootstrap")
    for n_ in notes:
        reasons.append("INFO " + n_)
    if "gbm" in out_methods and a.gbm_drift == "recent":
        reasons.append("INFO gbm drift = half the lookback mean return (%+.1f%%/yr), vol %.1f%%/yr; no gaps in gbm" % (
            out_methods["gbm"]["drift_annual_pct"], out_methods["gbm"]["vol_annual_pct"]))
    reasons.append("INFO built from %d past %s bars: gaps bigger than history, news and regime changes are not in it; TAKE is not a prediction" % (len(rel), interval))
    verdict = "TAKE" if ok else "SKIP"
    result = dict(top)
    result.update({
        "symbol": sym, "type": kind, "side": a.side, "underlying": data_sym if opt else None,
        "entry": round(entry, 4), "stop": round(stop, 4), "target": round(target, 4),
        "stop_pct": round(stop_pct, 2), "target_pct": round((target / entry - 1) * 100, 2), "r_multiple": round(r_mult, 3),
        "horizon": a.horizon, "horizon_label": hlabel, "bars": N, "interval": interval,
        "history_bars": len(rel), "data": info["source"], "last_price": info["last"],
        "seed": a.seed, "paths": paths,
        "methods": out_methods, "history": hist,
        "option": dict(opt, iv=round(iv, 4), T_years=round(T0, 4), model_premium=round(model0, 4)) if opt else None,
        "gate": {"preset": gate, "min_ev_r": min_ev, "max_p_stop_first": max_pstop, "max_cvar95_pct": max_cvar,
                 "inclusive": incl, "max_stop_pct": rule_max},
        "verdict": verdict, "reasons": reasons,
        "timings_s": timings, "elapsed_s": round(time.time() - t0, 2),
    })
    if budget:
        for k, v in budget_info.items():
            out_methods[k]["paths_run"] = v[0]
        result["time_budget_s"] = budget
        result["sim_seconds"] = round(sum(v[1] for v in budget_info.values()), 2)
        result["stopped_by"] = "path_cap" if all(v[2] == "path_cap" for v in budget_info.values()) else "time"
        result["paths_run"] = dict((k, v[0]) for k, v in budget_info.items())
        result["paths"] = min(v[0] for v in budget_info.values())
    return result


def num(x):
    return ("%.2f" % x) if abs(x) >= 100 else ("%.4g" % x)


def fmt_trade(r):
    L = []
    L.append("trading-sim  %s %s %s  %s  %s paths/method  seed %d  gate %s" % (
        r["side"].upper(), r["symbol"], r["type"], r["horizon_label"], format(r["paths"], ","), r["seed"],
        r["gate"]["preset"]))
    unit = "premium" if r["type"] == "option" else "price"
    L.append("Entry %s %s  stop %s (%+.1f%%)  target %s (%+.1f%%)  = %.2fR" % (
        unit, num(r["entry"]), num(r["stop"]), (r["stop"] / r["entry"] - 1) * 100, num(r["target"]),
        r["target_pct"], r["r_multiple"]))
    L.append("%-14s %8s %8s %8s %7s %8s %7s %7s" % ("", "target1", "stop1", "neither", "EV R", "EV %", "CVaR95", "MAE95"))
    for k, m in r["methods"].items():
        L.append("%-14s %7.1f%% %7.1f%% %7.1f%% %+7.2f %+7.2f%% %6.1f%% %6.1f%%" % (
            k, m["p_target_first"] * 100, m["p_stop_first"] * 100, m["p_neither"] * 100,
            m["ev_r"], m["ev_pct"], m["cvar95_pct"], m["max_adverse_pct_p95"]))
    h = r["history"]
    if h["fired"]:
        L.append("%-14s %7.1f%% %7.1f%% %7.1f%% %+7.2f %8s %6.1f%%" % (
            "history(%d)" % h["fired"], h["p_target_first"] * 100, h["p_stop_first"] * 100,
            (1 - h["p_target_first"] - h["p_stop_first"]) * 100, h["ev_r"], "", h["cvar95_pct"]))
    if r.get("time_budget_s"):
        L.append("Time budget %gs: ran %s paths, %.1fs of simulation, stopped by %s" % (
            r["time_budget_s"], ", ".join("%s %s" % (k, format(v, ",")) for k, v in r["paths_run"].items()),
            r["sim_seconds"], r["stopped_by"]))
    L.append("Exit %s: median %s  p5 %s  p95 %s" % (unit, num(r["median_close"]), num(r["p5"]), num(r["p95"])))
    L.append("VERDICT: %s" % r["verdict"])
    for x in r["reasons"]:
        L.append("  - " + x)
    L.append("(%.2fs)" % r["elapsed_s"])
    return "\n".join(L)


# ---------------------------------------------------------------- ruin / kelly

def kelly(win, payoff):
    full = win - (1.0 - win) / payoff
    full = max(0.0, full)
    half = full / 2.0
    rec = min(half, RULE_MAX_LOSS / 100.0)
    return {"win_rate": win, "payoff": payoff,
            "expectancy_r": round(win * payoff - (1 - win), 4),
            "kelly_full_pct": round(full * 100, 2), "half_kelly_pct": round(half * 100, 2),
            "recommended_risk_pct": round(rec * 100, 2),
            "capped_by_15pct_rule": half > RULE_MAX_LOSS / 100.0}


def growth_rate(f, win, payoff):
    if f >= 1.0:
        return -INF
    return win * math.log(1 + f * payoff) + (1 - win) * math.log(1 - f)


def sim_ruin(a):
    t0 = time.time()
    if not (0 < a.win_rate < 1) or a.payoff <= 0 or not (0 < a.risk_pct <= 100) or a.balance <= 0:
        raise SimError("need 0 < win-rate < 1, payoff > 0, 0 < risk-pct <= 100, balance > 0", 2)
    rng = random.Random(a.seed)
    rnd = rng.random
    f = a.risk_pct / 100.0
    floor = a.balance * a.ruin_floor / 100.0
    fixed_risk = a.balance * f
    dd25 = dd50 = ruined = 0
    ends = []
    for _ in range(a.paths):
        b = a.balance
        peak = b
        mdd = 0.0
        dead = False
        for _t in range(a.trades):
            risk = fixed_risk if a.sizing == "fixed" else b * f
            if a.sizing == "fixed" and b < risk:
                dead = True
                break
            b += risk * a.payoff if rnd() < a.win_rate else -risk
            if b > peak:
                peak = b
            else:
                d = 1 - b / peak
                if d > mdd:
                    mdd = d
            if b <= floor + 1e-12:
                dead = True
                break
        if dead:
            ruined += 1
            mdd = max(mdd, 1 - b / peak)
        dd25 += mdd >= 0.25
        dd50 += mdd >= 0.50
        ends.append(max(0.0, b))
    ends.sort()
    n = a.paths
    k = kelly(a.win_rate, a.payoff)
    reasons = []
    reasons.append("Expectancy %+.2fR per trade (%.0f%% wins x %.2fR, %.0f%% losses x 1R)" % (
        k["expectancy_r"], a.win_rate * 100, a.payoff, (1 - a.win_rate) * 100))
    reasons.append("P(ruin: balance <= %.0f%% of start within %d trades) %.1f%%" % (a.ruin_floor, a.trades, ruined / n * 100))
    reasons.append("P(drawdown >= 25%%) %.1f%%, P(drawdown >= 50%%) %.1f%% (peak to trough)" % (dd25 / n * 100, dd50 / n * 100))
    if k["kelly_full_pct"] <= 0:
        reasons.append("Kelly is 0: no edge at these numbers. Do not risk anything on this system.")
    else:
        rel_ = f * 100 / k["kelly_full_pct"]
        tag = ("above full Kelly: over-betting, long-run growth suffers" if rel_ > 1 else
               "between half and full Kelly: aggressive" if rel_ > 0.5 else "at or under half-Kelly: sane")
        reasons.append("Full Kelly %.1f%%, half-Kelly %.1f%%; you risk %.1f%% = %s" % (
            k["kelly_full_pct"], k["half_kelly_pct"], a.risk_pct, tag))
        reasons.append("Growth per trade at your size %+.3f%% vs %+.3f%% at half-Kelly (log)" % (
            growth_rate(f, a.win_rate, a.payoff) * 100, growth_rate(k["half_kelly_pct"] / 100, a.win_rate, a.payoff) * 100))
    reasons.append("Paper rules cap real risk near 7.5% of equity per trade (50% max position x 15% max loss)")
    return {"balance": a.balance, "risk_pct": a.risk_pct, "win_rate": a.win_rate, "payoff": a.payoff,
            "trades": a.trades, "paths": n, "sizing": a.sizing, "seed": a.seed, "ruin_floor_pct": a.ruin_floor,
            "p_drawdown_25": round(dd25 / n, 4), "p_drawdown_50": round(dd50 / n, 4), "p_ruin": round(ruined / n, 4),
            "median_end": round(pct(ends, 0.5), 2), "p5_end": round(pct(ends, 0.05), 2), "p95_end": round(pct(ends, 0.95), 2),
            "p_end_below_start": round(sum(1 for e in ends if e < a.balance) / n, 4),
            "kelly": k, "reasons": reasons, "elapsed_s": round(time.time() - t0, 2)}


def fmt_ruin(r):
    L = ["trading-sim ruin  $%s start  risk %.1f%%/trade (%s)  win %.0f%%  payoff %.2fR  %d trades  %s paths  seed %d" % (
        format(r["balance"], ",.0f"), r["risk_pct"], r["sizing"], r["win_rate"] * 100, r["payoff"], r["trades"],
        format(r["paths"], ","), r["seed"])]
    L.append("P(ruin) %.1f%%   P(DD>=25%%) %.1f%%   P(DD>=50%%) %.1f%%   P(end below start) %.1f%%" % (
        r["p_ruin"] * 100, r["p_drawdown_25"] * 100, r["p_drawdown_50"] * 100, r["p_end_below_start"] * 100))
    L.append("Ending balance: median $%s  p5 $%s  p95 $%s" % (
        format(r["median_end"], ",.2f"), format(r["p5_end"], ",.2f"), format(r["p95_end"], ",.2f")))
    k = r["kelly"]
    L.append("Kelly: full %.1f%%  half %.1f%%  recommended risk %.1f%% of account%s" % (
        k["kelly_full_pct"], k["half_kelly_pct"], k["recommended_risk_pct"], " (capped by 15% rule)" if k["capped_by_15pct_rule"] else ""))
    for x in r["reasons"]:
        L.append("  - " + x)
    L.append("(%.2fs)" % r["elapsed_s"])
    return "\n".join(L)


# ---------------------------------------------------------------- portfolio

def project_root():
    env = os.environ.get("TRADING_SIM_ROOT")
    if env:
        return env
    here = os.path.dirname(os.path.abspath(__file__))
    return os.path.dirname(os.path.dirname(os.path.dirname(here)))


def read_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except FileNotFoundError:
        return default
    except (OSError, ValueError) as e:
        raise SimError("could not read %s: %s" % (path, e))


def sim_portfolio(a):
    t0 = time.time()
    root = project_root()
    ppath = a.positions or os.path.join(root, "trader", "paper", "positions.json")
    apath = a.account or os.path.join(root, "trader", "paper", "account.json")
    raw = read_json(ppath, None)
    if raw is None:
        raise SimError("no positions file at %s (run trader-paper init first)" % ppath, 2)
    if isinstance(raw, dict):
        raw = raw.get("positions", raw)
        if isinstance(raw, dict):
            raw = [dict(v, symbol=v.get("symbol", k)) for k, v in raw.items()]
    acct = read_json(apath, {}) or {}
    acct = acct.get("account", acct)
    cash = float(acct.get("cash", 0.0) or 0.0)
    pos = [p for p in raw if float(p.get("qty", 0) or 0) > 0]
    if not pos:
        return {"equity": cash, "cash": cash, "positions": [], "var95_usd": 0, "cvar95_usd": 0,
                "var95_pct": 0, "cvar95_pct": 0, "reasons": ["No open positions: nothing at risk."],
                "elapsed_s": round(time.time() - t0, 2)}
    series = {}
    legs = []
    today = to_eastern(now_utc()).date()
    for p in pos:
        sym = str(p["symbol"]).upper()
        occ = parse_occ(sym)
        typ = p.get("type") or ("option" if occ else "stock")
        und = occ["underlying"] if occ else sym
        if und not in series:
            bars, info = load_bars(und, "1d", "2y")
            series[und] = (bars, info)
        bars, info = series[und]
        leg = {"symbol": sym, "type": typ, "und": und, "qty": float(p["qty"]),
               "stop": float(p["stop"]) if p.get("stop") else None, "S": float(info["last"])}
        if typ == "option" and occ:
            closes = [math.log(bars[i][4] / bars[i - 1][4]) for i in range(max(1, len(bars) - 30), len(bars))]
            iv = float(info.get("iv") or statistics.pstdev(closes) * math.sqrt(252) * 1.1)
            T = max(0.0, ((datetime.date.fromisoformat(occ["expiry"]) - today).days + 0.25) / 365.0)
            model = bs_price(leg["S"], occ["strike"], T, RISK_FREE, iv, occ["call"])
            last = float(p.get("last") or model)
            leg.update(mult=100.0, K=occ["strike"], call=occ["call"], T=T, iv=iv,
                       scale=(last / model) if model > 1e-6 else 1.0, last=last)
        else:
            leg.update(mult=1.0, last=float(p.get("last") or info["last"]))
        leg["value"] = leg["qty"] * leg["last"] * leg["mult"]
        legs.append(leg)
    # aligned daily rows: (o, l, h, c) ratios vs the previous common date's close
    keys = list(series)
    maps = {k: {b[0] if not isinstance(b[0], int) or b[0] < 0 else
                (EPOCH + datetime.timedelta(seconds=b[0])).date().isoformat(): b for b in series[k][0]} for k in keys}
    common = sorted(set.intersection(*[set(m) for m in maps.values()]), key=lambda d: (isinstance(d, str), d))
    if len(common) < 30:
        raise SimError("only %d aligned days across %s: too few" % (len(common), ", ".join(keys)))
    rows = []
    for i in range(1, len(common)):
        row = {}
        for k in keys:
            pc = maps[k][common[i - 1]][4]
            _, o, h, l, c = maps[k][common[i]]
            row[k] = (o / pc, min(l, o, c) / pc, max(h, o, c) / pc, c / pc)
        rows.append(row)
    rng = random.Random(a.seed)
    choice = rng.choice
    equity = cash + sum(l_["value"] for l_ in legs)
    pnls = []
    contrib = [[] for _ in legs]
    for _ in range(a.paths):
        row = choice(rows)
        tot = 0.0
        parts = []
        for leg in legs:
            o, lo, hi, c = row[leg["und"]]
            S = leg["S"]
            if leg["type"] == "option" and "K" in leg:
                T1 = max(0.0, leg["T"] - 1 / 252.0)
                val = lambda s: leg["scale"] * bs_price(S * s, leg["K"], T1, RISK_FREE, leg["iv"], leg["call"])
                worst = lo if leg["call"] else hi
                px = val(c)
                if leg["stop"] and val(worst) <= leg["stop"]:
                    po = val(o)
                    px = po if po <= leg["stop"] else leg["stop"]
            else:
                px = S * c
                if leg["stop"] and S * lo <= leg["stop"]:
                    px = S * o if S * o <= leg["stop"] else leg["stop"]
                px = px * leg["last"] / S
            d = (px - leg["last"]) * leg["qty"] * leg["mult"]
            parts.append(d)
            tot += d
        pnls.append((tot, parts))
    pnls.sort(key=lambda t: t[0])
    tail = pnls[:max(1, int(0.05 * a.paths))]
    var95 = max(0.0, -pnls[int(0.05 * a.paths)][0])
    cvar95 = max(0.0, -sum(t[0] for t in tail) / len(tail))
    out_pos = []
    for i, leg in enumerate(legs):
        tl = -sum(t[1][i] for t in tail) / len(tail)
        out_pos.append({"symbol": leg["symbol"], "type": leg["type"], "qty": leg["qty"], "last": round(leg["last"], 4),
                        "value": round(leg["value"], 2), "stop": leg["stop"], "tail_loss_usd": round(tl, 2)})
    reasons = ["1-day VaR95 $%.2f (%.1f%% of equity): 1 day in 20 is expected to lose at least this" % (var95, var95 / equity * 100),
               "1-day CVaR95 $%.2f (%.1f%%): the average loss on those worst days" % (cvar95, cvar95 / equity * 100),
               "Built from %d aligned past days (correlation kept by drawing whole days); stops applied, gaps fill at the open" % len(rows)]
    big = max(out_pos, key=lambda p: p["tail_loss_usd"])
    if cvar95 > 0:
        reasons.append("Biggest tail contributor: %s ($%.2f of the CVaR)" % (big["symbol"], big["tail_loss_usd"]))
    return {"equity": round(equity, 2), "cash": round(cash, 2), "positions": out_pos, "paths": a.paths, "seed": a.seed,
            "days_aligned": len(rows),
            "var95_usd": round(var95, 2), "cvar95_usd": round(cvar95, 2),
            "var95_pct": round(var95 / equity * 100, 2), "cvar95_pct": round(cvar95 / equity * 100, 2),
            "p_loss": round(sum(1 for t in pnls if t[0] < 0) / a.paths, 4),
            "median_pnl": round(pnls[a.paths // 2][0], 2), "worst_pnl": round(pnls[0][0], 2),
            "reasons": reasons, "elapsed_s": round(time.time() - t0, 2)}


def fmt_portfolio(r):
    L = ["trading-sim portfolio  equity $%s  cash $%s" % (format(r["equity"], ",.2f"), format(r["cash"], ",.2f"))]
    for p in r["positions"]:
        L.append("  %-22s %-6s qty %-10g last %-10.4g value $%-9.2f stop %-8s tail $%.2f" % (
            p["symbol"], p["type"], p["qty"], p["last"], p["value"], p["stop"], p["tail_loss_usd"]))
    if r["positions"]:
        L.append("1-day VaR95 $%.2f (%.2f%%)  CVaR95 $%.2f (%.2f%%)  P(loss) %.0f%%  worst $%.2f" % (
            r["var95_usd"], r["var95_pct"], r["cvar95_usd"], r["cvar95_pct"], r["p_loss"] * 100, r["worst_pnl"]))
    for x in r["reasons"]:
        L.append("  - " + x)
    L.append("(%.2fs)" % r["elapsed_s"])
    return "\n".join(L)


# ---------------------------------------------------------------- rank

def atr_pct(sym, n=14):
    """Average true range of the last n DAILY bars, as % of the last close."""
    bars, _ = load_bars(sym, "1d", "2y")
    if len(bars) < n + 1:
        raise SimError("only %d daily bars for %s: too few for ATR" % (len(bars), sym))
    trs = []
    for i in range(len(bars) - n, len(bars)):
        pc = bars[i - 1][4]
        _, o, h, l, c = bars[i]
        trs.append(max(h, o, c) - min(l, o, c) if pc <= 0 else max(max(h, o, c) - min(l, o, c), abs(h - pc), abs(l - pc)))
    return sum(trs) / n / bars[-1][4] * 100


def short_reason(r):
    fails = [x[5:] for x in r["reasons"] if x.startswith("FAIL ")]
    return "; ".join(f.split(" (")[0] for f in fails) if fails else "all gates pass"


def sim_rank(a):
    """Run `trade` on every symbol with the same rules and seed, then sort in code (never by hand)."""
    t0 = time.time()
    syms = []
    for x in (a.symbols or "").split(","):
        x = x.strip().upper()
        if x and x not in syms:
            syms.append(x)
    if not syms:
        raise SimError("--symbols wants a comma list, e.g. SPY,QQQ,BTC-USD", 2)
    if a.target_r <= 0:
        raise SimError("--target-r must be > 0", 2)
    ranked, skipped = [], []
    for sym in syms:
        kind = a.type
        if kind == "auto":
            kind = "crypto" if re.search(r"-(USD|USDT|EUR|CAD)$", sym) else "stock"
        try:
            if a.stop_atr:
                atr = atr_pct(sym)
                stop_pct = min(15.0, max(0.5, a.stop_atr * atr))
                how = "%.2f x ATR %.2f%%" % (a.stop_atr, atr)
            else:
                stop_pct = a.stop_pct if a.stop_pct else (8.0 if kind == "crypto" else 4.0)
                how = "fixed"
            argv = ["trade", sym, "--type", kind, "--side", a.side, "--horizon", a.horizon,
                    "--stop-pct", repr(stop_pct), "--target-pct", repr(stop_pct * a.target_r),
                    "--paths", str(a.paths), "--seed", str(a.seed)]
            if a.gate:
                argv += ["--gate", a.gate]
            r = sim_trade(build_parser().parse_args(argv))
        except SimError as e:
            skipped.append({"symbol": sym, "error": str(e)})
            continue
        ranked.append({"symbol": sym, "type": kind, "side": a.side, "verdict": r["verdict"], "ev_r": r["ev_r"],
                       "p_stop_first": r["p_stop_first"], "cvar95_pct": r["cvar95_pct"],
                       "entry": r["entry"], "stop": r["stop"], "target": r["target"],
                       "stop_pct": round(stop_pct, 2), "stop_rule": how, "gate": r["gate"]["preset"],
                       "reason": short_reason(r), "reasons": r["reasons"]})
    ranked.sort(key=lambda x: (x["verdict"] != "TAKE", -x["ev_r"], x["p_stop_first"], x["symbol"]))
    for i, x in enumerate(ranked, 1):
        x["rank"] = i
    if a.top:
        ranked = ranked[:a.top]
    return {"ranked": ranked, "skipped": skipped, "side": a.side, "horizon": a.horizon, "target_r": a.target_r,
            "paths": a.paths, "seed": a.seed, "sort": "TAKE first, then ev_r desc, then p_stop_first asc",
            "elapsed_s": round(time.time() - t0, 2)}


def fmt_rank(r):
    L = ["trading-sim rank  %s  horizon %s  target %.2fR  %s paths/method  seed %d  (%s)" % (
        r["side"].upper(), r["horizon"], r["target_r"], format(r["paths"], ","), r["seed"], r["sort"])]
    L.append("%4s  %-10s %-5s %7s %7s %7s %11s %11s %11s  %s" % (
        "rank", "symbol", "gate", "EV R", "Pstop", "CVaR95", "entry", "stop", "target", "why"))
    for x in r["ranked"]:
        L.append("%4d  %-10s %-5s %+7.2f %6.0f%% %6.1f%% %11s %11s %11s  %s" % (
            x["rank"], x["symbol"], x["verdict"], x["ev_r"], x["p_stop_first"] * 100, x["cvar95_pct"],
            num(x["entry"]), num(x["stop"]), num(x["target"]), x["reason"]))
    for x in r["skipped"]:
        L.append("   -  %-10s ERROR %s" % (x["symbol"], x["error"]))
    L.append("(%.2fs)" % r["elapsed_s"])
    return "\n".join(L)


# ---------------------------------------------------------------- CLI

def build_parser():
    ap = argparse.ArgumentParser(prog="sim.py", description="Monte Carlo decision gate before any paper buy.")
    sp = ap.add_subparsers(dest="cmd", required=True)

    t = sp.add_parser("trade", help="simulate one long trade and give TAKE/SKIP")
    t.add_argument("symbol")
    t.add_argument("--entry", type=float)
    t.add_argument("--stop", type=float)
    t.add_argument("--target", type=float)
    t.add_argument("--stop-pct", type=float)
    t.add_argument("--target-pct", type=float)
    t.add_argument("--horizon", default="day", help="day | Nd | Nh (e.g. 5d, 24h)")
    t.add_argument("--bars", type=int, help="override the number of bars simulated")
    t.add_argument("--paths", type=int, default=10000)
    t.add_argument("--method", choices=("bootstrap", "gbm", "both"), default="both")
    t.add_argument("--type", choices=("stock", "crypto", "option"))
    t.add_argument("--option-spec", help="call|put,STRIKE,YYYY-MM-DD when SYMBOL is the underlying")
    t.add_argument("--iv", type=float, help="implied vol as a decimal (0.35)")
    t.add_argument("--today", help="YYYY-MM-DD, pins the date for option time-to-expiry")
    t.add_argument("--gbm-drift", choices=("recent", "zero"), default="recent")
    t.add_argument("--side", choices=("long", "short"), default="long")
    t.add_argument("--gate", choices=("default", "strict"), help="default for long, strict for short")
    t.add_argument("--min-ev", type=float)
    t.add_argument("--max-pstop", type=float)
    t.add_argument("--max-cvar", type=float)
    t.add_argument("--time-budget", type=float, help="seconds (1..300): run path batches until spent, decide on all of them")
    t.add_argument("--seed", type=int, default=19)
    t.add_argument("--json", action="store_true")

    r = sp.add_parser("ruin", help="risk of ruin + Kelly for a betting sequence")
    r.add_argument("--balance", type=float, default=500.0)
    r.add_argument("--risk-pct", type=float, required=True)
    r.add_argument("--win-rate", type=float, required=True)
    r.add_argument("--payoff", type=float, required=True, help="average win / average loss, in R")
    r.add_argument("--trades", type=int, default=100)
    r.add_argument("--paths", type=int, default=10000)
    r.add_argument("--ruin-floor", type=float, default=10.0, help="ruin = balance at or below this %% of start")
    r.add_argument("--sizing", choices=("fractional", "fixed"), default="fractional")
    r.add_argument("--seed", type=int, default=19)
    r.add_argument("--json", action="store_true")

    k = sp.add_parser("kelly", help="Kelly fraction (half-Kelly, capped by the 15%% rule)")
    k.add_argument("--win-rate", type=float, required=True)
    k.add_argument("--payoff", type=float, required=True)
    k.add_argument("--json", action="store_true")

    q = sp.add_parser("rank", help="simulate many symbols with one rule set and sort them in code")
    q.add_argument("--symbols", required=True, help="comma list, e.g. SPY,QQQ,NVDA,BTC-USD")
    q.add_argument("--type", choices=("stock", "crypto", "auto"), default="auto")
    q.add_argument("--side", choices=("long", "short"), default="long")
    q.add_argument("--horizon", default="3d")
    g = q.add_mutually_exclusive_group()
    g.add_argument("--stop-pct", type=float, help="default: stock 4, crypto 8")
    g.add_argument("--stop-atr", type=float, help="stop = K x 14-day ATR%%, bounded 0.5..15")
    q.add_argument("--target-r", type=float, default=2.0)
    q.add_argument("--gate", choices=("default", "strict"))
    q.add_argument("--paths", type=int, default=4000)
    q.add_argument("--top", type=int)
    q.add_argument("--seed", type=int, default=19)
    q.add_argument("--json", action="store_true")

    p = sp.add_parser("portfolio", help="1-day VaR/CVaR of the paper account")
    p.add_argument("--positions")
    p.add_argument("--account")
    p.add_argument("--paths", type=int, default=10000)
    p.add_argument("--seed", type=int, default=19)
    p.add_argument("--json", action="store_true")
    return ap


def main(argv=None):
    a = build_parser().parse_args(argv)
    try:
        if a.cmd == "trade":
            if a.paths < 100:
                raise SimError("--paths must be at least 100", 2)
            res, fmt = sim_trade(a), fmt_trade
        elif a.cmd == "ruin":
            res, fmt = sim_ruin(a), fmt_ruin
        elif a.cmd == "kelly":
            if not (0 < a.win_rate < 1) or a.payoff <= 0:
                raise SimError("need 0 < win-rate < 1 and payoff > 0", 2)
            res = kelly(a.win_rate, a.payoff)
            fmt = lambda k: "Kelly: full %.2f%%  half %.2f%%  recommended %.2f%% of account per trade%s  (expectancy %+.2fR)" % (
                k["kelly_full_pct"], k["half_kelly_pct"], k["recommended_risk_pct"],
                " (capped by 15% rule)" if k["capped_by_15pct_rule"] else "", k["expectancy_r"])
        elif a.cmd == "rank":
            if a.paths < 100:
                raise SimError("--paths must be at least 100", 2)
            res, fmt = sim_rank(a), fmt_rank
        else:
            res, fmt = sim_portfolio(a), fmt_portfolio
    except SimError as e:
        if getattr(a, "json", False):
            print(json.dumps({"error": str(e)}))
        else:
            print("trading-sim: %s" % e, file=sys.stderr)
        return e.code
    print(json.dumps(res) if a.json else fmt(res))
    return 0


if __name__ == "__main__":
    sys.exit(main())
