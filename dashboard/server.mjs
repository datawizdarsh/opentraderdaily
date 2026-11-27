// OpenTraderDaily dashboard server — HTTP API + Claude Code agent runner.
// Zero dependencies. Node 24, ESM. See CONTRACT.md.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DASH = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DASH, '..');
const PUBLIC = path.join(DASH, 'public');
const RUNS_DIR = process.env.OTD_RUNS_DIR ? path.resolve(process.env.OTD_RUNS_DIR) : path.join(DASH, 'runs');
const SKILLS_DIR = path.join(ROOT, '.claude', 'skills');
const TRADER_DIR = path.join(ROOT, 'trader');
// Test/dev overrides (env): OTD_CONFIG, OTD_RUNS_DIR, OTD_PORT, TRADER_PAPER_DIR (also passed through to paper.py).
const CONFIG_PATH = process.env.OTD_CONFIG ? path.resolve(process.env.OTD_CONFIG) : path.join(DASH, 'config.json');
const ROUTINES_PATH = path.join(DASH, 'routines.json');
const BRAIN_PATH = path.join(DASH, 'master-brain.md');
const MCP_PATH = path.join(DASH, 'mcp.json');
const TRADINGBOT_MD = path.join(DASH, 'tradingbot.md');
const PAPER_PY = path.join(SKILLS_DIR, 'trader-paper', 'paper.py');
const PAPER_DIR = process.env.TRADER_PAPER_DIR ? path.resolve(process.env.TRADER_PAPER_DIR) : path.join(TRADER_DIR, 'paper');
const IS_WIN = process.platform === 'win32';
const MAX_BODY = 64 * 1024;
const FINAL = new Set(['done', 'error', 'stopped']);

// ---------- config ----------
const DEFAULT_TRADINGBOT = { enabled: false, model: 'tradingbot', provider: 'ollama', cycleMinutes: 15, cryptoCycleMinutes: 60, extendedCycleMinutes: 30, monitorSeconds: 60, escalationDailyLimit: 5, hermesBin: null };
const DEFAULT_CONFIG = { port: 4747, maxConcurrent: 4, model: null, lean: true, mcpAllow: ['mcp__playwright'], disallow: ['mcp__alpaca'], tradingbot: DEFAULT_TRADINGBOT };
function writeConfig(cfg) {
  try { fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + '\n'); } catch (e) { console.error('write config', e.message); }
}
function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    const cfg = { ...DEFAULT_CONFIG, tradingbot: { ...DEFAULT_TRADINGBOT } };
    writeConfig(cfg);
    return cfg;
  }
  let raw;
  try { raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); }
  catch (e) { console.error('config.json unreadable, using defaults:', e.message); return { ...DEFAULT_CONFIG, tradingbot: { ...DEFAULT_TRADINGBOT } }; }
  const tb = raw.tradingbot && typeof raw.tradingbot === 'object' && !Array.isArray(raw.tradingbot) ? raw.tradingbot : {};
  const cfg = { ...DEFAULT_CONFIG, ...raw, tradingbot: { ...DEFAULT_TRADINGBOT, ...tb } };
  // persist newly added default keys (user values are kept)
  if (JSON.stringify(cfg) !== JSON.stringify(raw)) writeConfig(cfg);
  return cfg;
}
const config = loadConfig();
const PORT = Number(process.env.OTD_PORT) || Number(config.port) || 4747;
const HOST = '127.0.0.1';
const ALLOWED_ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

// ---------- claude binary resolution ----------
// On Windows the npm shim claude.cmd just launches a native claude.exe; spawning that exe directly
// (no shell) avoids every cmd.exe quoting issue with args like "Bash(python3:*)".
function resolveClaude() {
  if (process.env.CLAUDE_BIN) return { cmd: process.env.CLAUDE_BIN, pre: [], shell: false };
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  if (IS_WIN) {
    for (const d of dirs) {
      const exe = path.join(d, 'claude.exe');
      if (fs.existsSync(exe)) return { cmd: exe, pre: [], shell: false };
      const shim = path.join(d, 'claude.cmd');
      if (fs.existsSync(shim)) {
        const pkg = path.join(d, 'node_modules', '@anthropic-ai', 'claude-code');
        const nativeExe = path.join(pkg, 'bin', 'claude.exe');
        if (fs.existsSync(nativeExe)) return { cmd: nativeExe, pre: [], shell: false };
        const cli = path.join(pkg, 'cli.js');
        if (fs.existsSync(cli)) return { cmd: process.execPath, pre: [cli], shell: false };
        return { cmd: 'claude', pre: [], shell: true }; // last resort
      }
    }
    return { cmd: 'claude', pre: [], shell: true };
  }
  return { cmd: 'claude', pre: [], shell: false };
}
const CLAUDE = resolveClaude();
const childEnv = { ...process.env };
delete childEnv.CLAUDECODE; // allow launching from inside a Claude Code terminal

let claudeVersion = null;
execFile(CLAUDE.cmd, [...CLAUDE.pre, '--version'], { shell: CLAUDE.shell, timeout: 20000, env: childEnv, windowsHide: true }, (err, out) => {
  if (!err) claudeVersion = String(out).trim() || null;
  else console.error('claude --version failed:', err.message);
});

// ---------- hermes / python / ollama resolution ----------
function findOnPath(names) {
  for (const d of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const n of names) { const f = path.join(d, n); try { if (fs.statSync(f).isFile()) return f; } catch {} }
  }
  return null;
}
// Re-resolved on demand: Hermes may be installed while the server is running.
function resolveHermes() {
  const cfgBin = config.tradingbot?.hermesBin;
  if (cfgBin) return fs.existsSync(cfgBin) ? cfgBin : null;
  if (process.env.HERMES_BIN && fs.existsSync(process.env.HERMES_BIN)) return process.env.HERMES_BIN;
  if (IS_WIN) {
    const la = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Local');
    const exe = path.join(la, 'hermes', 'bin', 'hermes.exe');
    if (fs.existsSync(exe)) return exe;
    return findOnPath(['hermes.exe']);
  }
  return findOnPath(['hermes']) || (fs.existsSync(path.join(process.env.HOME || '', '.local', 'bin', 'hermes')) ? path.join(process.env.HOME, '.local', 'bin', 'hermes') : null);
}
let hermesVersionCache = { bin: null, version: null, at: 0 };
function hermesVersion(bin) {
  if (!bin) return Promise.resolve(null);
  if (hermesVersionCache.bin === bin && Date.now() - hermesVersionCache.at < 5 * 60_000) return Promise.resolve(hermesVersionCache.version);
  return new Promise(resolve => {
    execFile(bin, ['--version'], { timeout: 15000, env: childEnv, windowsHide: true }, (err, out, errOut) => {
      const v = err ? null : (String(out).trim() || String(errOut).trim() || null);
      hermesVersionCache = { bin, version: v ? v.split(/\r?\n/)[0].slice(0, 200) : null, at: Date.now() };
      resolve(hermesVersionCache.version);
    });
  });
}
const PYTHON = process.env.OTD_PYTHON || config.python || 'python3';

