// Usage tab: Claude spend + tokens vs the local TradingBot (Hermes), from /api/usage.
import { h, s, $, clear, FINAL, TZ, fmtNum, fmtCompact, api, tipOn, dataTable, widthOf, niceStepFn } from './lib.js';
import { engineBadge } from './stream.js';
import { onTab, currentTab } from './tabs.js';

const U = { data: null, err: null, dirty: true, loadedAt: 0 };
let timer = null;

export function initUsage() {
  $('usage-refresh').addEventListener('click', load);
  onTab((t) => { if (t === 'usage') { if (Date.now() - U.loadedAt > 60_000) load(); else if (U.dirty) render(); } });
  let lastW = 0;
  window.addEventListener('resize', () => {
    clearTimeout(initUsage._rz);
    initUsage._rz = setTimeout(() => { const w = window.innerWidth; if (w !== lastW && currentTab() === 'usage') { lastW = w; renderCharts(); } }, 200);
  });
  load();
}
export function usageOnRun(run, prev) {
  if (!run) return;
  if ((prev && !FINAL.has(prev.status) && FINAL.has(run.status)) || !prev) { clearTimeout(timer); timer = setTimeout(load, 1500); }
}
async function load() {
  try { U.data = await api('/api/usage'); U.err = null; U.loadedAt = Date.now(); }
  catch (e) { U.err = e.message; }
  if (currentTab() === 'usage') render(); else U.dirty = true;
}

const tok = (t) => t == null ? 0 : typeof t === 'number' ? t : +(t.total ?? 0) || 0;
const money = (v, d) => v == null || isNaN(+v) ? '—' : '$' + (+v).toFixed(d ?? (+v >= 100 ? 0 : 2));
const dayLabel = (iso) => { const d = new Date(iso + 'T12:00:00Z'); return isNaN(d) ? iso : d.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }); };
function days() { return [...(U.data?.byDay || [])].sort((a, b) => String(a.date).localeCompare(String(b.date))); }

function render() {
  U.dirty = false;
  renderTiles();
  renderCharts();
  renderKinds();
}
function tile(label, value, detail, extra) {
  return h('div', { class: 'tile' }, h('div', { class: 'l', text: label }), h('div', { class: 'v' }, value), detail ? h('div', { class: 'd' }, detail) : null, extra || null);
}
function renderTiles() {
  const box = clear($('usage-tiles'));
  if (!U.data) { box.append(U.err ? h('div', { class: 'desk-empty' }, h('strong', { text: 'Usage unavailable' }), U.err) : h('p', { class: 'empty', text: 'Loading…' })); return; }
  const d = U.data, c = d.claude || {}, hm = d.hermes || {}, tc = d.today?.claude || {}, th = d.today?.hermes || {};
  const last7 = days().slice(-7);
  const cost7 = last7.reduce((a, x) => a + (+x.claudeCostUsd || 0), 0);
  const ct = tok(c.tokens), ht = tok(hm.tokens);
  const share = ct + ht ? ct / (ct + ht) : 0;
  const split = h('div', { class: 'split-bar', role: 'img', 'aria-label': `Claude ${fmtCompact(ct)} tokens, TradingBot ${fmtCompact(ht)} tokens` },
    ct ? h('div', { class: 'sb-claude', style: `flex:${share} 1 0` }) : null, ht ? h('div', { class: 'sb-hermes', style: `flex:${1 - share} 1 0` }) : null);
  const runs = (+c.runs || 0) + (+hm.runs || 0);
  box.append(
    tile('Claude cost today', money(tc.costUsd), `${tc.runs ?? 0} Claude run${tc.runs === 1 ? '' : 's'} today`),
    tile('Claude cost · 7 days', money(cost7), last7.length ? `${dayLabel(last7[0].date)} – ${dayLabel(last7[last7.length - 1].date)}` : 'no days yet'),
    tile('Claude cost · all time', money(c.costUsd), `${c.runs ?? 0} runs`),
    h('div', { class: 'tile tile-wide' }, h('div', { class: 'l', text: 'Tokens · all time' }),
      h('div', { class: 'tok-pair' },
        h('span', null, h('i', { class: 'sw sw-claude', 'aria-hidden': 'true' }), 'Claude ', h('b', { text: fmtCompact(ct) })),
        h('span', null, h('i', { class: 'sw sw-hermes', 'aria-hidden': 'true' }), 'TradingBot local ', h('b', { text: fmtCompact(ht) }))),
      split,
      h('div', { class: 'd', text: `today: Claude ${fmtCompact(tok(tc.tokens))} · local ${fmtCompact(tok(th.tokens))}` })),
    tile('Runs', fmtCompact(runs), `${c.runs ?? 0} Claude · ${hm.runs ?? 0} TradingBot · today ${(+tc.runs || 0) + (+th.runs || 0)}`),
  );
  $('usage-sub').textContent = `Claude Code spend and tokens from saved runs. TradingBot runs locally — $0 API cost.`;
}

