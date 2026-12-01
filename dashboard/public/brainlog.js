// Claude brain log (Dev tab), Claude spend banners (Paper desk + Dev) and the engine label on the agent panels.
// Data: GET /api/brain/runs, GET /api/runs/:id (+ /stream for the open run), GET /api/claude-spend. All text through textContent (h()).
import { h, $, clear, FINAL, fmtAgo, fmtDur, api, toast, TZ, TZ_LABEL } from './lib.js';
import { onTab, currentTab } from './tabs.js';

const B = { runs: [], spend: null, open: new Set(), logs: new Map(), err: null, dirty: true };
let loadTimer = null;
const fmtPT = (iso) => {
  const t = Date.parse(iso);
  if (isNaN(t)) return '—';
  return new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(t)) + ' ' + TZ_LABEL;
};
const usd = (n) => '$' + (+n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const AGENT_NAMES = { tradingbot: 'TradingBot', phil: 'Phil', 'phil-pm': 'Phil · Polymarket', philpm: 'Phil · Polymarket', 'tradingbot-study': 'Study' };
const agentLabel = (r) => AGENT_NAMES[r.kind] || AGENT_NAMES[r.agent] || r.kind;

// ---------------------------------------------------------------- spend
function spendLine(s) { return s ? `Claude spend: ${usd(s.totalUsd)} of ${s.capUsd ? usd(s.capUsd).replace(/\.00$/, '') : 'no cap'}` : 'Claude spend: —'; }
function renderBanners() {
  const s = B.spend;
  for (const id of ['spend-banner-paper', 'spend-banner-dev']) {
    const el = $(id);
    if (!el) continue;
    clear(el);
    if (!s || !s.paused) { el.hidden = true; continue; }
    el.hidden = false;
    const input = h('input', { type: 'number', min: '1', step: '1', class: 'spend-cap-input', 'aria-label': 'New Claude spend cap in USD', placeholder: `new cap > ${Math.ceil(s.totalUsd)}` });
    const resume = h('button', { type: 'button', class: 'btn btn-primary btn-sm', text: 'Resume' });
    resume.addEventListener('click', async () => {
      const n = Number(input.value);
      if (!input.value || !Number.isFinite(n)) { input.focus(); toast('Enter a new cap above the current spend first (or reset the counter).', 'error'); return; }
      resume.disabled = true;
      try { await api('/api/tradingbot', { method: 'POST', body: { claudeSpendCapUsd: n } }); toast('Claude spend cap raised — resumed.', 'ok'); await loadSpend(); }
      catch (e) { toast(e.message, 'error'); } finally { resume.disabled = false; }
    });
    const reset = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'Reset counter…' });
    reset.addEventListener('click', async () => {
      if (window.prompt('Reset the Claude spend counter to $0? Type RESET to confirm.') !== 'RESET') return;
      try { await api('/api/claude-spend/reset', { method: 'POST', body: { confirm: 'RESET' } }); toast('Claude spend counter reset.', 'ok'); await loadSpend(); }
      catch (e) { toast(e.message, 'error'); }
    });
    el.append(h('div', { class: 'banner spend-banner', dataset: { lv: 'bad' }, role: 'alert' },
      h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: '✕' }),
      h('span', null, h('strong', { text: s.message || 'Claude spend cap reached — paused' }),
        ' Claude cycles, study and runs are paused; Hermes-only jobs keep running. Raise the cap to resume, or reset the counter.'),
      h('span', { class: 'spend-actions' }, input, resume, reset)));
  }
  const head = $('brain-spend'); if (head) head.textContent = spendLine(s);
  const u = $('usage-spend'); if (u) u.textContent = spendLine(s);
}
async function loadSpend() {
  try { B.spend = await api('/api/claude-spend'); } catch { /* keep last */ }
  renderBanners();
}

