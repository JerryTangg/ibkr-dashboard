import test from 'node:test';
import assert from 'node:assert/strict';
import type {Position} from '../backend/src/accounting';
import {filterPositions, positionRatios, sortPositions} from '../frontend/src/modules/positions/presentation';

const position = (values: Partial<Position>): Position => ({
  conid: '1', symbol: 'DEMO', currency: 'USD', quantity: '10', multiplier: '1',
  cost: '80', value: '100', unrealized: '20', baseValue: '100', fxRateToBase: '1', markPrice: '10', ...values,
});

test('display weight handles signed positions independently of backend cost and P&L', () => {
  const short = positionRatios(position({quantity: '-2', multiplier: '500', cost: '-1250', unrealized: '250', baseValue: '-1000'}), '10000');
  assert.equal(short.weight?.toFixed(), '-10');
  assert.equal(positionRatios(position({}), '0').weight, null);
});

test('holdings monetary sorting compares base currency and preserves input order', () => {
  const usd = position({conid: '1', unrealized: '100', baseValue: '500'});
  const hkd = position({conid: '2', currency: 'HKD', unrealized: '500', value: '1000', baseValue: '128', fxRateToBase: '0.128'});
  const original = [hkd, usd];
  const metric = (baseUnrealized: string) => ({unitPrice: null, costBasis: null, unrealized: null, returnPercent: null, baseUnrealized, issue: null});
  const averages = {1: metric('100'), 2: metric('64')};
  assert.deepEqual(sortPositions(original, 'unrealized', 'desc', averages).map(p => p.conid), ['1', '2']);
  assert.deepEqual(sortPositions(original, 'unrealized', 'asc', {1: averages[1]}).map(p => p.conid), ['1', '2']);
  assert.deepEqual(sortPositions(original, 'baseValue', 'asc').map(p => p.conid), ['2', '1']);
  assert.deepEqual(original.map(p => p.conid), ['2', '1']);
});

test('type or currency alone marks the list as filtered even when all or no positions match', () => {
  const stock = position({assetCategory: 'STK', symbol: 'DEMO.B'});
  const rows = [stock];
  assert.deepEqual(filterPositions(rows, null, null, '  '), {active: false, matches: rows});
  assert.deepEqual(filterPositions(rows, 'STK', null, ''), {active: true, matches: rows});
  assert.deepEqual(filterPositions(rows, 'OPT', null, ''), {active: true, matches: []});
  assert.deepEqual(filterPositions(rows, null, 'USD', ''), {active: true, matches: rows});
  assert.deepEqual(filterPositions(rows, null, 'HKD', ''), {active: true, matches: []});
});

test('holdings filters intersect type, currency and trimmed search across code, display code, name and underlying', () => {
  const stock = position({assetCategory: 'STK', symbol: '8', currency: 'HKD', description: '示例科技'});
  const option = position({conid: '2', assetCategory: 'OPT', symbol: 'MOCK-P20', underlyingSymbol: 'DEMO.B', currency: 'HKD'});
  const us = position({conid: '3', assetCategory: 'STK', symbol: 'DEMO.B'});
  const rows = [stock, option, us];
  assert.deepEqual(filterPositions(rows, null, null, '  dEmO.b  '), {active: true, matches: [option, us]});
  assert.deepEqual(filterPositions(rows, 'OPT', 'HKD', 'demo.b').matches, [option]);
  assert.deepEqual(filterPositions(rows, 'STK', 'HKD', 'demo.b').matches, []);
  assert.deepEqual(filterPositions(rows, null, 'HKD', '00008').matches, [stock]);
  assert.deepEqual(filterPositions(rows, null, null, '科技').matches, [stock]);
  assert.deepEqual(rows, [stock, option, us]);
});
