// OpenTraderDaily dashboard server — HTTP API + Claude Code agent runner.
// Zero dependencies. Node 24, ESM. See CONTRACT.md.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DASH = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DASH, '..');
const PUBLIC = path.join(DASH, 'public');
const RUNS_DIR = process.env.OTD_RUNS_DIR ? path.resolve(process.env.OTD_RUNS_DIR) : path.join(DASH, 'runs');
const SKILLS_DIR = path.join(ROOT, '.claude', 'skills');
const TRADER_DIR = path.join(ROOT, 'trader');
// Test/dev overrides (env): OTD_CONFIG, OTD_RUNS_DIR, OTD_PORT, TRADER_PAPER_DIR (also passed through to paper.py),
// OTD_REPO_DIR (git checkout that dev mode merges into; default = project root), TRADER_MEMORY_DIR (default trader/memory).
const CONFIG_PATH = process.env.OTD_CONFIG ? path.resolve(process.env.OTD_CONFIG) : path.join(DASH, 'config.json');
const ROUTINES_PATH = path.join(DASH, 'routines.json');
const BRAIN_PATH = path.join(DASH, 'master-brain.md');
const MCP_PATH = path.join(DASH, 'mcp.json');
const TRADINGBOT_MD = path.join(DASH, 'tradingbot.md');
const PAPER_PY = path.join(SKILLS_DIR, 'trader-paper', 'paper.py');
const PAPER_DIR = process.env.TRADER_PAPER_DIR ? path.resolve(process.env.TRADER_PAPER_DIR) : path.join(TRADER_DIR, 'paper');
const MEMORY_PY = path.join(SKILLS_DIR, 'trading-memory', 'memory.py');
const STUDY_MD = path.join(DASH, 'study.md');
const RESEARCH_PY = path.join(SKILLS_DIR, 'trading-research', 'research.py');
const MEMORY_DIR = process.env.TRADER_MEMORY_DIR ? path.resolve(process.env.TRADER_MEMORY_DIR) : path.join(TRADER_DIR, 'memory');
const IS_WIN = process.platform === 'win32';
const MAX_BODY = 64 * 1024;
const FINAL = new Set(['done', 'error', 'stopped']);
const NEVER_TRADES = new Set(['tradingbot-study', 'tradingbot-analysis']); // paper.py runs read-only for these
const LOOP_FAIL_LIMIT = 3; // identical failing tool calls before a Hermes run is stopped

