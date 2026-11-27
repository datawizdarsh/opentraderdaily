// Shared helpers for the OpenTraderDaily dashboard: DOM, formatting, api, toast, tooltip.
// All data text goes into the DOM via textContent.
// Every time shown to the user is Vancouver time (PT). Market logic (sessions, trading dates) stays in New York time.
export const TZ = 'America/Vancouver';
export const TZ_LABEL = 'PT';
export const MARKET_TZ = 'America/New_York';
export const FINAL = new Set(['done', 'error', 'stopped']);
export const RECENT_MS = 90_000;

// ---------------------------------------------------------------- tiny DOM helper
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
export const SVGNS = 'http://www.w3.org/2000/svg';
export function s(tag, attrs, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, String(v));
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}
export const $ = (id) => document.getElementById(id);
export const clear = (el) => { while (el.firstChild) el.firstChild.remove(); return el; };

// ---------------------------------------------------------------- formatting
export const fmtNum = (v, d = 2) => (v == null || v === '' || isNaN(+v)) ? '—' : (+v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
export const fmtMoney = (v) => (v == null || isNaN(+v)) ? '—' : '$' + fmtNum(v, 2);
export const fmtPct = (v, d = 1) => (v == null || isNaN(+v)) ? '—' : (100 * v).toFixed(d) + '%';
export function fmtCompact(v) {
  if (v == null || isNaN(+v)) return '—';
  const n = +v, a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(1) + 'B';
  if (a >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (a >= 1e4) return (n / 1e3).toFixed(1) + 'K';
  return n.toLocaleString('en-US');
}
export function fmtDur(ms) {
  if (ms == null) return '—';
  const sec = Math.round(ms / 1000);
  if (sec < 60) return sec + 's';
  const m = Math.floor(sec / 60), r = sec % 60;
  return m < 60 ? `${m}m ${String(r).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}
export function fmtAgo(iso) {
  if (!iso) return 'never';
  const t = Date.parse(iso);
  if (isNaN(t)) return '—';
  const d = Math.max(0, Date.now() - t) / 1000;
  if (d < 45) return 'just now';
  if (d < 3600) return Math.round(d / 60) + 'm ago';
  if (d < 86400) return Math.round(d / 3600) + 'h ago';
  return Math.round(d / 86400) + 'd ago';
}
export function fmtClock(iso) {
  const t = Date.parse(iso);
  if (isNaN(t)) return '';
  return new Date(t).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }) + ' ' + TZ_LABEL;
}
// wall-clock parts in a time zone (default: market time, New York)
export function nyParts(d = new Date(), tz = MARKET_TZ) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return p;
}
export function nyDate() { const p = nyParts(); return `${p.year}-${p.month}-${p.day}`; }
export const localParts = (d = new Date()) => nyParts(d, TZ);
// the instant at which New York's wall clock reads hh:mm on New York date ymd ("YYYY-MM-DD", default today)
export function etWallTime(hh, mm, ymd = nyDate()) {
  const [y, mo, da] = ymd.split('-').map(Number);
  let t = Date.UTC(y, mo - 1, da, hh, mm);
  for (let i = 0; i < 2; i++) {
    const p = nyParts(new Date(t));
    const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
    t += Date.UTC(y, mo - 1, da, hh, mm) - asUtc;
  }
  return new Date(t);
}
const clockPT = (d) => d.toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });

// ---------------------------------------------------------------- api
export async function api(path, opts = {}) {
  const init = { method: opts.method || 'GET', headers: {} };
  if (opts.body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
  const res = await fetch(path, init);
  let data = null;
  const txt = await res.text();
  try { data = txt ? JSON.parse(txt) : null; } catch { data = { error: txt }; }
  if (!res.ok) {
    const msg = (data && (data.error || data.message)) || `HTTP ${res.status}`;
    const err = new Error(msg); err.status = res.status; throw err;
  }
  return data;
}
export function toast(msg, kind = 'info') {
  const el = h('div', { class: 'toast', dataset: { k: kind }, text: msg });
  $('toasts').append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 7000 : 4000);
}

// ---------------------------------------------------------------- tooltip
export const tip = $('tooltip');
export function showTip(evt, head, rows) {
  clear(tip).append(h('div', { class: 'tt-h', text: head }), ...rows.map(([k, v]) => h('div', { class: 'tt-r' }, h('span', { text: k }), h('b', { text: v }))));
  tip.hidden = false;
  let x, y;
  if (evt && evt.clientX != null && evt.type !== 'focus') { x = evt.clientX; y = evt.clientY; }
  else { const b = evt.target.getBoundingClientRect(); x = b.left + b.width / 2; y = b.top; }
  const w = tip.offsetWidth, ht = tip.offsetHeight;
  tip.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, x + 12)) + 'px';
  tip.style.top = Math.max(8, y - ht - 12) + 'px';
}
export const hideTip = () => { tip.hidden = true; };
export function tipOn(el, head, rows) {
  el.setAttribute('tabindex', '0');
  el.setAttribute('aria-label', `${head}: ${rows.map(([k, v]) => `${k} ${v}`).join(', ')}`);
  const show = (e) => showTip(e, head, rows);
  el.addEventListener('mouseenter', show); el.addEventListener('mousemove', show);
  el.addEventListener('focus', show); el.addEventListener('mouseleave', hideTip); el.addEventListener('blur', hideTip);
}

// ---------------------------------------------------------------- shared bits for Paper Desk / Usage
// cols: [{label, num?, cls?, get(row) -> string|Node|null}]
export function dataTable(cols, rows, opts = {}) {
  return h('div', { class: 'tbl-wrap' + (opts.tall ? ' tall' : '') }, h('table', { class: 'tbl' },
    opts.caption ? h('caption', { class: 'sr-only', text: opts.caption }) : null,
    h('thead', null, h('tr', null, cols.map((c) => h('th', { class: c.num ? 'num' : null, scope: 'col', text: c.label })))),
    h('tbody', null, rows.map((r) => h('tr', { class: opts.rowClass ? opts.rowClass(r) : null }, cols.map((c) => {
      const v = c.get(r);
      return h('td', { class: ((c.num ? 'num ' : '') + (c.cls || '')).trim() || null }, v instanceof Node ? v : (v == null || v === '' ? '—' : String(v)));
    }))))));
}
// status level from a 0..1+ share of a limit: ok < warnAt <= warn < 1 <= bad
export function levelOf(share, warnAt = 2 / 3) { return share >= 1 ? 'bad' : share >= warnAt ? 'warn' : 'ok'; }
export const LEVEL_ICON = { ok: '✓', warn: '!', bad: '✕' };
// horizontal meter against a limit; label text is always shown next to it (never color alone)
export function meter(share, level, label, aria) {
  const pct = Math.max(0, Math.min(1, share || 0)) * 100;
  return h('div', { class: 'meter', dataset: { lv: level }, role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(pct)), 'aria-label': aria || label },
    h('div', { class: 'meter-track' }, h('div', { class: 'meter-fill', style: `width:${pct.toFixed(1)}%` })),
    h('span', { class: 'meter-label' }, h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: LEVEL_ICON[level] || '' }), label));
}
export const signed = (v, d = 2, unit = '') => (v == null || isNaN(+v)) ? '—' : `${+v > 0 ? '+' : +v < 0 ? '−' : ''}${unit}${Math.abs(+v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
export const signedMoney = (v) => signed(v, 2, '$');
export const signedPct = (v, d = 2) => (v == null || isNaN(+v)) ? '—' : signed(v, d) + '%';
// P&L text: sign + arrow + tone (tone is redundant with the sign, never the only cue)
export function pnl(v, text) {
  const n = +v;
  const tone = !isFinite(n) || n === 0 ? 'flat' : n > 0 ? 'up' : 'down';
  return h('span', { class: 'pnl', dataset: { t: tone } }, h('span', { 'aria-hidden': 'true', text: tone === 'up' ? '▲ ' : tone === 'down' ? '▼ ' : '' }), text ?? signedMoney(v));
}
// An ET rule value "14:00" -> the same moment on the Vancouver clock (computed from the tz database, never hardcoded); ISO -> clock PT
export function fmtET(x) {
  if (x == null || x === '') return '—';
  const m = String(x).match(/^(\d{1,2}):(\d{2})$/);
  if (m) return clockPT(etWallTime(+m[1], +m[2])) + ' ' + TZ_LABEL;
  return fmtClock(x) || String(x);
}
// ET rule range ("16:00", "20:00") -> e.g. "1:00–5:00 PM PT"
export function fmtETRange(a, b) {
  const pa = clockPT(etWallTime(...a.split(':').map(Number))), pb = clockPT(etWallTime(...b.split(':').map(Number)));
  const sa = pa.slice(-2), sb = pb.slice(-2);
  return `${sa === sb ? pa.slice(0, -3) : pa}–${pb} ${TZ_LABEL}`;
}
export function fmtWhenET(iso) {
  const t = Date.parse(iso);
  if (isNaN(t)) return '—';
  const d = new Date(t);
  const sameDay = localParts(d).day === localParts().day && Math.abs(Date.now() - t) < 86400e3;
  const day = sameDay ? '' : d.toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' }) + ' ';
  return day + d.toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }) + ' ' + TZ_LABEL;
}
export function fmtIn(iso) {
  const t = Date.parse(iso);
  if (isNaN(t)) return '—';
  const m = Math.round((t - Date.now()) / 60000);
  if (m <= 0) return 'due now';
  return m < 60 ? `in ${m}m` : m < 1440 ? `in ${Math.floor(m / 60)}h ${m % 60}m` : `in ${Math.round(m / 1440)}d`;
}
// width available to a chart inside el (falls back when hidden)
export function widthOf(el, fallback = 640) { const w = el && el.clientWidth; return Math.max(280, Math.round(w || fallback)); }
export function niceStepFn(raw) {
  if (!(raw > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / p;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * p;
}
