#!/usr/bin/env python3
"""Offline tests for the Phil (Polymarket) paper engine. No network: every
HTTP GET goes through pmapi._http_get, which these tests replace with a
fixture router. Run: python3 .claude/skills/phil-polymarket/test_phil_pm.py
"""
import contextlib
import io
import json
import os
import shutil
import sys
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import ledger  # noqa: E402
import phil_pm  # noqa: E402
import pmapi  # noqa: E402

NOW = "2026-11-30T12:00:00Z"


def gamma(mid, yes_tok, no_tok, **over):
    m = {"id": mid, "question": "Will thing %s happen?" % mid, "slug": "thing-%s" % mid,
         "endDate": "2026-12-20T00:00:00Z", "outcomes": json.dumps(["Yes", "No"]),
         "outcomePrices": json.dumps(["0.40", "0.60"]),
         "clobTokenIds": json.dumps([yes_tok, no_tok]), "version": "v1",
         "active": True, "closed": False, "acceptingOrders": True, "enableOrderBook": True,
         "feesEnabled": False, "volume": "1000", "volume24hr": 500, "liquidity": "2000"}
    m.update(over)
    return m


def book(*asks, bid=0.38, mos="5"):
    return {"bids": [{"price": str(bid), "size": "1000"}],
            "asks": [{"price": str(p), "size": str(s)} for p, s in asks], "min_order_size": mos}


class Fake:
    """Routes GETs to fixture data; records every URL."""

    def __init__(self):
        self.markets = {}
        self.books = {}
        self.urls = []
        self.fail = False

    def add(self, mid, yes_ask=0.40, no_ask=0.61, **over):
        yt, nt = "y%s" % mid, "n%s" % mid
        self.markets[str(mid)] = gamma(str(mid), yt, nt, **over)
        self.books[yt] = book((yes_ask, 100000))
        self.books[nt] = book((no_ask, 100000))
        return self.markets[str(mid)]

    def __call__(self, url):
        self.urls.append(url)
        if self.fail:
            raise OSError("offline")
        if url.startswith(pmapi.GAMMA + "/markets/"):
            mid = url.rsplit("/", 1)[1]
            if mid not in self.markets:
                raise OSError("404")
            return json.loads(json.dumps(self.markets[mid]))
        if url.startswith(pmapi.GAMMA + "/markets?"):
            return [json.loads(json.dumps(m)) for m in self.markets.values()]
        if url.startswith(pmapi.CLOB + "/book?"):
            tok = url.split("token_id=", 1)[1]
            return self.books.get(tok, {"bids": [], "asks": []})
        raise AssertionError("unexpected URL " + url)


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="philpm-")
        self.env = {k: os.environ.get(k) for k in ("TRADER_PHIL_PM_DIR", "TRADER_PHIL_PM_NOW")}
        os.environ["TRADER_PHIL_PM_DIR"] = self.dir
        os.environ["TRADER_PHIL_PM_NOW"] = NOW
        self.fake = Fake()
        self._orig = pmapi._http_get
        pmapi._http_get = self.fake
        self._retries = pmapi.RETRIES

    def tearDown(self):
        pmapi._http_get = self._orig
        for k, v in self.env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(self.dir, ignore_errors=True)

    def run_cli(self, *argv):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = phil_pm.main(list(argv) + ["--json"])
        return code, json.loads(buf.getvalue())

    def init(self, balance=500):
        code, res = self.run_cli("init", "--balance", str(balance))
        self.assertEqual(code, 0, res)

    def place(self, mid, side="YES", stake=50, prob=0.55, reason="test"):
        return self.run_cli("place", str(mid), side, "--stake", str(stake), "--prob", str(prob), "--reason", reason)

    def bets(self):
        return ledger.read_bets()


