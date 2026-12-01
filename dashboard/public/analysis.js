// Stock Analysis tab (#analysis): TradingView Lightweight Charts (vendored, Apache-2.0) fed by the trader-chart skill
// through /api/chart*. Candles + volume, overlays, RSI/MACD sub-charts synced on the time scale, levels/annotations as
// price lines, paper fills as markers, live bars over SSE, sim overlay, saved analyses, "Ask TradingBot" (analysis only).
// Optional "TradingView view" swaps in TradingView's own embeddable widget (their delayed data; never read by us).
// All data text reaches the DOM through textContent (h()) or the DOM-only markdown renderer.
import { h, $, clear, FINAL, TZ, TZ_LABEL, fmtNum, fmtCompact, fmtWhenET, api, toast, pnl, signedPct } from './lib.js';
import { createStreamView, renderMarkdown, engineBadge } from './stream.js';
import { onTab, currentTab } from './tabs.js';

const QUICK = ['SPY', 'QQQ', 'AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN', 'META', 'BTC-USD', 'ETH-USD'];
const INTERVALS = [['1m', '1m'], ['5m', '5m'], ['15m', '15m'], ['30m', '30m'], ['1h', '1h'], ['1d', '1D'], ['1wk', '1W']];
const INTRADAY = new Set(['1m', '5m', '15m', '30m', '1h']);
const SYMBOL_RE = /^[A-Za-z0-9.^=][A-Za-z0-9.^=\-]{0,19}$/;
const OVERLAYS = [['sma20', 'SMA 20'], ['sma50', 'SMA 50'], ['ema9', 'EMA 9'], ['ema21', 'EMA 21'], ['vwap', 'VWAP'], ['bb20', 'Bollinger'],
  ['levels', 'Levels'], ['ann', 'Annotations'], ['fills', 'Paper fills'], ['sim', 'Sim lines']];
const PANES = [['rsi', 'RSI'], ['macd', 'MACD'], ['live', 'Live'], ['tv', 'TradingView view']];
const PREF_KEY = 'otd.analysis.v1';

const A = {
  symbol: 'SPY', interval: '1d',
  on: { sma20: true, sma50: true, ema9: false, ema21: false, vwap: true, bb20: false, levels: true, ann: true, fills: true, sim: true, rsi: true, macd: true, live: true, tv: false },
  data: null, times: [], levels: [], annotations: [], analyses: [], snapshot: null, sim: null, paper: null, bot: null, trades: null,
  err: null, loading: false, token: 0, pick: false, hover: false, started: false, es: null, simBusy: false,
};
let ctx = null;
let C = null; // charts + series
let runView = null;
let runId = null;

// ---------------------------------------------------------------- prefs (per-viewer convenience only)
function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREF_KEY) || 'null');
    if (!p || typeof p !== 'object') return;
    if (typeof p.symbol === 'string' && SYMBOL_RE.test(p.symbol)) A.symbol = p.symbol.toUpperCase();
    if (INTERVALS.some(([v]) => v === p.interval)) A.interval = p.interval;
    if (p.on && typeof p.on === 'object') for (const k of Object.keys(A.on)) if (typeof p.on[k] === 'boolean' && k !== 'tv') A.on[k] = p.on[k];
  } catch { /* storage blocked */ }
}
function savePrefs() {
  try { localStorage.setItem(PREF_KEY, JSON.stringify({ symbol: A.symbol, interval: A.interval, on: A.on })); } catch { /* ignore */ }
}

// ---------------------------------------------------------------- colours from the design tokens
function tok(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}
function palette() {
  return {
    bg: tok('--surface', '#11161d'), text: tok('--text-2', '#a3b0bf'), muted: tok('--muted', '#8593a3'), grid: tok('--grid', '#222b37'), axis: tok('--axis', '#3a4656'),
    up: tok('--good', '#0aac23'), down: tok('--bad', '#dc3c3d'), upText: tok('--good-text', '#53c556'), downText: tok('--bad-text', '#f07070'),
    warn: tok('--warn', '#fbb315'), neutral: tok('--neutral', '#5b6878'), accent: tok('--accent', '#f5a524'), blue: tok('--running', '#338ced'),
    teal: tok('--recent', '#00a888'), purple: tok('--b-mcp', '#9887ef'), orange: tok('--b-skill', '#e76624'), slate: tok('--b-file', '#6b7889'),
    font: tok('--font', 'system-ui'),
    // chart chrome (theme options for Lightweight Charts, from the same tokens as the rest of the UI)
    crosshair: tok('--chart-crosshair', '#5d6068'), label: tok('--surface-3', '#202227'), labelText: tok('--text', '#e9e9eb'),
  };
}
// '#rrggbb' + alpha -> rgba() (volume and MACD histogram are washes of the up/down colours)
function withAlpha(hex, a) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex).trim());
  return m ? `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})` : hex;
}
const volColor = (up) => withAlpha(up ? C.P.up : C.P.down, 0.32);
const histColor = (up) => withAlpha(up ? C.P.up : C.P.down, 0.5);
const AUTHOR_COLOR = (P, a) => (a === 'tradingbot' ? P.purple : a === 'claude' ? P.accent : P.blue);
const LEVEL_COLOR = (P, k) => ({ support: P.up, resistance: P.down, pdh: P.slate, pdl: P.slate, pdc: P.slate, '52wh': P.warn, '52wl': P.warn }[k] || P.neutral);

