#!/usr/bin/env python3
"""Paper broker for OpenTraderDaily. Simulated fills on real (delayed) Yahoo prices.
Standard library only. Nothing here ever touches a real brokerage.

    python3 paper.py init --balance 500 [--force]
    python3 paper.py market [--json]
    python3 paper.py quote BTC-USD SPY [--json]
    python3 paper.py buy SYM (--dollars D | --qty Q) --stop P [--target P]
                     --strategy day|swing|options|crypto --reason "text" [--json]
    python3 paper.py sell SYM [--qty Q] --reason "text" [--json]
    python3 paper.py short SYM (--dollars D | --qty Q) --stop P [--target P] --strategy day|swing --reason "text"
    python3 paper.py cover SYM [--qty Q] --reason "text"
    python3 paper.py modify SYM [--stop P] [--target P] [--json]
    python3 paper.py monitor [--json]
    python3 paper.py status [--refresh] [--json]
    python3 paper.py trades [--limit N] [--json]
    python3 paper.py rules [--set max_account_loss_pct=N]   # --set: HUMANS ONLY

THE RULE (code-enforced, cannot be switched off): a buy is REJECTED unless it has
a stop, and the stop is no more than 15% below the actual fill price (after
slippage; for options, 15% of the premium). `modify` can only raise a stop.
Shorts mirror it: stop ABOVE the fill, at most 15% above; `modify` only lowers it.
EXCEPTION, 0DTE long options only (expiry = today, New York): the max loss is 70% of the
premium instead of 15%, and total 0DTE premium bought per NY day is capped at $100
(closed buys still count). Both are hard-coded, not settable via `rules --set`.

Exit codes: 0 ok, 2 rejected / validation, 1 error.

Environment:
  TRADER_PAPER_DIR            data folder (default <project>/trader/paper)
  TRADER_PAPER_PRICES         JSON file {SYM: price | {"price": p, "ask": a, "type": t}}
                              used instead of Yahoo (tests / offline); re-read every call
  TRADER_PAPER_FORCE_SESSION  pre|regular|post|closed: skip the market lookup
  TRADER_PAPER_NOW            pin the clock, e.g. "2026-11-30 15:56" (New York) or ...Z
"""

import argparse
import datetime
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.request

ZERODTE_MAX_LOSS_PCT = 70.0         # 0DTE long options only; hard-coded, not a rule
ZERODTE_DAILY_BUDGET = 200.0        # total 0DTE premium bought per NY day; hard-coded
HARD_MAX_LOSS_PCT = 15.0            # the user's rule; account rules can only be stricter
DEFAULT_RULES = {
    "max_loss_pct_per_trade": 15,
    "max_position_pct": 50,
    "max_open_positions": 5,
    "cash_only": True,
    "min_trades_per_day": 1,          # daily quota: at least one buy per NY market day
    "quota_cutoff_et": "14:00",       # after this, an unmet quota is "due"
    "daily_loss_limit_pct": 10,       # day P&L at or below -10% blocks new buys (sells never blocked)
    "profit_protect_et": "15:45",     # after this, a green day raises winners' stops to breakeven
    "profit_protect_min_pct": 0.5,    # ...only if day P&L >= this % of equity (crypto excluded: no session end)
    "max_account_loss_pct": 10,
    "extended_hours": True,
    "max_short_positions": 2,         # shorts: stocks/ETFs only, regular session only, 100% cash collateral
    "max_short_position_pct": 20,     # one short's collateral <= 20% of equity           # stocks/ETFs may fill pre (04:00-09:30) and post (16:00-20:00) ET       # equity <= start x (1 - 10%) HALTS all buys until a human resets
}
SETTABLE_RULES = {"max_account_loss_pct": (1, 50), "max_open_positions": (1, 10)}   # `rules --set` (humans only)
SLIPPAGE = {"stock": 0.0005, "crypto": 0.001, "option": 0.01}
EXT_SLIPPAGE = 0.0025                # stocks in pre/post sessions
MULTIPLIER = {"stock": 1, "crypto": 1, "option": 100}
STRATEGY_FOR = {"stock": ("day", "swing"), "crypto": ("crypto",), "option": ("options",)}
FLATTEN_MINUTES_BEFORE_CLOSE = 5     # day positions flat at 15:55 ET (12:55 on early closes)
EPS = 1e-9

UA = "Mozilla/5.0 (compatible; day-trader-skill/2.0; +https://github.com/Jakeschincariol/day-trader-skill)"
YAHOO_HOSTS = ("query2.finance.yahoo.com", "query1.finance.yahoo.com")
OCC = re.compile(r"^([A-Z.]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$")

NYSE_HOLIDAYS = {
    "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19",
    "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
    "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18",
    "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
}
NYSE_EARLY_CLOSE = {"2026-11-27", "2026-12-24", "2027-11-26"}   # 1:00 p.m. ET
CALENDAR_YEARS = (2026, 2027)
PRE_OPEN = datetime.time(4, 0)
OPEN = datetime.time(9, 30)
CLOSE = datetime.time(16, 0)
EARLY = datetime.time(13, 0)
POST_END = datetime.time(20, 0)
EARLY_POST_END = datetime.time(17, 0)

FILES = ("account.json", "positions.json", "trades.jsonl", "equity.jsonl")


class Rejected(Exception):
    """A rule or validation said no. Exit 2."""


class PaperError(Exception):
    """Something broke (network, files). Exit 1."""


# ---------------------------------------------------------------- paths

def data_dir():
    d = os.environ.get("TRADER_PAPER_DIR")
    if d:
        return os.path.abspath(d)
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
    return os.path.join(root, "trader", "paper")


def path(name):
    return os.path.join(data_dir(), name)


# ---------------------------------------------------------------- time (New York)

def _nth_sunday(year, month, n):
    d = datetime.date(year, month, 1)
    d += datetime.timedelta(days=(6 - d.weekday()) % 7)
    return d + datetime.timedelta(weeks=n - 1)


def eastern_offset(utc):
    y = utc.year
    start = datetime.datetime.combine(_nth_sunday(y, 3, 2), datetime.time(7, 0))
    end = datetime.datetime.combine(_nth_sunday(y, 11, 1), datetime.time(6, 0))
    return -4 if start <= utc.replace(tzinfo=None) < end else -5


def to_eastern(utc):
    return utc.replace(tzinfo=None) + datetime.timedelta(hours=eastern_offset(utc))


def eastern_to_utc(local):
    for off in (-4, -5):
        utc = local - datetime.timedelta(hours=off)
        if eastern_offset(utc) == off:
            return utc
    return local + datetime.timedelta(hours=5)


def now_utc():
    """Naive UTC. TRADER_PAPER_NOW pins it (no offset = New York time)."""
    text = os.environ.get("TRADER_PAPER_NOW")
    if not text:
        return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0, tzinfo=None)
    dt = datetime.datetime.fromisoformat(text.strip().replace("Z", "+00:00"))
    if dt.tzinfo is None:
        return eastern_to_utc(dt)
    return (dt - dt.utcoffset()).replace(tzinfo=None)


def iso_z(utc):
    return utc.strftime("%Y-%m-%dT%H:%M:%SZ")


def iso_ny(utc):
    off = eastern_offset(utc)
    return to_eastern(utc).strftime("%Y-%m-%dT%H:%M:%S") + "%+03d:00" % off


def epoch_to_utc(ts):
    return datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).replace(tzinfo=None)


def trading_day(d):
    if d.weekday() >= 5:
        return False
    return d.isoformat() not in NYSE_HOLIDAYS


def day_hours(d):
    """(pre_start, open, close, post_end) New York times, or None when closed all day."""
    if not trading_day(d):
        return None
    early = d.isoformat() in NYSE_EARLY_CLOSE
    return PRE_OPEN, OPEN, (EARLY if early else CLOSE), (EARLY_POST_END if early else POST_END)


def next_trading_day(d):
    for _ in range(15):
        d += datetime.timedelta(days=1)
        if trading_day(d):
            return d
    return d


def clock_market(utc):
    local = to_eastern(utc)
    d, t = local.date(), local.time()
    h = day_hours(d)
    sess = "closed"
    if h:
        if h[0] <= t < h[1]:
            sess = "pre"
        elif h[1] <= t < h[2]:
            sess = "regular"
        elif h[2] <= t < h[3]:
            sess = "post"
    if h and t < h[1]:
        od = d
    else:
        od = next_trading_day(d)
    cd = d if (h and t < h[2]) else next_trading_day(d)
    oh, ch = day_hours(od), day_hours(cd)
    nxt_open = eastern_to_utc(datetime.datetime.combine(od, oh[1])) if oh else None
    nxt_close = eastern_to_utc(datetime.datetime.combine(cd, ch[2])) if ch else None
    close_today = eastern_to_utc(datetime.datetime.combine(d, h[2])) if h else None
    return {"session": sess, "next_open": nxt_open, "next_close": nxt_close, "close_today": close_today}


