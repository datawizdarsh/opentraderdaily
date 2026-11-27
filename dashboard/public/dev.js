// Dev tab: TradingBot (Hermes) developer mode. It codes in a git worktree on branch hermes/dev;
// the human runs tests, reviews the diff and merges (fast-forward only) or discards.
// Data via /api/dev*, live run via the shared stream renderer. All text through textContent (h()).
import { h, $, clear, FINAL, fmtAgo, fmtWhenET, api, toast } from './lib.js';
import { createStreamView, engineBadge } from './stream.js';
import { onTab, currentTab } from './tabs.js';

let ctx = null;
let view = null;
const D = { info: null, err: null, diff: null, diffHead: null, diffErr: null, testing: false, merging: false, testOut: null, restartNote: false, dirty: true };
let loadTimer = null;
const MAX_DIFF_LINES = 6000;

export function initDev(c) {
  ctx = c;
  view = createStreamView($('dev-stream'), { skillTitle: ctx.skillTitle, getRun: ctx.getRun, onStatus: () => renderRunHead() });
  $('dev-refresh').addEventListener('click', () => load());
  $('dev-form').addEventListener('submit', onAsk);
  $('dev-prompt').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('dev-form').requestSubmit(); } });
  onTab((t) => { if (t === 'dev') load(); });
  if (currentTab() === 'dev') load();
}
export function devOnEvent(ev) {
  if (ev && ev.restartRequired) D.restartNote = true;
  schedule(400);
}
export function devOnRun(run, prev) {
  if (run && run.kind !== 'hermes-dev') return;
  updateRun();
  if (run && prev && !FINAL.has(prev.status) && FINAL.has(run.status)) schedule(600);
}
function schedule(ms) { clearTimeout(loadTimer); loadTimer = setTimeout(() => { if (currentTab() === 'dev') load(); else D.dirty = true; }, ms); }

async function load() {
  D.dirty = false;
  try { D.info = await api('/api/dev'); D.err = null; }
  catch (e) { D.err = e.message; }
  render();
  const head = D.info && D.info.head;
  if (head && D.info.ahead > 0 && head !== D.diffHead) loadDiff(head);
  else if (!head || !(D.info.ahead > 0)) { D.diff = ''; D.diffHead = head || null; renderDiff(); }
}
async function loadDiff(head) {
  try {
    const res = await fetch('/api/dev/diff');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    D.diff = await res.text(); D.diffHead = head; D.diffErr = null;
  } catch (e) { D.diffErr = e.message; }
  renderDiff();
}

// ---------------------------------------------------------------- ask TradingBot
async function onAsk(e) {
  e.preventDefault();
  const ta = $('dev-prompt');
  const prompt = ta.value.trim();
  if (!prompt) { ta.focus(); toast('Tell TradingBot what to build first.', 'error'); return; }
  const btn = $('dev-send');
  btn.disabled = true;
  try {
    const run = await api('/api/runs', { method: 'POST', body: { kind: 'hermes-dev', prompt } });
    ta.value = '';
    toast('TradingBot started a dev run.', 'ok');
    view.open(run);
    renderRunHead(run);
    schedule(800);
  } catch (err) {
    toast(`Could not start the dev run: ${err.message}`, 'error');
  } finally { btn.disabled = false; }
}

// ---------------------------------------------------------------- live run
function latestDevRun() { return (ctx.runs() || []).find((r) => r.kind === 'hermes-dev') || null; }
function updateRun() {
  const r = latestDevRun();
  if (!r) { if (view.id !== null || !$('dev-stream').firstChild) view.open(null, 'No dev runs yet. Ask TradingBot to build something above.'); }
  else if (view.id !== r.id) view.open(r);
  else if (!FINAL.has(r.status) && !view.es) view.connect(r.id);
  renderRunHead();
}
function renderRunHead(fallback) {
  const head = clear($('dev-run-head'));
  const r = (view.id && ctx.getRun(view.id)) || fallback || null;
  head.append(h('span', { class: 'group-label', text: 'Latest dev run' }));
  if (!r) return;
  head.append(h('span', { class: 'pill', dataset: { s: r.status }, text: r.status }), engineBadge(r),
    h('span', { class: 'meta', text: [r.title, fmtWhenET(r.createdAt)].filter(Boolean).join(' · ') }),
    h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => ctx.openRun(r.id) }, 'Open in console'));
}

