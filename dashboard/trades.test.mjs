import test from 'node:test';
import assert from 'node:assert/strict';
import { occParse, matchesSymbol, roundTrips } from './trades.mjs';

test('occParse', () => {
  assert.deepEqual(occParse('SPY261130C00734000'), { underlying: 'SPY', expiry: '2026-11-30', right: 'C', strike: 734 });
  assert.deepEqual(occParse('qqq261130p00660500'), { underlying: 'QQQ', expiry: '2026-11-30', right: 'P', strike: 660.5 });
  assert.equal(occParse('SPY'), null);
  assert.equal(occParse('BTC-USD'), null);
  assert.equal(occParse(null), null);
});

test('matchesSymbol', () => {
  assert.ok(matchesSymbol('SPY', 'SPY'));
  assert.ok(matchesSymbol('SPY261130C00734000', 'SPY'));
  assert.ok(matchesSymbol('SPY261130C00734000', 'SPY261130C00734000'));
  assert.ok(!matchesSymbol('SPY261130C00734000', 'SPY261130P00734000'));
  assert.ok(!matchesSymbol('QQQ261130C00660000', 'SPY'));
  assert.ok(!matchesSymbol('SPY', 'SPY261130C00734000'));
  assert.ok(!matchesSymbol('', 'SPY'));
});

test('long round trip uses realized_pnl', () => {
  const t = roundTrips([
    { t: '2026-11-27T15:00:00Z', side: 'buy', symbol: 'AAPL', type: 'stock', qty: 10, price: 100, stop: 95, target: 110, reason: 'in' },
    { t: '2026-11-27T16:00:00Z', side: 'sell', symbol: 'AAPL', type: 'stock', qty: 10, price: 105, reason: 'out', realized_pnl: 49.5, pnl_pct: 4.95, trigger: 'target' },
  ]);
  assert.equal(t.length, 1);
  assert.equal(t[0].open, false);
  assert.equal(t[0].pnl, 49.5);
  assert.equal(t[0].pnlPct, 4.95);
  assert.equal(t[0].exitTrigger, 'target');
  assert.equal(t[0].stop, 95);
  assert.equal(t[0].side, 'long');
});

test('partial exit splits lot, remainder stays open', () => {
  const t = roundTrips([
    { t: '2026-11-27T15:00:00Z', side: 'buy', symbol: 'X', type: 'stock', qty: 10, price: 10 },
    { t: '2026-11-27T16:00:00Z', side: 'sell', symbol: 'X', type: 'stock', qty: 4, price: 12 },
  ]);
  assert.equal(t.length, 2);
  const closed = t.find((x) => !x.open), open = t.find((x) => x.open);
  assert.equal(closed.qty, 4); assert.equal(closed.pnl, 8); assert.equal(closed.pnlPct, 20);
  assert.equal(open.qty, 6); assert.equal(open.exitT, null); assert.equal(open.pnl, null);
});

test('FIFO across two entries, one exit; realized_pnl allocated by qty', () => {
  const t = roundTrips([
    { t: '2026-11-27T15:00:00Z', side: 'buy', symbol: 'X', type: 'stock', qty: 2, price: 10 },
    { t: '2026-11-27T15:30:00Z', side: 'buy', symbol: 'X', type: 'stock', qty: 2, price: 20 },
    { t: '2026-11-27T16:00:00Z', side: 'sell', symbol: 'X', type: 'stock', qty: 3, price: 30, realized_pnl: 30 },
  ]);
  assert.equal(t.length, 3);
  assert.equal(t[0].entryPrice, 10); assert.equal(t[0].qty, 2); assert.equal(t[0].pnl, 20);
  assert.equal(t[1].entryPrice, 20); assert.equal(t[1].qty, 1); assert.equal(t[1].pnl, 10);
  assert.equal(t[2].open, true); assert.equal(t[2].qty, 1);
});

test('short/cover and option multiplier', () => {
  const s = roundTrips([
    { t: '2026-11-27T15:00:00Z', side: 'short', symbol: 'Z', type: 'stock', qty: 5, price: 50 },
    { t: '2026-11-27T16:00:00Z', side: 'cover', symbol: 'Z', type: 'stock', qty: 5, price: 45 },
  ]);
  assert.equal(s[0].side, 'short'); assert.equal(s[0].pnl, 25); assert.equal(s[0].pnlPct, 10);
  const o = roundTrips([
    { t: '2026-11-30T15:00:00Z', side: 'buy', symbol: 'SPY261130C00734000', type: 'option', qty: 2, price: 0.5 },
    { t: '2026-11-30T16:00:00Z', side: 'sell', symbol: 'SPY261130C00734000', type: 'option', qty: 2, price: 0.75 },
  ]);
  assert.equal(o[0].pnl, 50); assert.equal(o[0].pnlPct, 50);
});

test('unsorted input and a sell with no entry are tolerated', () => {
  const t = roundTrips([
    { t: '2026-11-27T16:00:00Z', side: 'sell', symbol: 'Q', type: 'stock', qty: 1, price: 2 },
    { t: '2026-11-27T15:00:00Z', side: 'buy', symbol: 'Q', type: 'stock', qty: 1, price: 1 },
    { t: '2026-11-27T14:00:00Z', side: 'sell', symbol: 'N', type: 'stock', qty: 1, price: 2 },
  ]);
  assert.equal(t.length, 1); assert.equal(t[0].pnl, 1);
  assert.deepEqual(roundTrips(null), []);
});
