// Paper desk hero: fills the weekly-mission banner from GET /api/paper and /api/mission. Counters roll once on first fill only.
import { api } from './lib.js';

const $ = (id) => document.getElementById(id);
const money = (v) => '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
let rolled = false;

function roll(el, text) {
  if (rolled) { el.textContent = text; return; }
  el.textContent = '';
  const wrap = document.createElement('span'); wrap.className = 'roll';
  [...text].forEach((ch, i) => {
    if (!/\d/.test(ch)) { wrap.append(ch); return; }
    const d = document.createElement('span'); d.className = 'd';
    for (let n = 0; n <= 19; n++) { const x = document.createElement('span'); x.textContent = n % 10; d.append(x); }
    d.style.transitionDelay = (0.8 + i * 0.05) + 's';
    wrap.append(d);
    requestAnimationFrame(() => requestAnimationFrame(() => { d.style.transform = `translateY(-${(10 + +ch) * 1.1}em)`; }));
  });
  el.append(wrap);
  setTimeout(() => { el.textContent = text; }, 3200); // swap back to plain text so screen readers and copy work
}

async function fill() {
  let p, m;
  try { [p, m] = await Promise.all([api('/api/paper'), api('/api/mission').catch(() => null)]); } catch { return; }
  const a = p?.status?.account; if (!a) return;
  const text = m?.mission?.text || '';
  const tm = text.match(/from \$(\d+) to \$(\d+)/i);
  const target = tm ? +tm[2] : a.start_balance * 1.2;
  const ends = (text.match(/→\s*(\w{3} \d{4}-\d{2}-\d{2})[^(]*\(([^)]+)\)/) || [])[2];
  const open = p.status.positions.length;
  $('hero-chip').textContent = `Paper only · ${open} position${open === 1 ? '' : 's'} open`;
  $('hero-togo').textContent = a.equity >= target ? 'target reached' : `${money(target - a.equity)} to go`;
  $('hero-p').textContent = `Grow $${a.start_balance} to $${target}${ends ? ` by Friday ${ends}` : ''}. Hard rules always win: $${a.halt_level} halt, −10% daily limit.`;
  roll($('hero-eq'), money(a.equity));
  const pnl = $('hero-pnl');
  roll(pnl, (a.total_pnl < 0 ? '−' : '+') + money(a.total_pnl));
  pnl.style.color = a.total_pnl < 0 ? 'var(--bad-text)' : 'var(--good-text)';
  $('hero-pnl-l').textContent = `total P&L · ${a.total_pnl_pct > 0 ? '+' : ''}${a.total_pnl_pct}%`;
  roll($('hero-cash'), money(a.cash));
  rolled = true;
  const pct = Math.max(0, Math.min(100, (a.equity / target) * 100));
  $('hero-pct').textContent = Math.round(pct) + '%';
  $('hero-pct-l').textContent = `of $${target} target`;
  setTimeout(() => { $('hero-ring').style.strokeDasharray = `${pct} 100`; }, 500);
  const g = $('hero-gauge');
  g.querySelectorAll('.orbit').forEach((o) => o.remove());
  p.status.positions.slice(0, 8).forEach((pos, i, arr) => {
    const ang = (-90 + (360 / arr.length) * i) * Math.PI / 180;
    const o = document.createElement('span'); o.className = 'orbit';
    o.textContent = pos.symbol.replace(/-USD$/, '').slice(0, 5);
    o.title = `${pos.symbol} ${pos.unrealized_pct > 0 ? '+' : ''}${pos.unrealized_pct}%`;
    o.style.left = `${50 + 50 * Math.cos(ang)}%`; o.style.top = `${50 + 50 * Math.sin(ang)}%`;
    o.style.animationDelay = `${0.9 + i * 0.08}s`;
    g.append(o);
  });
}
$('hero-bot').addEventListener('click', () => $('bot-h')?.closest('section')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
fill();
setInterval(() => { if (!$('panel-paper')?.hidden) fill(); }, 60_000);
