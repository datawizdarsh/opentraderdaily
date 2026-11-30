// Research page: TradingBot's study notes from verified sources, per future desk, and the hourly study schedule.
// Data via /api/research; study runs via POST /api/research/study; the hourly toggle via POST /api/tradingbot.
// All text through textContent (h()); source links are https URLs the server already checked against the allowlist.
import { h, $, clear, FINAL, fmtWhenET, fmtIn, api, toast } from './lib.js';
import { onTab, currentTab } from './tabs.js';

const DESKS = [['crypto', 'Crypto'], ['stocks', 'Stocks'], ['options', 'Options'], ['etfs', 'ETFs'], ['0dte', '0DTE']];
const R = { data: null, err: null, desk: 'all', dirty: true, busy: false };
let ctx = null, timer = null;

export function initResearch(c) {
  ctx = c;
  onTab((t) => { if (t === 'research' && R.dirty) load(); });
  $('research-refresh').addEventListener('click', load);
  $('research-study').addEventListener('click', studyNow);
  $('research-toggle').addEventListener('click', toggleStudy);
  const seg = $('research-desks');
  for (const [id, label] of [['all', 'All'], ...DESKS]) {
    const input = h('input', { type: 'radio', name: 'research-desk', id: 'rd-' + id, value: id });
    if (id === R.desk) input.checked = true;
    input.addEventListener('change', () => { R.desk = id; renderNotes(); });
    seg.append(input, h('label', { for: 'rd-' + id, id: 'rdl-' + id, text: label }));
  }
  if (currentTab() === 'research') load();
}

export function researchOnRun(run, prev) {
  if (!run || run.kind !== 'tradingbot-study') return;
  if (!prev || FINAL.has(prev.status) !== FINAL.has(run.status)) {
    clearTimeout(timer);
    timer = setTimeout(() => { if (currentTab() === 'research') load(); else R.dirty = true; }, 800);
  }
}
export function researchOnEvent(ev) {
  if (!R.data || !ev.state || !ev.state.study) return;
  R.data.study = ev.state.study;
  renderStatus();
}

export async function studyNow() {
  try {
    const run = await api('/api/research/study', { method: 'POST' });
    toast('Study session started — notes appear here when it ends.', 'ok');
    if (run && run.id) ctx?.onRunStarted?.(run);
  } catch (e) {
    toast(e.status === 409 ? `TradingBot is busy: ${e.message}` : `Could not start a study session: ${e.message}`, 'error');
  }
  load();
}

async function toggleStudy() {
  const on = !(R.data?.study?.enabled);
  try {
    await api('/api/tradingbot', { method: 'POST', body: { studyEnabled: on } });
    toast(on ? 'Hourly study switched on.' : 'Hourly study switched off.', 'ok');
  } catch (e) { toast(`Could not change hourly study: ${e.message}`, 'error'); }
  load();
}

async function load() {
  R.dirty = false;
  try { R.data = await api('/api/research'); R.err = null; }
  catch (e) { R.err = e.message; }
  render();
}

function render() {
  renderTiles();
  renderStatus();
  renderNotes();
}

function renderTiles() {
  const box = clear($('research-tiles'));
  const desks = R.data?.digest?.desks || {};
  for (const [id, label] of DESKS) {
    const d = desks[id] || { notes: 0, topics: 0, sources: 0 };
    box.append(h('div', { class: 'tile' },
      h('div', { class: 'l', text: label }),
      h('div', { class: 'v', text: String(d.notes) }),
      h('div', { class: 'd', text: d.notes ? `${d.topics} topic${d.topics === 1 ? '' : 's'} · ${d.sources} source${d.sources === 1 ? '' : 's'}` : 'no notes yet' })));
    const lab = $('rdl-' + id);
    if (lab) lab.textContent = d.notes ? `${label} ${d.notes}` : label;
  }
  const all = $('rdl-all');
  if (all) all.textContent = R.data?.digest ? `All ${R.data.digest.total_notes}` : 'All';
}

function renderStatus() {
  const s = R.data?.study;
  const el = $('research-status');
  const btn = $('research-toggle');
  if (R.err) { el.textContent = `Could not load research: ${R.err}`; return; }
  if (!s) { el.textContent = ''; return; }
  btn.setAttribute('aria-pressed', s.enabled ? 'true' : 'false');
  btn.textContent = s.enabled ? 'Hourly study: on' : 'Hourly study: off';
  btn.title = s.enabled ? 'Switch off the hourly study sessions' : 'Switch on hourly study sessions (only while the desk is idle)';
  const parts = [];
  if (s.last) parts.push(`last session ${fmtWhenET(s.last)}${s.lastStatus && s.lastStatus !== 'done' ? ` (${s.lastStatus})` : ''}`);
  else parts.push('no study session yet');
  if (s.enabled && s.next) parts.push(`next ${Date.parse(s.next) <= Date.now() + 60_000 ? 'when the desk is idle' : `${fmtWhenET(s.next)} (${fmtIn(s.next)}), if the desk is idle`}`);
  if (!s.enabled) parts.push('hourly study is off');
  if (s.note) parts.push(s.note);
  clear(el).append(parts.join(' · '));
  if (s.lastRunId && ctx?.openRun) {
    el.append(' · ', h('button', { type: 'button', class: 'linklike', onclick: () => ctx.openRun(s.lastRunId), text: 'open last session' }));
  }
}

function renderNotes() {
  const box = clear($('research-notes'));
  if (R.err) { box.append(h('p', { class: 'empty', text: 'Research notes are unavailable right now.' })); return; }
  if (!R.data) { box.append(h('p', { class: 'empty', text: 'Loading…' })); return; }
  if (R.data.installed === false) { box.append(h('p', { class: 'empty', text: 'The trading-research skill is not installed.' })); return; }
  const notes = (R.data.notes || []).filter((n) => R.desk === 'all' || n.desk === R.desk);
  if (!notes.length) {
    box.append(h('p', { class: 'empty', text: R.desk === 'all'
      ? 'No notes yet. TradingBot writes 2-4 cited notes per study session.'
      : `No ${DESKS.find(([id]) => id === R.desk)?.[1] || R.desk} notes yet. Desks take turns, one per session.` }));
    return;
  }
  const deskLabel = Object.fromEntries(DESKS);
  box.append(h('ol', { class: 'rnotes' }, notes.map((n) => h('li', { class: 'rnote' },
    h('p', { class: 'rnote-text', text: n.text || '' }),
    h('p', { class: 'rnote-meta' },
      h('span', { class: 'mono', text: n.id }), ' · ',
      h('span', { text: deskLabel[n.desk] || n.desk }), ' · ',
      h('span', { text: n.kind || 'finding' }), ' · ',
      h('span', { class: 'rnote-conf', dataset: { c: n.confidence || 'medium' }, title: 'How much to trust it: high = official or peer-reviewed, low = abstract only or indirect', text: `${n.confidence || 'medium'} confidence` }), ' · ',
      h('span', { text: n.topic || '' }), ' · ',
      safeLink(n), ' · ',
      h('span', { text: fmtWhenET(n.t) }))))));
}

function safeLink(n) {
  const url = String(n.source_url || '');
  const label = `${n.source_domain || 'source'}${n.source_title ? ': ' + n.source_title.slice(0, 90) : ''}`;
  if (!/^https:\/\//i.test(url)) return h('span', { text: label });
  return h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: label });
}