// ---------------------------------------------------------------- time formatting (America/Vancouver)
const dtf = (opts) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, ...opts });
const F = {
  full: dtf({ weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
  day: dtf({ weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }),
  year: dtf({ year: 'numeric' }), month: dtf({ month: 'short' }), dom: dtf({ month: 'short', day: 'numeric' }),
  time: dtf({ hour: 'numeric', minute: '2-digit' }), sec: dtf({ hour: 'numeric', minute: '2-digit', second: '2-digit' }),
};
const toDate = (t) => (typeof t === 'number' ? new Date(t * 1000) : typeof t === 'string' ? new Date(t + 'T12:00:00Z') : new Date(Date.UTC(t.year, t.month - 1, t.day, 12)));
function fmtBarTime(t) {
  const d = toDate(t);
  return INTRADAY.has(A.interval) ? F.full.format(d) + ' ' + TZ_LABEL : F.day.format(d);
}
function tickFmt(t, type) {
  const d = toDate(t);
  switch (type) {
    case 0: return F.year.format(d);
    case 1: return F.month.format(d);
    case 2: return F.dom.format(d);
    case 3: return F.time.format(d);
    case 4: return F.sec.format(d);
    default: return F.dom.format(d);
  }
}

// ---------------------------------------------------------------- data helpers
const num = (v) => (v == null || v === '' || !isFinite(+v) ? null : +v);
function points(arr) { // [{t,v}] | [{time,value}] -> Map(t -> v)
  const m = new Map();
  if (!Array.isArray(arr)) return m;
  for (const p of arr) {
    if (!p || typeof p !== 'object') continue;
    const t = num(p.t ?? p.time), v = num(p.v ?? p.value);
    if (t != null && v != null) m.set(t, v);
  }
  return m;
}
const aligned = (m) => A.times.map((t) => (m.has(t) ? { time: t, value: m.get(t) } : { time: t }));
function snapTime(t) { // last bar time <= t (binary search); null if before the first bar
  const ts = A.times;
  if (!ts.length || t < ts[0]) return null;
  let lo = 0, hi = ts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (ts[mid] <= t) lo = mid; else hi = mid - 1; }
  return ts[lo];
}
function precisionFor(price) {
  const p = Math.abs(price || 0);
  return p >= 1000 ? 2 : p >= 1 ? 2 : p >= 0.01 ? 4 : 6;
}
const listOf = (x, ...keys) => (Array.isArray(x) ? x : x && typeof x === 'object' ? (keys.map((k) => x[k]).find(Array.isArray) || []) : []);
const isCrypto = (s) => /-(USD|USDT|USDC|EUR|GBP|CAD|BTC|ETH)$/i.test(s);

// ---------------------------------------------------------------- init
export function initAnalysis(c) {
  ctx = c;
  loadPrefs();
  runView = createStreamView($('an-stream'), {
    skillTitle: ctx.skillTitle,
    getRun: ctx.getRun,
    onStatus: (id, status) => { renderRunHead(); if (FINAL.has(status)) { loadAnnotations(); loadAnalysis(); loadBot(); } },
  });
  $('an-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('an-symbol').value.trim();
    if (!SYMBOL_RE.test(v)) { toast('Symbol: letters, digits and . ^ = - only (max 20).', 'error'); $('an-symbol').focus(); return; }
    setSymbol(v.toUpperCase());
  });
  renderControls();
  renderAskForm();
  renderAnnotateForm();
  renderSim();
  onTab((t) => {
    if (t === 'analysis') start(); else stopLive();
  });
  if (currentTab() === 'analysis') start();
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopLive(); else if (currentTab() === 'analysis') startLive(); });
}
export function analysisOnRun(run, prev) {
  if (!run || run.kind !== 'tradingbot-analysis') { if (run && run.engine === 'hermes') loadBot(); return; }
  if (run.symbol === A.symbol && (!runId || run.createdAt >= (ctx.getRun(runId)?.createdAt || ''))) {
    if (runId !== run.id) { runId = run.id; runView.open(run); }
    renderRunHead();
  }
  if (prev && !FINAL.has(prev.status) && FINAL.has(run.status) && run.symbol === A.symbol) { loadAnnotations(); loadAnalysis(); }
  if (!prev || FINAL.has(run.status) !== FINAL.has(prev.status)) loadBot();
}
export function analysisOnEvent(ev) {
  if (ev.type === 'chart' && ev.symbol === A.symbol && A.started) loadAnnotations();
  else if (ev.type === 'paper' && A.started) { loadPaper(); loadTrades(); }
  else if (ev.type === 'tradingbot' && ev.state && typeof ev.state === 'object') { A.bot = { ...(A.bot || {}), ...ev.state }; renderAskState(); }
}

function start() {
  if (!A.started) {
    A.started = true;
    if (!ensureCharts()) return;
    loadAll(true);
    loadPaper();
    loadBot();
    loadTrades();
  } else {
    if (A.on.tv) mountTv();
    startLive();
  }
}

// ---------------------------------------------------------------- controls
function tog(key, label, onChange) {
  const b = h('button', { type: 'button', class: 'tog', 'aria-pressed': String(!!A.on[key]), dataset: { k: key }, text: label });
  b.addEventListener('click', () => {
    A.on[key] = !A.on[key];
    b.setAttribute('aria-pressed', String(A.on[key]));
    savePrefs();
    onChange(key);
  });
  return b;
}
function renderControls() {
  const iv = $('an-intervals');
  for (const el of [...iv.querySelectorAll('input,label')]) el.remove();
  for (const [v, label] of INTERVALS) {
    const id = 'an-iv-' + v;
    const inp = h('input', { type: 'radio', name: 'an-iv', id, value: v });
    inp.checked = v === A.interval;
    inp.addEventListener('change', () => { if (inp.checked) setInterval_(v); });
    iv.append(inp, h('label', { for: id, text: label }));
  }
  clear($('an-overlays')).append(...OVERLAYS.map(([k, l]) => tog(k, l, applyVisibility)));
  clear($('an-panes')).append(...PANES.map(([k, l]) => tog(k, l, (key) => {
    if (key === 'live') { if (A.on.live) startLive(); else stopLive(); }
    else if (key === 'tv') { if (A.on.tv) mountTv(); else unmountTv(); }
    else applyVisibility();
  })));
  renderChips();
  $('an-symbol').value = A.symbol;
}
function renderChips() {
  const held = (A.paper?.status?.positions || []).map((p) => String(p.symbol || '').toUpperCase()).filter((s) => SYMBOL_RE.test(s));
  const all = [...new Set([...QUICK, ...held])];
  clear($('an-chips')).append(...all.map((s) => h('button', {
    type: 'button', class: 'an-chip' + (held.includes(s) ? ' held' : ''), 'aria-pressed': String(s === A.symbol),
    title: held.includes(s) ? 'Open paper position' : null, onclick: () => setSymbol(s),
  }, held.includes(s) ? h('span', { class: 'an-held-dot', 'aria-hidden': 'true' }) : null, s, held.includes(s) ? h('span', { class: 'sr-only', text: ' (open position)' }) : null)));
}
function setSymbol(s) {
  if (s === A.symbol && A.data) return;
  A.symbol = s; $('an-symbol').value = s;
  A.sim = null; A.snapshot = null; A.analyses = []; A.annotations = []; A.levels = [];
  savePrefs(); renderChips(); renderSim(); renderSaved(); renderAnnotations(); drawLines(); drawMarkers();
  clear($('an-snapshot')).append(h('p', { class: 'empty', text: 'Loading snapshot…' }));
  runId = null;
  const latest = (ctx.runs?.() || []).find((r) => r.kind === 'tradingbot-analysis' && r.symbol === s);
  if (latest) { runId = latest.id; runView.open(latest); } else runView.open(null, 'No analysis run for ' + s + ' yet.');
  renderRunHead(); renderAskState();
  loadAll(true);
  if (A.on.tv) mountTv();
}
function setInterval_(v) {
  if (v === A.interval) return;
  A.interval = v; savePrefs();
  loadAll(false);
  if (A.on.tv) mountTv();
}

