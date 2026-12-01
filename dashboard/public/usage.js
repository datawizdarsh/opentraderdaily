// Usage tab (gold-glass design): same /api/usage data, new layout — hero with the local-share ring,
// cost-per-day columns, an engine split bar with token breakdowns, and per-kind rows with meters.
import { h, $, clear, fmtCompact, api, dataTable } from './lib.js';
import { onTab, currentTab } from './tabs.js';

const U = { data: null, err: null, dirty: true };
let timer = null;
const tok = (t) => t == null ? 0 : typeof t === 'number' ? t : +(t.total ?? 0) || 0;
const money = (v) => v == null || isNaN(+v) ? '—' : '$' + (+v).toFixed(+v >= 100 ? 0 : 2);
const dayLabel = (iso) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const KIND = { tradingbot: 'Trading cycles', phil: 'Phil cycles', 'phil-pm': 'Phil · Polymarket cycles', 'tradingbot-study': 'Study sessions', 'tradingbot-analysis': 'Chart analysis', skill: 'Skill runs', orchestrate: 'Master brain', 'hermes-dev': 'Dev runs' };

export function initUsage() {
  onTab((t) => { if (t === 'usage') { if (U.dirty) load(); if (!CC.data && !CC.busy) loadCC(); } });
  $('usage-refresh').addEventListener('click', () => { load(); loadCC(); });
  if (currentTab() === 'usage') { load(); loadCC(); }
}
export function usageOnRun(run, prev) {
  if (!run || (prev && prev.status === run.status)) return;
  clearTimeout(timer);
  timer = setTimeout(() => { if (currentTab() === 'usage') load(); else U.dirty = true; }, 1500);
}
async function load() {
  U.dirty = false;
  try { U.data = await api('/api/usage'); U.err = null; } catch (e) { U.err = e.message; }
  render();
}

function render() {
  const d = U.data;
  if (!d) { $('u-p').textContent = U.err ? `Could not load usage: ${U.err}` : 'Loading…'; return; }
  const cT = tok(d.claude.tokens), hT = tok(d.hermes.tokens), all = cT + hT;
  const local = all ? (hT / all) * 100 : 0;
  $('u-spent').textContent = money(d.claude.costUsd);
  $('u-chip').textContent = `${d.byDay.length} day${d.byDay.length === 1 ? '' : 's'} of saved runs`;
  $('u-runs').textContent = String(d.claude.runs + d.hermes.runs);
  $('u-tok').textContent = fmtCompact(all);
  $('u-today').textContent = money(d.today.claude.costUsd);
  $('u-local').textContent = Math.round(local) + '%';
  setTimeout(() => { $('u-ring').style.strokeDasharray = `${local} 100`; }, 400);

  // cost per day
  const box = clear($('usage-cost'));
  const max = Math.max(...d.byDay.map((x) => x.claudeCostUsd), 0.01);
  d.byDay.forEach((x, i) => {
    const pct = (x.claudeCostUsd / max) * 100;
    const bar = h('i', { class: x.claudeCostUsd ? '' : 'zero', style: `height:${Math.max(pct, 3)}%;animation-delay:${0.3 + i * 0.08}s`, title: `${dayLabel(x.date)} · ${money(x.claudeCostUsd)} · ${x.runs} runs` },
      h('b', { text: money(x.claudeCostUsd) }));
    box.append(h('div', { class: 'u-bar' }, bar, h('span', { text: dayLabel(x.date) })));
  });
  $('ucost-sub').textContent = `${money(d.claude.costUsd)} over ${d.byDay.length} days · hatched = $0`;

  // engines
  const eng = clear($('usage-tokens'));
  const bd = (t) => h('dl', {}, ...[['input', t.input], ['output', t.output], ['cache read', t.cacheRead], ['cache write', t.cacheWrite]]
    .flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: fmtCompact(v || 0) })]));
  eng.append(
    h('div', { class: 'u-split', role: 'img', 'aria-label': `Hermes ${Math.round(local)}%, Claude ${100 - Math.round(local)}% of tokens` },
      h('i', { class: 'h', style: `width:${local}%` }), h('i', { class: 'c', style: `width:${100 - local}%` })),
    h('div', { class: 'u-eng' },
      h('div', {}, h('small', {}, h('span', { class: 'u-key', style: 'background:#cfae62' }), 'Hermes · local model'), h('b', { text: fmtCompact(hT) }), h('small', { text: `${d.hermes.runs} runs · $0` }), bd(d.hermes.tokens)),
      h('div', {}, h('small', {}, h('span', { class: 'u-key', style: 'background:rgba(240,160,110,.8)' }), 'Claude Code'), h('b', { text: fmtCompact(cT) }), h('small', { text: `${d.claude.runs} runs · ${money(d.claude.costUsd)}` }), bd(d.claude.tokens))));
  $('utok-sub').textContent = `${fmtCompact(all)} tokens in total`;

  // by kind
  const rows = clear($('usage-kinds'));
  const kmax = Math.max(...d.byKind.map((k) => k.tokens), 1);
  d.byKind.forEach((k, i) => {
    const c = k.engine === 'hermes' ? 'linear-gradient(90deg,#8f7031,#cfae62)' : 'rgba(240,160,110,.75)';
    rows.append(h('div', { class: 'u-row', style: `animation-delay:${0.2 + i * 0.07}s` },
      h('div', { class: 'k' }, KIND[k.kind] || k.kind, h('small', { text: `${k.kind} · ${k.engine === 'hermes' ? 'Hermes' : 'Claude'}` })),
      h('div', { class: 'm' }, h('i', { style: `width:${(k.tokens / kmax) * 100}%;background:${c};animation-delay:${0.35 + i * 0.07}s` })),
      h('div', { class: 'n', text: `${k.runs} runs` }),
      h('div', { class: 'n', text: fmtCompact(k.tokens) }),
      h('div', { class: 'n cost', text: k.costUsd ? money(k.costUsd) : '$0' })));
  });
}

