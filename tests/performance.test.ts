import test from 'node:test';
import assert from 'node:assert/strict';
import Decimal from 'decimal.js';
import type {Day} from '../backend/src/accounting';
import {summarizePerformance} from '../backend/src/performance';

const snapshot = (days: {date: string; nav: string; netFlow: string}[]) => ({status: 'passed' as const, days: days as Day[]});
const close = (actual: string | null, expected: string) => {
  assert.notEqual(actual, null);
  assert.ok(new Decimal(actual!).minus(expected).abs().lt('0.00000001'));
};

test('Modified Dietz reproduces the published IBKR October example with calendar-day weights', () => {
  const data = snapshot([
    {date: '20111001', nav: '4549863.44', netFlow: '0'},
    {date: '20111004', nav: '4549863.44', netFlow: '-225000'},
    {date: '20111007', nav: '4549863.44', netFlow: '81500'},
    {date: '20111012', nav: '4549863.44', netFlow: '-75000'},
    {date: '20111014', nav: '4549863.44', netFlow: '125000'},
    {date: '20111020', nav: '4549863.44', netFlow: '7500'},
    {date: '20111031', nav: '4256598.99', netFlow: '0'},
  ]);
  const result = summarizePerformance(data, '4549863.44');
  assert.equal(result.issue, null);
  assert.equal(new Decimal(result.points.at(-1)!.mwr!).toFixed(2), '-4.67');
});

test('end-of-day deposits affect the capital only on later days and never count as profit', () => {
  const result = summarizePerformance(snapshot([
    {date: '20260101', nav: '1100', netFlow: '0'},
    {date: '20260102', nav: '2100', netFlow: '1000'},
    {date: '20260103', nav: '2200', netFlow: '0'},
  ]), '1000');
  close(result.points[0].mwr, '10');
  close(result.points[1].mwr, '10');
  close(result.points[2].mwr, '15');
});

test('period profit includes the first statement day using its verified opening NAV', () => {
  const days = snapshot([
    {date: '20260102', nav: '105', netFlow: '100'},
    {date: '20260105', nav: '110', netFlow: '0'},
  ]);
  assert.equal(summarizePerformance(days, '0').periodProfit, '10');
  assert.equal(summarizePerformance(days, null).periodProfit, null);
});

test('without flows MWR uses the real opening NAV and is not annualized', () => {
  const data = snapshot([{date: '20260101', nav: '1100', netFlow: '0'}, {date: '20260201', nav: '1200', netFlow: '0'}]);
  const before = JSON.stringify(data);
  close(summarizePerformance(data, '1000').points.at(-1)!.mwr, '20');
  assert.equal(JSON.stringify(data), before);
});

test('new funding, withdrawals and weekends retain their actual calendar weights', () => {
  const funded = summarizePerformance(snapshot([
    {date: '20260102', nav: '100', netFlow: '100'},
    {date: '20260105', nav: '110', netFlow: '0'},
  ]), '0');
  assert.equal(funded.points[0].mwr, null);
  close(funded.points[1].mwr, new Decimal(10).div(75).times(100).toFixed());
  const withdrawal = summarizePerformance(snapshot([
    {date: '20260101', nav: '500', netFlow: '-500'},
    {date: '20260102', nav: '550', netFlow: '0'},
  ]), '1000');
  close(withdrawal.points[1].mwr, new Decimal(50).div(750).times(100).toFixed());
});

test('missing openings and invalid data stay isolated; nonpositive capital is never filled with zero', () => {
  const days = [{date: '20260101', nav: '0', netFlow: '0'}, {date: '20260102', nav: '0', netFlow: '0'}];
  const undefinedCapital = summarizePerformance(snapshot(days), '0');
  assert.ok(undefinedCapital.points.every(point => point.mwr === null && point.issue));
  const missingOpening = summarizePerformance(snapshot(days), null);
  assert.ok(missingOpening.issue);
  assert.ok(missingOpening.points.every(point => point.mwr === null));
  const negativeCapital = summarizePerformance(snapshot([
    {date: '20260101', nav: '-200', netFlow: '-300'}, {date: '20260102', nav: '-200', netFlow: '0'},
  ]), '100');
  assert.equal(negativeCapital.points[1].mwr, null);
  for (const data of [snapshot([{date: '20260230', nav: '100', netFlow: '0'}]),
    snapshot([{date: '20260101', nav: 'NaN', netFlow: '0'}]), snapshot([days[0], days[0]])]) {
    const result = summarizePerformance(data, '100');
    assert.ok(result.issue);
    assert.ok(result.points.every(point => point.mwr === null));
  }
  assert.ok(summarizePerformance({...snapshot(days), status: 'quarantined'}, '100').issue);
});
