// OpenTraderDaily dashboard — vanilla ES module, no dependencies, no external requests.
// Every piece of agent/model/file text goes into the DOM through textContent (via h()).
import {
  TZ, FINAL, RECENT_MS, h, s, $, clear, fmtNum, fmtMoney, fmtPct, fmtCompact, fmtDur, fmtAgo, fmtClock, nyParts, nyDate,
  localParts, fmtET, api, toast, showTip, hideTip, tipOn,
} from './lib.js';
import { createStreamView, renderMarkdown, engineBadge, tokTotal, tokDetail, costText, isHermes } from './stream.js';
import { initTabs, onTab } from './tabs.js';
import { initPaper, paperOnEvent, paperOnRun } from './paper.js';
import { initPhil, philOnEvent, philOnRun } from './phil.js';
import { initPhilPm, philPmOnEvent, philPmOnRun } from './philpm.js';
import { initUsage, usageOnRun } from './usage.js';
import { initDev, devOnEvent, devOnRun } from './dev.js';
import { initBrainLog, brainOnEvent, brainOnRun } from './brainlog.js';
import { initMemory, memoryOnRun, missionOnEvent } from './memory.js';
import { initAnalysis, analysisOnRun, analysisOnEvent } from './analysis.js';
import { initShell } from './shell.js';
import { initPalette } from './palette.js';
import { initResearch, researchOnRun, researchOnEvent } from './research.js';

// ---------------------------------------------------------------- state
const state = {
  skills: [],
  skillByName: new Map(),
  routines: null,
  runs: new Map(),        // id -> run
  selectedRun: null,
  selectedNode: null,
  selectedRoutine: null,
  lastActivity: new Map(), // skill -> ms
  trader: null,
};

// ---------------------------------------------------------------- header: clock, session, health
function sessionNow() {
  const p = nyParts();
  const mins = +p.hour * 60 + +p.minute;
  const wk = p.weekday;
  const weekend = wk === 'Sat' || wk === 'Sun';
  const spans = [['pre', 240, 570, 'Pre-market'], ['open', 570, 960, 'Open'], ['after', 960, 1200, 'After-hours']];
  if (!weekend) for (const [k, a, b, label] of spans) if (mins >= a && mins < b) return { k, label, left: b - mins, p };
  let hint = '';
  if (!weekend && mins < 240) hint = `pre-market in ${fmtMins(240 - mins)}`;
  else hint = `pre-market opens ${fmtET('04:00')} next weekday`;
  return { k: 'closed', label: 'Closed', hint, p };
}
const fmtMins = (m) => m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
// Holiday/early-close aware session from the paper broker (falls back to the clock rules).
let serverMarket = null;
async function refreshServerMarket() {
  try { const r = await fetch('/api/paper'); if (r.ok) serverMarket = (await r.json()).market || null; } catch { /* keep last */ }
}
refreshServerMarket(); setInterval(refreshServerMarket, 60_000);
const fmtPT = (iso) => new Date(iso).toLocaleString('en-US', { timeZone: 'America/Vancouver', weekday: 'short', hour: 'numeric', minute: '2-digit' });
function serverSession() {
  const m = serverMarket; if (!m || !m.session) return null;
  const k = { regular: 'open', pre: 'pre', post: 'after', closed: 'closed' }[m.session]; if (!k) return null;
  const label = { open: 'Open', pre: 'Pre-market', after: 'After-hours', closed: 'Closed' }[k];
  const hint = k === 'open' ? (m.next_close ? `closes ${fmtPT(m.next_close)} PT` : '') : (m.next_open ? `opens ${fmtPT(m.next_open)} PT` : '');
  return { k, label, hint };
}
function tickClock() {
  const ss = serverSession();
  const sn = ss || sessionNow();
  const p = localParts();
  $('ny-clock').textContent = `${p.weekday} ${p.hour}:${p.minute}:${p.second}`;
  $('session').dataset.s = sn.k;
  $('session-label').textContent = sn.label;
  const hintMap = { pre: 'opens', open: 'closes', after: 'ends' };
  $('session-hint').textContent = ss ? ss.hint : (sn.k === 'closed' ? sn.hint : `${hintMap[sn.k]} in ${fmtMins(sn.left)}`);
  $('session').title = ss ? 'NYSE session from the paper broker (holidays and early closes included)' : 'NYSE session by clock only (exchange holidays not checked)';
}
async function checkHealth() {
  const el = $('health');
  try {
    const d = await api('/api/health');
    el.dataset.ok = String(!!d.ok && !!d.claude);
    $('health-label').textContent = d.claude ? `Claude ${String(d.claude).replace(/\(.*\)/, '').trim()}` : (d.ok ? 'Claude CLI not found' : 'unhealthy');
    el.title = d.claude || 'claude --version failed';
  } catch {
    el.dataset.ok = 'false';
    $('health-label').textContent = 'server offline';
  }
}

// ---------------------------------------------------------------- agent map
const CHAIN = ['trader-scanner', 'trader-news', 'trader-entry', 'trader-exit', 'trader-timemachine', 'trader-budget', 'trader-risk', 'trader-broker'];
const INTEL = ['trader-analyst', 'trader-pelosi'];
const WATCH = ['trader-alerts'];
const FALLBACK_TITLES = {
  'trader-scanner': 'Chart Scanner', 'trader-news': 'News Monitor', 'trader-entry': 'Entry Timer', 'trader-exit': 'Exit Planner',
  'trader-timemachine': 'Time Machine', 'trader-budget': 'Budget Manager', 'trader-risk': 'Risk Manager', 'trader-broker': 'Order Executor',
  'trader-alerts': 'Price Alerts', 'trader-analyst': 'The Earnings Analyst', 'trader-pelosi': 'The Pelosi Tracker',
};
const skillTitle = (name) => state.skillByName.get(name)?.title || FALLBACK_TITLES[name] || name;

