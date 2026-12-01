// Page rail: hash routing (#desk #paper #analysis #research #usage #dev, plus aliases) and the current-page state.
// The rail is a list of plain links, so Tab/Enter work natively; Up/Down/Home/End move between them too.
const TABS = ['desk', 'paper', 'phil', 'philpm', 'analysis', 'research', 'usage', 'dev'];
const ALIASES = { agents: 'desk', 'paper-desk': 'paper', stock: 'analysis', 'stock-analysis': 'analysis', chart: 'analysis', study: 'research', learn: 'research', notes: 'research' };
const listeners = new Set();
let current = null;
let focusNext = false;

export function currentTab() { return current; }
export function onTab(fn) { listeners.add(fn); }
export function resolveTab(hash) {
  const k = String(hash || '').replace(/^#/, '').toLowerCase();
  return TABS.includes(k) ? k : ALIASES[k] || null;
}

function select(name, { focus = false } = {}) {
  name = resolveTab(name) || 'desk';
  const changed = current !== name;
  current = name;
  for (const t of TABS) {
    const link = document.getElementById('tab-' + t);
    const panel = document.getElementById('panel-' + t);
    const on = t === name;
    if (on) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
    panel.hidden = !on;
  }
  document.body.dataset.tab = name;
  if (changed) {
    window.scrollTo(0, 0);
    for (const fn of listeners) { try { fn(name); } catch (e) { console.warn(e); } }
  }
  if (focus) document.getElementById('panel-' + name)?.querySelector('h1')?.focus({ preventScroll: true });
}

// Go to a page from code (command palette). Moves focus to the page heading.
export function goTo(name, { focus = true } = {}) {
  name = resolveTab(name) || 'desk';
  if (location.hash !== '#' + name) history.pushState(null, '', '#' + name);
  select(name, { focus });
}

export function initTabs() {
  const list = document.getElementById('tabs');
  // Page links (rail, account strip, alerts): route without the browser's jump-to-fragment
  // (#desk is also an element id). Modified clicks keep their default (new tab etc.).
  document.addEventListener('click', (e) => {
    const link = e.target.closest('a[href^="#"]');
    if (!link || e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const name = resolveTab(link.getAttribute('href'));
    if (!name) return;
    e.preventDefault();
    goTo(name, { focus: link.classList.contains('rail-link') });
  });
  list.addEventListener('keydown', (e) => {
    const links = [...list.querySelectorAll('a.rail-link')];
    const i = links.indexOf(document.activeElement);
    if (i < 0) return;
    let n = null;
    if (e.key === 'ArrowDown') n = links[(i + 1) % links.length];
    else if (e.key === 'ArrowUp') n = links[(i - 1 + links.length) % links.length];
    else if (e.key === 'Home') n = links[0];
    else if (e.key === 'End') n = links[links.length - 1];
    if (!n) return;
    e.preventDefault();
    n.focus();
  });
  // in-page anchors (the skip link's #main) are not pages: leave the current page alone
  const route = (opts) => { const n = resolveTab(location.hash.slice(1)); if (n || !location.hash) select(n || 'desk', opts); };
  window.addEventListener('hashchange', () => {
    const f = focusNext; focusNext = false;
    route({ focus: f });
  });
  window.addEventListener('popstate', () => route());
  const start = resolveTab(location.hash.slice(1));
  if (location.hash && start && location.hash.slice(1) !== start) history.replaceState(null, '', '#' + start);
  select(start || 'desk');
}
