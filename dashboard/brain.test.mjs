import test from 'node:test';
import assert from 'node:assert/strict';
import { pickEngine, pickBrain, isWorkerTradeCommand, spendState, validateSpendCap, brainCapMinutes, brainModel, DELEGATE_HOWTO, workerAccountRules } from './brain.mjs';

test('pickEngine: brain switch only moves cycles/study/review', () => {
  for (const k of ['tradingbot', 'phil', 'phil-pm', 'tradingbot-study']) {
    assert.equal(pickEngine(k, { brain: 'claude' }), 'claude');
    assert.equal(pickEngine(k, { brain: 'hermes' }), 'hermes');
    assert.equal(pickEngine(k, {}), 'hermes');
    assert.equal(pickEngine(k, undefined), 'hermes');
  }
  for (const k of ['hermes-dev', 'tradingbot-analysis', 'hermes-task']) assert.equal(pickEngine(k, { brain: 'claude' }), 'hermes');
  for (const k of ['skill', 'routine', 'free', 'orchestrate']) assert.equal(pickEngine(k, { brain: 'hermes' }), 'claude');
});
test('pickEngine: crypto-only cycles stay on Hermes', () => {
  const c = { brain: 'claude' };
  for (const k of ['tradingbot', 'phil']) {
    assert.equal(pickEngine(k, c, 'crypto-only'), 'hermes');
    for (const m of ['full', 'extended', 'review', null, undefined]) assert.equal(pickEngine(k, c, m), 'claude');
  }
  assert.equal(pickEngine('phil-pm', c, 'crypto-only'), 'claude');
  assert.equal(pickEngine('phil-pm', c, null), 'claude');
  assert.equal(pickEngine('tradingbot-study', c, 'crypto-only'), 'claude');
  assert.equal(pickEngine('tradingbot', { brain: 'hermes' }, 'full'), 'hermes');
});
test('pickBrain: engine + model per job', () => {
  const c = { brain: 'claude', claudeModel: 'sonnet', studyClaudeModel: 'haiku' };
  assert.deepEqual(pickBrain('tradingbot', c, 'full'), { engine: 'claude', model: 'sonnet' });
  assert.deepEqual(pickBrain('phil-pm', c), { engine: 'claude', model: 'sonnet' });
  assert.deepEqual(pickBrain('phil', c, 'review'), { engine: 'claude', model: 'sonnet' });
  assert.deepEqual(pickBrain('tradingbot-study', c), { engine: 'claude', model: 'haiku' });
  assert.deepEqual(pickBrain('phil', c, 'crypto-only'), { engine: 'hermes', model: null });
  assert.deepEqual(pickBrain('tradingbot', { brain: 'hermes' }, 'full'), { engine: 'hermes', model: null });
  assert.deepEqual(pickBrain('skill', c), { engine: 'claude', model: null });
});
test('brain model + cap', () => {
  assert.equal(brainModel({ claudeModel: 'opus' }), 'opus');
  assert.equal(brainModel({}), 'sonnet');
  assert.equal(brainModel({}, 'tradingbot-study'), 'haiku');
  assert.equal(brainModel({ claudeModel: 'opus', studyClaudeModel: 'sonnet' }, 'tradingbot-study'), 'sonnet');
  assert.equal(brainModel({ claudeModel: 'opus', studyClaudeModel: 'sonnet' }, 'phil'), 'opus');
  assert.equal(brainCapMinutes({ cycleTimeoutMinutes: 12 }), 25);
  assert.equal(brainCapMinutes({ cycleTimeoutMinutes: 40 }), 40);
  assert.equal(brainCapMinutes({}), 25);
});
test('worker guard blocks trade subcommands', () => {
  const bad = [
    'python3 .claude/skills/trader-paper/paper.py buy AAPL --dollars 100',
    'python dashboard/agents/phil/paper.py sell SYM --reason x',
    'python dashboard\\agents\\phil\\paper.py --json short TSLA',
    'cd x && python paper.py close AAPL',
    'python3 dashboard/agents/philpm/phil_pm.py bet --market m',
    'python phil_pm.py rules --set x', 'python paper.py init', 'python paper.py modify SYM --stop 1', 'python paper.py cover X',
    '{"command":"python3 dashboard/agents/phil/paper.py buy AAPL"}',
    'echo hi\\npython paper.py BUY AAPL',
  ];
  for (const c of bad) assert.equal(isWorkerTradeCommand(c), true, c);
  const ok = [
    'python3 dashboard/agents/phil/paper.py status --json', 'python paper.py quote AAPL --json',
    'python paper.py trades --side sell', 'python3 sim.py trade --symbol AAPL', 'python memory.py add --text "close the gap"',
    'python phil_pm.py status', 'curl http://127.0.0.1:4747/api/paper',
  ];
  for (const c of ok) assert.equal(isWorkerTradeCommand(c), false, c);
  assert.equal(isWorkerTradeCommand(null), false);
});
test('spendState / validateSpendCap', () => {
  assert.equal(spendState(10, 1000).paused, false);
  const s = spendState(1000, 1000);
  assert.equal(s.paused, true);
  assert.match(s.message, /Claude spend cap reached \(\$1,000\.00 of \$1,000\.00\) — paused/);
  assert.equal(spendState(999.99, 1000).paused, false);
  assert.equal(spendState(5, null).paused, false);
  assert.equal(validateSpendCap(2000, 1000), 2000);
  for (const v of [1000, 500, 0, -1, 100001, '2000', NaN, null]) assert.throws(() => validateSpendCap(v, 1000));
});
test('prompt texts', () => {
  assert.match(DELEGATE_HOWTO('phil'), /hermes_task\.py --agent phil/);
  assert.match(workerAccountRules('phil'), /dashboard\/agents\/phil\/paper\.py/);
  assert.equal(workerAccountRules('tradingbot'), '');
});