function nodeEl(name, step) {
  const card = h('div', { class: 'node', id: 'node-' + name, dataset: { skill: name, state: 'idle' } },
    h('button', { type: 'button', class: 'node-main', 'aria-label': `${skillTitle(name)} — show details`, onclick: () => selectNode(name) },
      h('span', { class: 'node-top' }, step ? h('span', { class: 'node-step', text: String(step).padStart(2, '0') }) : null,
        h('span', { class: 'node-title', text: skillTitle(name) })),
      h('span', { class: 'node-id', text: '/' + name })),
    h('div', { class: 'node-state' }, h('i', { class: 'st', 'aria-hidden': 'true' }), h('span', { class: 'node-state-label', text: 'idle' }), h('span', { class: 'node-when', text: '' })),
    h('button', { type: 'button', class: 'btn btn-sm', 'aria-label': `Run ${skillTitle(name)}`, onclick: () => runSkill(name, '') }, 'Run'),
  );
  return card;
}
function renderMap() {
  const chain = clear($('lane-chain'));
  CHAIN.forEach((n, i) => chain.append(h('li', null, nodeEl(n, i + 1))));
  const intel = clear($('lane-intel'));
  INTEL.forEach((n) => intel.append(nodeEl(n)));
  const watch = clear($('lane-watch'));
  WATCH.forEach((n) => watch.append(nodeEl(n)));
  // any extra skills the server reports go into the intel lane
  for (const sk of state.skills) if (![...CHAIN, ...INTEL, ...WATCH].includes(sk.name)) intel.append(nodeEl(sk.name));
  updateNodes();
}
function skillRuns(name) {
  const out = [];
  for (const r of state.runs.values()) if (r.skill === name || (r.activeSkills || []).includes(name)) out.push(r);
  return out;
}
function updateNodes() {
  const now = Date.now();
  document.querySelectorAll('.node').forEach((el) => {
    const name = el.dataset.skill;
    const runs = skillRuns(name);
    const running = runs.some((r) => r.status === 'running');
    let last = 0;
    for (const r of runs) last = Math.max(last, Date.parse(r.endedAt || r.createdAt) || 0);
    last = Math.max(last, state.lastActivity.get(name) || 0);
    const st = running ? 'running' : (last && now - last < RECENT_MS ? 'recent' : 'idle');
    el.dataset.state = st;
    el.querySelector('.node-state-label').textContent = st === 'recent' ? 'just ran' : st;
    el.querySelector('.node-when').textContent = last ? fmtAgo(new Date(last).toISOString()) : '';
    el.dataset.selected = String(state.selectedNode === name);
  });
}
function flashNode(name) {
  const el = $('node-' + name);
  if (!el) return;
  el.dataset.flash = 'false'; void el.offsetWidth; el.dataset.flash = 'true';
}
function selectNode(name) {
  state.selectedNode = state.selectedNode === name ? null : name;
  updateNodes();
  const box = $('node-detail');
  if (!state.selectedNode) { box.hidden = true; return; }
  const sk = state.skillByName.get(name) || { name, description: '', tools: [] };
  const input = h('input', { type: 'text', id: 'node-prompt', placeholder: 'Optional: arguments or instructions (empty runs the default)' });
  const go = () => runSkill(name, input.value.trim());
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  const runs = skillRuns(name).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 3);
  clear(box).append(
    h('div', null,
      h('h3', null, skillTitle(name), ' ', h('span', { class: 'node-id', text: '/' + name })),
      h('p', { class: 'desc', text: sk.description || 'No description from the server yet.' }),
      h('div', { class: 'tools', 'aria-label': 'Tools' },
        (sk.tools && sk.tools.length ? sk.tools : ['(no tool files listed)']).map((t) => h('span', { class: 'chip', text: t })),
        h('span', { class: 'chip', text: '+ WebSearch · WebFetch · MCP' }))),
    h('div', { class: 'node-run' },
      h('label', { for: 'node-prompt', text: `Prompt for /${name}` }),
      h('div', { class: 'row' }, input, h('button', { type: 'button', class: 'btn btn-primary', onclick: go }, 'Run')),
      h('p', { class: 'hint', text: `Runs as: /${name} <your prompt>` }),
      runs.length ? h('div', null, h('div', { class: 'group-label', text: 'Recent runs' }),
        h('ul', { class: 'list' }, runs.map((r) => h('li', null,
          h('span', { class: 'pill', dataset: { s: r.status }, text: r.status }),
          h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => openRun(r.id) }, r.title || r.id),
          h('span', { class: 'when', text: fmtAgo(r.createdAt) }))))) : null),
  );
  box.hidden = false;
}
function highlightSkills(list, on) {
  for (const n of list) { const el = $('node-' + n); if (el) el.dataset.hl = String(!!on); }
}

// ---------------------------------------------------------------- runs
async function createRun(body) {
  try {
    const run = await api('/api/runs', { method: 'POST', body });
    upsertRun(run);
    openRun(run.id);
    toast(`Started: ${run.title || run.kind}`, 'ok');
    return run;
  } catch (e) {
    toast(`Could not start the run: ${e.message}`, 'error');
    return null;
  }
}
function runSkill(name, prompt) { return createRun({ kind: 'skill', skill: name, prompt }); }

function upsertRun(run) {
  if (!run || !run.id) return;
  const prev = state.runs.get(run.id);
  state.runs.set(run.id, run);
  renderRuns();
  updateCounts();
  updateNodes();
  if (state.selectedRun === run.id) renderRunHead();
  if (prev && !FINAL.has(prev.status) && FINAL.has(run.status)) scheduleTraderRefresh();
  if (state.selectedRun === run.id && prev && FINAL.has(prev.status) && !FINAL.has(run.status)) mainView.connect(run.id);
  paperOnRun(run, prev);
  philOnRun(run, prev);
  philPmOnRun(run, prev);
  usageOnRun(run, prev);
  devOnRun(run, prev);
  brainOnRun(run);
  memoryOnRun(run, prev);
  analysisOnRun(run, prev);
  researchOnRun(run, prev);
}
function updateCounts() {
  let r = 0, q = 0;
  for (const x of state.runs.values()) { if (x.status === 'running') r++; else if (x.status === 'queued') q++; }
  $('count-running').textContent = r;
  $('count-queued').textContent = q;
}
function sortedRuns() { return [...state.runs.values()].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)); }
function renderRuns() {
  const ul = $('runs-list');
  const focusedId = ul.contains(document.activeElement) ? document.activeElement.dataset.run : null;
  clear(ul);
  const runs = sortedRuns();
  if (!runs.length) { ul.append(h('li', { class: 'empty', text: 'No runs yet.' })); return; }
  for (const r of runs) {
    ul.append(h('li', null, h('button', {
      type: 'button', class: 'run-item', 'aria-current': String(state.selectedRun === r.id), onclick: () => openRun(r.id), dataset: { run: r.id },
    },
    h('span', { class: 't', text: r.title || r.prompt?.slice(0, 60) || r.id }),
    h('span', { class: 'pill', dataset: { s: r.status }, text: r.status }),
    h('span', { class: 'm' }, engineBadge(r), ` ${r.kind}${r.variation ? ' · ' + r.variation : ''} · ${fmtAgo(r.createdAt)}${runUsageText(r)}`))));
  }
  if (focusedId) ul.querySelector(`[data-run="${CSS.escape(focusedId)}"]`)?.focus();
}
function renderRunHead() {
  const r = state.runs.get(state.selectedRun);
  const title = $('run-title'), meta = clear($('run-meta'));
  if (!r) { title.textContent = 'No run selected'; $('run-stop').hidden = true; $('reply-form').hidden = true; return; }
  title.textContent = r.title || r.id;
  meta.append(...[
    h('span', { class: 'pill', dataset: { s: r.status }, text: r.status }),
    engineBadge(r),
    h('span', { text: r.kind + (r.skill ? ' · /' + r.skill : '') + (r.routine ? ' · ' + r.routine : '') + (r.variation ? ' · ' + r.variation : '') + (r.source && r.source !== 'user' ? ' · via ' + r.source : '') }),
    h('span', { text: 'started ' + fmtClock(r.createdAt) }),
    r.durationMs != null ? h('span', { text: fmtDur(r.durationMs) }) : null,
    tokTotal(r.tokens) != null ? h('span', { title: tokDetail(r.tokens) || null, text: fmtCompact(tokTotal(r.tokens)) + ' tokens' }) : null,
    costText(r) ? h('span', { text: costText(r) }) : null,
    r.note ? h('span', { text: r.note }) : null,
  ].filter(Boolean));
  const active = r.status === 'running' || r.status === 'queued';
  $('run-stop').hidden = !active;
  $('reply-form').hidden = !(FINAL.has(r.status) && r.sessionId);
}
function runUsageText(r) {
  const tk = tokTotal(r.tokens);
  const parts = [];
  if (tk != null) parts.push(fmtCompact(tk) + ' tok');
  if (isHermes(r)) parts.push('$0');
  else if (r.costUsd != null) parts.push('$' + (+r.costUsd).toFixed(2));
  return parts.length ? ' · ' + parts.join(' · ') : '';
}