// ---------------------------------------------------------------- status, commits, files
const short = (sha) => (sha ? String(sha).slice(0, 7) : '—');
function tile(label, value, detail, lv) {
  return h('div', { class: 'tile', dataset: lv ? { lv } : null }, h('div', { class: 'l', text: label }), h('div', { class: 'v', text: value }), detail ? h('div', { class: 'd', text: detail }) : null);
}
function render() {
  renderStatus();
  renderCommits();
  renderFiles();
  renderActions();
  updateRun();
}
function renderStatus() {
  const box = clear($('dev-status'));
  if (D.err) { box.append(h('div', { class: 'banner', dataset: { lv: 'bad' } }, h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: '✕' }), h('span', { text: `Could not read the dev branch: ${D.err}` }))); return; }
  const i = D.info;
  if (!i) { box.append(h('p', { class: 'empty', text: 'Loading…' })); return; }
  $('dev-sub').textContent = `TradingBot codes in its own git worktree on ${i.branch}. You run the tests, read the diff and merge into ${i.main} — fast-forward only, never forced.`;
  const lt = i.lastTest;
  const testText = !lt ? 'not run' : lt.current ? (lt.ok ? (lt.dirty ? 'passed (uncommitted changes)' : 'passed') : 'failed') : 'stale (older commit)';
  const testLv = !lt ? null : lt.current && lt.ok && !lt.dirty ? 'ok' : lt.current && !lt.ok ? 'bad' : 'warn';
  box.append(h('div', { class: 'tiles' },
    tile('Branch', i.branch, i.exists ? `worktree ready · ${i.worktreeBranch || i.branch}` : 'worktree is created on the first dev run'),
    tile('Ahead of main', String(i.ahead ?? 0), i.ahead ? `${i.ahead} commit${i.ahead === 1 ? '' : 's'} to review · head ${short(i.head)}` : 'nothing to merge'),
    tile('Tests for head', testText, lt ? `${fmtAgo(lt.at)} · ${short(lt.sha)}` : 'press Run tests', testLv),
    tile('Protected paths', i.protectedTouched ? `${i.protectedFiles.length} touched` : 'none touched', i.protectedTouched ? 'needs typed confirmation' : 'safety rules untouched', i.protectedTouched ? 'bad' : 'ok'),
  ));
  if (i.running) box.append(h('div', { class: 'banner', dataset: { lv: 'warn' } }, h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: '!' }), h('span', { text: 'A dev run is active. Tests, merge and discard unlock when it finishes. Scheduled TradingBot cycles wait too.' })));
  if (i.behind > 0 && i.ahead > 0) box.append(h('div', { class: 'banner', dataset: { lv: 'warn' } }, h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: '!' }), h('span', { text: `main moved on by ${i.behind} commit${i.behind === 1 ? '' : 's'} since hermes/dev branched. A fast-forward merge will be refused: ask TradingBot to rebase hermes/dev onto main.` })));
  if (i.dirty && i.dirty.length) box.append(h('div', { class: 'banner', dataset: { lv: 'warn' } }, h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: '!' }), h('span', { text: `Uncommitted changes in the worktree (${i.dirty.length}): ${i.dirty.slice(0, 8).join(', ')}${i.dirty.length > 8 ? '…' : ''}. Only committed work can be merged.` })));
  if (D.restartNote) box.append(h('div', { class: 'banner', dataset: { lv: 'warn' } }, h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: '!' }), h('span', { text: 'Merged changes to dashboard/server.mjs: restart the server to load server changes.' })));
}
function renderCommits() {
  const box = clear($('dev-commits'));
  const cs = (D.info && D.info.commits) || [];
  $('dev-commits-sub').textContent = cs.length ? `${cs.length} on hermes/dev, not on main` : '';
  if (!cs.length) { box.append(h('p', { class: 'empty', text: 'No commits waiting. When TradingBot commits on hermes/dev they appear here.' })); return; }
  box.append(h('ol', { class: 'dev-commits' }, cs.map((c) => h('li', null,
    h('code', { class: 'sha', text: short(c.sha) }),
    h('span', { class: 'subj', text: c.subject || '(no message)' }),
    h('span', { class: 'when', title: fmtWhenET(c.date), text: fmtAgo(c.date) })))));
}
function renderFiles() {
  const box = clear($('dev-files'));
  const fs = (D.info && D.info.files) || [];
  $('dev-files-sub').textContent = D.info && D.info.diffstat ? D.info.diffstat.split('\n').pop().trim() : '';
  if (!fs.length) { box.append(h('p', { class: 'empty', text: 'No changed files.' })); return; }
  box.append(h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
    h('caption', { class: 'sr-only', text: 'Files changed on hermes/dev' }),
    h('thead', null, h('tr', null, h('th', { scope: 'col', text: 'File' }), h('th', { scope: 'col', class: 'num', text: 'Added' }), h('th', { scope: 'col', class: 'num', text: 'Removed' }))),
    h('tbody', null, fs.map((f) => h('tr', { class: f.protected ? 'row-protected' : null },
      h('td', null, h('span', { class: 'mono', text: f.path }), f.protected ? h('span', { class: 'prot-badge', title: f.reason || 'protected', text: 'PROTECTED' }) : null),
      h('td', { class: 'num' }, f.binary ? 'binary' : h('span', { class: 'diff-n', dataset: { k: 'add' }, text: '+' + f.added })),
      h('td', { class: 'num' }, f.binary ? '—' : h('span', { class: 'diff-n', dataset: { k: 'del' }, text: '−' + f.removed }))))))));
}