// ---------------------------------------------------------------- charts
function ensureCharts() {
  if (C) return true;
  const LW = window.LightweightCharts;
  if (!LW || typeof LW.createChart !== 'function') {
    showMsg('The chart library did not load (vendor/lightweight-charts.standalone.production.js).');
    return false;
  }
  const P = palette();
  const base = (extra = {}) => ({
    autoSize: true,
    layout: { background: { type: 'solid', color: P.bg }, textColor: P.text, fontFamily: P.font, fontSize: 11, attributionLogo: true },
    grid: { vertLines: { color: P.grid }, horzLines: { color: P.grid } },
    rightPriceScale: { borderColor: P.axis, minimumWidth: 76 },
    timeScale: { borderColor: P.axis, rightOffset: 4, timeVisible: true, secondsVisible: false, tickMarkFormatter: tickFmt },
    crosshair: {
      mode: 0,
      vertLine: { color: P.crosshair, width: 1, style: 3, labelBackgroundColor: P.label },
      horzLine: { color: P.crosshair, width: 1, style: 3, labelBackgroundColor: P.label },
    },
    localization: { locale: 'en-US', timeFormatter: fmtBarTime },
    ...extra,
  });
  const main = LW.createChart($('an-main'), base());
  const rsi = LW.createChart($('an-rsi'), base({ timeScale: { ...base().timeScale, visible: false } }));
  const macd = LW.createChart($('an-macd'), base());
  const line = (chart, color, extra = {}) => chart.addSeries(LW.LineSeries, { color, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, ...extra });
  const candle = main.addSeries(LW.CandlestickSeries, { upColor: P.up, downColor: P.down, borderUpColor: P.up, borderDownColor: P.down, wickUpColor: P.up, wickDownColor: P.down });
  const volume = main.addSeries(LW.HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false });
  main.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
  candle.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.24 } });
  const ov = {
    sma20: line(main, P.blue), sma50: line(main, P.accent), ema9: line(main, P.teal), ema21: line(main, P.orange), vwap: line(main, P.purple, { lineStyle: 2 }),
    bbU: line(main, P.slate, { lineWidth: 1 }), bbM: line(main, P.slate, { lineWidth: 1, lineStyle: 2 }), bbL: line(main, P.slate, { lineWidth: 1 }),
  };
  const rsiLine = line(rsi, P.purple, { lastValueVisible: true });
  rsiLine.createPriceLine({ price: 70, color: P.down, lineStyle: 2, lineWidth: 1, axisLabelVisible: false, title: '70' });
  rsiLine.createPriceLine({ price: 30, color: P.up, lineStyle: 2, lineWidth: 1, axisLabelVisible: false, title: '30' });
  const macdHist = macd.addSeries(LW.HistogramSeries, { priceLineVisible: false, lastValueVisible: false });
  const macdLine = line(macd, P.blue, { lastValueVisible: true });
  const macdSig = line(macd, P.accent);
  const markers = LW.createSeriesMarkers(candle, []);
  C = { LW, P, main, rsi, macd, candle, volume, ov, rsiLine, macdHist, macdLine, macdSig, markers, lines: { levels: [], ann: [], fills: [], sim: [] } };

  // keep the three charts on one time axis (data is padded with whitespace points so logical indexes match)
  const charts = [main, rsi, macd];
  let syncing = false;
  for (const src of charts) {
    src.timeScale().subscribeVisibleLogicalRangeChange((r) => {
      if (syncing || !r) return;
      syncing = true;
      for (const dst of charts) if (dst !== src) { try { dst.timeScale().setVisibleLogicalRange(r); } catch { /* not ready */ } }
      syncing = false;
    });
  }
  main.subscribeCrosshairMove((param) => {
    const bar = param && param.time != null ? param.seriesData.get(candle) : null;
    A.hover = !!bar;
    renderLegend(bar ? { ...bar, time: param.time, volume: param.seriesData.get(volume)?.value } : null);
    for (const [chart, series] of [[rsi, rsiLine], [macd, macdLine]]) {
      try {
        if (bar) { const d = series.data().find((x) => x.time === param.time); if (d && d.value != null) chart.setCrosshairPosition(d.value, param.time, series); else chart.clearCrosshairPosition(); }
        else chart.clearCrosshairPosition();
      } catch { /* optional */ }
    }
  });
  main.subscribeClick((param) => {
    if (!A.pick || !param || !param.point) return;
    const price = candle.coordinateToPrice(param.point.y);
    if (price == null || !isFinite(price)) return;
    A.pick = false; renderPickState();
    const prec = precisionFor(price);
    $('an-ann-price').value = (+price).toFixed(prec);
    $('an-ann-price').dataset.time = param.time != null && typeof param.time === 'number' ? String(param.time) : '';
    $('an-ann-text').focus();
    toast(`Price ${(+price).toFixed(prec)} picked — add a label and press Add.`);
  });
  applyVisibility();
  return true;
}
function applyVisibility() {
  if (!C) return;
  const intraday = INTRADAY.has(A.interval);
  for (const k of ['sma20', 'sma50', 'ema9', 'ema21']) C.ov[k].applyOptions({ visible: !!A.on[k] });
  C.ov.vwap.applyOptions({ visible: !!A.on.vwap && intraday });
  for (const k of ['bbU', 'bbM', 'bbL']) C.ov[k].applyOptions({ visible: !!A.on.bb20 });
  $('an-rsi').hidden = !A.on.rsi;
  $('an-macd').hidden = !A.on.macd;
  // the bottom-most visible chart shows the time axis
  C.main.applyOptions({ timeScale: { visible: !A.on.rsi && !A.on.macd } });
  C.rsi.applyOptions({ timeScale: { visible: A.on.rsi && !A.on.macd } });
  C.macd.applyOptions({ timeScale: { visible: !!A.on.macd } });
  drawLines(); drawMarkers();
}

