// Top-level tabs: accessible tablist (roving tabindex, arrow keys) + hash routing (#desk #paper #analysis #usage #dev).
const TABS = ['desk', 'paper', 'analysis', 'usage', 'dev'];
const listeners = new Set();
let current = null;

export function currentTab() { return current; }
export function onTab(fn) { listeners.add(fn); }

function select(name, { focus = false } = {}) {
  if (!TABS.includes(name)) name = 'desk';
  const changed = current !== name;
  current = name;
  for (const t of TABS) {
    const tab = document.getElementById('tab-' + t);
    const panel = document.getElementById('panel-' + t);
    const on = t === name;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    panel.hidden = !on;
    if (on && focus) tab.focus();
  }
  document.body.dataset.tab = name;
  if (changed) for (const fn of listeners) { try { fn(name); } catch (e) { console.warn(e); } }
}

export function initTabs() {
  const list = document.getElementById('tabs');
  list.addEventListener('click', (e) => {
    const tab = e.target.closest('[role="tab"]');
    if (!tab) return;
    const name = tab.id.replace('tab-', '');
    if (location.hash !== '#' + name) location.hash = '#' + name; else select(name);
  });
  list.addEventListener('keydown', (e) => {
    const i = TABS.indexOf(current);
    let n = null;
    if (e.key === 'ArrowRight') n = TABS[(i + 1) % TABS.length];
    else if (e.key === 'ArrowLeft') n = TABS[(i - 1 + TABS.length) % TABS.length];
    else if (e.key === 'Home') n = TABS[0];
    else if (e.key === 'End') n = TABS[TABS.length - 1];
    if (!n) return;
    e.preventDefault();
    history.replaceState(null, '', '#' + n);
    select(n, { focus: true });
  });
  window.addEventListener('hashchange', () => select(location.hash.slice(1)));
  select(location.hash.slice(1) || 'desk');
}
