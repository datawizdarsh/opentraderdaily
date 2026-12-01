#!/usr/bin/env python3
"""TradingBot research: study verified sources and keep cited notes per future desk.

Desks: crypto, stocks, options, etfs, 0dte. Sources: sources.json (allowlist, feeds, curriculum).
Only https URLs on an allowlisted domain are ever fetched, redirects included. A note must cite a
page that `read` fetched in the last 14 days, so every note traces back to text TradingBot read.

Commands (every one takes --json):
  next                               pick this session's desk + topic (rotates desks, then the
                                     topic with the fewest notes); records the pick
  search --query "..." [--limit N]   arXiv quantitative-finance search (titles, abstracts, links)
  feed (--desk D | --name N) [--limit N]   recent items from the verified feeds
  read URL [--max-chars N]           fetch one allowlisted page as plain text (logs the read)
  note --desk D --topic T --source URL --text "..." [--kind K] [--confidence C]
  notes [--desk D] [--limit N]       stored notes, newest first
  digest [--per-desk N]              per-desk counts + latest notes (compact)
  sources                            the allowlist and feeds

Data: <project>/trader/research/ (TRADER_RESEARCH_DIR overrides): notes.jsonl, reads.jsonl, state.json.
Exit codes: 0 ok, 2 rejected, 1 error. Python 3.11 stdlib only.
"""

import argparse
import datetime
import html
import html.parser
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

HERE = os.path.dirname(os.path.abspath(__file__))
DESKS = ("crypto", "stocks", "options", "etfs", "0dte")
KINDS = ("finding", "technique", "risk", "statistic", "definition")
CONFIDENCE = ("low", "medium", "high")
READ_VALID_DAYS = 14
STOPWORDS = {"and", "or", "the", "of", "in", "on", "for", "with", "to", "an", "vs", "versus", "by", "at", "from", "is", "are", "how", "what"}
MAX_BYTES = 4_000_000
UA = "OpenTraderDaily-research/1.0 (local paper-trading study bot)"
TIMEOUT = 25


class Rejected(Exception):
    """Bad input or a rule refusal. Exit 2."""


class ResearchError(Exception):
    """Network, files or environment broke. Exit 1."""


# ---------------------------------------------------------------- paths / io

def project_root():
    return os.path.dirname(os.path.dirname(os.path.dirname(HERE)))


def data_dir():
    d = os.environ.get("TRADER_RESEARCH_DIR")
    return os.path.abspath(d) if d else os.path.join(project_root(), "trader", "research")


def path(name):
    return os.path.join(data_dir(), name)


def now_utc():
    return datetime.datetime.now(datetime.timezone.utc)


def iso_z(d):
    return d.strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(s):
    try:
        return datetime.datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=datetime.timezone.utc)
    except (TypeError, ValueError):
        return None


def load_sources():
    with open(os.path.join(HERE, "sources.json"), encoding="utf-8") as f:
        return json.load(f)