// ---------------------------------------------------------------- loading
async function loadAll(symbolChanged) {
  const token = ++A.token;
  A.loading = true; A.err = null;
  stopLive();
  $('an-title').textContent = `${A.symbol} · ${INTERVALS.find(([v]) => v === A.interval)?.[1] || A.interval}`;
  $('an-chart-sub').textContent = 'Loading…';
  const inds = ['sma20', 'sma50', 'ema9', 'ema21', 'bb20', 'rsi14', 'macd', 'atr14', ...(INTRADAY.has(A.interval) ? ['vwap'] : [])];
  const q = new URLSearchParams({ symbol: A.symbol, interval: A.interval, ind: inds.join(',') });
  try {
    const d = await api('/api/chart?' + q);
    if (token !== A.token) return;
    A.data = d; showMsg(null);
    setChartData(d);
  } catch (e) {
    if (token !== A.token) return;
    A.data = null; A.err = e.message;
    setChartData(null);
    showMsg(e.status === 503 ? 'Chart data is not available yet: ' + e.message : 'Could not load chart: ' + e.message);
  }
  A.loading = false;
  if (token !== A.token) return;
  renderSub();
  // side panels follow the symbol; a newer load (e.g. an interval click right after a symbol click) must not skip them
  if (symbolChanged || A.metaSym !== A.symbol) { A.metaSym = A.symbol; loadLevels(); loadAnnotations(); loadSnapshot(); loadAnalysis(); loadTrades(); }
  else drawMarkers();
  startLive();
}
function setChartData(d) {
  if (!C) return;
  const bars = (Array.isArray(d?.bars) ? d.bars : [])
    .map((b) => ({ t: num(b.t), o: num(b.o), h: num(b.h), l: num(b.l), c: num(b.c), v: num(b.v) }))
    .filter((b) => b.t != null && b.o != null && b.h != null && b.l != null && b.c != null)
    .sort((a, b) => a.t - b.t)
    .filter((b, i, arr) => i === 0 || b.t !== arr[i - 1].t);
  A.times = bars.map((b) => b.t);
  const P = C.P;
  const prec = precisionFor(bars.at(-1)?.c);
  const pf = { type: 'price', precision: prec, minMove: 1 / 10 ** prec };
  C.candle.applyOptions({ priceFormat: pf });
  for (const s of Object.values(C.ov)) s.applyOptions({ priceFormat: pf });
  C.candle.setData(bars.map((b) => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c })));
  C.volume.setData(bars.map((b) => ({ time: b.t, value: b.v || 0, color: volColor(b.c >= b.o) })));
  const S = d?.series || {};
  for (const k of ['sma20', 'sma50', 'ema9', 'ema21', 'vwap']) C.ov[k].setData(aligned(points(S[k])));
  const bb = S.bb20 && typeof S.bb20 === 'object' ? S.bb20 : {};
  C.ov.bbU.setData(aligned(points(bb.upper))); C.ov.bbM.setData(aligned(points(bb.mid ?? bb.middle))); C.ov.bbL.setData(aligned(points(bb.lower)));
  C.rsiLine.setData(aligned(points(S.rsi14)));
  const m = S.macd && typeof S.macd === 'object' ? S.macd : {};
  C.macdLine.setData(aligned(points(m.macd))); C.macdSig.setData(aligned(points(m.signal)));
  const hist = points(m.hist ?? m.histogram);
  C.macdHist.setData(A.times.map((t) => (hist.has(t) ? { time: t, value: hist.get(t), color: histColor(hist.get(t) >= 0) } : { time: t })));
  C.main.applyOptions({ timeScale: { timeVisible: INTRADAY.has(A.interval) } });
  C.macd.applyOptions({ timeScale: { timeVisible: INTRADAY.has(A.interval) } });
  applyVisibility();
  C.main.timeScale().fitContent();
  const r = C.main.timeScale().getVisibleLogicalRange();
  if (r) { C.rsi.timeScale().setVisibleLogicalRange(r); C.macd.timeScale().setVisibleLogicalRange(r); }
  renderLegend(null);
  void P;
}
async function loadLevels() {
  const sym = A.symbol;
  try { const d = await api('/api/chart/levels?' + new URLSearchParams({ symbol: sym })); if (sym === A.symbol) A.levels = listOf(d, 'levels'); }
  catch { if (sym === A.symbol) A.levels = []; }
  if (sym === A.symbol) { drawLines(); renderAnnotations(); }
}
async function loadAnnotations() {
  const sym = A.symbol;
  try { const d = await api('/api/chart/annotations?' + new URLSearchParams({ symbol: sym })); if (sym === A.symbol) { A.annotations = listOf(d, 'annotations', 'items'); A.annErr = null; } }
  catch (e) { if (sym === A.symbol) { A.annotations = []; A.annErr = e.message; } }
  if (sym === A.symbol) { drawLines(); drawMarkers(); renderAnnotations(); }
}
async function loadSnapshot() {
  const sym = A.symbol;
  const box = $('an-snapshot');
  clear(box).append(h('p', { class: 'empty', text: 'Loading snapshot…' }));
  try { const d = await api('/api/chart/snapshot?' + new URLSearchParams({ symbol: sym })); if (sym !== A.symbol) return; A.snapshot = d; A.snapErr = null; }
  catch (e) { if (sym !== A.symbol) return; A.snapshot = null; A.snapErr = e.message; }
  renderSnapshot();
}
async function loadAnalysis() {
  const sym = A.symbol;
  try { const d = await api('/api/chart/analysis?' + new URLSearchParams({ symbol: sym })); if (sym === A.symbol) { A.analyses = listOf(d, 'analyses', 'items', 'history'); A.anErr = null; } }
  catch (e) { if (sym === A.symbol) { A.analyses = []; A.anErr = e.message; } }
  if (sym === A.symbol) renderSaved();
}
async function loadPaper() {
  try { A.paper = await api('/api/paper'); } catch { A.paper = null; }
  renderChips(); drawLines(); drawMarkers();
}
async function loadTrades() {
  const sym = A.symbol;
  try { const d = await api('/api/chart/trades?' + new URLSearchParams({ symbol: sym })); if (sym === A.symbol) A.trades = d; }
  catch { if (sym === A.symbol) A.trades = null; }
  if (sym !== A.symbol) return;
  renderTrips(); drawLines(); drawMarkers();
}
async function loadBot() {
  try { A.bot = await api('/api/tradingbot'); } catch { /* keep last */ }
  renderAskState();
}

// ---------------------------------------------------------------- price lines + markers
function clearLines(group) {
  for (const pl of C.lines[group]) { try { C.candle.removePriceLine(pl); } catch { /* gone */ } }
  C.lines[group] = [];
}
function addLine(group, price, color, title, style = 2, width = 1) {
  const p = num(price);
  if (p == null || p <= 0) return;
  C.lines[group].push(C.candle.createPriceLine({ price: p, color, lineStyle: style, lineWidth: width, axisLabelVisible: true, title: String(title || '').slice(0, 40) }));
}
function positionFor(sym) {
  return (A.paper?.status?.positions || []).find((p) => String(p.symbol || '').toUpperCase() === sym) || null;
}
function drawLines() {
  if (!C) return;
  const P = C.P;
  for (const g of ['levels', 'ann', 'fills', 'sim']) clearLines(g);
  if (!A.times.length) return;
  if (A.on.levels) for (const l of A.levels) addLine('levels', l.price, LEVEL_COLOR(P, l.kind), String(l.kind || 'level').toUpperCase(), 2, l.strength >= 3 ? 2 : 1);
  if (A.on.ann) for (const a of A.annotations) if ((a.kind || 'level') === 'level') addLine('ann', a.price, AUTHOR_COLOR(P, a.author), `${a.author || 'user'}: ${a.text || 'level'}`, 0, 1);
  if (A.on.fills) {
    const open = (A.trades?.trips || []).filter((t) => t.open && t.symbol === A.symbol);
    if (open.length) {
      for (const t of open) {
        const tag = AGENT_TAG[t.agent] || '';
        addLine('fills', t.entryPrice, P.text, `${tag} entry`.trim(), 0, 1);
        addLine('fills', t.stop, P.down, `${tag} stop`.trim(), 2, 2);
        addLine('fills', t.target, P.up, `${tag} target`.trim(), 2, 2);
      }
    } else if (!A.trades) {
      const pos = positionFor(A.symbol);
      if (pos) {
        addLine('fills', pos.entry, P.text, 'entry', 0, 1);
        addLine('fills', pos.stop, P.down, 'stop', 2, 2);
        addLine('fills', pos.target, P.up, 'target', 2, 2);
      }
    }
  }
  if (A.on.sim && A.sim && A.sim.symbol === A.symbol) {
    const pr = A.sim.params || {};
    addLine('sim', pr.entry, P.accent, 'sim entry', 1, 1);
    addLine('sim', pr.stop, P.downText, 'sim stop', 1, 1);
    addLine('sim', pr.target, P.upText, 'sim target', 1, 1);
  }
}
const AGENT_TAG = { tradingbot: 'TB', 'tradingbot-0dte': '0DTE', phil: 'PHIL' };
function optName(o, short) { // "SPY 734C" or "SPY 734C 11/30"
  if (!o) return '';
  return `${o.underlying} ${o.strike}${o.right}` + (short ? '' : ` ${o.expiry.slice(5, 7)}/${o.expiry.slice(8)}`);
}
function markerText(tr, side) {
  const tag = AGENT_TAG[tr.agent] || '';
  const px = fmtNum(tr.price, precisionFor(tr.price));
  if (tr.occ && String(tr.symbol).toUpperCase() !== A.symbol) return `${tag} ${side.toUpperCase()} ${optName(tr.occ, true)} @ ${px}`; // premium, not underlying price
  return `${tag} ${side.toUpperCase()} ${tr.qty != null ? fmtNum(tr.qty, +tr.qty < 1 ? 4 : 2) + ' ' : ''}@ ${px}`;
}
function tradeSec(t) {
  if (typeof t === 'number') return t > 1e12 ? Math.floor(t / 1000) : t;
  const ms = Date.parse(t);
  return isFinite(ms) ? Math.floor(ms / 1000) : null;
}
function drawMarkers() {
  if (!C) return;
  const P = C.P;
  const out = [];
  if (A.times.length) {
    if (A.on.fills) {
      for (const tr of A.trades?.fills || []) {
        const ts = tradeSec(tr.t); const bt = ts == null ? null : snapTime(ts);
        if (bt == null) continue;
        const side = String(tr.side || '').toLowerCase();
        const up = side === 'buy' || side === 'cover';
        out.push({ time: bt, position: up ? 'belowBar' : 'aboveBar', color: up ? P.up : P.down, shape: up ? 'arrowUp' : 'arrowDown',
          text: markerText(tr, side) });
      }
    }
    if (A.on.ann) {
      for (const a of A.annotations) {
        if (a.kind !== 'marker' && a.kind !== 'note') continue;
        const ts = num(a.time); const bt = ts == null ? null : snapTime(ts);
        if (bt == null) continue;
        out.push({ time: bt, position: 'aboveBar', color: AUTHOR_COLOR(P, a.author), shape: a.kind === 'note' ? 'square' : 'circle', text: String(a.text || a.kind).slice(0, 40) });
      }
    }
  }
  out.sort((a, b) => a.time - b.time);
  try { C.markers.setMarkers(out); } catch (e) { console.warn('markers', e); }
}

