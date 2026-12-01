// Run/pause controls + latest-run stream for a Hermes trading agent page (Phil, Phil · Polymarket).
// State from GET/POST /api/tradingbot?agent=<id>, run now via POST /api/tradingbot/cycle?agent=<id>. Text via textContent (h()).
import { h, $, clear, FINAL, fmtAgo, fmtCompact, fmtWhenET, fmtIn, api, toast } from './lib.js';
import { createStreamView, engineBadge, tokTotal, tokDetail } from './stream.js';

/**
 * opts: {agent, kind, name, ctx, hasAccount(): bool, onChange(): void, desc(bot): string,
 *        ids: {body, stats, stream, runHead, live, dot}}
 */
export function createAgentControls(opts) {
  const { agent, kind, name, ctx, ids } = opts;
  const Q = `?agent=${encodeURIComponent(agent)}`;
  const S = { bot: null, err: null };
  const view = createStreamView($(ids.stream), { skillTitle: ctx.skillTitle, getRun: ctx.getRun, onStatus: () => renderRunHead() });
  const changed = () => { try { opts.onChange?.(); } catch (e) { console.warn(e); } };

  async function load() {
    try { S.bot = await api('/api/tradingbot' + Q); S.err = null; }
    catch (e) { S.err = e.message; }
    markDot();
    changed();
  }
  function onState(state) { S.bot = { ...(S.bot || {}), ...state }; S.err = null; markDot(); changed(); }
  function markDot() {
    const dot = $(ids.dot);
    if (dot) { dot.dataset.on = String(!!S.bot?.enabled); dot.title = S.bot?.enabled ? `${name} is on` : ''; }
  }
  async function setEnabled(next) {
    try {
      const r = await api('/api/tradingbot' + Q, { method: 'POST', body: { enabled: next } });
      if (r && typeof r === 'object') S.bot = { ...S.bot, ...r };
      toast(next ? `${name} switched on.` : `${name} paused.`, 'ok');
    } catch (e) { toast(`${name} update failed: ${e.message}`, 'error'); }
    load();
  }
  async function runNow() {
    try {
      const r = await api('/api/tradingbot/cycle' + Q, { method: 'POST', body: {} });
      toast(`${name} cycle started.`, 'ok');
      if (r && r.id) ctx.onRunStarted?.(r);
    } catch (e) {
      toast(e.status === 409 ? `The local model is busy: ${e.message}` : `Could not start a ${name} cycle: ${e.message}`, 'error');
    }
    load();
  }
  const canRun = () => { const b = S.bot; return !!(b && b.hermes?.installed !== false && b.ollama?.up !== false && !b.running && opts.hasAccount()); };
  const runLabel = (idle) => { const b = S.bot; return b?.running ? (b.runKind === kind ? 'Cycle running…' : 'Model busy…') : idle; };

  /** Hero buttons: run now + pause/resume. */
  function heroButtons() {
    const b = S.bot;
    const run = h('button', { type: 'button', class: 'btn btn-primary', disabled: canRun() ? null : true }, runLabel(`Run ${name} now`));
    run.addEventListener('click', () => { run.disabled = true; runNow(); });
    const pause = h('button', { type: 'button', class: 'btn', disabled: b ? null : true }, b?.enabled ? `Pause ${name}` : `Resume ${name}`);
    pause.addEventListener('click', () => { pause.disabled = true; setEnabled(!b?.enabled); });
    return [run, pause];
  }

  function render() {
    const body = clear($(ids.body));
    const b = S.bot;
    const live = $(ids.live);
    if (live) live.dataset.s = b?.running && b.runKind === kind ? 'running' : b?.enabled ? 'on' : 'off';
    if (!b) { body.append(h('p', { class: 'empty', text: S.err ? `${name} status unavailable: ${S.err}` : 'Loading…' })); updateRun(); return; }
    const sw = h('button', { type: 'button', role: 'switch', class: 'switch', 'aria-checked': String(!!b.enabled), 'aria-describedby': ids.body + '-desc' },
      h('span', { class: 'switch-track', 'aria-hidden': 'true' }, h('span', { class: 'switch-thumb' })), h('span', { class: 'switch-text', text: b.enabled ? 'On' : 'Paused' }));
    sw.addEventListener('click', () => {
      const next = !b.enabled;
      sw.setAttribute('aria-checked', String(next)); sw.querySelector('.switch-text').textContent = next ? 'On' : 'Paused';
      setEnabled(next);
    });
    const desc = b.enabled ? opts.desc(b) : `Paused — no scheduled ${name} cycles.`;
    const notices = [];
    const banner = (lv, icon, text) => h('div', { class: 'banner', dataset: { lv } }, h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: icon }), text);
    if (b.hermes && !b.hermes.installed) notices.push(banner('bad', '✕', `Hermes Agent is not installed — ${name} cannot run.`));
    if (b.ollama && !b.ollama.up) notices.push(banner('warn', '!', 'Ollama is not responding.'));
    if (b.note) notices.push(banner('warn', '!', b.note));
    const runBtn = h('button', { type: 'button', class: 'btn btn-primary', disabled: canRun() ? null : true }, runLabel('Run cycle now'));
    runBtn.addEventListener('click', () => { runBtn.disabled = true; runNow(); });
    const hint = !opts.hasAccount() ? 'Create the account first.' : canRun() ? `Starts one ${name} cycle now, outside the schedule.` : b.running ? 'One Hermes run at a time.' : 'Needs Hermes and Ollama.';
    body.append(
      h('div', { class: 'bot-top' }, h('div', { class: 'bot-switch' }, sw, h('p', { class: 'hint', id: ids.body + '-desc', text: desc }))),
      ...notices,
      h('dl', { class: 'bot-stats', id: ids.stats }),
      h('div', { class: 'goal-row' }, h('span', { class: 'hint', text: hint }), runBtn),
    );
    renderStats();
    updateRun();
  }
  function renderStats() {
    const dl = $(ids.stats);
    if (!dl || !S.bot) return;
    const b = S.bot;
    const last = typeof b.lastCycle === 'string' ? b.lastCycle : null, next = typeof b.nextCycle === 'string' ? b.nextCycle : null;
    const state = b.running ? (b.runKind === kind ? 'running a cycle' : 'waiting — the model is busy') : b.enabled ? 'waiting' : 'paused';
    clear(dl).append(
      h('div', null, h('dt', { text: 'Last cycle' }), h('dd', { title: last ? fmtWhenET(last) : null, text: last ? fmtAgo(last) : 'never' })),
      h('div', null, h('dt', { text: 'Next cycle' }), h('dd', { title: next ? fmtWhenET(next) : null, text: !b.enabled ? 'paused' : next ? `${fmtIn(next)} · ${fmtWhenET(next)}` : '—' })),
      h('div', null, h('dt', { text: 'State' }), h('dd', { text: state })),
    );
  }

  // ---- latest run of this agent (reuses the console stream renderer)
  function updateRun() {
    const r = (ctx.runs() || []).find((x) => x.kind === kind) || null;
    if (!r) { if (view.id !== null || !$(ids.stream).firstChild) view.open(null, `No ${name} cycles yet. Switch it on or press Run cycle now.`); }
    else if (view.id !== r.id) view.open(r);
    else if (!FINAL.has(r.status) && !view.es) view.connect(r.id);
    renderRunHead();
  }
  function renderRunHead() {
    const head = clear($(ids.runHead));
    const r = view.id ? ctx.getRun(view.id) : null;
    head.append(h('span', { class: 'group-label', text: 'Latest cycle' }));
    if (!r) return;
    const tk = tokTotal(r.tokens);
    head.append(
      h('span', { class: 'pill', dataset: { s: r.status }, text: r.status }),
      engineBadge(r),
      h('span', { class: 'meta', text: [fmtWhenET(r.createdAt), tk != null ? `${fmtCompact(tk)} tokens` : null, '$0'].filter(Boolean).join(' · '), title: tokDetail(r.tokens) || null }),
      h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => ctx.openRun(r.id) }, 'Open in console'),
    );
  }
  /** Run events from app.js: returns true when the run belongs to this agent and just finished. */
  function onRun(run, prev) {
    if (run && run.kind !== kind) return false;
    updateRun();
    if (run && !prev) load();
    if (run && prev && !FINAL.has(prev.status) && FINAL.has(run.status)) { load(); return true; }
    return false;
  }
  return { state: S, load, onState, render, renderStats, heroButtons, onRun };
}
