// Run stream renderer — reusable: the Desk console and the Paper Desk TradingBot panel each own one view.
// Every piece of agent text goes through textContent (h()) or the DOM-only markdown below.
import { h, clear, FINAL, fmtClock, fmtDur, fmtCompact } from './lib.js';

export const oneLine = (x) => String(x ?? '').replace(/\s+/g, ' ').slice(0, 200);
export function prettyInput(input) {
  if (input == null) return '';
  if (typeof input === 'string') return input;
  try { return JSON.stringify(input, null, 2); } catch { return String(input); }
}

// ---- engine + tokens (shared by console and usage)
export function tokTotal(t) {
  if (t == null) return null;
  if (typeof t === 'number') return t;
  if (typeof t !== 'object') return null;
  if (t.total != null) return +t.total;
  const sum = ['input', 'output', 'cacheRead', 'cacheWrite', 'cache_read', 'cache_write'].reduce((a, k) => a + (+t[k] || 0), 0);
  return sum || null;
}
export function tokDetail(t) {
  if (!t || typeof t !== 'object') return '';
  const parts = [['in', t.input], ['out', t.output], ['cache read', t.cacheRead ?? t.cache_read], ['cache write', t.cacheWrite ?? t.cache_write]]
    .filter(([, v]) => v != null && +v > 0).map(([k, v]) => `${k} ${fmtCompact(+v)}`);
  return parts.join(' · ');
}
export const isHermes = (r) => r && (r.engine === 'hermes' || r.kind === 'tradingbot');
export function engineBadge(r) {
  const hermes = isHermes(r);
  return h('span', { class: 'engine', dataset: { e: hermes ? 'hermes' : 'claude' }, title: hermes ? 'Hermes Agent on a local Ollama model — $0 API cost' : 'Claude Code CLI', text: hermes ? 'HERMES·LOCAL' : 'CLAUDE' });
}
export function costText(r) {
  if (isHermes(r)) return '$0 local';
  return r.costUsd != null ? '$' + (+r.costUsd).toFixed(r.costUsd < 1 ? 4 : 2) : null;
}

export function classifyTool(name, input) {
  const n = String(name || '');
  const inp = input && typeof input === 'object' ? input : {};
  if (n === 'WebSearch' || n === 'WebFetch') return { k: 'web', label: 'WEB', arg: inp.query || inp.url || '' };
  if (n.startsWith('mcp__')) { const parts = n.split('__'); return { k: 'mcp', label: 'MCP · ' + (parts[1] || ''), arg: parts.slice(2).join('__') }; }
  if (n === 'Skill') return { k: 'skill', label: 'SKILL', arg: [inp.skill || inp.command || inp.name, inp.args].filter(Boolean).join(' ') };
  if (n === 'Bash' || n === 'terminal' || n === 'shell') {
    const cmd = String(inp.command || inp.cmd || '');
    const m = cmd.match(/(trader|trading)-([a-z-]+)\//);
    return { k: 'bash', label: m ? 'BASH · ' + m[2] : 'BASH', arg: cmd };
  }
  if (n === 'Agent' || n === 'Task') return { k: 'agent', label: 'SUB-AGENT', arg: inp.description || inp.prompt || '' };
  return { k: 'file', label: n.toUpperCase().slice(0, 10) || 'TOOL', arg: inp.file_path || inp.path || inp.pattern || '' };
}

// ---- minimal safe markdown (DOM only)
export function renderInline(text) {
  const frag = document.createDocumentFragment();
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(\[([^\]]+)\]\((https?:\/\/[^)\s]+)\))/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) frag.append(text.slice(last, m.index));
    if (m[1]) frag.append(h('code', { text: m[1].slice(1, -1) }));
    else if (m[2]) frag.append(h('strong', { text: m[2].slice(2, -2) }));
    else if (m[3]) frag.append(h('em', { text: m[3].slice(1, -1) }));
    else if (m[4]) frag.append(h('a', { href: m[6], target: '_blank', rel: 'noopener noreferrer', text: m[5] }));
    last = re.lastIndex;
  }
  if (last < text.length) frag.append(text.slice(last));
  return frag;
}
export function renderMarkdown(src) {
  const frag = document.createDocumentFragment();
  const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
  let list = null, para = [], i = 0;
  const flushPara = () => { if (para.length) { frag.append(h('p', null, renderInline(para.join(' ')))); para = []; } };
  const flushList = () => { list = null; };
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      flushPara(); flushList();
      const buf = []; i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      frag.append(h('pre', { text: buf.join('\n') }));
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      flushPara(); flushList();
      const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const head = cells(line); i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      frag.append(h('div', { class: 'tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, head.map((c) => h('th', null, renderInline(c))))),
        h('tbody', null, rows.map((r) => h('tr', null, r.map((c) => h('td', null, renderInline(c)))))))));
      continue;
    }
    const hd = line.match(/^(#{1,4})\s+(.*)$/);
    const li = line.match(/^\s*([-*+]|\d+[.)])\s+(.*)$/);
    if (hd) { flushPara(); flushList(); frag.append(h('h' + Math.min(4, hd[1].length + 1), null, renderInline(hd[2]))); }
    else if (li) {
      flushPara();
      const ordered = /\d/.test(li[1]);
      if (!list || list.tagName !== (ordered ? 'OL' : 'UL')) { list = h(ordered ? 'ol' : 'ul'); frag.append(list); }
      const task = li[2].match(/^\[([ xX])\]\s+(.*)$/);
      if (task) list.append(h('li', { class: 'task' + (task[1] !== ' ' ? ' done' : '') }, renderInline(task[2])));
      else list.append(h('li', null, renderInline(li[2])));
    } else if (/^\s*>\s?/.test(line)) { flushPara(); flushList(); frag.append(h('blockquote', null, renderInline(line.replace(/^\s*>\s?/, '')))); }
    else if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { flushPara(); flushList(); frag.append(h('hr')); }
    else if (!line.trim()) { flushPara(); flushList(); }
    else { flushList(); para.push(line.trim()); }
    i++;
  }
  flushPara();
  return frag;
}

