// App shell: the account strip at the top of every page, and the collapsible sections' remembered state.
// The strip reads the same /api/paper + /api/tradingbot data the Paper desk loads (via onPaperData) — no extra requests.
// On an account halt or the daily loss limit, the strip turns into the alert. All text through textContent (h()).
import { h, $, clear, fmtMoney, signedPct, pnl, fmtIn, fmtWhenET } from './lib.js';
import { onPaperData, goToReset } from './paper.js';
import { goTo } from './tabs.js';

let last = null;
const FOLD_KEY = 'otd.folds.v1';

export function initShell() {
  onPaperData((P) => { last = P; render(); });
  setInterval(render, 30_000); // keeps "next cycle in Xm" honest
  initFolds();
}

const pctNum = (v) => (v == null || isNaN(+v) ? null : +v);

function render() {
  const P = last;
  if (!P) return;
  const st = P.paper && P.paper.exists !== false && P.paper.status && P.paper.status.account ? P.paper.status : null;
  const eqV = clear($('strip-equity-v')), dayV = clear($('strip-day-v')), posV = clear($('strip-pos-v'));
  if (!st) {
    const msg = P.err && !P.paper ? 'Unavailable' : P.paper ? 'No account' : '—';
    eqV.append(h('span', { class: 'strip-muted', text: msg }));
    dayV.append(h('span', { class: 'strip-muted', text: '—' }));
    posV.append(h('span', { class: 'strip-muted', text: '—' }));
  } else {
    const a = st.account;
    const start = +a.start_balance || 500;
    const eq = +a.equity;
    const totalPct = start ? (eq - start) / start * 100 : null;
    eqV.append(h('span', { class: 'strip-fig', text: fmtMoney(eq) }), ' ', h('span', { class: 'strip-sub' }, pnl(totalPct, signedPct(totalPct))));
    $('strip-equity').title = `Equity ${fmtMoney(eq)} · ${signedPct(totalPct)} vs ${fmtMoney(start)} start`;
    const d = st.day || {};
    if (d.day_pnl != null) {
      dayV.append(h('span', { class: 'strip-fig' }, pnl(d.day_pnl)), ' ', h('span', { class: 'strip-sub', text: signedPct(d.day_pnl_pct) }));
    } else dayV.append(h('span', { class: 'strip-muted', text: '—' }));
    const max = st.rules?.max_open_positions ?? 10;
    const open = st.open_count ?? (st.positions || []).length;
    posV.append(h('span', { class: 'strip-fig', text: `${open} / ${max}` }), ' ', h('span', { class: 'strip-sub', text: 'open' }));
  }
  renderBot(P.bot, P.botErr);
  renderAlert(st);
}

function renderBot(b, err) {
  const v = clear($('strip-bot-v'));
  const link = $('strip-bot');
  if (!b) { v.append(h('span', { class: 'strip-muted', text: err ? 'Unavailable' : '—' })); return; }
  const next = typeof b.nextCycle === 'string' ? b.nextCycle : b.nextCycle && (b.nextCycle.at || b.nextCycle.t) || null;
  let state, text, title;
  if (b.running) { state = 'running'; text = 'Running a cycle'; title = 'TradingBot is running a cycle'; }
  else if (b.enabled) {
    state = 'on';
    text = next ? `Next ${fmtIn(next)}` : 'On · waiting';
    title = next ? `TradingBot is on · next cycle ${fmtWhenET(next)}` : 'TradingBot is on';
  } else { state = 'off'; text = 'Off'; title = 'TradingBot is off — no scheduled cycles'; }
  link.dataset.bot = state;
  link.title = title;
  v.append(h('span', { class: 'live-dot', dataset: { s: state }, 'aria-hidden': 'true' }), h('span', { class: 'strip-fig strip-word', text }));
  if (b.enabled && !b.running && next) v.append(' ', h('span', { class: 'strip-sub', text: fmtWhenET(next) }));
}

// Halt beats the daily loss limit. Text + icon carry the meaning; colour only reinforces it.
function renderAlert(st) {
  const box = $('strip-alert');
  const strip = $('strip');
  let kind = null;
  if (st) {
    const a = st.account, d = st.day || {}, R = st.rules || {};
    const limit = Math.abs(+(R.daily_loss_limit_pct ?? 10));
    const dayPct = pctNum(d.day_pnl_pct);
    if (a.halted || d.account_halted) kind = 'halt';
    else if ((d.new_entries_blocked && /loss/i.test(d.block_reason || '')) || (dayPct != null && limit && dayPct <= -limit)) kind = 'loss';
  }
  strip.dataset.alert = kind || '';
  if (!kind) { if (!box.hidden) { clear(box); box.hidden = true; } return; }
  const key = kind + '|' + (st.day?.block_reason || '') + '|' + (st.account.halted?.reason || '');
  if (box.dataset.key === key && !box.hidden) return; // don't re-announce the same alert every refresh
  box.dataset.key = key;
  clear(box);
  if (kind === 'halt') {
    const why = st.account.halted && typeof st.account.halted === 'object' && st.account.halted.reason ? ' ' + st.account.halted.reason : '';
    box.append(h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: '✕' }),
      h('span', { class: 'strip-alert-text' }, h('strong', { text: 'Account halted. ' }), 'All trading has stopped until you reset the account.' + why),
      h('button', { type: 'button', class: 'btn btn-sm btn-danger', onclick: () => { goTo('paper', { focus: false }); goToReset(); } }, 'Go to reset'));
  } else {
    box.append(h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: '✕' }),
      h('span', { class: 'strip-alert-text' }, h('strong', { text: 'Daily loss limit hit. ' }), 'New entries are blocked for the rest of today. ' + (st.day?.block_reason || '')),
      h('a', { class: 'btn btn-sm', href: '#paper' }, 'Open Paper desk'));
  }
  box.hidden = false;
}

// ---------------------------------------------------------------- collapsible sections (per-viewer convenience only)
function initFolds() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(FOLD_KEY) || '{}') || {}; } catch { saved = {}; }
  for (const d of document.querySelectorAll('details.fold[data-fold]')) {
    if (saved[d.dataset.fold] === true) d.open = true;
    d.addEventListener('toggle', () => {
      saved[d.dataset.fold] = d.open;
      try { localStorage.setItem(FOLD_KEY, JSON.stringify(saved)); } catch { /* storage blocked */ }
    });
  }
}
