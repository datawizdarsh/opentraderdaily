"""Paper ledger for Phil (Polymarket): storage, hard caps, fills, settlement, scoring.

PAPER ONLY. Adapted from core/ledger.py and core/resolve.py in
https://github.com/bennyjo/phil (Apache-2.0); see NOTICE. Kept from upstream:
the honest fill (walk the ask book cheapest-first, pay each level's taker fee,
no partial fills, respect min_order_size, entry price bounds), the settlement
rules (decisive price >= 0.99 wins; a 50/50 resolution pays $0.50 a share after
a 48 h grace), and Brier scoring of own probability vs the market's. Changed:
caps are constants in this file (no agent-editable JSON), a Windows-safe O_EXCL
lock replaces fcntl, a per-share slippage is added, every bet needs an edge of
at least MIN_EDGE, and there is no network code here at all (phil_pm.py
fetches through the read-only pmapi.py and passes plain dicts in).

There is no wallet, key, signer or order endpoint anywhere in this skill.
"""
import datetime as dt
import json
import os
import re
import sys
import time
import uuid

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pmapi  # noqa: E402

# ---------------------------------------------------------------- hard caps
# Protected: change only with a human's typed confirmation (AGENTS.md rule 4).
DEFAULT_BALANCE = 500.0
HALT_FRACTION = 0.90          # no new bets once equity <= 90% of start ($450 on $500)
MAX_STAKE_FRACTION = 0.15     # one bet risks at most 15% of the bankroll
MAX_OPEN_BETS = 10
MIN_EDGE = 0.03               # prob - all-in cost per share
MIN_STAKE_USD = 1.0
MIN_ENTRY_PRICE = 0.02
MAX_ENTRY_PRICE = 0.95
SLIPPAGE_PER_SHARE = 0.005    # added to every ask level: latency of a slow agent
MIN_MINUTES_TO_CLOSE = 20
GOAL_PCT = 20.0               # weekly mission: +20% (same as the main account)
VOID_GRACE_HOURS = 48
VOID_PAYOUT_PER_SHARE = 0.50
BANNED_QUESTION_PATTERNS = [  # ultra-short "Up or Down" coin-flip markets (from Phil)
    r"Up or Down - .*[0-9]:[0-9]{2}[AP]M-[0-9]",
    r"Up or Down.*ET$",
    r"Up or Down on [A-Z][a-z]+ [0-9]",
]


class Rejected(Exception):
    """A bet the caps or the book refuse. Nothing is written."""


class LedgerError(Exception):
    pass


# ---------------------------------------------------------------- paths / time

def data_dir():
    d = os.environ.get("TRADER_PHIL_PM_DIR")
    if d:
        return os.path.abspath(d)
    here = os.path.abspath(__file__)
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(here))))
    return os.path.join(root, "trader", "phil-pm")


def path(name):
    return os.path.join(data_dir(), name)


def now_utc():
    """Aware UTC now. TRADER_PHIL_PM_NOW (ISO, e.g. 2026-11-30T12:00:00Z) pins it."""
    text = os.environ.get("TRADER_PHIL_PM_NOW")
    if text:
        t = parse_ts(text)
        if t is None:
            raise LedgerError("bad TRADER_PHIL_PM_NOW %r" % text)
        return t
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0)


def iso_z(t):
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_ts(value):
    """Gamma timestamps ('2026-09-21 06:12:04+00', ISO with Z/offset, date-only)
    -> aware UTC datetime, or None."""
    if not value or not isinstance(value, str):
        return None
    s = value.strip().replace(" ", "T").replace("Z", "+00:00")
    if s[-3:] in ("+00", "-00"):
        s += ":00"
    try:
        t = dt.datetime.fromisoformat(s)
    except ValueError:
        return None
    if t.tzinfo is None:
        t = t.replace(tzinfo=dt.timezone.utc)
    return t.astimezone(dt.timezone.utc)


def r2(x):
    return round(float(x) + 0.0, 2)


# ---------------------------------------------------------------- storage