// ---- Claude Code on this project (GET /api/usage/claude-code, local ~/.claude logs; loaded lazily, separate from /api/usage)
const CC = { data: null, err: null, busy: false };
async function loadCC() {
  if (CC.busy) return;
  CC.busy = true;
  if (!CC.data) clear($('usage-cc')).append(h('p', { class: 'empty', text: 'Reading the Claude Code logs…' }));
  try { CC.data = await api('/api/usage/claude-code'); CC.err = null; } catch (e) { CC.err = e.message; }
  CC.busy = false;
  renderCC();
}
const MODEL_FAMILY = (m) => /opus/i.test(m) ? 'Opus' : /sonnet/i.test(m) ? 'Sonnet' : /haiku/i.test(m) ? 'Haiku' : m;
const ptStart = (iso) => { const d = new Date(iso); return isNaN(d) ? '—' : d.toLocaleString('en-US', { timeZone: 'America/Vancouver', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' PT'; };
function renderCC() {
  const box = clear($('usage-cc'));
  const d = CC.data;
  if (!d) { box.append(h('p', { class: 'empty', text: CC.err ? `Could not read Claude Code usage: ${CC.err}` : 'Loading…' })); return; }
  const t = d.totals || {};
  $('ucc-sub').textContent = `${t.sessions ?? 0} sessions · ${fmtCompact(t.responses ?? 0)} responses · ${fmtCompact(tok(t.tokens))} tokens`;
  box.append(
    h('div', { class: 'hero-stats' },
      h('div', { class: 'hero-stat' }, h('b', { text: money(t.costUsd) }), h('span', { text: 'API-equivalent, all time' })),
      h('div', { class: 'hero-stat' }, h('b', { text: money(d.today?.costUsd) }), h('span', { text: 'today (PT)' }))),
    h('p', { class: 'hint', text: `${d.note || 'API list prices; subscription billing differs.'}${(d.unpriced_models || []).length ? ` · not priced: ${d.unpriced_models.join(', ')}` : ''}` }));

  // cost per day (last 14 days), same bars as above
  const days = (d.byDay || []).slice(-14);
  const bars = h('div', { class: 'u-bars' });
  const max = Math.max(...days.map((x) => x.costUsd), 0.01);
  days.forEach((x, i) => {
    const bar = h('i', { class: x.costUsd ? '' : 'zero', style: `height:${Math.max((x.costUsd / max) * 100, 3)}%;animation-delay:${0.3 + i * 0.05}s`, title: `${dayLabel(x.date)} · ${money(x.costUsd)} · ${x.responses} responses` },
      h('b', { text: money(x.costUsd) }));
    bars.append(h('div', { class: 'u-bar' }, bar, h('span', { text: dayLabel(x.date) })));
  });
  if (days.length) box.append(h('h3', { class: 'group-label', text: 'Cost per day' }), bars);

  // by model
  const models = d.byModel || [];
  const mmax = Math.max(...models.map((m) => m.costUsd || 0), 0.01);
  const rows = h('div', { class: 'u-rows' });
  models.forEach((m, i) => {
    const tt = tok(m.tokens), share = tt ? (Number(m.tokens?.cacheRead) || 0) / tt * 100 : 0;
    rows.append(h('div', { class: 'u-row', style: `animation-delay:${0.2 + i * 0.07}s` },
      h('div', { class: 'k' }, MODEL_FAMILY(m.model), h('small', { text: m.model })),
      h('div', { class: 'm' }, h('i', { style: `width:${((m.costUsd || 0) / mmax) * 100}%;background:linear-gradient(90deg,#8f7031,#cfae62);animation-delay:${0.35 + i * 0.07}s` })),
      h('div', { class: 'n', text: `${Math.round(share)}% cache` }),
      h('div', { class: 'n', text: fmtCompact(tt) }),
      h('div', { class: 'n cost', text: m.costUsd == null ? 'unpriced' : money(m.costUsd) })));
  });
  if (models.length) box.append(h('h3', { class: 'group-label', text: 'By model · cache-read share of tokens' }), rows);

  // recent sessions
  const sess = (d.bySession || []).slice(0, 15);
  if (sess.length) box.append(h('h3', { class: 'group-label', text: 'Recent sessions' }), dataTable([
    { label: 'Session', cls: 'notes-cell', get: (s) => h('span', { class: 'reason-txt', title: s.title || s.sessionId, text: s.title || s.sessionId }) },
    { label: 'Started (PT)', get: (s) => h('span', { class: 'nowrap', text: ptStart(s.start) }) },
    { label: 'Responses', num: true, get: (s) => String(s.responses) },
    { label: '$ incl. subagents', num: true, get: (s) => `${money(s.costUsd)}${s.subagentCostUsd ? ` (${money(s.subagentCostUsd)} sub)` : ''}` },
  ], sess, { caption: 'Recent Claude Code sessions on this project' }));
}