// ---------------------------------------------------------------- engine labels on the agent panels
const LABELS = { tradingbot: 'bot-label', phil: 'phil-label', philpm: 'philpm-label' };
export function applyEngineLabel(agent, b) {
  const el = $(LABELS[agent]);
  if (!el || !b) return;
  if (el.dataset.orig == null) el.dataset.orig = el.textContent;
  el.textContent = b.brain === 'claude'
    ? `${agent === 'tradingbot' ? 'TradingBot — ' : ''}Brain: Claude (${b.claudeModel || 'sonnet'}) · Worker: Hermes (${b.workerModel || b.model || 'local model'})`
    : el.dataset.orig;
}
async function loadLabels() {
  for (const a of Object.keys(LABELS)) {
    try { applyEngineLabel(a, await api(`/api/tradingbot?agent=${a}`)); } catch { /* panel keeps its default text */ }
  }
}

// ---------------------------------------------------------------- log list
async function load() {
  B.dirty = false;
  try { const d = await api('/api/brain/runs'); B.runs = d.runs || []; B.spend = d.spend || B.spend; B.err = null; }
  catch (e) { B.err = e.message; }
  render();
  renderBanners();
}
function schedule(ms = 500) { clearTimeout(loadTimer); loadTimer = setTimeout(() => { if (currentTab() === 'dev') load(); else B.dirty = true; }, ms); }

function engineTag(r) { return r.hermesOnly ? 'Hermes only' : `Claude${r.model ? ' · ' + r.model : ''}`; }
function render() {
  const root = $('brain-log');
  if (!root) return;
  clear(root);
  if (B.err) { root.append(h('p', { class: 'empty', text: `Could not load the brain log: ${B.err}` })); return; }
  if (!B.runs.length) { root.append(h('p', { class: 'empty', text: 'No brain runs yet. When brain = claude, each scheduled cycle, study session and daily review shows up here.' })); return; }
  for (const r of B.runs) {
    const open = B.open.has(r.id);
    const head = h('button', { type: 'button', class: 'bl-row', 'aria-expanded': String(open), dataset: { s: r.status } },
      h('span', { class: 'bl-time', text: fmtPT(r.createdAt) }),
      h('span', { class: 'bl-agent', text: agentLabel(r) + (r.mode ? ' · ' + r.mode : '') }),
      h('span', { class: 'bl-eng', dataset: { e: r.hermesOnly ? 'hermes' : 'claude' }, text: engineTag(r) }),
      h('span', { class: 'bl-status', dataset: { s: r.status }, text: r.status }),
      h('span', { class: 'bl-num', text: r.durationMs ? fmtDur(r.durationMs) : r.status === 'running' ? 'running…' : '—' }),
      h('span', { class: 'bl-num', text: r.hermesOnly ? '$0.00' : r.costUsd == null ? '—' : usd(r.costUsd) }),
      h('span', { class: 'bl-num', text: r.hermesOnly ? '—' : `${r.workers} worker${r.workers === 1 ? '' : 's'}` }));
    head.addEventListener('click', () => toggle(r.id));
    const item = h('div', { class: 'bl-item' }, head);
    if (open) item.append(h('div', { class: 'bl-log', id: `bl-log-${r.id}`, role: 'log', tabindex: '0', 'aria-label': `${agentLabel(r)} run log` }));
    root.append(item);
  }
  for (const id of B.open) paintLog(id);
}
function toggle(id) {
  if (B.open.has(id)) { B.open.delete(id); closeStream(id); B.logs.delete(id); }
  else { B.open.add(id); openLog(id); }
  render();
}