// ---------------------------------------------------------------- tests, merge, discard
function renderActions() {
  const box = clear($('dev-actions'));
  const i = D.info;
  if (!i) return;
  const idle = !i.running && !i.busy;
  const canTest = i.exists && idle && !D.testing;
  const testBtn = h('button', { type: 'button', class: 'btn', disabled: !canTest, onclick: runTests }, D.testing || i.busy === 'test' ? 'Running tests…' : 'Run tests');
  box.append(h('div', { class: 'dev-block' },
    h('h3', { class: 'sub-h', text: '1 · Test' }),
    h('p', { class: 'hint', text: 'Runs the paper-broker and simulator test suites, memory tests if present, and node --check on the server and every UI script — inside the worktree, never against your trader/ data.' }),
    h('div', { class: 'goal-row' }, testBtn)));
  const out = D.testOut ?? (i.lastTest ? i.lastTest.output : null);
  if (out) {
    const lt = i.lastTest;
    const ok = lt ? lt.ok : null;
    box.append(h('details', { class: 'dev-test-out', open: D.testOut ? true : null },
      h('summary', null, h('span', { class: 'pill', dataset: { s: ok ? 'done' : 'error' }, text: ok ? 'passed' : 'failed' }), ` Test output${lt ? ' · ' + short(lt.sha) + ' · ' + fmtAgo(lt.at) : ''}`),
      h('pre', { class: 'dev-pre', text: out })));
  }

  // merge
  const mergeBlock = h('div', { class: 'dev-block' }, h('h3', { class: 'sub-h', text: '2 · Merge into main' }));
  const ready = i.testsPassForHead && i.ahead > 0 && idle && !D.merging;
  let confirmInput = null;
  if (i.protectedTouched) {
    mergeBlock.append(h('div', { class: 'banner', dataset: { lv: 'bad' }, role: 'alert' },
      h('span', { class: 'lv-icon', 'aria-hidden': 'true', text: '✕' }),
      h('span', null, h('strong', { text: 'Protected safety paths changed. ' }), 'Read the diff before you merge — these hold the loss limits, the account halt, the persona rules and the server guards:',
        h('ul', { class: 'prot-list' }, i.protectedFiles.map((p) => h('li', { class: 'mono', text: p }))),
        i.guardLines && i.guardLines.length ? h('details', null, h('summary', { text: `${i.guardLines.length} guard line${i.guardLines.length === 1 ? '' : 's'} changed in server.mjs` }), h('pre', { class: 'dev-pre', text: i.guardLines.join('\n') })) : null)));
    confirmInput = h('input', { type: 'text', id: 'dev-merge-confirm', placeholder: 'Type PROTECTED', autocomplete: 'off', spellcheck: 'false' });
    mergeBlock.append(h('div', { class: 'field' }, h('label', { for: 'dev-merge-confirm', text: 'Type PROTECTED to merge protected changes' }), confirmInput));
  }
  const why = !i.ahead ? 'Nothing to merge.' : !idle ? 'Wait for the active dev run or task to finish.' : !i.testsPassForHead ? 'Run tests first — they must pass for the current hermes/dev commit with a clean worktree.' : i.protectedTouched ? 'Type PROTECTED above to enable the merge.' : 'Fast-forward main to hermes/dev.';
  const mergeBtn = h('button', { type: 'button', class: i.protectedTouched ? 'btn btn-danger' : 'btn btn-primary', disabled: !ready || !!confirmInput, onclick: () => merge(confirmInput) }, D.merging ? 'Merging…' : 'Merge into main');
  if (confirmInput) confirmInput.addEventListener('input', () => { mergeBtn.disabled = !ready || confirmInput.value.trim() !== 'PROTECTED'; });
  mergeBlock.append(h('p', { class: 'hint', id: 'dev-merge-why', text: why }), h('div', { class: 'goal-row' }, mergeBtn));
  box.append(mergeBlock);

  // discard
  const discardInput = h('input', { type: 'text', id: 'dev-discard-confirm', placeholder: 'Type DISCARD', autocomplete: 'off', spellcheck: 'false' });
  const discardBtn = h('button', { type: 'button', class: 'btn btn-danger', disabled: true, onclick: () => discard(discardInput) }, 'Discard hermes/dev');
  const canDiscard = i.exists && idle;
  discardInput.addEventListener('input', () => { discardBtn.disabled = !canDiscard || discardInput.value.trim() !== 'DISCARD'; });
  box.append(h('div', { class: 'dev-block' },
    h('h3', { class: 'sub-h', text: '3 · Or discard' }),
    h('p', { class: 'hint', text: 'Resets hermes/dev (inside the worktree only) back to main. Every commit and uncommitted edit on it is thrown away. main is never touched.' }),
    h('div', { class: 'field' }, h('label', { for: 'dev-discard-confirm', text: 'Type DISCARD to confirm' }), discardInput),
    h('div', { class: 'goal-row' }, discardBtn)));
}
async function runTests() {
  D.testing = true; D.testOut = null; renderActions();
  try {
    const r = await api('/api/dev/test', { method: 'POST', body: {} });
    D.testOut = r.output;
    toast(r.ok ? (r.dirty ? 'Tests passed, but the worktree has uncommitted changes.' : 'All tests passed.') : 'Tests failed — see the output.', r.ok && !r.dirty ? 'ok' : 'error');
  } catch (e) { toast(`Could not run tests: ${e.message}`, 'error'); }
  D.testing = false;
  await load();
}
async function merge(confirmInput) {
  const body = confirmInput ? { confirm: confirmInput.value.trim() } : {};
  D.merging = true; renderActions();
  try {
    const r = await api('/api/dev/merge', { method: 'POST', body });
    if (r.restartRequired) D.restartNote = true;
    toast(`Merged ${r.files.length} file${r.files.length === 1 ? '' : 's'} into main.${r.restartRequired ? ' Restart the server to load server changes.' : ''}`, 'ok');
    D.testOut = null;
  } catch (e) { toast(`Merge refused: ${e.message}`, 'error'); }
  D.merging = false;
  await load();
}
async function discard(input) {
  if (input.value.trim() !== 'DISCARD') { input.focus(); return; }
  try {
    await api('/api/dev/discard', { method: 'POST', body: { confirm: 'DISCARD' } });
    toast('hermes/dev reset to main.', 'ok');
    D.testOut = null;
  } catch (e) { toast(`Discard failed: ${e.message}`, 'error'); }
  await load();
}

