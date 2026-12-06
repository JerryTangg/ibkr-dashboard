import test from 'node:test';
import assert from 'node:assert/strict';
import type {Day, Position, Row} from '../backend/src/accounting';
import {positionAverageCosts} from '../backend/src/position-average-cost';

const trade = (conid: string, quantity: string, proceeds: string, commission: string, extra: Row = {}): Row =>
  ({conid, assetCategory: 'STK', quantity, proceeds, ibCommission: commission, taxes: '0', ...extra});
const position = (conid: string, quantity: string, multiplier = '1'): Position =>
  ({conid, quantity, multiplier, cost: '1', value: '1', unrealized: '0', baseValue: '1'});
const snapshot = (trades: Row[], positions: Position[]) =>
  ({status: 'passed' as const, trades, days: [{date: '20261204', positions} as Day]});

test('holding average uses execution weights and fees, while retaining report FIFO values', () => {
  const trades = [
    trade('stock', '10', '-1000', '-1'),
    trade('stock', '10', '-2000', '-1'),
    trade('stock', '-5', '1250', '-1'),
    trade('stock', '5', '-600', '-1', {assignmentPremiumAdjustment: '50'}),
    trade('option', '-1', '1000', '-2', {assetCategory: 'OPT'}),
  ];
  const positions = [position('stock', '20'), position('option', '-1', '200')];
  const before = JSON.stringify({trades, positions});
  const result = positionAverageCosts(snapshot(trades, positions));
  assert.equal(result.byConid.stock.unitPrice, '142.625');
  assert.equal(result.byConid.option.unitPrice, '4.99');
  assert.equal(positions[0].cost, '1');
  assert.equal(JSON.stringify({trades, positions}), before);
});

test('a side reversal starts a new average and an unmatched position is isolated', () => {
  const result = positionAverageCosts(snapshot([
    trade('reversed', '2', '-20', '0'),
    trade('reversed', '-3', '45', '0'),
  ], [position('reversed', '-1'), position('missing', '1')]));
  assert.equal(result.byConid.reversed.unitPrice, '15');
  assert.equal(result.byConid.missing.unitPrice, null);
  assert.ok(result.byConid.missing.issue);
});

test('invalid execution data never falls back to FIFO or zero', () => {
  const result = positionAverageCosts(snapshot([trade('bad', '1', '-10', 'NaN')], [position('bad', '1')]));
  assert.equal(result.byConid.bad.unitPrice, null);
  assert.ok(result.byConid.bad.issue);
  assert.deepEqual(Object.keys(positionAverageCosts({...snapshot([], [position('bad', '1')]), status: 'quarantined'}).byConid), []);
});