async function ollamaStatus() {
  const base = (process.env.OLLAMA_HOST ? (/^https?:/.test(process.env.OLLAMA_HOST) ? process.env.OLLAMA_HOST : 'http://' + process.env.OLLAMA_HOST) : 'http://127.0.0.1:11434').replace(/\/$/, '');
  try {
    const r = await fetch(base + '/api/tags', { signal: AbortSignal.timeout(2500) });
    if (!r.ok) return { up: false, models: [] };
    const j = await r.json();
    return { up: true, models: (j.models || []).map(m => m.name || m.model).filter(Boolean) };
  } catch { return { up: false, models: [] }; }
}

// ---------- paper.py ----------
const paperAccountExists = () => fs.existsSync(path.join(PAPER_DIR, 'account.json'));
/** Runs paper.py with args (+ --json). Resolves {code, json, stdout, stderr, error}. Never rejects. */
function runPaper(args, timeoutMs = 60000) {
  if (!fs.existsSync(PAPER_PY)) return Promise.resolve({ code: null, json: null, stdout: '', stderr: '', error: 'paper.py not installed (.claude/skills/trader-paper/paper.py)' });
  return new Promise(resolve => {
    execFile(PYTHON, [PAPER_PY, ...args, '--json'], { cwd: ROOT, env: childEnv, timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, out, errOut) => {
      const stdout = String(out || ''); const stderr = String(errOut || '');
      let json = null;
      try { json = JSON.parse(stdout); } catch {
        const lines = stdout.trim().split(/\r?\n/).reverse();
        for (const l of lines) { try { json = JSON.parse(l); break; } catch {} }
      }
      const code = err ? (typeof err.code === 'number' ? err.code : null) : 0;
      resolve({ code, json, stdout, stderr, error: err && code === null ? err.message : (code && !json ? trunc(stderr.trim() || stdout.trim() || `exit ${code}`, 2000) : null) });
    });
  });
}

