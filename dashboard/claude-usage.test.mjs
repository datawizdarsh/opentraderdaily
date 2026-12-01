import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeCodeUsage, _internals } from './claude-usage.mjs';

const { PROJECT_SLUG, PARENT_SLUG, fileCache } = _internals;
const A = (id, model, u, ts, extra = {}) => JSON.stringify({
  type: 'assistant', timestamp: ts, sessionId: 's', cwd: 'x', requestId: 'r' + id,
  message: { id, model, usage: u }, ...extra,
});
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cu-'));
  const proj = path.join(root, PROJECT_SLUG);
  const parent = path.join(root, PARENT_SLUG);
  fs.mkdirSync(path.join(proj, 'sess1', 'subagents'), { recursive: true });
  fs.mkdirSync(parent, { recursive: true });
  const dup = A('m1', 'claude-opus-5-5', { input_tokens: 1000000, output_tokens: 0, cache_read_input_tokens: 0 }, '2026-11-30T03:00:00Z');
  fs.writeFileSync(path.join(proj, 'sess1.jsonl'), [
    JSON.stringify({ type: 'user', message: { content: 'hello world' }, timestamp: '2026-11-30T02:59:00Z' }),
    dup, dup, 'not json{',
    A('m2', 'claude-opus-5-5', { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 2000000,
      cache_creation: { ephemeral_5m_input_tokens: 1000000, ephemeral_1h_input_tokens: 1000000 } }, '2026-11-30T20:00:00Z'),
    A('m3', 'mystery-model', { input_tokens: 5, output_tokens: 5 }, '2026-11-30T20:00:00Z'),
    A('m4', '<synthetic>', { input_tokens: 9, output_tokens: 9 }, '2026-11-30T20:00:00Z'),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(proj, 'sess1', 'subagents', 'a.jsonl'),
    A('m5', 'claude-sonnet-5-5', { input_tokens: 0, output_tokens: 1000000 }, '2026-11-30T20:01:00Z') + '\n');
  fs.writeFileSync(path.join(parent, 'yes.jsonl'),
    A('m6', 'claude-haiku-5-5', { input_tokens: 1000000, output_tokens: 0 }, '2026-11-30T20:02:00Z', { cwd: 'C:\\x\\opentraderdaily' }) + '\n');
  fs.writeFileSync(path.join(parent, 'no.jsonl'),
    A('m7', 'claude-opus-5-5', { input_tokens: 1000000, output_tokens: 0 }, '2026-11-30T20:02:00Z') + '\n');
  return root;
}

test('usage computation', async () => {
  const root = fixture();
  const r = await claudeCodeUsage({ projectsDir: root, now: '2026-11-30T21:00:00Z' });
  // m1 once ($4), m2 5m 5 + 1h 8 = 13, m5 $10, m6 $0.1
  close(r.totals.costUsd, 4 + 13 + 10 + 0.1);
  assert.equal(r.totals.responses, 5); // m1 m2 m3 m5 m6 (dedupe; synthetic skipped)
  assert.equal(r.totals.sessions, 2);
  assert.deepEqual(r.unpriced_models, ['mystery-model']);
  const s1 = r.bySession.find((s) => s.sessionId === 'sess1');
  close(s1.subagentCostUsd, 10);
  assert.equal(s1.title, 'hello world');
  assert.ok(!r.bySession.some((s) => s.sessionId === 'no'));
  // Vancouver is UTC-8 in November: 03:00Z on 11-30 is 11-29 evening
  assert.deepEqual(r.byDay.map((d) => d.date), ['2026-11-29', '2026-11-30']);
  close(r.byDay[0].costUsd, 4);
  assert.equal(r.today.tokens_total, r.byDay[1].tokens_total);
});

test('cache reused when file unchanged, refreshed when changed', async () => {
  const root = fixture();
  await claudeCodeUsage({ projectsDir: root });
  const f = path.join(root, PROJECT_SLUG, 'sess1.jsonl');
  const before = fileCache.get(f).data;
  await claudeCodeUsage({ projectsDir: root });
  assert.equal(fileCache.get(f).data, before);
  fs.appendFileSync(f, A('m9', 'claude-opus-5-5', { input_tokens: 1, output_tokens: 1 }, '2026-11-30T21:00:00Z') + '\n');
  await claudeCodeUsage({ projectsDir: root });
  assert.notEqual(fileCache.get(f).data, before);
});