// ---- console stream view (shared renderer in stream.js)
let mainView = null;
function openRun(id) {
  state.selectedRun = id;
  renderRuns();
  renderRunHead();
  mainView.open(state.runs.get(id) || { id });
}
function openRunInConsole(id) {
  location.hash = '#desk';
  openRun(id);
  $('console-panel')?.scrollIntoView({ block: 'start' });
}


// ---------------------------------------------------------------- console form
function setupConsole() {
  const form = $('goal-form'), ta = $('console-goal');
  const send = async () => {
    const prompt = ta.value.trim();
    if (!prompt) { ta.focus(); toast('Type a goal first.'); return; }
    const kind = document.querySelector('input[name="mode"]:checked').value;
    const btn = $('goal-send'); btn.disabled = true;
    const r = await createRun({ kind, prompt });
    btn.disabled = false;
    if (r) ta.value = '';
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); send(); });
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });
  $('run-stop').addEventListener('click', async () => {
    const id = state.selectedRun; if (!id) return;
    try { const r = await api(`/api/runs/${encodeURIComponent(id)}/stop`, { method: 'POST' }); if (r && r.id) upsertRun(r); toast('Stop requested.'); }
    catch (e) { toast(`Stop failed: ${e.message}`, 'error'); }
  });
  $('reply-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = state.selectedRun, inp = $('reply-input');
    const message = inp.value.trim(); if (!id || !message) return;
    try {
      const r = await api(`/api/runs/${encodeURIComponent(id)}/reply`, { method: 'POST', body: { message } });
      inp.value = '';
      if (r && r.id) upsertRun(r);
      else { const cur = state.runs.get(id); if (cur) upsertRun({ ...cur, status: 'queued' }); }
      mainView.connect(id);
    } catch (err) {
      const why = err.status === 409 ? 'this run is still active — wait for it to finish' : err.status === 400 ? 'this run has no session to resume' : err.message;
      toast(`Reply not sent: ${why}`, 'error');
    }
  });
}

// ---------------------------------------------------------------- routines
const fieldValues = {}; // routineId -> {key: value}
let routineVariation = {};
function renderRoutines() {
  const list = clear($('routine-list'));
  const R = state.routines?.routines || [];
  if (!R.length) { list.append(h('li', { class: 'empty', text: 'Routines not loaded.' })); return; }
  for (const r of R) {
    list.append(h('li', null, h('button', {
      type: 'button', class: 'routine-card', 'aria-pressed': String(state.selectedRoutine === r.id),
      onclick: () => { state.selectedRoutine = r.id; renderRoutines(); renderRoutineDetail(); },
      onmouseenter: () => highlightSkills(r.skills, true), onmouseleave: () => highlightSkills(r.skills, false),
      onfocus: () => highlightSkills(r.skills, true), onblur: () => highlightSkills(r.skills, false),
    }, h('span', { class: 'routine-n', text: String(r.n) }), h('span', { class: 'routine-t', text: r.title }), h('span', { class: 'routine-w', text: r.when }))));
  }
}
function composePreview(r, variation) {
  const tpl = r.variations[variation] || '';
  const vals = fieldValues[r.id] || {};
  const out = document.createDocumentFragment();
  let text = '';
  const re = /\{\{(\w+)\}\}/g;
  let last = 0, m;
  while ((m = re.exec(tpl))) {
    out.append(tpl.slice(last, m.index));
    const key = m[1];
    let v;
    if (key === 'date') v = nyDate();
    else v = (vals[key] ?? '').trim();
    const missing = !v;
    out.append(h('mark', { class: missing ? 'missing' : null, text: missing ? '(not provided)' : v }));
    last = re.lastIndex;
  }
  out.append(tpl.slice(last));
  if (state.routines.guardrail) out.append('\n\nGuardrail: ' + state.routines.guardrail);
  return out;
}
function renderRoutineDetail() {
  const box = clear($('routine-detail'));
  const r = (state.routines?.routines || []).find((x) => x.id === state.selectedRoutine);
  if (!r) { box.append(h('p', { class: 'empty', text: 'Pick a routine to fill in its fields and preview the prompt.' })); return; }
  if (!fieldValues[r.id]) fieldValues[r.id] = Object.fromEntries(r.fields.map((f) => [f.key, f.default || '']));
  const vars = Object.keys(r.variations);
  if (!routineVariation[r.id] || !vars.includes(routineVariation[r.id])) routineVariation[r.id] = vars.includes('standard') ? 'standard' : vars[0];
  const preview = h('pre', { class: 'preview', id: 'routine-preview', 'aria-label': 'Composed prompt preview' });
  const refresh = () => { clear(preview).append(composePreview(r, routineVariation[r.id])); };
  const fields = r.fields.map((f) => {
    const id = `rf-${r.id}-${f.key}`;
    const multi = /observation|summary|dom|release/.test(f.key);
    const input = multi
      ? h('textarea', { id, rows: 2, placeholder: f.placeholder || '' })
      : h('input', { type: 'text', id, placeholder: f.placeholder || '' });
    input.value = fieldValues[r.id][f.key] ?? '';
    input.addEventListener('input', () => { fieldValues[r.id][f.key] = input.value; refresh(); });
    return h('div', { class: 'field' }, h('label', { for: id, text: f.label }), input);
  });
  const chips = h('div', { class: 'chips', role: 'radiogroup', 'aria-label': 'Variation' }, vars.map((v) => {
    const id = `rv-${r.id}-${v}`;
    const inp = h('input', { type: 'radio', name: `rv-${r.id}`, id, value: v });
    inp.checked = routineVariation[r.id] === v;
    inp.addEventListener('change', () => { routineVariation[r.id] = v; refresh(); });
    return h('span', { class: 'chip-radio' }, inp, h('label', { for: id, text: v }));
  }));
  const skills = h('div', { class: 'chips' }, r.skills.map((sk) => h('button', {
    type: 'button', class: 'chip skill-chip', title: `Highlight ${skillTitle(sk)} on the map`,
    onmouseenter: () => highlightSkills([sk], true), onmouseleave: () => highlightSkills([sk], false),
    onfocus: () => highlightSkills([sk], true), onblur: () => highlightSkills([sk], false),
    onclick: () => { $('node-' + sk)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' }); flashNode(sk); },
  }, skillTitle(sk))));
  skills.addEventListener('mouseenter', () => highlightSkills(r.skills, true));
  skills.addEventListener('mouseleave', () => highlightSkills(r.skills, false));
  const run = h('button', { type: 'button', class: 'btn btn-primary' }, `Run routine ${r.n}`);
  run.addEventListener('click', async () => {
    run.disabled = true;
    const inputs = {};
    for (const f of r.fields) inputs[f.key] = (fieldValues[r.id][f.key] || '').trim();
    await createRun({ kind: 'routine', routine: r.id, variation: routineVariation[r.id], inputs });
    run.disabled = false;
  });
  box.append(
    h('div', null, h('h3', { class: 'run-title', text: `${r.n}. ${r.title}` }), h('p', { class: 'card-sub', text: r.when })),
    ...fields,
    h('div', null, h('div', { class: 'group-label', text: 'Variation' }), chips),
    h('div', null, h('div', { class: 'group-label', text: 'Skills it will use' }), skills),
    h('div', null, h('div', { class: 'group-label', text: 'Prompt preview' }), preview),
    h('div', { class: 'goal-row' }, h('span', { class: 'kbd-hint', text: 'Empty fields are sent as “(not provided)”.' }), run),
  );
  refresh();
}


// Command palette "Run routine N": exactly what the routine's Run button sends (current fields + variation).
function runRoutineById(id) {
  const r = (state.routines?.routines || []).find((x) => x.id === id);
  if (!r) { toast('Routines not loaded.', 'error'); return null; }
  if (!fieldValues[r.id]) fieldValues[r.id] = Object.fromEntries(r.fields.map((f) => [f.key, f.default || '']));
  const vars = Object.keys(r.variations);
  if (!routineVariation[r.id] || !vars.includes(routineVariation[r.id])) routineVariation[r.id] = vars.includes('standard') ? 'standard' : vars[0];
  state.selectedRoutine = r.id; renderRoutines(); renderRoutineDetail();
  const inputs = {};
  for (const f of r.fields) inputs[f.key] = (fieldValues[r.id][f.key] || '').trim();
  location.hash = '#desk';
  return createRun({ kind: 'routine', routine: r.id, variation: routineVariation[r.id], inputs });
}

// ---------------------------------------------------------------- desk data
let traderTimer = null;
function scheduleTraderRefresh() { clearTimeout(traderTimer); traderTimer = setTimeout(loadTrader, 800); }
async function loadTrader() {
  try {
    state.trader = await api('/api/trader');
  } catch (e) {
    state.trader = { error: e.message };
  }
  renderDesk();
}
const normPath = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.?\/?(trader\/)?/, '');