class Lock:
    """Cross-process lock file (O_EXCL), Windows-safe (no fcntl). Stale after 120 s."""

    STALE_S = 120

    def __init__(self, timeout=30.0):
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
                    if time.time() - os.path.getmtime(self.p) > self.STALE_S:
                        os.remove(self.p)
                        continue
                except OSError:
                    pass
                if time.time() > deadline:
                    raise LedgerError("phil-pm ledger is locked (%s); another phil_pm.py is running" % self.p)
                time.sleep(0.05)
            except PermissionError:
                if time.time() > deadline:
                    raise LedgerError("cannot create lock %s" % self.p)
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


def _write_text(name, text):
    p = path(name)
    tmp = "%s.%d.tmp" % (p, os.getpid())
    with open(tmp, "w", encoding="utf-8") as fh:
        fh.write(text)
        fh.flush()
        os.fsync(fh.fileno())
    _replace(tmp, p)


def account_exists():
    return os.path.exists(path("account.json"))


def load_account():
    p = path("account.json")
    if not os.path.exists(p):
        raise LedgerError("no Phil paper account at %s; run: phil_pm.py init --balance 500" % data_dir())
    with open(p, encoding="utf-8") as fh:
        return json.load(fh)


def create_account(balance):
    """init: refuses to overwrite. Returns the account dict."""
    balance = float(balance)
    if not 1.0 <= balance <= 100000.0:
        raise LedgerError("balance must be between 1 and 100000")
    os.makedirs(data_dir(), exist_ok=True)
    with Lock():
        if account_exists() or os.path.exists(path("bets.jsonl")):
            raise LedgerError("account already exists at %s; refusing to overwrite" % data_dir())
        acct = {"version": 1, "kind": "phil-polymarket-paper", "paper_only": True,
                "start_balance": r2(balance), "created": iso_z(now_utc())}
        _write_text("account.json", json.dumps(acct, indent=2))
        _write_text("bets.jsonl", "")
    return acct


def read_bets():
    p = path("bets.jsonl")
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
                    pass    # torn last line from a crash
    return out


def write_bets(rows):
    _write_text("bets.jsonl", "".join(json.dumps(r) + "\n" for r in rows))


def append_bet(row):
    with open(path("bets.jsonl"), "a", encoding="utf-8") as fh:
        fh.write(json.dumps(row) + "\n")
        fh.flush()
        os.fsync(fh.fileno())


# ---------------------------------------------------------------- money

def cash(acct, bets):
    c = float(acct["start_balance"])
    for b in bets:
        c -= b["stake_usd"]
        if b["status"] in ("won", "void"):
            c += b.get("payout_usd", 0.0)
    return c


def book_equity(acct, bets):
    """Start + realized P&L (= cash + cost of open bets)."""
    return float(acct["start_balance"]) + sum(b.get("pnl_usd", 0.0) for b in bets if b["status"] != "open")


def halt_level(acct):
    return r2(float(acct["start_balance"]) * HALT_FRACTION)


def marked_value(bet, mark_price):
    """Liquidation-ish value of an open bet at a displayed price; cost basis when unknown."""
    if mark_price is None:
        return bet["stake_usd"]
    return bet["shares"] * float(mark_price)


def equity(acct, bets, marks=None):
    """cash + open bets marked at marks[bet_id] (cost basis when missing)."""
    marks = marks or {}
    return cash(acct, bets) + sum(marked_value(b, marks.get(b["id"])) for b in bets if b["status"] == "open")


def max_stake_now(acct, bets, marks=None):
    base = min(book_equity(acct, bets), equity(acct, bets, marks))
    return max(0.0, min(MAX_STAKE_FRACTION * base, cash(acct, bets)))


# ---------------------------------------------------------------- market checks

def side_outcome(market, side):
    """YES/NO -> the market's exact outcome name ('Yes'/'No'). Rejects non Yes/No markets."""
    outs = pmapi.outcomes(market) or []
    norm = [o.strip().lower() for o in outs]
    if sorted(norm) != ["no", "yes"]:
        raise Rejected("not a Yes/No market (outcomes %r)" % (outs,))
    want = side.strip().lower()
    if want not in ("yes", "no"):
        raise Rejected("side must be YES or NO")
    return outs[norm.index(want)]


