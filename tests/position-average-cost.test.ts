import test from 'node:test';
import assert from 'node:assert/strict';
import type {Day, Position, Row} from '../backend/src/accounting';
import {positionAverageCosts} from '../backend/src/position-average-cost';

const trade = (conid: string, quantity: string, proceeds: string, commission: string, extra: Row = {}): Row =>
  ({conid, assetCategory: 'STK', quantity, proceeds, ibCommission: commission, taxes: '0', ...extra});
const position = (conid: string, quantity: string, value: string, multiplier = '1', fxRateToBase = '1'): Position =>
  ({conid, quantity, multiplier, fxRateToBase, cost: '1', value, unrealized: '0', baseValue: value});
const snapshot = (trades: Row[], positions: Position[]) =>
  ({status: 'passed' as const, trades, days: [{date: '20261204', positions} as Day]});

test('average cost, unrealized P&L and return share one weighted basis across stocks and nonstandard options', () => {
  const trades = [
    trade('stock', '10', '-1000', '-1'),
    trade('stock', '10', '-2000', '-1'),
    trade('stock', '-5', '1250', '-1'),
    trade('stock', '5', '-600', '-1', {assignmentPremiumAdjustment: '50'}),
    trade('option', '-1', '1000', '-2', {assetCategory: 'OPT'}),
  ];
  const positions = [position('stock', '20', '3000'), position('option', '-1', '-800', '200', '0.125')];
  const before = JSON.stringify({trades, positions});
  const result = positionAverageCosts(snapshot(trades, positions));
  assert.deepEqual([result.byConid.stock.unitPrice, result.byConid.stock.costBasis,
    result.byConid.stock.unrealized, result.byConid.stock.baseUnrealized, result.byConid.stock.issue],
  ['142.625', '2852.5', '147.5', '147.5', null]);
  assert.match(result.byConid.stock.returnPercent!, /^5\.1709/);
  assert.deepEqual([result.byConid.option.unitPrice, result.byConid.option.costBasis,
    result.byConid.option.unrealized, result.byConid.option.baseUnrealized], ['4.99', '-998', '198', '24.75']);
  assert.equal(result.totalUnrealizedBase, '172.25');
  assert.equal(JSON.stringify({trades, positions}), before);
});

test('reversal starts a new average; unmatched positions remain unavailable', () => {
  const result = positionAverageCosts(snapshot([
    trade('reversed', '2', '-20', '0'), trade('reversed', '-3', '45', '0'),
  ], [position('reversed', '-1', '-20'), position('missing', '1', '100')]));
  assert.equal(result.byConid.reversed.unitPrice, '15');
  assert.equal(result.byConid.reversed.unrealized, '-5');
  assert.equal(result.byConid.missing.unitPrice, null);
  assert.equal(result.byConid.missing.unrealized, null);
  assert.equal(result.totalUnrealizedBase, null);
  assert.ok(result.byConid.missing.issue);
});

test('invalid trade or FX never falls back to report FIFO or zero', () => {
  const badTrade = positionAverageCosts(snapshot([trade('bad', '1', '-10', 'NaN')], [position('bad', '1', '100')]));
  assert.equal(badTrade.byConid.bad.unrealized, null);
  assert.equal(badTrade.totalUnrealizedBase, null);
  const badFx = positionAverageCosts(snapshot([trade('bad', '1', '-10', '0')], [position('bad', '1', '100', '1', '0')]));
  assert.equal(badFx.byConid.bad.baseUnrealized, null);
  assert.equal(badFx.totalUnrealizedBase, null);
  assert.deepEqual(Object.keys(positionAverageCosts({...snapshot([], [position('bad', '1', '100')]), status: 'quarantined'}).byConid), []);
});