class Init(Base):
    def test_init_and_refuse_overwrite(self):
        self.init()
        acct = ledger.load_account()
        self.assertEqual(acct["start_balance"], 500.0)
        self.assertTrue(acct["paper_only"])
        code, res = self.run_cli("init", "--balance", "500")
        self.assertEqual(code, 1)
        self.assertIn("refusing to overwrite", res["error"])
        self.assertEqual(ledger.load_account()["created"], acct["created"])

    def test_commands_need_account(self):
        code, res = self.run_cli("status", "--no-mark")
        self.assertEqual(code, 1)
        self.assertIn("init", res["error"])


class Caps(Base):
    def setUp(self):
        super().setUp()
        self.init()
        for i in range(1, 13):
            self.fake.add(i)

    def test_place_ok_records_edge_and_slippage(self):
        code, res = self.place(1, stake=50, prob=0.55)
        self.assertEqual(code, 0, res)
        b = res["placed"]
        self.assertTrue(b["paper"])
        self.assertAlmostEqual(b["cost_per_share"], 0.405, places=4)   # 0.40 + 0.005 slippage
        self.assertAlmostEqual(b["shares"], 50 / 0.405, places=3)
        self.assertAlmostEqual(b["edge"], 0.55 - 0.405, places=4)
        self.assertEqual(b["outcome"], "Yes")

    def test_no_side_uses_no_book(self):
        code, res = self.place(1, side="NO", stake=20, prob=0.70)
        self.assertEqual(code, 0, res)
        self.assertEqual(res["placed"]["outcome"], "No")
        self.assertAlmostEqual(res["placed"]["cost_per_share"], 0.615, places=4)

    def test_stake_cap_15_percent(self):
        code, res = self.place(1, stake=75.01)
        self.assertEqual(code, 2)
        self.assertIn("15%", res["rejected"])
        self.assertEqual(self.bets(), [])
        code, res = self.place(1, stake=75)
        self.assertEqual(code, 0, res)

    def test_edge_below_threshold_rejected(self):
        code, res = self.place(1, prob=0.434)       # edge 0.029
        self.assertEqual(code, 2)
        self.assertIn("edge", res["rejected"])
        self.assertEqual(self.bets(), [])
        code, res = self.place(1, prob=0.436)       # edge 0.031
        self.assertEqual(code, 0, res)

    def test_prob_required_in_range(self):
        for p in ("0", "1", "1.5"):
            code, res = self.place(1, prob=p)
            self.assertEqual(code, 2, p)

    def test_max_ten_open(self):
        for i in range(1, 11):
            code, res = self.place(i, stake=5)
            self.assertEqual(code, 0, res)
        code, res = self.place(11, stake=5)
        self.assertEqual(code, 2)
        self.assertIn("max open bets", res["rejected"])
        self.assertEqual(len(self.bets()), 10)

    def test_duplicate_market_rejected(self):
        self.assertEqual(self.place(1, stake=5)[0], 0)
        code, res = self.place(1, side="NO", stake=5, prob=0.9)
        self.assertEqual(code, 2)
        self.assertIn("already", res["rejected"])

    def test_halt_at_450_realized(self):
        lost = {"id": "x1", "ts": NOW, "market_id": "999", "question": "q", "side": "YES", "outcome": "Yes",
                "stake_usd": 50.0, "shares": 100.0, "cost_per_share": 0.5, "top_ask": 0.495, "prob": 0.6,
                "edge": 0.1, "status": "lost", "payout_usd": 0.0, "pnl_usd": -50.0, "end_date": NOW}
        ledger.write_bets([lost])
        code, res = self.place(1, stake=5)
        self.assertEqual(code, 2)
        self.assertIn("HALTED", res["rejected"])
        code, st = self.run_cli("status", "--no-mark")
        self.assertTrue(st["halted"])
        self.assertEqual(st["halt_at"], 450.0)

    def test_halt_on_marked_equity(self):
        self.assertEqual(self.place(2, stake=75, prob=0.6)[0], 0)
        # Market 2 collapses: 185 shares marked at 0.01 -> equity ~426
        self.fake.markets["2"]["outcomePrices"] = json.dumps(["0.01", "0.99"])
        code, res = self.place(3, stake=5)
        self.assertEqual(code, 2)
        self.assertIn("HALTED", res["rejected"])

    def test_market_checks(self):
        self.fake.add(50, closed=True)
        self.fake.add(51, endDate="2026-11-30T12:10:00Z")
        self.fake.add(52, outcomes=json.dumps(["Lakers", "Celtics"]))
        self.fake.add(53, question="Bitcoin Up or Down - November 30, 7:00AM-7:15AM ET")
        for mid, why in ((50, "closed"), (51, "minutes"), (52, "Yes/No"), (53, "banned")):
            code, res = self.place(mid, stake=5)
            self.assertEqual(code, 2, mid)
            self.assertIn(why, res["rejected"])

    def test_price_bounds_and_partial_fill(self):
        self.fake.add(60, yes_ask=0.97)
        code, res = self.place(60, stake=5, prob=0.99)
        self.assertEqual(code, 2)
        self.assertIn("outside", res["rejected"])
        self.fake.add(61)
        self.fake.books["y61"] = book((0.40, 20))     # $8.10 of depth
        code, res = self.place(61, stake=20, prob=0.6)
        self.assertEqual(code, 2)
        self.assertIn("partial", res["rejected"])

    def test_fees_reduce_shares(self):
        self.fake.add(70, feesEnabled=True, feeSchedule={"rate": 0.05, "exponent": 1})
        code, res = self.place(70, stake=10, prob=0.6)
        self.assertEqual(code, 0, res)
        px = 0.405
        fee = 0.05 * px * (1 - px)
        self.assertAlmostEqual(res["placed"]["shares"], 10 / (px + fee), places=3)
        self.assertAlmostEqual(res["placed"]["cost_per_share"], px + fee, places=4)


