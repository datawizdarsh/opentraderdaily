#!/usr/bin/env python3
"""Offline tests for trading-sim (fixtures via TRADING_SIM_PRICES). Run: python3 test_sim.py"""

import json
import math
import os
import random
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import sim  # noqa: E402


def series(n, drift, vol, seed, start=100.0, gap_every=0, gap=0.0, demean=False):
    """Deterministic OHLC rows. gap_every/gap: every k-th bar opens `gap` (log) below the prior close."""
    rng = random.Random(seed)
    rets = [rng.gauss(drift, vol) for _ in range(n)]
    if demean:
        m = sum(rets) / n
        rets = [r - m for r in rets]
    rows, pc = [], start
    for i, r in enumerate(rets):
        g = gap if gap_every and i % gap_every == gap_every - 1 else 0.0
        o = pc * math.exp(g + rng.gauss(0, vol * 0.2))
        c = pc * math.exp(r + g)
        w = abs(rng.gauss(0, vol * 0.4))
        h = max(o, c) * math.exp(w)
        l = min(o, c) * math.exp(-w)
        rows.append([round(o, 4), round(h, 4), round(l, 4), round(c, 4)])
        pc = c
    return rows


FIX = {
    "UPTR": series(600, 0.006, 0.01, 1),
    "RW": series(600, 0.0, 0.01, 2, demean=True),
    "GAPPY": series(600, 0.004, 0.01, 3, gap_every=25, gap=-0.30),
    "BTC-USD": {"1h": series(3000, 0.0, 0.006, 4, start=60000, demean=True)},
    "AAPL": series(600, 0.004, 0.012, 5, start=200.0),
    "DOWN": series(600, -0.006, 0.01, 6),
    "GAPUP": series(600, -0.004, 0.01, 7, gap_every=25, gap=0.30),
}


def args(**kw):
    base = dict(symbol="UPTR", entry=None, stop=None, target=None, stop_pct=3.0, target_pct=6.0,
                horizon="10d", bars=None, paths=4000, method="both", type="stock", option_spec=None,
                iv=None, today="2026-11-27", gbm_drift="recent", min_ev=None, max_pstop=None,
                max_cvar=None, side="long", gate=None, seed=19, json=True)
    base.update(kw)
    return type("A", (), base)()