// ---------- skills / routines ----------
function parseFrontmatter(src) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(src);
  if (!m) return {};
  const out = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let [, key, val] = kv;
    if (/^[>|][+-]?$/.test(val.trim())) {
      const folded = val.trim().startsWith('>');
      const block = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === '')) block.push(lines[++i].trim());
      val = folded ? block.join(' ').replace(/\s+/g, ' ').trim() : block.join('\n').trim();
    } else {
      val = val.trim().replace(/^(['"])(.*)\1$/, '$2');
    }
    out[key] = val;
  }
  return out;
}
function listFilesRel(dir, base = dir) {
  const out = [];
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (e.name.startsWith('.') || e.name === '__pycache__') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFilesRel(full, base));
    else if (e.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}
function loadSkills() {
  const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(SKILLS_DIR, { withFileTypes: true }).filter(d => d.isDirectory()); } catch { return out; }
  for (const d of dirs) {
    const file = path.join(SKILLS_DIR, d.name, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    const fm = parseFrontmatter(fs.readFileSync(file, 'utf8'));
    const name = fm.name || d.name;
    const description = fm.description || '';
    const dot = description.indexOf('.');
    const title = (dot >= 0 ? description.slice(0, dot) : description).trim() || name;
    const tools = listFilesRel(path.join(SKILLS_DIR, d.name)).filter(f => f !== 'SKILL.md');
    out.push({ name, title, description, tools });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
let skillsCache = loadSkills();
const skillNames = () => new Set(skillsCache.map(s => s.name));
function loadRoutines() { return JSON.parse(fs.readFileSync(ROUTINES_PATH, 'utf8')); }

// ---------- runs: state + persistence ----------
fs.mkdirSync(RUNS_DIR, { recursive: true });
/** @type {Map<string, {run:object, events:object[], subs:Set<http.ServerResponse>, proc:any, stopping:boolean, gotResult:boolean, resultError:boolean}>} */
const runs = new Map();
const queue = []; // [{id, prompt, resume}]
const globalSubs = new Set();

const nowIso = () => new Date().toISOString();
const newId = () => 'r_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const metaPath = id => path.join(RUNS_DIR, `${id}.json`);
const eventsPath = id => path.join(RUNS_DIR, `${id}.jsonl`);

function saveRun(st) {
  try { fs.writeFileSync(metaPath(st.run.id), JSON.stringify(st.run, null, 2)); } catch (e) { console.error('save run', e.message); }
}
function sseWrite(res, obj) { try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch { /* closed */ } }
function broadcastGlobal(obj) { for (const res of globalSubs) sseWrite(res, obj); }
function runChanged(st) { saveRun(st); broadcastGlobal({ type: 'run', run: st.run }); }

function emit(st, type, payload = {}) {
  const ev = { t: nowIso(), type, runId: st.run.id, ...payload };
  st.events.push(ev);
  try { fs.appendFileSync(eventsPath(st.run.id), JSON.stringify(ev) + '\n'); } catch (e) { console.error('append event', e.message); }
  for (const res of st.subs) sseWrite(res, ev);
  if (type === 'status' && FINAL.has(payload.status)) {
    for (const res of st.subs) { try { res.end(); } catch {} }
    st.subs.clear();
  }
  return ev;
}
function setStatus(st, status, extra = {}) {
  Object.assign(st.run, { status }, extra);
  emit(st, 'status', { status });
  runChanged(st);
}

function loadPersistedRuns() {
  let files = [];
  try { files = fs.readdirSync(RUNS_DIR).filter(f => f.endsWith('.json')); } catch { return; }
  for (const f of files) {
    try {
      const run = JSON.parse(fs.readFileSync(path.join(RUNS_DIR, f), 'utf8'));
      if (!run || !run.id) continue;
      // v2 backfill
      if (!run.engine) run.engine = run.kind === 'tradingbot' ? 'hermes' : 'claude';
      if (!run.source) run.source = 'user';
      if (run.tokens === undefined) run.tokens = null;
      let events = [];
      try {
        events = fs.readFileSync(eventsPath(run.id), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
      } catch {}
      const st = { run, events, subs: new Set(), proc: null, stopping: false, gotResult: false, resultError: false };
      runs.set(run.id, st);
      if (run.status === 'running' || run.status === 'queued') {
        run.note = 'server restarted';
        run.endedAt = run.endedAt || nowIso();
        emit(st, 'stderr', { text: 'server restarted' });
        setStatus(st, 'error');
      }
    } catch (e) { console.error('load run', f, e.message); }
  }
}

// ---------- activity detection ----------
function detectSkill(st, raw) {
  if (!raw) return;
  const known = skillNames();
  let name = String(raw).trim().replace(/^\//, '');
  name = name.split(/[:\s/]/)[0];
  if (!known.has(name) || st.run.activeSkills.includes(name)) return;
  st.run.activeSkills.push(name);
  emit(st, 'activity', { skill: name });
  broadcastGlobal({ type: 'activity', runId: st.run.id, skill: name });
  runChanged(st);
}
function scanText(st, text, re) {
  if (typeof text !== 'string') return;
  for (const m of text.matchAll(re)) detectSkill(st, m[1]);
}
const RE_SLASH = /(?:^|[^\w-])\/(trader-[a-z0-9]+)/g;
const RE_PATH = /(trader-[a-z0-9]+)[\\/]/g;

// ---------- agent runner ----------
const trunc = (s, n) => (s.length > n ? s.slice(0, n) + '…[truncated]' : s);
function truncInput(input) {
  const s = JSON.stringify(input ?? null);
  return s.length > 2048 ? trunc(s, 2048) : input;
}
function blockText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(c => (typeof c === 'string' ? c : c?.type === 'text' ? c.text : c?.type ? `[${c.type}]` : '')).join('\n');
  return content == null ? '' : JSON.stringify(content);
}

function buildArgs(st, resume) {
  const allowed = ['Bash(python3:*)', 'Bash(python:*)', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'Skill', ...(config.mcpAllow || [])];
  if (st.run.kind === 'orchestrate') allowed.push('Agent');
  const args = ['-p', '--output-format', 'stream-json', '--verbose',
    '--append-system-prompt-file', BRAIN_PATH,
    '--permission-mode', 'acceptEdits',
    '--allowedTools', ...allowed];
  const disallow = config.disallow || [];
  if (disallow.length) args.push('--disallowedTools', ...disallow);
  // Lean mode: skip user-level plugins/settings/MCP (cuts ~70k tokens of setup per run);
  // the desk's MCP servers come from dashboard/mcp.json instead.
  if (config.lean !== false) args.push('--setting-sources', 'project,local', '--strict-mcp-config', '--mcp-config', MCP_PATH);
  if (config.model) args.push('--model', String(config.model));
  if (resume) args.push('--resume', resume);
  return args;
}

const runningCount = () => [...runs.values()].filter(s => s.proc && s.run.engine !== 'hermes').length;
const hermesRunning = () => [...runs.values()].find(s => s.run.engine === 'hermes' && (s.proc || s.run.status === 'queued' || s.run.status === 'running')) || null;
function pump() {
  while (queue.length && runningCount() < (Number(config.maxConcurrent) || 4)) {
    const job = queue.shift();
    const st = runs.get(job.id);
    if (!st || st.run.status !== 'queued') continue;
    startProcess(st, job);
  }
}
function enqueue(st, prompt, resume) {
  // Hermes (local) runs bypass the Claude concurrency queue; overlap is prevented by callers (409).
  if (st.run.engine === 'hermes') return startProcess(st, { id: st.run.id, prompt, resume });
  queue.push({ id: st.run.id, prompt, resume });
  pump();
}

function addTokens(a, b) {
  if (!b) return a || null;
  const out = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, ...(a || {}) };
  for (const k of ['input', 'output', 'cacheRead', 'cacheWrite', 'total']) out[k] = (Number(out[k]) || 0) + (Number(b[k]) || 0);
  return out;
}
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);
function claudeUsageTokens(u) {
  if (!u || typeof u !== 'object') return null;
  const t = { input: num(u.input_tokens), output: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens) };
  t.total = t.input + t.output + t.cacheRead + t.cacheWrite;
  return t;
}
function hermesTokens(t) {
  if (!t || typeof t !== 'object') return null;
  const o = { input: num(t.input ?? t.input_tokens ?? t.prompt_tokens), output: num(t.output ?? t.output_tokens ?? t.completion_tokens),
    cacheRead: num(t.cache_read ?? t.cacheRead), cacheWrite: num(t.cache_write ?? t.cacheWrite) };
  o.total = num(t.total ?? t.total_tokens) || (o.input + o.output + o.cacheRead + o.cacheWrite);
  return o;
}

function hermesArgs(st, job) {
  const tb = config.tradingbot || DEFAULT_TRADINGBOT;
  const args = ['chat'];
  if (job.resume) args.push('--resume', job.resume);
  args.push('-q', job.prompt, '--quiet', '--format', 'stream-json', '-t', String(tb.toolsets || 'terminal,skills,web'), '--provider', String(st.run.provider || tb.provider), '-m', String(st.run.model || tb.model));
  return args;
}

function startProcess(st, job) {
  st.stopping = false; st.gotResult = false; st.resultError = false; st.plainText = []; st.textBuf = '';
  const isHermes = st.run.engine === 'hermes';
  let cmd, args, shell = false;
  if (isHermes) {
    cmd = resolveHermes();
    if (!cmd) {
      emit(st, 'stderr', { text: 'Hermes not installed: expected %LOCALAPPDATA%\\hermes\\bin\\hermes.exe or config.tradingbot.hermesBin' });
      setStatus(st, 'error', { endedAt: nowIso() });
      tradingbotChanged();
      return;
    }
    if (job.prompt.length > 30000) {
      emit(st, 'stderr', { text: `prompt too long for the Windows command line (${job.prompt.length} chars, max 30000)` });
      setStatus(st, 'error', { endedAt: nowIso() });
      tradingbotChanged();
      return;
    }
    args = hermesArgs(st, job);
  } else {
    cmd = CLAUDE.cmd; args = [...CLAUDE.pre, ...buildArgs(st, job.resume)]; shell = CLAUDE.shell;
  }
  let proc;
  try {
    proc = spawn(cmd, args, { cwd: ROOT, env: childEnv, shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (e) {
    emit(st, 'stderr', { text: 'spawn failed: ' + e.message });
    setStatus(st, 'error', { endedAt: nowIso() });
    if (isHermes) tradingbotChanged();
    return pump();
  }
  st.proc = proc;
  st.run.endedAt = null;
  setStatus(st, 'running');
  if (isHermes) tradingbotChanged();
  if (st.run.kind === 'skill' && !job.resume) detectSkill(st, st.run.skill);

  proc.stdin.on('error', () => {});
  if (isHermes) proc.stdin.end(); else proc.stdin.end(job.prompt);

  const rl = readline.createInterface({ input: proc.stdout });
  rl.on('line', line => {
    line = line.trim();
    if (!line) return;
    let msg;
    try { msg = JSON.parse(line); } catch { msg = undefined; }
    if (!msg || typeof msg !== 'object') {
      if (isHermes) { flushHermesText(st); st.plainText.push(line); emit(st, 'text', { text: trunc(line, 4096) }); scanText(st, line, RE_PATH); }
      else emit(st, 'stderr', { text: trunc(line, 4096) });
      return;
    }
    if (isHermes) handleHermesMessage(st, msg); else handleMessage(st, msg);
  });
  let errBuf = '';
  proc.stderr.on('data', d => {
    errBuf += d.toString();
    const parts = errBuf.split(/\r?\n/);
    errBuf = parts.pop();
    for (const p of parts) if (p.trim()) emit(st, 'stderr', { text: trunc(p, 4096) });
  });
  proc.on('error', e => emit(st, 'stderr', { text: 'process error: ' + e.message }));
  proc.on('close', code => {
    if (isHermes) flushHermesText(st);
    if (errBuf.trim()) emit(st, 'stderr', { text: trunc(errBuf, 4096) });
    st.proc = null;
    const endedAt = nowIso();
    if (isHermes && !st.gotResult && code === 0 && st.plainText.length) {
      // Hermes printed plain text instead of stream-json: treat as a successful run.
      st.gotResult = true;
      st.run.result = st.plainText.join('\n');
      st.run.costUsd = 0;
      emit(st, 'result', { text: st.run.result, costUsd: 0, durationMs: null, sessionId: st.run.sessionId, isError: false, tokens: null });
    }
    if (st.stopping) setStatus(st, 'stopped', { endedAt });
    else if (st.gotResult && !st.resultError) setStatus(st, 'done', { endedAt });
    else {
      if (!st.gotResult) emit(st, 'stderr', { text: `${isHermes ? 'hermes' : 'claude'} exited with code ${code} without a result` });
      setStatus(st, 'error', { endedAt });
    }
    if (isHermes) tradingbotChanged();
    pump();
  });
}

// ---- Hermes stream-json -> dashboard events (field names inside events are undocumented: parse defensively) ----
const firstStr = (...vals) => { for (const v of vals) { if (typeof v === 'string') return v; } return null; };
function flushHermesText(st) {
  if (st.textTimer) { clearTimeout(st.textTimer); st.textTimer = null; }
  if (!st.textBuf) return;
  const text = st.textBuf; st.textBuf = '';
  emit(st, 'text', { text });
  scanText(st, text, RE_SLASH); scanText(st, text, RE_PATH);
}
function hermesToolInput(msg) {
  const raw = msg.input ?? msg.args ?? msg.arguments ?? msg.parameters ?? msg.tool_input ?? msg.function?.arguments ?? msg.tool?.input ?? null;
  if (typeof raw === 'string') { try { return JSON.parse(raw); } catch { return raw; } }
  return raw;
}
function handleHermesMessage(st, msg) {
  const sid = msg.session_id ?? msg.sessionId;
  if (typeof sid === 'string' && sid && st.run.sessionId !== sid) { st.run.sessionId = sid; runChanged(st); }
  const type = msg.type ?? msg.event;
  if (type !== 'text') flushHermesText(st);
  switch (type) {
    case 'system': break; // init / session info
    case 'text': {
      const text = firstStr(msg.text, msg.content, msg.delta, msg.message?.content, msg.data?.text, typeof msg.message === 'string' ? msg.message : null);
      if (text == null) { emit(st, 'text', { text: '[hermes text] ' + trunc(JSON.stringify(msg), 1024) }); break; }
      // Coalesce streamed fragments; flush on the next non-text event, on close, or after 1s.
      st.textBuf += text;
      if (!st.textTimer) st.textTimer = setTimeout(() => { st.textTimer = null; flushHermesText(st); }, 1000);
      break;
    }
    case 'tool_use': case 'tool_call': {
      const name = firstStr(msg.name, msg.tool_name, msg.function?.name, msg.tool?.name, msg.tool) || 'tool';
      const input = hermesToolInput(msg);
      emit(st, 'tool', { name, input: input == null ? { raw: trunc(JSON.stringify(msg), 2048) } : truncInput(input) });
      scanText(st, typeof input === 'string' ? input : JSON.stringify(input ?? ''), RE_PATH);
      break;
    }
    case 'tool_result': {
      const out = msg.output ?? msg.result ?? msg.content ?? msg.text ?? msg.stdout ?? msg.data;
      const text = out == null ? trunc(JSON.stringify(msg), 4096) : trunc(blockText(out), 4096);
      const isError = !!(msg.is_error ?? msg.isError ?? msg.error) || (typeof msg.exit_code === 'number' && msg.exit_code !== 0);
      emit(st, 'tool_result', { text, isError });
      break;
    }
    case 'result': {
      st.gotResult = true;
      const exit = typeof msg.exit_code === 'number' ? msg.exit_code : 0;
      st.resultError = exit !== 0 || !!msg.is_error;
      const text = firstStr(msg.text, msg.result, msg.output) ?? (st.plainText.length ? st.plainText.join('\n') : null);
      const tokens = hermesTokens(msg.tokens ?? msg.usage);
      st.run.result = text;
      st.run.costUsd = 0;
      st.run.tokens = addTokens(st.run.tokens, tokens);
      st.run.durationMs = typeof msg.duration_ms === 'number' ? (st.run.durationMs || 0) + msg.duration_ms : st.run.durationMs;
      emit(st, 'result', { text, costUsd: 0, durationMs: msg.duration_ms ?? null, sessionId: sid ?? st.run.sessionId, isError: st.resultError, tokens, exitCode: exit });
      runChanged(st);
      break;
    }
    case 'error': {
      emit(st, 'stderr', { text: trunc(firstStr(msg.message, msg.error, msg.text) ?? JSON.stringify(msg), 4096) });
      break;
    }
    default:
      emit(st, 'text', { text: `[hermes ${type ?? 'event'}] ` + trunc(JSON.stringify(msg), 1024) });
  }
}


function handleMessage(st, msg) {
  if (msg.session_id && st.run.sessionId !== msg.session_id) { st.run.sessionId = msg.session_id; runChanged(st); }
  switch (msg.type) {
    case 'assistant': {
      for (const b of msg.message?.content || []) {
        if (b.type === 'text' && b.text) {
          emit(st, 'text', { text: b.text });
          scanText(st, b.text, RE_SLASH);
        } else if (b.type === 'tool_use') {
          emit(st, 'tool', { name: b.name, input: truncInput(b.input) });
          if (b.name === 'Skill') detectSkill(st, b.input?.skill ?? b.input?.command ?? b.input?.name);
          if (b.name === 'Bash') scanText(st, b.input?.command, RE_PATH);
        }
      }
      break;
    }
    case 'user': {
      const content = msg.message?.content;
      if (Array.isArray(content)) {
        for (const b of content) {
          if (b.type === 'tool_result') emit(st, 'tool_result', { text: trunc(blockText(b.content), 4096), isError: !!b.is_error });
        }
      }
      break;
    }
    case 'result': {
      st.gotResult = true;
      st.resultError = !!msg.is_error;
      const text = typeof msg.result === 'string' ? msg.result : (msg.errors ? blockText(msg.errors) : null);
      st.run.result = text;
      st.run.costUsd = typeof msg.total_cost_usd === 'number' ? (st.run.costUsd || 0) + msg.total_cost_usd : st.run.costUsd;
      st.run.durationMs = typeof msg.duration_ms === 'number' ? (st.run.durationMs || 0) + msg.duration_ms : st.run.durationMs;
      const tokens = claudeUsageTokens(msg.usage);
      st.run.tokens = addTokens(st.run.tokens, tokens);
      emit(st, 'result', { text, costUsd: msg.total_cost_usd ?? null, durationMs: msg.duration_ms ?? null, sessionId: msg.session_id ?? st.run.sessionId, isError: !!msg.is_error, tokens });
      runChanged(st);
      break;
    }
    default: break; // system init etc. (session_id captured above)
  }
}

function killTree(proc) {
  if (!proc || proc.exitCode !== null) return;
  if (IS_WIN) execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => {});
  else { try { proc.kill('SIGTERM'); } catch {} setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 3000).unref(); }
}

// ---------- prompt composition ----------
function todayNY() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
const snippet = (s, n = 60) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const bad = msg => new HttpError(400, msg);

function composeRun(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('body must be a JSON object');
  const { kind } = body;
  const prompt = body.prompt == null ? '' : body.prompt;
  if (typeof prompt !== 'string') throw bad('prompt must be a string');
  const base = { skill: null, routine: null, variation: null };
  switch (kind) {
    case 'skill': {
      if (typeof body.skill !== 'string' || !skillNames().has(body.skill)) throw bad(`unknown skill: ${body.skill}`);
      const p = prompt.trim();
      return { ...base, kind, skill: body.skill, title: `/${body.skill}${p ? ' ' + snippet(p, 40) : ''}`, prompt: `/${body.skill}${p ? ' ' + p : ''}` };
    }
    case 'routine': {
      const data = loadRoutines();
      const r = (data.routines || []).find(x => x.id === body.routine);
      if (!r) throw bad(`unknown routine: ${body.routine}`);
      const variation = body.variation == null || body.variation === '' ? 'standard' : body.variation;
      if (typeof variation !== 'string' || !Object.hasOwn(r.variations || {}, variation)) throw bad(`unknown variation: ${variation}`);
      const inputs = body.inputs == null ? {} : body.inputs;
      if (typeof inputs !== 'object' || Array.isArray(inputs)) throw bad('inputs must be an object');
      const date = todayNY();
      const text = r.variations[variation].replace(/\{\{\s*([\w-]+)\s*\}\}/g, (_, k) => {
        if (k === 'date') return date;
        const v = inputs[k];
        const s = v == null ? '' : String(v).trim();
        return s || '(not provided)';
      });
      return { ...base, kind, routine: r.id, variation, title: `${r.title} · ${variation}`, prompt: text + '\n\nGuardrail: ' + (data.guardrail || '') };
    }
    case 'orchestrate': {
      if (!prompt.trim()) throw bad('prompt is required');
      return { ...base, kind, title: 'Orchestrate: ' + snippet(prompt, 50), prompt: 'Orchestrate this goal as master brain using the trader skills and parallel sub-agents: ' + prompt };
    }
    case 'free': {
      if (!prompt.trim()) throw bad('prompt is required');
      return { ...base, kind, title: snippet(prompt), prompt };
    }
    default: throw bad(`unknown kind: ${kind}`);
  }
}

const RUN_SOURCES = new Set(['user', 'tradingbot']);
const nyDate = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
function escalationsToday() {
  const today = todayNY();
  let n = 0;
  for (const { run } of runs.values()) if (run.source === 'tradingbot' && run.engine === 'claude' && run.createdAt && nyDate(run.createdAt) === today) n++;
  return n;
}
function registerRun(run) {
  const st = { run, events: [], subs: new Set(), proc: null, stopping: false, gotResult: false, resultError: false };
  runs.set(run.id, st);
  emit(st, 'status', { status: 'queued' });
  runChanged(st);
  return st;
}

async function createRun(body) {
  if (body && typeof body === 'object' && body.kind === 'tradingbot') return createTradingbotRun({ source: 'user', prompt: body.prompt });
  const c = composeRun(body);
  const source = body.source == null || body.source === '' ? 'user' : body.source;
  if (!RUN_SOURCES.has(source)) throw bad(`unknown source: ${source}`);
  if (source === 'tradingbot') {
    const limit = Number(config.tradingbot?.escalationDailyLimit ?? DEFAULT_TRADINGBOT.escalationDailyLimit);
    const used = escalationsToday();
    if (used >= limit) throw new HttpError(429, `TradingBot escalation daily limit reached (${used}/${limit} today, America/New_York). Try again tomorrow or raise tradingbot.escalationDailyLimit in dashboard/config.json.`);
  }
  const run = { id: newId(), kind: c.kind, skill: c.skill, routine: c.routine, variation: c.variation, title: (source === 'tradingbot' ? 'TradingBot asks: ' : '') + c.title, prompt: c.prompt,
    engine: 'claude', source, status: 'queued', sessionId: null, createdAt: nowIso(), endedAt: null, costUsd: null, durationMs: null, tokens: null, activeSkills: [], result: null };
  const st = registerRun(run);
  if (source === 'tradingbot') tradingbotChanged();
  enqueue(st, run.prompt, null);
  return run;
}

let tbStarting = false;
/** Starts a Hermes TradingBot cycle. opts: {source, prompt?(test override), mode?} */
async function createTradingbotRun({ source = 'user', prompt, mode } = {}) {
  if (prompt != null && typeof prompt !== 'string') throw bad('prompt must be a string');
  if (tbStarting || hermesRunning()) throw new HttpError(409, 'a TradingBot cycle is already running');
  if (!resolveHermes()) throw new HttpError(503, 'Hermes is not installed (expected %LOCALAPPDATA%\\hermes\\bin\\hermes.exe, or set tradingbot.hermesBin in dashboard/config.json)');
  tbStarting = true;
  try {
    let text = typeof prompt === 'string' ? prompt.trim() : '';
    const override = !!text;
    if (!override) {
      let persona;
      try { persona = fs.readFileSync(TRADINGBOT_MD, 'utf8'); }
      catch { throw new HttpError(503, 'dashboard/tradingbot.md is missing — the TradingBot persona/procedure has not been written yet'); }
      const [status, market] = await Promise.all([runPaper(['status']), getMarket(true)]);
      if (!mode) mode = marketMode(market);
      const ctx = {
        now: nowIso(), dateNY: todayNY(), mode,
        note: MODE_NOTE[mode] || '',
        status: status.json ?? { error: status.error || 'paper.py status failed', exists: paperAccountExists() },
        market: market ?? { error: 'market status unavailable' },
        escalations: { today: escalationsToday(), limit: Number(config.tradingbot?.escalationDailyLimit ?? 5) },
      };
      text = persona + '\n\nCycle context:\n' + JSON.stringify(ctx, null, 2);
    }
    const tb = config.tradingbot || DEFAULT_TRADINGBOT;
    const run = { id: newId(), kind: 'tradingbot', skill: null, routine: null, variation: null,
      title: override ? 'TradingBot: ' + snippet(text, 50) : `TradingBot cycle${mode ? ' · ' + mode : ''}`, prompt: text,
      engine: 'hermes', source: source === 'scheduler' ? 'scheduler' : 'user', model: String(tb.model), provider: String(tb.provider),
      status: 'queued', sessionId: null, createdAt: nowIso(), endedAt: null, costUsd: 0, durationMs: null, tokens: null, activeSkills: [], result: null };
    const st = registerRun(run);
    tbState.lastCycle = run.createdAt;
    enqueue(st, text, null);
    return run;
  } finally { tbStarting = false; }
}

function replyRun(st, body) {
  const message = body && typeof body.message === 'string' ? body.message.trim() : '';
  if (!message) throw bad('message is required');
  if (st.run.status === 'running' || st.run.status === 'queued') throw new HttpError(409, 'run is still active');
  if (!st.run.sessionId) throw bad('run has no session to resume');
  if (st.run.engine === 'hermes') {
    if (tbStarting || hermesRunning()) throw new HttpError(409, 'a TradingBot cycle is already running');
    if (!resolveHermes()) throw new HttpError(503, 'Hermes is not installed');
  }
  emit(st, 'user', { text: message });
  st.run.endedAt = null;
  setStatus(st, 'queued');
  enqueue(st, message, st.run.sessionId);
  return st.run;
}

function stopRun(st) {
  if (st.run.status === 'queued') {
    const i = queue.findIndex(j => j.id === st.run.id);
    if (i >= 0) queue.splice(i, 1);
    setStatus(st, 'stopped', { endedAt: nowIso() });
  } else if (st.run.status === 'running' && st.proc) {
    st.stopping = true;
    killTree(st.proc);
  }
  return st.run;
}


// ---------- market cache ----------
let marketCache = { at: 0, value: null };
async function getMarket(fresh = false) {
  if (!fresh && marketCache.value && Date.now() - marketCache.at < 60_000) return marketCache.value;
  const r = await runPaper(['market'], 30000);
  if (r.json && typeof r.json === 'object') marketCache = { at: Date.now(), value: r.json };
  return r.json || marketCache.value || null;
}
const isRegular = m => !!m && (m.session ? m.session === 'regular' : m.us_open === true);
// pre-market / after-hours on a market day: stocks (extended-hours) + crypto
const isExtended = m => !!m && !isRegular(m) && (m.extended_open === true || ((m.session === 'pre' || m.session === 'post') && m.extended_open !== false));
const marketMode = m => isRegular(m) ? 'full' : isExtended(m) ? 'extended' : 'crypto-only';
const MODE_NOTE = {
  full: 'US regular session is open.',
  extended: 'US extended session (pre-market/after-hours): stocks/ETFs may trade as SWING (pre-market also allows day) at extended-hours prices with 0.25% slippage; options are closed; crypto open. Liquidity is thin — prefer SPY/QQQ/large caps and smaller size.',
  'crypto-only': 'US market is closed (overnight/weekend/holiday): crypto only this cycle (stocks/options will be rejected by the broker).',
};

// ---------- paper desk ----------
function readJsonl(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const l of raw.split('\n')) { if (!l.trim()) continue; try { out.push(JSON.parse(l)); } catch {} }
  return out;
}
function downsample(arr, max) {
  if (arr.length <= max) return arr;
  const out = [];
  const step = (arr.length - 1) / (max - 1);
  for (let i = 0; i < max; i++) out.push(arr[Math.round(i * step)]);
  return out;
}
async function paperSnapshot() {
  if (!fs.existsSync(PAPER_PY)) return { exists: false, error: 'paper.py not installed (.claude/skills/trader-paper/paper.py)' };
  if (!paperAccountExists()) return { exists: false, market: await getMarket() };
  const [status, market] = await Promise.all([runPaper(['status']), getMarket()]);
  return {
    exists: true,
    status: status.json ?? null,
    ...(status.json ? {} : { statusError: status.error || 'paper.py status failed' }),
    trades: readJsonl(path.join(PAPER_DIR, 'trades.jsonl')).slice(-200),
    equity: downsample(readJsonl(path.join(PAPER_DIR, 'equity.jsonl')), 1000),
    market,
  };
}
async function paperInit(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('body must be a JSON object');
  if (!fs.existsSync(PAPER_PY)) throw new HttpError(503, 'paper.py not installed (.claude/skills/trader-paper/paper.py)');
  const balance = body.balance == null || body.balance === '' ? 500 : Number(body.balance);
  if (!Number.isFinite(balance) || balance < 1 || balance > 10_000_000) throw bad('balance must be a number between 1 and 10,000,000');
  const exists = paperAccountExists();
  if (exists && body.confirm !== 'RESET') throw new HttpError(409, 'an account already exists — send confirm:"RESET" to archive it and start over');
  const r = await runPaper(['init', '--balance', String(balance), ...(exists ? ['--force'] : [])]);
  if (r.code !== 0) throw new HttpError(r.code === 2 ? 400 : 500, (r.json && (r.json.error || r.json.message)) || r.error || 'paper.py init failed');
  broadcastGlobal({ type: 'paper' });
  return { ok: true, reset: exists, result: r.json };
}

// ---------- monitor loop (no LLM) ----------
let monBusy = false;
async function monitorTick() {
  if (monBusy || !paperAccountExists() || !fs.existsSync(PAPER_PY)) return;
  monBusy = true;
  try {
    const r = await runPaper(['monitor'], 120000);
    const actions = Array.isArray(r.json?.actions) ? r.json.actions : [];
    const errors = Array.isArray(r.json?.errors) ? r.json.errors : [];
    const failed = r.code !== 0;
    if (actions.length || errors.length || failed) {
      const line = JSON.stringify({ t: nowIso(), code: r.code, actions, ...(errors.length ? { errors } : {}), ...(failed ? { error: r.error || r.json?.error || trunc(r.stderr.trim(), 2000) } : {}) });
      try { fs.appendFileSync(path.join(PAPER_DIR, 'monitor.log'), line + '\n'); } catch (e) { console.error('monitor.log', e.message); }
    }
    if (actions.length) broadcastGlobal({ type: 'paper', actions });
  } catch (e) { console.error('monitor', e.message); }
  finally { monBusy = false; }
}
let monTimer = null;
function scheduleMonitor() {
  const secs = Math.min(3600, Math.max(10, Number(config.tradingbot?.monitorSeconds) || 60));
  monTimer = setTimeout(async () => { await monitorTick(); scheduleMonitor(); }, secs * 1000);
}

// ---------- tradingbot state + scheduler ----------
const tbState = { lastCycle: null, nextCycle: null, mode: null, note: null };
function lastTradingbotRun() {
  let best = null;
  for (const { run } of runs.values()) if (run.kind === 'tradingbot' && (!best || run.createdAt > best.createdAt)) best = run;
  return best;
}
function tradingbotSnapshot() {
  const tb = config.tradingbot || DEFAULT_TRADINGBOT;
  const cur = hermesRunning();
  const last = lastTradingbotRun();
  return { enabled: !!tb.enabled, model: tb.model, provider: tb.provider, cycleMinutes: tb.cycleMinutes, cryptoCycleMinutes: tb.cryptoCycleMinutes,
    monitorSeconds: tb.monitorSeconds, running: !!cur || tbStarting, runId: cur ? cur.run.id : null,
    lastCycle: last ? last.createdAt : tbState.lastCycle, lastCycleRunId: last ? last.id : null, lastCycleStatus: last ? last.status : null,
    nextCycle: tb.enabled ? tbState.nextCycle : null, mode: tbState.mode, note: tbState.note,
    escalationsToday: escalationsToday(), escalationDailyLimit: Number(tb.escalationDailyLimit) };
}
let lastTbBroadcast = '';
function tradingbotChanged(force = true) {
  const state = tradingbotSnapshot();
  const s = JSON.stringify(state);
  if (!force && s === lastTbBroadcast) return;
  lastTbBroadcast = s;
  broadcastGlobal({ type: 'tradingbot', state });
}
let schedBusy = false;
async function schedulerTick() {
  const tb = config.tradingbot || DEFAULT_TRADINGBOT;
  if (!tb.enabled) { tbState.nextCycle = null; tradingbotChanged(false); return; }
  if (schedBusy) return;
  schedBusy = true;
  try {
    const market = await getMarket();
    tbState.mode = marketMode(market);
    const minutes = { full: tb.cycleMinutes, extended: tb.extendedCycleMinutes ?? 30, 'crypto-only': tb.cryptoCycleMinutes }[tbState.mode];
    const intervalMin = Math.max(5, Number(minutes) || 15);
    const last = lastTradingbotRun();
    const lastT = last ? Date.parse(last.createdAt) : 0;
    const next = lastT ? lastT + intervalMin * 60_000 : Date.now();
    tbState.nextCycle = new Date(Math.max(next, Date.now())).toISOString();
    if (hermesRunning() || tbStarting || Date.now() < next) { tbState.note = null; return; }
    if (!paperAccountExists()) { tbState.note = 'no paper account — initialise one on the Paper Desk'; return; }
    if (!resolveHermes()) { tbState.note = 'Hermes not installed'; return; }
    if (!fs.existsSync(TRADINGBOT_MD)) { tbState.note = 'dashboard/tradingbot.md missing'; return; }
    tbState.note = null;
    await createTradingbotRun({ source: 'scheduler', mode: tbState.mode });
  } catch (e) {
    tbState.note = 'scheduler: ' + e.message;
  } finally {
    schedBusy = false;
    tradingbotChanged(false);
  }
}
let schedTimer = null;

async function tradingbotInfo() {
  const bin = resolveHermes();
  const [version, ollama] = await Promise.all([hermesVersion(bin), ollamaStatus()]);
  const snap = tradingbotSnapshot();
  return { ...snap, hermes: { installed: !!bin, version, path: bin }, ollama: { ...ollama, modelInstalled: ollama.models.some(m => m === snap.model || m === snap.model + ':latest') } };
}
async function updateTradingbot(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('body must be a JSON object');
  const patch = {};
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') throw bad('enabled must be a boolean');
    patch.enabled = body.enabled;
  }
  if (body.model !== undefined) {
    if (typeof body.model !== 'string') throw bad('model must be a string');
    const model = body.model.trim();
    const { models } = await ollamaStatus();
    if (!models.includes(model) && !/^[\w.:/-]{1,80}$/.test(model)) throw bad('model must be an installed Ollama model name (letters, digits, . : / - _; max 80 chars)');
    patch.model = model;
  }
  if (body.cycleMinutes !== undefined) {
    const n = Number(body.cycleMinutes);
    if (typeof body.cycleMinutes === 'boolean' || !Number.isInteger(n) || n < 5 || n > 240) throw bad('cycleMinutes must be an integer between 5 and 240');
    patch.cycleMinutes = n;
  }
  if (!Object.keys(patch).length) throw bad('nothing to update (enabled, model, cycleMinutes)');
  config.tradingbot = { ...DEFAULT_TRADINGBOT, ...(config.tradingbot || {}), ...patch };
  writeConfig(config);
  tradingbotChanged();
  if (patch.enabled) setTimeout(() => schedulerTick(), 1000).unref?.();
  return tradingbotInfo();
}