class Settle(Base):
    def setUp(self):
        super().setUp()
        self.init()
        for i in (1, 2, 3, 4, 5, 6):
            self.fake.add(i)

    def close(self, mid, yes_price, no_price):
        self.fake.markets[str(mid)].update(closed=True, closedTime="2026-12-01 03:00:00+00",
                                           outcomePrices=json.dumps([str(yes_price), str(no_price)]))

    def test_settle_math(self):
        self.assertEqual(self.place(1, "YES", 40, 0.60)[0], 0)   # YES wins
        self.assertEqual(self.place(2, "NO", 30, 0.70)[0], 0)    # NO wins
        self.assertEqual(self.place(3, "YES", 20, 0.50)[0], 0)   # YES loses
        self.assertEqual(self.place(4, "NO", 10, 0.70)[0], 0)    # NO loses
        self.assertEqual(self.place(5, "YES", 10, 0.50)[0], 0)   # stays open
        self.close(1, 1, 0)
        self.close(2, 0, 1)
        self.close(3, 0, 1)
        self.close(4, 1, 0)
        os.environ["TRADER_PHIL_PM_NOW"] = "2026-12-01T04:00:00Z"
        code, res = self.run_cli("settle")
        self.assertEqual(code, 0, res)
        by = {b["market_id"]: b for b in self.bets()}
        y1, n2 = 40 / 0.405, 30 / 0.615
        self.assertEqual(by["1"]["status"], "won")
        self.assertAlmostEqual(by["1"]["pnl_usd"], y1 - 40, places=3)
        self.assertEqual(by["2"]["status"], "won")
        self.assertAlmostEqual(by["2"]["pnl_usd"], n2 - 30, places=3)
        self.assertEqual(by["3"]["status"], "lost")
        self.assertEqual(by["3"]["pnl_usd"], -20)
        self.assertEqual(by["4"]["status"], "lost")
        self.assertEqual(by["4"]["pnl_usd"], -10)
        self.assertEqual(by["5"]["status"], "open")
        self.assertEqual(by["1"]["settled_ts"], "2026-12-01T03:00:00Z")
        acct = ledger.load_account()
        expect_cash = 500 - 40 - 30 - 20 - 10 - 10 + by["1"]["payout_usd"] + by["2"]["payout_usd"]
        self.assertAlmostEqual(ledger.cash(acct, self.bets()), expect_cash, places=3)
        self.assertEqual(res["still_open"], 1)
        # settling again changes nothing
        code, res = self.run_cli("settle")
        self.assertEqual(res["settled"], [])

    def test_void_and_undecided(self):
        self.assertEqual(self.place(6, "YES", 10, 0.6)[0], 0)
        self.close(6, 0.5, 0.5)
        self.fake.markets["6"]["closedTime"] = None
        os.environ["TRADER_PHIL_PM_NOW"] = "2026-12-20T12:00:00Z"   # inside the 48 h grace
        self.run_cli("settle")
        self.assertEqual(self.bets()[0]["status"], "open")
        os.environ["TRADER_PHIL_PM_NOW"] = "2026-12-23T00:00:00Z"
        self.run_cli("settle")
        b = self.bets()[0]
        self.assertEqual(b["status"], "void")
        self.assertAlmostEqual(b["payout_usd"], b["shares"] * 0.5, places=3)
        self.assertNotIn("brier", b)

    def test_closed_but_undecided_stays_open(self):
        self.assertEqual(self.place(1, "YES", 10, 0.6)[0], 0)
        self.close(1, 0.7, 0.3)
        self.run_cli("settle")
        self.assertEqual(self.bets()[0]["status"], "open")


