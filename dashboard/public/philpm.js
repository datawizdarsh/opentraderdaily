// Phil · Polymarket page: paper prediction-market bankroll (phil_pm.py ledger in trader/phil-pm).
// Data via GET /api/philpm ({exists, status, bets}); controls via agentctl.js; live refresh from /api/events ({type:'agent', agent:'philpm'}).
// All text via textContent (h()); question text from Polymarket is untrusted and only ever rendered as text.
import { h, $, clear, fmtMoney, fmtNum, fmtWhenET, fmtIn, api, toast, dataTable, pnl, signedPct, meter, levelOf } from './lib.js';
import { onTab, currentTab } from './tabs.js';
import { createAgentControls } from './agentctl.js';

const AGENT = 'philpm';
const D = { data: null, err: null, dirty: true };
let ctl = null, timer = null, creating = false;
const has = () => !!(D.data && D.data.exists && D.data.status);

export function initPhilPm(ctx) {
  ctl = createAgentControls({
    agent: AGENT, kind: 'phil-pm', name: 'Phil · Polymarket', ctx, hasAccount: has, onChange: renderIfVisible,
    ids: { body: 'philpm-bot-body', stats: 'philpm-stats', stream: 'philpm-stream', runHead: 'philpm-run-head', live: 'philpm-live', dot: 'tab-philpm-dot' },
    desc: (b) => `One cycle every ${b.cycleMinutes ?? 60} min, around the clock (prediction markets never close). Bets settle automatically every 15 min. Shares the local model with the other agents.`,
  });
  $('philpm-refresh').addEventListener('click', () => { load(); ctl.load(); });
  onTab((t) => { if (t === AGENT) render(); });
  load();
  ctl.load();
  setInterval(() => { if (currentTab() === AGENT) ctl.renderStats(); }, 30_000);
  setInterval(() => { if (currentTab() === AGENT) load(); }, 120_000);
}
export function philPmOnEvent(ev) {
  if (ev.type !== 'agent' || ev.agent !== AGENT) return;
  if (ev.what === 'state' && ev.state && typeof ev.state === 'object') ctl.onState(ev.state);
  else if (ev.what === 'paper') { clearTimeout(timer); timer = setTimeout(load, 300); }
}
export function philPmOnRun(run, prev) {
  if (ctl.onRun(run, prev)) { clearTimeout(timer); timer = setTimeout(load, 800); }
}

async function load() {
  try { D.data = await api('/api/philpm'); D.err = null; }
  catch (e) { D.err = e.message; }
  D.dirty = true;
  renderIfVisible();
}
function renderIfVisible() {
  if (currentTab() !== AGENT) return;
  if (D.dirty) render(); else { ctl.render(); renderActions(); }
}

const money = (v) => fmtMoney(Math.abs(+v || 0));
const prob = (v) => (v == null || isNaN(+v) ? '—' : fmtNum(+v, 2));
const sideChip = (s) => h('span', { class: 'side', dataset: { s: String(s).toUpperCase() === 'YES' ? 'buy' : 'sell' }, text: String(s || '—').toUpperCase() });
function closesIn(iso) {
  if (!iso || !isFinite(Date.parse(iso))) return '—';
  return h('span', { class: 'nowrap', title: fmtWhenET(iso), text: Date.parse(iso) > Date.now() ? `${fmtIn(iso)} · ${fmtWhenET(iso)}` : fmtWhenET(iso) });
}
const question = (b) => h('span', { class: 'reason-txt', title: String(b.question || b.market_id || ''), text: String(b.question || b.market_id || '—') });

function render() {
  D.dirty = false;
  renderHero();
  renderTiles();
  renderOpen();
  renderSettled();
  renderCalibration();
  ctl.render();
}