def market_status(fetch_yahoo_meta=True):
    """{us_open, session, next_open, next_close, crypto_open, now_new_york, source, ...}."""
    utc = now_utc()
    local = to_eastern(utc)
    clk = clock_market(utc)
    out = dict(clk)
    source = "clock"
    forced = os.environ.get("TRADER_PAPER_FORCE_SESSION")
    if forced:
        if forced not in ("pre", "regular", "post", "closed"):
            raise PaperError("TRADER_PAPER_FORCE_SESSION must be pre|regular|post|closed")
        out["session"] = forced
        source = "forced"
    elif fetch_yahoo_meta:
        try:
            meta = yahoo_meta("SPY")
            ctp = meta.get("currentTradingPeriod") or {}
            reg, pre, post = ctp.get("regular") or {}, ctp.get("pre") or {}, ctp.get("post") or {}
            ts = (utc - datetime.datetime(1970, 1, 1)).total_seconds()
            if reg.get("start") and reg.get("end"):
                known = local.year in CALENDAR_YEARS
                sess = "closed"
                if reg["start"] <= ts < reg["end"]:
                    # Yahoo says regular; the holiday table can still veto (belt and braces)
                    sess = "regular" if (trading_day(local.date()) or not known) else "closed"
                elif pre.get("start") and pre["start"] <= ts < pre.get("end", 0):
                    sess = "pre"
                elif post.get("start") and post["start"] <= ts < post.get("end", 0):
                    sess = "post"
                if sess in ("pre", "post") and known and clk["session"] != sess:
                    sess = "closed"     # the NYSE table wins for extended hours (e.g. 17:00 end on early closes)
                out["session"] = sess
                if ts < reg["start"]:
                    out["next_open"] = epoch_to_utc(reg["start"])
                if ts < reg["end"]:
                    out["next_close"] = epoch_to_utc(reg["end"])
                    if epoch_to_utc(reg["end"]).date() == utc.date() or to_eastern(epoch_to_utc(reg["end"])).date() == local.date():
                        out["close_today"] = epoch_to_utc(reg["end"])
                source = "yahoo"
        except PaperError:
            source = "clock"
    res = {
        "us_open": out["session"] == "regular",
        "session": out["session"],
        "extended_open": out["session"] in ("pre", "post") and trading_day(local.date()),
        "next_open": iso_ny(out["next_open"]) if out.get("next_open") else None,
        "next_close": iso_ny(out["next_close"]) if out.get("next_close") else None,
        "crypto_open": True,
        "now_new_york": local.strftime("%Y-%m-%d %H:%M"),
        "early_close": local.date().isoformat() in NYSE_EARLY_CLOSE,
        "calendar_known": local.year in CALENDAR_YEARS,
        "source": source,
    }
    res["stock_trading_open"] = res["us_open"] or (bool(_rules_extended()) and res["extended_open"])
    res["_close_today"] = out.get("close_today")
    return res


def _rules_extended():
    try:
        acct = read_json("account.json") or {}
    except PaperError:
        acct = {}
    return (acct.get("rules") or {}).get("extended_hours", DEFAULT_RULES["extended_hours"])


def stock_session(m, rules):
    """The session a stock order would fill in, or None when stocks cannot trade now."""
    if m["us_open"]:
        return "regular"
    if rules.get("extended_hours") and m["extended_open"]:
        return m["session"]
    return None


def public(market):
    return {k: v for k, v in market.items() if not k.startswith("_")}


# ---------------------------------------------------------------- prices

def _http_get(url, timeout=20):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return 200, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        try:
            body = e.read().decode("utf-8", "replace")
        except Exception:
            body = ""
        return e.code, body
    except (urllib.error.URLError, OSError) as e:
        raise PaperError("could not reach %s: %s" % (url.split("/")[2], getattr(e, "reason", e)))


def yahoo_meta(sym):
    return yahoo_chart(sym).get("meta") or {}


def yahoo_chart(sym, prepost=False):
    """Chart result for a symbol. query2 then query1; one retry after a pause on 429."""
    last = None
    for host in YAHOO_HOSTS:
        url = "https://%s/v8/finance/chart/%s?range=1d&interval=1m%s" % (
            host, sym.upper(), "&includePrePost=true" if prepost else "")
        code, text = _http_get(url)
        if code == 429:
            time.sleep(2)
            code, text = _http_get(url)
        if code == 200 or (code == 404 and text.strip().startswith("{")):
            try:
                data = json.loads(text)
                res = data["chart"]["result"]
            except (ValueError, KeyError, TypeError):
                raise PaperError("Yahoo returned something unexpected for %s" % sym)
            if not res:
                err = (data.get("chart") or {}).get("error") or {}
                raise PaperError("Yahoo has no data for %s: %s" % (sym, err.get("description", "unknown symbol")))
            return res[0]
        last = code
        if code != 429 and code < 500:
            break
    raise PaperError("Yahoo answered HTTP %s for %s" % (last, sym))


def _fixture():
    f = os.environ.get("TRADER_PAPER_PRICES")
    if not f:
        return None
    with open(f, encoding="utf-8") as fh:
        return {k.upper(): v for k, v in json.load(fh).items()}


PRICE_FN = None   # tests may inject: f(sym) -> {"price": p, "ask": a|None, ...}


def get_quote(sym, extended=None):
    """extended="pre"|"post": price = the latest extended-hours price (PaperError if none)."""
    q = _get_quote(sym, extended)
    if extended:
        q["session"] = extended
        q["session_price"] = q["price"]
    return q


