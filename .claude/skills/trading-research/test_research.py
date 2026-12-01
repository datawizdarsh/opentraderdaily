"""Offline tests for research.py (network is replaced by a fake http_get)."""
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
from contextlib import redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import research  # noqa: E402

PAGE = ("<html><head><title>Funding rates and basis</title><script>var x=1</script></head><body><nav>menu</nav>"
        "<h1>Funding rates</h1><p>" + "Perpetual futures funding rates mean-revert and predict short-horizon returns. " * 8 +
        "</p></body></html>").encode()
RSS = b"""<?xml version="1.0"?><rss><channel>
<item><title>Paper A</title><link>https://www.bis.org/publ/work1.htm</link><pubDate>Mon, 23 Nov 2026</pubDate><description>&lt;p&gt;About A&lt;/p&gt;</description></item>
<item><title>Paper PDF</title><link>https://www.bis.org/publ/work2.pdf</link></item>
<item><title>Off-list</title><link>https://blog.example.com/x</link></item>
</channel></rss>"""
ATOM = b"""<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
<entry><title>Variance risk premium</title><id>http://arxiv.org/abs/2609.01183v2</id><published>2026-11-13T00:00:00Z</published><summary>We study VRP.</summary></entry>
</feed>"""


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        os.environ["TRADER_RESEARCH_DIR"] = self.dir
        self.calls = []

        def fake(url):
            research.require_allowed(url)
            self.calls.append(url)
            if "export.arxiv.org" in url:
                return url, "application/atom+xml", ATOM
            if url.endswith(".xml") or url.endswith(".rss") or "feed" in url or url.endswith("wppub.html"):
                return url, "application/rss+xml", RSS
            return url, "text/html; charset=utf-8", PAGE
        self._orig = research.http_get
        research.http_get = fake

    def tearDown(self):
        research.http_get = self._orig
        shutil.rmtree(self.dir, ignore_errors=True)
        os.environ.pop("TRADER_RESEARCH_DIR", None)

    def run_cli(self, *args):
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = research.main(list(args) + ["--json"])
        return code, json.loads(buf.getvalue())


class Allowlist(Base):
    def test_domains(self):
        self.assertEqual(research.domain_of("https://www.federalreserve.gov/x"), "federalreserve.gov")
        self.assertEqual(research.domain_of("https://arxiv.org/abs/1"), "arxiv.org")
        for bad in ("http://arxiv.org/abs/1", "https://arxiv.org.evil.com/x", "https://evilarxiv.org/x",
                    "https://user:pw@arxiv.org/x", "ftp://sec.gov/x", "https://example.com", "not a url"):
            self.assertIsNone(research.domain_of(bad), bad)

    def test_read_rejects_unverified_and_pdf(self):
        code, out = self.run_cli("read", "https://example.com/article")
        self.assertEqual(code, 2)
        self.assertIn("not a verified source", out["error"])
        code, out = self.run_cli("read", "https://www.bis.org/publ/work2.pdf")
        self.assertEqual(code, 2)
        self.assertEqual(self.calls, [])

    def test_redirect_off_list_refused(self):
        h = research._AllowlistRedirects()

        class Req:
            full_url = "https://www.sec.gov/a"
        with self.assertRaises(research.Rejected):
            h.redirect_request(Req(), None, 302, "Found", {}, "https://evil.example.com/b")