def banned(question):
    return any(re.search(p, question or "") for p in BANNED_QUESTION_PATTERNS)


def check_market_open(market, now):
    if market.get("closed"):
        raise Rejected("market is closed")
    if market.get("active") is False or market.get("archived"):
        raise Rejected("market is not active")
    if market.get("acceptingOrders") is False or market.get("enableOrderBook") is False:
        raise Rejected("market is not accepting orders")
    end = parse_ts(market.get("endDate"))
    if end is None:
        raise Rejected("market has no end date")
    if end - now < dt.timedelta(minutes=MIN_MINUTES_TO_CLOSE):
        raise Rejected("market ends in under %d minutes (end %s)" % (MIN_MINUTES_TO_CLOSE, iso_z(end)))
    if banned(market.get("question")):
        raise Rejected("banned market type (short-term Up or Down)")


# ---------------------------------------------------------------- fills

def walk_asks(market, asks, stake, slippage=SLIPPAGE_PER_SHARE):
    """Spend stake on ask levels (price, size) cheapest first, each at its own
    price + slippage + taker fee. Returns (shares, fee_usd, unfilled_usd)."""
    shares = fee_usd = 0.0
    for price, size in asks:
        fill_px = min(price + slippage, 0.999)
        fee = pmapi.taker_fee_per_share(market, fill_px)
        per = fill_px + fee
        wanted = stake / per
        if wanted <= size:
            return shares + wanted, fee_usd + wanted * fee, 0.0
        shares += size
        fee_usd += size * fee
        stake -= size * per
    return shares, fee_usd, stake


def simulate_fill(market, quote, stake):
    """Fill `stake` dollars against a book_quote dict. Raises Rejected."""
    ask = quote.get("ask")
    if ask is None:
        raise Rejected("no asks in the book (cannot fill)")
    if not MIN_ENTRY_PRICE <= ask <= MAX_ENTRY_PRICE:
        raise Rejected("best ask %.3f outside allowed %.2f-%.2f" % (ask, MIN_ENTRY_PRICE, MAX_ENTRY_PRICE))
    levels = [lvl for lvl in quote.get("asks", []) if lvl[0] <= MAX_ENTRY_PRICE]
    try:
        shares, fee_usd, unfilled = walk_asks(market, levels, stake)
    except ValueError as err:
        raise Rejected("cannot price the taker fee (%s)" % err)
    if round(unfilled, 6) > 0:
        raise Rejected("book within %.2f fills only $%.2f of $%.2f; no partial fills"
                       % (MAX_ENTRY_PRICE, stake - unfilled, stake))
    if shares <= 0:
        raise Rejected("zero shares")
    mos = quote.get("min_order_size")
    if mos and shares < mos:
        raise Rejected("%.2f shares is below the book's min_order_size %g" % (shares, mos))
    return {"shares": shares, "fee_usd": fee_usd,
            "avg_price": (stake - fee_usd) / shares,     # incl. slippage, excl. fee
            "cost_per_share": stake / shares,            # all-in
            "top_ask": ask, "best_bid": quote.get("bid")}


# ---------------------------------------------------------------- place

