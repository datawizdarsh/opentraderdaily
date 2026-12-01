// Computes what Claude Code sessions on this project have cost, from Claude Code's
// local session logs (<CLAUDE_CONFIG_DIR or ~/.claude>/projects). Standalone, zero deps.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

// API list prices cached 2026-11; subscription plans are billed differently, so this is
// API-equivalent cost. USD per 1M tokens: [input, output, cache read].
export const PRICES = {
  'claude-opus-5-5': [4, 20, 0.2],
  'claude-sonnet-5-5': [2, 10, 0.1],
  'claude-haiku-5-5': [0.1, 0.5, 0.01],
  'claude-fable-5-2': [8, 40, 0.2],
  'claude-opus-5': [5, 25, 0.5],
  'claude-opus-4-8': [5, 25, 0.5],
  'claude-opus-4-7': [5, 25, 0.5],
  'claude-opus-4-6': [5, 25, 0.5],
  'claude-sonnet-5': [2, 10, 0.2],
  'claude-sonnet-4-6': [3, 15, 0.3],
  'claude-haiku-4-5': [1, 5, 0.1],
};
// cache write: 5m = 1.25x input, 1h = 2x input
const PRICE_KEYS = Object.keys(PRICES).sort((a, b) => b.length - a.length);

export function priceFor(model) {
  const m = String(model || '').replace(/-\d{8}$/, '');
  for (const k of PRICE_KEYS) {
    if (m === k || m.startsWith(k + '-')) return PRICES[k];
  }
  return null;
}

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(MODULE_DIR, '..');
const slugify = (p) => p.replace(/[:\\/]/g, '-');
const PROJECT_SLUG = slugify(REPO);
const PARENT_SLUG = slugify(path.dirname(REPO));
const NEEDLE = path.basename(REPO).toLowerCase();

const dayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit',
});
const vanDay = (ts) => {
  const d = new Date(ts);
  return isNaN(d) ? null : dayFmt.format(d);
};

const fileCache = new Map(); // path -> { key, data }

function userText(msg) {
  const c = msg && msg.content;
  let t = null;
  if (typeof c === 'string') t = c;
  else if (Array.isArray(c)) {
    const p = c.find((x) => x && x.type === 'text' && typeof x.text === 'string');
    t = p ? p.text : null;
  }
  if (!t) return null;
  t = t.replace(/\s+/g, ' ').trim();
  if (!t || t.startsWith('<')) return null;
  return t.slice(0, 80);
}

async function parseFile(file) {
  const out = { records: [], cwdMatch: false, mentions: 0, title: null, firstTs: null, lastTs: null };
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  const seen = new Set();
  for await (const line of rl) {
    if (!line) continue;
    const low = line.toLowerCase();
    let at = low.indexOf(NEEDLE);
    while (at !== -1) { out.mentions++; at = low.indexOf(NEEDLE, at + NEEDLE.length); }
    let j;
    try { j = JSON.parse(line); } catch { continue; }
    if (!j || typeof j !== 'object') continue;
    if (typeof j.cwd === 'string' && j.cwd.toLowerCase().includes(NEEDLE)) out.cwdMatch = true;
    if (j.timestamp) {
      if (!out.firstTs || j.timestamp < out.firstTs) out.firstTs = j.timestamp;
      if (!out.lastTs || j.timestamp > out.lastTs) out.lastTs = j.timestamp;
    }
    if (j.type === 'user' && !out.title && !j.isMeta && !j.isSidechain) {
      const t = userText(j.message);
      if (t) out.title = t;
    }
    if (j.type !== 'assistant') continue;
    const m = j.message;
    const u = m && m.usage;
    if (!u || !m.model || m.model === '<synthetic>') continue;
    const id = m.id || j.requestId;
    if (id) { if (seen.has(id)) continue; seen.add(id); }
    const cc = u.cache_creation || {};
    const total = Number(u.cache_creation_input_tokens) || 0;
    let w5 = Number(cc.ephemeral_5m_input_tokens) || 0;
    const w1 = Number(cc.ephemeral_1h_input_tokens) || 0;
    if (!w5 && !w1) w5 = total;
    out.records.push({
      id: id || null, ts: j.timestamp || null, model: m.model,
      input: Number(u.input_tokens) || 0, output: Number(u.output_tokens) || 0,
      cacheRead: Number(u.cache_read_input_tokens) || 0, w5, w1,
    });
  }
  return out;
}

async function loadFile(file) {
  let st;
  try { st = await fs.promises.stat(file); } catch { return null; }
  const key = `${st.mtimeMs}:${st.size}`;
  const hit = fileCache.get(file);
  if (hit && hit.key === key) return hit.data;
  let data;
  try { data = await parseFile(file); } catch { return null; }
  fileCache.set(file, { key, data });
  return data;
}

async function listJsonl(dir) {
  try {
    return (await fs.promises.readdir(dir)).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(dir, f));
  } catch { return []; }
}