class Base(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        cls.fix = os.path.join(cls.tmp, "prices.json")
        with open(cls.fix, "w") as fh:
            json.dump(FIX, fh)
        os.environ["TRADING_SIM_PRICES"] = cls.fix


class TradeGate(Base):
    def test_uptrend_take(self):
        r = sim.sim_trade(args())
        self.assertEqual(r["verdict"], "TAKE", r["reasons"])
        self.assertGreater(r["methods"]["bootstrap"]["ev_r"], 0.1)
        self.assertGreater(r["methods"]["gbm"]["ev_r"], 0.1)
        self.assertTrue(r["reasons"][0].startswith("PASS EV"))
        for k in ("p_target_first", "p_stop_first", "p_neither", "ev_r", "ev_pct", "median_close", "p5", "p95",
                  "var95_pct", "cvar95_pct", "max_adverse_pct_p95", "methods", "history", "verdict", "reasons"):
            self.assertIn(k, r)
        self.assertGreater(r["history"]["fired"], 100)

    def test_random_walk_symmetric_skip_on_ev(self):
        r = sim.sim_trade(args(symbol="RW", stop_pct=3, target_pct=3))
        self.assertEqual(r["verdict"], "SKIP")
        self.assertTrue(r["reasons"][0].startswith("FAIL EV"), r["reasons"][0])
        self.assertLess(abs(r["methods"]["bootstrap"]["ev_r"]), 0.1)
        self.assertLess(abs(r["methods"]["gbm"]["ev_r"]), 0.1)

    def test_wide_stop_gaps_skip_on_cvar(self):
        # stop 14% (inside the rule) but the history has -30% gap opens: fills far below the stop
        r = sim.sim_trade(args(symbol="GAPPY", stop_pct=14, target_pct=28, horizon="20d"))
        self.assertEqual(r["verdict"], "SKIP")
        cv = [x for x in r["reasons"] if "CVaR95" in x][0]
        self.assertTrue(cv.startswith("FAIL"), cv)
        self.assertGreater(r["cvar95_pct"], 15)
        self.assertGreater(r["methods"]["bootstrap"]["p_gap_through_stop"], 0)
        self.assertLessEqual(r["methods"]["gbm"]["cvar95_pct"], 14.01)   # no gaps in gbm

    def test_stop_beyond_15pct_rule(self):
        r = sim.sim_trade(args(stop_pct=20, target_pct=60, horizon="20d"))
        self.assertEqual(r["verdict"], "SKIP")
        self.assertTrue(any(x.startswith("FAIL stop is 20.0%") for x in r["reasons"]))

    def test_deterministic_seed(self):
        a = sim.sim_trade(args(paths=1000))
        b = sim.sim_trade(args(paths=1000))
        self.assertEqual(a["methods"], b["methods"])

    def test_crypto_hours(self):
        r = sim.sim_trade(args(symbol="BTC-USD", type="crypto", horizon="24h", stop_pct=2, target_pct=2))
        self.assertEqual(r["bars"], 24)
        self.assertEqual(r["interval"], "1h")
        self.assertEqual(r["verdict"], "SKIP")

    def test_option_reprice(self):
        r = sim.sim_trade(args(symbol="AAPL261218C00200000", type="option", entry=None, stop_pct=30, target_pct=60,
                               horizon="5d", iv=0.3))
        self.assertEqual(r["type"], "option")
        self.assertAlmostEqual(r["option"]["iv"], 0.3)
        self.assertTrue(any("stop is 30.0%" in x and x.startswith("FAIL") for x in r["reasons"]))
        r2 = sim.sim_trade(args(symbol="AAPL261218C00200000", type="option", stop_pct=12, target_pct=30,
                                horizon="5d"))
        self.assertTrue(any("historical vol" in x for x in r2["reasons"]))
        self.assertIn(r2["verdict"], ("TAKE", "SKIP"))

    def test_intrabar_touch_counts(self):
        # bars whose close never moves but whose low dips 5%: a 3% stop must be hit by bootstrap
        rows = [[100, 100.5, 95, 100]] * 200
        rel = sim.rel_moves(sim._fixture_rows(rows), "1d", False)
        res = sim.run_bootstrap(rel, 5, [math.log(0.97)] * 5, [math.log(1.06)] * 5, True, 200, random.Random(1))
        self.assertTrue(all(k == 2 for k, *_ in res))


class Short(Base):
    def test_downtrend_short_take_strict(self):
        r = sim.sim_trade(args(symbol="DOWN", side="short"))
        self.assertEqual(r["side"], "short")
        self.assertEqual(r["gate"]["preset"], "strict")
        self.assertLess(r["target"], r["entry"])
        self.assertGreater(r["stop"], r["entry"])
        self.assertEqual(r["verdict"], "TAKE", r["reasons"])
        self.assertGreaterEqual(r["ev_r"], 0.30)
        self.assertLessEqual(r["p_stop_first"], 0.35)

    def test_uptrend_short_skip(self):
        r = sim.sim_trade(args(symbol="UPTR", side="short"))
        self.assertEqual(r["verdict"], "SKIP")
        self.assertTrue(r["reasons"][0].startswith("FAIL EV"))
        self.assertLess(r["methods"]["gbm"]["ev_r"], 0)   # half-lookback drift works against the short

    def test_gap_up_short_cvar_fail(self):
        r = sim.sim_trade(args(symbol="GAPUP", side="short", stop_pct=8, target_pct=16, horizon="20d"))
        self.assertEqual(r["verdict"], "SKIP")
        cv = [x for x in r["reasons"] if "CVaR95" in x][0]
        self.assertTrue(cv.startswith("FAIL") and "10%" in cv, cv)
        self.assertGreater(r["methods"]["bootstrap"]["p_gap_through_stop"], 0)

    def test_short_rule_and_mirrors(self):
        r = sim.sim_trade(args(symbol="DOWN", side="short", stop_pct=16, target_pct=40, horizon="20d"))
        self.assertTrue(any(x.startswith("FAIL stop is 16.0% above") for x in r["reasons"]))
        # a bar whose high spikes 5% hits a 3% short stop even though closes never move
        rel = sim.rel_moves(sim._fixture_rows([[100, 105, 99.5, 100]] * 200), "1d", False)
        res = sim.run_bootstrap(rel, 5, [math.log(1.03)] * 5, [math.log(0.94)] * 5, False, 200, random.Random(1))
        self.assertTrue(all(k == 2 for k, *_ in res))

    def test_short_crypto_rejected(self):
        with self.assertRaises(sim.SimError) as cm:
            sim.sim_trade(args(symbol="BTC-USD", type="crypto", side="short", horizon="24h"))
        self.assertEqual(cm.exception.code, 2)
        self.assertIn("shorts: stocks/ETFs only", str(cm.exception))


class Rank(Base):
    def test_rank_sorted_in_code(self):
        a = sim.build_parser().parse_args(["rank", "--symbols", "RW,UPTR,NOPE,GAPPY,DOWN", "--horizon", "10d",
                                           "--stop-pct", "3", "--target-r", "2", "--paths", "1000"])
        r = sim.sim_rank(a)
        self.assertEqual([x["symbol"] for x in r["skipped"]], ["NOPE"])
        self.assertEqual(r["ranked"][0]["symbol"], "UPTR")
        self.assertEqual(r["ranked"][0]["verdict"], "TAKE")
        keys = [(x["verdict"] != "TAKE", -x["ev_r"], x["p_stop_first"]) for x in r["ranked"]]
        self.assertEqual(keys, sorted(keys))
        self.assertEqual([x["rank"] for x in r["ranked"]], list(range(1, len(r["ranked"]) + 1)))
        self.assertAlmostEqual(r["ranked"][0]["target"] / r["ranked"][0]["entry"], 1.06, places=6)

    def test_rank_atr_stop_bounded(self):
        a = sim.build_parser().parse_args(["rank", "--symbols", "UPTR", "--horizon", "5d", "--stop-atr", "100",
                                           "--paths", "500"])
        self.assertEqual(sim.sim_rank(a)["ranked"][0]["stop_pct"], 15.0)
        a = sim.build_parser().parse_args(["rank", "--symbols", "UPTR,DOWN", "--side", "short", "--horizon", "10d",
                                           "--stop-pct", "3", "--paths", "1000", "--top", "1"])
        r = sim.sim_rank(a)
        self.assertEqual(len(r["ranked"]), 1)
        self.assertEqual(r["ranked"][0]["symbol"], "DOWN")


class Math(unittest.TestCase):
    def test_kelly(self):
        k = sim.kelly(0.45, 2.0)
        self.assertAlmostEqual(k["kelly_full_pct"], 17.5)
        self.assertAlmostEqual(k["half_kelly_pct"], 8.75)
        self.assertFalse(k["capped_by_15pct_rule"])
        k = sim.kelly(0.8, 3.0)
        self.assertEqual(k["recommended_risk_pct"], 15.0)
        self.assertTrue(k["capped_by_15pct_rule"])
        self.assertEqual(sim.kelly(0.3, 1.0)["kelly_full_pct"], 0.0)

    def ruin(self, **kw):
        base = dict(balance=500.0, risk_pct=5.0, win_rate=0.45, payoff=2.0, trades=100, paths=4000,
                    ruin_floor=10.0, sizing="fractional", seed=19, json=True)
        base.update(kw)
        return sim.sim_ruin(type("A", (), base)())

    def test_ruin_all_in(self):
        r = self.ruin(risk_pct=100, win_rate=0.5, payoff=2)
        self.assertGreater(r["p_ruin"], 0.99)

    def test_ruin_small_risk(self):
        r = self.ruin(risk_pct=1, win_rate=0.45, payoff=2)
        self.assertEqual(r["p_ruin"], 0.0)
        self.assertGreater(r["median_end"], 500)

    def test_ruin_negative_edge_fixed(self):
        r = self.ruin(risk_pct=10, win_rate=0.3, payoff=1, sizing="fixed")
        self.assertGreater(r["p_ruin"], 0.9)

    def test_black_scholes_parity(self):
        S, K, T, rr, v = 100, 105, 0.5, 0.04, 0.3
        c = sim.bs_price(S, K, T, rr, v, True)
        p = sim.bs_price(S, K, T, rr, v, False)
        self.assertAlmostEqual(c - p, S - K * math.exp(-rr * T), places=6)
        Sx = sim.bs_inverse_S(c * 0.8, K, T, rr, v, True)
        self.assertAlmostEqual(sim.bs_price(Sx, K, T, rr, v, True), c * 0.8, places=4)


class Portfolio(Base):
    def test_portfolio_var(self):
        pos = os.path.join(self.tmp, "positions.json")
        acc = os.path.join(self.tmp, "account.json")
        with open(pos, "w") as fh:
            json.dump([{"symbol": "UPTR", "type": "stock", "qty": 1, "stop": 1.0},
                       {"symbol": "RW", "type": "stock", "qty": 1}], fh)
        with open(acc, "w") as fh:
            json.dump({"cash": 100.0}, fh)
        a = type("A", (), dict(positions=pos, account=acc, paths=3000, seed=19, json=True))()
        r = sim.sim_portfolio(a)
        self.assertGreater(r["var95_usd"], 0)
        self.assertGreaterEqual(r["cvar95_usd"], r["var95_usd"])
        self.assertEqual(len(r["positions"]), 2)


class TimeBudget(Base):
    def test_budget_respected_and_more_paths(self):
        import time
        t0 = time.time()
        r = sim.sim_trade(args(time_budget=2.0))
        self.assertLess(time.time() - t0, 4.0)
        self.assertEqual(r["stopped_by"], "time")
        self.assertEqual(r["time_budget_s"], 2.0)
        self.assertLess(r["sim_seconds"], 3.0)
        for k in ("bootstrap", "gbm"):
            self.assertGreater(r["paths_run"][k], 4000)
            self.assertEqual(r["methods"][k]["paths_run"], r["methods"][k]["paths"])
        self.assertIn(r["verdict"], ("TAKE", "SKIP"))
        self.assertIn("stopped by time", sim.fmt_trade(r))

    def test_path_cap(self):
        os.environ["SIM_PATH_CAP_TEST"] = "3000"
        try:
            r = sim.sim_trade(args(time_budget=5.0, paths=1000))
        finally:
            del os.environ["SIM_PATH_CAP_TEST"]
        self.assertEqual(r["stopped_by"], "path_cap")
        self.assertEqual(r["paths_run"], {"bootstrap": 3000, "gbm": 3000})

    def test_default_has_no_budget_keys(self):
        r = sim.sim_trade(args())
        for k in ("time_budget_s", "sim_seconds", "stopped_by", "paths_run"):
            self.assertNotIn(k, r)

    def test_bad_budget(self):
        with self.assertRaises(sim.SimError):
            sim.sim_trade(args(time_budget=0.2))

    def test_reservoir_close_to_exact(self):
        rel = [(0.0, 0.004, -0.004, 0.0005 * ((-1) ** i) + 0.0002 * (i % 7 - 3)) for i in range(200)]
        N = 5
        sb, tb = [math.log(0.97)] * N, [math.log(1.06)] * N
        res = sim.run_bootstrap(rel, N, sb, tb, True, 20000, random.Random(3))
        val = lambda j, x, at_open=False: 100 * math.exp(x)
        exact = sim.summarize(res, val, 100.0, 97.0, 106.0)
        acc = sim.Acc(val, 100.0, 97.0, 106.0, False, cap=3000)
        for i in range(0, len(res), 5000):
            acc.add(res[i:i + 5000])
        st = acc.stats()
        self.assertEqual(len(acc.res), 3000)
        for k in ("p_target_first", "p_stop_first", "ev_pct", "ev_r"):
            self.assertEqual(st[k], exact[k])
        for k in ("median_close", "p5", "p95", "var95_pct", "cvar95_pct"):
            self.assertAlmostEqual(st[k], exact[k], delta=max(0.6, abs(exact[k]) * 0.05), msg=k)


class CLI(Base):
    def test_cli_json_and_exit_codes(self):
        env = dict(os.environ, TRADING_SIM_PRICES=self.fix)
        p = subprocess.run([sys.executable, os.path.join(HERE, "sim.py"), "trade", "UPTR", "--stop-pct", "3",
                            "--target-pct", "6", "--horizon", "10d", "--paths", "1000", "--json"],
                           capture_output=True, text=True, env=env)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn(json.loads(p.stdout)["verdict"], ("TAKE", "SKIP"))
        p = subprocess.run([sys.executable, os.path.join(HERE, "sim.py"), "trade", "UPTR", "--stop", "110",
                            "--target", "120", "--entry", "100", "--horizon", "5d"],
                           capture_output=True, text=True, env=env)
        self.assertEqual(p.returncode, 2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
