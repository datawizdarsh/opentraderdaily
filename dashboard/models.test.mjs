// Run: node --test dashboard/
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateModel, pickRunModel, modelRows, managedModels } from './models.mjs';

const tb = { model: 'tradingbot:latest', fastModel: 'tradingbot-fast:latest' };

test('validateModel rejects unknown models', () => {
  assert.equal(validateModel(tb, 'llama3:8b'), null);
  assert.equal(validateModel(tb, ''), null);
  assert.equal(validateModel(tb, undefined), null);
  assert.equal(validateModel(tb, 'tradingbot:latest'), 'tradingbot:latest');
  assert.equal(validateModel(tb, 'tradingbot-fast:latest'), 'tradingbot-fast:latest');
  assert.equal(validateModel({ model: 'tradingbot:latest' }, 'tradingbot-fast:latest'), null);
});

test('fastModel only for scheduler trading cycles', () => {
  for (const agent of ['tradingbot', 'phil', 'philpm']) assert.equal(pickRunModel({ source: 'scheduler', kind: 'cycle', agent, tb }), tb.fastModel);
  assert.equal(pickRunModel({ source: 'user', kind: 'cycle', agent: 'tradingbot', tb }), tb.model);
  assert.equal(pickRunModel({ source: 'scheduler', kind: 'study', agent: 'tradingbot', tb }), tb.model);
  assert.equal(pickRunModel({ source: 'scheduler', kind: 'cycle', agent: 'tradingbot', tb: { model: 'm' } }), 'm');
  assert.equal(pickRunModel({ source: 'scheduler', kind: 'cycle', agent: 'tradingbot', tb: { model: 'm', fastModel: '' } }), 'm');
});

test('modelRows merges tags and ps', () => {
  const rows = modelRows(tb, [{ name: 'tradingbot:latest', size: 22e9 }], [{ name: 'tradingbot:latest', size: 22e9, size_vram: 11e9, expires_at: 'x' }], ['tradingbot:latest']);
  assert.equal(managedModels(tb).length, 2);
  assert.deepEqual([rows[0].loaded, rows[0].pinned, rows[0].gpuPct, rows[0].sizeGb], [true, true, 50, 22]);
  assert.deepEqual([rows[1].installed, rows[1].loaded], [false, false]);
});