// ---------- config ----------
const DEFAULT_TRADINGBOT = { enabled: false, model: 'tradingbot', provider: 'ollama', cycleMinutes: 15, cryptoCycleMinutes: 60, extendedCycleMinutes: 30, monitorSeconds: 60, escalationDailyLimit: 5, hermesBin: null, devToolsets: 'terminal,file,skills,web', cycleTimeoutMinutes: 12, devTimeoutMinutes: 45, studyEnabled: true, studyMinutes: 60, studyIdleGapMinutes: 25 };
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
/** Runs a stdlib Python tool with args (+ --json). Resolves {code, json, stdout, stderr, error}. Never rejects. */
function runPy(script, args, timeoutMs = 60000) {
  return new Promise(resolve => {
    execFile(PYTHON, [script, ...args, '--json'], { cwd: ROOT, env: childEnv, timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, out, errOut) => {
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
/** Runs paper.py with args (+ --json). */
function runPaper(args, timeoutMs = 60000) {
  if (!fs.existsSync(PAPER_PY)) return Promise.resolve({ code: null, json: null, stdout: '', stderr: '', error: 'paper.py not installed (.claude/skills/trader-paper/paper.py)' });
  return runPy(PAPER_PY, args, timeoutMs);
}
/** Runs trading-memory/memory.py with args (+ --json). */
function runMemory(args, timeoutMs = 30000) {
  if (!fs.existsSync(MEMORY_PY)) return Promise.resolve({ code: null, json: null, stdout: '', stderr: '', error: 'memory.py not installed (.claude/skills/trading-memory/memory.py)' });
  return runPy(MEMORY_PY, args, timeoutMs);
}

/** Runs trading-research/research.py with args (+ --json). */
function runResearch(args, timeoutMs = 30000) {
  if (!fs.existsSync(RESEARCH_PY)) return Promise.resolve({ code: null, json: null, stdout: '', stderr: '', error: 'research.py not installed (.claude/skills/trading-research/research.py)' });
  return runPy(RESEARCH_PY, args, timeoutMs);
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
  const toolsets = st.run.kind === 'hermes-dev' ? (tb.devToolsets || DEFAULT_TRADINGBOT.devToolsets) : st.run.kind === 'tradingbot-study' ? 'terminal,skills' : (tb.toolsets || 'terminal,skills,web');
  args.push('-q', job.prompt, '--quiet', '--format', 'stream-json', '-t', String(toolsets), '--provider', String(st.run.provider || tb.provider), '-m', String(st.run.model || tb.model));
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
    if (st.run.kind === 'hermes-dev' && !fs.existsSync(DEV_WT)) {
      emit(st, 'stderr', { text: `dev worktree missing: ${DEV_WT}` });
      setStatus(st, 'error', { endedAt: nowIso() });
      tradingbotChanged();
      return;
    }
  } else {
    cmd = CLAUDE.cmd; args = [...CLAUDE.pre, ...buildArgs(st, job.resume)]; shell = CLAUDE.shell;
  }
  let proc;
  try {
    // dev-mode Hermes works in its own git worktree (branch hermes/dev); everything else in the project root
    const cwd = st.run.kind === 'hermes-dev' ? DEV_WT : ROOT;
    const env = NEVER_TRADES.has(st.run.kind) ? { ...childEnv, TRADER_PAPER_READONLY: '1' } : childEnv;
    proc = spawn(cmd, args, { cwd, env, shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (e) {
    emit(st, 'stderr', { text: 'spawn failed: ' + e.message });
    setStatus(st, 'error', { endedAt: nowIso() });
    if (isHermes) tradingbotChanged();
    return pump();
  }
  st.proc = proc;
  st.run.endedAt = null;
  st.timedOut = null;
  st.loopNote = null; st.failCounts = null; st.lastToolKey = null;
  if (isHermes) {
    // wall-clock cap: a local model can loop (e.g. re-running paper.py status) long after its work is done
    const tb = config.tradingbot || DEFAULT_TRADINGBOT;
    const raw = st.run.kind === 'hermes-dev' ? (tb.devTimeoutMinutes ?? DEFAULT_TRADINGBOT.devTimeoutMinutes) : (tb.cycleTimeoutMinutes ?? DEFAULT_TRADINGBOT.cycleTimeoutMinutes);
    const mins = Math.min(600, Math.max(1, Number(raw) || 12));
    st.timeoutTimer = setTimeout(() => {
      if (st.proc !== proc) return;
      st.timedOut = mins; st.stopping = true;
      emit(st, 'stderr', { text: `timeout after ${mins} min — stopping the run` });
      killTree(proc);
    }, mins * 60_000);
    st.timeoutTimer.unref?.();
  }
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
    if (st.timeoutTimer) { clearTimeout(st.timeoutTimer); st.timeoutTimer = null; }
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
    if (st.stopping) setStatus(st, 'stopped', { endedAt, ...(st.timedOut ? { note: `timeout after ${st.timedOut} min` } : st.loopNote ? { note: st.loopNote } : {}) });
    else if (st.gotResult && !st.resultError) setStatus(st, 'done', { endedAt });
    else {
      if (!st.gotResult) emit(st, 'stderr', { text: `${isHermes ? 'hermes' : 'claude'} exited with code ${code} without a result` });
      setStatus(st, 'error', { endedAt });
    }
    if (isHermes) tradingbotChanged();
    if (st.run.kind === 'hermes-dev') broadcastGlobal({ type: 'dev' });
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
      st.lastToolKey = name + ':' + (typeof input === 'string' ? input : JSON.stringify(input ?? ''));
      scanText(st, typeof input === 'string' ? input : JSON.stringify(input ?? ''), RE_PATH);
      break;
    }
    case 'tool_result': {
      const out = msg.output ?? msg.result ?? msg.content ?? msg.text ?? msg.stdout ?? msg.data;
      const text = out == null ? trunc(JSON.stringify(msg), 4096) : trunc(blockText(out), 4096);
      const isError = !!(msg.is_error ?? msg.isError ?? msg.error) || (typeof msg.exit_code === 'number' && msg.exit_code !== 0);
      emit(st, 'tool_result', { text, isError });
      // loop breaker: Hermes' own guard resets whenever another call succeeds in between, so an
      // A,B,A,B replay of a command that can never succeed runs to max_turns. Stop on the 3rd identical failure.
      if (isError && st.lastToolKey && st.proc && !st.stopping) {
        st.failCounts ??= new Map();
        const n = (st.failCounts.get(st.lastToolKey) || 0) + 1;
        st.failCounts.set(st.lastToolKey, n);
        if (n >= LOOP_FAIL_LIMIT) {
          st.loopNote = `loop: the same failing command ran ${n} times`;
          st.stopping = true;
          emit(st, 'stderr', { text: `${st.loopNote} — stopping the run: ${trunc(st.lastToolKey, 300)}` });
          killTree(st.proc);
        }
      }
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
  if (body && typeof body === 'object' && body.kind === 'hermes-dev') return createDevRun(body);
  if (body && typeof body === 'object' && body.kind === 'tradingbot-analysis') return createAnalysisRun(body);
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
  if (tbStarting || hermesRunning()) throw new HttpError(409, busyMessage());
  if (!resolveHermes()) throw new HttpError(503, 'Hermes is not installed (expected %LOCALAPPDATA%\\hermes\\bin\\hermes.exe, or set tradingbot.hermesBin in dashboard/config.json)');
  tbStarting = true;
  try {
    let text = typeof prompt === 'string' ? prompt.trim() : '';
    const override = !!text;
    if (!override) {
      let persona;
      try { persona = fs.readFileSync(TRADINGBOT_MD, 'utf8'); }
      catch { throw new HttpError(503, 'dashboard/tradingbot.md is missing — the TradingBot persona/procedure has not been written yet'); }
      const [status, market, memory] = await Promise.all([runPaper(['status']), getMarket(true), memoryDigestText()]);
      if (!mode) mode = marketMode(market);
      const mission = activeMission();
      const ctx = {
        now: nowIso(), now_vancouver: new Date().toLocaleString('en-CA', { timeZone: 'America/Vancouver', hour12: false }) + ' PT', dateNY: todayNY(), mode,
        note: MODE_NOTE[mode] || '',
        ...(mission ? { mission: { text: mission.text, expires: mission.expires } } : {}),
        memory,
        recent_paper_actions: readJsonlTail(path.join(PAPER_DIR, 'trades.jsonl'), 10),
        status: status.json ?? { error: status.error || 'paper.py status failed', exists: paperAccountExists() },
        market: market ?? { error: 'market status unavailable' },
        escalations: { today: escalationsToday(), limit: Number(config.tradingbot?.escalationDailyLimit ?? 5) },
      };
      text = persona + '\n\nCycle context:\n' + JSON.stringify(ctx, null, 2);
    }
    const tb = config.tradingbot || DEFAULT_TRADINGBOT;
    const review = mode === 'review';
    const run = { id: newId(), kind: 'tradingbot', skill: null, routine: null, variation: null, mode: mode || null, ...(review ? { reviewDate: todayNY() } : {}),
      title: override ? 'TradingBot: ' + snippet(text, 50) : review ? `TradingBot daily review · ${todayNY()}` : `TradingBot cycle${mode ? ' · ' + mode : ''}`, prompt: text,
      engine: 'hermes', source: source === 'scheduler' ? 'scheduler' : 'user', model: String(tb.model), provider: String(tb.provider),
      status: 'queued', sessionId: null, createdAt: nowIso(), endedAt: null, costUsd: 0, durationMs: null, tokens: null, activeSkills: [], result: null };
    const st = registerRun(run);
    tbState.lastCycle = run.createdAt;
    enqueue(st, text, null);
    return run;
  } finally { tbStarting = false; }
}

function busyMessage() {
  const cur = hermesRunning();
  if (cur && cur.run.kind === 'hermes-dev') return 'a TradingBot dev run is active — wait for it to finish';
  if (cur && cur.run.kind === 'tradingbot-analysis') return `a TradingBot analysis run (${cur.run.symbol}) is active — wait for it to finish`;
  if (cur && cur.run.kind === 'tradingbot-study') return 'a TradingBot study session is active — it ends within 12 minutes';
  return 'a TradingBot cycle is already running';
}

// ---------- memory (trading-memory skill) ----------
const NO_MEMORY = '(no memory yet)';
async function memoryDigestText() {
  if (!fs.existsSync(MEMORY_PY)) return NO_MEMORY;
  const r = await runMemory(['digest']);
  const text = r.json && typeof r.json.text === 'string' ? r.json.text.trim() : '';
  if (!text && r.code !== 0) console.error('memory digest:', r.error || r.stderr.trim());
  return text || NO_MEMORY;
}
async function memorySnapshot() {
  const lessons = readJsonl(path.join(MEMORY_DIR, 'lessons.jsonl'))
    .filter(l => l && typeof l === 'object')
    .map((l, i) => ({ l, i }))
    .sort((a, b) => String(b.l.last_seen || b.l.t || '').localeCompare(String(a.l.last_seen || a.l.t || '')) || b.i - a.i)
    .slice(0, 200).map(x => x.l);
  if (!fs.existsSync(MEMORY_PY)) return { installed: false, lessons, stats: null, digest: null };
  const [stats, digest] = await Promise.all([runMemory(['stats']), runMemory(['digest'])]);
  return {
    installed: true, lessons,
    stats: stats.json ?? null, digest: digest.json ?? null,
    ...(stats.json && digest.json ? {} : { error: stats.error || digest.error || 'memory.py failed' }),
  };
}

// ---------- mission (trader/mission.json) ----------
const MISSION_PATH = process.env.TRADER_MISSION_FILE ? path.resolve(process.env.TRADER_MISSION_FILE) : path.join(TRADER_DIR, 'mission.json');
function readMission() {
  try { const m = JSON.parse(fs.readFileSync(MISSION_PATH, 'utf8')); return m && typeof m === 'object' && !Array.isArray(m) ? m : null; } catch { return null; }
}
function activeMission() {
  const m = readMission();
  if (!m || m.active !== true || typeof m.text !== 'string' || !m.text.trim()) return null;
  const exp = Date.parse(m.expires);
  if (!Number.isFinite(exp) || exp <= Date.now()) return null;
  return m;
}
function missionSnapshot() {
  const m = readMission();
  const active = activeMission();
  return { mission: m, active: !!active, expired: !!(m && m.active === true && !active) };
}
function writeMission(m) {
  fs.mkdirSync(path.dirname(MISSION_PATH), { recursive: true });
  const tmp = MISSION_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(m, null, 2) + '\n');
  fs.renameSync(tmp, MISSION_PATH);
}
function updateMission(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('body must be a JSON object');
  if (body.active === false) {
    const m = readMission();
    if (!m) throw new HttpError(404, 'no mission to end');
    writeMission({ ...m, active: false, ended: nowIso() });
  } else {
    if (typeof body.text !== 'string' || !body.text.trim()) throw bad('text is required');
    const text = body.text.trim();
    if (text.length > 4000) throw bad('text must be at most 4000 characters');
    if (typeof body.expires !== 'string' || !body.expires.trim()) throw bad('expires is required (ISO date-time)');
    const exp = Date.parse(body.expires);
    if (!Number.isFinite(exp)) throw bad('expires must be an ISO date-time');
    if (exp <= Date.now()) throw bad('expires must be in the future');
    if (exp > Date.now() + 30 * 86400_000) throw bad('expires must be within 30 days');
    writeMission({ text, created: nowIso(), expires: new Date(exp).toISOString(), active: true });
  }
  broadcastGlobal({ type: 'mission' });
  return missionSnapshot();
}

// ---------- one-shot scheduled cycles (config.tradingbot.scheduledAt) ----------
const MAX_SCHEDULED = 10;
function scheduledList() {
  const raw = config.tradingbot?.scheduledAt;
  return (Array.isArray(raw) ? raw : []).filter(x => typeof x === 'string' && Number.isFinite(Date.parse(x))).sort((a, b) => Date.parse(a) - Date.parse(b));
}
function saveScheduled(list) {
  config.tradingbot = { ...DEFAULT_TRADINGBOT, ...(config.tradingbot || {}), scheduledAt: list };
  writeConfig(config);
}
function scheduleCycle(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('body must be a JSON object');
  const list = scheduledList();
  if (body.cancel !== undefined) {
    if (typeof body.cancel !== 'string') throw bad('cancel must be an ISO date-time from scheduledAt');
    const t = Date.parse(body.cancel);
    const next = list.filter(x => Date.parse(x) !== t);
    if (next.length === list.length) throw new HttpError(404, 'no scheduled cycle at that time');
    saveScheduled(next);
  } else {
    if (typeof body.at !== 'string' || !body.at.trim()) throw bad('at is required (ISO date-time)');
    const t = Date.parse(body.at);
    if (!Number.isFinite(t)) throw bad('at must be an ISO date-time');
    if (t <= Date.now()) throw bad('at must be in the future');
    if (t > Date.now() + 30 * 86400_000) throw bad('at must be within 30 days');
    if (list.some(x => Date.parse(x) === t)) throw new HttpError(409, 'a cycle is already scheduled at that time');
    if (list.length >= MAX_SCHEDULED) throw new HttpError(409, `at most ${MAX_SCHEDULED} scheduled cycles — cancel one first`);
    saveScheduled([...list, new Date(t).toISOString()].sort((a, b) => Date.parse(a) - Date.parse(b)));
  }
  tradingbotChanged();
  return { scheduledAt: scheduledList() };
}

// ---------- Hermes dev mode: git worktree on branch hermes/dev ----------
// All git calls: execFile('git', [fixed args]) with a fixed cwd. Nothing from a request body reaches git or a shell.
const REPO_DIR = process.env.OTD_REPO_DIR ? path.resolve(process.env.OTD_REPO_DIR) : ROOT;
const DEV_WT = path.join(path.dirname(REPO_DIR), path.basename(REPO_DIR) + '-dev');
const DEV_BRANCH = 'hermes/dev';
const MAIN_BRANCH = 'main';
const DEV_PREAMBLE = 'You are TradingBot in developer mode. Follow AGENTS.md exactly. Use graphify query first. Commit to hermes/dev with tests passing. Never touch main.';
const DEV_LASTTEST_PATH = path.join(RUNS_DIR, 'dev-lasttest.json');
const DIFF_CAP = 400 * 1024;
const PROTECTED_PREFIXES = ['.claude/skills/trader-paper/'];
const PROTECTED_FILES = new Set(['dashboard/tradingbot.md', 'dashboard/master-brain.md']);
const GUARD_FILE = 'dashboard/server.mjs';
const GUARD_RE = /ALLOWED_ORIGINS|ALLOWED_HOSTS|disallow/i; // also matches --disallowedTools
const gitEnv = { ...childEnv, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };
let devBusy = null; // 'test' | 'merge' | 'discard'
let devLastTest = (() => { try { return JSON.parse(fs.readFileSync(DEV_LASTTEST_PATH, 'utf8')); } catch { return null; } })();

function git(args, cwd = REPO_DIR, timeout = 120000) {
  return new Promise(resolve => {
    execFile('git', ['-c', 'core.quotepath=off', ...args], { cwd, env: gitEnv, windowsHide: true, timeout, maxBuffer: 64 * 1024 * 1024 }, (err, out, errOut) => {
      const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
      resolve({ code, stdout: String(out || ''), stderr: String(errOut || ''), error: err && code === -1 ? err.message : null });
    });
  });
}
async function gitOk(args, cwd = REPO_DIR) {
  const r = await git(args, cwd);
  if (r.code !== 0) throw new HttpError(500, `git ${args[0]} failed: ${trunc((r.stderr || r.stdout || r.error || '').trim(), 1500)}`);
  return r.stdout;
}
const normPath = p => { const n = path.resolve(p).replace(/[\\/]+$/, ''); return IS_WIN ? n.toLowerCase() : n; };
async function devWorktreeExists() {
  if (!fs.existsSync(DEV_WT)) return false;
  const r = await git(['worktree', 'list', '--porcelain']);
  return r.code === 0 && r.stdout.split(/\r?\n/).some(l => l.startsWith('worktree ') && normPath(l.slice(9)) === normPath(DEV_WT));
}
const branchExists = async b => (await git(['rev-parse', '--verify', '--quiet', `refs/heads/${b}`])).code === 0;
async function revParse(ref) { const r = await git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]); return r.code === 0 ? r.stdout.trim() : null; }
async function devAheadBehind() {
  const r = await git(['rev-list', '--left-right', '--count', `${MAIN_BRANCH}...${DEV_BRANCH}`]);
  if (r.code !== 0) return { ahead: 0, behind: 0 };
  const [behind, ahead] = r.stdout.trim().split(/\s+/).map(Number);
  return { ahead: ahead || 0, behind: behind || 0 };
}
async function worktreeBranch() {
  const r = await git(['rev-parse', '--abbrev-ref', 'HEAD'], DEV_WT);
  return r.code === 0 ? r.stdout.trim() : null;
}
async function worktreeDirty() {
  const r = await git(['status', '--porcelain', '--untracked-files=normal'], DEV_WT);
  return r.code === 0 ? r.stdout.split(/\r?\n/).filter(Boolean).map(l => l.slice(3)) : [];
}
/** Create the worktree on first use; fast-forward hermes/dev to main when it has no unmerged commits. */
async function ensureDevWorktree() {
  if (!(await branchExists(MAIN_BRANCH))) throw new HttpError(500, `no '${MAIN_BRANCH}' branch in ${REPO_DIR}`);
  if (!(await devWorktreeExists())) {
    if (fs.existsSync(DEV_WT)) throw new HttpError(409, `${DEV_WT} exists but is not a worktree of this repo — move it away first`);
    await git(['worktree', 'prune']);
    if (await branchExists(DEV_BRANCH)) await gitOk(['worktree', 'add', DEV_WT, DEV_BRANCH]);
    else await gitOk(['worktree', 'add', '-b', DEV_BRANCH, DEV_WT, MAIN_BRANCH]);
  }
  const wb = await worktreeBranch();
  if (wb !== DEV_BRANCH) throw new HttpError(409, `the dev worktree is on '${wb}', not ${DEV_BRANCH} — switch it back first`);
  const { ahead } = await devAheadBehind();
  let synced = false;
  if (ahead === 0) synced = (await git(['merge', '--ff-only', '--quiet', MAIN_BRANCH], DEV_WT)).code === 0;
  return { synced, ahead };
}
function isProtectedPath(p) { return PROTECTED_FILES.has(p) || PROTECTED_PREFIXES.some(pre => p.startsWith(pre)); }
/** Files changed on hermes/dev since it left main, with protected-path + guard-line detection. */
async function devChanges() {
  const range = `${MAIN_BRANCH}...${DEV_BRANCH}`;
  const num = await git(['diff', '--numstat', '--no-renames', range]);
  const files = [];
  for (const line of num.stdout.split(/\r?\n/)) {
    const m = /^(\S+)\t(\S+)\t(.+)$/.exec(line);
    if (!m) continue;
    files.push({ path: m[3], added: m[1] === '-' ? null : Number(m[1]), removed: m[2] === '-' ? null : Number(m[2]), binary: m[1] === '-', protected: isProtectedPath(m[3]) });
  }
  const guardLines = [];
  const srv = files.find(f => f.path === GUARD_FILE);
  if (srv) {
    const d = await git(['diff', '-U0', '--no-renames', range, '--', GUARD_FILE]);
    for (const l of d.stdout.split(/\r?\n/)) {
      if ((l.startsWith('+') || l.startsWith('-')) && !l.startsWith('+++') && !l.startsWith('---') && GUARD_RE.test(l)) guardLines.push(trunc(l, 300));
    }
    if (guardLines.length) { srv.protected = true; srv.reason = 'changes Origin/Host guards or the tool block (disallow)'; }
  }
  for (const f of files) if (f.protected && !f.reason) f.reason = 'safety-critical path — needs typed confirmation';
  const protectedFiles = files.filter(f => f.protected).map(f => f.path);
  return { files, guardLines, protectedFiles, protectedTouched: protectedFiles.length > 0 };
}
const devRunActive = () => [...runs.values()].find(s => s.run.kind === 'hermes-dev' && (s.proc || s.run.status === 'queued' || s.run.status === 'running')) || null;
function lastTestView(head) {
  if (!devLastTest) return null;
  return { ok: !!devLastTest.ok, output: devLastTest.output, at: devLastTest.at, sha: devLastTest.sha, dirty: !!devLastTest.dirty, current: !!head && devLastTest.sha === head };
}
async function devInfo() {
  const [exists, hasBranch] = await Promise.all([devWorktreeExists(), branchExists(DEV_BRANCH)]);
  const cur = devRunActive();
  const out = { worktree: DEV_WT, branch: DEV_BRANCH, main: MAIN_BRANCH, repo: REPO_DIR, exists, branchExists: hasBranch,
    head: null, mainHead: null, ahead: 0, behind: 0, commits: [], diffstat: '', files: [], protectedTouched: false, protectedFiles: [], guardLines: [],
    dirty: [], worktreeBranch: null, lastTest: null, testsPassForHead: false, busy: devBusy, runId: cur ? cur.run.id : null, running: !!cur };
  if (!hasBranch) { out.lastTest = lastTestView(null); return out; }
  const [head, mainHead, ab] = await Promise.all([revParse(DEV_BRANCH), revParse(MAIN_BRANCH), devAheadBehind()]);
  Object.assign(out, { head, mainHead, ahead: ab.ahead, behind: ab.behind });
  const [log, stat, ch] = await Promise.all([
    git(['log', '--no-color', '--max-count=100', '--format=%H%x1f%s%x1f%cI', `${MAIN_BRANCH}..${DEV_BRANCH}`]),
    git(['diff', '--stat', '--no-color', '--no-renames', `${MAIN_BRANCH}...${DEV_BRANCH}`]),
    devChanges(),
  ]);
  out.commits = log.stdout.split(/\r?\n/).filter(Boolean).map(l => { const [sha, subject, date] = l.split('\x1f'); return { sha, subject, date }; });
  out.diffstat = trunc(stat.stdout.trim(), 20000);
  Object.assign(out, ch);
  if (exists) { [out.dirty, out.worktreeBranch] = await Promise.all([worktreeDirty(), worktreeBranch()]); }
  out.lastTest = lastTestView(head);
  out.testsPassForHead = !!(out.lastTest && out.lastTest.ok && out.lastTest.current && !out.lastTest.dirty);
  return out;
}
async function devDiff() {
  if (!(await branchExists(DEV_BRANCH))) return '';
  const r = await git(['diff', '--no-color', '--no-renames', `${MAIN_BRANCH}...${DEV_BRANCH}`]);
  if (r.code !== 0) throw new HttpError(500, 'git diff failed: ' + trunc(r.stderr.trim(), 1000));
  return r.stdout.length > DIFF_CAP ? r.stdout.slice(0, DIFF_CAP) + `\n…[diff truncated at ${DIFF_CAP / 1024}KB]\n` : r.stdout;
}
function runStep(cmd, args, cwd, env) {
  return new Promise(resolve => {
    execFile(cmd, args, { cwd, env, windowsHide: true, timeout: 5 * 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, out, errOut) => {
      const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
      const text = (String(out || '') + String(errOut || '')).trim() + (err && code === -1 ? '\n' + err.message : '');
      resolve({ code, text });
    });
  });
}
async function devGuardIdle(what) {
  if (devBusy) throw new HttpError(409, `dev ${devBusy} already in progress`);
  if (devRunActive()) throw new HttpError(409, `a dev run is active — wait for it to finish before you ${what}`);
  if (!(await devWorktreeExists())) throw new HttpError(409, 'no dev worktree yet — start a dev run first');
}
async function runDevTests() {
  await devGuardIdle('run tests');
  devBusy = 'test'; broadcastGlobal({ type: 'dev' });
  try {
    const sha = (await gitOk(['rev-parse', 'HEAD'], DEV_WT)).trim();
    const dirty = await worktreeDirty();
    // tests never touch the real trader/ data
    const env = { ...childEnv, TRADER_PAPER_DIR: path.join(os.tmpdir(), 'otd-devtest-paper'), TRADER_MEMORY_DIR: path.join(os.tmpdir(), 'otd-devtest-memory') };
    const steps = [
      [PYTHON, ['-m', 'unittest', 'discover', '-s', '.claude/skills/trader-paper', '-p', 'test_*.py']],
      [PYTHON, ['.claude/skills/trading-sim/test_sim.py']],
    ];
    if (fs.existsSync(path.join(DEV_WT, '.claude', 'skills', 'trading-memory', 'test_memory.py'))) steps.push([PYTHON, ['.claude/skills/trading-memory/test_memory.py']]);
    const jsFiles = ['dashboard/server.mjs'];
    try { for (const f of fs.readdirSync(path.join(DEV_WT, 'dashboard', 'public')).sort()) if (f.endsWith('.js')) jsFiles.push('dashboard/public/' + f); } catch {}
    for (const f of jsFiles) steps.push([process.execPath, ['--check', f]]);
    const parts = []; let ok = true;
    for (const [cmd, args] of steps) {
      const label = (cmd === process.execPath ? 'node' : cmd === PYTHON ? 'python3' : cmd) + ' ' + args.join(' ');
      const r = await runStep(cmd, args, DEV_WT, env);
      if (r.code !== 0) ok = false;
      parts.push(`$ ${label}\n${trunc(r.text, 100_000)}\n[${r.code === 0 ? 'ok' : 'FAILED, exit ' + r.code}]`);
    }
    if (dirty.length) parts.push(`note: the worktree has uncommitted changes (${dirty.length} file${dirty.length === 1 ? '' : 's'}) — these results do not count for merging; ask TradingBot to commit.`);
    devLastTest = { sha, ok, dirty: dirty.length > 0, output: trunc(parts.join('\n\n'), 400_000), at: nowIso() };
    try { fs.writeFileSync(DEV_LASTTEST_PATH, JSON.stringify(devLastTest)); } catch (e) { console.error('dev-lasttest', e.message); }
    return { ok, sha, dirty: dirty.length > 0, output: devLastTest.output, at: devLastTest.at };
  } finally { devBusy = null; broadcastGlobal({ type: 'dev' }); }
}
function graphifyUpdate(cwd) {
  return new Promise(resolve => {
    execFile('graphify', ['update', '.'], { cwd, env: childEnv, windowsHide: true, timeout: 5 * 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, out, errOut) => {
      resolve(err ? { ok: false, error: trunc((String(errOut || '') || err.message).trim(), 500) } : { ok: true });
    });
  });
}
async function mergeDev(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('body must be a JSON object');
  await devGuardIdle('merge');
  devBusy = 'merge';
  try {
    const head = await revParse(DEV_BRANCH);
    if (!head) throw new HttpError(409, `no ${DEV_BRANCH} branch`);
    const { ahead } = await devAheadBehind();
    if (ahead === 0) throw new HttpError(409, `nothing to merge — ${DEV_BRANCH} has no commits that are not on ${MAIN_BRANCH}`);
    const lt = lastTestView(head);
    if (!lt || !lt.ok || !lt.current || lt.dirty) throw new HttpError(409, 'run tests first — the last passing test run must be for the current hermes/dev HEAD with a clean worktree');
    const ch = await devChanges();
    if (ch.protectedTouched && body.confirm !== 'PROTECTED') {
      const e = new HttpError(409, `protected paths changed — send confirm:"PROTECTED" to merge: ${ch.protectedFiles.join(', ')}`);
      e.extra = { protectedFiles: ch.protectedFiles, guardLines: ch.guardLines };
      throw e;
    }
    const cur = (await gitOk(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    if (cur !== MAIN_BRANCH) throw new HttpError(409, `the main checkout is on '${cur}', not ${MAIN_BRANCH}`);
    if ((await git(['merge-base', '--is-ancestor', MAIN_BRANCH, DEV_BRANCH])).code !== 0) throw new HttpError(409, 'rebase needed — ask TradingBot to rebase hermes/dev onto main');
    const r = await git(['merge', '--ff-only', DEV_BRANCH]);
    if (r.code !== 0) throw new HttpError(409, 'merge failed (fast-forward only): ' + trunc((r.stderr || r.stdout).trim(), 1500));
    const merged = (await gitOk(['rev-parse', 'HEAD'])).trim();
    const graphify = await graphifyUpdate(REPO_DIR);
    const restartRequired = ch.files.some(f => f.path === GUARD_FILE);
    broadcastGlobal({ type: 'dev', merged: true, restartRequired });
    return { ok: true, merged, files: ch.files.map(f => f.path), protectedFiles: ch.protectedFiles, restartRequired, graphify };
  } finally { devBusy = null; broadcastGlobal({ type: 'dev' }); }
}
async function discardDev(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('body must be a JSON object');
  if (body.confirm !== 'DISCARD') throw new HttpError(409, 'send confirm:"DISCARD" to throw away everything on hermes/dev');
  await devGuardIdle('discard');
  devBusy = 'discard';
  try {
    // only ever reset inside the dev worktree, and only when it really is the hermes/dev worktree
    const top = (await gitOk(['rev-parse', '--show-toplevel'], DEV_WT)).trim();
    if (normPath(top) !== normPath(DEV_WT) || normPath(top) === normPath(REPO_DIR)) throw new HttpError(500, 'refusing to reset: worktree path mismatch');
    const wb = await worktreeBranch();
    if (wb !== DEV_BRANCH) throw new HttpError(409, `the dev worktree is on '${wb}', not ${DEV_BRANCH}`);
    await gitOk(['reset', '--hard', '--quiet', MAIN_BRANCH], DEV_WT);
    return { ok: true, head: await revParse(DEV_BRANCH) };
  } finally { devBusy = null; broadcastGlobal({ type: 'dev' }); }
}
async function createDevRun(body) {
  if (body.prompt != null && typeof body.prompt !== 'string') throw bad('prompt must be a string');
  const prompt = (body.prompt || '').trim();
  if (!prompt) throw bad('prompt is required — tell TradingBot what to build');
  if (prompt.length > 20000) throw bad('prompt too long (max 20000 characters)');
  if (tbStarting || hermesRunning()) throw new HttpError(409, busyMessage());
  if (devBusy) throw new HttpError(409, `dev ${devBusy} in progress — try again in a moment`);
  if (!resolveHermes()) throw new HttpError(503, 'Hermes is not installed (expected %LOCALAPPDATA%\\hermes\\bin\\hermes.exe, or set tradingbot.hermesBin in dashboard/config.json)');
  tbStarting = true;
  try {
    await ensureDevWorktree();
    const text = `${DEV_PREAMBLE}\n\nYou are working in the git worktree ${DEV_WT} on branch ${DEV_BRANCH}.\n\nTask from the human:\n${prompt}`;
    const tb = config.tradingbot || DEFAULT_TRADINGBOT;
    const run = { id: newId(), kind: 'hermes-dev', skill: null, routine: null, variation: null, title: 'Dev: ' + snippet(prompt, 50), prompt: text,
      engine: 'hermes', source: 'user', model: String(tb.model), provider: String(tb.provider),
      status: 'queued', sessionId: null, createdAt: nowIso(), endedAt: null, costUsd: 0, durationMs: null, tokens: null, activeSkills: [], result: null };
    const st = registerRun(run);
    enqueue(st, text, null);
    broadcastGlobal({ type: 'dev' });
    return run;
  } finally { tbStarting = false; }
}

function replyRun(st, body) {
  const message = body && typeof body.message === 'string' ? body.message.trim() : '';
  if (!message) throw bad('message is required');
  if (st.run.status === 'running' || st.run.status === 'queued') throw new HttpError(409, 'run is still active');
  if (!st.run.sessionId) throw bad('run has no session to resume');
  if (st.run.engine === 'hermes') {
    if (tbStarting || hermesRunning()) throw new HttpError(409, busyMessage());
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
  'crypto-only': 'US market is closed (overnight/weekend/holiday): crypto only this cycle (stocks/options will be rejected by the broker). Do NOT rank, quote, chart, simulate or plan stocks/ETFs/options now — not even for the next session; the scheduled market-open cycle handles them.',
  review: 'Daily review: no new trades; review today\'s trades, write lessons, promote recurring ones, report what you learned.',
};

// ---------- paper desk ----------
function readJsonl(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const l of raw.split('\n')) { if (!l.trim()) continue; try { out.push(JSON.parse(l)); } catch {} }
  return out;
}
function readJsonlTail(file, n) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const l of raw.split('\n').filter(x => x.trim()).slice(-n)) { try { out.push(JSON.parse(l)); } catch {} }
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
    monitorSeconds: tb.monitorSeconds, running: !!cur || tbStarting, runId: cur ? cur.run.id : null, runKind: cur ? cur.run.kind : null, scheduledAt: scheduledList(),
    lastCycle: last ? last.createdAt : tbState.lastCycle, lastCycleRunId: last ? last.id : null, lastCycleStatus: last ? last.status : null,
    nextCycle: tb.enabled ? tbState.nextCycle : null, mode: tbState.mode, note: tbState.note,
    escalationsToday: escalationsToday(), escalationDailyLimit: Number(tb.escalationDailyLimit), study: studySnapshot() };
}
// ---- study sessions: hourly research while the desk is idle (never trades) ----
function lastStudyRun() {
  let best = null;
  for (const { run } of runs.values()) if (run.kind === 'tradingbot-study' && (!best || run.createdAt > best.createdAt)) best = run;
  return best;
}
function studyEveryMs() {
  const tb = config.tradingbot || DEFAULT_TRADINGBOT;
  return Math.min(1440, Math.max(30, Number(tb.studyMinutes ?? DEFAULT_TRADINGBOT.studyMinutes) || 60)) * 60_000;
}
function studySnapshot() {
  const tb = config.tradingbot || DEFAULT_TRADINGBOT;
  const last = lastStudyRun();
  const enabled = tb.studyEnabled ?? DEFAULT_TRADINGBOT.studyEnabled;
  return { enabled: !!enabled, minutes: studyEveryMs() / 60_000, last: last ? last.createdAt : null, lastRunId: last ? last.id : null,
    lastStatus: last ? last.status : null, next: enabled ? new Date(Math.max(Date.now(), last ? Date.parse(last.createdAt) + studyEveryMs() : Date.now())).toISOString() : null,
    note: tbState.studyNote || null };
}
/** Starts a study session when it is due and nothing trading-related needs Hermes soon. */
async function maybeStudy(msUntilTrading) {
  const tb = config.tradingbot || DEFAULT_TRADINGBOT;
  if (!(tb.studyEnabled ?? DEFAULT_TRADINGBOT.studyEnabled) || hermesRunning() || tbStarting) return false;
  const last = lastStudyRun();
  if (last && Date.now() < Date.parse(last.createdAt) + studyEveryMs()) return false;
  const gap = Math.max(15, Number(tb.studyIdleGapMinutes ?? DEFAULT_TRADINGBOT.studyIdleGapMinutes) || 25) * 60_000;
  if (msUntilTrading < gap) return false;
  if (scheduledList().some(x => { const t = Date.parse(x); return t > Date.now() && t - Date.now() < gap; })) return false;
  if (!resolveHermes() || !fs.existsSync(RESEARCH_PY) || !fs.existsSync(STUDY_MD)) return false;
  try { await createStudyRun({ source: 'scheduler' }); tbState.studyNote = null; }
  catch (e) { tbState.studyNote = 'study skipped: ' + e.message; }
  return true;
}
async function createStudyRun({ source = 'user' } = {}) {
  if (tbStarting || hermesRunning()) throw new HttpError(409, busyMessage());
  if (!resolveHermes()) throw new HttpError(503, 'Hermes is not installed (expected %LOCALAPPDATA%\\hermes\\bin\\hermes.exe, or set tradingbot.hermesBin in dashboard/config.json)');
  if (!fs.existsSync(RESEARCH_PY)) throw new HttpError(503, 'trading-research skill missing (.claude/skills/trading-research/research.py)');
  let persona;
  try { persona = fs.readFileSync(STUDY_MD, 'utf8'); } catch { throw new HttpError(503, 'dashboard/study.md is missing'); }
  tbStarting = true;
  try {
    const d = await runResearch(['digest', '--per-desk', '2']);
    const research = d.json && d.json.desks
      ? { total_notes: d.json.total_notes, desks: Object.fromEntries(Object.entries(d.json.desks).map(([k, v]) => [k, { notes: v.notes, latest: (v.latest || []).map(n => ({ id: n.id, topic: n.topic, text: snippet(n.text, 160) })) }])) }
      : { error: d.error || 'research digest unavailable' };
    const ctx = { now: nowIso(), now_vancouver: new Date().toLocaleString('en-CA', { timeZone: 'America/Vancouver', hour12: false }) + ' PT', research };
    const text = persona + '\n\nSession context:\n' + JSON.stringify(ctx, null, 2);
    const tb2 = config.tradingbot || DEFAULT_TRADINGBOT;
    const run = { id: newId(), kind: 'tradingbot-study', skill: null, routine: null, variation: null, title: 'TradingBot study session', prompt: text,
      engine: 'hermes', source: source === 'scheduler' ? 'scheduler' : 'user', model: String(tb2.model), provider: String(tb2.provider),
      status: 'queued', sessionId: null, createdAt: nowIso(), endedAt: null, costUsd: 0, durationMs: null, tokens: null, activeSkills: [], result: null };
    const st = registerRun(run);
    enqueue(st, text, null);
    return run;
  } finally { tbStarting = false; }
}
async function researchSnapshot() {
  if (!fs.existsSync(RESEARCH_PY)) return { installed: false, digest: null, notes: [], study: studySnapshot() };
  const [digest, notes] = await Promise.all([runResearch(['digest', '--per-desk', '0']), runResearch(['notes', '--limit', '300'])]);
  return { installed: true, digest: digest.json ?? null, notes: notes.json?.notes ?? [], study: studySnapshot(),
    ...(digest.json && notes.json ? {} : { error: digest.error || notes.error || 'research.py failed' }) };
}
let lastTbBroadcast = '';
function tradingbotChanged(force = true) {
  const state = tradingbotSnapshot();
  const s = JSON.stringify(state);
  if (!force && s === lastTbBroadcast) return;
  lastTbBroadcast = s;
  broadcastGlobal({ type: 'tradingbot', state });
}
// ---- daily review: once per US market day, after the close (internal logic in America/New_York) ----
const calCache = new Map();
const CAL_PY = 'import sys, json; sys.path.insert(0, sys.argv[1]); import paper, datetime; d = datetime.date.fromisoformat(sys.argv[2]); print(json.dumps({"trading_day": bool(paper.trading_day(d)), "early_close": d.isoformat() in paper.NYSE_EARLY_CLOSE}))';
function marketDay(date) {
  if (calCache.has(date)) return Promise.resolve(calCache.get(date));
  return new Promise(resolve => {
    execFile(PYTHON, ['-c', CAL_PY, path.dirname(PAPER_PY), date], { cwd: ROOT, env: childEnv, timeout: 20000, windowsHide: true }, (err, out) => {
      let v = null;
      try { v = JSON.parse(String(out || '').trim()); } catch {}
      if (v && typeof v.trading_day === 'boolean') calCache.set(date, v);
      else { const wd = new Date(date + 'T12:00:00Z').getUTCDay(); v = { trading_day: wd >= 1 && wd <= 5, early_close: false, fallback: true }; }
      resolve(v);
    });
  });
}
function nyMinutes(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value]));
  return Number(p.hour) * 60 + Number(p.minute);
}
// human-facing times are Vancouver time (PT)
function fmtPT(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return String(iso);
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Vancouver', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(t)) + ' PT';
}
const reviewRunFor = date => [...runs.values()].some(({ run }) => run.kind === 'tradingbot' && run.mode === 'review' && run.reviewDate === date);
async function reviewDue(market) {
  const date = todayNY();
  if (reviewRunFor(date)) return false;
  if (!market || market.session === 'regular' || market.session === 'pre') return false;
  const nc = market.next_close ? Date.parse(market.next_close) : NaN;
  if (Number.isFinite(nc) && nc > Date.now() && nyDate(nc) === date) return false; // today's close is still ahead
  const cal = await marketDay(date);
  if (!cal.trading_day) return false;
  const closeMin = (cal.early_close || market.early_close === true ? 13 * 60 : 16 * 60) + 20;
  return nyMinutes() >= closeMin;
}

