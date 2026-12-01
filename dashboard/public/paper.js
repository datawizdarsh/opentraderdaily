// Paper Desk tab: simulated account, equity curve, positions, trade log, rules, TradingBot panel, init/reset.
// Data via /api/paper and /api/tradingbot; live refresh from /api/events (paper, tradingbot, run).
import {
  h, s, $, clear, FINAL, TZ, fmtNum, fmtMoney, fmtCompact, fmtAgo, api, toast, showTip, hideTip, tipOn,
  dataTable, levelOf, meter, signedMoney, signedPct, pnl, fmtET, fmtETRange, fmtWhenET, fmtIn, widthOf, niceStepFn,
} from './lib.js';
import { createStreamView, engineBadge, tokTotal, tokDetail } from './stream.js';
import { onTab, currentTab } from './tabs.js';

let ctx = null;
const P = { paper: null, bot: null, err: null, botErr: null, dirty: true, botDirty: true };
let botView = null;
let paperTimer = null, botTimer = null;
let Z = null, zErr = null;

// The account strip (shell.js) listens here so it never fetches on its own.
const dataListeners = new Set();
export function onPaperData(fn) { dataListeners.add(fn); try { fn(P); } catch (e) { console.warn(e); } }
function emitData() { for (const fn of dataListeners) { try { fn(P); } catch (e) { console.warn(e); } } }

export function initPaper(c) {
  ctx = c;
  botView = createStreamView($('bot-stream'), {
    skillTitle: ctx.skillTitle,
    getRun: ctx.getRun,
    onStatus: () => renderBotRunHead(),
  });
  $('paper-refresh').addEventListener('click', () => { loadPaper(); loadBot(); loadZerodte(); });
  onTab((t) => { if (t === 'paper') { if (P.dirty) renderPaper(); if (P.botDirty) renderBot(); loadZerodte(); } });
  setInterval(() => { if (currentTab() === 'paper') loadZerodte(); }, 60_000);
  let lastW = 0;
  window.addEventListener('resize', () => {
    clearTimeout(initPaper._rz);
    initPaper._rz = setTimeout(() => { const w = window.innerWidth; if (w !== lastW && currentTab() === 'paper') { lastW = w; renderEquity(); } }, 200);
  });
  // re-render deferred bot controls once the user leaves them
  $('bot-body').addEventListener('focusout', () => setTimeout(() => { if (P.botDeferred && !$('bot-body').contains(document.activeElement)) renderBot(); }, 0));
  loadPaper();
  loadBot();
  loadZerodte();
  setInterval(() => { if (currentTab() === 'paper') { renderBotStatsOnly(); } }, 30_000);
}

export function paperOnEvent(ev) {
  if (ev.type === 'paper') schedulePaper(300);
  else if (ev.type === 'tradingbot') {
    if (ev.state && typeof ev.state === 'object' && ('enabled' in ev.state || 'hermes' in ev.state)) { P.bot = { ...(P.bot || {}), ...ev.state }; P.botErr = null; renderBotIfVisible(); }
    scheduleBot(300);
  }
}
export function paperOnRun(run, prev) {
  if (run && run.kind !== 'tradingbot') return;
  updateBotRun();
  if (run && prev && !FINAL.has(prev.status) && FINAL.has(run.status)) { schedulePaper(800); scheduleBot(300); }
  if (run && !prev) scheduleBot(300);
}

function schedulePaper(ms) { clearTimeout(paperTimer); paperTimer = setTimeout(loadPaper, ms); }
function scheduleBot(ms) { clearTimeout(botTimer); botTimer = setTimeout(loadBot, ms); }

async function loadPaper() {
  try { P.paper = await api('/api/paper'); P.err = null; }
  catch (e) { P.err = e.message; }
  if (currentTab() === 'paper') renderPaper(); else { P.dirty = true; renderMarketOnly(); }
  emitData();
}
async function loadZerodte() {
  try { Z = await api('/api/zerodte'); zErr = null; } catch (e) { zErr = e.message; }
  renderZerodte();
}
// trigger.log lines start with a local ISO time (this machine runs on PT); shown as-is with the PT label
const logLine = (l) => { const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}):\d{2}\s+(.*)$/.exec(l); return m ? `${m[1]} ${m[2]} PT  ${m[3]}` : l; };
function renderZerodte() {
  const box = clear($('zerodte-body'));
  if (!Z) { box.append(h('p', { class: 'empty', text: zErr ? `0DTE unavailable: ${zErr}` : 'Loading…' })); return; }
  const a = Z.account?.account;
  if (!a) {
    box.append(h('p', { class: 'empty', text: 'No 0DTE account yet.' + (Z.account?.error ? ` (${Z.account.error})` : '') }));
  } else {
    box.append(h('div', { class: 'tiles' },
      tile('Equity', fmtMoney(a.equity), h('span', null, 'start ', fmtMoney(a.start_balance))),
      tile('Cash', fmtMoney(a.cash)),
      tile('P&L', pnl(a.total_pnl), h('span', null, signedPct(a.total_pnl_pct, 1))),
      tile('Budget used today', `${fmtMoney(Z.spentToday)} of ${fmtMoney(Z.budget)}`, h('span', { text: `${fmtMoney(Math.max(0, Z.budget - Z.spentToday))} left` }))));
    const pos = (Z.account.positions || []).filter((p) => p.type === 'option');
    box.append(h('h3', { text: 'Open option positions' }));
    if (!pos.length) box.append(h('p', { class: 'empty', text: 'No open 0DTE positions.' }));
    else box.append(dataTable([
      { label: 'Symbol', cls: 'sym', get: (p) => p.symbol },
      { label: 'Qty', num: true, get: (p) => `${p.qty} ct` },
      { label: 'Entry', num: true, get: (p) => fmtNum(p.entry, 2) },
      { label: 'Stop', num: true, get: (p) => p.stop == null ? '—' : fmtNum(p.stop, 2) },
      { label: 'Target', num: true, get: (p) => p.target == null ? '—' : fmtNum(p.target, 2) },
      { label: 'Unrealized', num: true, get: (p) => h('span', null, pnl(p.unrealized_pnl), h('span', { class: 'sub-num', text: ' ' + signedPct(p.unrealized_pct, 1) })) },
    ], pos, { caption: 'Open 0DTE positions' }));
  }
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  const tr = (Z.trades || []).filter((t) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(t.t)) === day)
    .sort((x, y) => (Date.parse(y.t) || 0) - (Date.parse(x.t) || 0));
  box.append(h('h3', { text: "Today's 0DTE trades" }));
  if (!tr.length) box.append(h('p', { class: 'empty', text: 'No 0DTE fills today.' }));
  else box.append(dataTable([
    { label: 'Time (PT)', get: (t) => h('span', { class: 'mono nowrap', text: shortWhen(t.t) }) },
    { label: 'Fill', get: (t) => String(t.action || t.side || '').toUpperCase() },
    { label: 'Symbol', cls: 'sym', get: (t) => t.symbol },
    { label: 'Qty', num: true, get: (t) => t.qty },
    { label: 'Price', num: true, get: (t) => fmtNum(t.price, 2) },
    { label: 'Realized P&L', num: true, get: (t) => t.realized_pnl == null ? null : pnl(t.realized_pnl) },
  ], tr, { caption: "Today's 0DTE fills" }));
  const r = Z.rank;
  box.append(h('h3', { text: 'Latest rank' }));
  if (!r) box.append(h('p', { class: 'empty', text: 'No rank file yet.' }));
  else {
    box.append(h('p', { class: 'panel-sub', text: `${fmtWhenET(r.generated_utc)} · VIX ${r.vix ?? '—'} · take: ${r.take?.length ? r.take.map((x) => (typeof x === 'string' ? x : x.symbol)).join(', ') : 'none'}${r.note ? ' · ' + r.note : ''}` }));
    if (r.candidates.length) box.append(dataTable([
      { label: 'Symbol', cls: 'sym', get: (c) => c.symbol },
      { label: 'Verdict', get: (c) => c.verdict },
      { label: 'EV R', num: true, get: (c) => c.ev_r == null ? '—' : fmtNum(c.ev_r, 2) },
      { label: 'P(target)', num: true, get: (c) => c.p_target_first == null ? '—' : fmtNum(c.p_target_first * 100, 0) + '%' },
      { label: 'Cost', num: true, get: (c) => c.cost == null ? '—' : fmtMoney(c.cost) },
      { label: 'Trend', num: true, get: (c) => c.trend_align ?? '—' },
    ], r.candidates, { caption: 'Top 0DTE candidates' }));
  }
  box.append(h('h3', { text: 'Activity log' }));
  box.append(Z.log?.length ? h('pre', { class: 'mono', text: Z.log.map(logLine).join('\n') }) : h('p', { class: 'empty', text: 'No activity logged.' }));
}