// ---------- usage ----------
const ZERO_TOK = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });
function computeUsage() {
  const bucket = () => ({ claude: { costUsd: 0, tokens: ZERO_TOK(), runs: 0 }, hermes: { tokens: ZERO_TOK(), runs: 0, costUsd: 0 } });
  const all = bucket(); const today = bucket();
  const byDay = new Map(); const byKind = new Map();
  const todayStr = todayNY();
  const round = x => Math.round(x * 1e6) / 1e6;
  for (const { run } of runs.values()) {
    const engine = run.engine === 'hermes' ? 'hermes' : 'claude';
    const cost = engine === 'claude' && typeof run.costUsd === 'number' ? run.costUsd : 0;
    const tok = run.tokens && typeof run.tokens === 'object' ? run.tokens : null;
    const day = run.createdAt ? nyDate(run.createdAt) : 'unknown';
    for (const b of day === todayStr ? [all, today] : [all]) {
      const e = b[engine];
      e.runs++; e.costUsd += cost;
      if (tok) for (const k of Object.keys(e.tokens)) e.tokens[k] += Number(tok[k]) || 0;
    }
    const d = byDay.get(day) || { date: day, claudeCostUsd: 0, claudeTokens: 0, hermesTokens: 0, runs: 0 };
    d.runs++;
    if (engine === 'claude') { d.claudeCostUsd += cost; d.claudeTokens += Number(tok?.total) || 0; } else d.hermesTokens += Number(tok?.total) || 0;
    byDay.set(day, d);
    const key = `${run.kind}|${engine}`;
    const k = byKind.get(key) || { kind: run.kind, engine, runs: 0, costUsd: 0, tokens: 0 };
    k.runs++; k.costUsd += cost; k.tokens += Number(tok?.total) || 0;
    byKind.set(key, k);
  }
  for (const b of [all, today]) { b.claude.costUsd = round(b.claude.costUsd); b.hermes.costUsd = 0; }
  return {
    claude: all.claude, hermes: all.hermes, today: { claude: today.claude, hermes: today.hermes },
    byDay: [...byDay.values()].map(d => ({ ...d, claudeCostUsd: round(d.claudeCostUsd) })).sort((a, b) => a.date.localeCompare(b.date)),
    byKind: [...byKind.values()].map(k => ({ ...k, costUsd: round(k.costUsd) })).sort((a, b) => b.runs - a.runs),
  };
}