function card(title, path, opts = {}, ...kids) {
  return h('article', { class: 'card ' + (opts.w || ''), 'aria-label': title },
    h('div', { class: 'card-h' }, h('h3', { text: title }), path ? h('span', { class: 'src', text: 'trader/' + path }) : null),
    kids);
}
function renderDesk() {
  const desk = clear($('desk'));
  const T = state.trader;
  if (!T || T.error) { desk.append(h('div', { class: 'desk-empty' }, h('strong', { text: 'Desk data unavailable' }), T?.error || 'Loading…')); return; }
  if (!T.exists || !(T.files || []).length) {
    desk.append(h('div', { class: 'desk-empty' }, h('strong', { text: 'Run a routine or the scanner to fill the desk' }),
      'Nothing in trader/ yet. Each skill writes its results there, and they show up here.'));
    $('desk-sub').textContent = 'What the skills wrote to trader/.';
    return;
  }
  const files = T.files.map((f) => ({ ...f, rel: normPath(f.path) }));
  const latest = files.reduce((a, f) => Math.max(a, Date.parse(f.mtime) || 0), 0);
  $('desk-sub').textContent = `${files.length} file${files.length === 1 ? '' : 's'} in trader/ · last write ${latest ? fmtAgo(new Date(latest).toISOString()) : '—'}`;
  const used = new Set();
  const take = (pred) => { const f = files.find((x) => !used.has(x) && pred(x)); if (f) used.add(f); return f; };
  const J = (f) => (f && f.json && typeof f.json === 'object') ? f.json : null;

  const plan = take((f) => f.rel === 'plan.json' && J(f)) || take((f) => J(f)?.created_by === 'trader-exit');
  const tm = take((f) => J(f)?.mc?.p_target != null);
  const entry = take((f) => f.rel === 'entry.json' && J(f)) || take((f) => J(f)?.created_by === 'trader-entry');
  const watch = take((f) => Array.isArray(J(f)?.hits));
  const orders = take((f) => f.rel === 'orders.json' && Array.isArray(J(f)?.orders));
  const risk = take((f) => Array.isArray(J(f)?.results) && J(f).results.some((r) => r && r.verdict));
  const broker = take((f) => /broker\.json$/.test(f.rel) && Array.isArray(J(f)?.orders));
  const alerts = take((f) => Array.isArray(J(f)?.rules));
  const alertState = take((f) => /state\/alerts\.json$/.test(f.rel) && J(f));
  const prices = take((f) => J(f)?.prices && typeof J(f).prices === 'object' && !Array.isArray(J(f).prices));
  const portfolio = take((f) => /portfolio\.json$/.test(f.rel) && J(f));
  const journal = files.filter((f) => !used.has(f) && /\.(md|txt)$/i.test(f.rel) && f.text != null).sort((a, b) => (Date.parse(b.mtime) || 0) - (Date.parse(a.mtime) || 0));
  journal.forEach((f) => used.add(f));

  const cards = [];
  if (plan) cards.push(planCard(plan, J(plan), J(entry)));
  if (tm) cards.push(tmCard(tm, J(tm)));
  if (entry && !plan) cards.push(entryCard(entry, J(entry)));
  if (orders) cards.push(ordersCard(orders, J(orders)));
  if (risk) cards.push(riskCard(risk, J(risk)));
  if (watch) cards.push(scannerCard(watch, J(watch)));
  if (broker) cards.push(brokerCard(broker, J(broker)));
  if (alerts) cards.push(alertsCard(alerts, J(alerts), J(alertState)));
  else if (alertState) used.delete(alertState);
  if (prices) cards.push(pricesCard(prices, J(prices)));
  if (portfolio) cards.push(portfolioCard(portfolio, J(portfolio)));
  if (entry && plan) cards.push(entryCard(entry, J(entry)));
  if (journal.length) cards.push(journalCard(journal));
  const rest = files.filter((f) => !used.has(f));
  if (rest.length) cards.push(otherCard(rest));
  // fill rows: make the last card on an odd row full width
  desk.append(...cards);
  if (!cards.length) desk.append(h('div', { class: 'desk-empty' }, h('strong', { text: 'Run a routine or the scanner to fill the desk' })));
}