// ---- stream view
// opts: { skillTitle(name), getRun(id), onStatus(id, status), onResult(id, ev), emptyText }
export function createStreamView(box, opts = {}) {
  const v = { box, id: null, rendered: 0, replay: 0, pending: [], es: null };
  const skillTitle = opts.skillTitle || ((n) => n);

  function stick(fn) {
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    fn();
    if (atBottom) box.scrollTop = box.scrollHeight;
  }
  function render(ev) {
    const t = ev.type;
    stick(() => {
      const empty = box.querySelector(':scope > .empty'); if (empty) empty.remove();
      if (t === 'text') box.append(h('div', { class: 'ev ev-text md' }, renderMarkdown(ev.text || '')));
      else if (t === 'user') box.append(h('div', { class: 'ev ev-user', text: ev.text || '' }));
      else if (t === 'status') box.append(h('div', { class: 'ev ev-sys', text: `— ${ev.status}${ev.t ? ' · ' + fmtClock(ev.t) : ''}` }));
      else if (t === 'activity') box.append(h('div', { class: 'ev ev-activity' }, h('i', { class: 'st', 'aria-hidden': 'true' }), `Engaged ${skillTitle(ev.skill)} (/${ev.skill})`));
      else if (t === 'tool') {
        const c = classifyTool(ev.name, ev.input);
        const resState = h('span', { class: 'tool-res-state', text: 'running…' });
        const body = h('div', { class: 'tool-body' }, h('h4', { text: 'Input' }), h('pre', { text: prettyInput(ev.input) }));
        const d = h('details', { class: 'ev tool' },
          h('summary', null, h('span', { class: 'badge', dataset: { k: c.k }, text: c.label }), h('span', { class: 'tool-name', text: ev.name || 'tool' }),
            h('span', { class: 'tool-arg', text: oneLine(c.arg) }), resState),
          body);
        d._res = resState; d._body = body;
        v.pending.push(d);
        box.append(d);
      } else if (t === 'tool_result') {
        const d = v.pending.shift();
        const pre = h('pre', { class: ev.isError ? 'err' : null, text: ev.text || '(empty)' });
        if (d) {
          d._body.append(h('h4', { text: ev.isError ? 'Error' : 'Result' }), pre);
          d._res.textContent = ev.isError ? 'error' : 'done';
          d._res.dataset.err = String(!!ev.isError);
        } else {
          box.append(h('details', { class: 'ev tool' }, h('summary', null, h('span', { class: 'badge', text: 'RESULT' }), h('span', { class: 'tool-arg', text: oneLine(ev.text) })), h('div', { class: 'tool-body' }, pre)));
        }
      } else if (t === 'result') {
        const run = opts.getRun?.(ev.runId || v.id) || {};
        const tk = tokTotal(ev.tokens ?? run.tokens);
        const cost = isHermes(run) ? '$0 local' : (ev.costUsd != null ? '$' + (+ev.costUsd).toFixed(4) : null);
        box.append(h('div', { class: 'ev result-card', dataset: { s: ev.isError ? 'error' : 'done' } },
          h('div', { class: 'rh' }, h('strong', { text: ev.isError ? 'Finished with an error' : 'Result' }),
            engineBadge(run),
            ev.durationMs != null ? h('span', { text: fmtDur(ev.durationMs) }) : null,
            tk != null ? h('span', { title: tokDetail(ev.tokens ?? run.tokens) || null, text: fmtCompact(tk) + ' tokens' }) : null,
            cost ? h('span', { text: cost }) : null),
          h('div', { class: 'md' }, renderMarkdown(ev.text || ''))));
        opts.onResult?.(ev.runId || v.id, ev);
      } else if (t === 'stderr') box.append(h('div', { class: 'ev ev-stderr', text: ev.text || '' }));
      else box.append(h('div', { class: 'ev ev-sys', text: `${t}: ${oneLine(JSON.stringify(ev))}` }));
    });
  }
  function close() { if (v.es) { v.es.close(); v.es = null; } }
  function connect(id) {
    close();
    if (!id || v.id !== id) return;
    const src = new EventSource(`/api/runs/${encodeURIComponent(id)}/stream`);
    v.es = src;
    src.onopen = () => { if (v.id === id) v.replay = 0; };
    src.onmessage = (m) => {
      if (v.id !== id) return;
      let ev; try { ev = JSON.parse(m.data); } catch { return; }
      // the server replays all past events on every (re)connect: skip what we already drew
      v.replay++;
      if (v.replay <= v.rendered) return;
      v.rendered++;
      render(ev);
      if (ev.type === 'status') {
        opts.onStatus?.(id, ev.status);
        if (FINAL.has(ev.status)) { src.close(); if (v.es === src) v.es = null; }
      }
    };
    src.onerror = () => {
      const r = opts.getRun?.(id);
      if (!r || FINAL.has(r.status)) { src.close(); if (v.es === src) v.es = null; }
    };
  }
  function open(run, emptyText) {
    close();
    clear(box);
    v.id = run ? run.id : null; v.rendered = 0; v.replay = 0; v.pending = [];
    if (!run) { if (emptyText) box.append(h('p', { class: 'empty', text: emptyText })); return; }
    if (run.prompt) box.append(h('div', { class: 'ev ev-prompt', text: run.prompt }));
    connect(run.id);
  }
  v.open = open; v.connect = connect; v.close = close; v.render = render;
  return v;
}