// ---------------------------------------------------------------- one run's console log
function closeStream(id) { const L = B.logs.get(id); if (L && L.es) { L.es.close(); L.es = null; } }
async function openLog(id) {
  const L = { events: [], workers: [], es: null, timer: null };
  B.logs.set(id, L);
  const refreshWorkers = async () => {
    try { const d = await api(`/api/runs/${id}`); L.workers = d.workers || []; paintLog(id); } catch { /* ignore */ }
  };
  await refreshWorkers();
  if (!B.open.has(id)) return;
  const es = new EventSource(`/api/runs/${id}/stream`);
  L.es = es;
  es.onmessage = (m) => {
    let ev; try { ev = JSON.parse(m.data); } catch { return; }
    L.events.push(ev);
    clearTimeout(L.timer);
    L.timer = setTimeout(() => { paintLog(id); }, 150);
    if (ev.type === 'tool_result' || ev.type === 'status') { clearTimeout(L.wt); L.wt = setTimeout(refreshWorkers, 1500); }
    if (ev.type === 'status' && FINAL.has(ev.status)) { es.close(); L.es = null; schedule(300); }
  };
  es.onerror = () => { es.close(); L.es = null; };
}
const short = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
function toolLine(ev) {
  const i = ev.input || {};
  const main = i.command ?? i.file_path ?? i.path ?? i.pattern ?? i.query ?? i.url ?? (Object.keys(i).length ? JSON.stringify(i) : '');
  return `${ev.name === 'Bash' ? '$' : ev.name}${ev.name === 'Bash' ? '' : ':'} ${short(String(main).replace(/\s+/g, ' '), 600)}`;
}
function paintLog(id) {
  const box = $(`bl-log-${id}`);
  const L = B.logs.get(id);
  if (!box || !L) return;
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 24;
  clear(box);
  const items = [];
  for (const ev of L.events) {
    if (ev.type === 'text' && ev.text) items.push({ t: ev.t, node: h('div', { class: 'bl-ev bl-text', text: ev.text }) });
    else if (ev.type === 'tool') {
      const deleg = ev.name === 'Bash' && /hermes_task\.py/.test(String(ev.input?.command || ''));
      items.push({ t: ev.t, node: h('div', { class: 'bl-ev bl-tool' + (deleg ? ' bl-deleg' : ''), text: (deleg ? '↳ delegate  ' : '') + toolLine(ev) }) });
    } else if (ev.type === 'tool_result') items.push({ t: ev.t, node: h('div', { class: 'bl-ev bl-res' + (ev.isError ? ' bl-err' : ''), text: short(ev.text, 400) }) });
    else if (ev.type === 'stderr') items.push({ t: ev.t, node: h('div', { class: 'bl-ev bl-err', text: ev.text }) });
    else if (ev.type === 'result') items.push({ t: ev.t, node: h('div', { class: 'bl-ev bl-final', text: `Result${ev.costUsd != null ? ` · ${usd(ev.costUsd)}` : ''}: ${short(ev.text, 1500)}` }) });
    else if (ev.type === 'user') items.push({ t: ev.t, node: h('div', { class: 'bl-ev bl-user', text: ev.text }) });
  }
  for (const w of L.workers) {
    const reply = w.result ? short(w.result, 1500) : w.status === 'running' || w.status === 'queued' ? '(working…)' : `(${w.status}${w.note ? ': ' + w.note : ''})`;
    items.push({ t: w.createdAt, node: h('div', { class: 'bl-ev bl-worker' },
      h('div', { class: 'bl-worker-head', text: `Hermes worker · ${w.status}${w.durationMs ? ' · ' + fmtDur(w.durationMs) : ''} · ${short(String(w.title || '').replace(/^Worker:\s*/, ''), 100)}` }),
      h('div', { class: 'bl-worker-reply', text: reply })) });
  }
  items.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  if (!items.length) box.append(h('p', { class: 'empty', text: 'No output yet.' }));
  for (const it of items) box.append(it.node);
  if (atBottom) box.scrollTop = box.scrollHeight;
}

// ---------------------------------------------------------------- hooks used by app.js
export function initBrainLog() {
  const r = $('brain-refresh'); if (r) r.addEventListener('click', () => load());
  onTab((t) => { if (t === 'dev') load(); else if (t === 'usage') loadSpend(); });
  loadSpend();
  loadLabels();
  if (currentTab() === 'dev') load();
}
export function brainOnEvent(ev) {
  if (ev.type === 'spend') { B.spend = ev.spend; renderBanners(); return; }
  const st = ev.state;
  if (ev.type === 'tradingbot' && st) applyEngineLabel('tradingbot', st);
  else if (ev.type === 'agent' && st && ev.agent) applyEngineLabel(ev.agent, st);
}
export function brainOnRun(run) {
  if (run && (run.brain || run.hermesOnly || run.kind === 'hermes-task')) schedule(run.status === 'running' || FINAL.has(run.status) ? 400 : 1200);
}
