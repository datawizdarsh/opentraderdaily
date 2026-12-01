// Pure helpers for the Claude-brain / Hermes-worker split (kept separate so tests can import without booting the server).

/** Kinds of runs the `brain` switch applies to (cycles, review, study). Everything else keeps its own engine. */
const BRAIN_KINDS = new Set(['tradingbot', 'phil', 'phil-pm', 'tradingbot-study']);
const HERMES_ONLY = new Set(['hermes-dev', 'tradingbot-analysis', 'hermes-task']);

/** Engine for a run kind: 'claude' for trading cycles/study/review when cfg.brain === 'claude'; Hermes otherwise.
 *  Crypto-only cycles (mode 'crypto-only') of tradingbot/phil always stay on Hermes alone to save Claude spend. */
export function pickEngine(kind, cfg, mode = null) {
  if (BRAIN_KINDS.has(kind)) {
    if (!cfg || cfg.brain !== 'claude') return 'hermes';
    if (mode === 'crypto-only' && (kind === 'tradingbot' || kind === 'phil')) return 'hermes';
    return 'claude';
  }
  if (HERMES_ONLY.has(kind)) return 'hermes';
  return 'claude'; // skill / routine / free / orchestrate
}
export const isBrainKind = kind => BRAIN_KINDS.has(kind);

/** Claude model for a brain run: study sessions (research/summaries, never trade) use studyClaudeModel (haiku); cycles/review use claudeModel (sonnet). */
export const brainModel = (cfg, kind = null) => String(kind === 'tradingbot-study' ? (cfg && cfg.studyClaudeModel) || 'haiku' : (cfg && cfg.claudeModel) || 'sonnet');
/** {engine, model} for a run: model is the Claude model for the claude engine, null for Hermes. */
export function pickBrain(kind, cfg, mode = null) {
  const engine = pickEngine(kind, cfg, mode);
  return { engine, model: engine === 'claude' && isBrainKind(kind) ? brainModel(cfg, kind) : null };
}
/** Wall-clock cap (minutes) of a brain run: at least 25. */
export const brainCapMinutes = cfg => Math.min(600, Math.max(25, Number(cfg && cfg.cycleTimeoutMinutes) || 0));

const SCRIPT_RE = /(?:paper|phil_pm)\.py\b/gi;
const TRADE_SUBS = new Set(['buy', 'sell', 'short', 'cover', 'close', 'modify', 'rules', 'init', 'bet']);
/** True when a terminal command runs paper.py / phil_pm.py (or a dashboard/agents wrapper) with an order-changing subcommand. */
export function isWorkerTradeCommand(text) {
  const s = String(text ?? '').replace(/\\r|\\n/g, '\n');
  let m;
  SCRIPT_RE.lastIndex = 0;
  while ((m = SCRIPT_RE.exec(s))) {
    const seg = s.slice(m.index + m[0].length).split(/[;&|\r\n]/)[0];
    for (let tok of seg.split(/\s+/)) {
      tok = tok.replace(/^[\\"'`(]+|[\\"'`})\],]+$/g, '');
      if (!tok || tok.startsWith('-')) continue;
      if (TRADE_SUBS.has(tok.toLowerCase())) return true;
      break; // first positional = the subcommand
    }
  }
  return false;
}

export const WORKER_PREAMBLE = name => `You are Hermes, the worker for ${name}. Claude is the decision-maker. Do exactly the task below and reply with the facts/results only, concise. You may read data, run quotes/scans/charts/research, run sim.py, and add memory notes. If useful, read the latest research brief via: python .claude/skills/trading-research/research.py brief show You must NOT place, change or close any trade or bet: never run paper.py buy/sell/short/cover/close/modify/rules/init or phil_pm.py bet/close/init/rules (or their wrappers). If the task asks for that, refuse and say so.`;

export const DELEGATE_HOWTO = id => `You are the thinking brain for this agent; Hermes (a local model) is your worker. Delegate chores to save your tokens: gathering quotes/news/scans, running sim.py with the 5-minute budget, summarizing research, drafting memory notes. Call: python dashboard/hermes_task.py --agent ${id} "<precise task with exact commands and what to report back>" (Bash timeout 600000). One clear task per call; give exact commands; ask for numbers, not opinions. Check anything a trade depends on yourself (one quote/status call) before acting. YOU make every decision and place every paper order yourself with the commands in your persona — never ask Hermes to trade. If Hermes fails or times out, do the step yourself or skip the trade.`;

/** Account rules appended to a worker prompt so Hermes hits the right account. */
export function workerAccountRules(id) {
  if (id === 'phil') return "Account rules: use ONLY dashboard/agents/phil/paper.py and dashboard/agents/phil/memory.py. Never call .claude/skills/trader-paper/paper.py, trading-memory/memory.py or phil_pm.py directly (another agent's account).";
  if (id === 'philpm') return "Account rules: use ONLY dashboard/agents/philpm/phil_pm.py and dashboard/agents/philpm/memory.py. Never call .claude/skills/trader-paper/paper.py, trading-memory/memory.py or phil-polymarket/phil_pm.py directly (another agent's account).";
  return '';
}

// ---- Claude spend cap ----
/** {paused, totalUsd, capUsd, message} for a cumulative spend and a cap (cap <= 0 / invalid disables the pause). */
export function spendState(totalUsd, capUsd) {
  const total = Math.max(0, Number(totalUsd) || 0);
  const cap = Number(capUsd);
  const capOk = Number.isFinite(cap) && cap > 0;
  const paused = capOk && total >= cap;
  const fmt = n => (Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return { paused, totalUsd: Math.round(total * 1e6) / 1e6, capUsd: capOk ? cap : null,
    message: paused ? `Claude spend cap reached ($${fmt(total)} of $${fmt(cap)}) — paused` : null };
}
/** Validates a new cap from a request. Returns the number or throws Error with the reason. */
export function validateSpendCap(value, spentUsd) {
  const n = typeof value === 'number' ? value : NaN;
  if (!Number.isFinite(n) || n <= 0 || n > 100000) throw new Error('claudeSpendCapUsd must be a number between 0 and 100000');
  const spent = Number(spentUsd) || 0;
  if (n <= spent) throw new Error(`claudeSpendCapUsd must be higher than the current spend ($${spent.toFixed(2)}) — or reset the counter`);
  return n;
}
