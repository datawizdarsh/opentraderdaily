// Command palette (Ctrl K / ⌘K, or the rail button): pages, symbols and a few safe actions.
// Every action calls the same function the page's own control calls. Deliberately absent: account reset,
// dev merge/discard and anything that places a trade.
// ARIA: modal <dialog>, combobox input + listbox (aria-activedescendant); focus stays in the input; Esc closes
// and returns focus to where it was. All text through textContent (h()).
import { h, $, clear, toast, fmtAgo } from './lib.js';
import { goTo } from './tabs.js';
import { botState, toggleBot, runCycleNow, heldPositionSymbols } from './paper.js';
import { openSymbol, askAnalyze, analysisSymbol, heldSymbols, QUICK_SYMBOLS, isSymbol } from './analysis.js';
import { studyNow } from './research.js';

const PAGES = [
  ['paper', 'Paper desk', 'account equity positions trades log rules memory mission tradingbot'],
  ['analysis', 'Stock analysis', 'chart candles symbol levels annotations simulation'],
  ['research', 'Research', 'study notes learn sources papers desks crypto options etf 0dte'],
  ['desk', 'Agents', 'desk console routines skills map runs claude'],
  ['usage', 'Usage', 'cost tokens spend claude'],
  ['dev', 'Dev', 'branch diff tests hermes'],
];

let ctx = null, dlg = null, input = null, list = null;
let items = [], active = -1, opener = null;

export function initPalette(c) {
  ctx = c;
  dlg = $('palette'); input = $('palette-input'); list = $('palette-list');
  if (/Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '')) $('palette-kbd').textContent = '⌘K';
  $('palette-open').addEventListener('click', open);
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && String(e.key).toLowerCase() === 'k') {
      e.preventDefault();
      if (dlg.open) close(); else open();
    }
  });
  input.addEventListener('input', () => { active = 0; build(); });
  input.addEventListener('keydown', onKey);
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); }); // backdrop
  list.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the input
  list.addEventListener('click', (e) => { const o = e.target.closest('[role="option"]'); if (o) run(+o.dataset.i); });
  list.addEventListener('mousemove', (e) => {
    const o = e.target.closest('[role="option"]');
    if (o && +o.dataset.i !== active) { active = +o.dataset.i; paint(false); }
  });
}

function open() {
  if (dlg.open) return;
  opener = document.activeElement;
  input.value = '';
  active = 0;
  build();
  dlg.showModal();
  input.focus();
}
function close() {
  if (!dlg.open) return;
  dlg.close();
  if (opener && document.contains(opener) && typeof opener.focus === 'function') opener.focus();
  opener = null;
}

// ---------------------------------------------------------------- entries
function score(q, label, kw) {
  if (!q) return 1;
  const l = label.toLowerCase();
  if (l.startsWith(q)) return 5;
  if (l.split(/[\s·]+/).some((w) => w.startsWith(q))) return 4;
  if (l.includes(q)) return 3;
  if (kw && kw.toLowerCase().split(/\s+/).some((w) => w.startsWith(q))) return 2;
  let i = 0; for (const ch of l) if (ch === q[i]) i++;
  return i === q.length ? 1 : 0;
}