// ---------------------------------------------------------------- Bot trades panel
function gotoTrip(t) {
  if (!C || !A.times.length) return;
  const a = tradeSec(t.entryT); if (a == null) return;
  const b = t.exitT ? tradeSec(t.exitT) : null;
  const step = A.times.length > 1 ? Math.max(1, A.times[A.times.length - 1] - A.times[A.times.length - 2]) : 60;
  const pad = Math.max(step * 20, ((b ?? a) - a) * 0.25);
  try { C.main.timeScale().setVisibleRange({ from: a - pad, to: (b ?? a) + pad }); } catch { /* range outside data */ }
}
function renderTrips() {
  const box = $('an-trips');
  if (!box) return;
  clear(box);
  const sub = $('an-trips-sub');
  const trips = A.trades?.trips || [];
  if (sub) sub.textContent = trips.length ? `${trips.length} trip${trips.length === 1 ? '' : 's'} · ${trips.filter((t) => t.open).length} open` : '';
  if (!trips.length) { box.append(h('p', { class: 'empty', text: `No bot trades for ${A.symbol}` })); return; }
  const first = A.times[0];
  const head = ['Agent', 'Symbol', 'Entry', 'Exit', 'Qty', 'P&L', 'Exit reason'];
  const rows = trips.map((t) => {
    const a = tradeSec(t.entryT), b = t.exitT ? tradeSec(t.exitT) : null;
    const out = first != null && a != null && (b ?? a) < first;
    const reasonFull = t.open ? '' : [t.exitTrigger, t.exitReason].filter(Boolean).join(': ');
    const sym = t.occ ? optName(t.occ, false) : t.symbol;
    return h('tr', { class: 'trip-row', tabindex: '0', title: 'Show on chart', onclick: () => gotoTrip(t), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); gotoTrip(t); } } },
      h('td', { text: t.label || t.agent }),
      h('td', { class: 'sym' }, sym, t.side === 'short' ? h('span', { class: 'muted', text: ' short' }) : null, out ? h('span', { class: 'muted', title: 'Outside the loaded chart bars', text: ' · outside chart range' }) : null),
      h('td', { class: 'num', title: t.entryT }, h('div', { text: fmtWhenET(t.entryT) }), h('div', { class: 'muted', text: fmtNum(t.entryPrice, precisionFor(t.entryPrice)) })),
      h('td', { class: 'num', title: t.exitT || '' }, t.open ? h('span', { class: 'muted', text: 'open' }) : [h('div', { text: fmtWhenET(t.exitT) }), h('div', { class: 'muted', text: fmtNum(t.exitPrice, precisionFor(t.exitPrice)) })]),
      h('td', { class: 'num', text: fmtNum(t.qty, Number.isInteger(t.qty) ? 0 : 4) }),
      h('td', { class: 'num' }, t.pnl == null ? '—' : [pnl(t.pnl), h('div', { class: 'muted', text: signedPct(t.pnlPct, 1) })]),
      h('td', { class: 'trip-reason', title: reasonFull }, reasonFull.length > 60 ? reasonFull.slice(0, 57) + '…' : (reasonFull || (t.open ? '' : '—'))));
  });
  box.append(h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
    h('caption', { class: 'sr-only', text: 'Bot trades for ' + A.symbol + ', newest first' }),
    h('thead', null, h('tr', null, head.map((c, i) => h('th', { scope: 'col', class: i >= 2 && i <= 5 ? 'num' : null, text: c })))),
    h('tbody', null, rows))));
}

// ---------------------------------------------------------------- legend + messages
function renderLegend(bar) {
  const box = $('an-legend');
  clear(box);
  let b = bar;
  if (!b && C && A.times.length) {
    const last = C.candle.data().at(-1);
    const vol = C.volume.data().at(-1);
    if (last) b = { ...last, volume: vol?.value };
  }
  if (!b || b.open == null) { box.append(h('span', { class: 'muted', text: A.symbol })); return; }
  const prec = precisionFor(b.close);
  const chg = b.open ? (b.close - b.open) / b.open : 0;
  const tone = b.close > b.open ? 'up' : b.close < b.open ? 'down' : 'flat';
  box.append(
    h('strong', { text: A.symbol }),
    h('span', { class: 'muted', text: fmtBarTime(b.time) }),
    ...[['O', b.open], ['H', b.high], ['L', b.low], ['C', b.close]].map(([k, v]) => h('span', null, h('span', { class: 'muted', text: k + ' ' }), fmtNum(v, prec))),
    b.volume != null ? h('span', null, h('span', { class: 'muted', text: 'V ' }), fmtCompact(b.volume)) : null,
    h('span', { class: 'pnl', dataset: { t: tone } }, (chg >= 0 ? '+' : '−') + Math.abs(chg * 100).toFixed(2) + '%'),
  );
}
function renderSub() {
  const d = A.data;
  if (!d) { $('an-chart-sub').textContent = A.err ? 'No data' : ''; return; }
  const n = A.times.length;
  const last = d.last || {};
  const parts = [`${n} bars`, d.currency ? d.currency : null, last.session ? `session ${last.session}` : null, last.time ? 'last ' + fmtWhenET(typeof last.time === 'number' ? new Date(last.time * 1000).toISOString() : last.time) : null];
  $('an-chart-sub').textContent = parts.filter(Boolean).join(' · ');
}
function showMsg(text) {
  const el = $('an-chart-msg');
  el.hidden = !text; el.textContent = text || '';
}