async function loadBot() {
  try { P.bot = await api('/api/tradingbot'); P.botErr = null; }
  catch (e) { P.botErr = e.message; }
  renderBotIfVisible();
}
function renderBotIfVisible() {
  $('tab-paper-dot').dataset.on = String(!!P.bot?.enabled);
  $('tab-paper-dot').title = P.bot?.enabled ? 'TradingBot is on' : '';
  if (currentTab() === 'paper') renderBot(); else P.botDirty = true;
  emitData();
}

// ---------------------------------------------------------------- account
// The renderers below take (target elements, /api/paper data) so other agent pages (phil.js) reuse them.
export const hasAccountOf = (paper) => !!(paper && paper.exists !== false && paper.status && paper.status.account);
const hasAccount = () => hasAccountOf(P.paper);
const pct = (v) => v == null || isNaN(+v) ? null : +v; // *_pct fields are percent units (15 = 15%)
// account halt: equity at or below halt_level (default start − 10%) stops all trading until reset
const haltInfo = () => haltInfoOf(P.paper);
function haltInfoOf(paper) {
  if (!hasAccountOf(paper)) return null;
  const st = paper.status, a = st.account;
  const start = +a.start_balance || 500;
  const haltPct = Math.abs(+(st.rules?.account_halt_pct ?? st.rules?.max_account_loss_pct ?? 10));
  const level = isFinite(+a.halt_level) && +a.halt_level > 0 ? +a.halt_level : start * (1 - haltPct / 100);
  const lossPct = pct(a.account_loss_pct) ?? Math.max(0, (start - +a.equity) / start * 100);
  const limitPct = start ? (start - level) / start * 100 : haltPct;
  const halted = !!(a.halted || st.day?.account_halted);
  return { start, level, lossPct: Math.max(0, lossPct), limitPct, halted, info: a.halted && typeof a.halted === 'object' ? a.halted : null };
}

function renderPaper() {
  P.dirty = false;
  renderMarketOnly();
  renderTiles();
  renderToday();
  renderEquity();
  renderPositions();
  renderTrades();
  renderRules();
  renderInit();
}

function renderMarketOnly() {
  const m = P.paper?.market;
  const el = $('paper-market'), lbl = $('paper-market-label');
  if (!m) { el.dataset.s = 'closed'; lbl.textContent = P.err ? 'Market status unavailable' : 'Market …'; return; }
  const sess = m.session || (m.us_open ? 'regular' : 'closed');
  el.dataset.s = sess;
  const names = { regular: 'US regular session', pre: 'US pre-market', post: 'US after-hours', closed: 'US market closed' };
  let hint = '';
  if (sess === 'regular' && m.next_close) hint = ` · closes ${fmtWhenET(m.next_close)}`;
  else if (m.next_open) hint = ` · opens ${fmtWhenET(m.next_open)}`;
  lbl.textContent = `${names[sess] || sess}${hint} · crypto ${m.crypto_open === false ? 'closed' : '24/7'}`;
  el.title = 'Stocks and options fill only in the regular session. Crypto trades around the clock.';
}