let schedBusy = false;
async function schedulerTick() {
  const tb = config.tradingbot || DEFAULT_TRADINGBOT;
  if (schedBusy) return;
  schedBusy = true;
  try {
    // one-shot cycles the human scheduled run even when the regular schedule is off
    const due = scheduledList().filter(x => Date.parse(x) <= Date.now());
    if (due.length && !hermesRunning() && !tbStarting) {
      saveScheduled(scheduledList().filter(x => Date.parse(x) > Date.now())); // one cycle covers every overdue entry
      try { await createTradingbotRun({ source: 'scheduler' }); tbState.note = null; }
      catch (e) { tbState.note = `scheduled cycle (${fmtPT(due[0])}) skipped: ${e.message}`; }
      return;
    }
    if (!tb.enabled) { tbState.nextCycle = null; await maybeStudy(Infinity); return; }
    const market = await getMarket();
    tbState.mode = marketMode(market);
    const minutes = { full: tb.cycleMinutes, extended: tb.extendedCycleMinutes ?? 30, 'crypto-only': tb.cryptoCycleMinutes }[tbState.mode];
    const intervalMin = Math.max(5, Number(minutes) || 15);
    const last = lastTradingbotRun();
    const lastT = last ? Date.parse(last.createdAt) : 0;
    const next = lastT ? lastT + intervalMin * 60_000 : Date.now();
    tbState.nextCycle = new Date(Math.max(next, Date.now())).toISOString();
    // the no-overlap lock covers trading cycles and dev runs alike (both are Hermes)
    if (hermesRunning() || tbStarting) { tbState.note = null; return; }
    const review = await reviewDue(market);
    if (!review && Date.now() < next) { tbState.note = null; await maybeStudy(next - Date.now()); return; }
    if (!paperAccountExists()) { tbState.note = 'no paper account — initialise one on the Paper Desk'; return; }
    if (!resolveHermes()) { tbState.note = 'Hermes not installed'; return; }
    if (!fs.existsSync(TRADINGBOT_MD)) { tbState.note = 'dashboard/tradingbot.md missing'; return; }
    tbState.note = null;
    await createTradingbotRun({ source: 'scheduler', mode: review ? 'review' : tbState.mode });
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
  if (body.studyEnabled !== undefined) {
    if (typeof body.studyEnabled !== 'boolean') throw bad('studyEnabled must be a boolean');
    patch.studyEnabled = body.studyEnabled;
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
  if (!Object.keys(patch).length) throw bad('nothing to update (enabled, studyEnabled, model, cycleMinutes)');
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
  // usage is human-facing: days are Vancouver (PT) calendar days
  const ptDate = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
  const todayStr = ptDate(Date.now());
  const round = x => Math.round(x * 1e6) / 1e6;
  for (const { run } of runs.values()) {
    const engine = run.engine === 'hermes' ? 'hermes' : 'claude';
    const cost = engine === 'claude' && typeof run.costUsd === 'number' ? run.costUsd : 0;
    const tok = run.tokens && typeof run.tokens === 'object' ? run.tokens : null;
    const day = run.createdAt ? ptDate(run.createdAt) : 'unknown';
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

// ---------- Stock Analysis: chart.py (trader-chart skill) + sim overlay ----------
// Every value from a request is validated against an allow-list/regex and passed as its own execFile argv
// element (option values as --flag=value so a leading "-" can never become an option). No shell anywhere.
const CHART_PY = path.join(SKILLS_DIR, 'trader-chart', 'chart.py');
const SIM_PY = path.join(SKILLS_DIR, 'trading-sim', 'sim.py');
const CHART_MISSING = 'trader-chart skill not installed yet (.claude/skills/trader-chart/chart.py)';
const SYMBOL_RE = /^[A-Za-z0-9.^=][A-Za-z0-9.^=\-]{0,19}$/;
const CHART_INTERVALS = ['1m', '5m', '15m', '30m', '1h', '1d', '1wk'];
const CHART_RANGES = ['1d', '5d', '1mo', '3mo', '6mo', '1y', '2y', '5y'];
const DEFAULT_RANGE = { '1m': '1d', '5m': '5d', '15m': '5d', '30m': '1mo', '1h': '1mo', '1d': '6mo', '1wk': '2y' };
const STREAM_RANGE = { '1m': '1d', '5m': '1d', '15m': '5d', '30m': '5d', '1h': '5d', '1d': '5d', '1wk': '1mo' };
const IND_RE = /^(?:sma\d{1,3}|ema\d{1,3}|bb\d{1,3}|rsi\d{1,3}|atr\d{1,3}|vwap|macd)$/;
const INTRADAY = new Set(['1m', '5m', '15m', '30m', '1h']);
const isCryptoSym = s => /-(USD|USDT|USDC|EUR|GBP|CAD|BTC|ETH)$/i.test(s);

// Yahoo stamps the still-forming last bar with the latest trade time (e.g. 03:09:21) instead of its bucket start
// (03:09:00), so every poll would look like a new candle. Snap it onto prev.t + k*step, merging when k == 0.
const INTERVAL_SEC = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '1d': 86400, '1wk': 604800 };
function alignLastBar(bars, interval) {
  const step = INTERVAL_SEC[interval];
  if (!Array.isArray(bars) || bars.length < 2 || !step) return bars;
  const last = bars.at(-1), prev = bars.at(-2);
  const lt = Number(last?.t), pt = Number(prev?.t);
  if (!Number.isFinite(lt) || !Number.isFinite(pt) || lt <= pt) return bars;
  const k = Math.floor((lt - pt) / step);
  if (k >= 1) {
    const bucket = pt + k * step;
    return bucket === lt ? bars : [...bars.slice(0, -1), { ...last, t: bucket }];
  }
  const n = v => (Number.isFinite(Number(v)) ? Number(v) : null);
  const merged = { ...prev, h: Math.max(n(prev.h) ?? -Infinity, n(last.h) ?? -Infinity), l: Math.min(n(prev.l) ?? Infinity, n(last.l) ?? Infinity), c: n(last.c) ?? prev.c, v: (n(prev.v) || 0) + (n(last.v) || 0) };
  return [...bars.slice(0, -2), merged];
}
function chartSymbol(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!SYMBOL_RE.test(s)) throw bad('symbol must match ^[A-Za-z0-9.^=-]{1,20}$ (and not start with "-")');
  return s.toUpperCase();
}
function chartInterval(v, dflt = '1d') {
  const s = v == null || v === '' ? dflt : String(v);
  if (!CHART_INTERVALS.includes(s)) throw bad(`interval must be one of ${CHART_INTERVALS.join(', ')}`);
  return s;
}
function chartRange(v, interval) {
  const s = v == null || v === '' ? DEFAULT_RANGE[interval] : String(v);
  if (!CHART_RANGES.includes(s)) throw bad(`range must be one of ${CHART_RANGES.join(', ')}`);
  return s;
}
function chartInds(v) {
  if (v == null || v === '') return [];
  const list = [...new Set(String(v).split(',').map(x => x.trim().toLowerCase()).filter(Boolean))];
  if (list.length > 12) throw bad('at most 12 indicators');
  for (const x of list) if (!IND_RE.test(x)) throw bad(`unknown indicator: ${x}`);
  return list;
}
/** Runs chart.py; throws HttpError on failure (503 missing, 400 rejected, 502 data/other). */
async function chartPy(args, timeoutMs = 45000) {
  if (!fs.existsSync(CHART_PY)) throw new HttpError(503, CHART_MISSING);
  const r = await runPy(CHART_PY, args, timeoutMs);
  if (r.code === 0 && r.json && typeof r.json === 'object') return r.json;
  const msg = (r.json && (r.json.error || r.json.message)) || r.error || 'chart.py failed';
  throw new HttpError(r.code === 2 ? 400 : 502, String(msg));
}
async function chartData(q) {
  const symbol = chartSymbol(q.get('symbol'));
  const interval = chartInterval(q.get('interval'));
  const range = chartRange(q.get('range'), interval);
  const inds = chartInds(q.get('ind'));
  const prepost = q.get('prepost') == null ? INTRADAY.has(interval) : q.get('prepost') === '1' || q.get('prepost') === 'true';
  const args = inds.length ? ['indicators', symbol, `--interval=${interval}`, `--range=${range}`, `--ind=${inds.join(',')}`] : ['bars', symbol, `--interval=${interval}`, `--range=${range}`];
  if (prepost && INTRADAY.has(interval)) args.push('--prepost');
  const d = await chartPy(args, 60000);
  if (Array.isArray(d.bars)) d.bars = alignLastBar(d.bars, interval);
  return d;
}

// annotations (POST author is always forced to "user")
const ANN_KINDS = new Set(['level', 'marker', 'note']);
const cleanText = (s, n) => String(s).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);
async function addAnnotation(q, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('body must be a JSON object');
  const symbol = chartSymbol(body.symbol ?? q.get('symbol'));
  const kind = body.kind == null ? 'level' : body.kind;
  if (!ANN_KINDS.has(kind)) throw bad('kind must be level, marker or note');
  const price = Number(body.price);
  if (typeof body.price === 'boolean' || !Number.isFinite(price) || price <= 0 || price > 1e9) throw bad('price must be a positive number');
  const args = ['annotate', symbol, `--kind=${kind}`, `--price=${price}`, '--author=user'];
  if (body.time != null && body.time !== '') {
    const t = Number(body.time);
    if (!Number.isInteger(t) || t < 0 || t > 4e9) throw bad('time must be unix seconds');
    args.push(`--time=${t}`);
  }
  if (body.text != null && body.text !== '') {
    if (typeof body.text !== 'string') throw bad('text must be a string');
    const text = cleanText(body.text, 200);
    if (text) args.push(`--text=${text}`);
  }
  if (body.color != null && body.color !== '') {
    if (typeof body.color !== 'string' || !/^[a-z][a-z0-9-]{0,19}$/.test(body.color)) throw bad('color must be a role name (lowercase letters)');
    args.push(`--color=${body.color}`);
  }
  const r = await chartPy(args);
  broadcastGlobal({ type: 'chart', symbol });
  return r;
}
async function deleteAnnotation(q) {
  const symbol = chartSymbol(q.get('symbol'));
  const id = q.get('id');
  const args = ['clear', symbol];
  if (id != null && id !== '') {
    if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(id)) throw bad('id must be an annotation id');
    args.push(`--id=${id}`);
  } else if (q.get('all') !== '1') throw bad('pass id=<annotation id>, or all=1 to clear every annotation for the symbol');
  const r = await chartPy(args);
  broadcastGlobal({ type: 'chart', symbol });
  return r;
}

