"""Polymarket public market data, READ-ONLY. Python stdlib only.

Adapted from core/pmapi.py in https://github.com/bennyjo/phil (Apache-2.0).
Changes from upstream (see NOTICE): HTTP GET only (the POST path and
clob_books were removed), every URL must be on the two public read hosts
below, no keys or auth headers, a neutral User-Agent, the Pearl-Connect
`tradable()` check removed, and untagged markets with clobTokenIds are read
as V1. Nothing here can sign, send or cancel an order: Polymarket's order
endpoints need an API key and a wallet signature, and this module has neither.
"""
import json
import time
import urllib.parse
import urllib.request

GAMMA = "https://gamma-api.polymarket.com"
CLOB = "https://clob.polymarket.com"
ALLOWED_PREFIXES = (GAMMA + "/", CLOB + "/")
UA = {"User-Agent": "opentraderdaily-paper/0.1", "Accept": "application/json"}
TIMEOUT = 20
RETRIES = 3


class ApiError(RuntimeError):
    pass


def _http_get(url):
    """The only network call in the skill: a plain GET to an allowlisted host."""
    if not url.startswith(ALLOWED_PREFIXES):
        raise ApiError("refusing non-allowlisted URL: %s" % url)
    req = urllib.request.Request(url, headers=UA, method="GET")
    with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
        return json.loads(resp.read().decode("utf-8"))


def get_json(url, params=None, retries=None):
    """GET url as JSON. A list value in params repeats the parameter."""
    retries = RETRIES if retries is None else retries
    if params:
        url = url + "?" + urllib.parse.urlencode(params, doseq=True)
    if not url.startswith(ALLOWED_PREFIXES):
        raise ApiError("refusing non-allowlisted URL: %s" % url)
    last = None
    for attempt in range(retries):
        try:
            return _http_get(url)
        except ApiError:
            raise
        except Exception as e:  # noqa: BLE001 - retry, then surface
            last = e
            if attempt + 1 < retries:
                time.sleep(1.5 * (attempt + 1))
    raise ApiError("GET %s failed after %d tries: %s" % (url, retries, last))


# Gamma: "Repeat the parameter as version=v1&version=v2 to include both."
LISTED_VERSIONS = ["v1", "v2"]


def gamma_markets(**params):
    params.setdefault("version", LISTED_VERSIONS)
    return get_json(GAMMA + "/markets", params)


def gamma_market(market_id):
    return get_json("%s/markets/%s" % (GAMMA, urllib.parse.quote(str(market_id), safe="")))


def clob_book(token_id):
    return get_json(CLOB + "/book", {"token_id": token_id})


def _float(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def book_quote(token_id):
    """Best bid/ask of a CLOB token (None if a side is empty), ask levels as
    (price, size in shares) cheapest first, and min_order_size in shares."""
    book = clob_book(token_id)
    bids = [float(b["price"]) for b in book.get("bids", []) or []]
    asks = sorted((float(a["price"]), float(a["size"])) for a in book.get("asks", []) or [])
    return {"bid": max(bids) if bids else None, "ask": asks[0][0] if asks else None,
            "asks": asks, "min_order_size": _float(book.get("min_order_size"))}


def taker_fee_per_share(market, price):
    """Taker fee in USDC per share bought at price (docs.polymarket.com/trading/fees:
    fee = C x feeRate x p x (1 - p)). Raises ValueError when fees are enabled but
    the record has no usable rate, so a fill never assumes zero."""
    if not market.get("feesEnabled"):
        return 0.0
    sched = market.get("feeSchedule") or {}
    rate, exponent = _float(sched.get("rate")), _float(sched.get("exponent", 1))
    if rate is None or exponent is None:
        raise ValueError("feesEnabled but feeSchedule is %r" % (sched,))
    return rate * (price * (1 - price)) ** exponent


SUPPORTED_VERSIONS = {"v1", "v2"}


def market_version(market):
    v = market.get("version")
    if v is None and market.get("clobTokenIds"):
        return "v1"     # paper-only relaxation: untagged legacy records are V1
    return v


def _jsonish(raw):
    if isinstance(raw, str):
        return json.loads(raw)
    return raw


def outcomes(market):
    try:
        out = _jsonish(market.get("outcomes") or "null")
    except (ValueError, TypeError):
        return None
    if isinstance(out, list) and all(isinstance(o, str) for o in out):
        return out
    return None


def outcome_prices(market):
    try:
        raw = _jsonish(market.get("outcomePrices") or "[]")
        return [float(p) for p in raw]
    except (ValueError, TypeError):
        return []


def token_ids(market):
    """CLOB token ids in outcome order, or None when unreadable."""
    version = market_version(market)
    if version not in SUPPORTED_VERSIONS:
        return None
    raw = market.get("positionIds" if version == "v2" else "clobTokenIds")
    try:
        ids = _jsonish(raw)
    except (ValueError, TypeError):
        return None
    outs = outcomes(market)
    if not (isinstance(ids, list) and outs and ids and len(ids) == len(outs)):
        return None
    return [str(i) for i in ids]


def market_tokens(market):
    """Map outcome name -> CLOB token id, or None."""
    ids = token_ids(market)
    if ids is None:
        return None
    return dict(zip(outcomes(market), ids))
