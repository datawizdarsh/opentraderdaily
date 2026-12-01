#!/usr/bin/env python3
"""Offline tests for paper.py:  python3 -m unittest test_paper  (run from this folder)

Prices come from a fixture file (TRADER_PAPER_PRICES), the session from
TRADER_PAPER_FORCE_SESSION and the clock from TRADER_PAPER_NOW. No network.
"""

import contextlib
import datetime
import io
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paper  # noqa: E402

OPT = "AAPL261218C00200000"
BASE_PRICES = {"SPY": 100.0, "TSLA": 200.0, "AAPL": 50.0, "KO": 20.0, "MSFT": 400.0, "NVDA": 10.0,
               "BTC-USD": 60000.0, OPT: {"price": 2.00, "ask": 2.10}, "ES=F": 6000.0}


class PaperTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="papertest-")
        self.prices_file = os.path.join(self.tmp, "prices.json")
        self.saved = {k: os.environ.get(k) for k in
                      ("TRADER_PAPER_DIR", "TRADER_PAPER_PRICES", "TRADER_PAPER_FORCE_SESSION", "TRADER_PAPER_NOW")}
        os.environ["TRADER_PAPER_DIR"] = os.path.join(self.tmp, "paper")
        os.environ["TRADER_PAPER_PRICES"] = self.prices_file
        self.set_prices(BASE_PRICES)
        self.session("regular")
        self.at("2026-11-30 10:00")          # a Monday, regular session
        self.ok("init", "--balance", "500")

    def tearDown(self):
        for k, v in self.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(self.tmp, ignore_errors=True)

    # -- helpers
    def set_prices(self, prices, **override):
        p = dict(prices)
        p.update(override)
        with open(self.prices_file, "w") as fh:
            json.dump(p, fh)
        self.prices = p

    def price(self, sym, value):
        p = dict(self.prices)
        p[sym] = value
        self.set_prices(p)

    def session(self, s):
        os.environ["TRADER_PAPER_FORCE_SESSION"] = s

    def at(self, t):
        os.environ["TRADER_PAPER_NOW"] = t

    def run_cli(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = paper.main(list(args) + ["--json"])
        text = out.getvalue().strip()
        return code, (json.loads(text) if text else {}), err.getvalue()

    def ok(self, *args):
        code, obj, err = self.run_cli(*args)
        self.assertEqual(code, 0, "expected exit 0 for %s, got %d: %s %s" % (args, code, obj, err))
        return obj

    def rejected(self, *args, contains=None):
        code, obj, err = self.run_cli(*args)
        self.assertEqual(code, 2, "expected exit 2 for %s, got %d: %s" % (args, code, obj))
        self.assertTrue(obj.get("rejected"))
        if contains:
            self.assertIn(contains, obj["error"])
        return obj

    def buy(self, sym="SPY", dollars="100", stop="90", strategy="swing", *extra):
        return self.ok("buy", sym, "--dollars", dollars, "--stop", stop, "--strategy", strategy,
                       "--reason", "sim TAKE ev_r 0.3 p_stop 0.35 cvar95 8%", *extra)

    def status(self):
        return self.ok("status")

    def trades(self):
        return self.ok("trades", "--limit", "0")["trades"]

    # -- read-only sessions (study / analysis runs)
    def test_readonly_blocks_trading_commands(self):
        self.buy()
        os.environ["TRADER_PAPER_READONLY"] = "1"
        try:
            self.rejected("buy", "QQQ", "--dollars", "50", "--stop", "90", "--strategy", "swing",
                          "--reason", "x", contains="read-only")
            self.rejected("sell", "SPY", "--reason", "x", contains="read-only")
            self.rejected("monitor", contains="read-only")
            self.ok("status")
            self.ok("quote", "SPY,QQQ")
        finally:
            os.environ.pop("TRADER_PAPER_READONLY", None)
        self.assertEqual(len(self.status()["positions"]), 1)

    # -- init
    def test_init(self):
        st = self.status()
        self.assertEqual(st["account"]["cash"], 500)
        self.assertEqual(st["account"]["start_balance"], 500)
        self.assertEqual(st["rules"]["max_loss_pct_per_trade"], 15)
        self.assertEqual(st["open_count"], 0)
        for f in paper.FILES:
            self.assertTrue(os.path.exists(os.path.join(os.environ["TRADER_PAPER_DIR"], f)), f)
        self.rejected("init", "--balance", "500", contains="already exists")
        res = self.ok("init", "--balance", "1000", "--force")
        self.assertTrue(os.path.exists(os.path.join(res["archived"], "account.json")))
        self.assertEqual(self.status()["account"]["cash"], 1000)

    # -- buy
    def test_buy_accepted(self):
        res = self.buy("SPY", "100", "90", "swing", "--target", "120")
        self.assertAlmostEqual(res["trade"]["price"], 100.05)            # 0.05% slippage
        self.assertAlmostEqual(res["position"]["qty"], 0.9995, places=6)   # 6 dp fractional
        self.assertAlmostEqual(res["cash"], 500 - 0.9995 * 100.05, places=2)
        st = self.status()
        self.assertEqual(st["open_count"], 1)
        pos = st["positions"][0]
        self.assertEqual((pos["symbol"], pos["type"], pos["stop"], pos["target"]), ("SPY", "stock", 90, 120))
        self.assertEqual(self.trades()[-1]["side"], "buy")

    def test_reject_no_stop(self):
        code, obj, _ = self.run_cli("buy", "SPY", "--dollars", "100", "--strategy", "swing", "--reason", "x")
        self.assertEqual(code, 2)
        self.assertIn("needs --stop", obj["error"])
        self.assertEqual(self.status()["open_count"], 0)

    def test_reject_stop_16pct(self):
        self.rejected("buy", "SPY", "--dollars", "100", "--stop", "84", "--strategy", "swing", "--reason", "x",
                      contains="max 15% loss")
        self.assertEqual(self.status()["account"]["cash"], 500)

    def test_stop_measured_from_fill_after_slippage(self):
        # 85.00 is exactly 15% under the 100.00 quote but 15.04% under the 100.05 fill -> rejected
        self.rejected("buy", "SPY", "--dollars", "100", "--stop", "85", "--strategy", "swing", "--reason", "x",
                      contains="Lowest allowed stop")
        self.buy("SPY", "100", "85.05")       # 14.99% under the fill -> ok

    def test_rules_file_cannot_raise_the_15pct_cap(self):
        acct_p = os.path.join(os.environ["TRADER_PAPER_DIR"], "account.json")
        with open(acct_p) as fh:
            acct = json.load(fh)
        acct["rules"]["max_loss_pct_per_trade"] = 50
        with open(acct_p, "w") as fh:
            json.dump(acct, fh)
        self.rejected("buy", "SPY", "--dollars", "100", "--stop", "70", "--strategy", "swing", "--reason", "x")

    def test_reject_over_cash(self):
        self.rejected("buy", "SPY", "--dollars", "600", "--stop", "90", "--strategy", "swing", "--reason", "x",
                      contains="more than cash")

    def test_reject_over_max_position_pct(self):
        self.rejected("buy", "SPY", "--dollars", "300", "--stop", "90", "--strategy", "swing", "--reason", "x",
                      contains="max position size")

    def test_reject_max_positions(self):
        for sym, stop in (("SPY", "90"), ("TSLA", "180"), ("AAPL", "45"), ("KO", "18"), ("MSFT", "360")):
            self.buy(sym, "50", stop)
        self.rejected("buy", "NVDA", "--dollars", "50", "--stop", "9", "--strategy", "swing", "--reason", "x",
                      contains="max 5")

    def test_reject_stock_when_closed(self):
        self.session("closed")
        self.rejected("buy", "SPY", "--dollars", "100", "--stop", "90", "--strategy", "swing", "--reason", "x",
                      contains="regular session")
        self.at("2026-11-28 08:00")                   # Saturday: "pre" is not a market-day session
        self.session("pre")
        self.rejected("buy", "SPY", "--dollars", "100", "--stop", "90", "--strategy", "swing", "--reason", "x")

    def test_crypto_buy_while_stocks_closed(self):
        self.session("closed")
        res = self.buy("BTC-USD", "50", "54500", "crypto")
        self.assertAlmostEqual(res["trade"]["price"], 60060.0)              # 0.1% crypto slippage
        self.assertEqual(res["position"]["type"], "crypto")
        self.assertAlmostEqual(res["position"]["qty"], 0.000832, places=6)

    def test_reject_futures_and_wrong_strategy(self):
        self.rejected("buy", "ES=F", "--dollars", "50", "--stop", "5500", "--strategy", "swing", "--reason", "x",
                      contains="future")
        self.rejected("buy", "BTC-USD", "--dollars", "50", "--stop", "55000", "--strategy", "swing", "--reason", "x",
                      contains="crypto")

    # -- modify
    def test_tighten_ok_loosen_rejected(self):
        self.buy("SPY", "100", "90")
        res = self.ok("modify", "SPY", "--stop", "95")
        self.assertEqual(res["position"]["stop"], 95)
        self.rejected("modify", "SPY", "--stop", "92", contains="only move UP")
        self.rejected("modify", "SPY", "--stop", "101", contains="use sell")
        self.assertEqual(self.status()["positions"][0]["stop"], 95)
        self.ok("modify", "SPY", "--target", "130")

    # -- monitor
    def test_monitor_fills_stop(self):
        self.buy("SPY", "100", "90")
        self.price("SPY", 89.0)
        res = self.ok("monitor")
        self.assertEqual(res["actions"][0]["action"], "stop")
        self.assertFalse(res["actions"][0]["gap"])
        t = self.trades()[-1]
        self.assertEqual((t["side"], t.get("trigger")), ("sell", "stop"))
        self.assertNotIn("gap", t)
        self.assertLess(t["realized_pnl"], 0)
        self.assertEqual(self.status()["open_count"], 0)

    def test_monitor_stop_gap_recorded(self):
        self.buy("SPY", "100", "90")
        self.price("SPY", 80.0)                      # gapped through: -20% > the 15% rule
        res = self.ok("monitor")
        self.assertTrue(res["actions"][0]["gap"])
        self.assertTrue(self.trades()[-1]["gap"])

    def test_monitor_fills_target(self):
        self.buy("SPY", "100", "90", "swing", "--target", "110")
        self.price("SPY", 111.0)
        res = self.ok("monitor")
        self.assertEqual(res["actions"][0]["action"], "target")
        self.assertGreater(self.trades()[-1]["realized_pnl"], 0)

    def test_monitor_does_not_fill_stocks_when_closed(self):
        self.buy("SPY", "100", "90")
        self.session("closed")                        # overnight: no stock fills at all
        self.price("SPY", 80.0)
        res = self.ok("monitor")
        self.assertEqual(res["actions"], [])
        self.assertEqual(self.status()["positions"][0]["last"], 80.0)

    def test_monitor_crypto_stop_when_stocks_closed(self):
        self.session("closed")
        self.buy("BTC-USD", "50", "54500", "crypto")
        self.price("BTC-USD", 54000.0)
        self.assertEqual(self.ok("monitor")["actions"][0]["action"], "stop")

    def test_day_flatten_at_1555(self):
        self.buy("SPY", "100", "90", "day")
        self.buy("TSLA", "100", "180", "swing")
        self.at("2026-11-30 15:50")
        self.assertEqual(self.ok("monitor")["actions"], [])
        self.at("2026-11-30 15:55")
        res = self.ok("monitor")
        self.assertEqual([(x["action"], x["symbol"]) for x in res["actions"]], [("flatten", "SPY")])
        self.assertEqual([p["symbol"] for p in self.status()["positions"]], ["TSLA"])

    def test_day_flatten_early_close(self):
        self.at("2026-11-27 11:00")                   # day after Thanksgiving: 13:00 close
        self.buy("SPY", "100", "90", "day")
        self.at("2026-11-27 12:56")
        self.assertEqual(self.ok("monitor")["actions"][0]["action"], "flatten")

    def test_equity_points(self):
        eq_path = os.path.join(os.environ["TRADER_PAPER_DIR"], "equity.jsonl")
        n0 = len(paper.read_jsonl("equity.jsonl"))
        self.assertEqual(n0, 1)                       # init writes the first point
        self.at("2026-11-30 10:01")
        self.ok("monitor")
        self.ok("monitor")                            # same minute: no duplicate
        self.at("2026-11-30 10:02")
        self.ok("monitor")
        with open(eq_path) as fh:
            pts = [json.loads(line) for line in fh if line.strip()]
        self.assertEqual(len(pts), 3)
        self.assertEqual(set(pts[-1]), {"t", "equity", "cash"})

    # -- sell
    def test_sell_realized_pnl(self):
        self.buy("SPY", "100", "90")
        self.price("SPY", 110.0)
        res = self.ok("sell", "SPY", "--reason", "take profit")
        qty = 0.9995
        fill = 110.0 * (1 - 0.0005)
        self.assertAlmostEqual(res["trade"]["price"], fill, places=6)
        self.assertAlmostEqual(res["trade"]["realized_pnl"], round((fill - 100.05) * qty, 2), places=2)
        st = self.status()
        self.assertEqual(st["open_count"], 0)
        self.assertAlmostEqual(st["account"]["realized_pnl"], round((fill - 100.05) * qty, 2), places=2)
        self.assertAlmostEqual(st["account"]["cash"], round(500 + (fill - 100.05) * qty, 2), places=2)

    def test_partial_sell(self):
        self.ok("buy", "SPY", "--qty", "2", "--stop", "90", "--strategy", "swing", "--reason", "x")
        self.ok("sell", "SPY", "--qty", "0.5", "--reason", "trim")
        self.assertAlmostEqual(self.status()["positions"][0]["qty"], 1.5)

    # -- options
    def test_option_multiplier_100(self):
        res = self.ok("buy", OPT, "--dollars", "250", "--stop", "1.80", "--strategy", "options", "--reason", "x")
        self.assertEqual(res["position"]["type"], "option")
        self.assertEqual(res["position"]["qty"], 1)                # whole contracts
        self.assertAlmostEqual(res["trade"]["price"], 2.10)        # ask
        self.assertAlmostEqual(res["cost"], 210.0)                 # 1 x 2.10 x 100
        self.price(OPT, {"price": 2.50})
        sold = self.ok("sell", OPT, "--reason", "x")
        self.assertAlmostEqual(sold["trade"]["realized_pnl"], round((2.50 * 0.99 - 2.10) * 100, 2))

    def test_option_stop_on_premium_and_no_price(self):
        self.rejected("buy", OPT, "--dollars", "250", "--stop", "1.70", "--strategy", "options", "--reason", "x",
                      contains="premium")
        self.price(OPT, {"price": 2.00})                              # no ask -> last + 1%
        res = self.ok("buy", OPT, "--qty", "1", "--stop", "1.75", "--strategy", "options", "--reason", "x")
        self.assertAlmostEqual(res["trade"]["price"], 2.02)
        other = "AAPL261218P00150000"
        self.rejected("buy", other, "--qty", "1", "--stop", "1", "--strategy", "options", "--reason", "x",
                      contains="no price")

    # -- 0DTE exception (70% stop, $200 daily budget)
    def test_zerodte_stop_and_budget(self):
        z1, z2 = "AAPL261130C00200000", "AAPL261130C00210000"
        self.set_prices(dict(BASE_PRICES, **{z1: {"price": 0.40, "ask": 0.40}, z2: {"price": 0.40, "ask": 0.40}}))
        buy = lambda sym, stop, q="1": ("buy", sym, "--qty", q, "--stop", stop, "--strategy", "options", "--reason", "x")
        self.ok(*buy(z1, "0.16"))                                      # 60% loss accepted (cost $40)
        self.ok("sell", z1, "--reason", "x")                           # closed, still counts toward budget
        self.rejected(*buy(z2, "0.10"), contains="0DTE rule is max 70%")   # 75% rejected
        self.rejected(*buy(z2, "0.16", "5"), contains="0DTE budget")   # 40 used + 200 > 200
        self.ok(*buy(z2, "0.16"))                                      # 40 + 40 <= 200

    def test_non_zerodte_option_stop_20pct_still_rejected(self):
        self.rejected("buy", OPT, "--qty", "1", "--stop", "1.60", "--strategy", "options", "--reason", "x",
                      contains="max 15% loss")

    # -- daily rules
    def test_daily_loss_limit_blocks_buys_not_sells(self):
        self.ok("rules", "--set", "max_account_loss_pct=20")   # isolate the daily limit from the account halt
        self.buy("SPY", "200", "90")
        self.buy("TSLA", "100", "180")
        self.price("SPY", 70.0)                       # SPY gaps: about -30% on $200 = -$60 = -12% of the day
        self.ok("monitor")
        st = self.status()
        self.assertTrue(st["day"]["new_entries_blocked"])
        self.assertLessEqual(st["day"]["day_pnl_pct"], -10)
        self.rejected("buy", "KO", "--dollars", "50", "--stop", "18", "--strategy", "swing", "--reason", "x",
                      contains="daily loss limit hit")
        self.ok("sell", "TSLA", "--reason", "sells are never blocked")

    def test_account_halt_sticky_and_human_reset(self):
        self.buy("SPY", "200", "90")
        self.buy("TSLA", "100", "180")
        self.price("SPY", 70.0)                       # gap: about -$60 -> equity about $440 <= $450
        res = self.ok("monitor")
        self.assertIn("halt", [x["action"] for x in res["actions"]])
        st = self.status()
        self.assertTrue(st["account"]["halted"])
        self.assertEqual(st["account"]["halt_level"], 450)
        self.assertGreaterEqual(st["account"]["account_loss_pct"], 10)
        self.assertTrue(st["day"]["account_halted"])
        self.assertTrue(st["day"]["new_entries_blocked"])
        self.assertIn("account loss limit", st["day"]["block_reason"])
        self.rejected("buy", "KO", "--dollars", "20", "--stop", "18", "--strategy", "swing", "--reason", "x",
                      contains="account loss limit")
        self.rejected("buy", "KO", "--dollars", "20", "--stop", "18", "--strategy", "swing", "--reason", "x",
                      "--quota", contains="trading halted")
        self.session("closed")
        self.rejected("buy", "BTC-USD", "--dollars", "20", "--stop", "55000", "--strategy", "crypto",
                      "--reason", "x", contains="trading halted")
        self.session("regular")
        # recovery does not clear it: sticky
        self.price("TSLA", 400.0)
        self.ok("sell", "TSLA", "--reason", "sells always work")
        self.assertGreater(self.status()["account"]["equity"], 450)
        self.assertTrue(self.status()["day"]["account_halted"])
        self.rejected("buy", "KO", "--dollars", "20", "--stop", "18", "--strategy", "swing", "--reason", "x",
                      contains="trading halted")
        # the human-only reset
        self.rejected("rules", "--set", "max_account_loss_pct=0", contains="between 1 and 50")
        self.rejected("rules", "--set", "max_account_loss_pct=60", contains="between 1 and 50")
        self.rejected("rules", "--set", "max_loss_pct_per_trade=50", contains="only these rules")
        res = self.ok("rules", "--set", "max_account_loss_pct=10")
        self.assertTrue(res["cleared_halt"])
        self.assertIsNone(res["halted"])
        self.buy("KO", "20", "18")

    def test_rules_set_still_halted_and_init_force_clears(self):
        self.buy("SPY", "200", "90")
        self.price("SPY", 50.0)
        self.ok("monitor")
        self.assertTrue(self.status()["account"]["halted"])
        res = self.ok("rules", "--set", "max_account_loss_pct=5")    # equity still under the new level
        self.assertTrue(res["halted"])
        self.ok("init", "--balance", "500", "--force")
        self.assertIsNone(self.status()["account"]["halted"])
        self.buy("KO", "20", "18")

    def test_quota(self):
        self.at("2026-11-30 14:30")
        d = self.status()["day"]
        self.assertEqual((d["trades_today"], d["quota_met"], d["quota_due"]), (0, False, True))
        self.buy("SPY", "100", "90", "swing", "--quota")
        self.assertTrue(self.trades()[-1]["quota"])
        d = self.status()["day"]
        self.assertEqual((d["trades_today"], d["quota_met"], d["quota_due"]), (1, True, False))

    def test_profit_protect(self):
        self.buy("SPY", "100", "90")
        self.buy("TSLA", "100", "180")
        self.price("SPY", 120.0)
        self.price("TSLA", 199.0)                     # under water: not raised
        self.at("2026-11-30 15:40")
        self.assertEqual(self.ok("monitor")["actions"], [])
        self.at("2026-11-30 15:46")
        acts = self.ok("monitor")["actions"]
        self.assertEqual(acts[0]["action"], "profit_protect")
        stops = {p["symbol"]: (p["stop"], p["entry"]) for p in self.status()["positions"]}
        self.assertEqual(stops["SPY"][0], stops["SPY"][1])
        self.assertEqual(stops["TSLA"][0], 180)
        self.at("2026-11-30 15:47")
        self.assertEqual(self.ok("monitor")["actions"], [])   # once per day

    # -- extended hours (pre 04:00-09:30, post 16:00-20:00 ET on market days)
    def test_market_extended_flags(self):
        self.session("pre")
        m = self.ok("market")
        self.assertEqual((m["extended_open"], m["stock_trading_open"], m["us_open"]), (True, True, False))
        self.session("closed")
        m = self.ok("market")
        self.assertEqual((m["extended_open"], m["stock_trading_open"]), (False, False))
        self.session("regular")
        m = self.ok("market")
        self.assertEqual((m["extended_open"], m["stock_trading_open"]), (False, True))

    def test_extended_pre_buy_uses_ext_price_and_slippage(self):
        self.session("pre")
        self.at("2026-11-30 08:00")
        self.price("SPY", {"price": 100.0, "ext": 102.0})
        res = self.buy("SPY", "100", "90", "day")              # day allowed in pre
        self.assertAlmostEqual(res["trade"]["price"], 102.0 * 1.0025, places=6)
        self.assertIn("pre", res["trade"]["fill_basis"])

    def test_extended_15pct_checked_on_ext_fill(self):
        self.session("post")
        self.at("2026-11-30 17:00")
        self.price("SPY", {"price": 90.0, "ext": 100.0})       # fill 100.25 -> floor 85.2125
        self.rejected("buy", "SPY", "--dollars", "100", "--stop", "85.2", "--strategy", "swing", "--reason", "x",
                      contains="max 15% loss")
        self.buy("SPY", "100", "85.25")

    def test_extended_post_day_rejected_swing_ok(self):
        self.session("post")
        self.at("2026-11-30 16:30")
        self.price("SPY", {"price": 100.0, "ext": 100.5})
        self.rejected("buy", "SPY", "--dollars", "100", "--stop", "90", "--strategy", "day", "--reason", "x",
                      contains="day trades can't open after the close")
        self.buy("SPY", "100", "90", "swing")

    def test_extended_no_ext_price_and_options_rejected(self):
        self.session("post")
        self.at("2026-11-30 16:30")
        self.rejected("buy", "SPY", "--dollars", "100", "--stop", "90", "--strategy", "swing", "--reason", "x",
                      contains="no extended-hours price")
        self.rejected("buy", OPT, "--qty", "1", "--stop", "1.80", "--strategy", "options", "--reason", "x",
                      contains="options fill only in the regular session")

    def test_extended_hours_rule_off(self):
        acct_p = os.path.join(os.environ["TRADER_PAPER_DIR"], "account.json")
        with open(acct_p) as fh:
            acct = json.load(fh)
        acct["rules"]["extended_hours"] = False
        with open(acct_p, "w") as fh:
            json.dump(acct, fh)
        self.session("pre")
        self.price("SPY", {"price": 100.0, "ext": 101.0})
        self.assertFalse(self.ok("market")["stock_trading_open"])
        self.rejected("buy", "SPY", "--dollars", "100", "--stop", "90", "--strategy", "swing", "--reason", "x")

    def test_monitor_stop_in_post_uses_ext_price(self):
        self.buy("SPY", "100", "90", "swing")                  # regular-session buy at 100.05
        self.session("post")
        self.at("2026-11-30 17:30")
        self.price("SPY", {"price": 99.0, "ext": 89.0})        # after-hours drop through the stop
        res = self.ok("monitor")
        self.assertEqual(res["actions"][0]["action"], "stop")
        t = self.trades()[-1]
        self.assertAlmostEqual(t["price"], 89.0 * (1 - 0.0025), places=6)
        self.assertEqual(t["session"], "post")

    def test_quote_shows_session_price(self):
        self.session("post")
        self.price("SPY", {"price": 100.0, "ext": 101.5})
        q = self.ok("quote", "SPY", "BTC-USD")["quotes"]
        self.assertEqual((q[0]["session"], q[0]["session_price"], q[0]["price"]), ("post", 101.5, 100.0))
        self.assertNotIn("session", q[1])

    def test_clock_extended_early_close(self):
        def sess(ny):
            return paper.clock_market(paper.eastern_to_utc(datetime.datetime.fromisoformat(ny)))["session"]
        self.assertEqual(sess("2026-11-27 16:59"), "post")
        self.assertEqual(sess("2026-11-27 17:01"), "closed")     # early-close post ends 17:00
        self.assertEqual(sess("2026-11-30 19:59"), "post")
        self.assertEqual(sess("2026-11-30 20:01"), "closed")
        self.assertEqual(sess("2026-11-30 04:01"), "pre")

    # -- shorts (stocks/ETFs, regular session, 100% cash collateral; SPY quote 100 -> short fill 99.95)
    def short(self, sym="SPY", dollars="100", stop="110", strategy="swing", *extra):
        return self.ok("short", sym, "--dollars", dollars, "--stop", stop, "--strategy", strategy,
                       "--reason", "sim TAKE ev_r 0.4 p_stop 0.3 cvar95 9%", *extra)

    def test_short_accepted_collateral_and_equity(self):
        res = self.short("SPY", "100", "110", "swing", "--target", "90")
        self.assertAlmostEqual(res["trade"]["price"], 99.95)               # quote - 0.05%
        self.assertEqual((res["trade"]["side"], res["trade"]["position_side"]), ("short", "short"))
        qty = 1.0005
        self.assertAlmostEqual(res["position"]["qty"], qty, places=6)
        self.assertAlmostEqual(res["cash"], round(500 - qty * 99.95, 2), places=2)
        st = self.status()
        pos = st["positions"][0]
        self.assertEqual((pos["side"], pos["stop"], pos["target"]), ("short", 110, 90))
        self.assertEqual(pos["position_side"], "short")
        raw = paper.read_json("positions.json")["SPY"]
        self.assertEqual((raw["position_side"], raw["side"]), ("short", "short"))
        self.assertEqual(st["short_count"], 1)
        # equity = cash + collateral + (entry - last) x qty
        self.assertAlmostEqual(st["account"]["equity"], round(500 + (99.95 - 100.0) * qty, 2), places=2)
        self.price("SPY", 95.0)
        self.ok("monitor")
        st = self.status()
        self.assertAlmostEqual(st["positions"][0]["unrealized_pnl"], round((99.95 - 95.0) * qty, 2), places=2)
        self.assertGreater(st["account"]["equity"], 500)

    def test_short_rejects(self):
        r = ("--strategy", "swing", "--reason", "x")
        code, obj, _ = self.run_cli("short", "SPY", "--dollars", "50", *r)
        self.assertEqual(code, 2)
        self.assertIn("needs --stop", obj["error"])
        self.rejected("short", "SPY", "--dollars", "50", "--stop", "99", *r, contains="ABOVE the fill")
        self.rejected("short", "SPY", "--dollars", "50", "--stop", "116", *r, contains="max 15% loss")
        self.rejected("short", "SPY", "--dollars", "50", "--stop", "114.95", *r, contains="Highest allowed stop")
        self.short("SPY", "50", "114.94")                               # 14.999% above the fill: ok
        self.rejected("short", "TSLA", "--dollars", "50", "--stop", "220", "--target", "205", *r,
                      contains="below the short fill")
        self.rejected("short", "BTC-USD", "--dollars", "50", "--stop", "65000", *r, contains="only stocks/ETFs")
        self.rejected("short", OPT, "--qty", "1", "--stop", "2.3", *r, contains="only stocks/ETFs")
        self.rejected("short", "ES=F", "--qty", "1", "--stop", "6100", *r, contains="only stocks/ETFs")
        self.rejected("short", "TSLA", "--dollars", "150", "--stop", "220", *r, contains="max short position")

    def test_short_regular_session_only(self):
        self.price("SPY", {"price": 100.0, "ext": 100.0})
        for sess in ("pre", "post", "closed"):
            self.session(sess)
            self.rejected("short", "SPY", "--dollars", "50", "--stop", "110", "--strategy", "swing", "--reason", "x",
                          contains="regular session")
        self.session("regular")
        self.short("SPY", "50", "110")
        self.session("post")
        self.rejected("cover", "SPY", "--reason", "x", contains="regular session")

    def test_short_limits_and_conflicts(self):
        self.short("SPY", "50", "110")
        self.short("TSLA", "50", "220")
        self.rejected("short", "AAPL", "--dollars", "50", "--stop", "55", "--strategy", "swing", "--reason", "x",
                      contains="max 2")
        self.buy("KO", "50", "18")
        self.rejected("short", "KO", "--dollars", "50", "--stop", "22", "--strategy", "day", "--reason", "x",
                      contains="already holding KO (long)")
        self.rejected("buy", "SPY", "--dollars", "50", "--stop", "90", "--strategy", "swing", "--reason", "x",
                      contains="already holding SPY (short)")
        self.rejected("sell", "SPY", "--reason", "x", contains="use cover")
        self.rejected("cover", "KO", "--reason", "x", contains="use sell")
        self.assertEqual(self.status()["open_count"], 3)              # shorts count toward max_open_positions

    def test_short_counts_toward_max_open_positions(self):
        for sym, stop in (("SPY", "90"), ("TSLA", "180"), ("AAPL", "45"), ("KO", "18")):
            self.buy(sym, "40", stop)
        self.short("MSFT", "40", "440")
        self.rejected("short", "NVDA", "--dollars", "20", "--stop", "11", "--strategy", "swing", "--reason", "x",
                      contains="max 5")

    def test_cover_realized_pnl_and_partial(self):
        self.ok("short", "SPY", "--qty", "0.8", "--stop", "110", "--strategy", "swing", "--reason", "x")
        self.price("SPY", 90.0)
        res = self.ok("cover", "SPY", "--qty", "0.3", "--reason", "trim")
        fill = 90.0 * 1.0005
        self.assertAlmostEqual(res["trade"]["price"], fill, places=6)
        self.assertEqual((res["trade"]["side"], res["trade"]["position_side"]), ("cover", "short"))
        self.assertAlmostEqual(res["trade"]["realized_pnl"], round((99.95 - fill) * 0.3, 2), places=2)
        self.assertAlmostEqual(self.status()["positions"][0]["qty"], 0.5)
        res = self.ok("cover", "SPY", "--reason", "done")
        st = self.status()
        total = (99.95 - fill) * 0.8
        self.assertEqual(st["open_count"], 0)
        self.assertAlmostEqual(st["account"]["cash"], round(500 + total, 2), places=2)
        self.assertAlmostEqual(st["account"]["realized_pnl"], round(total, 2), places=2)

    def test_short_modify_only_down(self):
        self.short("SPY", "100", "110")
        self.assertEqual(self.ok("modify", "SPY", "--stop", "105")["position"]["stop"], 105)
        self.rejected("modify", "SPY", "--stop", "108", contains="only move DOWN")
        self.rejected("modify", "SPY", "--stop", "99", contains="use cover")
        self.ok("modify", "SPY", "--target", "92")
        self.rejected("modify", "SPY", "--target", "106", contains="below the stop")

    def test_short_monitor_stop_gap_target(self):
        self.short("SPY", "100", "110")
        self.price("SPY", 111.0)
        a = self.ok("monitor")["actions"][0]
        self.assertEqual((a["action"], a["gap"]), ("stop", False))
        t = self.trades()[-1]
        self.assertAlmostEqual(t["price"], 111.0 * 1.0005, places=6)
        self.assertLess(t["realized_pnl"], 0)
        self.price("SPY", 100.0)
        self.short("SPY", "90", "110")
        self.price("SPY", 120.0)                                       # gap through: -20% on the short
        a = self.ok("monitor")["actions"][0]
        self.assertTrue(a["gap"])
        self.assertTrue(self.trades()[-1]["gap"])
        self.price("SPY", 100.0)
        self.short("SPY", "50", "110", "swing", "--target", "90")
        self.price("SPY", 89.0)
        a = self.ok("monitor")["actions"][0]
        self.assertEqual(a["action"], "target")
        self.assertGreater(a["realized_pnl"], 0)

    def test_short_day_flatten(self):
        self.short("SPY", "50", "110", "day")
        self.at("2026-11-30 15:56")
        a = self.ok("monitor")["actions"][0]
        self.assertEqual((a["action"], a["symbol"]), ("flatten", "SPY"))
        self.assertEqual(self.trades()[-1]["side"], "cover")

    def test_short_profit_protect_moves_stop_down(self):
        self.short("SPY", "100", "110")
        self.price("SPY", 95.0)
        self.at("2026-11-30 15:46")
        acts = self.ok("monitor")["actions"]
        self.assertEqual(acts[0]["action"], "profit_protect")
        p = self.status()["positions"][0]
        self.assertEqual(p["stop"], p["entry"])

    def test_short_quota_halt_and_cover_never_blocked(self):
        self.short("TSLA", "100", "220", "swing", "--quota")
        self.assertEqual(self.status()["day"]["trades_today"], 1)
        self.assertTrue(self.trades()[-1]["quota"])
        self.short("SPY", "90", "110")
        self.price("SPY", 160.0)                                      # gaps through: about -$60 -> halt
        acts = [x["action"] for x in self.ok("monitor")["actions"]]
        self.assertIn("halt", acts)
        self.rejected("short", "AAPL", "--dollars", "20", "--stop", "55", "--strategy", "swing", "--reason", "x",
                      contains="trading halted")
        self.price("TSLA", 210.0)
        self.ok("cover", "TSLA", "--reason", "covers are never blocked")

    def test_daily_loss_blocks_shorts(self):
        self.ok("rules", "--set", "max_account_loss_pct=20")
        self.buy("SPY", "200", "90")
        self.price("SPY", 70.0)
        self.ok("monitor")
        self.rejected("short", "TSLA", "--dollars", "50", "--stop", "220", "--strategy", "swing", "--reason", "x",
                      contains="daily loss limit hit")

    # -- concurrency: the dashboard monitor loop and agents run paper.py at the same time
    def test_concurrent_processes(self):
        import subprocess
        script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "paper.py")
        cmds = [["monitor"], ["status"], ["monitor"], ["status"], ["monitor"], ["status"]]
        cmds += [["buy", s, "--dollars", "40", "--stop", str(p * 0.9), "--strategy", "swing", "--reason", "x"]
                 for s, p in (("SPY", 100), ("TSLA", 200), ("AAPL", 50))]
        procs = [subprocess.Popen([sys.executable, script] + c + ["--json"], stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, env=dict(os.environ)) for c in cmds]
        for p in procs:
            out, err = p.communicate(timeout=60)
            self.assertEqual(p.returncode, 0, err)
            json.loads(out)
        st = self.status()
        self.assertEqual(st["open_count"], 3)
        self.assertAlmostEqual(st["account"]["cash"] + sum(x["qty"] * x["entry"] for x in st["positions"]), 500, places=1)
        self.assertFalse(os.path.exists(os.path.join(os.environ["TRADER_PAPER_DIR"], ".lock")))

    # -- clock fallback
    def test_clock_calendar(self):
        def sess(ny):
            return paper.clock_market(paper.eastern_to_utc(datetime.datetime.fromisoformat(ny)))
        self.assertEqual(sess("2026-11-26 11:00")["session"], "closed")          # Thanksgiving
        self.assertEqual(sess("2026-11-27 12:30")["session"], "regular")
        self.assertEqual(sess("2026-11-27 13:30")["session"], "post")            # early close
        self.assertEqual(sess("2026-11-28 12:00")["session"], "closed")          # Saturday
        nxt = sess("2026-11-28 12:00")["next_open"]
        self.assertEqual(paper.to_eastern(nxt).strftime("%Y-%m-%d %H:%M"), "2026-11-30 09:30")


if __name__ == "__main__":
    unittest.main()
