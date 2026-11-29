#!/usr/bin/env python3
"""Offline tests for trader-chart (fixtures via TRADER_CHART_PRICES). Run: python3 test_chart.py"""

import calendar
import contextlib
import io
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import chart  # noqa: E402

DAY = 86400


def quiet(argv):
    with contextlib.redirect_stdout(io.StringIO()):
        return chart.main(argv)


def bar(t, o, h, l, c, v=0):
    return {"t": t, "o": o, "h": h, "l": l, "c": c, "v": v}


def daily_rows(n, start_t, fn, vol=1000):
    rows = []
    prev = fn(0)
    for i in range(n):
        c = fn(i)
        rows.append([start_t + i * DAY, prev, max(prev, c) + 0.2, min(prev, c) - 0.2, c, vol + i])
        prev = c
    return rows


class Base(unittest.TestCase):
    def setUp(self):
        base = os.environ.get("TRADER_ANALYSIS_DIR")
        if base:
            os.makedirs(base, exist_ok=True)
        self.tmp = tempfile.mkdtemp(dir=base or None)
        self.old = {k: os.environ.get(k) for k in ("TRADER_ANALYSIS_DIR", "TRADER_CHART_PRICES")}
        os.environ["TRADER_ANALYSIS_DIR"] = os.path.join(self.tmp, "analysis")
        t0 = calendar.timegm((2025, 11, 3, 14, 30, 0))
        trend = daily_rows(300, t0, lambda i: 100 + i * 0.25 + 3 * math.sin(i / 4.0))
        rng = daily_rows(120, t0, lambda i: 100 + 10 * math.sin(2 * math.pi * i / 20.0))
        fx = {"NVDA": {"1d": trend, "meta": {"currency": "USD"}}, "RNG": {"1d": rng}}
        self.fx = os.path.join(self.tmp, "fx.json")
        with open(self.fx, "w", encoding="utf-8") as fh:
            json.dump(fx, fh)
        os.environ["TRADER_CHART_PRICES"] = self.fx

    def tearDown(self):
        for k, v in self.old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(self.tmp, ignore_errors=True)

    def cli(self, *args, code=0):
        p = subprocess.run([sys.executable, os.path.join(HERE, "chart.py")] + list(args) + ["--json"],
                           capture_output=True, text=True, env=os.environ.copy())
        self.assertEqual(p.returncode, code, p.stdout + p.stderr)
        return json.loads(p.stdout)


class Indicators(unittest.TestCase):
    def close(self, got, want, places=6):
        self.assertEqual(len(got), len(want))
        for g, w in zip(got, want):
            if w is None:
                self.assertIsNone(g)
            else:
                self.assertAlmostEqual(g, w, places=places)

    def test_sma(self):
        self.close(chart.sma([1, 2, 3, 4, 5], 3), [None, None, 2, 3, 4])

    def test_ema_seeded_by_sma(self):
        # alpha = 2/(3+1) = 0.5; seed = mean(2,4,6) = 4; then .5*8+.5*4 = 6; .5*4+.5*6 = 5
        self.close(chart.ema([2, 4, 6, 8, 4], 3), [None, None, 4, 6, 5])

    def test_rsi_wilder(self):
        # diffs +1 +1 -1 +2 -1. idx3: ag 2/3 al 1/3 -> 66.667; idx4: ag 10/9 al 2/9 -> 83.333;
        # idx5: ag 20/27 al 13/27 -> 100 - 1300/33
        self.close(chart.rsi([10, 11, 12, 11, 13, 12], 3),
                   [None, None, None, 200 / 3, 250 / 3, 100 - 1300 / 33])

    def test_rsi_flat_and_all_up(self):
        self.assertEqual(chart.rsi([5] * 6, 3)[-1], 50.0)
        self.assertEqual(chart.rsi([1, 2, 3, 4, 5], 3)[-1], 100.0)

    def test_atr_wilder(self):
        bars = [bar(0, 9, 10, 8, 9), bar(1, 9, 11, 9, 10), bar(2, 10, 12, 10, 11.5), bar(3, 11, 11, 7, 8)]
        # TR = 2, 2, 2, 4.5 -> seed mean(2,2,2)=2 at idx2; idx3 (2*2+4.5)/3
        self.assertEqual(chart.true_range(bars), [2, 2, 2, 4.5])
        self.close(chart.atr(bars, 3), [None, None, 2, 8.5 / 3])

    def test_bollinger_population_stdev(self):
        up, mid, lo = chart.bollinger([1, 2, 3], 3, 2.0)
        sd = math.sqrt(2 / 3)
        self.close(mid, [None, None, 2])
        self.close(up, [None, None, 2 + 2 * sd])
        self.close(lo, [None, None, 2 - 2 * sd])

    def test_macd_12_26_9(self):
        xs = [100 + 5 * math.sin(i / 3.0) + i * 0.1 for i in range(80)]

        def ref_ema(v, n):
            a, out = 2 / (n + 1), []
            cur = sum(v[:n]) / n
            out.append(cur)
            for x in v[n:]:
                cur = a * x + (1 - a) * cur
                out.append(cur)
            return out          # out[0] aligns with v[n-1]

        e12, e26 = ref_ema(xs, 12), ref_ema(xs, 26)
        line = [e12[i - 11] - e26[i - 25] for i in range(25, 80)]
        sig = ref_ema(line, 9)
        m, s, h = chart.macd(xs)
        self.assertIsNone(m[24])
        self.assertIsNone(s[32])
        self.close(m[25:], line)
        self.close(s[33:], sig)
        for i in range(33, 80):
            self.assertAlmostEqual(h[i], m[i] - s[i], places=9)
        flat = chart.macd([50.0] * 40)
        self.assertAlmostEqual(flat[0][-1], 0.0)
        self.assertAlmostEqual(flat[1][-1], 0.0)

    def test_vwap_resets_per_ny_date(self):
        d1 = calendar.timegm((2026, 3, 2, 14, 30, 0))     # 09:30 ET (EST)
        d2 = calendar.timegm((2026, 3, 3, 14, 30, 0))
        bars = [bar(d1, 10, 11, 9, 10, 100), bar(d1 + 300, 12, 13, 11, 12, 300),
                bar(d2, 20, 21, 19, 20, 50), bar(d2 + 300, 0, 0, 0, 0, 0)]
        bars[3] = bar(d2 + 300, 22, 23, 21, 22, 150)
        self.close(chart.vwap(bars), [10, 11.5, 20, (20 * 50 + 22 * 150) / 200])

    def test_et_dates_across_dst(self):
        # 2026-03-08 is the DST switch. 03:30 UTC Mar 9 = 23:30 EDT Mar 8.
        self.assertEqual(chart.et_date(calendar.timegm((2026, 3, 9, 3, 30, 0))), "2026-03-08")
        self.assertEqual(chart.et_date(calendar.timegm((2026, 1, 10, 4, 30, 0))), "2026-01-09")

    def test_parse_ind(self):
        self.assertEqual(chart.parse_ind("sma20,rsi14,macd"), ["sma20", "rsi14", "macd"])
        with self.assertRaises(chart.ChartError):
            chart.parse_ind("foo3")