function renderActions() {
  const box = clear($('philpm-actions'));
  if (has()) box.append(...ctl.heroButtons());
  else if (D.data && !D.err && !D.data.error) box.append(createBtn());
}
function renderHero() {
  renderActions();
  const st = has() ? D.data.status : null;
  if (!st) {
    $('philpm-chip').textContent = 'Paper only · no bankroll yet';
    $('philpm-togo').textContent = 'not started';
    $('philpm-hero-p').textContent = D.err || D.data?.error ? `Unavailable: ${D.err || D.data.error}` : 'No bankroll yet. Create a $500 paper bankroll to start; the goal is +20% this week, scored on honest probabilities.';
    for (const id of ['philpm-eq', 'philpm-pnl', 'philpm-cash', 'philpm-pct']) $(id).textContent = '—';
    $('philpm-pnl').style.color = '';
    $('philpm-ring').style.strokeDasharray = '0 100';
    return;
  }
  const target = +st.goal?.target_equity || (+st.start_balance || 500) * 1.2;
  const eq = +st.equity, total = +st.total_pnl || 0;
  const open = st.counts?.open ?? (st.open || []).length;
  $('philpm-chip').textContent = `Paper only · ${open} open bet${open === 1 ? '' : 's'}${st.halted ? ' · HALTED' : ''}`;
  $('philpm-togo').textContent = eq >= target ? 'target reached' : `${money(target - eq)} to go`;
  $('philpm-hero-p').textContent = `Grow ${money(st.start_balance)} to ${money(target)} (+${fmtNum(st.goal?.pct ?? 20, 0)}%). No new bets at or below ${money(st.halt_at)}. Max stake now ${money(st.caps?.max_stake_now)}.`;
  $('philpm-eq').textContent = money(eq);
  $('philpm-pnl').textContent = (total < 0 ? '−' : '+') + money(total);
  $('philpm-pnl').style.color = total < 0 ? 'var(--bad-text)' : 'var(--good-text)';
  $('philpm-pnl-l').textContent = `total P&L · ${signedPct(st.total_pnl_pct)}`;
  $('philpm-cash').textContent = money(st.cash);
  const prog = st.goal?.progress_pct;
  const ring = Math.max(0, Math.min(100, +prog || 0));
  $('philpm-pct').textContent = prog == null ? '—' : `${Math.round(+prog)}%`;
  $('philpm-pct-l').textContent = `of the +${money(target - (+st.start_balance || 0))} goal gain`;
  requestAnimationFrame(() => { $('philpm-ring').style.strokeDasharray = `${ring} 100`; });
}

function tile(label, value, detail, extra) {
  return h('div', { class: 'tile' }, h('div', { class: 'l', text: label }), h('div', { class: 'v' }, value), detail ? h('div', { class: 'd' }, detail) : null, extra || null);
}
function renderTiles() {
  const box = clear($('philpm-tiles'));
  if (D.err && !D.data) { box.append(h('div', { class: 'desk-empty' }, h('strong', { text: 'Bankroll unavailable' }), D.err)); return; }
  if (!D.data) { box.append(h('p', { class: 'empty', text: 'Loading…' })); return; }
  if (!has()) {
    box.append(h('div', { class: 'desk-empty' }, h('strong', { text: 'No Polymarket bankroll yet' }),
      D.data.error ? D.data.error : 'A separate $500 paper bankroll (trader/phil-pm). Bets are simulated against live public prices. ', D.data.error ? null : createBtn()));
    return;
  }
  const st = D.data.status, c = st.counts || {}, sc = st.score || {};
  const start = +st.start_balance || 500;
  const haltShare = start - st.halt_at > 0 ? Math.max(0, start - +st.equity) / (start - +st.halt_at) : 0;
  box.append(
    tile('Equity', money(st.equity), h('span', null, pnl(st.total_pnl), ` vs ${money(start)} start`),
      meter(haltShare, st.halted ? 'bad' : levelOf(haltShare, 0.5), st.halted ? 'halted' : `${Math.round(haltShare * 100)}% of halt buffer`, `Drawdown ${Math.round(haltShare * 100)}% of the way to the ${money(st.halt_at)} halt`)),
    tile('Cash', money(st.cash), `open value ${money(st.open_value)}`),
    tile('Total P&L', pnl(st.total_pnl), h('span', null, 'realized ', h('b', { class: 'mono', text: fmtMoney(st.realized_pnl) }), ' · open ', h('b', { class: 'mono', text: fmtMoney(st.unrealized_pnl) }))),
    tile('Bets', `${c.open ?? 0} open`, `${c.won ?? 0} won · ${c.lost ?? 0} lost${c.void ? ` · ${c.void} void` : ''} · max ${st.caps?.max_open_bets ?? 10} open`),
    tile('Brier vs market', sc.n ? `${prob(sc.brier)} vs ${prob(sc.market_brier)}` : '—',
      sc.n ? h('span', null, 'skill ', pnl(sc.skill, (sc.skill > 0 ? '+' : '') + fmtNum(sc.skill, 3)), ` · n=${sc.n} · lower Brier is better`) : 'scored once bets settle'),
  );
  if (st.halted) box.prepend(h('div', { class: 'banner banner-halt', dataset: { lv: 'bad' }, role: 'alert' },
    h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: '✕' }), h('strong', { text: 'HALTED · ' }), `Equity is at or below ${money(st.halt_at)} — no new bets.`));
}