class Scoring(unittest.TestCase):
    def test_brier_and_calibration(self):
        rows = [{"status": "won", "prob": 0.8, "top_ask": 0.6},
                {"status": "lost", "prob": 0.3, "top_ask": 0.4},
                {"status": "won", "prob": 0.65, "top_ask": 0.5},
                {"status": "void", "prob": 0.9, "top_ask": 0.5},
                {"status": "open", "prob": 0.9, "top_ask": 0.5}]
        s = ledger.scoring(rows)
        self.assertEqual(s["n"], 3)
        self.assertAlmostEqual(s["brier"], ((0.2 ** 2) + (0.3 ** 2) + (0.35 ** 2)) / 3, places=4)
        self.assertAlmostEqual(s["market_brier"], ((0.4 ** 2) + (0.4 ** 2) + (0.5 ** 2)) / 3, places=4)
        self.assertAlmostEqual(s["skill"], s["market_brier"] - s["brier"], places=4)
        self.assertAlmostEqual(s["hit_rate"], 2 / 3, places=4)
        self.assertEqual(sum(b["n"] for b in s["calibration"]), 3)

    def test_empty(self):
        self.assertIsNone(ledger.scoring([])["brier"])


class StatusShape(Base):
    def test_status_and_bets_json(self):
        self.init()
        self.fake.add(1)
        self.assertEqual(self.place(1, stake=50, prob=0.55)[0], 0)
        self.fake.markets["1"]["outcomePrices"] = json.dumps(["0.50", "0.50"])
        code, st = self.run_cli("status")
        self.assertEqual(code, 0)
        for k in ("paper", "start_balance", "cash", "equity", "book_equity", "open_value", "realized_pnl",
                  "unrealized_pnl", "total_pnl", "total_pnl_pct", "halt_at", "halted", "goal", "caps",
                  "counts", "open", "score"):
            self.assertIn(k, st)
        self.assertEqual(st["cash"], 450.0)
        shares = 50 / 0.405
        self.assertAlmostEqual(st["equity"], 450 + shares * 0.5, places=1)
        self.assertEqual(st["goal"]["target_equity"], 600.0)
        self.assertEqual(st["open"][0]["mark_source"], "gamma")
        code, res = self.run_cli("bets", "--limit", "5")
        self.assertEqual(res["count"], 1)
        self.assertEqual(res["bets"][0]["status"], "open")

    def test_status_offline_marks_at_cost(self):
        self.init()
        self.fake.add(1)
        self.assertEqual(self.place(1, stake=50, prob=0.55)[0], 0)
        self.fake.fail = True
        pmapi.RETRIES = 1
        try:
            code, st = self.run_cli("status")
        finally:
            pmapi.RETRIES = self._retries
        self.assertEqual(code, 0)
        self.assertEqual(st["equity"], 500.0)
        self.assertEqual(st["open"][0]["mark_source"], "cost")