// sim overlay: stop = 1.5 x ATR14 (daily) bounded 0.5..15%, target = 2R; runs sim.py trade (cached 60s)
const simCache = new Map();
const lastOf = arr => (Array.isArray(arr) ? [...arr].reverse().find(x => x && Number.isFinite(Number(x.v ?? x.value))) : null);
async function chartSim(q) {
  const symbol = chartSymbol(q.get('symbol'));
  const side = q.get('side') || 'long';
  if (side !== 'long' && side !== 'short') throw bad('side must be long or short');
  const horizon = q.get('horizon') || (isCryptoSym(symbol) ? '24h' : '3d');
  if (!/^(day|[1-9]\d?[dh])$/.test(horizon)) throw bad('horizon must be day, Nd or Nh (N 1-99)');
  if (!fs.existsSync(SIM_PY)) throw new HttpError(503, 'trading-sim not installed (.claude/skills/trading-sim/sim.py)');
  const key = `${symbol}|${side}|${horizon}`;
  const hit = simCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  const d = await chartPy(['indicators', symbol, '--interval=1d', '--range=3mo', '--ind=atr14']);
  const bars = Array.isArray(d.bars) ? d.bars : [];
  const entry = Number(d.last?.price) || Number(bars.at(-1)?.c);
  const atrPt = lastOf(d.series?.atr14);
  const atr = atrPt ? Number(atrPt.v ?? atrPt.value) : NaN;
  if (!(entry > 0) || !(atr > 0)) throw new HttpError(502, 'not enough data for ATR-based sim (need price + ATR14)');
  const stopPct = Math.min(15, Math.max(0.5, (1.5 * atr / entry) * 100));
  const dist = entry * stopPct / 100;
  const r4 = x => Math.round(x * 1e4) / 1e4;
  const stop = r4(side === 'long' ? entry - dist : entry + dist);
  const target = r4(side === 'long' ? entry + 2 * dist : entry - 2 * dist);
  const type = isCryptoSym(symbol) ? 'crypto' : 'stock';
  const r = await runPy(SIM_PY, ['trade', symbol, `--entry=${r4(entry)}`, `--stop=${stop}`, `--target=${target}`, `--horizon=${horizon}`, `--type=${type}`, `--side=${side}`, '--paths=4000'], 120000);
  if (!r.json || typeof r.json !== 'object') throw new HttpError(r.code === 2 ? 400 : 502, r.error || 'sim.py failed');
  const value = { symbol, side, horizon, type, params: { entry: r4(entry), stop, target, atr14: r4(atr), stopPct: Math.round(stopPct * 100) / 100, stopAtr: 1.5, targetR: 2 }, result: r.json };
  simCache.set(key, { at: Date.now(), value });
  if (simCache.size > 50) simCache.delete(simCache.keys().next().value);
  return value;
}