// ---------- trader/ listing ----------
async function listTrader() {
  if (!fs.existsSync(TRADER_DIR)) return { exists: false, files: [] };
  const files = [];
  async function walk(dir) {
    let ents = [];
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { await walk(full); continue; }
      if (!e.isFile()) continue;
      let stat;
      try { stat = await fsp.stat(full); } catch { continue; }
      const rel = path.relative(TRADER_DIR, full).split(path.sep).join('/');
      const item = { path: rel, size: stat.size, mtime: stat.mtime.toISOString() };
      const ext = path.extname(e.name).toLowerCase();
      try {
        if (ext === '.json' && stat.size <= 512 * 1024) {
          const raw = await fsp.readFile(full, 'utf8');
          try { item.json = JSON.parse(raw); } catch { item.text = raw.slice(0, 64 * 1024); item.parseError = true; }
        } else if ((ext === '.md' || ext === '.txt') && stat.size <= 64 * 1024) {
          item.text = await fsp.readFile(full, 'utf8');
        }
      } catch {}
      files.push(item);
    }
  }
  await walk(TRADER_DIR);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { exists: true, files };
}

// ---------- HTTP helpers ----------
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const len = Number(req.headers['content-length'] || 0);
    if (len > MAX_BODY) { reject(new HttpError(413, 'body too large (max 64KB)')); req.resume(); return; }
    const chunks = []; let size = 0; let failed = false;
    req.on('data', c => {
      if (failed) return;
      size += c.length;
      if (size > MAX_BODY) { failed = true; reject(new HttpError(413, 'body too large (max 64KB)')); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (failed) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(bad('invalid JSON: ' + e.message)); }
    });
    req.on('error', reject);
  });
}
function openSse(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write(': connected\n\n');
  const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
  req.on('close', () => clearInterval(hb));
  res.on('close', () => clearInterval(hb));
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.ico': 'image/x-icon', '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json' };
const PLACEHOLDER = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>OpenTraderDaily</title>
<style>body{font:15px system-ui,sans-serif;background:#0f1115;color:#e6e6e6;display:grid;place-items:center;min-height:100vh;margin:0}main{max-width:520px;padding:24px}code{color:#8fd}</style></head>
<body><main><h1>OpenTraderDaily dashboard</h1><p>The server is running, but <code>dashboard/public/index.html</code> doesn't exist yet.</p><p>API: <code>/api/health</code>, <code>/api/skills</code>, <code>/api/routines</code>, <code>/api/runs</code>, <code>/api/trader</code>.</p>
<p><small>Not financial advice · Paper by default · Orders need your yes in Claude Code</small></p></main></body></html>`;

async function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return sendJson(res, 400, { error: 'bad path' }); }
  if (rel.includes('\0')) return sendJson(res, 400, { error: 'bad path' });
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.resolve(PUBLIC, '.' + path.posix.normalize('/' + rel.replace(/\\/g, '/')));
  if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) return sendJson(res, 403, { error: 'forbidden' });
  try {
    const stat = await fsp.stat(file);
    if (!stat.isFile()) throw new Error('not file');
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  } catch {
    if (file === path.join(PUBLIC, 'index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(PLACEHOLDER);
    }
    sendJson(res, 404, { error: 'not found' });
  }
}

// ---------- router ----------
async function handle(req, res) {
  const origin = req.headers.origin;
  if (origin && !ALLOWED_ORIGINS.has(origin)) return sendJson(res, 403, { error: 'forbidden origin' });
  const host = req.headers.host;
  if (host && !ALLOWED_HOSTS.has(host.toLowerCase())) return sendJson(res, 403, { error: 'forbidden host' });

  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const p = url.pathname;
  const m = req.method;

  if (!p.startsWith('/api/')) {
    if (m !== 'GET' && m !== 'HEAD') return sendJson(res, 405, { error: 'method not allowed' });
    return serveStatic(req, res, p);
  }

  if (m === 'GET' && p === '/api/health') return sendJson(res, 200, { ok: true, claude: claudeVersion });
  if (m === 'GET' && p === '/api/skills') { skillsCache = loadSkills(); return sendJson(res, 200, skillsCache); }
  if (m === 'GET' && p === '/api/routines') return sendJson(res, 200, loadRoutines());
  if (m === 'GET' && p === '/api/trader') return sendJson(res, 200, await listTrader());
  if (m === 'GET' && p === '/api/runs') {
    const list = [...runs.values()].map(s => s.run).sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)).slice(0, 100);
    return sendJson(res, 200, list);
  }
  if (m === 'POST' && p === '/api/runs') return sendJson(res, 200, await createRun(await readBody(req)));
  if (m === 'GET' && p === '/api/paper') return sendJson(res, 200, await paperSnapshot());
  if (m === 'POST' && p === '/api/paper/init') return sendJson(res, 200, await paperInit(await readBody(req)));
  if (m === 'GET' && p === '/api/tradingbot') return sendJson(res, 200, await tradingbotInfo());
  if (m === 'POST' && p === '/api/tradingbot') return sendJson(res, 200, await updateTradingbot(await readBody(req)));
  if (m === 'POST' && p === '/api/tradingbot/cycle') {
    const body = await readBody(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('body must be a JSON object');
    return sendJson(res, 200, await createTradingbotRun({ source: 'user', prompt: body.prompt }));
  }
  if (m === 'GET' && p === '/api/usage') return sendJson(res, 200, computeUsage());
  if (m === 'GET' && p === '/api/events') {
    openSse(req, res);
    globalSubs.add(res);
    const drop = () => globalSubs.delete(res);
    req.on('close', drop); res.on('close', drop);
    return;
  }

  const rm = /^\/api\/runs\/([A-Za-z0-9_]+)(\/(stream|reply|stop))?$/.exec(p);
  if (rm) {
    const st = runs.get(rm[1]);
    if (!st) return sendJson(res, 404, { error: 'run not found' });
    const action = rm[3];
    if (!action && m === 'GET') return sendJson(res, 200, { run: st.run, events: st.events });
    if (action === 'stream' && m === 'GET') {
      openSse(req, res);
      for (const ev of st.events) sseWrite(res, ev);
      if (FINAL.has(st.run.status)) return res.end();
      st.subs.add(res);
      const drop = () => st.subs.delete(res);
      req.on('close', drop); res.on('close', drop);
      return;
    }
    if (action === 'reply' && m === 'POST') return sendJson(res, 200, replyRun(st, await readBody(req)));
    if (action === 'stop' && m === 'POST') return sendJson(res, 200, stopRun(st));
    return sendJson(res, 405, { error: 'method not allowed' });
  }
  return sendJson(res, 404, { error: 'not found' });
}

// ---------- boot ----------
loadPersistedRuns();
const server = http.createServer((req, res) => {
  handle(req, res).catch(e => {
    const code = e instanceof HttpError ? e.code : 500;
    if (code === 500) console.error(e);
    if (!res.headersSent) sendJson(res, code, { error: e.message || 'error' });
    else { try { res.end(); } catch {} }
  });
});
server.requestTimeout = 0; // SSE streams are long-lived
server.listen(PORT, HOST, () => {
  console.log(`OpenTraderDaily dashboard → http://${HOST}:${PORT}  (claude: ${CLAUDE.cmd}${CLAUDE.shell ? ' via shell' : ''})`);
});
server.on('error', e => { console.error('server error:', e.message); process.exit(1); });

// background loops
scheduleMonitor();
schedTimer = setInterval(() => { schedulerTick(); }, 30_000);
setTimeout(() => { schedulerTick(); }, 3000);

function shutdown() {
  clearTimeout(monTimer); clearInterval(schedTimer);
  for (const st of runs.values()) if (st.proc) { st.stopping = true; killTree(st.proc); }
  setTimeout(() => process.exit(0), 500).unref();
  server.close();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