function tile(label, value, detail, extra) {
  return h('div', { class: 'tile' }, h('div', { class: 'l', text: label }), h('div', { class: 'v' }, value), detail ? h('div', { class: 'd' }, detail) : null, extra || null);
}
function renderTiles() {
  renderTilesInto($('paper-tiles'), P.paper, { err: P.err, subEl: $('paper-sub'), onReset: goToReset,
    emptyText: 'Create one in the Account card (default $500). The TradingBot and Claude trade it with simulated fills.' });
}
/** opts: {err, subEl, emptyText, onReset} — emptyText null renders nothing for a missing account (caller shows its own empty state). */
export function renderTilesInto(box, paper, { err = null, subEl = null, emptyText = null, onReset = null } = {}) {
  clear(box);
  if (err && !paper) { box.append(h('div', { class: 'desk-empty' }, h('strong', { text: 'Paper account unavailable' }), err)); return; }
  if (!paper) { box.append(h('p', { class: 'empty', text: 'Loading…' })); return; }
  if (!hasAccountOf(paper)) {
    if (emptyText) box.append(h('div', { class: 'desk-empty' }, h('strong', { text: 'No paper account yet' }), emptyText));
    if (subEl) subEl.textContent = 'No account yet.';
    return;
  }
  const st = paper.status, a = st.account;
  const start = +a.start_balance || 500;
  const eq = +a.equity, total = eq - start, totalPct = start ? total / start * 100 : null;
  const max = st.rules?.max_open_positions ?? 10;
  if (subEl) subEl.textContent = `Started ${a.created ? fmtWhenET(a.created) : ''} with ${fmtMoney(start)} · simulated fills at delayed prices plus slippage.`;
  box.append(
    tile('Equity', fmtMoney(eq), h('span', null, pnl(total), ` vs ${fmtMoney(start)} start`)),
    tile('Cash', fmtMoney(a.cash), eq ? `${Math.round(+a.cash / eq * 100)}% of equity` : ''),
    tile('Total P&L', pnl(total), h('span', null, 'realized ', h('b', { class: 'mono', text: signedMoney(a.realized_pnl) }), ' · open ', h('b', { class: 'mono', text: signedMoney(a.unrealized_pnl) }))),
    tile('Return vs start', pnl(totalPct, signedPct(totalPct)), `since ${a.created ? new Date(a.created).toLocaleDateString('en-US', { timeZone: TZ, month: 'short', day: 'numeric' }) : 'start'}`),
    tile('Open positions', `${st.open_count ?? (st.positions || []).length} / ${max}`, 'max open at once'),
  );
  const hi = haltInfoOf(paper);
  if (hi) {
    const share = hi.limitPct ? hi.lossPct / hi.limitPct : 0;
    const lv = hi.halted ? 'bad' : levelOf(share, 0.5);
    box.append(tile('Drawdown vs halt', `${hi.lossPct.toFixed(1)}%`, `halts at ${fmtMoney(hi.level)} (−${hi.limitPct.toFixed(0)}%)`,
      meter(share, lv, hi.halted ? 'halted' : `${Math.round(share * 100)}% of limit`, `Account drawdown ${hi.lossPct.toFixed(1)}% of the ${hi.limitPct.toFixed(0)}% halt limit`)));
    if (hi.halted) {
      const why = hi.info?.reason || `Equity fell to the ${fmtMoney(hi.level)} halt level.`;
      const at = hi.info?.at ? ` Halted ${fmtWhenET(hi.info.at)}${hi.info.equity != null ? ' at ' + fmtMoney(hi.info.equity) : ''}.` : '';
      box.prepend(h('div', { class: 'banner banner-halt', dataset: { lv: 'bad' }, role: 'alert' },
        h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: '✕' }),
        h('span', null, h('strong', { text: 'HALTED · Trading halted — reset the account to resume. ' }), why + at, ' ',
          onReset ? h('button', { type: 'button', class: 'btn btn-sm btn-danger', onclick: onReset }, 'Go to reset') : null)));
    }
  }
}

// ---- Today strip: day P&L, quota, daily loss limit, entries-blocked banner
function renderToday() { renderTodayInto($('paper-today'), P.paper); }
export function renderTodayInto(el, paper) {
  const box = clear(el);
  if (!hasAccountOf(paper)) return;
  const st = paper.status, d = st.day, R = st.rules || {};
  if (!d) return;
  const quota = +(R.min_trades_per_day ?? 1);
  const done = +(d.trades_today ?? 0);
  const met = d.quota_met ?? done >= quota;
  let quotaText;
  if (met) quotaText = `${done} / ${quota} · quota met`;
  else if (d.quota_due === true) quotaText = `${done} / ${quota} · due now — quota trade at half size`;
  else quotaText = `${done} / ${quota} · due ${fmtET(typeof d.quota_due === 'string' ? d.quota_due : R.quota_cutoff_et || '14:00')}`;
  const limit = Math.abs(+(R.daily_loss_limit_pct ?? 10));
  const dayPct = pct(d.day_pnl_pct) ?? 0;
  const lossShare = limit ? Math.max(0, -dayPct) / limit : 0;
  const lv = d.new_entries_blocked && /loss/i.test(d.block_reason || '') ? 'bad' : levelOf(lossShare, 0.5);
  put(box,
    h('div', { class: 'today-h' }, h('span', { class: 'group-label', text: `Today${d.date ? ' · ' + d.date : ''}` })),
    h('div', { class: 'today-row' },
      h('div', { class: 'today-item' }, h('span', { class: 'l', text: 'Day P&L' }), h('span', { class: 'v' }, pnl(d.day_pnl), h('span', { class: 'sub-num', text: signedPct(d.day_pnl_pct) }))),
      h('div', { class: 'today-item' }, h('span', { class: 'l', text: 'Trades vs daily quota' }),
        h('span', { class: 'v quota', dataset: { met: String(!!met) } }, h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: met ? '✓' : '◷' }), quotaText)),
      h('div', { class: 'today-item grow' }, h('span', { class: 'l', text: `Daily loss limit (−${limit}% halts new entries)` }),
        meter(lossShare, lv, `${signedPct(dayPct)} of −${limit}%`, `Day P&L ${signedPct(dayPct)} against a −${limit}% daily loss limit`))),
    d.new_entries_blocked ? h('div', { class: 'banner', dataset: { lv: 'bad' }, role: 'status' },
      h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: '✕' }), h('strong', { text: 'New entries blocked today. ' }), d.block_reason || 'A daily rule stopped new entries.') : null,
  );
}