// live bars: one shared poller per (symbol, interval), regardless of how many viewers; stops with the last viewer
const chartPollers = new Map();
const MAX_POLLERS = 8, MAX_STREAM_SUBS = 32;
async function pollDelayMs(symbol, session) {
  // chart.py reports last.session: pre|regular|post|closed|24h (24h = crypto)
  if (session === '24h' || session === 'pre' || session === 'regular' || session === 'post') return 5000;
  if (session === 'closed') return 60_000;
  if (isCryptoSym(symbol)) return 5000;
  const m = await getMarket();
  const active = m && (isRegular(m) || isExtended(m) || m.session === 'pre' || m.session === 'post');
  return active ? 5000 : 60_000;
}
async function pollChart(p) {
  if (!p.subs.size) return;
  try {
    if (!fs.existsSync(CHART_PY)) throw new Error(CHART_MISSING);
    const args = ['bars', p.symbol, `--interval=${p.interval}`, `--range=${STREAM_RANGE[p.interval]}`];
    if (INTRADAY.has(p.interval) && !isCryptoSym(p.symbol)) args.push('--prepost');
    const r = await runPy(CHART_PY, args, 30000);
    const bars = Array.isArray(r.json?.bars) ? alignLastBar(r.json.bars, p.interval) : null;
    if (r.code !== 0 || !bars) throw new Error((r.json && r.json.error) || r.error || 'chart.py bars failed');
    const bar = bars.at(-1) || null;
    p.last = { type: 'bar', symbol: p.symbol, interval: p.interval, bar, prev: bars.length > 1 ? bars.at(-2) : null, last: r.json.last ?? null, t: nowIso() };
    for (const res of p.subs) sseWrite(res, p.last);
  } catch (e) {
    for (const res of p.subs) sseWrite(res, { type: 'error', symbol: p.symbol, interval: p.interval, error: String(e.message || e), t: nowIso() });
  }
  if (!p.subs.size) return;
  p.timer = setTimeout(() => pollChart(p), await pollDelayMs(p.symbol, p.last?.last?.session));
  p.timer.unref?.();
}
function chartStream(req, res, q) {
  const symbol = chartSymbol(q.get('symbol'));
  const interval = chartInterval(q.get('interval'), '5m');
  const key = `${symbol}|${interval}`;
  let p = chartPollers.get(key);
  const subsTotal = [...chartPollers.values()].reduce((a, x) => a + x.subs.size, 0);
  if (subsTotal >= MAX_STREAM_SUBS) throw new HttpError(429, 'too many chart streams open');
  if (!p && chartPollers.size >= MAX_POLLERS) throw new HttpError(429, `at most ${MAX_POLLERS} live charts at once — close another chart`);
  openSse(req, res);
  if (!p) {
    p = { symbol, interval, subs: new Set(), timer: null, last: null };
    chartPollers.set(key, p);
    p.subs.add(res);
    pollChart(p);
  } else {
    p.subs.add(res);
    if (p.last) sseWrite(res, p.last);
  }
  const drop = () => {
    p.subs.delete(res);
    if (!p.subs.size) { clearTimeout(p.timer); if (chartPollers.get(key) === p) chartPollers.delete(key); }
  };
  req.on('close', drop); res.on('close', drop);
}