function renderOpen() {
  const box = clear($('philpm-open')), sub = $('philpm-open-sub');
  if (!has()) { sub.textContent = ''; box.append(h('p', { class: 'empty', text: 'No bankroll.' })); return; }
  const rows = D.data.status.open || [];
  sub.textContent = rows.length ? `${rows.length} open · marked to the live price (${rows.filter((b) => b.mark_source && b.mark_source !== 'gamma').length} at cost)` : '';
  if (!rows.length) { box.append(h('p', { class: 'empty', text: 'No open bets.' })); return; }
  box.append(dataTable([
    { label: 'Question', cls: 'notes-cell', get: question },
    { label: 'Side', get: (b) => sideChip(b.side) },
    { label: 'Stake', num: true, get: (b) => fmtMoney(b.stake_usd) },
    { label: 'Cost/share', num: true, get: (b) => prob(b.cost_per_share) },
    { label: 'Prob', num: true, get: (b) => prob(b.prob) },
    { label: 'Edge', num: true, get: (b) => prob(b.edge) },
    { label: 'Mark', num: true, get: (b) => b.mark == null ? '—' : prob(b.mark) },
    { label: 'Unrealized', num: true, get: (b) => pnl(b.unrealized_pnl_usd) },
    { label: 'Closes (PT)', get: (b) => closesIn(b.end_date) },
  ], rows, { caption: 'Open Polymarket paper bets' }));
}
function renderSettled() {
  const box = clear($('philpm-settled')), sub = $('philpm-settled-sub');
  if (!has()) { sub.textContent = ''; box.append(h('p', { class: 'empty', text: 'No bankroll.' })); return; }
  const rows = (D.data.bets || []).filter((b) => b.status && b.status !== 'open')
    .sort((a, b) => (Date.parse(b.settled_ts || b.ts) || 0) - (Date.parse(a.settled_ts || a.ts) || 0));
  sub.textContent = rows.length ? `${rows.length} settled (latest 50 bets)` : '';
  if (!rows.length) { box.append(h('p', { class: 'empty', text: 'Nothing settled yet.' })); return; }
  const OUT = { won: 'WON', lost: 'LOST', void: 'VOID' };
  box.append(dataTable([
    { label: 'Settled (PT)', get: (b) => h('span', { class: 'mono nowrap', text: b.settled_ts ? fmtWhenET(b.settled_ts) : '—' }) },
    { label: 'Question', cls: 'notes-cell', get: question },
    { label: 'Side', get: (b) => sideChip(b.side) },
    { label: 'Prob', num: true, get: (b) => prob(b.prob) },
    { label: 'Outcome', get: (b) => h('span', { class: 'pill', dataset: { s: b.status === 'won' ? 'done' : b.status === 'lost' ? 'error' : 'stopped' }, text: OUT[b.status] || String(b.status).toUpperCase() }) },
    { label: 'P&L', num: true, get: (b) => pnl(b.pnl_usd) },
    { label: 'Brier', num: true, get: (b) => b.brier == null ? '—' : `${fmtNum(b.brier, 3)}${b.market_brier != null ? ` vs ${fmtNum(b.market_brier, 3)}` : ''}` },
  ], rows, { caption: 'Settled Polymarket paper bets, newest first', tall: true }));
}
function renderCalibration() {
  const box = clear($('philpm-cal'));
  const cal = has() ? D.data.status.score?.calibration || [] : [];
  if (!cal.length) { box.append(h('p', { class: 'empty', text: 'Calibration appears once bets settle.' })); return; }
  box.append(dataTable([
    { label: 'Stated prob', get: (r) => r.bucket },
    { label: 'Bets', num: true, get: (r) => String(r.n) },
    { label: 'Mean prob', num: true, get: (r) => prob(r.mean_prob) },
    { label: 'Hit rate', num: true, get: (r) => prob(r.hit_rate) },
    { label: 'Gap', num: true, get: (r) => (r.hit_rate == null || r.mean_prob == null ? '—' : pnl(+r.hit_rate - +r.mean_prob, fmtNum(+r.hit_rate - +r.mean_prob, 2))) },
  ], cal, { caption: 'Calibration buckets: a well-calibrated forecaster has hit rate ≈ mean prob' }));
}

// ---- create bankroll (server runs a fixed `init --balance 500`)
async function createBankroll(btn) {
  if (creating) return;
  creating = true; btn.disabled = true;
  try {
    await api('/api/philpm/init', { method: 'POST', body: {} });
    toast('Phil · Polymarket $500 paper bankroll is ready.', 'ok');
    load(); ctl.load();
  } catch (e) {
    toast(`Could not create the bankroll: ${e.message}`, 'error');
    btn.disabled = false;
  } finally { creating = false; }
}
function createBtn() {
  const b = h('button', { type: 'button', class: 'btn btn-primary' }, 'Create $500 bankroll');
  b.addEventListener('click', () => createBankroll(b));
  return b;
}