// ---- equity curve (single series line, $500 start reference, crosshair + keyboard tooltip)
function renderEquity() { renderEquityInto($('paper-equity'), $('equity-sub'), P.paper); }
export function renderEquityInto(el, sub, paper) {
  const box = clear(el);
  if (!hasAccountOf(paper)) { sub.textContent = ''; box.append(h('p', { class: 'empty', text: 'The curve starts once an account exists.' })); return; }
  const start = +paper.status.account.start_balance || 500;
  const pts = (paper.equity || []).map((p) => ({ t: Date.parse(p.t), v: +p.equity, cash: +p.cash })).filter((p) => isFinite(p.t) && isFinite(p.v)).sort((a, b) => a.t - b.t);
  if (pts.length < 2) { sub.textContent = ''; box.append(h('p', { class: 'empty', text: 'Not enough equity points yet — the monitor adds one per minute while it runs.' })); return; }
  const last = pts[pts.length - 1];
  sub.textContent = `${pts.length} points · ${fmtWhenET(new Date(pts[0].t).toISOString())} → ${fmtWhenET(new Date(last.t).toISOString())}`;
  const W = widthOf(box), H = W < 500 ? 220 : 280, L = 58, R = W < 500 ? 64 : 84, T = 14, B = 26;
  const halt = haltInfoOf(paper);
  let lo = Math.min(start, halt ? halt.level : start, ...pts.map((p) => p.v)), hi = Math.max(start, ...pts.map((p) => p.v));
  const pad = (hi - lo) * 0.1 || start * 0.02; lo -= pad; hi += pad;
  const t0 = pts[0].t, t1 = last.t;
  const x = (t) => L + (t - t0) / (t1 - t0 || 1) * (W - L - R);
  const y = (v) => T + (hi - v) / (hi - lo) * (H - T - B);
  const svg = s('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Equity curve: ${fmtMoney(pts[0].v)} to ${fmtMoney(last.v)}; start balance ${fmtMoney(start)}` });
  const step = niceStepFn((hi - lo) / 5);
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    svg.append(s('line', { class: 'grid', x1: L, x2: W - R, y1: y(v), y2: y(v) }),
      s('text', { class: 'tick', x: L - 6, y: y(v) + 3.5, 'text-anchor': 'end', text: '$' + fmtNum(v, step < 1 ? 2 : 0) }));
  }
  svg.append(s('line', { class: 'axis', x1: L, x2: W - R, y1: H - B, y2: H - B }));
  // x ticks
  const span = t1 - t0, n = W < 500 ? 3 : 5;
  for (let i = 0; i < n; i++) {
    const t = t0 + span * i / (n - 1);
    const d = new Date(t);
    const label = span < 2 * 86400e3 ? d.toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString('en-US', { timeZone: TZ, month: 'short', day: 'numeric' });
    svg.append(s('text', { class: 'tick', x: x(t), y: H - 8, 'text-anchor': i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle', text: label }));
  }
  // start reference
  svg.append(s('line', { class: 'ref', x1: L, x2: W - R, y1: y(start), y2: y(start) }),
    s('text', { class: 'ref-lbl', x: W - R + 6, y: y(start) + 4, text: `${fmtMoney(start).replace('.00', '')} start` }));
  if (halt) svg.append(s('line', { class: 'ref ref-halt', x1: L, x2: W - R, y1: y(halt.level), y2: y(halt.level) }),
    s('text', { class: 'ref-lbl ref-halt-lbl', x: W - R + 6, y: y(halt.level) + 4, text: `${fmtMoney(halt.level).replace('.00', '')} halt` }));
  // area wash + line
  const d = 'M' + pts.map((p) => `${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('L');
  svg.append(s('path', { d: d + `L${x(t1).toFixed(1)},${H - B}L${x(t0).toFixed(1)},${H - B}Z`, class: 'eq-area' }),
    s('path', { d, class: 'eq-line' }));
  // end marker + direct label
  svg.append(s('circle', { cx: x(t1), cy: y(last.v), r: 4.5, class: 'eq-dot' }),
    s('text', { class: 'lbl-strong', x: W - R + 6, y: Math.abs(y(last.v) - y(start)) < 14 ? y(last.v) - 10 : y(last.v) + 4, text: fmtMoney(last.v) }));
  // hover layer
  const xh = s('line', { class: 'xhair', y1: T, y2: H - B, visibility: 'hidden' });
  const dot = s('circle', { r: 4.5, class: 'eq-dot', visibility: 'hidden' });
  const hit = s('rect', { class: 'hit', x: L, y: T, width: W - L - R, height: H - T - B, tabindex: 0, 'aria-label': 'Equity curve: use left and right arrows to step through points' });
  let cur = pts.length - 1;
  const show = (i, evt) => {
    cur = Math.max(0, Math.min(pts.length - 1, i));
    const p = pts[cur];
    xh.setAttribute('x1', x(p.t)); xh.setAttribute('x2', x(p.t)); xh.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', x(p.t)); dot.setAttribute('cy', y(p.v)); dot.setAttribute('visibility', 'visible');
    const b = hit.getBoundingClientRect();
    const fake = evt && evt.clientX != null ? evt : { clientX: b.left + (x(p.t) - L) / (W - L - R) * b.width, clientY: b.top + 20, type: 'key' };
    showTip(fake, fmtWhenET(new Date(p.t).toISOString()), [['equity', fmtMoney(p.v)], ['vs start', signedMoney(p.v - start)], ['cash', isFinite(p.cash) ? fmtMoney(p.cash) : '—']]);
  };
  const nearest = (cx) => { let best = 0, bd = Infinity; for (let i = 0; i < pts.length; i++) { const dd = Math.abs(x(pts[i].t) - cx); if (dd < bd) { bd = dd; best = i; } } return best; };
  hit.addEventListener('mousemove', (e) => { const b = hit.getBoundingClientRect(); show(nearest(L + (e.clientX - b.left) / b.width * (W - L - R)), e); });
  const off = () => { xh.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); hideTip(); };
  hit.addEventListener('mouseleave', off); hit.addEventListener('blur', off);
  hit.addEventListener('focus', () => show(cur));
  hit.addEventListener('keydown', (e) => {
    const big = Math.max(1, Math.round(pts.length / 20));
    if (e.key === 'ArrowLeft') { e.preventDefault(); show(cur - (e.shiftKey ? big : 1)); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); show(cur + (e.shiftKey ? big : 1)); }
    else if (e.key === 'Home') { e.preventDefault(); show(0); } else if (e.key === 'End') { e.preventDefault(); show(pts.length - 1); }
  });
  svg.append(xh, dot, hit);
  box.append(h('div', { class: 'legend' },
    h('span', null, h('i', { class: 'lg-line', style: 'background:var(--series-1)' }), 'equity'),
    h('span', null, h('i', { class: 'lg-dash' }), `${fmtMoney(start)} start`),
    halt ? h('span', null, h('i', { class: 'lg-dash lg-halt' }), `${fmtMoney(halt.level)} halt (−${halt.limitPct.toFixed(0)}%)`) : null), svg);
}

// ---- positions
const TYPE_LABEL = { stock: 'STOCK', crypto: 'CRYPTO', option: 'OPTION', etf: 'ETF' };
// long/short: missing side = long. Trades carry the fill action in `side` (buy/sell/short/cover) and the
// position direction in `position_side`/`pos_side` — or `side` itself when it is long/short.
const dirOf = (x) => {
  const d = String(x?.position_side ?? x?.pos_side ?? x?.direction ?? (/^(long|short)$/i.test(x?.side || '') ? x.side : '') ?? '').toLowerCase();
  if (d === 'short' || d === 'long') return d;
  return x?.short === true || /^(short|cover)$/i.test(x?.side || '') || /^(short|cover)$/i.test(x?.action || '') ? 'short' : 'long';
};
function dirBadge(x) {
  const d = dirOf(x);
  return h('span', { class: 'dir-badge', dataset: { d }, title: d === 'short' ? 'Short: profits when the price falls; stop sits above entry' : 'Long: profits when the price rises', text: d === 'short' ? '▼ SHORT' : '▲ LONG' });
}
function riskCell(p, limit) {
  let r = pct(p.risk_to_stop_pct);
  if (r == null && isFinite(+p.last) && isFinite(+p.stop) && +p.last > 0) r = Math.max(0, (dirOf(p) === 'short' ? (+p.stop - +p.last) : (+p.last - +p.stop)) / +p.last * 100);
  if (r == null) return '—';
  const lv = r >= limit ? 'bad' : r >= 10 ? 'warn' : 'ok';
  return meter(r / limit, lv, `${r.toFixed(1)}%`, `Risk to stop ${r.toFixed(1)}% of the ${limit}% per-trade limit`);
}
function renderPositions() { renderPositionsInto($('paper-positions'), $('pos-sub'), P.paper); }
export function renderPositionsInto(el, sub, paper) {
  const box = clear(el);
  if (!hasAccountOf(paper)) { sub.textContent = ''; box.append(h('p', { class: 'empty', text: 'No account.' })); return; }
  const st = paper.status, pos = st.positions || [];
  const limit = +(st.rules?.max_loss_pct_per_trade ?? 15);
  sub.textContent = `Risk to stop is measured against the ${limit}% per-trade limit · amber from 10%, red at ${limit}%.`;
  if (!pos.length) { box.append(h('p', { class: 'empty', text: 'Flat — no open positions.' })); return; }
  const px = (v, p) => v == null ? null : fmtNum(v, p.type === 'crypto' && +v > 1000 ? 2 : (+v < 1 ? 4 : 2));
  box.append(dataTable([
    { label: 'Symbol', cls: 'sym', get: (p) => p.symbol },
    { label: 'Side', get: (p) => dirBadge(p) },
    { label: 'Type', get: (p) => h('span', { class: 'type-chip', dataset: { t: p.type }, text: TYPE_LABEL[p.type] || String(p.type || '—').toUpperCase() }) },
    { label: 'Strategy', get: (p) => p.strategy },
    { label: 'Qty', num: true, get: (p) => p.type === 'option' ? `${p.qty} ct` : fmtNum(p.qty, Number.isInteger(+p.qty) ? 0 : Math.min(6, String(p.qty).split('.')[1]?.length || 2)) },
    { label: 'Entry', num: true, get: (p) => px(p.entry, p) },
    { label: 'Last', num: true, get: (p) => px(p.last, p) },
    { label: 'Stop', num: true, get: (p) => px(p.stop, p) },
    { label: 'Target', num: true, get: (p) => px(p.target, p) },
    { label: 'Unrealized', num: true, get: (p) => h('span', null, pnl(p.unrealized_pnl), h('span', { class: 'sub-num', text: ' ' + signedPct(p.unrealized_pct, 1) })) },
    { label: `Risk to stop (limit ${limit}%)`, cls: 'risk', get: (p) => riskCell(p, limit) },
  ], pos, { caption: 'Open paper positions' }));
}

// ---- trade log
function renderTrades() { renderTradesInto($('paper-trades'), $('trades-sub'), P.paper); }
export function renderTradesInto(el, sub, paper) {
  const box = clear(el);
  if (!hasAccountOf(paper)) { sub.textContent = ''; box.append(h('p', { class: 'empty', text: 'No account.' })); return; }
  const tr = [...(paper.trades || [])].sort((a, b) => (Date.parse(b.t) || 0) - (Date.parse(a.t) || 0));
  const closed = tr.filter((t) => t.realized_pnl != null);
  const wins = closed.filter((t) => +t.realized_pnl > 0).length;
  const gaps = tr.filter((t) => t.gap).length;
  sub.textContent = tr.length ? `${tr.length} fills · ${closed.length} closed · ${wins} won${gaps ? ` · ${gaps} gap fill${gaps === 1 ? '' : 's'}` : ''}` : '';
  if (!tr.length) { box.append(h('p', { class: 'empty', text: 'No fills yet.' })); return; }
  box.append(dataTable([
    { label: 'Time (PT)', get: (t) => h('span', { class: 'mono nowrap', title: fmtWhenET(t.t), text: shortWhen(t.t) }) },
    { label: 'Fill', get: (t) => { const a = String(t.action || (/^long$/i.test(t.side || '') ? '' : t.side) || '').toLowerCase(); return h('span', { class: 'side', dataset: { s: a === 'cover' ? 'buy' : a === 'short' ? 'sell' : a }, text: a.toUpperCase() || '—' }); } },
    { label: 'Side', get: (t) => dirBadge(t) },
    { label: 'Symbol', cls: 'sym', get: (t) => t.symbol },
    { label: 'Type', get: (t) => h('span', { class: 'type-chip', dataset: { t: t.type }, text: TYPE_LABEL[t.type] || String(t.type || '—').toUpperCase() }) },
    { label: 'Qty', num: true, get: (t) => t.type === 'option' ? `${t.qty} ct` : fmtNum(t.qty, Number.isInteger(+t.qty) ? 0 : 4) },
    { label: 'Price', num: true, get: (t) => fmtNum(t.price, +t.price < 1 ? 4 : 2) },
    { label: 'Realized P&L', num: true, get: (t) => t.realized_pnl == null ? null : h('span', null, pnl(t.realized_pnl), t.pnl_pct != null ? h('span', { class: 'sub-num', text: ' ' + signedPct(t.pnl_pct, 1) }) : null) },
    { label: 'Notes', cls: 'notes-cell', get: (t) => {
      const kids = [];
      if (t.gap) {
        const b = h('span', { class: 'flag', dataset: { k: 'gap' } }, h('span', { 'aria-hidden': 'true', text: '⚠ ' }), 'GAP');
        tipOn(b, 'Gap fill', [['what', 'price jumped past the stop'], ['loss', t.pnl_pct != null ? signedPct(t.pnl_pct, 1) : '—'], ['rule', 'max 15% — gaps can exceed it']]);
        kids.push(b);
      }
      if (t.quota) {
        const b = h('span', { class: 'flag', dataset: { k: 'quota' } }, h('span', { 'aria-hidden': 'true', text: '◷ ' }), 'QUOTA');
        tipOn(b, 'Quota trade', [['why', 'daily ≥1 trade rule'], ['size', 'half size after cutoff']]);
        kids.push(b);
      }
      kids.push(h('span', { class: 'strategy', text: t.strategy || '' }));
      if (t.reason) kids.push(h('span', { class: 'reason-txt', title: t.reason, text: t.reason }));
      return h('span', { class: 'notes-wrap' }, kids);
    } },
  ], tr.slice(0, 200), { caption: 'Paper fills, newest first', tall: true, rowClass: (t) => t.gap ? 'row-gap' : null }));
}

// ---- rules
function renderRules() {
  const box = clear($('paper-rules'));
  const R = (hasAccount() && P.paper.status.rules) || {};
  const loss = R.max_loss_pct_per_trade ?? 15;
  const items = [
    ['key', `Max loss ${loss}% per trade — enforced by code; gaps can exceed it and are flagged`],
    ['', `At least ${R.min_trades_per_day ?? 1} trade per day — after ${fmtET(R.quota_cutoff_et || '14:00')} the quota trade is taken at half size`],
    ['', `Daily loss limit −${Math.abs(R.daily_loss_limit_pct ?? 10)}% halts new entries for the day`],
    ['key', (() => { const hi = haltInfo(); const start = hi ? hi.start : 500; const lvl = hi ? hi.level : start * 0.9; return `Account halts at −${hi ? hi.limitPct.toFixed(0) : 10}% from start (equity ≤ ${fmtMoney(lvl)}) — all trading stops until you reset`; })()],
    ['', `Stops move to breakeven at ${fmtET(R.profit_protect_et || '15:45')} if a position is green`],
    ['', `Day trades are flattened at ${fmtET('15:55')}; options expire flat`],
    ['', `Max ${R.max_position_pct ?? 50}% of equity per position · max ${R.max_open_positions ?? 10} open · ${R.cash_only === false ? 'margin allowed' : 'cash only, no margin'}`],
    ['', `Shorts: stocks/ETFs only, very-high-confidence sim gate, max ${R.max_short_positions ?? 2}, ≤${R.max_short_position_pct ?? 20}% each, stop ≤${R.max_loss_pct_per_trade ?? 15}% above entry, regular session only`],
    ['', `Stocks and options fill in the regular session (${fmtETRange('09:30', '16:00')}); crypto trades 24/7`],
    ['', `Extended hours for stocks/ETFs: pre-market ${fmtETRange('04:00', '09:30')}, after-hours ${fmtETRange('16:00', '20:00')} — no options`],
  ];
  box.append(h('ul', { class: 'rules' }, items.map(([k, t]) => h('li', { class: k ? 'rule-key' : null }, h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: '✓' }), t))));
}

// ---- init / reset
// The Account section is collapsible: open it before scrolling there (halt banner, account strip alert).
export function goToReset() {
  const fold = $('paper-init').closest('details');
  if (fold) fold.open = true;
  $('paper-init').scrollIntoView({ block: 'center' });
  $('init-confirm')?.focus();
}
function renderInit() {
  const box = clear($('paper-init'));
  const exists = hasAccount();
  // no account yet: show the create form instead of hiding it in a closed section
  if (!exists && P.paper && !P.err) { const fold = box.closest('details'); if (fold) fold.open = true; }
  $('init-h').textContent = exists ? 'Reset account' : 'Start a paper account';
  const bal = h('input', { type: 'number', id: 'init-balance', min: '50', max: '1000000', step: '50', inputmode: 'decimal', value: '500' });
  const confirm = exists ? h('input', { type: 'text', id: 'init-confirm', placeholder: 'Type RESET', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'init-help' }) : null;
  const go = h('button', { type: 'submit', class: exists ? 'btn btn-danger' : 'btn btn-primary', disabled: exists ? true : null }, exists ? 'Reset account' : 'Create account');
  if (confirm) confirm.addEventListener('input', () => { go.disabled = confirm.value.trim() !== 'RESET'; });
  const form = h('form', { class: 'init-form', autocomplete: 'off' },
    h('div', { class: 'field' }, h('label', { for: 'init-balance', text: 'Starting balance (USD)' }), bal),
    confirm ? h('div', { class: 'field' }, h('label', { for: 'init-confirm', text: 'Type RESET to confirm' }), confirm) : null,
    h('p', { class: 'hint', id: 'init-help', text: exists ? 'Archives the current account, positions and trade log to trader/paper/archive/ and starts fresh.' : 'Creates trader/paper/account.json with the rules above.' }),
    h('div', { class: 'goal-row' }, go));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const balance = +bal.value;
    if (!(balance > 0)) { toast('Enter a starting balance above $0.', 'error'); bal.focus(); return; }
    if (exists && confirm.value.trim() !== 'RESET') { confirm.focus(); return; }
    go.disabled = true;
    try {
      await api('/api/paper/init', { method: 'POST', body: exists ? { balance, confirm: 'RESET' } : { balance } });
      toast(exists ? `Account reset to ${fmtMoney(balance)}.` : `Paper account created with ${fmtMoney(balance)}.`, 'ok');
      loadPaper();
    } catch (err) {
      toast(`Could not ${exists ? 'reset' : 'create'} the account: ${err.message}`, 'error');
      go.disabled = false;
    }
  });
  box.append(form);
}

// ---------------------------------------------------------------- TradingBot panel
function healthRow(ok, label, title) {
  return h('span', { class: 'health-item', dataset: { ok: String(ok) }, title: title || null },
    h('span', { class: 'dot', 'aria-hidden': 'true' }), h('span', { class: 'sr-only', text: ok ? 'OK: ' : 'Problem: ' }), label);
}
function modelName(m) { return typeof m === 'string' ? m : (m && (m.name || m.model)) || ''; }
const whenOf = (x) => typeof x === 'string' ? x : (x && (x.at || x.t || x.endedAt || x.startedAt || x.createdAt)) || null;

// Shared by the TradingBot panel and the command palette (same endpoint, same messages).
export function botState() { return P.bot; }
export function heldPositionSymbols() { return (P.paper?.status?.positions || []).map((x) => String(x.symbol || '').toUpperCase()); }
export function toggleBot(next = !P.bot?.enabled) {
  return postBot({ enabled: next }, next ? 'TradingBot switched on.' : 'TradingBot switched off.');
}
export async function runCycleNow() {
  try {
    const r = await api('/api/tradingbot/cycle', { method: 'POST' });
    toast('TradingBot cycle started.', 'ok');
    if (r && r.id) ctx.onRunStarted?.(r);
  } catch (e) {
    toast(e.status === 409 ? 'A TradingBot cycle is already running.' : `Could not start a cycle: ${e.message}`, 'error');
  }
  loadBot();
}

async function postBot(body, okMsg) {
  try {
    const r = await api('/api/tradingbot', { method: 'POST', body });
    if (r && typeof r === 'object' && ('enabled' in r || 'model' in r)) P.bot = { ...P.bot, ...r };
    if (okMsg) toast(okMsg, 'ok');
  } catch (e) { toast(`TradingBot update failed: ${e.message}`, 'error'); }
  loadBot();
}

// ---- Ollama models block (load / unload / pin) ----
const MODEL_ROLE = { main: 'Main · study, 0DTE, manual runs', fast: 'Fast · scheduled cycles' };
const M = { data: null, err: null, busy: null, timer: null };
async function loadModels() {
  try { M.data = await api('/api/models'); M.err = null; } catch (e) { M.err = e.message; }
  renderModels();
}
async function modelAction(name, act) {
  M.busy = name; M.err = null; renderModels();
  try { M.data = await api('/api/models/' + act, { method: 'POST', body: { model: name } }); }
  catch (e) { M.err = e.message; }
  M.busy = null; renderModels();
}
function renderModels() {
  const box = document.getElementById('bot-models');
  if (!box) return;
  if (!M.timer) M.timer = setInterval(() => { if (currentTab() === 'paper' && !M.busy) loadModels(); }, 30000);
  const rows = (M.data?.models || []).map((m) => {
    const busy = M.busy === m.name;
    const status = !m.installed ? 'Not installed' : m.loaded ? (m.pinned ? 'Loaded · stays loaded' : 'Loaded · unloads after 2 min idle') : 'Not loaded';
    const size = [m.sizeGb != null ? `${m.sizeGb} GB` : null, m.loaded && m.gpuPct != null ? `${m.gpuPct}% on GPU` : null].filter(Boolean).join(' · ');
    const btn = h('button', { class: 'btn', type: 'button', disabled: busy || !m.installed || (M.busy && !busy) ? 'true' : null,
      text: busy ? (m.loaded ? 'Unloading…' : 'Loading…') : (m.loaded && m.pinned ? 'Unload' : 'Load') });
    btn.addEventListener('click', () => modelAction(m.name, m.loaded && m.pinned ? 'unload' : 'load'));
    return h('div', { class: 'model-row' },
      h('div', null, h('strong', { text: m.name }), h('div', { class: 'hint', text: MODEL_ROLE[m.role] || m.role })),
      h('span', { class: 'pill', dataset: { s: m.loaded ? 'running' : 'idle' }, text: status }),
      h('span', { class: 'hint', text: size }), btn);
  });
  clear(box);
  put(box, h('div', { class: 'field' }, h('label', { text: 'Models' })), rows,
    M.err ? h('div', { class: 'hint', dataset: { lv: 'bad' }, text: M.err }) : null,
    M.data && M.data.up === false ? h('div', { class: 'hint', text: 'Ollama is not responding.' }) : null);
}

function renderBot() {
  const body = $('bot-body');
  if (body.contains(document.activeElement) && /^(SELECT|INPUT)$/.test(document.activeElement.tagName)) { P.botDeferred = true; return; }
  P.botDeferred = false; P.botDirty = false;
  clear(body);
  const b = P.bot;
  if (!b) {
    body.append(h('p', { class: 'empty', text: P.botErr ? `TradingBot status unavailable: ${P.botErr}` : 'Loading…' }));
    updateBotRun();
    return;
  }
  const hermesOk = !!b.hermes?.installed, ollamaUp = !!b.ollama?.up;
  const models = (b.ollama?.models || []).map(modelName).filter(Boolean);
  if (b.model && !models.includes(b.model)) models.unshift(b.model);
  const canRun = hermesOk && ollamaUp && !b.running;

  // switch
  const sw = h('button', { type: 'button', role: 'switch', class: 'switch', id: 'bot-switch', 'aria-checked': String(!!b.enabled), 'aria-describedby': 'bot-switch-desc', disabled: !hermesOk && !b.enabled ? true : null },
    h('span', { class: 'switch-track', 'aria-hidden': 'true' }, h('span', { class: 'switch-thumb' })), h('span', { class: 'switch-text', text: b.enabled ? 'On' : 'Off' }));
  sw.addEventListener('click', () => {
    const next = !b.enabled;
    sw.setAttribute('aria-checked', String(next)); sw.querySelector('.switch-text').textContent = next ? 'On' : 'Off';
    toggleBot(next);
  });
  const swDesc = b.enabled
    ? `Cycles every ${b.cycleMinutes ?? 15} min in the regular session, every ${b.cryptoCycleMinutes ?? 60} min otherwise (crypto only).`
    : 'Off — no scheduled cycles. Stops and targets are still filled by the monitor.';

  // model + cycle minutes
  const sel = h('select', { id: 'bot-model', disabled: !models.length ? true : null },
    models.length ? models.map((m) => h('option', { value: m, text: m })) : h('option', { value: '', text: ollamaUp ? 'No models pulled' : 'Ollama is down' }));
  if (b.model) sel.value = b.model;
  sel.addEventListener('change', () => postBot({ model: sel.value }, `Model set to ${sel.value}.`));
  const mins = h('input', { type: 'number', id: 'bot-minutes', min: '1', max: '240', step: '1', inputmode: 'numeric', value: String(b.cycleMinutes ?? 15) });
  mins.addEventListener('change', () => {
    const v = Math.round(+mins.value);
    if (!(v >= 1 && v <= 240)) { toast('Cycle minutes must be between 1 and 240.', 'error'); mins.value = String(b.cycleMinutes ?? 15); return; }
    postBot({ cycleMinutes: v }, `Cycle set to every ${v} min.`);
  });

  // escalations
  const used = +(b.escalationsToday ?? 0), lim = +(b.escalationDailyLimit ?? 5);
  const escShare = lim ? used / lim : 0;
  const escLv = escShare >= 1 ? 'bad' : escShare >= 0.6 ? 'warn' : 'ok';

  const runBtn = h('button', { type: 'button', class: 'btn btn-primary', id: 'bot-cycle', disabled: canRun ? null : true }, b.running ? 'Cycle running…' : 'Run cycle now');
  runBtn.addEventListener('click', () => { runBtn.disabled = true; runCycleNow(); });

  const notices = [];
  if (!hermesOk) notices.push(h('div', { class: 'banner', dataset: { lv: 'bad' } }, h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: '✕' }),
    h('span', null, h('strong', { text: 'Hermes Agent is not installed. ' }), 'Install it (the server looks for ', h('code', { text: 'hermes.exe' }), ' in %LOCALAPPDATA%\\hermes\\bin, or set ', h('code', { text: 'tradingbot.hermesBin' }), ' in config.json). The bot cannot run until then.')));
  if (!ollamaUp) notices.push(h('div', { class: 'banner', dataset: { lv: 'warn' } }, h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: '!' }),
    h('span', null, h('strong', { text: 'Ollama is not responding. ' }), 'Start it with ', h('code', { text: 'ollama serve' }), ' and pull a model, e.g. ', h('code', { text: `ollama pull ${b.model || 'qwen3:8b'}` }), '.')));

  put(body,
    h('div', { class: 'bot-top' },
      h('div', { class: 'bot-switch' }, sw, h('p', { class: 'hint', id: 'bot-switch-desc', text: swDesc })),
      h('div', { class: 'bot-health', 'aria-label': 'Local engine health' },
        healthRow(hermesOk, hermesOk ? `${String(b.hermes.version || 'Hermes').startsWith('Hermes') ? '' : 'Hermes '}${b.hermes.version || ''}`.trim() : 'Hermes not installed', b.hermes?.version || null),
        healthRow(ollamaUp, ollamaUp ? `Ollama · ${models.length} model${models.length === 1 ? '' : 's'}` : 'Ollama down'))),
    notices,
    h('div', { class: 'bot-controls' },
      h('div', { class: 'field' }, h('label', { for: 'bot-model', text: `Model (${b.provider || 'ollama'})` }), sel),
      h('div', { class: 'field' }, h('label', { for: 'bot-minutes', text: 'Cycle minutes' }), mins)),
    h('div', { class: 'bot-models', id: 'bot-models' }),
    h('dl', { class: 'bot-stats', id: 'bot-stats' }),
    h('div', { class: 'bot-esc' }, h('span', { class: 'l', text: 'Escalations to Claude today' }),
      meter(escShare, escLv, `${used} / ${lim}${escShare >= 1 ? ' · limit reached' : ''}`, `${used} of ${lim} daily escalations to Claude used`)),
    h('div', { class: 'goal-row' }, h('span', { class: 'hint', text: canRun ? 'Starts one cycle now, outside the schedule.' : (b.running ? 'One cycle at a time.' : 'Needs Hermes and Ollama.') }), runBtn),
  );
  renderBotStatsOnly();
  updateBotRun();
  renderModels();
  if (!M.data && !M.err && !M.busy) loadModels();
}
function renderBotStatsOnly() {
  const dl = $('bot-stats');
  if (!dl || !P.bot) return;
  const b = P.bot;
  const last = whenOf(b.lastCycle), next = whenOf(b.nextCycle);
  clear(dl).append(
    h('div', null, h('dt', { text: 'Last cycle' }), h('dd', { title: last ? fmtWhenET(last) : null, text: last ? fmtAgo(last) : 'never' })),
    h('div', null, h('dt', { text: 'Next cycle' }), h('dd', { title: next ? fmtWhenET(next) : null, text: !b.enabled ? 'off' : next ? `${fmtIn(next)} · ${fmtWhenET(next)}` : '—' })),
    h('div', null, h('dt', { text: 'State' }), h('dd', { text: b.running ? 'running a cycle' : b.enabled ? 'waiting' : 'idle' })),
  );
}

// ---- latest tradingbot run (reuses the console stream renderer)
function latestBotRun() { return (ctx.runs() || []).find((r) => r.kind === 'tradingbot') || null; }
function updateBotRun() {
  const r = latestBotRun();
  if (!r) {
    if (botView.id !== null || !$('bot-stream').firstChild) botView.open(null, P.bot && !P.bot.hermes?.installed ? 'No TradingBot cycles — Hermes is not installed.' : 'No TradingBot cycles yet. Switch it on or press Run cycle now.');
  } else if (botView.id !== r.id) botView.open(r);
  else if (!FINAL.has(r.status) && !botView.es) botView.connect(r.id);
  renderBotRunHead();
}
function renderBotRunHead() {
  const head = clear($('bot-run-head'));
  const r = botView.id ? ctx.getRun(botView.id) : null;
  if (!r) { head.append(h('span', { class: 'group-label', text: 'Latest cycle' })); return; }
  const tk = tokTotal(r.tokens);
  head.append(
    h('span', { class: 'group-label', text: 'Latest cycle' }),
    h('span', { class: 'pill', dataset: { s: r.status }, text: r.status }),
    engineBadge(r),
    h('span', { class: 'meta', text: [fmtWhenET(r.createdAt), tk != null ? `${fmtCompact(tk)} tokens` : null, '$0'].filter(Boolean).join(' · '), title: tokDetail(r.tokens) || null }),
    h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => ctx.openRun(r.id) }, 'Open in console'),
  );
}

// native append() stringifies null/arrays: drop empties and flatten first
function put(el, ...kids) { el.append(...kids.flat(Infinity).filter((k) => k != null && k !== false)); }
function shortWhen(iso) { const d = new Date(iso); if (isNaN(d)) return '—'; return d.toLocaleDateString('en-US', { timeZone: TZ, month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }); }