// tradingbot-analysis: a Hermes run that analyses one symbol and writes annotations/analysis — it never trades
const ANALYSIS_PREAMBLE = `You are TradingBot in ANALYSIS-ONLY mode for the human's Stock Analysis tab.
This run must NEVER trade. Do not open, close, add to, reduce, or modify any position, stop or target; do not reset the
account or change rules. The only paper.py commands you may run are the read-only ones: status, market, quote.
Your job: study the chart data below, then record key levels/markers and a written analysis with the chart tool.

Tool use: run every command with the terminal tool in the FOREGROUND and read its output before the next step.
One command per call. Never invent prices. Work from the project root. Commands you may use (full paths):
python3 .claude/skills/trader-chart/chart.py snapshot SYM --json
python3 .claude/skills/trader-chart/chart.py indicators SYM --interval 1d|1h|15m|5m --range 6mo|1mo|5d --ind sma20,sma50,ema9,ema21,rsi14,macd,atr14,bb20,vwap --json
python3 .claude/skills/trader-chart/chart.py levels SYM --json
python3 .claude/skills/trader-chart/chart.py annotations SYM --json
python3 .claude/skills/trader-chart/chart.py annotate SYM --kind level|marker|note --price P [--time UNIX_SECONDS] --text "short label" --author tradingbot --json
python3 .claude/skills/trader-chart/chart.py save-analysis SYM --bias bullish|bearish|neutral --author tradingbot --json --text "ONE line, parts separated by | "
python3 .claude/skills/trading-sim/sim.py trade SYM --entry E --stop S --target T --horizon day|Nd|Nh --type stock|crypto [--side short] --json
python3 .claude/skills/trader-news/news.py --tickers SYM --hours 24 --all --json

Procedure:
1. Read the context (snapshot, levels, ATR-based sim). Optionally check one more timeframe with indicators.
2. Annotate at most 5 key levels (--kind level) and at most 3 markers/notes that matter for the next session(s).
   Keep labels short (e.g. "support: May lows", "R: gap fill"). Do not duplicate existing annotations.
3. Save ONE analysis with save-analysis, as ONE single-line command (flags first, --text last, no line breaks inside it; separate parts with " | "): trend, momentum (RSI/MACD), key levels, volatility (ATR%), what would
   change your mind, and a hypothetical plan (entry zone / invalidation / target) clearly labelled "not an order".
4. Reply with a short summary (<= 12 lines). Times for the human in Vancouver time (PT). Not financial advice.`;
async function createAnalysisRun(body) {
  const symbol = chartSymbol(body.symbol);
  if (body.prompt != null && typeof body.prompt !== 'string') throw bad('prompt must be a string');
  const extra = cleanText(body.prompt || '', 2000);
  if (tbStarting || hermesRunning()) throw new HttpError(409, busyMessage());
  if (!resolveHermes()) throw new HttpError(503, 'Hermes is not installed (expected %LOCALAPPDATA%\\hermes\\bin\\hermes.exe, or set tradingbot.hermesBin in dashboard/config.json)');
  if (!fs.existsSync(CHART_PY)) throw new HttpError(503, CHART_MISSING);
  tbStarting = true;
  try {
    const q = new URLSearchParams({ symbol });
    const [snap, levels, sim] = await Promise.all([
      chartPy(['snapshot', symbol]).catch(e => ({ error: e.message })),
      chartPy(['levels', symbol]).catch(e => ({ error: e.message })),
      chartSim(q).catch(e => ({ error: e.message })),
    ]);
    const j = (o, n) => trunc(JSON.stringify(o), n);
    const ctx = `Symbol: ${symbol}\nNow: ${nowIso()} (Vancouver ${new Date().toLocaleString('en-CA', { timeZone: 'America/Vancouver', hour12: false })} PT)\n\n` +
      `Snapshot (chart.py snapshot --json):\n${j(snap, 9000)}\n\nLevels (chart.py levels --json):\n${j(levels, 5000)}\n\n` +
      `ATR sim, long, stop 1.5x ATR14, target 2R (sim.py trade --json):\n${j(sim, 6000)}`;
    const text = `${ANALYSIS_PREAMBLE}\n\n${extra ? `Question from the human (analysis only, still never trade):\n${extra}\n\n` : ''}Context:\n${ctx}`;
    const tb = config.tradingbot || DEFAULT_TRADINGBOT;
    const run = { id: newId(), kind: 'tradingbot-analysis', symbol, skill: null, routine: null, variation: null, title: `TradingBot analysis · ${symbol}${extra ? ' · ' + snippet(extra, 30) : ''}`, prompt: text,
      engine: 'hermes', source: 'user', model: String(tb.model), provider: String(tb.provider),
      status: 'queued', sessionId: null, createdAt: nowIso(), endedAt: null, costUsd: 0, durationMs: null, tokens: null, activeSkills: [], result: null };
    const st = registerRun(run);
    enqueue(st, text, null);
    return run;
  } finally { tbStarting = false; }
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
  '.ico': 'image/x-icon', '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.map': 'application/json' };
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
    const ext = path.extname(file).toLowerCase();
    // vendored LICENSE / NOTICE files have no extension: serve them as text
    const type = MIME[ext] || (!ext && path.dirname(file) === path.join(PUBLIC, 'vendor') ? 'text/plain; charset=utf-8' : 'application/octet-stream');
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
  if (m === 'POST' && p === '/api/tradingbot/schedule') return sendJson(res, 200, scheduleCycle(await readBody(req)));
  if (m === 'GET' && p === '/api/usage') return sendJson(res, 200, computeUsage());
  if (m === 'GET' && p === '/api/memory') return sendJson(res, 200, await memorySnapshot());
  if (m === 'GET' && p === '/api/research') return sendJson(res, 200, await researchSnapshot());
  if (m === 'POST' && p === '/api/research/study') return sendJson(res, 200, await createStudyRun({ source: 'user' }));
  if (m === 'GET' && p === '/api/mission') return sendJson(res, 200, missionSnapshot());
  if (m === 'POST' && p === '/api/mission') return sendJson(res, 200, updateMission(await readBody(req)));
  if (m === 'GET' && p === '/api/dev') return sendJson(res, 200, await devInfo());
  if (m === 'GET' && p === '/api/dev/diff') {
    const text = await devDiff();
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.end(text);
  }
  if (m === 'POST' && p === '/api/dev/test') { await readBody(req); return sendJson(res, 200, await runDevTests()); }
  if (m === 'POST' && p === '/api/dev/merge') return sendJson(res, 200, await mergeDev(await readBody(req)));
  if (m === 'POST' && p === '/api/dev/discard') return sendJson(res, 200, await discardDev(await readBody(req)));
  if (p === '/api/chart' || p.startsWith('/api/chart/')) {
    const q = url.searchParams;
    if (m === 'GET' && p === '/api/chart') return sendJson(res, 200, await chartData(q));
    if (m === 'GET' && p === '/api/chart/levels') {
      const symbol = chartSymbol(q.get('symbol'));
      const interval = chartInterval(q.get('interval'), '1d');
      return sendJson(res, 200, await chartPy(['levels', symbol, `--interval=${interval}`, `--range=${chartRange(q.get('range') || (interval === '1d' || interval === '1wk' ? '6mo' : null), interval)}`]));
    }
    if (m === 'GET' && p === '/api/chart/snapshot') return sendJson(res, 200, await chartPy(['snapshot', chartSymbol(q.get('symbol'))]));
    if (m === 'GET' && p === '/api/chart/analysis') return sendJson(res, 200, await chartPy(['analysis', chartSymbol(q.get('symbol'))]));
    if (m === 'GET' && p === '/api/chart/sim') return sendJson(res, 200, await chartSim(q));
    if (p === '/api/chart/annotations') {
      if (m === 'GET') return sendJson(res, 200, await chartPy(['annotations', chartSymbol(q.get('symbol'))]));
      if (m === 'POST') return sendJson(res, 200, await addAnnotation(q, await readBody(req)));
      if (m === 'DELETE') return sendJson(res, 200, await deleteAnnotation(q));
    }
    if (m === 'GET' && p === '/api/chart/stream') return chartStream(req, res, q);
    if (['/api/chart', '/api/chart/levels', '/api/chart/snapshot', '/api/chart/analysis', '/api/chart/sim', '/api/chart/annotations', '/api/chart/stream'].includes(p)) return sendJson(res, 405, { error: 'method not allowed' });
    return sendJson(res, 404, { error: 'not found' });
  }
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
    if (!res.headersSent) sendJson(res, code, { ...(e.extra || {}), error: e.message || 'error' });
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
  for (const p of chartPollers.values()) clearTimeout(p.timer);
  for (const st of runs.values()) if (st.proc) { st.stopping = true; killTree(st.proc); }
  setTimeout(() => process.exit(0), 500).unref();
  server.close();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