def _get_quote(sym, extended):
    """{symbol, price, ask, prev_close, time, instrument, source}. PaperError when no price."""
    sym = sym.upper()
    if PRICE_FN:
        q = dict(PRICE_FN(sym, extended) if extended else PRICE_FN(sym))
        q.setdefault("symbol", sym)
        q.setdefault("source", "injected")
        return q
    fx = _fixture()
    if fx is not None:
        if sym not in fx or fx[sym] is None:
            raise PaperError("no price for %s in TRADER_PAPER_PRICES" % sym)
        v = fx[sym]
        q = {"price": float(v)} if isinstance(v, (int, float)) else dict(v)
        q.update(symbol=sym, source="fixture")
        if extended:
            if q.get("ext") is None:
                raise PaperError("no extended-hours price for %s" % sym)
            q["regular_price"] = q["price"]
            q["price"] = float(q["ext"])
        q.setdefault("ask", None)
        q.setdefault("prev_close", None)
        q.setdefault("time", None)
        return q
    if extended:
        res = yahoo_chart(sym, prepost=True)
        m = res.get("meta") or {}
        ts = res.get("timestamp") or []
        closes = ((res.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
        px, when = None, None
        for t, c in zip(reversed(ts), reversed(closes)):
            if c is not None and c > 0:
                px, when = float(c), t
                break
        basis = "1m bar"
        if px is None:
            px = m.get("postMarketPrice") if extended == "post" else m.get("preMarketPrice")
            px = px or m.get("postMarketPrice") or m.get("preMarketPrice")
            basis = "meta"
        if not px:
            raise PaperError("no extended-hours price for %s" % sym)
        return {"symbol": sym, "price": float(px), "ask": None, "regular_price": m.get("regularMarketPrice"),
                "prev_close": m.get("previousClose") or m.get("chartPreviousClose"),
                "time": iso_z(epoch_to_utc(when)) if when else None, "instrument": m.get("instrumentType"),
                "currency": m.get("currency"), "source": "yahoo", "ext_basis": basis}
    m = yahoo_meta(sym)
    price = m.get("regularMarketPrice")
    if price is None or not (price > 0):
        raise PaperError("Yahoo has no price for %s" % sym)
    t = m.get("regularMarketTime")
    ask = m.get("ask")
    return {"symbol": sym, "price": float(price), "ask": float(ask) if ask else None,
            "prev_close": m.get("previousClose") or m.get("chartPreviousClose"),
            "time": iso_z(epoch_to_utc(t)) if t else None, "instrument": m.get("instrumentType"),
            "currency": m.get("currency"), "source": "yahoo"}


def instrument_type(sym):
    s = sym.upper()
    if OCC.match(s):
        return "option"
    if s.endswith("=F"):
        return "future"
    if s.startswith("^"):
        return "index"
    if "=" in s:
        return "fx"
    if re.match(r"^[A-Z0-9]+-(USD|USDT|USDC|EUR|CAD|GBP|BTC|ETH)$", s):
        return "crypto"
    return "stock"


def is_zerodte(kind, occ, utc=None):
    return bool(kind == "option" and occ and occ["expiry"] == to_eastern(utc or now_utc()).date().isoformat())


def zerodte_spent_today(utc=None):
    """Premium cost of every 0DTE option buy made today (NY date), including closed ones."""
    today = to_eastern(utc or now_utc()).date().isoformat()
    total = 0.0
    for r in read_jsonl("trades.jsonl"):
        if r.get("side") != "buy" or r.get("type") != "option":
            continue
        o = occ_parse(r.get("symbol", ""))
        if not o or o["expiry"] != today:
            continue
        t = r.get("t")
        try:
            d = to_eastern(datetime.datetime.strptime(t, "%Y-%m-%dT%H:%M:%SZ")).date().isoformat()
        except Exception:
            continue
        if d == today:
            total += float(r["qty"]) * float(r["price"]) * MULTIPLIER["option"]
    return total


def occ_parse(sym):
    m = OCC.match(sym.upper())
    if not m:
        return None
    root, yy, mm, dd, cp, strike = m.groups()
    return {"underlying": root, "expiry": "20%s-%s-%s" % (yy, mm, dd), "right": "call" if cp == "C" else "put",
            "strike": int(strike) / 1000.0}


# ---------------------------------------------------------------- storage

class Lock:
    """Cross-process lock file (O_EXCL). Stale after 120 s."""

    def __init__(self, timeout=60.0):
        self.p = path(".lock")
        self.timeout = timeout
        self.fd = None

    def __enter__(self):
        os.makedirs(data_dir(), exist_ok=True)
        deadline = time.time() + self.timeout
        while True:
            try:
                self.fd = os.open(self.p, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                os.write(self.fd, ("%d %s" % (os.getpid(), iso_z(now_utc()))).encode())
                return self
            except FileExistsError:
                try:
                    if time.time() - os.path.getmtime(self.p) > 120:
                        os.remove(self.p)
                        continue
                except OSError:
                    pass
                if time.time() > deadline:
                    raise PaperError("paper account is locked (%s); another paper.py is running" % self.p)
                time.sleep(0.05)
            except PermissionError:
                if time.time() > deadline:
                    raise PaperError("cannot create lock %s" % self.p)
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
    p = path(name)
    tmp = "%s.%d.tmp" % (p, os.getpid())
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, indent=2)
        fh.flush()
        os.fsync(fh.fileno())
    _replace(tmp, p)


def read_json(name, default=None):
    p = path(name)
    if not os.path.exists(p):
        return default
    for _ in range(20):
        try:
            with open(p, encoding="utf-8") as fh:
                return json.load(fh)
        except PermissionError:
            time.sleep(0.05)
        except ValueError:
            raise PaperError("%s is not valid JSON" % p)
    raise PaperError("cannot read %s" % p)


def append_jsonl(name, obj):
    with open(path(name), "a", encoding="utf-8") as fh:
        fh.write(json.dumps(obj) + "\n")
        fh.flush()
        os.fsync(fh.fileno())


def read_jsonl(name):
    p = path(name)
    out = []
    if not os.path.exists(p):
        return out
    with open(p, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                try:
                    out.append(json.loads(line))
                except ValueError:
                    pass    # a torn last line from a crash; skip it
    return out


def load_account():
    acct = read_json("account.json")
    if acct is None:
        raise Rejected("no paper account yet: run  python3 paper.py init --balance 500")
    return acct, read_json("positions.json", {}) or {}


def effective_rules(acct):
    r = dict(DEFAULT_RULES)
    r.update(acct.get("rules") or {})
    # the 15% rule is a ceiling the account file cannot raise
    r["max_loss_pct_per_trade"] = min(float(r.get("max_loss_pct_per_trade") or HARD_MAX_LOSS_PCT), HARD_MAX_LOSS_PCT)
    r["cash_only"] = True
    try:
        mal = float(r.get("max_account_loss_pct"))
    except (TypeError, ValueError):
        mal = 10.0
    r["max_account_loss_pct"] = mal if 1 <= mal <= 50 else 10.0
    return r


def halt_level(acct, rules=None):
    rules = rules or effective_rules(acct)
    return acct["start_balance"] * (1 - rules["max_account_loss_pct"] / 100)


def check_halt(acct, positions, utc, rules=None):
    """Sticky account halt. Sets acct["halted"] (caller persists) when equity <= the halt level.
    Returns the halt dict or None."""
    if acct.get("halted"):
        return acct["halted"]
    rules = rules or effective_rules(acct)
    eq = equity_of(acct, positions)
    lvl = halt_level(acct, rules)
    if eq <= lvl + 1e-9:
        acct["halted"] = {"at": iso_z(utc), "equity": r2(eq), "level": r2(lvl),
                          "reason": "account loss limit: equity %s <= %s (%g%% below start %s) - trading halted" % (
                              money(eq), money(lvl), rules["max_account_loss_pct"], money(acct["start_balance"]))}
        return acct["halted"]
    return None


def halt_message(h):
    return ("REJECTED: account loss limit: equity %s <= %s - trading halted (since %s). Sells and stops still work. "
            "Only a human can resume: init --force, or rules --set max_account_loss_pct=N."
            % (money(h["equity"]), money(h["level"]), h["at"]))


# ---------------------------------------------------------------- money helpers

def r2(x):
    return round(x + 0.0, 2)


def r6(x):
    return round(x + 0.0, 6)


def floor_dp(x, dp):
    f = 10 ** dp
    return math.floor(x * f + EPS) / f


def is_short(p):
    return (p.get("position_side") or p.get("side")) == "short"


def position_value(p):
    """Long: qty x last x multiplier. Short: collateral (qty x entry) + (entry - last) x qty."""
    if is_short(p):
        return p["qty"] * (2 * p["entry"] - p["last"])
    return p["qty"] * p["last"] * MULTIPLIER[p["type"]]


def unrealized_of(p):
    mult = MULTIPLIER[p["type"]]
    d = (p["entry"] - p["last"]) if is_short(p) else (p["last"] - p["entry"])
    return d * p["qty"] * mult


def exit_fill(p, price, session=None):
    """Closing fill: a long sells below the price, a short buys back above it."""
    sl = slip(p["type"], session)
    return price * (1 + sl) if is_short(p) else price * (1 - sl)


def equity_of(acct, positions):
    return acct["cash"] + sum(position_value(p) for p in positions.values())


def slip(kind, session=None):
    if kind == "stock" and session in ("pre", "post"):
        return EXT_SLIPPAGE
    return SLIPPAGE[kind]


def buy_fill(kind, q, session=None):
    if kind == "stock":
        sl = slip(kind, session)
        return q["price"] * (1 + sl), "last+%.2f%%%s" % (sl * 100, (" (%s)" % session) if session in ("pre", "post") else "")
    if kind == "option":
        if q.get("ask") and q["ask"] > 0:
            return float(q["ask"]), "ask"
        return q["price"] * (1 + SLIPPAGE["option"]), "last+1%"
    return q["price"] * (1 + SLIPPAGE[kind]), "last+%.2f%%" % (SLIPPAGE[kind] * 100)


def sell_fill(kind, price, session=None):
    return price * (1 - slip(kind, session))


def record_equity(acct, positions, utc, force=False):
    """At most one point per minute."""
    pts = read_jsonl("equity.jsonl")
    minute = iso_z(utc)[:16]
    if pts and str(pts[-1].get("t", ""))[:16] == minute and not force:
        return None
    pt = {"t": iso_z(utc), "equity": r2(equity_of(acct, positions)), "cash": r2(acct["cash"])}
    append_jsonl("equity.jsonl", pt)
    return pt


def close_position(acct, positions, sym, qty, price, reason, utc, extra=None):
    """Close qty of sym at price (already slipped): sell a long, cover a short. Returns the trade record."""
    p = positions[sym]
    mult = MULTIPLIER[p["type"]]
    if is_short(p):
        pnl = (p["entry"] - price) * qty
        proceeds = qty * p["entry"] + pnl          # collateral back, plus/minus the P&L
        action, pct = "cover", (p["entry"] - price) / p["entry"] * 100
    else:
        pnl = (price - p["entry"]) * qty * mult
        proceeds = qty * price * mult
        action, pct = "sell", (price / p["entry"] - 1) * 100
    acct["cash"] = r6(acct["cash"] + proceeds)
    acct["realized_pnl"] = r6(acct.get("realized_pnl", 0.0) + pnl)
    rec = {"t": iso_z(utc), "side": action, "position_side": "short" if is_short(p) else "long", "symbol": sym,
           "type": p["type"], "qty": qty, "price": r6(price),
           "strategy": p["strategy"], "reason": reason, "realized_pnl": r2(pnl), "pnl_pct": r2(pct)}
    if extra:
        rec.update(extra)
    left = r6(p["qty"] - qty)
    if left <= EPS:
        del positions[sym]
    else:
        p["qty"] = left
    append_jsonl("trades.jsonl", rec)
    return rec


# ---------------------------------------------------------------- commands

def cmd_init(a):
    if not (a.balance > 0):
        raise Rejected("--balance must be above 0")
    os.makedirs(data_dir(), exist_ok=True)
    with Lock():
        archived = None
        if os.path.exists(path("account.json")):
            if not a.force:
                raise Rejected("a paper account already exists in %s (use --force to archive it and start over)" % data_dir())
            ts = now_utc().strftime("%Y%m%dT%H%M%SZ")
            archived = os.path.join(data_dir(), "archive", ts)
            os.makedirs(archived, exist_ok=True)
            for f in FILES:
                if os.path.exists(path(f)):
                    _replace(path(f), os.path.join(archived, f))
        utc = now_utc()
        acct = {"cash": float(a.balance), "start_balance": float(a.balance), "realized_pnl": 0.0,
                "created": iso_z(utc), "rules": dict(DEFAULT_RULES)}
        write_json("account.json", acct)
        write_json("positions.json", {})
        for f in ("trades.jsonl", "equity.jsonl"):
            open(path(f), "w").close()
        record_equity(acct, {}, utc, force=True)
    return {"ok": True, "account": acct, "dir": data_dir(), "archived": archived}, \
        "Paper account created with %s in %s%s" % (money(a.balance), data_dir(),
                                                   (" (old account archived to %s)" % archived) if archived else "")


def cmd_market(a):
    m = public(market_status())
    txt = "stocks %s | " % ("OPEN" if m["stock_trading_open"] else "closed") + "US market: %s (%s)  next open %s  next close %s  | crypto: open 24/7  [%s, NY %s]" % (
        m["session"], "open" if m["us_open"] else "closed", m["next_open"], m["next_close"], m["source"], m["now_new_york"])
    return m, txt


def cmd_quote(a):
    quotes, errors = [], []
    m = market_status()
    ext = m["session"] if m["extended_open"] else None
    symbols = [x.strip() for t in a.symbols for x in t.split(",") if x.strip()]  # agents often pass A,B,C
    for s in symbols:
        try:
            q = get_quote(s)
            q["type"] = instrument_type(s)
            if ext and q["type"] == "stock":
                try:
                    e = get_quote(s, ext)
                    q["session"], q["session_price"] = ext, e["price"]
                except PaperError:
                    q["session"], q["session_price"] = ext, None
            if q.get("prev_close"):
                q["change_pct"] = r2((q["price"] / q["prev_close"] - 1) * 100)
            quotes.append(q)
        except PaperError as e:
            errors.append(str(e))
    lines = ["%-22s %12s  %-7s %s%s" % (q["symbol"], fmt_px(q["price"]), q["type"],
                                         ("%+.2f%%" % q["change_pct"]) if "change_pct" in q else "",
                                         ("  %s %s" % (q["session"], fmt_px(q["session_price"]) if q.get("session_price")
                                                       else "no price")) if q.get("session") else "")
             for q in quotes]
    lines += ["error: " + e for e in errors]
    if not quotes and errors:
        raise PaperError("; ".join(errors))
    return {"ok": True, "quotes": quotes, "errors": errors, "session": m["session"]}, "\n".join(lines)


def cmd_buy(a):
    sym = a.symbol.upper()
    kind = a.type or instrument_type(sym)
    if kind not in ("stock", "crypto", "option"):
        raise Rejected("%s is a %s: only stocks/ETFs, crypto and long options can be traded here (no futures, no shorting)" % (sym, kind))
    if a.stop is None:
        raise Rejected("REJECTED: every buy needs --stop. Max loss per trade is %.0f%% (rule). "
                       "Pick a stop no more than %.0f%% below the entry." % (HARD_MAX_LOSS_PCT, HARD_MAX_LOSS_PCT))
    if not (a.stop > 0):
        raise Rejected("--stop must be a positive price")
    if (a.dollars is None) == (a.qty is None):
        raise Rejected("give exactly one of --dollars or --qty")
    if a.strategy not in STRATEGY_FOR[kind]:
        raise Rejected("%s is a %s; --strategy must be %s" % (sym, kind, " or ".join(STRATEGY_FOR[kind])))
    if not (a.reason or "").strip():
        raise Rejected("--reason is required (quote the /trading-sim verdict numbers)")
    if kind == "option":
        occ = occ_parse(sym)
        if occ and occ["expiry"] < to_eastern(now_utc()).date().isoformat():
            raise Rejected("%s expired on %s" % (sym, occ["expiry"]))

    acct0 = read_json("account.json")
    if acct0 and acct0.get("halted"):
        raise Rejected(halt_message(acct0["halted"]))

    # session gate first. Options: regular only. Stocks: regular, or pre/post with extended_hours.
    sess = None
    if kind in ("stock", "option"):
        m = market_status()
        rules0 = effective_rules(acct0 or {})
        if kind == "option" and not m["us_open"]:
            raise Rejected("REJECTED: US market is %s; options fill only in the regular session "
                           "(next open %s). Crypto trades 24/7." % (m["session"], m["next_open"]))
        if kind == "stock":
            sess = stock_session(m, rules0)
            if not sess:
                raise Rejected("REJECTED: US market is %s; stocks fill in the regular session%s (next open %s). "
                               "Crypto trades 24/7." % (m["session"], " or pre/post on market days"
                                                        if rules0.get("extended_hours") else "", m["next_open"]))
            if sess == "post" and a.strategy == "day":
                raise Rejected("REJECTED: day trades can't open after the close - use swing")
    ext = sess if sess in ("pre", "post") else None

    try:
        q = get_quote(sym, ext)
    except PaperError as e:
        if kind == "option":
            raise Rejected("REJECTED: no price for option %s (%s); options without a quote are not traded" % (sym, e))
        if ext:
            raise Rejected("REJECTED: no extended-hours price for %s (%s)" % (sym, e))
        raise
    fill, fill_basis = buy_fill(kind, q, sess)
    mult = MULTIPLIER[kind]

    with Lock():
        acct, positions = load_account()
        rules = effective_rules(acct)
        was = acct.get("halted")
        h = check_halt(acct, positions, now_utc(), rules)
        if h:
            if not was:
                write_json("account.json", acct)
            raise Rejected(halt_message(h))
        max_loss = rules["max_loss_pct_per_trade"]
        zerodte = is_zerodte(kind, occ_parse(sym) if kind == "option" else None)
        if zerodte:
            max_loss = ZERODTE_MAX_LOSS_PCT
        if a.stop >= fill:
            raise Rejected("REJECTED: stop %s is not below the fill price %s" % (fmt_px(a.stop), fmt_px(fill)))
        loss_pct = (fill - a.stop) / fill * 100
        floor = fill * (1 - max_loss / 100)
        if loss_pct > max_loss + 1e-7:
            raise Rejected("REJECTED: stop %s is %.2f%% below the fill price %s%s; %s. "
                           "Lowest allowed stop: %s (fill x %.2f)." % (
                               fmt_px(a.stop), loss_pct, fmt_px(fill), " (premium)" if kind == "option" else "",
                               ("the 0DTE rule is max %.0f%% of premium" if zerodte else "the rule is max %.0f%% loss per trade") % max_loss,
                               fmt_px(math.ceil(floor * 1e6) / 1e6), 1 - max_loss / 100))
        if a.target is not None and a.target <= fill:
            raise Rejected("--target %s must be above the fill price %s" % (fmt_px(a.target), fmt_px(fill)))
        ds = day_stats(acct, positions, now_utc(), "regular", rules)
        if ds["new_entries_blocked"]:
            raise Rejected("REJECTED: %s. No new entries today (sells and stops still work)." % ds["block_reason"])
        if sym in positions:
            raise Rejected("already holding %s (%s): close it or modify its stop/target instead of adding" % (
                sym, "short" if is_short(positions[sym]) else "long"))
        if len(positions) >= int(rules["max_open_positions"]):
            raise Rejected("REJECTED: %d open positions already (max %d)" % (len(positions), rules["max_open_positions"]))

        if a.dollars is not None:
            if not (a.dollars > 0):
                raise Rejected("--dollars must be above 0")
            raw = a.dollars / (fill * mult)
            qty = float(math.floor(raw + EPS)) if kind == "option" else floor_dp(raw, 6)
        else:
            qty = a.qty
            if kind == "option":
                if abs(qty - round(qty)) > EPS:
                    raise Rejected("options trade in whole contracts")
                qty = float(round(qty))
            else:
                qty = floor_dp(qty, 6)
        if qty <= 0:
            raise Rejected("REJECTED: %s buys 0 %s at %s%s" % (
                money(a.dollars) if a.dollars is not None else str(a.qty), "contracts" if kind == "option" else "units",
                fmt_px(fill), " x 100" if kind == "option" else ""))

        cost = qty * fill * mult
        equity = equity_of(acct, positions)
        if cost > acct["cash"] + 1e-6:
            raise Rejected("REJECTED: cost %s is more than cash %s (cash only, no margin)" % (money(cost), money(acct["cash"])))
        cap = equity * float(rules["max_position_pct"]) / 100
        if cost > cap + 1e-6:
            raise Rejected("REJECTED: cost %s is over the max position size %s (%s%% of equity %s)" % (
                money(cost), money(cap), rules["max_position_pct"], money(equity)))
        if zerodte:
            used = zerodte_spent_today()
            if used + cost > ZERODTE_DAILY_BUDGET + 1e-6:
                raise Rejected("REJECTED: 0DTE budget: %s already used today, this buy costs %s, daily 0DTE budget is $%.0f" % (
                    money(used), money(cost), ZERODTE_DAILY_BUDGET))

        utc = now_utc()
        acct["cash"] = r6(acct["cash"] - cost)
        pos = {"symbol": sym, "position_side": "long", "side": "long", "type": kind, "qty": qty, "entry": r6(fill), "last": q["price"], "stop": float(a.stop),
               "target": float(a.target) if a.target is not None else None, "strategy": a.strategy,
               "opened": iso_z(utc), "reason": a.reason, "initial_stop": float(a.stop),
               "max_loss_usd": r2((fill - a.stop) * qty * mult)}
        if kind == "option":
            pos["option"] = occ_parse(sym)
        positions[sym] = pos
        write_json("positions.json", positions)
        write_json("account.json", acct)
        rec = {"t": iso_z(utc), "side": "buy", "position_side": "long", "symbol": sym, "type": kind, "qty": qty, "price": r6(fill),
               "strategy": a.strategy, "reason": a.reason, "stop": float(a.stop), "target": pos["target"],
               "fill_basis": fill_basis, "quote": q["price"]}
        if a.quota:
            rec["quota"] = True
            pos["quota"] = True
        append_jsonl("trades.jsonl", rec)
        record_equity(acct, positions, utc)
    txt = ("BOUGHT %s %s @ %s (%s; quote %s) cost %s | stop %s = %.2f%% risk (max loss %s) | target %s | cash left %s" % (
        fmt_qty(qty), sym, fmt_px(fill), fill_basis, fmt_px(q["price"]), money(cost), fmt_px(a.stop), loss_pct,
        money(pos["max_loss_usd"]), fmt_px(a.target) if a.target else "none", money(acct["cash"])))
    return {"ok": True, "trade": rec, "position": pos, "cost": r2(cost), "risk_pct": r2(loss_pct),
            "cash": r2(acct["cash"])}, txt


def cmd_sell(a):
    sym = a.symbol.upper()
    if not (a.reason or "").strip():
        raise Rejected("--reason is required")
    acct, positions = load_account()
    if sym not in positions:
        raise Rejected("no open position in %s" % sym)
    if is_short(positions[sym]):
        raise Rejected("%s is a short position: use cover" % sym)
    kind = positions[sym]["type"]
    sess = None
    if kind == "option":
        m = market_status()
        if not m["us_open"]:
            raise Rejected("REJECTED: US market is %s; options fill only in the regular session (next open %s)"
                           % (m["session"], m["next_open"]))
    elif kind == "stock":
        m = market_status()
        sess = stock_session(m, effective_rules(acct))
        if not sess:
            raise Rejected("REJECTED: US market is %s; stocks cannot fill now (next open %s)"
                           % (m["session"], m["next_open"]))
    ext = sess if sess in ("pre", "post") else None
    try:
        q = get_quote(sym, ext)
    except PaperError as e:
        if ext:
            raise Rejected("REJECTED: no extended-hours price for %s (%s)" % (sym, e))
        raise
    with Lock():
        acct, positions = load_account()
        if sym not in positions:
            raise Rejected("no open position in %s" % sym)
        p = positions[sym]
        qty = p["qty"] if a.qty is None else a.qty
        if kind == "option" and abs(qty - round(qty)) > EPS:
            raise Rejected("options trade in whole contracts")
        if qty <= 0 or qty > p["qty"] + EPS:
            raise Rejected("--qty must be above 0 and at most %s" % fmt_qty(p["qty"]))
        qty = min(qty, p["qty"])
        p["last"] = q["price"]
        utc = now_utc()
        rec = close_position(acct, positions, sym, qty, sell_fill(kind, q["price"], sess), a.reason, utc,
                             dict({"trigger": "manual"}, **({"session": sess} if ext else {})))
        check_halt(acct, positions, utc)
        write_json("positions.json", positions)
        write_json("account.json", acct)
        record_equity(acct, positions, utc)
    txt = "SOLD %s %s @ %s  realized %s (%+.2f%%)  cash %s" % (
        fmt_qty(qty), sym, fmt_px(rec["price"]), money(rec["realized_pnl"]), rec["pnl_pct"], money(acct["cash"]))
    return {"ok": True, "trade": rec, "cash": r2(acct["cash"])}, txt


def cmd_short(a):
    """Short a stock/ETF. Stop REQUIRED, ABOVE the fill, at most 15% above it. 100% cash collateral."""
    sym = a.symbol.upper()
    kind = instrument_type(sym)
    if kind != "stock":
        raise Rejected("REJECTED: only stocks/ETFs can be shorted (%s is a %s)" % (sym, kind))
    if a.stop is None:
        raise Rejected("REJECTED: every short needs --stop ABOVE the entry. Max loss per trade is %.0f%% (rule)."
                       % HARD_MAX_LOSS_PCT)
    if not (a.stop > 0):
        raise Rejected("--stop must be a positive price")
    if (a.dollars is None) == (a.qty is None):
        raise Rejected("give exactly one of --dollars or --qty")
    if not (a.reason or "").strip():
        raise Rejected("--reason is required (quote the /trading-sim verdict numbers)")
    acct0 = read_json("account.json")
    if acct0 and acct0.get("halted"):
        raise Rejected(halt_message(acct0["halted"]))
    m = market_status()
    if not m["us_open"]:
        raise Rejected("REJECTED: US market is %s; shorts open only in the regular session (next open %s)"
                       % (m["session"], m["next_open"]))
    q = get_quote(sym)
    fill = q["price"] * (1 - SLIPPAGE["stock"])      # worse for the short seller
    with Lock():
        acct, positions = load_account()
        rules = effective_rules(acct)
        was = acct.get("halted")
        h = check_halt(acct, positions, now_utc(), rules)
        if h:
            if not was:
                write_json("account.json", acct)
            raise Rejected(halt_message(h))
        max_loss = rules["max_loss_pct_per_trade"]
        if a.stop <= fill:
            raise Rejected("REJECTED: a short's stop %s must be ABOVE the fill price %s" % (fmt_px(a.stop), fmt_px(fill)))
        loss_pct = (a.stop - fill) / fill * 100
        if loss_pct > max_loss + 1e-7:
            ceiling = math.floor(fill * (1 + max_loss / 100) * 1e6) / 1e6
            raise Rejected("REJECTED: stop %s is %.2f%% above the short fill %s; the rule is max %.0f%% loss per trade. "
                           "Highest allowed stop: %s (fill x %.2f)." % (fmt_px(a.stop), loss_pct, fmt_px(fill), max_loss,
                                                                       fmt_px(ceiling), 1 + max_loss / 100))
        if a.target is not None and a.target >= fill:
            raise Rejected("--target %s must be below the short fill %s" % (fmt_px(a.target), fmt_px(fill)))
        ds = day_stats(acct, positions, now_utc(), "regular", rules)
        if ds["new_entries_blocked"]:
            raise Rejected("REJECTED: %s. No new entries today (covers and stops still work)." % ds["block_reason"])
        if sym in positions:
            raise Rejected("already holding %s (%s): can't short a symbol you hold" % (sym, "short" if is_short(positions[sym]) else "long"))
        if len(positions) >= int(rules["max_open_positions"]):
            raise Rejected("REJECTED: %d open positions already (max %d)" % (len(positions), rules["max_open_positions"]))
        shorts = sum(1 for p in positions.values() if is_short(p))
        if shorts >= int(rules["max_short_positions"]):
            raise Rejected("REJECTED: %d short positions already (max %d)" % (shorts, rules["max_short_positions"]))
        qty = floor_dp(a.dollars / fill if a.dollars is not None else a.qty, 6)
        if a.dollars is not None and not (a.dollars > 0):
            raise Rejected("--dollars must be above 0")
        if qty <= 0:
            raise Rejected("REJECTED: that shorts 0 shares at %s" % fmt_px(fill))
        collateral = qty * fill
        equity = equity_of(acct, positions)
        if collateral > acct["cash"] + 1e-6:
            raise Rejected("REJECTED: collateral %s (100%% of the short) is more than cash %s (no margin)" % (
                money(collateral), money(acct["cash"])))
        cap = equity * float(rules["max_short_position_pct"]) / 100
        if collateral > cap + 1e-6:
            raise Rejected("REJECTED: short size %s is over the max short position %s (%s%% of equity %s)" % (
                money(collateral), money(cap), rules["max_short_position_pct"], money(equity)))
        utc = now_utc()
        acct["cash"] = r6(acct["cash"] - collateral)
        pos = {"symbol": sym, "position_side": "short", "side": "short", "type": "stock", "qty": qty, "entry": r6(fill), "last": q["price"],
               "stop": float(a.stop), "target": float(a.target) if a.target is not None else None,
               "strategy": a.strategy, "opened": iso_z(utc), "reason": a.reason, "initial_stop": float(a.stop),
               "collateral": r6(collateral), "max_loss_usd": r2((a.stop - fill) * qty)}
        positions[sym] = pos
        write_json("positions.json", positions)
        write_json("account.json", acct)
        rec = {"t": iso_z(utc), "side": "short", "position_side": "short", "symbol": sym, "type": "stock", "qty": qty,
               "price": r6(fill), "strategy": a.strategy, "reason": a.reason, "stop": float(a.stop),
               "target": pos["target"], "fill_basis": "last-0.05%", "quote": q["price"], "collateral": r2(collateral)}
        if a.quota:
            rec["quota"] = True
            pos["quota"] = True
        append_jsonl("trades.jsonl", rec)
        record_equity(acct, positions, utc)
    txt = ("SHORTED %s %s @ %s (quote %s) collateral %s | stop %s = %.2f%% risk (max loss %s) | target %s | cash left %s" % (
        fmt_qty(qty), sym, fmt_px(fill), fmt_px(q["price"]), money(collateral), fmt_px(a.stop), loss_pct,
        money(pos["max_loss_usd"]), fmt_px(a.target) if a.target else "none", money(acct["cash"])))
    return {"ok": True, "trade": rec, "position": pos, "collateral": r2(collateral), "risk_pct": r2(loss_pct),
            "cash": r2(acct["cash"])}, txt


def cmd_cover(a):
    """Buy back a short. Never blocked by the daily loss limit or the halt."""
    sym = a.symbol.upper()
    if not (a.reason or "").strip():
        raise Rejected("--reason is required")
    acct, positions = load_account()
    if sym not in positions:
        raise Rejected("no open position in %s" % sym)
    if not is_short(positions[sym]):
        raise Rejected("%s is a long position: use sell" % sym)
    m = market_status()
    if not m["us_open"]:
        raise Rejected("REJECTED: US market is %s; covers fill only in the regular session (next open %s). "
                       "monitor still fires the stop." % (m["session"], m["next_open"]))
    q = get_quote(sym)
    with Lock():
        acct, positions = load_account()
        if sym not in positions or not is_short(positions[sym]):
            raise Rejected("no open short in %s" % sym)
        p = positions[sym]
        qty = p["qty"] if a.qty is None else a.qty
        if qty <= 0 or qty > p["qty"] + EPS:
            raise Rejected("--qty must be above 0 and at most %s" % fmt_qty(p["qty"]))
        qty = min(qty, p["qty"])
        p["last"] = q["price"]
        utc = now_utc()
        rec = close_position(acct, positions, sym, qty, exit_fill(p, q["price"]), a.reason, utc, {"trigger": "manual"})
        if sym in positions:
            positions[sym]["collateral"] = r6(positions[sym]["qty"] * positions[sym]["entry"])
        check_halt(acct, positions, utc)
        write_json("positions.json", positions)
        write_json("account.json", acct)
        record_equity(acct, positions, utc)
    txt = "COVERED %s %s @ %s  realized %s (%+.2f%%)  cash %s" % (
        fmt_qty(qty), sym, fmt_px(rec["price"]), money(rec["realized_pnl"]), rec["pnl_pct"], money(acct["cash"]))
    return {"ok": True, "trade": rec, "cash": r2(acct["cash"])}, txt


def cmd_modify(a):
    sym = a.symbol.upper()
    if a.stop is None and a.target is None:
        raise Rejected("give --stop and/or --target")
    with Lock():
        acct, positions = load_account()
        rules = effective_rules(acct)
        if sym not in positions:
            raise Rejected("no open position in %s" % sym)
        p = positions[sym]
        changes = {}
        if a.stop is not None and is_short(p):
            if a.stop > p["stop"] + EPS:
                raise Rejected("REJECTED: short stops only move DOWN (tighten). Current stop %s, asked %s." % (
                    fmt_px(p["stop"]), fmt_px(a.stop)))
            ceiling = p["entry"] * (1 + rules["max_loss_pct_per_trade"] / 100)
            if a.stop > ceiling + EPS:
                raise Rejected("REJECTED: stop %s is above the %.0f%% ceiling %s of entry %s" % (
                    fmt_px(a.stop), rules["max_loss_pct_per_trade"], fmt_px(ceiling), fmt_px(p["entry"])))
            if a.stop <= p["last"]:
                raise Rejected("stop %s is at/below the last price %s: use cover instead" % (fmt_px(a.stop), fmt_px(p["last"])))
            changes["stop"] = (p["stop"], float(a.stop))
            p["stop"] = float(a.stop)
        elif a.stop is not None:
            if a.stop < p["stop"] - EPS:
                raise Rejected("REJECTED: stops only move UP (tighten). Current stop %s, asked %s." % (
                    fmt_px(p["stop"]), fmt_px(a.stop)))
            ml = ZERODTE_MAX_LOSS_PCT if is_zerodte(p.get("type"), p.get("option")) else rules["max_loss_pct_per_trade"]
            floor = p["entry"] * (1 - ml / 100)
            if a.stop < floor - EPS:
                raise Rejected("REJECTED: stop %s is below the %.0f%% floor %s of entry %s" % (
                    fmt_px(a.stop), ml, fmt_px(floor), fmt_px(p["entry"])))
            if a.stop >= p["last"]:
                raise Rejected("stop %s is at/above the last price %s: use sell instead" % (fmt_px(a.stop), fmt_px(p["last"])))
            changes["stop"] = (p["stop"], float(a.stop))
            p["stop"] = float(a.stop)
        if a.target is not None:
            if is_short(p) and a.target >= p["stop"]:
                raise Rejected("a short's target must be below the stop %s" % fmt_px(p["stop"]))
            if not is_short(p) and a.target <= p["stop"]:
                raise Rejected("target must be above the stop %s" % fmt_px(p["stop"]))
            changes["target"] = (p.get("target"), float(a.target))
            p["target"] = float(a.target)
        write_json("positions.json", positions)
    txt = "MODIFIED %s: %s" % (sym, ", ".join("%s %s -> %s" % (k, fmt_px(v[0]) if v[0] else "none", fmt_px(v[1]))
                                              for k, v in changes.items()))
    return {"ok": True, "position": p, "changes": {k: {"from": v[0], "to": v[1]} for k, v in changes.items()}}, txt


def cmd_monitor(a):
    acct, positions = load_account()
    m = market_status()
    utc = now_utc()
    local = to_eastern(utc)
    # fetch prices outside the lock (network can be slow)
    quotes, errors = {}, []
    ext = m["session"] if (m["extended_open"] and effective_rules(acct).get("extended_hours")) else None
    for sym, p in positions.items():
        try:
            quotes[sym] = get_quote(sym, ext if p["type"] == "stock" else None)
        except PaperError as e:
            errors.append(str(e))
        if p["type"] == "option" and p.get("option"):
            u = p["option"]["underlying"]
            if u not in quotes:
                try:
                    quotes[u] = get_quote(u)
                except PaperError:
                    pass
    actions = []
    close_today = m.get("_close_today")
    if close_today is None:
        h = day_hours(local.date())
        if h:
            close_today = eastern_to_utc(datetime.datetime.combine(local.date(), h[2]))
    flatten_at = close_today - datetime.timedelta(minutes=FLATTEN_MINUTES_BEFORE_CLOSE) if close_today else None

    with Lock():
        acct, positions = load_account()
        rules = effective_rules(acct)
        for sym in list(positions.keys()):
            p = positions[sym]
            q = quotes.get(sym)
            kind = p["type"]
            # options held to expiry: settle at intrinsic value after the expiry-day close
            if kind == "option" and p.get("option"):
                o = p["option"]
                exp = datetime.date.fromisoformat(o["expiry"])
                after_close = local.date() > exp or (local.date() == exp and m["session"] in ("post", "closed")
                                                     and local.time() >= datetime.time(13, 0))
                if after_close:
                    uq = quotes.get(o["underlying"])
                    if uq:
                        s = uq["price"]
                        intrinsic = max(0.0, s - o["strike"]) if o["right"] == "call" else max(0.0, o["strike"] - s)
                        basis = "intrinsic (underlying %s)" % fmt_px(s)
                    else:
                        intrinsic = q["price"] if q else 0.0
                        basis = "last (underlying unavailable)"
                    p["last"] = intrinsic
                    rec = close_position(acct, positions, sym, p["qty"], intrinsic, "expired: settled at " + basis,
                                         utc, {"trigger": "expiry"})
                    actions.append({"action": "expire", "symbol": sym, "price": r6(intrinsic),
                                    "realized_pnl": rec["realized_pnl"]})
                    continue
            if not q:
                continue
            p["last"] = q["price"]
            can_fill = kind == "crypto" or m["us_open"] or (kind == "stock" and ext is not None)
            psess = ext if (kind == "stock" and not m["us_open"]) else None
            if not can_fill:
                continue
            last = q["price"]
            short = is_short(p)
            if (last >= p["stop"] - EPS) if short else (last <= p["stop"] + EPS):
                fill = exit_fill(p, last, psess)
                loss_pct = ((fill - p["entry"]) if short else (p["entry"] - fill)) / p["entry"] * 100
                gap = loss_pct > (ZERODTE_MAX_LOSS_PCT if is_zerodte(p.get("type"), p.get("option")) else rules["max_loss_pct_per_trade"]) + 1e-7
                extra = {"trigger": "stop", "stop": p["stop"]}
                if psess:
                    extra["session"] = psess
                if gap:
                    extra["gap"] = True
                rec = close_position(acct, positions, sym, p["qty"], fill,
                                     "stop hit at %s (stop %s)%s" % (fmt_px(last), fmt_px(p["stop"]),
                                                                     " GAP past the 15%% rule" if gap else ""),
                                     utc, extra)
                actions.append({"action": "stop", "symbol": sym, "price": r6(fill), "gap": gap,
                                "realized_pnl": rec["realized_pnl"], "pnl_pct": rec["pnl_pct"]})
                continue
            if p.get("target") and ((last <= p["target"] + EPS) if short else (last >= p["target"] - EPS)):
                fill = exit_fill(p, last, psess)
                rec = close_position(acct, positions, sym, p["qty"], fill,
                                     "target hit at %s (target %s)" % (fmt_px(last), fmt_px(p["target"])),
                                     utc, dict({"trigger": "target", "target": p["target"]},
                                               **({"session": psess} if psess else {})))
                actions.append({"action": "target", "symbol": sym, "price": r6(fill),
                                "realized_pnl": rec["realized_pnl"], "pnl_pct": rec["pnl_pct"]})
                continue
            if p["strategy"] == "day" and m["us_open"]:
                opened_ny = to_eastern(datetime.datetime.fromisoformat(p["opened"].replace("Z", ""))).date()
                if (flatten_at and utc >= flatten_at) or opened_ny < local.date():
                    fill = exit_fill(p, last)
                    rec = close_position(acct, positions, sym, p["qty"], fill,
                                         "day trade flattened before the close (%s ET)" % local.strftime("%H:%M"),
                                         utc, {"trigger": "flatten"})
                    actions.append({"action": "flatten", "symbol": sym, "price": r6(fill),
                                    "realized_pnl": rec["realized_pnl"], "pnl_pct": rec["pnl_pct"]})
        pp_time = _hhmm(rules.get("profit_protect_et"), datetime.time(15, 45))
        today = local.date().isoformat()
        if (trading_day(local.date()) and local.time() >= pp_time and acct.get("profit_protect_date") != today
                and positions):
            ds = day_stats(acct, positions, utc, m["session"], rules)
            if ds["day_pnl"] > 0 and ds["day_pnl_pct"] >= float(rules.get("profit_protect_min_pct", 0.5)):
                raised, skipped = [], []
                for sym, p in positions.items():
                    if p.get("type") == "crypto":
                        continue        # 24/7 market: no end of day to protect
                    if is_short(p):     # shorts: stop moves DOWN to entry when the price is below entry
                        if p["stop"] > p["entry"] and p["last"] < p["entry"]:
                            raised.append({"symbol": sym, "side": "short", "from": p["stop"], "to": p["entry"]})
                            p["stop"] = p["entry"]
                        elif p["stop"] > p["entry"]:
                            skipped.append(sym)
                    elif p["entry"] > p["stop"] and p["last"] > p["entry"]:
                        raised.append({"symbol": sym, "side": "long", "from": p["stop"], "to": p["entry"]})
                        p["stop"] = p["entry"]
                    elif p["entry"] > p["stop"]:
                        skipped.append(sym)   # under water: a breakeven stop would be through the price
                acct["profit_protect_date"] = today
                actions.append({"action": "profit_protect", "day_pnl": ds["day_pnl"], "raised": raised,
                                "skipped_below_entry": skipped})
        was = acct.get("halted")
        h = check_halt(acct, positions, utc, rules)
        if h and not was:
            actions.append({"action": "halt", "equity": h["equity"], "level": h["level"], "reason": h["reason"]})
        acct["last_monitor"] = iso_z(utc)
        write_json("positions.json", positions)
        write_json("account.json", acct)
        pt = record_equity(acct, positions, utc)
    eq = equity_of(acct, positions)
    lines = ["monitor %s NY  market %s  equity %s  cash %s  open %d" % (
        local.strftime("%Y-%m-%d %H:%M"), m["session"], money(eq), money(acct["cash"]), len(positions))]
    for x in actions:
        if x["action"] == "halt":
            lines.append("  HALT " + x["reason"])
            continue
        if x["action"] == "profit_protect":
            lines.append("  PROFIT_PROTECT day P&L %s: stops to breakeven %s" % (
                money(x["day_pnl"]), ", ".join("%s %s->%s" % (r["symbol"], fmt_px(r["from"]), fmt_px(r["to"]))
                                               for r in x["raised"]) or "(none in profit)"))
            continue
        lines.append("  %s %s @ %s  realized %s%s" % (x["action"].upper(), x["symbol"], fmt_px(x["price"]),
                                                     money(x["realized_pnl"]), "  GAP" if x.get("gap") else ""))
    if not actions:
        lines.append("  no actions")
    lines += ["  error: " + e for e in errors]
    return {"ok": True, "actions": actions, "errors": errors, "market": public(m), "equity": r2(eq),
            "cash": r2(acct["cash"]), "open_count": len(positions), "equity_point": pt}, "\n".join(lines)


def _hhmm(text, default):
    try:
        h, m = str(text).split(":")
        return datetime.time(int(h), int(m))
    except (ValueError, TypeError):
        return default


def day_stats(acct, positions, utc, session, rules=None):
    """Today's (New York) quota and P&L. Baseline = last equity point before today
    (prior close); else today's first point; else the start balance."""
    rules = rules or effective_rules(acct)
    local = to_eastern(utc)
    today = local.date()
    market_day = trading_day(today)
    buys = 0
    for r in read_jsonl("trades.jsonl"):
        if r.get("side") not in ("buy", "short"):
            continue
        try:
            t = datetime.datetime.fromisoformat(str(r["t"]).replace("Z", ""))
        except (ValueError, KeyError):
            continue
        if to_eastern(t).date() == today:
            buys += 1
    baseline, first_today = None, None
    for pt in read_jsonl("equity.jsonl"):
        try:
            d = to_eastern(datetime.datetime.fromisoformat(str(pt["t"]).replace("Z", ""))).date()
        except (ValueError, KeyError):
            continue
        if d < today:
            baseline = pt["equity"]
        elif d == today and first_today is None:
            first_today = pt["equity"]
    base = baseline if baseline is not None else (first_today if first_today is not None else acct["start_balance"])
    eq = equity_of(acct, positions)
    day_pnl = eq - base
    day_pct = (day_pnl / base * 100) if base else 0.0
    need = int(rules.get("min_trades_per_day") or 0)
    met = buys >= need
    cutoff = _hhmm(rules.get("quota_cutoff_et"), datetime.time(14, 0))
    due = bool(market_day and session == "regular" and local.time() >= cutoff and not met)
    limit = float(rules.get("daily_loss_limit_pct") or 0)
    loss_blocked = bool(limit and day_pct <= -limit + 1e-9)
    halted = acct.get("halted")
    blocked = bool(halted) or loss_blocked
    if halted:
        reason = halted.get("reason") or "account loss limit - trading halted"
    elif loss_blocked:
        reason = "daily loss limit hit: day P&L %.2f%% <= -%g%%" % (day_pct, limit)
    else:
        reason = None
    return {"date": today.isoformat(), "market_day": market_day, "trades_today": buys, "quota": need,
            "quota_met": met, "quota_due": due, "quota_cutoff_et": rules.get("quota_cutoff_et"),
            "day_pnl": r2(day_pnl), "day_pnl_pct": r2(day_pct), "baseline_equity": r2(base),
            "account_halted": bool(halted), "daily_loss_limit_hit": loss_blocked,
            "new_entries_blocked": blocked, "block_reason": reason}


def status_obj(acct, positions):
    rules = effective_rules(acct)
    rows, unreal = [], 0.0
    for sym, p in positions.items():
        mult = MULTIPLIER[p["type"]]
        u = unrealized_of(p)
        unreal += u
        sh = is_short(p)
        ps = "short" if sh else "long"
        rows.append({"symbol": sym, "position_side": ps, "side": ps, "type": p["type"], "qty": p["qty"],
                     "entry": p["entry"], "last": p["last"],
                     "stop": p["stop"], "target": p.get("target"), "strategy": p["strategy"], "opened": p["opened"],
                     "unrealized_pnl": r2(u), "unrealized_pct": r2(u / (p["entry"] * p["qty"] * mult) * 100),
                     "risk_to_stop_pct": r2(((p["stop"] - p["last"]) if sh else (p["last"] - p["stop"])) / p["last"] * 100)
                     if p["last"] else None,
                     "loss_at_stop_pct": r2(((p["stop"] - p["entry"]) if sh else (p["entry"] - p["stop"])) / p["entry"] * 100),
                     "market_value": r2(position_value(p)), "multiplier": mult})
    eq = equity_of(acct, positions)
    return {"account": {"cash": r2(acct["cash"]), "equity": r2(eq), "start_balance": acct["start_balance"],
                        "realized_pnl": r2(acct.get("realized_pnl", 0.0)), "unrealized_pnl": r2(unreal),
                        "total_pnl": r2(eq - acct["start_balance"]),
                        "total_pnl_pct": r2((eq / acct["start_balance"] - 1) * 100),
                        "created": acct["created"], "last_monitor": acct.get("last_monitor"),
                        "account_loss_pct": r2((acct["start_balance"] - eq) / acct["start_balance"] * 100),
                        "halt_level": r2(halt_level(acct, rules)), "halted": acct.get("halted")},
            "rules": rules, "positions": rows, "open_count": len(rows),
            "short_count": sum(1 for r in rows if r["side"] == "short")}


def cmd_status(a):
    obj, txt = _status(a)
    m = market_status(fetch_yahoo_meta=False)
    with Lock():
        acct, positions = load_account()
        d = day_stats(acct, positions, now_utc(), m["session"])
    obj["day"] = d
    txt += "\nday %s: P&L %s (%+.2f%%)  buys today %d/%d%s%s" % (
        d["date"], money(d["day_pnl"]), d["day_pnl_pct"], d["trades_today"], d["quota"],
        "  QUOTA DUE" if d["quota_due"] else ("  quota met" if d["quota_met"] else ""),
        ("  NEW ENTRIES BLOCKED: " + d["block_reason"]) if d["new_entries_blocked"] else "")
    return obj, txt


def _status(a):
    if a.refresh:
        acct, positions = load_account()
        quotes = {}
        for sym in positions:
            try:
                quotes[sym] = get_quote(sym)["price"]
            except PaperError:
                pass
        with Lock():
            acct, positions = load_account()
            for sym, px in quotes.items():
                if sym in positions:
                    positions[sym]["last"] = px
            write_json("positions.json", positions)
            if not acct.get("halted") and check_halt(acct, positions, now_utc()):
                write_json("account.json", acct)
    else:
        with Lock():
            acct, positions = load_account()
            if not acct.get("halted") and check_halt(acct, positions, now_utc()):
                write_json("account.json", acct)
    s = status_obj(acct, positions)
    ac = s["account"]
    lines = (["HALTED: " + ac["halted"]["reason"]] if ac.get("halted") else []) + ["equity %s  cash %s  P&L %s (%+.2f%%) vs start %s  realized %s  unrealized %s" % (
        money(ac["equity"]), money(ac["cash"]), money(ac["total_pnl"]), ac["total_pnl_pct"], money(ac["start_balance"]),
        money(ac["realized_pnl"]), money(ac["unrealized_pnl"])),
        "rules: max loss %.0f%%/trade (code-enforced), max position %s%% of equity, max %s open, cash only" % (
            s["rules"]["max_loss_pct_per_trade"], s["rules"]["max_position_pct"], s["rules"]["max_open_positions"]),
        "account halt level %s (%g%% below start; now %.2f%% down)" % (
            money(ac["halt_level"]), s["rules"]["max_account_loss_pct"], ac["account_loss_pct"])]
    for r in s["positions"]:
        lines.append("  %-20s %-5s %-6s %-7s qty %s entry %s last %s stop %s target %s  %s (%+.2f%%)  to stop %.2f%%" % (
            r["symbol"], r["side"].upper(), r["type"], r["strategy"], fmt_qty(r["qty"]), fmt_px(r["entry"]), fmt_px(r["last"]),
            fmt_px(r["stop"]), fmt_px(r["target"]) if r["target"] else "none", money(r["unrealized_pnl"]),
            r["unrealized_pct"], r["risk_to_stop_pct"] or 0))
    if not s["positions"]:
        lines.append("  no open positions")
    return dict(s, ok=True), "\n".join(lines)


def cmd_rules(a):
    """Show rules; `--set key=value` is for HUMANS only (agents must never run it).
    Setting max_account_loss_pct clears a halt, then re-checks against the new level."""
    if not a.set:
        with Lock():
            acct, positions = load_account()
        r = effective_rules(acct)
        txt = "\n".join("%s = %s" % kv for kv in sorted(r.items()))
        if acct.get("halted"):
            txt += "\nHALTED: " + acct["halted"]["reason"]
        return {"ok": True, "rules": r, "halted": acct.get("halted"), "halt_level": r2(halt_level(acct, r))}, txt
    changes = {}
    for item in a.set:
        if "=" not in item:
            raise Rejected("--set wants key=value, e.g. max_account_loss_pct=10")
        k, v = item.split("=", 1)
        k = k.strip()
        if k not in SETTABLE_RULES:
            raise Rejected("only these rules can be set: %s (the 15%% per-trade rule is fixed)" % ", ".join(SETTABLE_RULES))
        try:
            num = float(v)
        except ValueError:
            raise Rejected("%s must be a number" % k)
        lo, hi = SETTABLE_RULES[k]
        if not (lo <= num <= hi):
            raise Rejected("%s must be between %g and %g" % (k, lo, hi))
        changes[k] = int(num) if num == int(num) else num
    with Lock():
        acct, positions = load_account()
        old = acct.get("halted")
        acct.setdefault("rules", dict(DEFAULT_RULES)).update(changes)
        acct.pop("halted", None)
        utc = now_utc()
        h = check_halt(acct, positions, utc)
        acct.setdefault("rule_changes", []).append({"t": iso_z(utc), "set": changes, "cleared_halt": bool(old)})
        write_json("account.json", acct)
    txt = "rules set: %s%s" % (", ".join("%s=%s" % kv for kv in changes.items()),
                               ("; previous halt cleared" if old else ""))
    if h:
        txt += "\nSTILL HALTED: " + h["reason"]
    return {"ok": True, "rules": effective_rules(acct), "cleared_halt": bool(old), "halted": h}, txt


def cmd_trades(a):
    with Lock():
        load_account()
        rows = read_jsonl("trades.jsonl")
    rows = rows[-a.limit:] if a.limit else rows
    lines = ["%s %-4s %-20s %s @ %s %s %s" % (r["t"], r["side"], r["symbol"], fmt_qty(r["qty"]), fmt_px(r["price"]),
                                             ("pnl %s" % money(r["realized_pnl"])) if "realized_pnl" in r else "",
                                             "GAP" if r.get("gap") else "") for r in rows]
    return {"ok": True, "trades": rows}, "\n".join(lines) or "no trades yet"


# ---------------------------------------------------------------- formatting / CLI

def money(x):
    if x is None:
        return "-"
    return ("-$%.2f" % -x) if x < 0 else ("$%.2f" % x)


def fmt_px(x):
    if x is None:
        return "-"
    return ("%.2f" % x) if abs(x) >= 1 else ("%.6f" % x).rstrip("0").rstrip(".")


def fmt_qty(x):
    return ("%d" % x) if abs(x - round(x)) < EPS else ("%.6f" % x).rstrip("0")


def build_parser():
    ap = argparse.ArgumentParser(prog="paper.py", description="Paper broker. Max loss 15%% per trade, enforced in code.")
    sub = ap.add_subparsers(dest="cmd", required=True)

    def add(name, **kw):
        p = sub.add_parser(name, **kw)
        p.add_argument("--json", action="store_true", help="one JSON object on stdout")
        return p

    p = add("init", help="create the account")
    p.add_argument("--balance", type=float, default=500.0)
    p.add_argument("--force", action="store_true", help="archive the old account and start over")
    add("market", help="US session + crypto")
    p = add("quote", help="last prices")
    p.add_argument("symbols", nargs="+")
    p = add("buy", help="market buy with a mandatory stop")
    p.add_argument("symbol")
    p.add_argument("--dollars", type=float)
    p.add_argument("--qty", type=float)
    p.add_argument("--stop", type=float, help="REQUIRED, at most 15%% below the fill")
    p.add_argument("--target", type=float)
    p.add_argument("--strategy", required=True, choices=("day", "swing", "options", "crypto"))
    p.add_argument("--reason", required=True)
    p.add_argument("--type", choices=("stock", "crypto", "option"), help="override the auto-detected type")
    p.add_argument("--quota", action="store_true", help="this is today's quota trade (same hard rules)")
    p = add("sell", help="market sell")
    p.add_argument("symbol")
    p.add_argument("--qty", type=float)
    p.add_argument("--reason", required=True)
    p = add("short", help="short a stock/ETF (stop REQUIRED above the fill, regular session, cash collateral)")
    p.add_argument("symbol")
    p.add_argument("--dollars", type=float)
    p.add_argument("--qty", type=float)
    p.add_argument("--stop", type=float, help="REQUIRED, above the fill, at most 15%% above it")
    p.add_argument("--target", type=float)
    p.add_argument("--strategy", required=True, choices=("day", "swing"))
    p.add_argument("--reason", required=True)
    p.add_argument("--quota", action="store_true", help="this is today's quota trade (same hard rules)")
    p = add("cover", help="buy back a short")
    p.add_argument("symbol")
    p.add_argument("--qty", type=float)
    p.add_argument("--reason", required=True)
    p = add("modify", help="tighten a stop / move the target")
    p.add_argument("symbol")
    p.add_argument("--stop", type=float)
    p.add_argument("--target", type=float)
    add("monitor", help="fill stops/targets, flatten day trades, record equity")
    p = add("status", help="account and positions")
    p.add_argument("--refresh", action="store_true", help="fetch fresh prices first")
    p = add("rules", help="show rules (--set is for humans only)")
    p.add_argument("--set", action="append", metavar="KEY=VALUE", help="human-only: max_account_loss_pct=N (1-50), max_open_positions=N (1-10)")
    p = add("trades", help="trade log")
    p.add_argument("--limit", type=int, default=50)
    return ap


COMMANDS = {"init": cmd_init, "market": cmd_market, "quote": cmd_quote, "buy": cmd_buy, "sell": cmd_sell,
            "modify": cmd_modify, "monitor": cmd_monitor, "status": cmd_status, "trades": cmd_trades,
            "rules": cmd_rules, "short": cmd_short, "cover": cmd_cover}
READONLY_BLOCKED = {"init", "buy", "sell", "modify", "monitor", "short", "cover"}


def main(argv=None):
    ap = build_parser()
    argv = list(sys.argv[1:] if argv is None else argv)
    want_json = "--json" in argv
    try:
        a = ap.parse_args(argv)
    except SystemExit as e:
        if e.code not in (0, None) and want_json:
            print(json.dumps({"ok": False, "rejected": True, "error": "invalid arguments (see --help)"}))
        return 2 if e.code not in (0, None) else 0
    try:
        # the dashboard sets this for runs that must never trade (study sessions, chart analysis)
        if os.environ.get("TRADER_PAPER_READONLY") and (a.cmd in READONLY_BLOCKED or (a.cmd == "rules" and getattr(a, "set", None))):
            raise Rejected("read-only session: paper.py %s is not allowed here (this run never trades)" % a.cmd)
        obj, txt = COMMANDS[a.cmd](a)
        print(json.dumps(obj, default=str) if a.json else txt)
        return 0
    except Rejected as e:
        if a.json:
            print(json.dumps({"ok": False, "rejected": True, "error": str(e)}))
        else:
            print(str(e), file=sys.stderr)
        return 2
    except (PaperError, OSError, ValueError, KeyError) as e:
        msg = "%s: %s" % (type(e).__name__, e) if not isinstance(e, PaperError) else str(e)
        if a.json:
            print(json.dumps({"ok": False, "error": msg}))
        else:
            print("error: " + msg, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
