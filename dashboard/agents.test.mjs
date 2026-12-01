// Integration test for the multi-agent API (TradingBot, Phil, Phil · Polymarket).
// Boots an isolated server on a spare port with every data dir in a temp folder and all schedules OFF,
// so it never touches trader/, never starts a Hermes run and never places a trade.
// Run: node --test dashboard/agents.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DASH = path.dirname(fileURLToPath(import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'otd-agents-'));
const PORT = 4800 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;
const dir = (n) => path.join(TMP, n);
fs.writeFileSync(dir('config.json'), JSON.stringify({
  port: PORT, tradingbot: { enabled: false, studyEnabled: false }, phil: { enabled: false }, philpm: { enabled: false },
}));
const env = {
  ...process.env, OTD_PORT: String(PORT), OTD_CONFIG: dir('config.json'), OTD_RUNS_DIR: dir('runs'),
  TRADER_PAPER_DIR: dir('paper'), TRADER_MEMORY_DIR: dir('memory'), TRADER_MISSION_FILE: dir('mission.json'),
  TRADER_PHIL_PAPER_DIR: dir('paper-phil'), TRADER_PHIL_MEMORY_DIR: dir('memory-phil'),
  TRADER_PHIL_PM_DIR: dir('phil-pm'), TRADER_PHIL_PM_MEMORY_DIR: dir('memory-phil-pm'), TRADER_PHIL_PM_PAPER_DIR: dir('paper-phil-pm-none'),
};
delete env.CLAUDECODE;

let srv;
test.before(async () => {
  fs.mkdirSync(dir('runs'), { recursive: true });
  srv = spawn(process.execPath, [path.join(DASH, 'server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  srv.stderr.on('data', () => {});
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 20000);
    srv.stdout.on('data', (b) => { if (String(b).includes('OpenTraderDaily dashboard')) { clearTimeout(t); resolve(); } });
    srv.on('exit', (c) => reject(new Error('server exited ' + c)));
  });
});
test.after(() => {
  srv?.kill();
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* Windows may hold a handle briefly */ }
});

async function call(p, opts = {}) {
  const r = await fetch(BASE + p, { method: opts.method || 'GET', headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  let json = null;
  try { json = await r.json(); } catch { /* html */ }
  return { status: r.status, json };
}

test('unknown or wrong-type agent ids are rejected', async () => {
  assert.equal((await call('/api/paper?agent=nope')).status, 400);
  assert.equal((await call('/api/paper?agent=philpm')).status, 400); // Polymarket agent has no paper.py account
  assert.equal((await call('/api/tradingbot?agent=__proto__')).status, 400);
  assert.equal((await call('/api/tradingbot/cycle?agent=nope', { method: 'POST', body: {} })).status, 400);
  assert.equal((await call('/api/tradingbot/cycle?agent=phil', { method: 'POST', body: { agent: 'tradingbot' } })).status, 400);
});

test("Phil's paper account is separate from TradingBot's", async () => {
  let r = await call('/api/paper?agent=phil');
  assert.equal(r.status, 200); assert.equal(r.json.exists, false); assert.equal(r.json.agent, 'phil');
  r = await call('/api/paper/init?agent=phil', { method: 'POST', body: { balance: 500 } });
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.agent, 'phil');
  assert.ok(fs.existsSync(path.join(dir('paper-phil'), 'account.json')));
  assert.ok(!fs.existsSync(path.join(dir('paper'), 'account.json')));
  r = await call('/api/paper?agent=phil');
  assert.equal(r.json.exists, true); assert.equal(+r.json.status.account.start_balance, 500);
  r = await call('/api/paper');
  assert.equal(r.json.exists, false); // default agent is still TradingBot, untouched
  r = await call('/api/paper/init?agent=phil', { method: 'POST', body: { balance: 500 } });
  assert.equal(r.status, 409); // no silent reset
});

test('Phil has his own schedule config', async () => {
  let r = await call('/api/tradingbot?agent=phil');
  assert.equal(r.status, 200); assert.equal(r.json.agent, 'phil'); assert.equal(r.json.enabled, false); assert.equal(r.json.accountExists, true);
  r = await call('/api/tradingbot?agent=phil', { method: 'POST', body: { cycleMinutes: 45 } });
  assert.equal(r.status, 200); assert.equal(r.json.cycleMinutes, 45);
  assert.equal((await call('/api/tradingbot?agent=phil', { method: 'POST', body: { studyEnabled: true } })).status, 400);
  r = await call('/api/tradingbot');
  assert.equal(r.json.agent, 'tradingbot'); assert.notEqual(r.json.cycleMinutes, 45);
  const cfg = JSON.parse(fs.readFileSync(dir('config.json'), 'utf8'));
  assert.equal(cfg.phil.cycleMinutes, 45); assert.equal(cfg.tradingbot.enabled, false);
});

test('Phil · Polymarket bankroll: create once, read status + bets', async () => {
  let r = await call('/api/philpm');
  assert.equal(r.status, 200); assert.equal(r.json.exists, false);
  r = await call('/api/philpm/init', { method: 'POST', body: { balance: 999999 } }); // body is ignored: always $500
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(fs.existsSync(path.join(dir('phil-pm'), 'account.json')));
  r = await call('/api/philpm');
  assert.equal(r.json.exists, true); assert.equal(+r.json.status.start_balance, 500); assert.ok(Array.isArray(r.json.bets));
  assert.equal((await call('/api/philpm/init', { method: 'POST', body: {} })).status, 409);
});

test('Origin guard still applies and the pages are served', async () => {
  assert.equal((await call('/api/paper?agent=phil', { headers: { Origin: 'http://evil.example' } })).status, 403);
  const html = await (await fetch(BASE + '/')).text();
  for (const id of ['panel-phil', 'panel-philpm', 'tab-phil', 'tab-philpm', 'usage-cc']) assert.ok(html.includes(`id="${id}"`), id);
});