function renderCharts() {
  const cost = clear($('usage-cost')), tks = clear($('usage-tokens'));
  if (!U.data) return;
  const D = days();
  if (!D.length) {
    cost.append(h('p', { class: 'empty', text: 'No runs yet — costs appear here per day.' }));
    tks.append(h('p', { class: 'empty', text: 'No runs yet.' }));
    $('ucost-sub').textContent = ''; $('utok-sub').textContent = '';
    return;
  }
  const totalCost = D.reduce((a, x) => a + (+x.claudeCostUsd || 0), 0);
  $('ucost-sub').textContent = `${D.length} days · ${money(totalCost)} total`;
  cost.append(barChart(cost, D, [{ key: 'claudeCostUsd', cls: 'bar-claude', label: 'Claude cost' }], { money: true, aria: 'Claude cost per day' }),
    tableView(['Day', 'Claude cost', 'Runs'], D.map((x) => [x.date, money(x.claudeCostUsd, 4), String(x.runs ?? '—')])));
  const tc = D.reduce((a, x) => a + (+x.claudeTokens || 0), 0), th = D.reduce((a, x) => a + (+x.hermesTokens || 0), 0);
  $('utok-sub').textContent = `Claude ${fmtCompact(tc)} · TradingBot local ${fmtCompact(th)}`;
  tks.append(h('div', { class: 'legend' },
    h('span', null, h('i', { class: 'sw-claude' }), 'Claude'), h('span', null, h('i', { class: 'sw-hermes' }), 'TradingBot (Hermes · local)')),
  barChart(tks, D, [{ key: 'claudeTokens', cls: 'bar-claude', label: 'Claude' }, { key: 'hermesTokens', cls: 'bar-hermes', label: 'TradingBot local' }], { aria: 'Tokens per day by engine, stacked' }),
  tableView(['Day', 'Claude tokens', 'TradingBot tokens'], D.map((x) => [x.date, fmtNum(x.claudeTokens || 0, 0), fmtNum(x.hermesTokens || 0, 0)])));
}