def build_bet(acct, bets, market, side, quote, stake, prob, reason, now, marks=None):
    """Validate every hard cap and return the new bet row (not yet written)."""
    stake = r2(stake)
    if not isinstance(reason, str) or not reason.strip():
        raise Rejected("--reason is required")
    if prob is None or not 0.0 < float(prob) < 1.0:
        raise Rejected("--prob must be strictly between 0 and 1")
    prob = float(prob)
    open_bets = [b for b in bets if b["status"] == "open"]
    eq = equity(acct, bets, marks)
    floor = halt_level(acct)
    if min(book_equity(acct, bets), eq) <= floor:
        raise Rejected("HALTED: equity $%.2f <= $%.2f halt level; no new bets"
                       % (min(book_equity(acct, bets), eq), floor))
    if len(open_bets) >= MAX_OPEN_BETS:
        raise Rejected("max open bets (%d) reached" % MAX_OPEN_BETS)
    if stake < MIN_STAKE_USD:
        raise Rejected("stake must be at least $%.2f" % MIN_STAKE_USD)
    cap = max_stake_now(acct, bets, marks)
    if stake > cap + 1e-9:
        raise Rejected("stake $%.2f > max $%.2f (%.0f%% of bankroll, limited by cash)"
                       % (stake, cap, MAX_STAKE_FRACTION * 100))
    mid = str(market.get("id"))
    if any(str(b["market_id"]) == mid for b in open_bets):
        raise Rejected("already have an open bet on market %s" % mid)
    check_market_open(market, now)
    outcome = side_outcome(market, side)
    tokens = pmapi.market_tokens(market)
    if not tokens or outcome not in tokens:
        raise Rejected("no usable CLOB token for %s (version %r)" % (outcome, pmapi.market_version(market)))
    fill = simulate_fill(market, quote, stake)
    edge = prob - fill["cost_per_share"]
    if edge < MIN_EDGE:
        raise Rejected("edge %.3f < %.2f (prob %.3f vs all-in cost %.3f/share); not placed"
                       % (edge, MIN_EDGE, prob, fill["cost_per_share"]))
    return {
        "id": uuid.uuid4().hex[:12],
        "ts": iso_z(now),
        "paper": True,
        "market_id": mid,
        "question": market.get("question"),
        "slug": market.get("slug"),
        "end_date": iso_z(parse_ts(market.get("endDate"))),
        "side": side.strip().upper(),
        "outcome": outcome,
        "token_id": tokens[outcome],
        "stake_usd": stake,
        "shares": round(fill["shares"], 4),
        "avg_price": round(fill["avg_price"], 4),
        "cost_per_share": round(fill["cost_per_share"], 4),
        "top_ask": fill["top_ask"],
        "best_bid": fill["best_bid"],
        "slippage_per_share": SLIPPAGE_PER_SHARE,
        "fee_usd": round(fill["fee_usd"], 4),
        "prob": round(prob, 4),
        "edge": round(edge, 4),
        "reason": reason.strip()[:500],
        "status": "open",
    }


# ---------------------------------------------------------------- settle

def settle_against_market(b, market, now):
    """Settle one open bet against a fetched Gamma market. True if settled.
    won: payout = shares x $1. lost: payout 0. void (50/50, after 48 h grace):
    shares x $0.50, or the stake back when the market carries no prices."""
    if b["status"] != "open" or not market.get("closed"):
        return False
    outs = pmapi.outcomes(market) or []
    prices = pmapi.outcome_prices(market)
    decisive = {o: p for o, p in zip(outs, prices) if p >= 0.99}
    close_ts = parse_ts(market.get("closedTime")) or parse_ts(market.get("umaEndDate")) or now
    if decisive:
        won = b["outcome"] in decisive
        b["status"] = "won" if won else "lost"
        b["payout_usd"] = round(b["shares"] * 1.0, 4) if won else 0.0
        b["pnl_usd"] = round(b["payout_usd"] - b["stake_usd"], 4)
        b["outcome_won"] = max(zip(prices, outs))[1]
        b["settled_ts"] = iso_z(close_ts)
        y = 1.0 if won else 0.0
        b["brier"] = round((b["prob"] - y) ** 2, 6)
        b["market_brier"] = round((b["top_ask"] - y) ** 2, 6)
        return True
    split = bool(prices) and all(p == VOID_PAYOUT_PER_SHARE for p in prices)
    if prices and not split:
        return False        # closed but not yet decided: wait
    end = parse_ts(b.get("end_date")) or now
    if now - end > dt.timedelta(hours=VOID_GRACE_HOURS):
        b["status"] = "void"
        b["payout_usd"] = round(b["shares"] * VOID_PAYOUT_PER_SHARE, 4) if split else b["stake_usd"]
        b["pnl_usd"] = round(b["payout_usd"] - b["stake_usd"], 4)
        b["outcome_won"] = "50/50" if split else None
        b["settled_ts"] = iso_z(end + dt.timedelta(hours=VOID_GRACE_HOURS))
        return True
    return False


# ---------------------------------------------------------------- scoring