class Levels(Base):
    def test_synthetic_range(self):
        res = self.cli("levels", "RNG")
        sw = [x for x in res["levels"] if x["kind"] in ("support", "resistance")]
        r = max((x for x in sw if x["kind"] == "resistance"), key=lambda x: x["strength"])
        s = max((x for x in sw if x["kind"] == "support"), key=lambda x: x["strength"])
        self.assertAlmostEqual(r["price"], 110.2, delta=0.6)
        self.assertAlmostEqual(s["price"], 89.8, delta=0.6)
        self.assertGreaterEqual(r["touches"], 4)
        self.assertGreaterEqual(s["touches"], 4)
        self.assertLessEqual(len([x for x in sw if x["kind"] == "support"]), 3)
        kinds = {x["kind"] for x in res["levels"]}
        self.assertTrue({"pdh", "pdl", "pdc", "52wh", "52wl"} <= kinds)
        prices = [x["price"] for x in res["levels"]]
        self.assertEqual(prices, sorted(prices, reverse=True))

    def test_pivots_fractal(self):
        hs = [1, 2, 5, 2, 1, 2, 3, 2, 1]
        bars = [bar(i, h, h, h - 0.5, h) for i, h in enumerate(hs)]
        highs = [(i, p) for i, p, k in chart.pivots(bars) if k == "high"]
        self.assertEqual(highs, [(2, 5), (6, 3)])


class Bars(Base):
    def test_bars_and_indicators(self):
        res = self.cli("bars", "NVDA", "--interval", "1d", "--range", "1y")
        for k in ("symbol", "interval", "tz", "currency", "bars", "last", "prev_close"):
            self.assertIn(k, res)
        self.assertEqual(res["tz"], "America/New_York")
        self.assertEqual(set(res["bars"][0]), {"t", "o", "h", "l", "c", "v"})
        self.assertEqual(res["prev_close"], res["bars"][-2]["c"])
        ind = self.cli("indicators", "NVDA", "--interval", "1d", "--range", "1y",
                       "--ind", "sma20,rsi14,macd,bb20,atr14,vwap")
        self.assertEqual(set(ind["series"]["macd"]), {"macd", "signal", "hist"})
        self.assertEqual(set(ind["series"]["bb20"]), {"upper", "mid", "lower"})
        self.assertEqual(ind["series"]["vwap"], [])           # daily: no vwap
        closes = [b["c"] for b in ind["bars"]]
        self.assertAlmostEqual(ind["series"]["sma20"][-1]["v"], sum(closes[-20:]) / 20, places=3)
        self.assertEqual(ind["series"]["sma20"][0]["t"], ind["bars"][19]["t"])

    def test_bad_input(self):
        self.assertIn("error", self.cli("indicators", "NVDA", "--ind", "zzz", code=2))
        self.assertIn("error", self.cli("bars", "NOPE", code=1))