// ---------------------------------------------------------------- live bars (SSE, shared server-side poller)
function setLive(state, label, title) {
  const el = $('an-live');
  el.dataset.s = state; el.title = title || '';
  $('an-live-label').textContent = label;
}
function startLive() {
  stopLive();
  if (!A.on.live || !A.data || !C || currentTab() !== 'analysis' || document.hidden) { setLive('off', 'Live off'); return; }
  const sym = A.symbol, iv = A.interval;
  const es = new EventSource('/api/chart/stream?' + new URLSearchParams({ symbol: sym, interval: iv }));
  A.es = es;
  setLive('wait', 'Live · connecting');
  es.onmessage = (m) => {
    if (A.es !== es) return;
    let ev; try { ev = JSON.parse(m.data); } catch { return; }
    if (ev.type === 'error') { setLive('err', 'Live · data error', ev.error); return; }
    if (ev.type !== 'bar' || ev.symbol !== sym || ev.interval !== iv || sym !== A.symbol || iv !== A.interval) return;
    applyBar(ev.prev); applyBar(ev.bar);
    setLive('on', 'Live · ' + F.sec.format(new Date()) + ' ' + TZ_LABEL);
  };
  es.onerror = () => { if (A.es === es) setLive('wait', 'Live · reconnecting'); };
}
function stopLive() {
  if (A.es) { A.es.close(); A.es = null; }
  setLive('off', A.on.live ? 'Live paused' : 'Live off');
}
function applyBar(b) {
  if (!b || !C) return;
  const t = num(b.t), o = num(b.o), hi = num(b.h), lo = num(b.l), c = num(b.c);
  if (t == null || o == null || hi == null || lo == null || c == null) return;
  const lastT = A.times.at(-1);
  if (lastT != null && t < lastT) return; // never rewrite older history from the live feed
  try {
    // Yahoo's forming bar often carries only the last price (o=h=l=c): merge into the candle we already have
    let bar = { time: t, open: o, high: hi, low: lo, close: c };
    let vol = num(b.v) || 0;
    if (t === lastT) {
      const cur = C.candle.data().at(-1);
      if (cur && cur.time === t && cur.open != null) bar = { time: t, open: cur.open, high: Math.max(cur.high, hi), low: Math.min(cur.low, lo), close: c };
      const cv = C.volume.data().at(-1);
      if (cv && cv.time === t) vol = Math.max(cv.value || 0, vol);
    }
    C.candle.update(bar);
    C.volume.update({ time: t, value: vol, color: volColor(bar.close >= bar.open) });
    if (lastT == null || t > lastT) {
      A.times.push(t);
      // keep the indicator charts index-aligned with a whitespace point
      for (const s of [C.rsiLine, C.macdLine, C.macdSig, C.macdHist]) { try { s.update({ time: t }); } catch { /* ignore */ } }
    }
    if (!A.hover) renderLegend(null);
  } catch (e) { console.warn('live update', e); }
}

// ---------------------------------------------------------------- side panel: snapshot
function kvRows(obj, limit = 14) {
  const rows = [];
  const walk = (o, prefix) => {
    for (const [k, v] of Object.entries(o)) {
      if (rows.length >= limit) return;
      if (v == null || k === 'text' || k === 'summary' || k === 'annotations' || k === 'analysis' || k === 'analyses') continue;
      if (typeof v === 'object' && !Array.isArray(v)) { if (!prefix) walk(v, k); continue; }
      if (Array.isArray(v)) continue;
      rows.push([prefix ? `${prefix}.${k}` : k, typeof v === 'number' ? fmtNum(v, Math.abs(v) >= 100 ? 2 : Math.abs(v) >= 1 ? 2 : 4) : String(v)]);
    }
  };
  walk(obj, '');
  return rows;
}
function renderSnapshot() {
  const box = clear($('an-snapshot'));
  if (A.snapErr) { box.append(h('p', { class: 'empty', text: A.snapErr })); return; }
  const s = A.snapshot;
  if (!s) { box.append(h('p', { class: 'empty', text: 'No snapshot.' })); return; }
  const text = typeof s.text === 'string' ? s.text : typeof s.summary === 'string' ? s.summary : null;
  if (text) box.append(h('pre', { class: 'an-snap-text', text }));
  const rows = text ? [] : kvRows(s);
  if (rows.length) box.append(h('dl', { class: 'an-kv' }, rows.map(([k, v]) => [h('dt', { text: k }), h('dd', { class: 'mono', text: v })])));
}

// ---------------------------------------------------------------- side panel: sim
function renderSim() {
  const box = clear($('an-sim'));
  const side = h('fieldset', { class: 'seg' }, h('legend', { class: 'sr-only', text: 'Side' }),
    ...['long', 'short'].flatMap((v) => {
      const inp = h('input', { type: 'radio', name: 'an-side', id: 'an-side-' + v, value: v });
      inp.checked = (A.simSide || 'long') === v;
      inp.addEventListener('change', () => { if (inp.checked) A.simSide = v; });
      return [inp, h('label', { for: 'an-side-' + v, text: v === 'long' ? 'Long' : 'Short' })];
    }));
  const hz = h('select', { id: 'an-horizon', class: 'an-select', 'aria-label': 'Horizon' },
    ...['day', '24h', '3d', '5d', '10d'].map((v) => h('option', { value: v, text: v === 'day' ? 'intraday' : v })));
  hz.value = A.simHorizon || (isCrypto(A.symbol) ? '24h' : '3d');
  hz.addEventListener('change', () => { A.simHorizon = hz.value; });
  const btn = h('button', { type: 'button', class: 'btn btn-sm', id: 'an-sim-run', text: A.simBusy ? 'Simulating…' : 'Run simulation' });
  btn.disabled = A.simBusy;
  btn.addEventListener('click', runSim);
  box.append(h('div', { class: 'an-row' }, side, hz, btn));
  const r = A.sim && A.sim.symbol === A.symbol ? A.sim : null;
  if (A.simErr) box.append(h('p', { class: 'empty', text: A.simErr }));
  if (!r) { if (!A.simErr) box.append(h('p', { class: 'hint', text: `Simulates ${A.symbol} from the last price with a 1.5× ATR stop and a 2R target (4,000 paths). Not an order.` })); return; }
  const res = r.result || {};
  const verdict = String(res.verdict || '—').toUpperCase();
  const pct = (v) => (num(v) == null ? '—' : (Math.abs(+v) <= 1 ? (+v * 100).toFixed(1) : (+v).toFixed(1)) + '%');
  const prec = precisionFor(r.params?.entry);
  box.append(
    h('div', { class: 'an-verdict', dataset: { v: verdict === 'TAKE' ? 'take' : 'skip' } },
      h('span', { class: 'an-verdict-v', text: verdict }),
      h('span', { class: 'muted', text: `${r.side} · ${r.horizon} · ${r.type}` })),
    h('dl', { class: 'an-kv' },
      [['Entry', fmtNum(r.params?.entry, prec)], ['Stop', `${fmtNum(r.params?.stop, prec)} (${fmtNum(r.params?.stopPct, 2)}%)`], ['Target (2R)', fmtNum(r.params?.target, prec)],
        ['P(target first)', pct(res.p_target_first)], ['P(stop first)', pct(res.p_stop_first)], ['EV (R)', fmtNum(res.ev_r, 2)],
        ['CVaR 95%', num(res.cvar95_pct) == null ? '—' : fmtNum(res.cvar95_pct, 1) + '%'], ['History fired', res.history?.fired ?? '—']]
        .map(([k, v]) => [h('dt', { text: k }), h('dd', { class: 'mono', text: String(v) })])),
  );
  const reasons = Array.isArray(res.reasons) ? res.reasons : [];
  if (reasons.length) box.append(h('ul', { class: 'an-reasons' }, reasons.slice(0, 6).map((x) => h('li', { text: typeof x === 'string' ? x : JSON.stringify(x) }))));
}
async function runSim() {
  if (A.simBusy) return;
  A.simBusy = true; A.simErr = null; renderSim();
  const sym = A.symbol;
  try {
    const d = await api('/api/chart/sim?' + new URLSearchParams({ symbol: sym, side: A.simSide || 'long', horizon: $('an-horizon')?.value || A.simHorizon || '3d' }));
    if (sym === A.symbol) A.sim = d;
  } catch (e) { if (sym === A.symbol) A.simErr = 'Simulation failed: ' + e.message; }
  A.simBusy = false;
  renderSim(); drawLines();
}

