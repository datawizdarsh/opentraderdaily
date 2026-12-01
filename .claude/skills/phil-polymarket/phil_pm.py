#!/usr/bin/env python3
"""Phil (Polymarket) PAPER betting engine for OpenTraderDaily. Stdlib only.

PAPER ONLY: bets are simulated against live public Polymarket prices. There is
no wallet, key, signer, order endpoint, subprocess or git call in this skill;
the only network traffic is read-only HTTP GET to gamma-api.polymarket.com and
clob.polymarket.com (pmapi.py). Derived from https://github.com/bennyjo/phil
(Apache-2.0), modified; see NOTICE and LICENSE-phil.

Commands (every command takes --json):
  init --balance 500                         create the paper account (refuses to overwrite)
  markets [--limit 20] [--query TEXT] [--max-days D]   open Yes/No markets by 24h volume
  quote MARKET_ID [--stake 25]               book for YES and NO + simulated fill and min prob
  place MARKET_ID YES|NO --stake USD --prob P --reason "..."
  settle                                     settle closed markets, credit payouts
  status [--no-mark]                         bankroll, equity (marked), open bets, P&L, Brier
  bets [--limit 50] [--status open|settled|all]

Env: TRADER_PHIL_PM_DIR  data folder (default <project>/trader/phil-pm)
     TRADER_PHIL_PM_NOW   pin the clock (tests)
Exit codes: 0 ok, 2 rejected bet, 1 error.
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ledger  # noqa: E402
import pmapi  # noqa: E402
from ledger import Rejected, LedgerError, r2  # noqa: E402


def out(obj, as_json, text=None):
    if as_json:
        print(json.dumps(obj, indent=2, ensure_ascii=True))
    else:
        print(text if text is not None else json.dumps(obj, indent=2, ensure_ascii=True))


# ---------------------------------------------------------------- network helpers (read-only)

def mark_open_bets(bets):
    """{bet_id: displayed price of the held outcome} from Gamma outcomePrices,
    plus {bet_id: source}. A failed fetch leaves the bet at cost basis."""
    marks, sources, cache = {}, {}, {}
    for b in bets:
        if b["status"] != "open":
            continue
        mid = b["market_id"]
        if mid not in cache:
            try:
                cache[mid] = pmapi.gamma_market(mid)
            except pmapi.ApiError:
                cache[mid] = None
        m = cache[mid]
        if not m:
            sources[b["id"]] = "cost"
            continue
        outs, prices = pmapi.outcomes(m) or [], pmapi.outcome_prices(m)
        if b["outcome"] in outs and len(prices) == len(outs):
            marks[b["id"]] = prices[outs.index(b["outcome"])]
            sources[b["id"]] = "gamma"
        else:
            sources[b["id"]] = "cost"
    return marks, sources


def market_row(m, now):
    outs, prices = pmapi.outcomes(m) or [], pmapi.outcome_prices(m)
    px = dict(zip([o.lower() for o in outs], prices))
    end = ledger.parse_ts(m.get("endDate"))
    return {
        "id": str(m.get("id")),
        "question": m.get("question"),
        "slug": m.get("slug"),
        "yes_price": px.get("yes"),
        "no_price": px.get("no"),
        "best_bid": m.get("bestBid"),
        "best_ask": m.get("bestAsk"),
        "spread": m.get("spread"),
        "volume": r2(pmapi._float(m.get("volume")) or 0),
        "volume_24h": r2(pmapi._float(m.get("volume24hr")) or 0),
        "liquidity": r2(pmapi._float(m.get("liquidity")) or 0),
        "end_date": ledger.iso_z(end) if end else None,
        "hours_to_close": round((end - now).total_seconds() / 3600, 1) if end else None,
        "fees_enabled": bool(m.get("feesEnabled")),
        "neg_risk": bool(m.get("negRisk")),
    }


def eligible(m, now, query=None, max_days=None):
    try:
        ledger.check_market_open(m, now)
        ledger.side_outcome(m, "YES")
    except Rejected:
        return False
    if not pmapi.market_tokens(m):
        return False
    if query and query.lower() not in (m.get("question") or "").lower():
        return False
    if max_days is not None:
        end = ledger.parse_ts(m.get("endDate"))
        if end is None or (end - now).total_seconds() > max_days * 86400:
            return False
    return True


# ---------------------------------------------------------------- commands

def cmd_init(a):
    acct = ledger.create_account(a.balance)
    out({"ok": True, "account": acct, "data_dir": ledger.data_dir()}, a.json,
        "Phil paper account created: $%.2f at %s" % (acct["start_balance"], ledger.data_dir()))


def cmd_markets(a):
    now = ledger.now_utc()
    limit = max(1, min(int(a.limit), 100))
    fetch = 500 if (a.query or a.max_days is not None) else min(max(limit * 4, 50), 500)
    raw = pmapi.gamma_markets(closed="false", active="true", limit=fetch,
                              order="volume24hr", ascending="false")
    rows = [market_row(m, now) for m in raw if isinstance(m, dict) and eligible(m, now, a.query, a.max_days)]
    rows.sort(key=lambda r: r["volume_24h"], reverse=True)
    rows = rows[:limit]
    if a.json:
        out({"ok": True, "count": len(rows), "markets": rows}, True)
        return
    for r in rows:
        print("%-9s YES %-6s NO %-6s vol24h $%-12s closes %s (%sh)  %s" % (
            r["id"], r["yes_price"], r["no_price"], "{:,.0f}".format(r["volume_24h"]),
            r["end_date"], r["hours_to_close"], (r["question"] or "")[:90]))
    if not rows:
        print("no eligible open markets")


def cmd_quote(a):
    now = ledger.now_utc()
    m = pmapi.gamma_market(a.market_id)
    tokens = pmapi.market_tokens(m) or {}
    res = {"ok": True, "market": market_row(m, now), "stake_preview": a.stake, "sides": {}}
    try:
        ledger.check_market_open(m, now)
        res["bettable"], res["why_not"] = True, None
    except Rejected as e:
        res["bettable"], res["why_not"] = False, str(e)
    for side in ("YES", "NO"):
        try:
            outcome = ledger.side_outcome(m, side)
        except Rejected as e:
            res["bettable"], res["why_not"] = False, str(e)
            break
        q = pmapi.book_quote(tokens[outcome]) if outcome in tokens else {"bid": None, "ask": None, "asks": []}
        info = {"outcome": outcome, "bid": q["bid"], "ask": q["ask"],
                "min_order_size": q.get("min_order_size"), "fill": None, "min_prob_to_bet": None}
        try:
            f = ledger.simulate_fill(m, q, a.stake)
            info["fill"] = {"shares": round(f["shares"], 4), "cost_per_share": round(f["cost_per_share"], 4),
                            "fee_usd": round(f["fee_usd"], 4)}
            info["min_prob_to_bet"] = round(f["cost_per_share"] + ledger.MIN_EDGE, 4)
        except Rejected as e:
            info["fill_error"] = str(e)
        res["sides"][side] = info
    if ledger.account_exists():
        acct, bets = ledger.load_account(), ledger.read_bets()
        res["max_stake_now"] = r2(ledger.max_stake_now(acct, bets))
    if a.json:
        out(res, True)
        return
    mk = res["market"]
    print("%s  %s\ncloses %s  vol24h $%s  bettable=%s%s" % (
        mk["id"], mk["question"], mk["end_date"], mk["volume_24h"], res["bettable"],
        "" if res["bettable"] else " (%s)" % res["why_not"]))
    for side, s in res["sides"].items():
        f = s["fill"]
        print("  %-3s bid %-6s ask %-6s  $%g buys %s @ %s all-in -> need prob >= %s%s" % (
            side, s["bid"], s["ask"], a.stake, f and f["shares"], f and f["cost_per_share"],
            s["min_prob_to_bet"], "" if f else "  [%s]" % s.get("fill_error")))


def cmd_place(a):
    acct = ledger.load_account()
    pre = ledger.read_bets()
    # Read-only fetches happen outside the lock; caps are re-checked under it.
    m = pmapi.gamma_market(a.market_id)
    tokens = pmapi.market_tokens(m) or {}
    try:
        outcome = ledger.side_outcome(m, a.side)
    except Rejected:
        outcome = None
    quote = pmapi.book_quote(tokens[outcome]) if outcome in tokens else {"bid": None, "ask": None, "asks": []}
    marks, _ = mark_open_bets(pre)
    with ledger.Lock():
        bets = ledger.read_bets()
        row = ledger.build_bet(acct, bets, m, a.side, quote, a.stake, a.prob, a.reason,
                               ledger.now_utc(), marks)
        ledger.append_bet(row)
    out({"ok": True, "placed": row}, a.json,
        "PAPER BET %s: %s %s $%.2f -> %.2f shares @ %.4f all-in, prob %.3f, edge %+.3f\n  %s" % (
            row["id"], row["side"], row["market_id"], row["stake_usd"], row["shares"],
            row["cost_per_share"], row["prob"], row["edge"], row["question"]))


def cmd_settle(a):
    acct = ledger.load_account()
    pre = ledger.read_bets()
    now = ledger.now_utc()
    markets, errors = {}, []
    for b in pre:
        if b["status"] == "open" and b["market_id"] not in markets:
            try:
                markets[b["market_id"]] = pmapi.gamma_market(b["market_id"])
            except pmapi.ApiError as e:
                errors.append({"market_id": b["market_id"], "error": str(e)})
    settled = []
    with ledger.Lock():
        bets = ledger.read_bets()
        for b in bets:
            m = markets.get(b["market_id"])
            if m is not None and ledger.settle_against_market(b, m, now):
                settled.append(b)
        if settled:
            ledger.write_bets(bets)
    res = {"ok": True, "settled": settled, "still_open": sum(1 for b in bets if b["status"] == "open"),
           "fetch_errors": errors, "cash": r2(ledger.cash(acct, bets))}
    if a.json:
        out(res, True)
        return
    for b in settled:
        print("%-5s %+8.2f  %s prob=%.2f paid=%.3f  %s" % (
            b["status"].upper(), b["pnl_usd"], b["side"], b["prob"], b["cost_per_share"], (b["question"] or "")[:80]))
    print("settled %d, still open %d, cash $%.2f%s" % (
        len(settled), res["still_open"], res["cash"], ", %d fetch errors" % len(errors) if errors else ""))


def cmd_status(a):
    acct = ledger.load_account()
    bets = ledger.read_bets()
    marks, sources = ({}, {}) if a.no_mark else mark_open_bets(bets)
    st = ledger.status_obj(acct, bets, marks, sources)
    st["ok"] = True
    if a.json:
        out(st, True)
        return
    s = st["score"]
    print("PAPER  equity $%.2f (cash $%.2f + open $%.2f)  P&L %+.2f (%+.2f%%)  goal $%.2f  halt <= $%.2f%s" % (
        st["equity"], st["cash"], st["open_value"], st["total_pnl"], st["total_pnl_pct"],
        st["goal"]["target_equity"], st["halt_at"], "  ** HALTED **" if st["halted"] else ""))
    print("open %d/%d  settled %d (W%d L%d V%d)  max stake now $%.2f" % (
        st["counts"]["open"], ledger.MAX_OPEN_BETS, st["counts"]["settled"], st["counts"]["won"],
        st["counts"]["lost"], st["counts"]["void"], st["caps"]["max_stake_now"]))
    if s["n"]:
        print("Brier %.4f vs market %.4f (skill %+.4f, n=%d)" % (s["brier"], s["market_brier"], s["skill"], s["n"]))
    for o in st["open"]:
        print("  %s %-3s $%-7.2f prob %.2f mark %s  %s" % (o["id"], o["side"], o["stake_usd"], o["prob"],
                                                       o["mark"], (o["question"] or "")[:70]))


def cmd_bets(a):
    ledger.load_account()
    bets = ledger.read_bets()
    if a.status == "open":
        bets = [b for b in bets if b["status"] == "open"]
    elif a.status == "settled":
        bets = [b for b in bets if b["status"] != "open"]
    bets = list(reversed(bets))[:max(1, int(a.limit))]
    if a.json:
        out({"ok": True, "count": len(bets), "bets": bets}, True)
        return
    for b in bets:
        print("%s %s %-6s %-3s $%-7.2f prob %.2f cost %.3f pnl %s  %s" % (
            b["id"], b["ts"], b["status"], b["side"], b["stake_usd"], b["prob"], b["cost_per_share"],
            b.get("pnl_usd", "-"), (b["question"] or "")[:70]))


def build_parser():
    ap = argparse.ArgumentParser(description="Phil (Polymarket) PAPER betting engine. No real money.")
    sub = ap.add_subparsers(dest="cmd", required=True)

    def add(name, **kw):
        p = sub.add_parser(name, **kw)
        p.add_argument("--json", action="store_true", help="machine-readable output")
        return p

    p = add("init", help="create the paper account")
    p.add_argument("--balance", type=float, default=ledger.DEFAULT_BALANCE)
    p = add("markets", help="scan open Yes/No markets")
    p.add_argument("--limit", type=int, default=20)
    p.add_argument("--query", default=None, help="substring of the question")
    p.add_argument("--max-days", type=float, default=None, help="only markets closing within D days")
    p = add("quote", help="book + simulated fill for one market")
    p.add_argument("market_id")
    p.add_argument("--stake", type=float, default=25.0)
    p = add("place", help="paper bet")
    p.add_argument("market_id")
    p.add_argument("side", type=str.upper, choices=["YES", "NO"])
    p.add_argument("--stake", type=float, required=True)
    p.add_argument("--prob", type=float, required=True, help="your probability that SIDE wins")
    p.add_argument("--reason", required=True)
    add("settle", help="settle closed markets")
    p = add("status", help="bankroll, equity, P&L, Brier")
    p.add_argument("--no-mark", action="store_true", help="skip the network; open bets at cost")
    p = add("bets", help="bet history, newest first")
    p.add_argument("--limit", type=int, default=50)
    p.add_argument("--status", choices=["open", "settled", "all"], default="all")
    return ap


COMMANDS = {"init": cmd_init, "markets": cmd_markets, "quote": cmd_quote, "place": cmd_place,
            "settle": cmd_settle, "status": cmd_status, "bets": cmd_bets}


def main(argv=None):
    a = build_parser().parse_args(argv)
    try:
        COMMANDS[a.cmd](a)
        return 0
    except Rejected as e:
        out({"ok": False, "rejected": str(e)}, a.json, "REJECTED: %s" % e)
        return 2
    except (LedgerError, pmapi.ApiError) as e:
        out({"ok": False, "error": str(e)}, a.json, "ERROR: %s" % e)
        return 1


if __name__ == "__main__":
    sys.exit(main())