// ---- trade plan ladder
function planCard(f, p, entry) {
  const side = p.side === 'sell' ? 'short' : 'long';
  const e = +p.entry, st = +p.stop, tg = +p.target;
  const risk = p.risk_per_share != null ? +p.risk_per_share : Math.abs(e - st);
  const R = p.target_r ?? p.reward_risk ?? (risk ? Math.abs(tg - e) / risk : null);
  const tiles = h('div', { class: 'tiles' },
    tileEl('Symbol', `${p.symbol || '—'}`, `${side} · ${p.setup || 'plan'}`),
    tileEl('Reward : risk', R != null ? `${(+R).toFixed(2)}R` : '—', p.target_label || ''),
    tileEl('Risk / share', fmtMoney(risk), p.stop_label || ''),
    tileEl('Flat by', p.flat_by || '—', p.date || ''));
  return card('Trade plan', f.rel, { w: 'w6 half-lg' }, tiles, ladderSvg(p, R), entry?.reason ? h('p', { class: 'notes', text: 'Entry: ' + entry.reason }) : null);
}
function tileEl(l, v, d) { return h('div', { class: 'tile' }, h('div', { class: 'l', text: l }), h('div', { class: 'v', text: v }), d ? h('div', { class: 'd', text: d }) : null); }
function ladderSvg(p, R) {
  const e = +p.entry, st = +p.stop, tg = +p.target;
  if (![e, st, tg].every(isFinite)) return h('p', { class: 'empty', text: 'Plan has no complete entry / stop / target.' });
  const orr = p.opening_range && isFinite(+p.opening_range.high) ? p.opening_range : null;
  const vals = [e, st, tg]; if (orr) vals.push(+orr.high, +orr.low);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = (hi - lo) * 0.12 || 1; lo -= pad; hi += pad;
  const W = chartW(), H = 230, L = 56, Rr = W < 440 ? 128 : 200, T = 10, B = 10;
  const y = (v) => T + (hi - v) / (hi - lo) * (H - T - B);
  const x0 = L, x1 = W - Rr;
  const g = s('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Trade plan ladder: entry ${e}, stop ${st}, target ${tg}${R != null ? `, ${(+R).toFixed(2)}R` : ''}` });
  // grid ticks
  const step = niceStep((hi - lo) / 5);
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    g.append(s('line', { class: 'grid', x1: x0, x2: x1, y1: y(v), y2: y(v) }), s('text', { class: 'tick', x: x0 - 6, y: y(v) + 3.5, 'text-anchor': 'end', text: fmtNum(v, step < 1 ? 2 : 0) }));
  }
  if (orr) {
    const r = s('rect', { x: x0, width: x1 - x0, y: y(+orr.high), height: Math.max(1, y(+orr.low) - y(+orr.high)), fill: 'rgba(163,176,191,0.08)' });
    g.append(r, s('text', { x: x0 + 6, y: y(+orr.high) + 13, text: `OR ${orr.minutes || ''}m ${fmtNum(orr.low)}–${fmtNum(orr.high)}` }));
  }
  const zone = (a, b, fill) => s('rect', { x: x0 + 1, width: x1 - x0 - 2, y: Math.min(y(a), y(b)), height: Math.abs(y(a) - y(b)), fill, rx: 4 });
  g.append(zone(e, tg, 'rgba(10,172,35,0.16)'), zone(e, st, 'rgba(220,60,61,0.16)'));
  const lineAt = (v, color, label, sub) => {
    g.append(s('line', { x1: x0, x2: x1, y1: y(v), y2: y(v), stroke: color, 'stroke-width': 2, 'stroke-linecap': 'round' }),
      s('circle', { cx: x1, cy: y(v), r: 4.5, fill: color, stroke: 'var(--surface-2)', 'stroke-width': 2 }),
      s('text', { x: x1 + 12, y: y(v) - 1, class: 'lbl-strong', text: `${label} ${fmtNum(v)}` }),
      s('text', { x: x1 + 12, y: y(v) + 13, text: sub }));
  };
  const risk = Math.abs(e - st);
  lineAt(tg, 'var(--good)', 'Target', R != null ? `+${(+R).toFixed(2)}R · +${fmtMoney(Math.abs(tg - e))}/sh` : '');
  lineAt(e, 'var(--text)', 'Entry', `${p.entry_time || ''}${p.interval ? ' · ' + p.interval : ''}`);
  lineAt(st, 'var(--bad)', 'Stop', `−1R · −${fmtMoney(risk)}/sh`);
  return g;
}
function chartW() { return Math.round(Math.max(300, Math.min(560, window.innerWidth - 90))); }
let lastW = 0;
window.addEventListener('resize', () => { clearTimeout(window.__rz); window.__rz = setTimeout(() => { const w = chartW(); if (w !== lastW && state.trader) { lastW = w; renderDesk(); } }, 250); });
function niceStep(raw) {
  if (!(raw > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / p;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * p;
}

// ---- time machine
function tmCard(f, d) {
  const m = d.mc || {}, p = d.plan || {}, hist = d.history || {};
  const parts = [
    ['target', 'Target first', +m.p_target || 0, 'seg-target', 'var(--good)'],
    ['stop', 'Stop first', +m.p_stop || 0, 'seg-stop', 'var(--bad)'],
    ['neither', `Open at ${m.until || 'close'}`, +m.p_neither || 0, 'seg-neither', 'var(--neutral)'],
  ];
  const bar = h('div', { class: 'segbar', role: 'img', 'aria-label': parts.map((x) => `${x[1]} ${fmtPct(x[2])}`).join(', ') });
  for (const [k, label, v, cls] of parts) {
    if (v <= 0) continue;
    const seg = h('div', { class: cls, style: `flex: ${v} 1 0` });
    const txt = fmtPct(v, 0);
    if (v >= 0.09) seg.textContent = txt;
    tipOn(seg, label, [['share of replays', fmtPct(v)], ['replays', fmtCompact(Math.round(v * (m.replays || 0)))]]);
    bar.append(seg);
  }
  const legend = h('div', { class: 'legend' }, parts.map(([, label, v, , color]) => h('span', null, h('i', { style: `background:${color}` }), `${label} ${fmtPct(v)}`)));
  const tiles = h('div', { class: 'tiles' },
    tileEl('Replays', fmtCompact(m.replays), `seed ${m.seed ?? '—'} · ${m.pool_sessions ?? '?'} sessions`),
    tileEl('Average R', m.avg_R != null ? (m.avg_R > 0 ? '+' : '') + (+m.avg_R).toFixed(3) : '—', `+${m.r_at_target ?? '?'}R at target, −1R at stop`),
    tileEl(`Price at ${m.until || 'close'}`, fmtNum(m.median_close), `90%: ${fmtNum(m.p5_close)}–${fmtNum(m.p95_close)}`));
  const kids = [h('p', { class: 'verdict', text: d.verdict || '' }), bar, legend, tiles];
  if (Array.isArray(m.bands) && m.bands.length > 1) kids.push(fanSvg(m, p));
  kids.push(historyBlock(hist));
  const notes = [...(d.verdict_notes || []), ...(d.warnings || []), d.note].filter(Boolean);
  if (notes.length) kids.push(h('div', { class: 'notes' }, h('ul', null, notes.map((n) => h('li', { text: n })))));
  return card(`Time Machine${p.symbol ? ' · ' + p.symbol : ''}`, f.rel, { w: 'w6 half-lg' }, kids);
}
function fanSvg(m, p) {
  const bands = m.bands, times = m.band_times || bands.map((_, i) => String(i));
  const vals = bands.flat().concat([+p.stop, +p.target].filter(isFinite));
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = (hi - lo) * 0.06 || 1; lo -= pad; hi += pad;
  const W = chartW(), H = 210, L = 52, R = 64, T = 10, B = 22;
  const x = (i) => L + i / (bands.length - 1) * (W - L - R);
  const y = (v) => T + (hi - v) / (hi - lo) * (H - T - B);
  const svg = s('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Simulated price fan from ${times[0]} to ${times[times.length - 1]}: median ending ${fmtNum(bands[bands.length - 1][2])}` });
  const step = niceStep((hi - lo) / 4);
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) svg.append(s('line', { class: 'grid', x1: L, x2: W - R, y1: y(v), y2: y(v) }), s('text', { class: 'tick', x: L - 6, y: y(v) + 3.5, 'text-anchor': 'end', text: fmtNum(v, step < 1 ? 2 : 0) }));
  const area = (a, b) => 'M' + bands.map((q, i) => `${x(i)},${y(q[a])}`).join('L') + 'L' + bands.map((q, i) => `${x(i)},${y(q[b])}`).reverse().join('L') + 'Z';
  svg.append(s('path', { d: area(4, 0), fill: 'var(--band-outer)' }), s('path', { d: area(3, 1), fill: 'var(--band-inner)' }),
    s('path', { d: 'M' + bands.map((q, i) => `${x(i)},${y(q[2])}`).join('L'), fill: 'none', stroke: 'var(--running)', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  const ref = (v, color, label) => { if (!isFinite(v)) return; svg.append(s('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: color, 'stroke-width': 1.5 }), s('text', { x: W - R + 6, y: y(v) + 4, class: 'lbl-strong', text: `${label} ${fmtNum(v)}` })); };
  ref(+p.target, 'var(--good)', 'T'); ref(+p.stop, 'var(--bad)', 'S');
  svg.append(s('line', { class: 'axis', x1: L, x2: W - R, y1: H - B, y2: H - B }));
  const ix = [0, Math.floor((bands.length - 1) / 2), bands.length - 1];
  for (const i of ix) svg.append(s('text', { class: 'tick', x: x(i), y: H - 6, 'text-anchor': i === 0 ? 'start' : i === bands.length - 1 ? 'end' : 'middle', text: times[i] }));
  // hover layer
  const xh = s('line', { class: 'xhair', y1: T, y2: H - B, visibility: 'hidden' });
  const dot = s('circle', { r: 4, fill: 'var(--running)', stroke: 'var(--surface-2)', 'stroke-width': 2, visibility: 'hidden' });
  const hit = s('rect', { class: 'hit', x: L, y: T, width: W - L - R, height: H - T - B, tabindex: 0, 'aria-label': 'Fan chart: use left and right arrows to step through times' });
  let cur = bands.length - 1;
  const show = (i, evt) => {
    cur = Math.max(0, Math.min(bands.length - 1, i));
    const q = bands[cur];
    xh.setAttribute('x1', x(cur)); xh.setAttribute('x2', x(cur)); xh.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', x(cur)); dot.setAttribute('cy', y(q[2])); dot.setAttribute('visibility', 'visible');
    const b = hit.getBoundingClientRect();
    const fake = evt && evt.clientX != null ? evt : { clientX: b.left + (x(cur) - L) / (W - L - R) * b.width, clientY: b.top + 20, type: 'key' };
    showTip(fake, /^\d{1,2}:\d{2}$/.test(times[cur]) ? fmtET(times[cur]) : `${times[cur]} ET`, [['median', fmtNum(q[2])], ['middle half', `${fmtNum(q[1])}–${fmtNum(q[3])}`], ['90% of paths', `${fmtNum(q[0])}–${fmtNum(q[4])}`]]);
  };
  const off = () => { xh.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); hideTip(); };
  hit.addEventListener('mousemove', (e) => { const b = hit.getBoundingClientRect(); show(Math.round((e.clientX - b.left) / b.width * (bands.length - 1)), e); });
  hit.addEventListener('mouseleave', off); hit.addEventListener('blur', off);
  hit.addEventListener('focus', () => show(cur));
  hit.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') { e.preventDefault(); show(cur - 1); } else if (e.key === 'ArrowRight') { e.preventDefault(); show(cur + 1); } });
  svg.append(xh, dot, hit);
  return h('div', null, h('div', { class: 'group-label', text: 'Simulated paths after entry' }),
    h('div', { class: 'legend' }, h('span', null, h('i', { style: 'background:var(--running);height:3px' }), 'median'), h('span', null, h('i', { style: 'background:var(--band-inner)' }), 'middle half'), h('span', null, h('i', { style: 'background:var(--band-outer)' }), '90% of paths')),
    svg);
}
function historyBlock(hist) {
  if (!hist || (!hist.triggered && !hist.note)) return null;
  if (!hist.triggered) return h('p', { class: 'notes', text: 'History: ' + (hist.note || 'the setup never fired in the sample.') });
  const color = { target: 'var(--good)', stop: 'var(--bad)', close: 'var(--neutral)' };
  const strip = h('div', { class: 'strip', role: 'list', 'aria-label': 'Past sessions where the setup fired' });
  for (const t of hist.trades || []) {
    const sq = h('span', { role: 'listitem', style: `background:${color[t.outcome] || 'var(--neutral)'}` });
    tipOn(sq, t.date, [['outcome', t.outcome === 'close' ? 'open at close' : t.outcome + ' first'], ['R', (t.R > 0 ? '+' : '') + t.R], ['entry', `${fmtNum(t.entry)} at ${t.time || ''}`]]);
    strip.append(sq);
  }
  return h('div', null,
    h('div', { class: 'group-label', text: `Historical hits · fired ${hist.triggered} of ${hist.sessions} sessions` }),
    h('div', { class: 'legend' },
      h('span', null, h('i', { style: 'background:var(--good)' }), `target first ${hist.target ?? 0}`),
      h('span', null, h('i', { style: 'background:var(--bad)' }), `stop first ${hist.stop ?? 0}`),
      h('span', null, h('i', { style: 'background:var(--neutral)' }), `open at close ${hist.close ?? 0}`),
      hist.avg_R != null ? h('span', { text: `avg ${hist.avg_R > 0 ? '+' : ''}${hist.avg_R}R` }) : null),
    strip);
}

// ---- entry
function entryCard(f, d) {
  return card('Entry timer', f.rel, { w: 'w4' },
    h('div', { class: 'tiles' }, tileEl('Status', d.status || '—', `${d.symbol || ''} ${d.setup || ''}`), tileEl('Trigger', d.price != null ? fmtNum(d.price) : '—', d.time || '')),
    d.reason ? h('p', { class: 'notes', text: d.reason }) : null);
}

// ---- tables
function table(cols, rows) {
  return h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
    h('thead', null, h('tr', null, cols.map((c) => h('th', { class: c.num ? 'num' : null, scope: 'col', text: c.label })))),
    h('tbody', null, rows.map((r) => h('tr', null, cols.map((c) => {
      const v = c.get(r);
      return h('td', { class: (c.num ? 'num ' : '') + (c.cls || '') }, v instanceof Node ? v : (v == null || v === '' ? '—' : String(v)));
    }))))));
}
function scannerCard(f, d) {
  const hits = d.hits || [];
  const known = new Set(['symbol', 'setups', 'price', 'rsi', 'volume', 'close_date']);
  const extra = [...new Set(hits.flatMap((x) => Object.keys(x || {})))].filter((k) => !known.has(k) && hits.every((x) => x[k] == null || typeof x[k] !== 'object')).slice(0, 4);
  const cols = [
    { label: 'Symbol', get: (r) => r.symbol, cls: 'sym' },
    { label: 'Setups', get: (r) => h('span', { class: 'chips' }, (r.setups || []).map((t) => h('span', { class: 'chip', text: t }))) },
    { label: 'Price', num: true, get: (r) => fmtNum(r.price) },
    hits.some((x) => x.rsi != null) ? { label: 'RSI', num: true, get: (r) => r.rsi != null ? (+r.rsi).toFixed(1) : null } : null,
    hits.some((x) => x.volume != null) ? { label: 'Volume', num: true, get: (r) => fmtCompact(r.volume) } : null,
    ...extra.map((k) => ({ label: k.replace(/_/g, ' '), num: hits.some((x) => typeof x[k] === 'number'), get: (r) => typeof r[k] === 'number' ? fmtNum(r[k], Number.isInteger(r[k]) ? 0 : 2) : r[k] })),
  ].filter(Boolean);
  return card(`Scanner hits · ${hits.length}`, f.rel, { w: 'w6 half-lg' },
    h('p', { class: 'card-sub', text: [d.mode && `${d.mode} scan`, d.as_of, d.scanned != null && `${fmtCompact(d.scanned)} scanned of ${fmtCompact(d.universe)}`].filter(Boolean).join(' · ') }),
    hits.length ? table(cols, hits.slice(0, 200)) : h('p', { class: 'empty', text: 'No setups in this scan.' }));
}
function ordersCard(f, d) {
  const os = d.orders || [];
  const cols = [
    { label: 'Symbol', get: (r) => r.symbol, cls: 'sym' },
    { label: 'Side', get: (r) => r.side },
    { label: 'Qty', num: true, get: (r) => r.qty ?? (r.notional ? '$' + r.notional : null) },
    { label: 'Type', get: (r) => [r.type, r.order_class].filter(Boolean).join(' · ') },
    { label: 'Stop', num: true, get: (r) => r.stop_loss_stop_price ?? r.stop_price ?? r.plan?.stop },
    { label: 'Target', num: true, get: (r) => r.take_profit_limit_price ?? r.plan?.target },
    { label: 'Max loss', num: true, get: (r) => r.plan?.max_loss != null ? fmtMoney(r.plan.max_loss) : null },
  ];
  return card(`Budget orders · ${os.length}`, f.rel, { w: 'w6 half-lg' },
    h('p', { class: 'card-sub', text: `${d.status || 'proposed'}${d.paper !== false ? ' · paper' : ' · LIVE account'}${d.source ? ' · ' + d.source : ''}` }),
    table(cols, os),
    os.filter((o) => o.why).map((o) => h('p', { class: 'notes', text: `${o.symbol}: ${o.why}` })),
    d.note ? h('p', { class: 'notes', text: d.note }) : null);
}
function riskCard(f, d) {
  const rs = d.results || [];
  return card('Risk check', f.rel, { w: 'w6 half-lg' },
    h('div', { class: 'tiles' }, tileEl('Pass', String(d.pass ?? rs.filter((r) => r.verdict === 'PASS').length), ''), tileEl('Block', String(d.block ?? rs.filter((r) => r.verdict === 'BLOCK').length), ''),
      tileEl('Cash after', fmtMoney(d.cash_after), d.paper !== false ? 'paper' : 'live'), tileEl('Checked', d.now_new_york ? fmtET(d.now_new_york.slice(11, 16)) : (d.checked_at ? fmtClock(d.checked_at) : '—'), d.date || '')),
    h('ul', { class: 'list' }, rs.map((r) => h('li', null,
      h('span', { class: 'verdict-pill', dataset: { v: r.verdict }, text: r.verdict }),
      h('span', { class: 'sym mono', text: `#${r.index} ${r.side || ''} ${r.symbol || ''}` }),
      h('span', { text: r.amount || '' }),
      r.max_loss != null ? h('span', { class: 'when', text: `max loss ${fmtMoney(r.max_loss)}${r.reward_risk != null ? ' · ' + r.reward_risk + 'R' : ''}` }) : null,
      (r.reasons || []).length ? h('div', { style: 'flex-basis:100%' }, r.reasons.map((x) => h('div', { class: 'reason block', text: '✕ ' + x }))) : null,
      (r.warnings || []).length ? h('div', { style: 'flex-basis:100%' }, r.warnings.map((x) => h('div', { class: 'reason', text: '! ' + x }))) : null))),
    (d.warnings || []).length ? h('div', { class: 'notes' }, h('ul', null, d.warnings.map((w) => h('li', { text: w })))) : null);
}
function brokerCard(f, d) {
  const os = [...(d.orders || [])].reverse();
  return card(`Broker tickets · ${os.length}`, f.rel, { w: 'w6 half-lg' },
    h('p', { class: 'card-sub', text: 'Recorded decisions (append-only). The dashboard never sends orders.' }),
    os.length ? h('ul', { class: 'list' }, os.slice(0, 50).map((o) => h('li', null,
      h('span', { class: 'pill', dataset: { s: { approved: 'running', placed: 'done', filled: 'done', declined: 'stopped', denied: 'error', failed: 'error' }[o.status] || 'stopped' }, text: o.status || '—' }),
      h('span', { text: o.plain || `${o.side || ''} ${o.qty || ''} ${o.symbol || ''}` }),
      o.paper === false ? h('span', { class: 'rung', text: 'LIVE' }) : null,
      h('span', { class: 'when', text: o.at ? String(o.at).replace('T', ' ').slice(0, 16) : o.date || '' })))) : h('p', { class: 'empty', text: 'No tickets recorded.' }));
}
function alertsCard(f, d, st) {
  const rung = (st && st.rung) || {};
  const desc = (r) => {
    if (r.type === 'opening_bell') return 'Opening bell';
    if (r.type === 'time') return `${r.label || 'time'} at ${r.at}`;
    if (r.type === 'pct_move') return `moves ±${r.pct}%`;
    return `${r.type} ${r.price != null ? fmtNum(r.price) : ''}`;
  };
  return card(`Alerts · ${(d.rules || []).length} armed`, f.rel, { w: 'w6 half-lg' },
    st?.last_check ? h('p', { class: 'card-sub', text: 'Last check ' + fmtAgo(st.last_check) }) : null,
    h('ul', { class: 'list' }, (d.rules || []).map((r) => h('li', null,
      h('span', { class: 'sym mono', text: r.symbol || 'NYSE' }),
      h('span', { text: desc(r) }),
      r.note ? h('span', { class: 'card-sub', text: r.note }) : null,
      rung[r.id] ? h('span', { class: 'rung', text: '● rang ' + fmtAgo(rung[r.id]) }) : null,
      h('span', { class: 'when', text: r.date || '' })))));
}
function pricesCard(f, d) {
  const det = d.detail || {};
  const entries = Object.entries(d.prices || {});
  return card('Prices', f.rel, { w: 'w6 half-lg' },
    h('p', { class: 'card-sub', text: `as of ${d.as_of ? fmtClock(d.as_of) + ' · ' + fmtAgo(d.as_of) : '—'} · ${d.source || ''} · delayed` }),
    h('div', { class: 'tiles' }, entries.slice(0, 12).map(([sym, px]) => {
      const pc = det[sym]?.prev_close;
      const ch = pc ? (px - pc) / pc : null;
      return tileEl(sym, fmtNum(px), ch == null ? '' : `${ch >= 0 ? '▲ +' : '▼ '}${(ch * 100).toFixed(2)}% vs prev close`);
    })));
}
function portfolioCard(f, d) {
  const pos = d.positions || [];
  return card('Portfolio', f.rel, { w: 'w6 half-lg' },
    h('div', { class: 'tiles' }, tileEl('Cash', fmtMoney(d.cash), ''), tileEl('Positions', String(pos.length), '')),
    pos.length ? table([
      { label: 'Ticker', get: (r) => r.ticker || r.symbol, cls: 'sym' },
      { label: 'Shares', num: true, get: (r) => r.shares ?? r.qty },
      { label: 'Cost', num: true, get: (r) => r.cost != null ? fmtMoney(r.cost) : null },
    ], pos) : null);
}
function journalCard(files) {
  return card(`Journal & notes · ${files.length}`, null, { w: 'w12' },
    files.map((f, i) => h('details', { class: 'jfile', open: i === 0 ? true : null },
      h('summary', null, h('span', { class: 'mono', text: 'trader/' + f.rel }), h('span', { class: 'meta', text: `${fmtAgo(f.mtime)} · ${fmtCompact(f.size)} B` })),
      h('div', { class: 'body md' }, f.text != null ? renderMarkdown(f.text) : h('p', { class: 'empty', text: 'Too large to preview here.' })))));
}
function otherCard(files) {
  return card(`Other files · ${files.length}`, null, { w: 'w12' },
    files.map((f) => h('details', { class: 'jfile' },
      h('summary', null, h('span', { class: 'mono', text: 'trader/' + f.rel }), f.parseError ? h('span', { class: 'rung', text: 'invalid JSON' }) : null, h('span', { class: 'meta', text: `${fmtAgo(f.mtime)} · ${fmtCompact(f.size)} B` })),
      h('div', { class: 'body' },
        f.json !== undefined ? h('div', { class: 'jt' }, jsonTree(f.json, null, 0))
          : f.text != null ? h('pre', { class: 'preview', text: f.text })
            : h('p', { class: 'empty', text: 'Not previewed (binary or too large).' })))));
}
function jsonTree(v, key, depth) {
  const k = key != null ? [h('span', { class: 'k', text: JSON.stringify(String(key)) }), ': '] : [];
  if (v === null) return h('div', { class: 'row' }, k, h('span', { class: 'z', text: 'null' }));
  if (Array.isArray(v) || typeof v === 'object') {
    const entries = Array.isArray(v) ? v.map((x, i) => [i, x]) : Object.entries(v);
    const label = Array.isArray(v) ? `[${entries.length}]` : `{${entries.length}}`;
    const d = h('details', { open: depth < 1 ? true : null }, h('summary', null, k, label));
    let built = false;
    const build = () => { if (built) return; built = true; entries.slice(0, 500).forEach(([kk, vv]) => d.append(jsonTree(vv, kk, depth + 1))); if (entries.length > 500) d.append(h('div', { class: 'row z', text: `… ${entries.length - 500} more` })); };
    if (depth < 1) build(); else d.addEventListener('toggle', build);
    return d;
  }
  const cls = typeof v === 'string' ? 's' : typeof v === 'number' ? 'n' : 'b';
  return h('div', { class: 'row' }, k, h('span', { class: cls, text: typeof v === 'string' ? JSON.stringify(v) : String(v) }));
}

// ---------------------------------------------------------------- global events
function connectGlobal() {
  const src = new EventSource('/api/events');
  src.onmessage = (m) => {
    let ev; try { ev = JSON.parse(m.data); } catch { return; }
    if (ev.type === 'run' && ev.run) upsertRun(ev.run);
    else if (ev.type === 'activity' && ev.skill) {
      state.lastActivity.set(ev.skill, Date.now());
      const r = state.runs.get(ev.runId);
      if (r && !(r.activeSkills || []).includes(ev.skill)) r.activeSkills = [...(r.activeSkills || []), ev.skill];
      flashNode(ev.skill);
      updateNodes();
    } else if (ev.type === 'paper' || ev.type === 'tradingbot') { brainOnEvent(ev); paperOnEvent(ev); analysisOnEvent(ev); if (ev.type === 'tradingbot') researchOnEvent(ev); }
    else if (ev.type === 'agent') { brainOnEvent(ev); philOnEvent(ev); philPmOnEvent(ev); }
    else if (ev.type === 'dev') devOnEvent(ev);
    else if (ev.type === 'spend') brainOnEvent(ev);
    else if (ev.type === 'mission') missionOnEvent(ev);
    else if (ev.type === 'chart') analysisOnEvent(ev);
  };
  // EventSource reconnects by itself; resync the run list when it does
  src.onopen = () => loadRuns();
}
async function loadRuns() {
  try {
    const runs = await api('/api/runs');
    for (const r of runs || []) state.runs.set(r.id, r);
    renderRuns(); updateCounts(); updateNodes();
    if (state.selectedRun) renderRunHead();
    paperOnRun(null, null);
    philOnRun(null, null);
    philPmOnRun(null, null);
    devOnRun(null, null);
  } catch { /* health shows offline */ }
}

// ---------------------------------------------------------------- boot
async function boot() {
  mainView = createStreamView($('stream'), {
    skillTitle,
    getRun: (id) => state.runs.get(id),
    onStatus: (id, status) => { const r = state.runs.get(id); if (r) upsertRun({ ...r, status }); },
    onResult: (id, ev) => {
      const r = state.runs.get(id);
      if (r) {
        r.costUsd = ev.costUsd ?? r.costUsd; r.durationMs = ev.durationMs ?? r.durationMs; if (ev.tokens) r.tokens = ev.tokens;
        if (ev.sessionId) r.sessionId = ev.sessionId;
        if (state.selectedRun === id) renderRunHead();
      }
    },
  });
  initTabs();
  const ctx = { skillTitle, getRun: (id) => state.runs.get(id), runs: () => sortedRuns(), openRun: openRunInConsole };
  initPaper(ctx);
  initPhil(ctx);
  initPhilPm(ctx);
  initUsage(ctx);
  initDev(ctx);
  initBrainLog();
  initMemory(ctx);
  initAnalysis(ctx);
  initResearch(ctx);
  initShell();
  initPalette({
    routines: () => state.routines?.routines || [],
    runRoutine: runRoutineById,
    latestRun: () => sortedRuns()[0] || null,
    openRun: openRunInConsole,
  });
  tickClock();
  setInterval(tickClock, 1000);
  checkHealth();
  setInterval(checkHealth, 30_000);
  setupConsole();
  $('desk-refresh').addEventListener('click', loadTrader);
  renderMap();
  renderRuns();

  const [skills, routines] = await Promise.allSettled([api('/api/skills'), api('/api/routines')]);
  if (skills.status === 'fulfilled' && Array.isArray(skills.value)) {
    state.skills = skills.value;
    state.skillByName = new Map(skills.value.map((x) => [x.name, x]));
    renderMap();
  } else toast('Could not load skills from the server.', 'error');
  if (routines.status === 'fulfilled' && routines.value) {
    state.routines = routines.value;
    state.selectedRoutine = state.routines.routines?.[0]?.id || null;
  }
  renderRoutines();
  renderRoutineDetail();
  await loadRuns();
  const first = sortedRuns()[0];
  if (first) openRun(first.id);
  connectGlobal();
  loadTrader();
  setInterval(() => { updateNodes(); renderRuns(); }, 15_000);
}
boot();