def read_jsonl(name):
    out = []
    try:
        with open(path(name), encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    try:
                        out.append(json.loads(line))
                    except ValueError:
                        pass
    except FileNotFoundError:
        pass
    return out


def append_jsonl(name, row):
    os.makedirs(data_dir(), exist_ok=True)
    with open(path(name), "a", encoding="utf-8") as f:
        f.write(json.dumps(row, ensure_ascii=False) + "\n")


def load_state():
    try:
        with open(path("state.json"), encoding="utf-8") as f:
            s = json.load(f)
            return s if isinstance(s, dict) else {}
    except (FileNotFoundError, ValueError):
        return {}


def save_state(s):
    os.makedirs(data_dir(), exist_ok=True)
    tmp = path("state.json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(s, f, indent=1)
    os.replace(tmp, path("state.json"))


class Lock:
    """Cross-process lock file (O_EXCL). Stale after 60 s."""

    def __enter__(self):
        os.makedirs(data_dir(), exist_ok=True)
        self.p = path(".lock")
        deadline = time.time() + 30
        while True:
            try:
                self.fd = os.open(self.p, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                return self
            except (FileExistsError, PermissionError):
                try:
                    if time.time() - os.path.getmtime(self.p) > 60:
                        os.remove(self.p)
                        continue
                except OSError:
                    pass
                if time.time() > deadline:
                    raise ResearchError("research data is locked (%s)" % self.p)
                time.sleep(0.05)

    def __exit__(self, *exc):
        os.close(self.fd)
        try:
            os.remove(self.p)
        except OSError:
            pass


# ---------------------------------------------------------------- allowlist + http

def norm_url(u):
    """Comparable form: no fragment, no trailing slash, lower-case host."""
    p = urllib.parse.urlsplit((u or "").strip())
    return urllib.parse.urlunsplit((p.scheme.lower(), p.netloc.lower(), p.path.rstrip("/"), p.query, ""))


def domain_of(url, domains=None):
    """The allowlisted domain that `url` belongs to, else None. https only."""
    try:
        p = urllib.parse.urlsplit(url or "")
    except ValueError:
        return None
    if p.scheme != "https" or not p.hostname or p.username or p.password:
        return None
    host = p.hostname.lower().rstrip(".")
    for d in domains if domains is not None else load_sources()["domains"]:
        if host == d or host.endswith("." + d):
            return d
    return None


def require_allowed(url):
    d = domain_of(url)
    if not d:
        raise Rejected("not a verified source: %s (https on an allowlisted domain only; see `research.py sources`)" % url)
    return d


class _AllowlistRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        newurl = urllib.parse.urljoin(req.full_url, newurl)
        if not domain_of(newurl):
            raise Rejected("redirect to an unverified source refused: %s" % newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def http_get(url):
    """(final_url, content_type, body bytes). Only allowlisted URLs; redirects re-checked."""
    require_allowed(url)
    opener = urllib.request.build_opener(_AllowlistRedirects())
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html,application/xhtml+xml,application/xml,application/atom+xml,application/rss+xml;q=0.9,*/*;q=0.5"})
    try:
        with opener.open(req, timeout=TIMEOUT) as r:
            body = r.read(MAX_BYTES + 1)
            return r.geturl(), r.headers.get("Content-Type", ""), body[:MAX_BYTES]
    except urllib.error.HTTPError as e:
        raise ResearchError("HTTP %s from %s" % (e.code, url))
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise ResearchError("fetch failed for %s: %s" % (url, getattr(e, "reason", e)))


def decode(body, ctype):
    m = re.search(r"charset=([\w-]+)", ctype or "", re.I)
    for enc in ([m.group(1)] if m else []) + ["utf-8", "latin-1"]:
        try:
            return body.decode(enc)
        except (LookupError, UnicodeDecodeError):
            continue
    return body.decode("utf-8", "replace")


# ---------------------------------------------------------------- html / feeds

class _Text(html.parser.HTMLParser):
    SKIP = {"script", "style", "noscript", "nav", "header", "footer", "svg", "form", "aside", "button", "select"}
    BLOCK = {"p", "div", "br", "li", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "section", "article", "blockquote", "dd", "dt"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out, self.title, self.skip, self.in_title = [], "", 0, False
        self.meta_desc = ""

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.skip += 1
        elif tag == "title":
            self.in_title = True
        elif tag == "meta":
            a = dict(attrs)
            if (a.get("name") or a.get("property") or "").lower() in ("description", "og:description", "citation_abstract"):
                self.meta_desc = self.meta_desc or (a.get("content") or "")
        if tag in self.BLOCK:
            self.out.append("\n")

    def handle_endtag(self, tag):
        if tag in self.SKIP and self.skip:
            self.skip -= 1
        elif tag == "title":
            self.in_title = False
        if tag in self.BLOCK:
            self.out.append("\n")

    def handle_data(self, data):
        if self.in_title:
            self.title += data
        elif not self.skip:
            self.out.append(data)


def html_to_text(src):
    p = _Text()
    try:
        p.feed(src)
        p.close()
    except Exception:  # malformed markup: keep what was parsed
        pass
    text = "".join(p.out)
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    text = re.sub(r"\n\s*\n+", "\n\n", text).strip()
    return re.sub(r"\s+", " ", p.title).strip(), text, p.meta_desc.strip()


def strip_tags(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s or ""))).strip()


def _local(tag):
    return tag.rsplit("}", 1)[-1].lower() if isinstance(tag, str) else ""


def parse_feed(body):
    """RSS 2.0 / RSS 1.0 / Atom -> [{title, url, published, summary}]."""
    head = body[:4096].decode("utf-8", "ignore")
    if "<!ENTITY" in head:
        raise ResearchError("feed declares XML entities; refused")
    try:
        root = ET.fromstring(body)
    except ET.ParseError as e:
        raise ResearchError("feed is not valid XML: %s" % e)
    items = []
    for el in root.iter():
        if _local(el.tag) not in ("item", "entry"):
            continue
        it = {"title": "", "url": "", "published": "", "summary": ""}
        for c in el:
            n = _local(c.tag)
            txt = (c.text or "").strip()
            if n == "title":
                it["title"] = strip_tags(txt)
            elif n == "link":
                href = c.get("href")
                if href and (c.get("rel") in (None, "alternate")):
                    it["url"] = it["url"] or href.strip()
                elif txt:
                    it["url"] = it["url"] or txt
            elif n == "id" and txt.startswith("http") and not it["url"]:
                it["url"] = txt
            elif n in ("pubdate", "published", "updated", "date") and not it["published"]:
                it["published"] = txt
            elif n in ("description", "summary", "abstract") and not it["summary"]:
                it["summary"] = strip_tags(txt)[:400]
        if it["title"] and it["url"]:
            items.append(it)
    return items


# ---------------------------------------------------------------- commands

def cmd_sources(a):
    s = load_sources()
    feeds = [{k: f[k] for k in ("name", "title", "url", "desks")} for f in s["feeds"]]
    txt = "verified domains: " + ", ".join(s["domains"]) + "\nfeeds:\n" + "\n".join(
        "  %-14s %s  [%s]" % (f["name"], f["title"], ",".join(f["desks"])) for f in feeds)
    return {"ok": True, "domains": s["domains"], "feeds": feeds, "desks": list(DESKS)}, txt


def _counts(notes, key):
    c = {}
    for n in notes:
        c[n.get(key)] = c.get(n.get(key), 0) + 1
    return c


def cmd_next(a):
    s = load_sources()
    with Lock():
        st = load_state()
        hist = st.get("history") or []
        notes = read_jsonl("notes.jsonl")
        last = hist[-1]["desk"] if hist else None
        desk = DESKS[(DESKS.index(last) + 1) % len(DESKS)] if last in DESKS else DESKS[0]
        if a.desk:
            desk = a.desk
        per_topic = _counts([n for n in notes if n.get("desk") == desk], "topic")
        last_pick = {}
        for i, h in enumerate(hist):
            if h.get("desk") == desk:
                last_pick[h.get("topic")] = i
        topics = s["curriculum"][desk]
        topic = min(topics, key=lambda t: (per_topic.get(t, 0), last_pick.get(t, -1), topics.index(t)))
        hist.append({"t": iso_z(now_utc()), "desk": desk, "topic": topic})
        st["history"] = hist[-500:]
        save_state(st)
    feeds = [f["name"] for f in s["feeds"] if desk in f["desks"]]
    res = {"ok": True, "desk": desk, "topic": topic, "notes_on_topic": per_topic.get(topic, 0),
           "notes_on_desk": sum(per_topic.values()), "feeds": feeds,
           "search": 'research.py search --query "%s" --json' % topic}
    return res, "desk %s | topic: %s (%d notes so far) | feeds: %s" % (desk, topic, res["notes_on_topic"], ", ".join(feeds))


def arxiv_query(q, cats):
    # arXiv ANDs every term, so filler words ("and", "of") would empty the results
    words = [w for w in re.findall(r"[A-Za-z0-9][A-Za-z0-9\-]*", q or "")
             if len(w) > 1 and w.lower() not in STOPWORDS][:6]
    if not words:
        raise Rejected("--query needs at least one word")
    terms = " AND ".join("all:%s" % w for w in words)
    return "(%s) AND (%s)" % (" OR ".join("cat:%s" % c for c in cats), terms)


def cmd_search(a):
    s = load_sources()
    limit = max(1, min(10, a.limit))
    params = urllib.parse.urlencode({"search_query": arxiv_query(a.query, s["arxiv_categories"]),
                                     "start": 0, "max_results": limit, "sortBy": "relevance"})
    _, _, body = http_get("https://export.arxiv.org/api/query?" + params)
    items = []
    for it in parse_feed(body):
        url = it["url"].replace("http://", "https://", 1)
        items.append({"title": it["title"], "url": url, "published": it["published"][:10],
                      "summary": it["summary"][:350], "source": "arXiv"})
    txt = "\n".join("%s  %s\n   %s\n   %s" % (x["published"], x["title"], x["url"], x["summary"][:200]) for x in items) or "no results"
    return {"ok": True, "query": a.query, "results": items}, txt


def cmd_feed(a):
    s = load_sources()
    if a.name:
        feeds = [f for f in s["feeds"] if f["name"] == a.name]
        if not feeds:
            raise Rejected("unknown feed %r (see `research.py sources`)" % a.name)
    elif a.desk:
        feeds = [f for f in s["feeds"] if a.desk in f["desks"]]
    else:
        raise Rejected("give --desk D or --name N")
    limit = max(1, min(20, a.limit))
    out, errors = [], []
    for f in feeds:
        try:
            _, _, body = http_get(f["url"])
            items = [dict(it, feed=f["name"]) for it in parse_feed(body)
                     if domain_of(it["url"]) and not re.search(r"\.pdf($|\?)", it["url"], re.I)]
            out.extend(items[:limit])
        except (ResearchError, Rejected) as e:
            errors.append("%s: %s" % (f["name"], e))
    if not out and errors:
        raise ResearchError("; ".join(errors))
    txt = "\n".join("[%s] %s\n   %s" % (x["feed"], x["title"], x["url"]) for x in out) + \
        ("\nerrors: " + "; ".join(errors) if errors else "")
    return {"ok": True, "items": out, "errors": errors}, txt


def cmd_read(a):
    domain = require_allowed(a.url)
    if re.search(r"\.pdf($|\?)", a.url, re.I):
        raise Rejected("PDFs are not supported; read the paper's abstract/landing page instead (e.g. arxiv.org/abs/ID)")
    url = re.sub(r"^https://arxiv\.org/pdf/([\w.\-/]+?)(v\d+)?$", r"https://arxiv.org/abs/\1", a.url)
    final, ctype, body = http_get(url)
    if "pdf" in (ctype or "").lower():
        raise Rejected("that URL serves a PDF; read the abstract/landing page instead")
    title, text, desc = html_to_text(decode(body, ctype))
    if desc and desc not in text[:2000]:
        text = desc + "\n\n" + text
    if len(text) < 200:
        raise Rejected("page has too little readable text (%d chars); pick another source" % len(text))
    max_chars = max(1000, min(20000, a.max_chars))
    row = {"t": iso_z(now_utc()), "url": norm_url(url), "final_url": norm_url(final), "title": title[:300],
           "domain": domain, "chars": len(text)}
    with Lock():
        append_jsonl("reads.jsonl", row)
    clipped = text[:max_chars]
    res = {"ok": True, "url": url, "final_url": final, "title": title, "domain": domain, "chars": len(text),
           "truncated": len(text) > max_chars, "text": clipped}
    return res, "%s\n%s (%s, %d chars%s)\n\n%s" % (title, final, domain, len(text),
                                                   ", truncated" if res["truncated"] else "", clipped)


def find_read(url):
    u = norm_url(url)
    cutoff = now_utc() - datetime.timedelta(days=READ_VALID_DAYS)
    for r in reversed(read_jsonl("reads.jsonl")):
        t = parse_iso(r.get("t"))
        if t and t >= cutoff and u in (r.get("url"), r.get("final_url")):
            return r
    return None


def cmd_note(a):
    domain = require_allowed(a.source)
    text = re.sub(r"\s+", " ", a.text or "").strip()
    topic = re.sub(r"\s+", " ", a.topic or "").strip()
    if not 30 <= len(text) <= 700:
        raise Rejected("--text must be 30-700 characters (one concrete takeaway), got %d" % len(text))
    if not 3 <= len(topic) <= 120:
        raise Rejected("--topic must be 3-120 characters")
    r = find_read(a.source)
    if not r:
        raise Rejected("cite only what you read: run `research.py read %s --json` first (reads count for %d days)"
                       % (a.source, READ_VALID_DAYS))
    with Lock():
        notes = read_jsonl("notes.jsonl")
        key = text.lower()
        for n in notes:
            if n.get("source_url") in (r["url"], r["final_url"]) and (n.get("text") or "").lower() == key:
                raise Rejected("duplicate: %s already stores this takeaway from that source" % n["id"])
        nid = "R%04d" % (1 + max([int(n["id"][1:]) for n in notes if re.match(r"^R\d+$", str(n.get("id")))] or [0]))
        row = {"id": nid, "t": iso_z(now_utc()), "desk": a.desk, "topic": topic, "kind": a.kind,
               "confidence": a.confidence, "text": text, "source_url": r["final_url"] or r["url"],
               "source_title": r.get("title") or "", "source_domain": domain}
        append_jsonl("notes.jsonl", row)
    return {"ok": True, "note": row, "count": len(notes) + 1}, "saved %s [%s] %s" % (nid, a.desk, text[:120])


def cmd_notes(a):
    notes = read_jsonl("notes.jsonl")
    if a.desk:
        notes = [n for n in notes if n.get("desk") == a.desk]
    notes = list(reversed(notes))[:max(1, min(500, a.limit))]
    txt = "\n".join("%s %s [%s/%s] %s  (%s)" % (n["id"], n["t"][:10], n["desk"], n.get("kind"), n["text"][:160],
                                                n.get("source_domain")) for n in notes) or "no notes yet"
    return {"ok": True, "notes": notes}, txt


def cmd_digest(a):
    notes = read_jsonl("notes.jsonl")
    reads = read_jsonl("reads.jsonl")
    hist = load_state().get("history") or []
    per = max(0, min(10, a.per_desk))
    desks = {}
    for d in DESKS:
        dn = [n for n in notes if n.get("desk") == d]
        desks[d] = {"notes": len(dn), "topics": len(_counts(dn, "topic")),
                    "sources": len(_counts(dn, "source_domain")),
                    "latest": [{k: n.get(k) for k in ("id", "t", "topic", "kind", "confidence", "text", "source_url", "source_title", "source_domain")}
                               for n in reversed(dn[-per:])] if per else []}
    res = {"ok": True, "total_notes": len(notes), "total_reads": len(reads), "sessions": len(hist),
           "last_session": hist[-1] if hist else None, "desks": desks}
    lines = ["research: %d notes from %d reads over %d sessions" % (len(notes), len(reads), len(hist))]
    for d, v in desks.items():
        lines.append("%-7s %3d notes, %d topics, %d sources" % (d, v["notes"], v["topics"], v["sources"]))
        lines += ["   %s %s" % (n["id"], n["text"][:140]) for n in v["latest"]]
    return res, "\n".join(lines)


# ---------------------------------------------------------------- playbook / brief (study self-improvement)

OUTCOMES = ("ok", "fail", "stale", "empty", "blocked")
BRIEF_MAX = 3000


def cmd_playbook_add(a):
    if a.facts < 0 or a.seconds < 0:
        raise Rejected("facts and seconds must be >= 0")
    row = {"ts": iso_z(now_utc()), "source": a.source.strip(), "outcome": a.outcome,
           "facts": a.facts, "seconds": round(a.seconds, 2), "note": (a.note or "").strip()[:300]}
    if not row["source"]:
        raise Rejected("--source is empty")
    append_jsonl("playbook.jsonl", row)
    return {"ok": True, "entry": row}, "playbook: %s %s facts=%d" % (row["source"], row["outcome"], a.facts)


def playbook_stats():
    agg = {}
    for r in read_jsonl("playbook.jsonl"):
        s = agg.setdefault(r.get("source", "?"), {"source": r.get("source", "?"), "tries": 0, "ok": 0, "facts": 0, "seconds": 0.0})
        s["tries"] += 1
        s["ok"] += 1 if r.get("outcome") == "ok" else 0
        s["facts"] += int(r.get("facts") or 0)
        s["seconds"] += float(r.get("seconds") or 0)
        s["last_outcome"] = r.get("outcome")
        s["last_note"] = r.get("note", "")
    rows = []
    for s in agg.values():
        n = s["tries"]
        rows.append({"source": s["source"], "tries": n, "ok_rate": round(s["ok"] / n, 2), "avg_facts": round(s["facts"] / n, 2),
                     "avg_seconds": round(s["seconds"] / n, 2), "last_outcome": s["last_outcome"], "last_note": s["last_note"],
                     "_ok": s["ok"]})
    rows.sort(key=lambda r: (-r["ok_rate"], -r["avg_facts"]))
    dead = [r["source"] for r in rows if r["tries"] >= 2 and r["_ok"] == 0]
    for r in rows:
        del r["_ok"]
    return rows, dead


def cmd_playbook_show(a):
    rows, dead = playbook_stats()
    lines = ["%s  tries=%d ok=%.0f%% facts=%.1f sec=%.1f last=%s %s" % (
        r["source"], r["tries"], r["ok_rate"] * 100, r["avg_facts"], r["avg_seconds"], r["last_outcome"], r["last_note"])
        for r in rows] or ["playbook empty"]
    if dead:
        lines.append("DEAD ENDS (skip): " + ", ".join(dead))
    return {"ok": True, "sources": rows, "dead_ends": dead}, "\n".join(lines)


def cmd_brief_set(a):
    text = a.text.strip()
    if not text:
        raise Rejected("--text is empty")
    if len(text) > BRIEF_MAX:
        raise Rejected("brief is %d chars, max %d" % (len(text), BRIEF_MAX))
    row = {"generated_utc": iso_z(now_utc()), "text": text}
    os.makedirs(data_dir(), exist_ok=True)
    with open(path("brief-latest.json"), "w", encoding="utf-8") as f:
        json.dump(row, f, ensure_ascii=False, indent=1)
    append_jsonl("briefs.jsonl", row)
    return {"ok": True, "brief": row}, "brief saved (%d chars)" % len(text)


def cmd_brief_show(a):
    try:
        with open(path("brief-latest.json"), encoding="utf-8") as f:
            row = json.load(f)
    except (FileNotFoundError, ValueError):
        return {"ok": True, "brief": None}, "no brief yet"
    return {"ok": True, "brief": row}, "[%s]\n%s" % (row.get("generated_utc"), row.get("text", ""))


def cmd_suggest_source(a):
    url = a.url.strip()
    if not re.match(r"^https?://", url):
        raise Rejected("--url must be http(s)")
    row = {"ts": iso_z(now_utc()), "url": url, "why": a.why.strip()[:500]}
    append_jsonl("source-suggestions.jsonl", row)
    return {"ok": True, "suggestion": row}, "suggested (a human must add it to sources.json): %s" % url


COMMANDS = {"sources": cmd_sources, "next": cmd_next, "search": cmd_search, "feed": cmd_feed, "read": cmd_read,
            "note": cmd_note, "notes": cmd_notes, "digest": cmd_digest,
            "playbook-add": cmd_playbook_add, "playbook-show": cmd_playbook_show, "brief-set": cmd_brief_set,
            "brief-show": cmd_brief_show, "suggest-source": cmd_suggest_source}


def build_parser():
    p = argparse.ArgumentParser(prog="research.py", description="TradingBot research notes from verified sources")
    sub = p.add_subparsers(dest="cmd", required=True)

    def add(name, help_):
        sp = sub.add_parser(name, help=help_)
        sp.add_argument("--json", action="store_true")
        return sp

    add("sources", "allowlist and feeds")
    sp = add("next", "pick this session's desk and topic")
    sp.add_argument("--desk", choices=DESKS)
    sp = add("search", "arXiv quantitative-finance search")
    sp.add_argument("--query", required=True)
    sp.add_argument("--limit", type=int, default=6)
    sp = add("feed", "recent items from verified feeds")
    sp.add_argument("--desk", choices=DESKS)
    sp.add_argument("--name")
    sp.add_argument("--limit", type=int, default=6)
    sp = add("read", "fetch one allowlisted page as text")
    sp.add_argument("url")
    sp.add_argument("--max-chars", type=int, default=8000)
    sp = add("note", "store one cited takeaway")
    sp.add_argument("--desk", choices=DESKS, required=True)
    sp.add_argument("--topic", required=True)
    sp.add_argument("--source", required=True)
    sp.add_argument("--text", required=True)
    sp.add_argument("--kind", choices=KINDS, default="finding")
    sp.add_argument("--confidence", choices=CONFIDENCE, default="medium")
    sp = add("notes", "stored notes")
    sp.add_argument("--desk", choices=DESKS)
    sp.add_argument("--limit", type=int, default=30)
    sp = add("digest", "per-desk summary")
    sp.add_argument("--per-desk", type=int, default=3)
    pb = sub.add_parser("playbook", help="which sources work (study self-improvement)")
    pbs = pb.add_subparsers(dest="sub", required=True)
    sp = pbs.add_parser("add", help="log one fetch attempt")
    sp.add_argument("--source", required=True)
    sp.add_argument("--outcome", choices=OUTCOMES, required=True)
    sp.add_argument("--facts", type=int, required=True)
    sp.add_argument("--seconds", type=float, required=True)
    sp.add_argument("--note")
    pbs.add_parser("show", help="per-source aggregate, best first")
    br = sub.add_parser("brief", help="hand-off brief for Hermes and the trading agents")
    brs = br.add_subparsers(dest="sub", required=True)
    sp = brs.add_parser("set", help="write the latest brief")
    sp.add_argument("--text", required=True)
    brs.add_parser("show", help="print the latest brief")
    sp = add("suggest-source", "suggest a new source (a human edits sources.json)")
    sp.add_argument("--url", required=True)
    sp.add_argument("--why", required=True)
    for grp in (pbs, brs):
        for sp in grp.choices.values():
            sp.add_argument("--json", action="store_true")
    return p


def main(argv=None):
    a = build_parser().parse_args(argv)
    if a.cmd in ("playbook", "brief"):
        a.cmd = a.cmd + "-" + a.sub
    try:
        res, txt = COMMANDS[a.cmd](a)
    except Rejected as e:
        print(json.dumps({"ok": False, "error": str(e)}) if a.json else "REJECTED: %s" % e)
        return 2
    except ResearchError as e:
        print(json.dumps({"ok": False, "error": str(e)}) if a.json else "error: %s" % e)
        return 1
    print(json.dumps(res, ensure_ascii=False, indent=1) if a.json else txt)
    return 0


if __name__ == "__main__":
    sys.exit(main())