// vertical (stacked) bars: thin bars, 2px surface gap between stacked segments, rounded top, per-bar tooltip
function barChart(container, D, series, opts) {
  const W = widthOf(container), H = W < 500 ? 200 : 240, L = opts.money ? 52 : 48, R = 10, T = 18, B = 24;
  const totals = D.map((x) => series.reduce((a, sr) => a + (+x[sr.key] || 0), 0));
  const max = Math.max(...totals, 0) || 1;
  const step = niceStepFn(max / 4);
  const top = Math.ceil(max / step) * step;
  const y = (v) => T + (1 - v / top) * (H - T - B);
  const band = (W - L - R) / D.length;
  const bw = Math.max(4, Math.min(28, band * 0.62));
  const fmtV = (v) => opts.money ? money(v, v < 10 ? 2 : 0) : fmtCompact(Math.round(v));
  const svg = s('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${opts.aria}: ${D.length} days, peak ${fmtV(max)}` });
  for (let v = 0; v <= top + 1e-9; v += step) {
    svg.append(s('line', { class: v === 0 ? 'axis' : 'grid', x1: L, x2: W - R, y1: y(v), y2: y(v) }),
      s('text', { class: 'tick', x: L - 6, y: y(v) + 3.5, 'text-anchor': 'end', text: opts.money ? '$' + fmtNum(v, step < 1 ? 2 : 0) : fmtCompact(v) }));
  }
  const every = Math.ceil(D.length / (W < 500 ? 4 : 7));
  const maxI = totals.indexOf(max);
  D.forEach((x, i) => {
    const cx = L + band * i + band / 2;
    const g = s('g', { class: 'bar-g' });
    let base = 0;
    const segs = series.map((sr) => ({ sr, v: +x[sr.key] || 0 })).filter((q) => q.v > 0);
    segs.forEach((q, k) => {
      const y0 = y(base), y1 = y(base + q.v);
      const isTop = k === segs.length - 1;
      const gap = k > 0 ? 2 : 0; // surface gap between stacked segments
      const hgt = Math.max(1, y0 - y1 - gap);
      const yTop = y1;
      const r = isTop ? Math.min(4, bw / 2, hgt) : 0;
      // rounded top, square bottom (anchored to baseline)
      const xL = cx - bw / 2, xR = cx + bw / 2, yB = yTop + hgt;
      const d = `M${xL},${yB}V${yTop + r}Q${xL},${yTop} ${xL + r},${yTop}H${xR - r}Q${xR},${yTop} ${xR},${yTop + r}V${yB}Z`;
      g.append(s('path', { d, class: q.sr.cls }));
      base += q.v;
    });
    // hit target: the whole column band
    const hit = s('rect', { class: 'hit', x: L + band * i, y: T, width: band, height: H - T - B });
    tipOn(hit, dayLabel(x.date), [...series.map((sr) => [sr.label, fmtV(+x[sr.key] || 0)]), ...(series.length > 1 ? [['total', fmtV(totals[i])]] : []), ['runs', String(x.runs ?? '—')]]);
    hit.addEventListener('focus', () => g.classList.add('on')); hit.addEventListener('blur', () => g.classList.remove('on'));
    hit.addEventListener('mouseenter', () => g.classList.add('on')); hit.addEventListener('mouseleave', () => g.classList.remove('on'));
    svg.append(g);
    if (i === maxI && totals[i] > 0) svg.append(s('text', { class: 'lbl-strong', x: cx, y: y(totals[i]) - 5, 'text-anchor': 'middle', text: fmtV(totals[i]) }));
    if (i === D.length - 1 || (i % every === 0 && D.length - 1 - i >= Math.max(2, every * 0.6))) svg.append(s('text', { class: 'tick', x: cx, y: H - 7, 'text-anchor': 'middle', text: dayLabel(x.date) }));
    svg.append(hit);
  });
  return svg;
}
function tableView(head, rows) {
  return h('details', { class: 'jfile table-view' }, h('summary', null, h('span', { text: 'Table view' })),
    h('div', { class: 'body' }, dataTable(head.map((l, i) => ({ label: l, num: i > 0, get: (r) => r[i] })), rows)));
}

function renderKinds() {
  const box = clear($('usage-kinds'));
  if (!U.data) return;
  const K = [...(U.data.byKind || [])].sort((a, b) => (+b.costUsd || 0) - (+a.costUsd || 0) || (+b.runs || 0) - (+a.runs || 0));
  if (!K.length) { box.append(h('p', { class: 'empty', text: 'No runs yet.' })); return; }
  box.append(dataTable([
    { label: 'Kind', cls: 'sym', get: (k) => k.kind },
    { label: 'Engine', get: (k) => engineBadge({ engine: k.engine, kind: k.kind }) },
    { label: 'Runs', num: true, get: (k) => fmtNum(k.runs || 0, 0) },
    { label: 'Tokens', num: true, get: (k) => fmtCompact(tok(k.tokens)) },
    { label: 'Cost', num: true, get: (k) => k.engine === 'hermes' ? '$0 local' : money(k.costUsd, 4) },
    { label: 'Avg / run', num: true, get: (k) => k.engine === 'hermes' ? '$0' : (k.runs ? money((+k.costUsd || 0) / k.runs, 4) : '—') },
  ], K, { caption: 'Usage by run kind and engine' }));
}
