// Paper Desk: TradingBot's persistent memory (per-setup stats, rules of thumb, lessons) and the active mission.
// Data via /api/memory and /api/mission. All text through textContent (h()).
import { h, $, clear, FINAL, fmtAgo, fmtWhenET, fmtIn, fmtNum, api, toast, dataTable } from './lib.js';
import { onTab, currentTab } from './tabs.js';

const M = { mem: null, memErr: null, mission: null, missionErr: null, dirty: true };
let memTimer = null;

export function initMemory() {
  onTab((t) => { if (t === 'paper' && M.dirty) loadMemory(); });
  $('memory-refresh').addEventListener('click', () => { loadMemory(); loadMission(); });
  loadMission();
  if (currentTab() === 'paper') loadMemory();
}
export function memoryOnRun(run, prev) {
  if (!run || run.kind !== 'tradingbot') return;
  if (prev && !FINAL.has(prev.status) && FINAL.has(run.status)) { clearTimeout(memTimer); memTimer = setTimeout(() => { if (currentTab() === 'paper') loadMemory(); else M.dirty = true; }, 800); }
}
export function missionOnEvent() { loadMission(); }

// ---------------------------------------------------------------- memory
async function loadMemory() {
  M.dirty = false;
  try { M.mem = await api('/api/memory'); M.memErr = null; }
  catch (e) { M.memErr = e.message; }
  renderMemory();
}
const num = (v) => (v == null || v === '' || isNaN(+v) ? null : +v);
function setupRows(stats) {
  if (!stats || typeof stats !== 'object') return [];
  let src = Array.isArray(stats) ? stats : (stats.setups ?? stats.by_setup ?? stats.bySetup ?? stats.per_setup ?? null);
  if (src && !Array.isArray(src) && typeof src === 'object') src = Object.entries(src).map(([k, v]) => ({ setup: k, ...(v && typeof v === 'object' ? v : {}) }));
  return (Array.isArray(src) ? src : []).filter((o) => o && typeof o === 'object').map((o) => {
    let verdict = String(o.verdict ?? o.flag ?? o.badge ?? o.status ?? (o.favor ? 'FAVOR' : o.avoid ? 'AVOID' : '')).toUpperCase();
    if (!/^(FAVOR|AVOID)$/.test(verdict)) verdict = '';
    let wr = num(o.win_rate ?? o.winRate ?? o.wr);
    if (wr != null && wr <= 1) wr *= 100;
    return { setup: o.setup ?? o.name ?? o.key ?? '—', strategy: o.strategy ?? null, trades: num(o.trades ?? o.n ?? o.count),
      wr, avgR: num(o.avg_r ?? o.avgR ?? o.mean_r), exp: num(o.expectancy ?? o.expectancy_r ?? o.exp), verdict };
  });
}
const signedR = (v) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}R`);
const KIND_LABEL = { lesson: 'LESSON', mistake: 'MISTAKE', pattern: 'PATTERN', 'rule-of-thumb': 'RULE' };
function kindBadge(kind) { return h('span', { class: 'mem-kind', dataset: { k: kind || 'lesson' }, text: KIND_LABEL[kind] || String(kind || 'NOTE').toUpperCase() }); }
function lessonMeta(l) {
  return [l.symbol, l.strategy, l.setup].filter(Boolean).join(' · ');
}
function renderMemory() {
  const box = clear($('memory-body'));
  if (M.memErr) { box.append(h('p', { class: 'empty', text: `Could not load memory: ${M.memErr}` })); return; }
  const mem = M.mem;
  if (!mem) { box.append(h('p', { class: 'empty', text: 'Loading…' })); return; }
  const lessons = Array.isArray(mem.lessons) ? mem.lessons : [];
  const rows = setupRows(mem.stats);
  // memory.py: an active (promoted, not retired) entry is a rule of thumb TradingBot must obey
  const isRule = (l) => !l.retired && (l.active === true || (l.kind === 'rule-of-thumb' && l.active !== false));
  const rules = lessons.filter(isRule);
  const recent = lessons.filter((l) => !l.retired && !isRule(l)).slice(0, 30);
  const counts = mem.digest && mem.digest.counts && typeof mem.digest.counts === 'object' ? mem.digest.counts : null;
  $('memory-sub').textContent = counts
    ? Object.entries(counts).filter(([, v]) => typeof v === 'number').map(([k, v]) => `${v} ${k.replace(/_/g, ' ')}`).join(' · ')
    : (lessons.length ? `${lessons.length} entr${lessons.length === 1 ? 'y' : 'ies'}` : 'What TradingBot has learned from its closed trades.');
  if (!rows.length && !lessons.length) {
    box.append(h('p', { class: 'empty', text: 'TradingBot writes a lesson after every closed trade.' }));
    if (mem.installed === false) box.append(h('p', { class: 'hint', text: 'The trading-memory skill is not installed yet.' }));
    else if (mem.error) box.append(h('p', { class: 'hint', text: `memory.py: ${mem.error}` }));
    return;
  }
  if (rows.length) {
    box.append(h('h3', { class: 'sub-h', text: 'By setup' }), dataTable([
      { label: 'Setup', get: (r) => h('span', null, h('span', { class: 'mono', text: r.setup }), r.strategy ? h('span', { class: 'mem-strat', text: ' ' + r.strategy }) : null) },
      { label: 'Trades', num: true, get: (r) => (r.trades == null ? null : fmtNum(r.trades, 0)) },
      { label: 'Win rate', num: true, get: (r) => (r.wr == null ? null : r.wr.toFixed(0) + '%') },
      { label: 'Avg R', num: true, get: (r) => signedR(r.avgR) },
      { label: 'Expectancy', num: true, get: (r) => signedR(r.exp) },
      { label: 'Verdict', get: (r) => (r.verdict ? h('span', { class: 'mem-verdict', dataset: { v: r.verdict }, title: r.verdict === 'FAVOR' ? 'Positive expectancy over enough trades — TradingBot leans toward it' : 'Negative expectancy — TradingBot avoids it', text: (r.verdict === 'FAVOR' ? '▲ ' : '▼ ') + r.verdict }) : h('span', { class: 'hint', text: 'not enough data' })) },
    ], rows, { caption: 'Per-setup statistics from closed paper trades' }));
  }
  box.append(h('h3', { class: 'sub-h', text: 'Rules of thumb' }));
  if (rules.length) box.append(h('ul', { class: 'mem-rules' }, rules.map((l) => h('li', null, h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: '✓' }), h('span', { text: l.text || '' }), l.count > 1 ? h('span', { class: 'mem-count', title: 'times seen', text: `×${l.count}` }) : null))));
  else box.append(h('p', { class: 'hint', text: 'None yet — lessons that recur get promoted to rules of thumb in the daily review.' }));
  box.append(h('h3', { class: 'sub-h', text: 'Recent lessons and mistakes' }));
  if (!recent.length) { box.append(h('p', { class: 'hint', text: 'TradingBot writes a lesson after every closed trade.' })); return; }
  box.append(h('ul', { class: 'mem-list' }, recent.map((l) => h('li', null,
    h('div', { class: 'mem-top' }, kindBadge(l.kind), l.count > 1 ? h('span', { class: 'mem-count', title: 'times seen', text: `×${l.count}` }) : null,
      lessonMeta(l) ? h('span', { class: 'mem-meta mono', text: lessonMeta(l) }) : null,
      h('span', { class: 'mem-when', title: fmtWhenET(l.last_seen || l.t), text: fmtAgo(l.last_seen || l.t) })),
    h('p', { class: 'mem-text', text: l.text || '' })))));
}

// ---------------------------------------------------------------- mission
async function loadMission() {
  try { M.mission = await api('/api/mission'); M.missionErr = null; }
  catch (e) { M.missionErr = e.message; }
  renderMission();
}
function localInputValue(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
function renderMission() {
  const box = clear($('mission-body'));
  const head = $('mission-h');
  if (M.missionErr) { box.append(h('p', { class: 'empty', text: `Could not load the mission: ${M.missionErr}` })); return; }
  const snap = M.mission || {};
  const m = snap.mission;
  if (snap.active && m) {
    head.textContent = 'Mission';
    const end = h('button', { type: 'button', class: 'btn btn-danger btn-sm' }, 'End mission');
    end.addEventListener('click', async () => {
      end.disabled = true;
      try { await api('/api/mission', { method: 'POST', body: { active: false } }); toast('Mission ended.', 'ok'); }
      catch (e) { toast(`Could not end the mission: ${e.message}`, 'error'); end.disabled = false; }
      loadMission();
    });
    box.append(h('div', { class: 'mission-active' },
      h('p', { class: 'mission-text', text: m.text }),
      h('div', { class: 'mission-meta' },
        h('span', { text: `Expires ${fmtWhenET(m.expires)} (${fmtIn(m.expires).replace('due now', 'now')})` }),
        m.created ? h('span', { class: 'hint', text: `set ${fmtAgo(m.created)}` }) : null,
        end)));
    return;
  }
  head.textContent = 'Mission';
  const note = snap.expired ? 'The last mission has expired. ' : '';
  const ta = h('textarea', { id: 'mission-text', rows: '2', maxlength: '4000', placeholder: 'e.g. This week: only trade SPY/QQQ swing setups, max 2 positions, focus on learning which setups work.' });
  const exp = h('input', { type: 'datetime-local', id: 'mission-expires', value: localInputValue(new Date(Date.now() + 7 * 86400e3)) });
  const go = h('button', { type: 'submit', class: 'btn btn-sm' }, 'Set mission');
  const form = h('form', { class: 'mission-form', autocomplete: 'off' },
    h('p', { class: 'hint', text: `${note}No active mission. A mission is a standing goal TradingBot sees in every cycle until it expires (max 30 days).` }),
    h('div', { class: 'field' }, h('label', { for: 'mission-text', text: 'Mission' }), ta),
    h('div', { class: 'mission-row' }, h('div', { class: 'field' }, h('label', { for: 'mission-expires', text: 'Expires (your local time)' }), exp), go));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = ta.value.trim();
    if (!text) { ta.focus(); return; }
    const t = new Date(exp.value);
    if (isNaN(t)) { exp.focus(); toast('Pick an expiry date and time.', 'error'); return; }
    go.disabled = true;
    try { await api('/api/mission', { method: 'POST', body: { text, expires: t.toISOString() } }); toast('Mission set.', 'ok'); }
    catch (err) { toast(`Could not set the mission: ${err.message}`, 'error'); go.disabled = false; return; }
    loadMission();
  });
  box.append(form);
}
