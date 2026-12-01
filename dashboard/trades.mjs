// Pure helpers for the Stock Analysis "Bot trades" panel: OCC option parsing, symbol matching, FIFO round trips.
// No I/O. Fills are the JSONL rows the paper engine writes (one fill per line).

const OCC_RE = /^([A-Z0-9.]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;

/** SPY261130C00734000 -> {underlying:'SPY', expiry:'2026-11-30', right:'C', strike:734}; null if not OCC. */
export function occParse(sym) {
  const m = OCC_RE.exec(String(sym || '').trim().toUpperCase());
  if (!m) return null;
  return { underlying: m[1], expiry: `20${m[2]}-${m[3]}-${m[4]}`, right: m[5], strike: Number(m[6]) / 1000 };
}

/** Exact match, or `loaded` is a plain ticker and tradeSym is an option on it. */
export function matchesSymbol(tradeSym, loaded) {
  const t = String(tradeSym || '').trim().toUpperCase();
  const l = String(loaded || '').trim().toUpperCase();
  if (!t || !l) return false;
  if (t === l) return true;
  if (occParse(l)) return false;
  const o = occParse(t);
  return !!o && o.underlying === l;
}

const num = (v) => (v == null || v === '' || !isFinite(+v) ? null : +v);
const r2 = (v) => Math.round(v * 100) / 100;

/** FIFO pairing per symbol: buy->sell (long), short->cover (short). Partial quantities split lots. */
export function roundTrips(fills) {
  const rows = (Array.isArray(fills) ? fills : []).filter((f) => f && f.symbol && f.t)
    .map((f, i) => ({ f, i, ms: Date.parse(f.t) || 0 }))
    .sort((a, b) => a.ms - b.ms || a.i - b.i).map((x) => x.f);
  const lots = new Map(); // `${symbol}|${dir}` -> [{fill, left}]
  const trips = [];
  for (const f of rows) {
    const side = String(f.side || '').toLowerCase();
    const sym = String(f.symbol).toUpperCase();
    const qty = num(f.qty) ?? 0;
    if (side === 'buy' || side === 'short') {
      const key = sym + '|' + (side === 'buy' ? 'long' : 'short');
      if (!lots.has(key)) lots.set(key, []);
      lots.get(key).push({ fill: f, left: qty });
    } else if (side === 'sell' || side === 'cover') {
      const dir = side === 'sell' ? 'long' : 'short';
      const q = lots.get(sym + '|' + dir) || [];
      let rem = qty;
      while (rem > 1e-12 && q.length) {
        const lot = q[0];
        const take = Math.min(rem, lot.left);
        trips.push(makeTrip(lot.fill, dir, take, f, qty));
        lot.left -= take; rem -= take;
        if (lot.left <= 1e-12) q.shift();
      }
    }
  }
  for (const [key, q] of lots) {
    const dir = key.split('|')[1];
    for (const lot of q) if (lot.left > 1e-12) trips.push(makeTrip(lot.fill, dir, lot.left, null, 0));
  }
  return trips;
}

function makeTrip(en, dir, qty, ex, exQty) {
  const type = en.type || (occParse(en.symbol) ? 'option' : 'stock');
  const mult = type === 'option' ? 100 : 1;
  const ep = num(en.price);
  const xp = ex ? num(ex.price) : null;
  let pnl = null, pnlPct = null;
  if (ex) {
    const rp = num(ex.realized_pnl);
    if (rp != null && exQty > 0) pnl = r2(rp * (qty / exQty));
    else if (ep != null && xp != null) pnl = r2((dir === 'long' ? xp - ep : ep - xp) * qty * mult);
    const pp = num(ex.pnl_pct);
    if (pp != null) pnlPct = pp;
    else if (ep && xp != null) pnlPct = r2(((dir === 'long' ? xp - ep : ep - xp) / ep) * 100);
  }
  return {
    symbol: String(en.symbol).toUpperCase(), type, side: dir, qty,
    entryT: en.t, entryPrice: ep, exitT: ex ? ex.t : null, exitPrice: xp,
    pnl, pnlPct, stop: num(en.stop), target: num(en.target),
    entryReason: en.reason || '', exitReason: ex ? (ex.reason || '') : '', exitTrigger: ex ? (ex.trigger || '') : '',
    open: !ex,
  };
}