// ---------------------------------------------------------------- side panel: ask TradingBot
function renderAskForm() {
  const box = clear($('an-ask'));
  const ta = h('textarea', { id: 'an-ask-q', rows: '2', maxlength: '2000', placeholder: 'Optional focus, e.g. "is the breakout above the May high holding?"', 'aria-label': 'Question for TradingBot (optional)' });
  const btn = h('button', { type: 'button', class: 'btn btn-primary btn-sm', id: 'an-ask-btn', text: 'Ask TradingBot to analyze' });
  btn.addEventListener('click', ask);
  box.append(ta, h('div', { class: 'an-row' }, btn, h('span', { class: 'hint', id: 'an-ask-hint' })));
  renderAskState();
}
function renderAskState() {
  const btn = $('an-ask-btn'); const hint = $('an-ask-hint');
  if (!btn) return;
  btn.textContent = `Ask TradingBot to analyze ${A.symbol}`;
  const busy = !!A.bot?.running;
  const missing = A.bot && A.bot.hermes && A.bot.hermes.installed === false;
  btn.disabled = busy || missing || A.asking;
  hint.textContent = missing ? 'Hermes is not installed.' : busy ? `TradingBot is busy (${A.bot.runKind || 'a run'}) — one Hermes run at a time.` : 'Writes levels + a saved analysis. Never trades.';
}
async function ask() {
  if (A.asking) return;
  A.asking = true; renderAskState();
  try {
    const prompt = $('an-ask-q').value.trim();
    const run = await api('/api/runs', { method: 'POST', body: { kind: 'tradingbot-analysis', symbol: A.symbol, ...(prompt ? { prompt } : {}) } });
    runId = run.id; runView.open(run); renderRunHead();
    toast(`TradingBot is analyzing ${A.symbol}.`);
  } catch (e) { toast('Could not start analysis: ' + e.message, 'error'); }
  A.asking = false;
  loadBot();
}
function renderRunHead() {
  const box = clear($('an-run-head'));
  const run = runId ? ctx.getRun(runId) : null;
  if (!run) return;
  box.append(h('span', { class: 'pill', dataset: { s: run.status }, text: run.status }), engineBadge(run), h('span', { class: 'muted', text: fmtWhenET(run.createdAt) }));
}

// ---------------------------------------------------------------- side panel: saved analyses
function renderSaved() {
  const box = clear($('an-saved'));
  $('an-saved-sub').textContent = A.analyses.length ? `${A.analyses.length} saved for ${A.symbol}` : '';
  if (A.anErr) { box.append(h('p', { class: 'empty', text: A.anErr })); return; }
  if (!A.analyses.length) { box.append(h('p', { class: 'empty', text: `No saved analyses for ${A.symbol}. Ask TradingBot, or a Claude run can save one with chart.py save-analysis.` })); return; }
  const list = [...A.analyses].sort((a, b) => String(b.t || b.time || b.created || '').localeCompare(String(a.t || a.time || a.created || '')));
  box.append(h('div', { class: 'an-saved-list' }, list.slice(0, 20).map((a) => {
    const when = a.t || a.time || a.created;
    const bias = String(a.bias || 'neutral').toLowerCase();
    return h('details', { class: 'an-saved-item' },
      h('summary', null,
        h('span', { class: 'an-bias', dataset: { b: bias }, text: bias }),
        h('span', { class: 'an-author', dataset: { a: a.author || 'user' }, text: a.author || 'user' }),
        h('span', { class: 'muted', text: when ? fmtWhenET(typeof when === 'number' ? new Date(when * 1000).toISOString() : when) : '' }),
        h('span', { class: 'an-saved-snip', text: String(a.text || '').replace(/\s+/g, ' ').slice(0, 90) })),
      h('div', { class: 'md' }, renderMarkdown(String(a.text || ''))));
  })));
  const first = box.querySelector('details'); if (first) first.open = true;
}