// ---------------------------------------------------------------- diff viewer (textContent only)
function renderDiff() {
  const box = clear($('dev-diff'));
  if (D.diffErr) { box.append(h('p', { class: 'empty', text: `Could not load the diff: ${D.diffErr}` })); return; }
  const text = D.diff || '';
  if (!text.trim()) { box.append(h('p', { class: 'empty', text: 'No changes on hermes/dev yet.' })); $('dev-diff-sub').textContent = ''; return; }
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const shown = lines.slice(0, MAX_DIFF_LINES);
  $('dev-diff-sub').textContent = `${lines.length.toLocaleString('en-US')} lines${lines.length > MAX_DIFF_LINES ? ` · first ${MAX_DIFF_LINES.toLocaleString('en-US')} shown` : ''}`;
  const frag = document.createDocumentFragment();
  for (const l of shown) {
    let k = 'ctx', mark = ' ', sr = '';
    if (l.startsWith('diff --git')) { k = 'file'; mark = '▸'; }
    else if (l.startsWith('+++') || l.startsWith('---') || l.startsWith('index ') || l.startsWith('new file') || l.startsWith('deleted file') || l.startsWith('similarity') || l.startsWith('Binary')) { k = 'meta'; }
    else if (l.startsWith('@@')) { k = 'hunk'; mark = '@'; }
    else if (l.startsWith('+')) { k = 'add'; mark = '+'; sr = 'added: '; }
    else if (l.startsWith('-')) { k = 'del'; mark = '−'; sr = 'removed: '; }
    frag.append(h('div', { class: 'dl', dataset: { k } },
      h('span', { class: 'dm', 'aria-hidden': 'true', text: mark }),
      sr ? h('span', { class: 'sr-only', text: sr }) : null,
      h('span', { class: 'dt', text: k === 'add' || k === 'del' ? l.slice(1) : l })));
  }
  box.append(h('div', { class: 'diff', role: 'region', 'aria-label': 'Unified diff of hermes/dev against main', tabindex: '0' }, frag));
}
