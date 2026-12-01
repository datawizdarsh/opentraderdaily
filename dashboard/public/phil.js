// Phil page: the second Hermes paper trader with its own account (trader/paper-phil).
// Data via /api/paper?agent=phil (+ /api/mission); controls via agentctl.js; live refresh from /api/events ({type:'agent', agent:'phil'}).
// Account tiles, equity curve, positions and trade log reuse the Paper desk renderers. All text via textContent (h()).
import { h, $, clear, fmtMoney, api, toast } from './lib.js';
import { onTab, currentTab } from './tabs.js';
import { hasAccountOf, renderTilesInto, renderTodayInto, renderEquityInto, renderPositionsInto, renderTradesInto } from './paper.js';
import { createAgentControls } from './agentctl.js';

const AGENT = 'phil';
const F = { paper: null, mission: null, err: null, dirty: true };
let ctl = null, paperTimer = null, creating = false;

export function initPhil(ctx) {
  ctl = createAgentControls({
    agent: AGENT, kind: 'phil', name: 'Phil', ctx, hasAccount: () => hasAccountOf(F.paper), onChange: renderIfVisible,
    ids: { body: 'phil-bot-body', stats: 'phil-stats', stream: 'phil-stream', runHead: 'phil-run-head', live: 'phil-live', dot: 'tab-phil-dot' },
    desc: (b) => `Cycles every ${b.cycleMinutes ?? 30} min in the regular session, every ${b.cryptoCycleMinutes ?? 60} min otherwise (crypto only). Shares the local model with the other agents: whoever is most overdue goes first. Stops and targets are filled by the monitor even when paused.`,
  });
  $('phil-refresh').addEventListener('click', () => { loadPaper(); ctl.load(); });
  onTab((t) => { if (t === AGENT) render(); });
  let lastW = 0;
  window.addEventListener('resize', () => {
    clearTimeout(initPhil._rz);
    initPhil._rz = setTimeout(() => { const w = window.innerWidth; if (w !== lastW && currentTab() === AGENT) { lastW = w; renderEquityInto($('phil-equity'), $('phil-equity-sub'), F.paper); } }, 200);
  });
  loadPaper();
  ctl.load();
  setInterval(() => { if (currentTab() === AGENT) ctl.renderStats(); }, 30_000);
  setInterval(() => { if (currentTab() === AGENT) loadPaper(); }, 60_000);
}

export function philOnEvent(ev) {
  if (ev.type !== 'agent' || ev.agent !== AGENT) return;
  if (ev.what === 'state' && ev.state && typeof ev.state === 'object') ctl.onState(ev.state);
  else if (ev.what === 'paper') { clearTimeout(paperTimer); paperTimer = setTimeout(loadPaper, 300); }
}
export function philOnRun(run, prev) {
  if (ctl.onRun(run, prev)) { clearTimeout(paperTimer); paperTimer = setTimeout(loadPaper, 800); }
}

async function loadPaper() {
  try {
    const [p, m] = await Promise.all([api('/api/paper?agent=' + AGENT), api('/api/mission').catch(() => null)]);
    F.paper = p; F.mission = m; F.err = null;
  } catch (e) { F.err = e.message; }
  F.dirty = true;
  renderIfVisible();
}
function renderIfVisible() {
  if (currentTab() !== AGENT) return;
  if (F.dirty) render(); else { ctl.render(); renderHeroActions(); }
}

function render() {
  F.dirty = false;
  renderHero();
  renderTilesInto($('phil-tiles'), F.paper, { err: F.err });
  if (F.paper && !F.err && !hasAccountOf(F.paper)) $('phil-tiles').append(emptyState());
  renderTodayInto($('phil-today'), F.paper);
  renderEquityInto($('phil-equity'), $('phil-equity-sub'), F.paper);
  renderPositionsInto($('phil-positions'), $('phil-pos-sub'), F.paper);
  renderTradesInto($('phil-trades'), $('phil-trades-sub'), F.paper);
  ctl.render();
}