// ---------------------------------------------------------------- side panel: levels & annotations
function renderAnnotateForm() {
  const box = clear($('an-annotate'));
  const kind = h('select', { id: 'an-ann-kind', class: 'an-select', 'aria-label': 'Annotation kind' }, h('option', { value: 'level', text: 'Level' }), h('option', { value: 'marker', text: 'Marker' }), h('option', { value: 'note', text: 'Note' }));
  const price = h('input', { id: 'an-ann-price', class: 'an-input mono', type: 'number', step: 'any', min: '0', placeholder: 'Price', 'aria-label': 'Price' });
  const text = h('input', { id: 'an-ann-text', class: 'an-input', maxlength: '200', placeholder: 'Label, e.g. "support: May low"', 'aria-label': 'Label' });
  const pick = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', id: 'an-pick', 'aria-pressed': 'false', text: 'Pick on chart' });
  pick.addEventListener('click', () => { A.pick = !A.pick; renderPickState(); if (A.pick) toast('Click the chart at the price you want.'); });
  const add = h('button', { type: 'submit', class: 'btn btn-sm', text: 'Add' });
  const form = h('form', { class: 'an-ann-form', autocomplete: 'off' }, kind, price, text, pick, add);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const p = Number(price.value);
    if (!(p > 0)) { toast('Enter a price (or pick one on the chart).', 'error'); price.focus(); return; }
    const body = { symbol: A.symbol, kind: kind.value, price: p, text: text.value.trim() };
    const t = Number(price.dataset.time);
    if (kind.value !== 'level') body.time = Number.isInteger(t) && t > 0 ? t : (A.times.at(-1) ?? undefined);
    add.disabled = true;
    try {
      await api('/api/chart/annotations?' + new URLSearchParams({ symbol: A.symbol }), { method: 'POST', body });
      price.value = ''; price.dataset.time = ''; text.value = '';
      toast('Annotation saved.');
      loadAnnotations();
    } catch (err) { toast('Could not save: ' + err.message, 'error'); }
    add.disabled = false;
  });
  box.append(form);
}
function renderPickState() {
  const b = $('an-pick'); if (!b) return;
  b.setAttribute('aria-pressed', String(A.pick));
  b.textContent = A.pick ? 'Click the chart…' : 'Pick on chart';
  $('an-main').classList.toggle('picking', A.pick);
}
async function delAnnotation(a) {
  try {
    await api('/api/chart/annotations?' + new URLSearchParams({ symbol: A.symbol, id: String(a.id) }), { method: 'DELETE' });
    loadAnnotations();
  } catch (e) { toast('Could not delete: ' + e.message, 'error'); }
}
function renderAnnotations() {
  const box = clear($('an-annotations'));
  if (A.annErr) box.append(h('p', { class: 'empty', text: A.annErr }));
  const P = C ? C.P : palette();
  const rows = [
    ...A.annotations.map((a) => ({ a, own: true })),
    ...A.levels.map((l) => ({ a: { kind: l.kind, price: l.price, text: `${l.kind}${l.touches ? ` · ${l.touches} touch${l.touches === 1 ? '' : 'es'}` : ''}`, author: 'chart.py' }, own: false })),
  ].sort((x, y) => (num(y.a.price) || 0) - (num(x.a.price) || 0));
  if (!rows.length) { if (!A.annErr) box.append(h('p', { class: 'empty', text: 'No levels or annotations yet.' })); return; }
  const prec = precisionFor(num(rows[0].a.price));
  box.append(h('ul', { class: 'an-ann-list' }, rows.map(({ a, own }) => h('li', { class: 'an-ann' },
    h('span', { class: 'an-swatch', 'aria-hidden': 'true', style: `background:${own ? AUTHOR_COLOR(P, a.author) : LEVEL_COLOR(P, a.kind)}` }),
    h('span', { class: 'mono an-ann-price', text: fmtNum(a.price, prec) }),
    h('span', { class: 'an-ann-text' }, h('span', { class: 'an-ann-kind', text: own ? `${a.kind || 'level'} · ${a.author || 'user'}` : 'computed' }), ' ', String(a.text || '')),
    own && a.id != null ? h('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'aria-label': `Delete annotation ${a.text || a.price}`, text: 'Delete', onclick: () => delAnnotation(a) }) : null,
  ))));
}

// ---------------------------------------------------------------- TradingView view (official embed widget, loaded only when toggled on)
const TV_INTERVAL = { '1m': '1', '5m': '5', '15m': '15', '30m': '30', '1h': '60', '1d': 'D', '1wk': 'W' };
const TV_NASDAQ = new Set(['AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN', 'META', 'GOOGL', 'GOOG', 'QQQ', 'AMD', 'NFLX', 'INTC', 'AVGO', 'COST', 'ADBE', 'PEP', 'CSCO', 'PYPL', 'QCOM', 'TXN', 'SMH', 'TQQQ', 'SQQQ', 'MU', 'PLTR', 'COIN', 'MSTR', 'SOFI', 'ARM', 'ABNB', 'MRVL', 'SBUX', 'AMAT', 'LRCX', 'ASML', 'TLT']);
const TV_AMEX = new Set(['SPY', 'IWM', 'DIA', 'GLD', 'SLV', 'XLF', 'XLE', 'XLK', 'XLV', 'XLY', 'XLI', 'XLP', 'XLU', 'XLB', 'XLRE', 'VTI', 'VOO', 'ARKK', 'EEM', 'EFA', 'HYG', 'USO', 'UNG', 'GDX', 'KRE', 'XBI']);
const TV_NYSE = new Set(['JPM', 'BA', 'DIS', 'KO', 'WMT', 'V', 'MA', 'XOM', 'CVX', 'BAC', 'WFC', 'GS', 'UNH', 'JNJ', 'PG', 'HD', 'NKE', 'MCD', 'IBM', 'ORCL', 'CRM', 'T', 'GE', 'F', 'GM', 'UBER', 'SHOP', 'SNOW']);
const TV_SPECIAL = { '^GSPC': 'SP:SPX', '^IXIC': 'NASDAQ:IXIC', '^NDX': 'NASDAQ:NDX', '^DJI': 'DJ:DJI', '^VIX': 'CBOE:VIX', '^RUT': 'TVC:RUT',
  'ES=F': 'CME_MINI:ES1!', 'NQ=F': 'CME_MINI:NQ1!', 'YM=F': 'CBOT_MINI:YM1!', 'RTY=F': 'CME_MINI:RTY1!', 'CL=F': 'NYMEX:CL1!', 'GC=F': 'COMEX:GC1!', 'SI=F': 'COMEX:SI1!' };
export function tvSymbol(sym) {
  const s = String(sym || '').toUpperCase();
  if (TV_SPECIAL[s]) return TV_SPECIAL[s];
  const cr = s.match(/^([A-Z0-9]+)-(USD|USDT|USDC|EUR|GBP|CAD|BTC|ETH)$/);
  if (cr) return (cr[1] === 'BTC' && cr[2] === 'USD' ? 'BITSTAMP:' : 'COINBASE:') + cr[1] + cr[2];
  if (TV_NASDAQ.has(s)) return 'NASDAQ:' + s;
  if (TV_AMEX.has(s)) return 'AMEX:' + s;
  if (TV_NYSE.has(s)) return 'NYSE:' + s;
  return s.replace(/^\^/, '');
}
function mountTv() {
  $('an-charts').hidden = true; $('an-legend').hidden = true;
  $('an-tv').hidden = false;
  const box = clear($('an-tv-box'));
  const cfg = { autosize: true, symbol: tvSymbol(A.symbol), interval: TV_INTERVAL[A.interval] || 'D', timezone: 'America/Vancouver', theme: 'dark', style: '1', locale: 'en',
    allow_symbol_change: false, calendar: false, support_host: 'https://www.tradingview.com' };
  const wrap = h('div', { class: 'tradingview-widget-container', style: 'height:100%;width:100%' },
    h('div', { class: 'tradingview-widget-container__widget', style: 'height:calc(100% - 24px);width:100%' }),
    h('div', { class: 'tradingview-widget-copyright' }, h('a', { href: 'https://www.tradingview.com/', rel: 'noopener nofollow', target: '_blank', text: 'Chart by TradingView' })));
  const script = document.createElement('script');
  script.type = 'text/javascript';
  script.async = true;
  script.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
  script.textContent = JSON.stringify(cfg); // the widget reads its config from its own script element
  script.onerror = () => { clear(box).append(h('p', { class: 'empty', text: 'TradingView widget could not load (offline?). Turn the toggle off to use the built-in chart.' })); };
  wrap.append(script);
  box.append(wrap);
}
function unmountTv() {
  clear($('an-tv-box'));
  $('an-tv').hidden = true;
  $('an-charts').hidden = false; $('an-legend').hidden = false;
}

// ---------------------------------------------------------------- command palette entry points (same code paths as the page)
export function analysisSymbol() { return A.symbol; }
export function heldSymbols() { return (A.paper?.status?.positions || []).map((p) => String(p.symbol || '').toUpperCase()).filter((s) => SYMBOL_RE.test(s)); }
export const QUICK_SYMBOLS = QUICK;
export const isSymbol = (s) => SYMBOL_RE.test(String(s || ''));
// open a symbol in Stock analysis; goTo switches the page (which starts the charts) first
export function openSymbol(sym, goTo) {
  const s = String(sym || '').trim().toUpperCase();
  if (!SYMBOL_RE.test(s)) { toast('Symbol: letters, digits and . ^ = - only (max 20).', 'error'); return false; }
  if (!A.started) { A.symbol = s; savePrefs(); goTo('analysis'); renderChips(); $('an-symbol').value = s; return true; }
  goTo('analysis');
  setSymbol(s);
  return true;
}
// "Ask TradingBot to analyze SYMBOL": the same request as the Ask button
export function askAnalyze(sym, goTo) {
  if (!openSymbol(sym, goTo)) return;
  if (A.bot?.running) { toast(`TradingBot is busy (${A.bot.runKind || 'a run'}) — one Hermes run at a time.`, 'error'); return; }
  if (A.bot && A.bot.hermes && A.bot.hermes.installed === false) { toast('Hermes is not installed.', 'error'); return; }
  ask();
}