const emptyTok = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, total: 0 });
function addTok(t, r) {
  t.input += r.input; t.output += r.output; t.cacheRead += r.cacheRead;
  t.cacheWrite5m += r.w5; t.cacheWrite1h += r.w1;
  t.total += r.input + r.output + r.cacheRead + r.w5 + r.w1;
}
function recCost(r) {
  const p = priceFor(r.model);
  if (!p) return null;
  return (r.input * p[0] + r.output * p[1] + r.cacheRead * p[2] + r.w5 * p[0] * 1.25 + r.w1 * p[0] * 2) / 1e6;
}
const round = (n) => Math.round(n * 1e6) / 1e6;

export async function claudeCodeUsage({ projectsDir, now } = {}) {
  const base = projectsDir || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  const nowD = now ? new Date(now) : new Date();
  let dirs = [];
  try { dirs = await fs.promises.readdir(base); } catch { /* none */ }

  const sessions = [];
  for (const d of dirs) {
    const isProj = d === PROJECT_SLUG || d.endsWith('-' + NEEDLE);
    const isParent = d === PARENT_SLUG;
    if (!isProj && !isParent) continue;
    const dir = path.join(base, d);
    for (const f of await listJsonl(dir)) {
      const data = await loadFile(f);
      if (!data) continue;
      if (!isProj && !(data.cwdMatch || data.mentions >= 20)) continue;
      const sessionId = path.basename(f, '.jsonl');
      const subs = [];
      for (const s of await listJsonl(path.join(dir, sessionId, 'subagents'))) {
        const sd = await loadFile(s);
        if (sd) subs.push(sd);
      }
      sessions.push({ sessionId, data, subs });
    }
  }

  const totals = { costUsd: 0, tokens: emptyTok(), responses: 0, sessions: 0 };
  const byModel = new Map();
  const byDay = new Map();
  const unpriced = new Set();
  const bySession = [];
  const seenIds = new Set();
  const todayKey = vanDay(nowD);

  for (const s of sessions) {
    const sess = { sessionId: s.sessionId, title: s.data.title || null, start: s.data.firstTs, end: s.data.lastTs,
      costUsd: 0, tokens_total: 0, responses: 0, subagentCostUsd: 0 };
    const groups = [[s.data, false], ...s.subs.map((x) => [x, true])];
    for (const [fd, isSub] of groups) {
      if (isSub) {
        if (fd.firstTs && (!sess.start || fd.firstTs < sess.start)) sess.start = fd.firstTs;
        if (fd.lastTs && (!sess.end || fd.lastTs > sess.end)) sess.end = fd.lastTs;
      }
      for (const r of fd.records) {
        if (r.id) { if (seenIds.has(r.id)) continue; seenIds.add(r.id); }
        const c = recCost(r);
        const mk = r.model.replace(/-\d{8}$/, '');
        if (c === null) unpriced.add(mk);
        const tt = r.input + r.output + r.cacheRead + r.w5 + r.w1;
        totals.responses++; addTok(totals.tokens, r);
        if (c !== null) totals.costUsd += c;
        let bm = byModel.get(mk);
        if (!bm) byModel.set(mk, bm = { model: mk, costUsd: c === null ? null : 0, tokens: emptyTok(), responses: 0 });
        bm.responses++; addTok(bm.tokens, r);
        if (c !== null && bm.costUsd !== null) bm.costUsd += c;
        const day = vanDay(r.ts);
        if (day) {
          let bd = byDay.get(day);
          if (!bd) byDay.set(day, bd = { date: day, costUsd: 0, tokens_total: 0, responses: 0 });
          bd.responses++; bd.tokens_total += tt; if (c !== null) bd.costUsd += c;
        }
        sess.responses++; sess.tokens_total += tt;
        if (c !== null) { sess.costUsd += c; if (isSub) sess.subagentCostUsd += c; }
      }
    }
    if (sess.responses) bySession.push(sess);
  }
  totals.sessions = bySession.length;
  totals.costUsd = round(totals.costUsd);
  const td = byDay.get(todayKey);
  const days = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => ({ ...d, costUsd: round(d.costUsd) }));
  bySession.sort((a, b) => String(b.end || '').localeCompare(String(a.end || '')));
  return {
    generated: nowD.toISOString(),
    source: 'claude-code-logs',
    note: 'API-equivalent at list prices; subscription billing differs',
    totals,
    byModel: [...byModel.values()].map((m) => ({ ...m, costUsd: m.costUsd === null ? null : round(m.costUsd) }))
      .sort((a, b) => (b.costUsd || 0) - (a.costUsd || 0)),
    byDay: days,
    bySession: bySession.slice(0, 50).map((s) => ({ ...s, costUsd: round(s.costUsd), subagentCostUsd: round(s.subagentCostUsd) })),
    today: { costUsd: td ? round(td.costUsd) : 0, tokens_total: td ? td.tokens_total : 0 },
    unpriced_models: [...unpriced].sort(),
  };
}

export const _internals = { fileCache, PROJECT_SLUG, PARENT_SLUG };