function entries(raw) {
  const q = raw.trim().toLowerCase();
  const typed = raw.trim().toUpperCase();
  const typedSym = isSymbol(typed) ? typed : null;
  const out = [];
  const add = (group, label, opts = {}) => {
    const sc = score(q, label, opts.kw);
    if (sc > 0) out.push({ group, label, sc, ...opts });
  };

  for (const [id, label, kw] of PAGES) add('Pages', label, { kw, hint: 'page', run: () => goTo(id) });

  const b = botState();
  const canRun = !!(b && b.hermes?.installed && b.ollama?.up && !b.running);
  const cycleWhy = !b ? 'TradingBot status not loaded yet' : b.running ? 'One cycle at a time' : 'Needs Hermes and Ollama';
  add('Actions', 'Run study session now', { kw: 'study research learn hermes tradingbot', hint: canRun ? 'reads verified sources, writes notes — never trades' : cycleWhy, disabled: canRun ? null : cycleWhy, run: () => studyNow() });
  add('Actions', 'Run TradingBot cycle now', { kw: 'cycle hermes bot tradingbot', hint: canRun ? 'one cycle, outside the schedule' : cycleWhy, disabled: canRun ? null : cycleWhy, run: () => runCycleNow() });
  // Ask TradingBot: "ask NVDA" / "analyze NVDA" targets that symbol; a bare symbol only offers it low in the list,
  // so Enter on a typed word never starts a run by accident (pages and symbols rank above run-starting actions).
  const askM = /^(?:ask|analy[sz]e)\s+(\S+)$/i.exec(raw.trim());
  const askTyped = askM && isSymbol(askM[1].toUpperCase()) ? askM[1].toUpperCase() : null;
  const askSym = askTyped || typedSym || analysisSymbol();
  const askBase = score(q, 'Ask TradingBot to analyze', 'ask analyze analysis tradingbot hermes');
  const askSc = askTyped ? 5 : askBase ? Math.min(askBase, 4) : typedSym ? 0.5 : 0;
  if (askSc > 0) out.push({ group: 'Actions', label: `Ask TradingBot to analyze ${askSym}`, sc: askSc, hint: 'analysis only — never trades', run: () => askAnalyze(askSym, goTo) });
  for (const r of ctx.routines()) {
    add('Actions', `Run routine ${r.n} · ${r.title}`, { kw: `routine ${r.n} ${r.when || ''}`, hint: 'with the fields as filled on Agents', run: () => ctx.runRoutine(r.id) });
  }
  if (b) {
    const hermesOk = !!b.hermes?.installed;
    const why = !hermesOk && !b.enabled ? 'Hermes is not installed' : null;
    add('Actions', `Switch TradingBot ${b.enabled ? 'off' : 'on'}`, { kw: 'toggle tradingbot bot enable disable on off', hint: b.enabled ? 'stops scheduled cycles' : 'starts scheduled cycles', disabled: why, run: () => toggleBot(!b.enabled) });
  }
  const lr = ctx.latestRun();
  add('Actions', 'Open latest run', { kw: 'run console last recent', hint: lr ? `${lr.title || lr.kind} · ${fmtAgo(lr.createdAt)}` : 'no runs yet', disabled: lr ? null : 'No runs yet', run: () => ctx.openRun(lr.id) });

  const held = [...new Set([...heldSymbols(), ...heldPositionSymbols().filter(isSymbol)])];
  const syms = [...new Set([...held, ...QUICK_SYMBOLS])];
  for (const s of syms) {
    const sc = !q ? 1 : s.toLowerCase().startsWith(q) ? 5 : 0;
    if (sc) out.push({ group: 'Symbols', label: s, sc, mono: true, hint: held.includes(s) ? 'open position · Stock analysis' : 'open in Stock analysis', run: () => openSymbol(s, goTo) });
  }
  if (typedSym && !syms.includes(typedSym)) out.push({ group: 'Symbols', label: typedSym, sc: 2.5, mono: true, hint: 'open in Stock analysis', run: () => openSymbol(typedSym, goTo) });

  // group order: by best match when filtering, fixed otherwise
  const order = ['Pages', 'Actions', 'Symbols'];
  const best = Object.fromEntries(order.map((g) => [g, Math.max(0, ...out.filter((x) => x.group === g).map((x) => x.sc))]));
  const groups = q ? [...order].sort((a, b2) => best[b2] - best[a]) : order;
  const sorted = [];
  for (const g of groups) sorted.push(...out.filter((x) => x.group === g).sort((a, b2) => b2.sc - a.sc));
  return sorted;
}

// ---------------------------------------------------------------- render + keys
function build() {
  items = entries(input.value);
  clear(list);
  if (!items.length) {
    list.append(h('p', { class: 'palette-empty', text: 'No matches. Type a page, an action or a symbol like SPY.' }));
    active = -1;
    input.removeAttribute('aria-activedescendant');
    $('palette-status').textContent = 'No results';
    return;
  }
  let g = null, groupEl = null, gi = 0;
  items.forEach((it, i) => {
    if (it.group !== g) {
      g = it.group;
      const hid = 'pal-g-' + gi++;
      groupEl = h('div', { role: 'group', 'aria-labelledby': hid, class: 'palette-group' }, h('div', { class: 'palette-group-h', id: hid, role: 'presentation', text: g }));
      list.append(groupEl);
    }
    groupEl.append(h('div', { role: 'option', id: 'pal-opt-' + i, class: 'palette-opt', dataset: { i: String(i) }, 'aria-selected': 'false', 'aria-disabled': it.disabled ? 'true' : null },
      h('span', { class: 'po-label' + (it.mono ? ' mono' : ''), text: it.label }),
      h('span', { class: 'po-hint', text: it.hint || '' })));
  });
  if (active < 0 || active >= items.length) active = 0;
  paint(true);
  $('palette-status').textContent = `${items.length} result${items.length === 1 ? '' : 's'}`;
}
function paint(scroll) {
  for (const o of list.querySelectorAll('[role="option"]')) o.setAttribute('aria-selected', String(+o.dataset.i === active));
  const cur = $('pal-opt-' + active);
  if (cur) { input.setAttribute('aria-activedescendant', cur.id); if (scroll) cur.scrollIntoView({ block: 'nearest' }); }
  else input.removeAttribute('aria-activedescendant');
}
function move(to) {
  if (!items.length) return;
  active = (to + items.length) % items.length;
  paint(true);
}
function onKey(e) {
  if (e.key === 'ArrowDown') { e.preventDefault(); move(active + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); move(active - 1); }
  else if (e.key === 'Home' && e.ctrlKey) { e.preventDefault(); move(0); }
  else if (e.key === 'End' && e.ctrlKey) { e.preventDefault(); move(items.length - 1); }
  else if (e.key === 'PageDown') { e.preventDefault(); move(Math.min(items.length - 1, active + 5)); }
  else if (e.key === 'PageUp') { e.preventDefault(); move(Math.max(0, active - 5)); }
  else if (e.key === 'Enter') { e.preventDefault(); if (active >= 0) run(active); }
  else if (e.key === 'Tab') { e.preventDefault(); } // focus trap: the input is the only stop
}
function run(i) {
  const it = items[i];
  if (!it) return;
  if (it.disabled) { toast(it.disabled + '.', 'error'); return; }
  close();
  try { it.run(); } catch (err) { toast(`Could not run “${it.label}”: ${err.message}`, 'error'); }
}
