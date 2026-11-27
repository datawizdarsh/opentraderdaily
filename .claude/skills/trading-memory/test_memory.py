#!/usr/bin/env python3
"""Offline tests for memory.py:  python3 .claude/skills/trading-memory/test_memory.py

Fixture trades are written to a temp TRADER_PAPER_DIR; lessons go to a temp TRADER_MEMORY_DIR.
"""

import contextlib
import io
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import memory  # noqa: E402

REASON = "%s %s; sim ev_r b=%.2f g=%.2f p_stop=%.2f cvar95=2.1%%; risk $9.80 (2.0%% eq)"


def buy(t, sym, price, stop, target, qty, strategy="day", setup="ORB", ev=(0.31, 0.22), p_stop=0.41,
        quota=False, typ="stock"):
    r = {"t": t, "side": "buy", "symbol": sym, "type": typ, "qty": qty, "price": price, "strategy": strategy,
         "reason": (("QUOTA trade; " + REASON % ("SPY", sym, ev[0], ev[1], p_stop)) if quota
                    else REASON % (setup, sym, ev[0], ev[1], p_stop)),
         "stop": stop, "target": target}
    if quota:
        r["quota"] = True
    return r


def sell(t, sym, price, entry, qty, trigger=None, gap=False, strategy="day", typ="stock"):
    mult = 100 if typ == "option" else 1
    r = {"t": t, "side": "sell", "symbol": sym, "type": typ, "qty": qty, "price": price, "strategy": strategy,
         "reason": "x", "realized_pnl": round((price - entry) * qty * mult, 2),
         "pnl_pct": round((price / entry - 1) * 100, 2)}
    if trigger:
        r["trigger"] = trigger
    if gap:
        r["gap"] = True
    return r


# Four scenarios on 2026-11-27 (NY = UTC-5):
FIXTURE = [
    # accepted trade, closed manually at +1R
    buy("2026-11-27T15:00:00Z", "AAPL", 100.0, 98.0, 104.0, 2),
    sell("2026-11-27T15:45:00Z", "AAPL", 102.0, 100.0, 2),
    # stop-out with a gap: fill 80 vs stop 95 (-20%)
    buy("2026-11-27T15:10:00Z", "TSLA", 100.0, 95.0, 110.0, 1, strategy="swing", setup="breakout"),
    sell("2026-11-27T18:00:00Z", "TSLA", 80.0, 100.0, 1, trigger="stop", gap=True, strategy="swing"),
    # quota trade, flattened at a small loss
    buy("2026-11-27T19:05:00Z", "SPY", 500.0, 497.5, 505.0, 0.4, quota=True, ev=(-0.02, 0.01), p_stop=0.52),
    sell("2026-11-27T20:55:00Z", "SPY", 499.0, 500.0, 0.4, trigger="flatten"),
    # target hit: +2R
    buy("2026-11-27T15:20:00Z", "BTC-USD", 60000.0, 57000.0, 66000.0, 0.002, strategy="crypto", setup="trend"),
    sell("2026-11-27T22:00:00Z", "BTC-USD", 66000.0, 60000.0, 0.002, trigger="target", strategy="crypto"),
]


def losing_orb(n, start_day=10):
    rows = []
    for i in range(n):
        d = "2026-11-%02dT" % (start_day + i)
        rows.append(buy(d + "15:00:00Z", "NVDA", 10.0, 9.8, 10.4, 10, setup="vwap"))
        rows.append(sell(d + "15:30:00Z", "NVDA", 9.8, 10.0, 10, trigger="stop"))
    return rows


def winning_pullback(n, start_day=10):
    rows = []
    for i in range(n):
        d = "2026-11-%02dT" % (start_day + i)
        rows.append(buy(d + "16:00:00Z", "MSFT", 400.0, 392.0, 416.0, 0.5, strategy="swing", setup="pullback"))
        rows.append(sell(d + "20:00:00Z", "MSFT", 416.0, 400.0, 0.5, trigger="target", strategy="swing"))
    return rows


class MemoryTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="memtest-")
        self.saved = {k: os.environ.get(k) for k in ("TRADER_MEMORY_DIR", "TRADER_PAPER_DIR", "TRADER_MEMORY_NOW")}
        os.environ["TRADER_MEMORY_DIR"] = os.path.join(self.tmp, "mem")
        os.environ["TRADER_PAPER_DIR"] = os.path.join(self.tmp, "paper")
        os.environ["TRADER_MEMORY_NOW"] = "2026-11-28T01:00:00Z"
        os.makedirs(os.environ["TRADER_PAPER_DIR"])

    def tearDown(self):
        for k, v in self.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(self.tmp, ignore_errors=True)

    def trades(self, rows):
        with open(os.path.join(os.environ["TRADER_PAPER_DIR"], "trades.jsonl"), "w", encoding="utf-8") as fh:
            for r in rows:
                fh.write(json.dumps(r) + "\n")

    def run_cli(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = memory.main(list(args) + ["--json"])
        text = out.getvalue().strip()
        return code, (json.loads(text) if text else None)

    def ok(self, *args):
        code, res = self.run_cli(*args)
        self.assertEqual(code, 0, res)
        return res

    # ---------------------------------------------------------------- review

    def test_empty(self):
        self.assertEqual(self.ok("review")["count"], 0)
        self.assertEqual(self.ok("stats")["overall"]["trades"], 0)
        d = self.ok("digest")
        self.assertIn("No history yet", d["text"])
        self.assertFalse(os.path.exists(os.environ["TRADER_MEMORY_DIR"]))   # reads never create the dir

    def test_review_fields(self):
        self.trades(FIXTURE)
        res = self.ok("review")
        self.assertEqual(res["count"], 4)
        by = {t["symbol"]: t for t in res["trades"]}
        a = by["AAPL"]
        self.assertEqual(a["r"], 1.0)
        self.assertEqual(a["trigger"], "manual")
        self.assertEqual(a["setup"], "orb")
        self.assertEqual(a["hold_min"], 45)
        self.assertIn("p_stop=0.41", a["buy_reason"])
        self.assertAlmostEqual(a["sim"]["ev_r"], 0.265)
        t = by["TSLA"]
        self.assertTrue(t["gap"])
        self.assertEqual(t["trigger"], "stop")
        self.assertEqual(t["r"], -4.0)
        s = by["SPY"]
        self.assertTrue(s["quota"])
        self.assertEqual(s["setup"], "quota")
        self.assertEqual(s["trigger"], "flatten")
        self.assertEqual(s["r"], -0.4)
        b = by["BTC-USD"]
        self.assertEqual(b["trigger"], "target")
        self.assertEqual(b["r"], 2.0)
        self.assertFalse(b["partial"])

    def test_review_hides_trades_with_lessons_and_filters_date(self):
        self.trades(FIXTURE + losing_orb(1, start_day=20))
        tid = [t for t in self.ok("review")["trades"] if t["symbol"] == "TSLA"][0]["trade_id"]
        self.ok("add", "--kind", "mistake", "--trade-id", tid, "--setup", "breakout",
                "--text", "Held a swing through a gap; stop 5% away gave -4R. Size smaller into news.")
        res = self.ok("review")
        self.assertNotIn(tid, [t["trade_id"] for t in res["trades"]])
        self.assertEqual(res["count"], 4)
        self.assertEqual(self.ok("review", "--date", "2026-11-27")["count"], 3)
        self.assertEqual(self.ok("review", "--date", "2026-11-27", "--all")["count"], 4)
        self.assertEqual(self.ok("review", "--date", "today")["count"], 3)   # NOW = 20:00 NY on 11-27
        self.assertEqual(self.run_cli("review", "--date", "27/11")[0], 2)

    def test_partial_sells_one_round_trip(self):
        self.trades([buy("2026-11-27T15:00:00Z", "AMD", 100.0, 98.0, 106.0, 4),
                     sell("2026-11-27T15:30:00Z", "AMD", 104.0, 100.0, 2),
                     sell("2026-11-27T16:00:00Z", "AMD", 100.0, 100.0, 2, trigger="stop")])
        fills = self.ok("review")["trades"]
        self.assertEqual(len(fills), 2)
        self.assertTrue(fills[0]["partial"])
        self.assertNotEqual(fills[0]["trade_id"], fills[1]["trade_id"])
        st = self.ok("stats")
        self.assertEqual(st["overall"]["trades"], 1)
        self.assertEqual(st["overall"]["avg_r"], 1.0)     # $8 pnl / $8 risk (4 x $2)

    # ---------------------------------------------------------------- add / dedupe

    def test_dedupe(self):
        a = self.ok("add", "--kind", "mistake", "--text", "Chased ORB entry > 1R above trigger.", "--tags", "chase")
        b = self.ok("add", "--kind", "mistake", "--text", "  chased orb ENTRY >1R above trigger ", "--trade-id",
                    "X-1", "--tags", "chase,orb")
        self.assertFalse(a["duplicate"])
        self.assertTrue(b["duplicate"])
        self.assertEqual(b["lesson"]["id"], a["lesson"]["id"])
        self.assertEqual(b["lesson"]["count"], 2)
        self.assertEqual(b["lesson"]["trade_ids"], ["X-1"])
        self.assertEqual(sorted(b["lesson"]["tags"]), ["chase", "orb"])
        self.assertEqual(len(self.ok("list")["lessons"]), 1)
        c = self.ok("add", "--kind", "lesson", "--text", "A different lesson about stops.")
        self.assertEqual(c["lesson"]["id"], "L0002")

    def test_add_rejects_junk(self):
        self.assertEqual(self.run_cli("add", "--kind", "lesson", "--text", "ok")[0], 2)

    # ---------------------------------------------------------------- promote

    def test_promote_rule(self):
        lid = self.ok("add", "--kind", "lesson", "--text", "Skip ORB when SPY gaps over 1%.")["lesson"]["id"]
        code, res = self.run_cli("promote", "--id", lid)
        self.assertEqual(code, 2)
        self.assertIn(">= 3", res["error"])
        self.ok("add", "--kind", "lesson", "--text", "Skip ORB when SPY gaps over 1%.")
        self.assertEqual(self.run_cli("promote", "--id", lid)[0], 2)
        self.ok("add", "--kind", "lesson", "--text", "skip orb when spy gaps over 1%")
        self.assertTrue(self.ok("promote", "--id", lid)["lesson"]["active"])
        self.assertIn("Skip ORB when SPY gaps", self.ok("digest")["text"])
        self.assertFalse(self.ok("retire", "--id", lid)["lesson"]["active"])
        self.assertNotIn("RULES OF THUMB", self.ok("digest")["text"])
        # humans can promote anything
        lid2 = self.ok("add", "--kind", "lesson", "--text", "No crypto buys on Sunday night.")["lesson"]["id"]
        self.assertTrue(self.ok("promote", "--id", lid2, "--human")["lesson"]["active"])
        # an agent's rule-of-thumb is not active until promoted; a human's is
        r = self.ok("add", "--kind", "rule-of-thumb", "--text", "Never trade the first 15 minutes.")
        self.assertFalse(r["lesson"]["active"])
        h = self.ok("add", "--kind", "rule-of-thumb", "--human", "--text", "Day stops at least 0.3%.")
        self.assertTrue(h["lesson"]["active"])
        self.assertEqual(self.run_cli("promote", "--id", "L9999")[0], 2)

    # ---------------------------------------------------------------- stats / digest

    def test_stats_groups_and_sim_compare(self):
        self.trades(FIXTURE)
        st = self.ok("stats")
        self.assertEqual(st["overall"]["trades"], 4)
        self.assertEqual(st["overall"]["gaps"], 1)
        self.assertEqual(set(st["by_strategy"]), {"day", "swing", "crypto"})
        self.assertEqual(set(st["by_setup"]), {"orb", "breakout", "quota", "trend"})
        self.assertEqual(st["quota"]["trades"], 1)
        self.assertEqual(st["non_quota"]["trades"], 3)
        self.assertEqual(st["overall"]["best"]["symbol"], "BTC-USD")
        self.assertEqual(st["overall"]["worst"]["symbol"], "TSLA")
        sim = st["overall"]["sim"]
        self.assertEqual(sim["n_p_stop"], 4)
        self.assertEqual(sim["stop_rate_real"], 0.25)
        self.assertIsNone(st["by_setup"]["orb"]["flag"])       # < 5 trades: no flag

    def test_setup_override_from_lesson(self):
        self.trades(FIXTURE)
        tid = [t for t in self.ok("review")["trades"] if t["symbol"] == "AAPL"][0]["trade_id"]
        self.ok("add", "--kind", "pattern", "--trade-id", tid, "--setup", "level",
                "--text", "Level reclaim worked; sim p_stop 0.41 but price never came near the stop.")
        self.assertIn("level", self.ok("stats")["by_setup"])

    def test_avoid_favor_flags(self):
        self.trades(losing_orb(6) + winning_pullback(5))
        st = self.ok("stats")
        self.assertEqual(st["by_setup"]["vwap"]["flag"], "AVOID")
        self.assertEqual(st["by_setup"]["vwap"]["expectancy_r"], -1.0)
        self.assertEqual(st["by_setup"]["pullback"]["flag"], "FAVOR")
        self.assertEqual(st["by_setup"]["pullback"]["win_rate"], 1.0)
        d = self.ok("digest")
        self.assertIn("AVOID setup vwap", d["text"])
        self.assertIn("FAVOR setup pullback", d["text"])
        self.assertEqual(d["counts"]["closed_trades"], 11)

    def test_digest_length_cap(self):
        self.trades(FIXTURE + losing_orb(6) + winning_pullback(5))
        for i in range(30):
            self.ok("add", "--kind", "mistake" if i % 2 else "lesson", "--setup", "orb",
                    "--text", "Lesson number %d: " % i + "the stop was placed under noise, not structure. " * 6)
        for cap in (2500, 800, 300, 120):
            d = self.ok("digest", "--max-chars", str(cap))
            self.assertLessEqual(len(d["text"]), cap)
            self.assertTrue(d["text"].startswith("MEMORY"))
        full = self.ok("digest")["text"]
        self.assertIn("FLAGS", full)
        self.assertIn("RECURRING MISTAKES", full)
        self.assertIn("LAST LESSONS", self.ok("digest", "--max-chars", "20000")["text"])

    def test_mistakes_recency_weighted(self):
        os.environ["TRADER_MEMORY_NOW"] = "2026-09-01T00:00:00Z"
        for _ in range(4):
            self.ok("add", "--kind", "mistake", "--text", "Old mistake repeated many times long ago.")
        os.environ["TRADER_MEMORY_NOW"] = "2026-11-27T00:00:00Z"
        for _ in range(2):
            self.ok("add", "--kind", "mistake", "--text", "Fresh mistake seen twice this week.")
        text = self.ok("digest")["text"]
        self.assertLess(text.index("Fresh mistake"), text.index("Old mistake"))

    def test_short_trades(self):
        rows = []
        for i in range(5):    # five winning shorts: entry 100, stop 102, covered at 96 = +2R
            d = "2026-11-%02dT" % (10 + i)
            rows.append({"t": d + "15:00:00Z", "side": "short", "symbol": "XLE", "type": "stock", "qty": 1,
                         "price": 100.0, "strategy": "day", "stop": 102.0, "target": 96.0,
                         "reason": "breakdown XLE; sim ev_r b=0.35 g=0.32 p_stop=0.30 cvar95=4%"})
            rows.append({"t": d + "16:00:00Z", "side": "cover", "symbol": "XLE", "type": "stock", "qty": 1,
                         "price": 96.0, "strategy": "day", "trigger": "target", "realized_pnl": 4.0})
        # a short stopped out without realized_pnl in the record: computed as (entry - exit) * qty
        rows.append({"t": "2026-11-20T15:00:00Z", "side": "short", "symbol": "IWM", "type": "stock", "qty": 2,
                     "price": 200.0, "strategy": "swing", "stop": 204.0, "target": 192.0, "reason": "breakdown IWM"})
        rows.append({"t": "2026-11-20T18:00:00Z", "side": "cover", "symbol": "IWM", "type": "stock", "qty": 2,
                     "price": 205.0, "strategy": "swing", "trigger": "stop", "gap": True})
        self.trades(rows + FIXTURE)
        fills = {t["symbol"]: t for t in self.ok("review", "--all")["trades"]}
        self.assertEqual(fills["XLE"]["side"], "short")
        self.assertEqual(fills["XLE"]["r"], 2.0)
        self.assertEqual(fills["IWM"]["r"], -1.25)
        self.assertEqual(fills["IWM"]["pnl"], -10.0)
        self.assertEqual(fills["AAPL"]["side"], "long")
        st = self.ok("stats")
        self.assertEqual(st["by_side"]["short"]["trades"], 6)
        self.assertEqual(st["by_side"]["long"]["trades"], 4)
        self.assertEqual(st["by_setup"]["breakdown"]["wins"], 5)
        self.assertEqual(st["by_setup"]["breakdown"]["flag"], "FAVOR")
        self.assertIn("SHORTS n=6", self.ok("digest")["text"])

    def test_vancouver_time(self):
        self.assertEqual(memory.pt_str("2026-11-27T20:55:00Z"), "2026-11-27 12:55 PT")   # PST, UTC-8
        self.assertEqual(memory.pt_str("2026-07-01T19:00:00Z"), "2026-07-01 12:00 PT")   # PDT, UTC-7
        self.trades(FIXTURE)
        spy = [t for t in self.ok("review")["trades"] if t["symbol"] == "SPY"][0]
        self.assertEqual(spy["exit_pt"], "2026-11-27 12:55 PT")
        self.assertIn("(as of 2026-11-27 17:00 PT)", self.ok("digest")["text"])

    def test_text_mode_runs(self):
        self.trades(FIXTURE)
        for cmd in (["review"], ["stats"], ["digest"], ["list"]):
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                self.assertEqual(memory.main(cmd), 0)
            self.assertTrue(out.getvalue().strip())


if __name__ == "__main__":
    unittest.main(verbosity=1)