class Notes(Base):
    def test_note_requires_a_read(self):
        url = "https://www.bis.org/publ/work1.htm"
        text = "Funding rates mean-revert; extreme positive funding preceded weaker 3-day returns."
        code, out = self.run_cli("note", "--desk", "crypto", "--topic", "funding", "--source", url, "--text", text)
        self.assertEqual(code, 2)
        self.assertIn("read", out["error"])
        code, out = self.run_cli("read", url)
        self.assertEqual(code, 0)
        self.assertEqual(out["title"], "Funding rates and basis")
        self.assertNotIn("var x", out["text"])
        self.assertNotIn("menu", out["text"])
        code, out = self.run_cli("note", "--desk", "crypto", "--topic", "funding", "--source", url + "#sec2",
                                 "--text", text, "--kind", "finding", "--confidence", "high")
        self.assertEqual(code, 0, out)
        self.assertEqual(out["note"]["id"], "R0001")
        self.assertEqual(out["note"]["source_domain"], "bis.org")
        code, out = self.run_cli("note", "--desk", "crypto", "--topic", "funding", "--source", url, "--text", text)
        self.assertEqual(code, 2)
        self.assertIn("duplicate", out["error"])
        code, out = self.run_cli("note", "--desk", "crypto", "--topic", "funding", "--source", url, "--text", "too short")
        self.assertEqual(code, 2)
        code, out = self.run_cli("digest")
        self.assertEqual(out["desks"]["crypto"]["notes"], 1)
        self.assertEqual(out["desks"]["0dte"]["notes"], 0)


class Discovery(Base):
    def test_feed_filters_pdf_and_offlist(self):
        code, out = self.run_cli("feed", "--name", "bis-wp")
        self.assertEqual(code, 0)
        self.assertEqual([x["title"] for x in out["items"]], ["Paper A"])
        self.assertEqual(out["items"][0]["summary"], "About A")

    def test_search_arxiv(self):
        code, out = self.run_cli("search", "--query", "variance risk premium")
        self.assertEqual(code, 0)
        self.assertEqual(out["results"][0]["url"], "https://arxiv.org/abs/2609.01183v2")
        self.assertIn("cat:q-fin.TR", self.calls[0].replace("%3A", ":"))
        q = research.arxiv_query("perpetual futures funding rate and basis", ["q-fin.TR"])
        self.assertNotIn("all:and", q)
        self.assertIn("all:basis", q)

    def test_next_rotates_desks(self):
        desks = [self.run_cli("next")[1]["desk"] for _ in range(6)]
        self.assertEqual(desks, ["crypto", "stocks", "options", "etfs", "0dte", "crypto"])
        self.assertEqual(self.run_cli("next", "--desk", "options")[1]["desk"], "options")

    def test_feed_refuses_entities(self):
        with self.assertRaises(research.ResearchError):
            research.parse_feed(b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><rss/>')


class Playbook(Base):
    def test_playbook_and_dead_ends(self):
        for src, out, f in [("a.com", "ok", 3), ("a.com", "fail", 0), ("b.com", "ok", 5), ("c.com", "empty", 0), ("c.com", "blocked", 0)]:
            self.assertEqual(self.run_cli("playbook", "add", "--source", src, "--outcome", out, "--facts", str(f), "--seconds", "1.5")[0], 0)
        code, r = self.run_cli("playbook", "show")
        self.assertEqual([x["source"] for x in r["sources"]][:2], ["b.com", "a.com"])
        self.assertEqual(r["dead_ends"], ["c.com"])
        self.assertEqual(r["sources"][1]["ok_rate"], 0.5)

    def test_brief(self):
        self.assertIsNone(self.run_cli("brief", "show")[1]["brief"])
        self.assertEqual(self.run_cli("brief", "set", "--text", "watch BTC 60k")[0], 0)
        self.assertEqual(self.run_cli("brief", "show")[1]["brief"]["text"], "watch BTC 60k")
        code, r = self.run_cli("brief", "set", "--text", "x" * 3001)
        self.assertEqual(code, 2)
        self.assertFalse(r["ok"])

    def test_suggest_source_does_not_touch_allowlist(self):
        sp = os.path.join(research.HERE, "sources.json")
        before = open(sp, "rb").read()
        self.assertEqual(self.run_cli("suggest-source", "--url", "https://example.org/x", "--why", "good")[0], 0)
        self.assertEqual(self.run_cli("suggest-source", "--url", "ftp://x", "--why", "bad")[0], 2)
        self.assertEqual(before, open(sp, "rb").read())
        self.assertTrue(os.path.exists(os.path.join(self.dir, "source-suggestions.jsonl")))


if __name__ == "__main__":
    unittest.main()
