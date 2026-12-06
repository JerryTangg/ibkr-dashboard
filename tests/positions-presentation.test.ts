import test from 'node:test';
import assert from 'node:assert/strict';
import type {Position} from '../backend/src/accounting';
import {positionRatios, sortPositions} from '../frontend/src/modules/positions/presentation';

const position = (values: Partial<Position>): Position => ({
  conid: '1', symbol: 'DEMO', currency: 'USD', quantity: '10', multiplier: '1',
  cost: '80', value: '100', unrealized: '20', baseValue: '100', fxRateToBase: '1', markPrice: '10', ...values,
});

test('display ratios respect fractional shares, short positions and nonstandard option multipliers', () => {
  assert.equal(positionRatios(position({quantity: '0.25', cost: '25'}), '200').fifoUnitCost?.toFixed(), '100');
  const short = positionRatios(position({quantity: '-2', multiplier: '500', cost: '-1250', unrealized: '250', baseValue: '-1000'}), '10000');
  assert.equal(short.fifoUnitCost?.toFixed(), '1.25');
  assert.equal(short.returnPercent?.toFixed(), '20');
  assert.equal(short.weight?.toFixed(), '-10');
  assert.equal(positionRatios(position({cost: '0'}), '0').returnPercent, null);
  assert.equal(positionRatios(position({}), '0').weight, null);
  assert.equal(positionRatios(position({quantity: '0'}), '100').fifoUnitCost, null);
});

test('holdings monetary sorting compares base currency and preserves input order', () => {
  const usd = position({conid: '1', unrealized: '100', baseValue: '500'});
  const hkd = position({conid: '2', currency: 'HKD', unrealized: '500', value: '1000', baseValue: '128', fxRateToBase: '0.128'});
  const original = [hkd, usd];
  assert.deepEqual(sortPositions(original, 'unrealized', 'desc').map(p => p.conid), ['1', '2']);
  assert.deepEqual(sortPositions(original, 'baseValue', 'asc').map(p => p.conid), ['2', '1']);
  assert.deepEqual(original.map(p => p.conid), ['2', '1']);
});
