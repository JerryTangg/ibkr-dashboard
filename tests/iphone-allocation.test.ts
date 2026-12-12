import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {Position} from '../backend/src/accounting';
import {readStockWeights, stockMoney, stockWeights} from '../frontend/src/modules/iphone/weights';

function stock(conid: string, baseValue: string, extra: Partial<Position> = {}): Position {
  return {conid, symbol: 'S' + conid, assetCategory: 'STK', quantity: '1', baseValue,
    cost: '1', unrealized: '1', value: baseValue, currency: 'USD', ...extra};
}

function portfolio(stockBase: string, positions: Position[] = []) {
  return {snapshotId: 'current', asOf: '20261211', latest: {date: '20261211', stockBase, positions}};
}

test('configuration reads the full positions view with the active snapshot instead of using four overview stocks', async () => {
  const positions = ['5', '4', '3', '2', '1'].map(value => stock(value, value));
  const summary = portfolio('15', positions.slice(0, 4));
  const full = portfolio('15', positions);
  const controller = new AbortController();
  const result = await readStockWeights({
    async read<T>(query: URLSearchParams, id: string, signal: AbortSignal) {
      assert.equal(query.toString(), 'view=positions');
      assert.equal(id, 'current');
      assert.equal(signal, controller.signal);
      return full as T;
    },
  }, summary, controller.signal);
  assert.equal(result.slices.length, 5);
  assert.equal(result.primary[4].percent, '6.7%');
  assert.throws(() => stockWeights(summary, summary));
});

test('allocation uses USD stockBase including ETFs, excluding options and native currency amounts', () => {
  const data = portfolio('111464.36', [
    stock('700', '21135.36', {currency: 'HKD', value: '165120'}),
    stock('3', '24601.50', {subCategory: 'ETF'}),
    stock('1', '32917.50'),
    stock('2', '32810.00'),
    stock('4', '-135', {assetCategory: 'OPT', quantity: '-1'}),
  ]);
  const result = stockWeights(data, data);
  assert.equal(stockMoney(result.total), '$111,464.36');
  assert.deepEqual(result.primary.map(row => row.percent), ['29.5%', '29.4%', '22.1%', '19.0%']);
  assert.equal(result.slices[0].ratio, 32917.50 / 111464.36);
  assert.deepEqual(result.slices.map(item => item.fill), result.primary.map(row => row.fill));
  assert.equal(result.slices[3].position, data.latest.positions[0]);
});

test('missing base values, invalid entries, and mixed snapshots cannot yield partial percentages', () => {
  const valid = portfolio('10', [stock('1', '10')]);
  for (const invalid of [
    {...valid, snapshotId: 'previous'}, {...valid, asOf: '20261210'},
    {...valid, latest: {...valid.latest, date: '20261210'}},
    portfolio('11', [stock('1', '11')]),
    portfolio('10', [stock('1', '5'), stock('1', '5')]),
    portfolio('10', [stock('1', '10', {quantity: '0'})]),
    ...[null, undefined, '', '  ', 'NaN', 'Infinity', '0xA'].map(baseValue =>
      portfolio('10', [stock('1', baseValue as string, {currency: 'HKD', value: '80'})])),
  ]) assert.throws(() => stockWeights(valid, invalid));
});

test('no donut for missing holdings, zero denominator, short quantities or signed market values', () => {
  for (const data of [
    portfolio('0'), portfolio('0', [stock('1', '0')]),
    portfolio('2', [stock('1', '2'), stock('2', '0', {quantity: '-1'})]),
    portfolio('6', [stock('1', '8'), stock('2', '-2')]),
  ]) {
    const result = stockWeights(data, data);
    assert.ok(result.note);
    assert.equal(result.slices.length, 0);
    assert.ok(result.primary.every(row => row.percent === null));
  }
});

test('large portfolios group tail positions without losing each row or manufacturing a remainder', () => {
  const data = portfolio('55', Array.from({length: 10}, (_, i) => stock(String(i + 1), String(i + 1))));
  const result = stockWeights(data, data);
  assert.equal(result.slices.length, 7);
  assert.equal(result.slices.at(-1)?.position, null);
  assert.equal(result.other?.ratio, 10 / 55);
  assert.deepEqual(result.extra.map(row => row.position.conid), ['4', '3', '2', '1']);
  assert.equal(result.extra.at(-1)?.percent, '1.8%');
  assert.equal(new Set(result.slices.map(row => row.fill)).size, 7);
});

test('sub-cent amounts use full precision for geometry and avoid false 0% or 100% labels', () => {
  const data = portfolio('100', [stock('1', '99.9999'), stock('2', '0.0001'), stock('3', '0')]);
  const result = stockWeights(data, data);
  assert.deepEqual(result.slices.map(row => row.ratio), [.999999, .000001]);
  assert.deepEqual(result.primary.map(row => row.percent), ['>99.9%', '<0.1%', '0.0%']);
  const large = portfolio('9007199254740993.995', [stock('1', '9007199254740993.995')]);
  assert.equal(stockMoney(stockWeights(large, large).total), '$9,007,199,254,740,994.00');
});