class Store(Base):
    def test_annotate_clear_limit(self):
        a = self.cli("annotate", "NVDA", "--kind", "level", "--price", "180.5", "--text", "breakout line",
                     "--color", "resistance", "--author", "tradingbot")
        self.assertEqual(a["added"]["price"], 180.5)
        self.assertIsNone(a["added"]["time"])
        m = self.cli("annotate", "NVDA", "--kind", "marker", "--price", "170", "--time", "2026-03-02T10:00")
        self.assertEqual(m["added"]["time"], calendar.timegm((2026, 3, 2, 15, 0, 0)))
        self.cli("annotate", "NVDA", "--kind", "bogus", "--price", "1", code=2)
        self.cli("annotate", "NVDA", "--kind", "note", "--price", "-1", code=2)
        lst = self.cli("annotations", "NVDA")["annotations"]
        self.assertEqual(len(lst), 2)
        c = self.cli("clear", "NVDA", "--id", lst[0]["id"])
        self.assertEqual(c["removed"], 1)
        self.assertEqual(len(c["annotations"]), 1)
        self.cli("clear", "NVDA", "--id", "nothere", code=2)
        for i in range(55):
            quiet(["annotate", "NVDA", "--kind", "level", "--price", str(100 + i), "--json"])
        lst = self.cli("annotations", "NVDA")["annotations"]
        self.assertEqual(len(lst), 50)
        self.assertEqual(lst[-1]["price"], 154)
        self.assertEqual(lst[0]["price"], 105)       # oldest dropped
        self.assertEqual(self.cli("clear", "NVDA")["removed"], 50)
        self.assertEqual(self.cli("annotations", "NVDA")["annotations"], [])
        self.assertFalse(os.path.exists(os.path.join(os.environ["TRADER_ANALYSIS_DIR"], ".lock")))

    def test_save_analysis_keeps_20(self):
        for i in range(23):
            quiet(["save-analysis", "NVDA", "--text", "take %d" % i, "--bias", "bullish",
                        "--author", "tradingbot", "--json"])
        lst = self.cli("analysis", "NVDA")["analyses"]
        self.assertEqual(len(lst), 20)
        self.assertEqual(lst[0]["text"], "take 3")
        self.assertEqual(lst[-1]["text"], "take 22")
        self.cli("save-analysis", "NVDA", "--text", "x", "--bias", "moon", code=2)
        self.assertTrue(os.path.exists(os.path.join(os.environ["TRADER_ANALYSIS_DIR"], "NVDA.json")))


class Snapshot(Base):
    def test_snapshot_compact(self):
        long = "very long note " * 40
        for i in range(5):
            quiet(["annotate", "NVDA", "--kind", "level", "--price", str(170 + i), "--text", long[:480],
                        "--author", "claude", "--json"])
        quiet(["save-analysis", "NVDA", "--text", "long analysis " * 280, "--bias", "bearish", "--json"])
        s = self.cli("snapshot", "NVDA")
        self.assertLessEqual(len(s["text"]), chart.SNAPSHOT_MAX)
        for k in ("price", "change_pct", "trend", "rsi14", "macd", "atr_pct", "levels", "vol_vs_20d",
                  "annotations", "analysis"):
            self.assertIn(k, s)
        self.assertEqual(s["trend"]["state"], "up")
        self.assertIn("sma200", s["trend"])
        self.assertEqual(len(s["annotations"]), 3)
        self.assertIn("Last analysis", s["text"])
        p = subprocess.run([sys.executable, os.path.join(HERE, "chart.py"), "snapshot", "NVDA"],
                           capture_output=True, text=True, env=os.environ.copy())
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertLessEqual(len(p.stdout.strip()), chart.SNAPSHOT_MAX)
        self.assertTrue(p.stdout.startswith("NVDA "))

    def test_snapshot_comma_list(self):
        # agents pass A,B,C; one symbol keeps the single-snapshot shape
        s = self.cli("snapshot", "NVDA,nvda")
        self.assertEqual([x["symbol"] for x in s["snapshots"]], ["NVDA", "NVDA"])
        self.assertEqual(s["errors"], [])
        self.assertEqual(s["text"].count("NVDA "), 2)
        self.assertIn("trend", self.cli("snapshot", "NVDA"))
        with self.assertRaises(SystemExit):
            chart.build_parser().parse_args(["snapshot", "NVDA,$$"])


class BiasInference(unittest.TestCase):
    """An agent that splits save-analysis over lines loses --bias; infer it from the text."""

    def test_explicit_bias_label(self):
        self.assertEqual(chart.infer_bias("Trend down | bias: bearish | wait"), "bearish")

    def test_single_keyword(self):
        self.assertEqual(chart.infer_bias("Looks bullish above 150"), "bullish")

    def test_conflicting_keywords_are_neutral(self):
        self.assertEqual(chart.infer_bias("bullish setup but bearish macro"), "neutral")

    def test_word_boundary(self):
        self.assertEqual(chart.infer_bias("unbullishness"), "neutral")


if __name__ == "__main__":
    unittest.main()