class Markets(Base):
    def test_markets_filters(self):
        self.fake.add(1, volume24hr=10)
        self.fake.add(2, volume24hr=99)
        self.fake.add(3, closed=True)
        self.fake.add(4, outcomes=json.dumps(["A", "B"]))
        code, res = self.run_cli("markets", "--limit", "5")
        self.assertEqual(code, 0)
        self.assertEqual([m["id"] for m in res["markets"]], ["2", "1"])
        self.assertEqual(res["markets"][0]["yes_price"], 0.4)
        code, res = self.run_cli("markets", "--query", "thing 1")
        self.assertEqual([m["id"] for m in res["markets"]], ["1"])
        self.assertTrue(all(u.startswith(pmapi.GAMMA) for u in self.fake.urls))

    def test_quote(self):
        self.init()
        self.fake.add(1)
        code, res = self.run_cli("quote", "1", "--stake", "10")
        self.assertEqual(code, 0, res)
        self.assertAlmostEqual(res["sides"]["YES"]["min_prob_to_bet"], 0.435, places=4)
        self.assertEqual(res["max_stake_now"], 75.0)


class LockTest(Base):
    def test_lock_blocks_second_writer(self):
        with ledger.Lock():
            with self.assertRaises(ledger.LedgerError):
                with ledger.Lock(timeout=0.2):
                    pass
        with ledger.Lock(timeout=0.2):      # released
            pass
        self.assertFalse(os.path.exists(ledger.path(".lock")))

    def test_stale_lock_cleared(self):
        os.makedirs(self.dir, exist_ok=True)
        p = ledger.path(".lock")
        with open(p, "w") as fh:
            fh.write("1 old")
        old = time.time() - 600
        os.utime(p, (old, old))
        with ledger.Lock(timeout=0.5):
            pass

    def test_place_while_locked_fails_cleanly(self):
        self.init()
        self.fake.add(1)
        with ledger.Lock():
            orig = ledger.Lock.__init__

            def short(self_, timeout=0.2):
                orig(self_, timeout=0.2)
            ledger.Lock.__init__ = short
            try:
                code, res = self.place(1, stake=5)
            finally:
                ledger.Lock.__init__ = orig
        self.assertEqual(code, 1)
        self.assertIn("locked", res["error"])
        self.assertEqual(self.bets(), [])


class PaperOnly(unittest.TestCase):
    """Guards that the skill has no path to real money."""

    def test_url_allowlist(self):
        for bad in ("https://evil.example/x", "https://clob.polymarket.com.evil.io/order",
                    "http://clob.polymarket.com/book"):
            with self.assertRaises(pmapi.ApiError):
                pmapi.get_json(bad, retries=1)

    def test_source_has_no_order_or_shell_paths(self):
        forbidden = ["import subprocess", "import fcntl", "os.system", "Popen", "method=\"POST\"",
                     "data=", "mcp__", "real.py", "import real", "import lease", "private_key",
                     "POLY_API", "/order", "git push", "eth_account", "web3"]
        for name in ("pmapi.py", "ledger.py", "phil_pm.py"):
            with open(os.path.join(HERE, name), encoding="utf-8") as fh:
                src = fh.read()
            for f in forbidden:
                self.assertNotIn(f, src, "%s contains %r" % (name, f))
        with open(os.path.join(HERE, "pmapi.py"), encoding="utf-8") as fh:
            self.assertEqual(fh.read().count("urlopen("), 1)


if __name__ == "__main__":
    unittest.main(verbosity=1)