def scoring(bets):
    """Brier and calibration over settled won/lost bets (void excluded).
    brier: mean (prob - outcome)^2, lower is better (0.25 = coin flip).
    market_brier: same using the top ask paid (the market's price at entry).
    skill: market_brier - brier (> 0 means Phil beat the market)."""
    rows = [b for b in bets if b["status"] in ("won", "lost")]
    n = len(rows)
    if not n:
        return {"n": 0, "brier": None, "market_brier": None, "skill": None,
                "mean_prob": None, "hit_rate": None, "calibration": []}
    ys = [1.0 if b["status"] == "won" else 0.0 for b in rows]
    brier = sum((b["prob"] - y) ** 2 for b, y in zip(rows, ys)) / n
    mbrier = sum((b["top_ask"] - y) ** 2 for b, y in zip(rows, ys)) / n
    buckets = []
    for i in range(10):
        sel = [(b, y) for b, y in zip(rows, ys) if min(int(b["prob"] * 10 + 1e-9), 9) == i]
        if sel:
            buckets.append({"bucket": "%.1f-%.1f" % (i / 10, (i + 1) / 10), "n": len(sel),
                            "mean_prob": round(sum(b["prob"] for b, _ in sel) / len(sel), 4),
                            "hit_rate": round(sum(y for _, y in sel) / len(sel), 4)})
    return {"n": n, "brier": round(brier, 4), "market_brier": round(mbrier, 4),
            "skill": round(mbrier - brier, 4),
            "mean_prob": round(sum(b["prob"] for b in rows) / n, 4),
            "hit_rate": round(sum(ys) / n, 4), "calibration": buckets}


def status_obj(acct, bets, marks=None, mark_sources=None):
    marks = marks or {}
    mark_sources = mark_sources or {}
    open_bets = [b for b in bets if b["status"] == "open"]
    settled = [b for b in bets if b["status"] != "open"]
    c = cash(acct, bets)
    eq = equity(acct, bets, marks)
    beq = book_equity(acct, bets)
    start = float(acct["start_balance"])
    floor = halt_level(acct)
    goal = start * (1 + GOAL_PCT / 100.0)
    realized = sum(b.get("pnl_usd", 0.0) for b in settled)
    opens = []
    for b in open_bets:
        mk = marks.get(b["id"])
        val = marked_value(b, mk)
        opens.append({"id": b["id"], "market_id": b["market_id"], "question": b["question"],
                      "side": b["side"], "stake_usd": b["stake_usd"], "shares": b["shares"],
                      "cost_per_share": b["cost_per_share"], "prob": b["prob"], "edge": b["edge"],
                      "end_date": b["end_date"], "mark": mk,
                      "mark_source": mark_sources.get(b["id"], "cost" if mk is None else "gamma"),
                      "value_usd": r2(val), "unrealized_pnl_usd": r2(val - b["stake_usd"])})
    return {
        "paper": True,
        "as_of": iso_z(now_utc()),
        "start_balance": r2(start),
        "cash": r2(c),
        "equity": r2(eq),
        "book_equity": r2(beq),
        "open_value": r2(eq - c),
        "realized_pnl": r2(realized),
        "unrealized_pnl": r2(eq - beq),
        "total_pnl": r2(eq - start),
        "total_pnl_pct": round((eq - start) / start * 100, 2),
        "halt_at": floor,
        "halted": min(eq, beq) <= floor,
        "goal": {"pct": GOAL_PCT, "target_equity": r2(goal),
                 "progress_pct": round((eq - start) / (goal - start) * 100, 1) if goal > start else None},
        "caps": {"max_stake_fraction": MAX_STAKE_FRACTION, "max_stake_now": r2(max_stake_now(acct, bets, marks)),
                 "max_open_bets": MAX_OPEN_BETS, "min_edge": MIN_EDGE, "slippage_per_share": SLIPPAGE_PER_SHARE},
        "counts": {"open": len(open_bets), "settled": len(settled),
                   "won": sum(1 for b in settled if b["status"] == "won"),
                   "lost": sum(1 for b in settled if b["status"] == "lost"),
                   "void": sum(1 for b in settled if b["status"] == "void")},
        "open": opens,
        "score": scoring(bets),
    }