// ---- mission ring: the weekly mission's % goal applied to Phil's own start balance
const money = (v) => fmtMoney(Math.abs(+v || 0));
function missionGoal() {
  const text = F.mission?.active ? F.mission?.mission?.text || '' : '';
  const tm = text.match(/from \$(\d+(?:\.\d+)?) to \$(\d+(?:\.\d+)?)/i);
  const pct = tm && +tm[1] > 0 ? +tm[2] / +tm[1] - 1 : 0.2;
  const ends = (text.match(/→\s*(\w{3} \d{4}-\d{2}-\d{2})[^(]*\(([^)]+)\)/) || [])[2] || null;
  return { pct, ends, fromMission: !!tm };
}
function renderHero() {
  const a = hasAccountOf(F.paper) ? F.paper.status.account : null;
  const g = missionGoal();
  const gauge = $('phil-gauge');
  gauge.querySelectorAll('.orbit').forEach((o) => o.remove());
  renderHeroActions();
  if (!a) {
    $('phil-chip').textContent = 'Paper only · no account yet';
    $('phil-togo').textContent = 'not started';
    $('phil-hero-p').textContent = F.err ? `Phil's account is unavailable: ${F.err}` : `Phil has no account yet. Create his own $500 paper account to start; his goal is the weekly mission's +${Math.round(g.pct * 100)}% on his own money.`;
    for (const id of ['phil-eq', 'phil-pnl', 'phil-cash', 'phil-pct']) $(id).textContent = '—';
    $('phil-pnl').style.color = '';
    $('phil-ring').style.strokeDasharray = '0 100';
    return;
  }
  const start = +a.start_balance || 500, eq = +a.equity;
  const target = Math.round(start * (1 + g.pct) * 100) / 100;
  const total = eq - start;
  const positions = F.paper.status.positions || [];
  $('phil-chip').textContent = `Paper only · ${positions.length} position${positions.length === 1 ? '' : 's'} open`;
  $('phil-togo').textContent = eq >= target ? 'target reached' : `${money(target - eq)} to go`;
  $('phil-hero-p').textContent = `Grow ${money(start)} to ${money(target)} (+${Math.round(g.pct * 100)}%${g.fromMission ? ', the weekly mission' : ''})${g.ends ? ` by Friday ${g.ends}` : ''}. Own account, same hard rules: ${money(a.halt_level ?? start * 0.9)} halt, −10% daily limit.`;
  $('phil-eq').textContent = money(eq);
  $('phil-pnl').textContent = (total < 0 ? '−' : '+') + money(total);
  $('phil-pnl').style.color = total < 0 ? 'var(--bad-text)' : 'var(--good-text)';
  $('phil-pnl-l').textContent = `total P&L · ${total >= 0 ? '+' : '−'}${Math.abs(start ? total / start * 100 : 0).toFixed(2)}%`;
  $('phil-cash').textContent = money(a.cash);
  const pct = Math.max(0, Math.min(100, (eq / target) * 100));
  $('phil-pct').textContent = Math.round(pct) + '%';
  $('phil-pct-l').textContent = `of ${money(target)} target`;
  requestAnimationFrame(() => { $('phil-ring').style.strokeDasharray = `${pct} 100`; });
  positions.slice(0, 8).forEach((pos, i, arr) => {
    const ang = (-90 + (360 / arr.length) * i) * Math.PI / 180;
    const o = h('span', { class: 'orbit', text: String(pos.symbol || '').replace(/-USD$/, '').slice(0, 5),
      title: `${pos.symbol} ${+pos.unrealized_pct > 0 ? '+' : ''}${pos.unrealized_pct ?? '—'}%` });
    o.style.left = `${50 + 50 * Math.cos(ang)}%`; o.style.top = `${50 + 50 * Math.sin(ang)}%`;
    gauge.append(o);
  });
}
function renderHeroActions() {
  const box = clear($('phil-actions'));
  if (hasAccountOf(F.paper)) box.append(...ctl.heroButtons());
  else if (F.paper && !F.err) box.append(createBtn());
}

// ---- create account (one fixed $500 init; never a reset from this page)
async function createAccount(btn) {
  if (creating) return;
  creating = true; btn.disabled = true;
  try {
    await api('/api/paper/init?agent=' + AGENT, { method: 'POST', body: { balance: 500 } });
    toast("Phil's $500 paper account is ready.", 'ok');
    loadPaper(); ctl.load();
  } catch (e) {
    toast(`Could not create Phil's account: ${e.message}`, 'error');
    btn.disabled = false;
  } finally { creating = false; }
}
function createBtn() {
  const b = h('button', { type: 'button', class: 'btn btn-primary' }, "Create Phil's $500 account");
  b.addEventListener('click', () => createAccount(b));
  return b;
}
function emptyState() {
  return h('div', { class: 'desk-empty' }, h('strong', { text: 'Phil has no paper account yet' }),
    "His account is separate from TradingBot's (trader/paper-phil). It starts with $500 and the same rules. ", createBtn());
}
