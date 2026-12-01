// Pure helpers for Ollama model routing / load-unload (kept separate so tests can import without booting the server).

/** Models the dashboard may load/unload: the configured main + fast model. */
export function managedModels(tb) {
  const main = tb && tb.model ? String(tb.model) : null;
  const fast = tb && tb.fastModel ? String(tb.fastModel) : null;
  return [main && { name: main, role: 'main' }, fast && fast !== main && { name: fast, role: 'fast' }].filter(Boolean);
}

/** Returns the canonical configured name for `model`, or null when it is not the main/fast model. */
export function validateModel(tb, model) {
  if (typeof model !== 'string' || !model) return null;
  const hit = managedModels(tb).find(m => m.name === model || m.name === model + ':latest' || model + ':latest' === m.name);
  return hit ? hit.name : null;
}

const FAST_AGENTS = new Set(['tradingbot', 'phil', 'philpm']);
/** fastModel is used only for automatic scheduled trading cycles of the trading agents; everything else uses the main model. */
export function pickRunModel({ source, kind, agent, tb }) {
  const fast = tb && tb.fastModel ? String(tb.fastModel) : '';
  if (fast && source === 'scheduler' && kind === 'cycle' && FAST_AGENTS.has(agent)) return fast;
  return String(tb.model);
}

/** Merge Ollama /api/tags + /api/ps into rows for the configured models. */
export function modelRows(tb, tags, ps, pinned) {
  const installed = new Map((tags || []).map(m => [m.name || m.model, m]));
  const loaded = new Map((ps || []).map(m => [m.name || m.model, m]));
  return managedModels(tb).map(({ name, role }) => {
    const t = installed.get(name), l = loaded.get(name);
    const size = (l && l.size) || (t && t.size) || 0;
    return { name, role, installed: !!t, loaded: !!l, pinned: pinned.includes(name),
      sizeGb: size ? Math.round(size / 1e8) / 10 : null,
      gpuPct: l && l.size ? Math.round(100 * (l.size_vram || 0) / l.size) : null,
      expiresAt: l ? l.expires_at || null : null };
  });
}
