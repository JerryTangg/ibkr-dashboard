import test from 'node:test';
import assert from 'node:assert/strict';
import type {Day, Position} from '../backend/src/accounting';
import type {LivePosition, MarketView} from '../backend/src/market';
import {holdingQuote} from '../frontend/src/modules/positions/quote-presentation';
import {cashBalances} from '../frontend/src/modules/cash/presentation';

const now = Date.parse('2026-12-05T06:00:00Z');
const position: Position = {conid: '100', currency: 'USD', symbol: 'DEMO', quantity: '2', cost: '180', value: '200', unrealized: '20', baseValue: '200'};
const quote: LivePosition = {
  ...position, conid: position.conid, symbol: position.symbol, currency: position.currency,
  description: 'Example', assetCategory: 'STK', underlyingSymbol: 'DEMO', expiry: '', strike: '', putCall: '',
  provider: 'futu', sourceCode: 'US.DEMO', multiplier: '1', price: '101', priceAt: new Date(now).toISOString(),
  timeBasis: 'exchange', method: 'last', mode: 'realtime', market: 'open', status: 'live',
  bid: null, ask: null, changeFromReport: '2', reportUnrealized: '20', message: null,
};
const view: MarketView = {
  snapshotId: 'example', positionDate: '20261204', serverAt: new Date(now).toISOString(), collectedAt: new Date(now).toISOString(),
  collectorConnected: true, providers: {futu: {connected: true, message: ''}, ibkr: {connected: false, message: ''}}, positions: [quote], summary: [],
};
const display = (patch: Partial<MarketView> = {}, error = '', at = now) => holdingQuote(position, 'example', view.positionDate, {view: {...view, ...patch}, error, now: at});

test('without a reported mark, holdings stay unpriced when a Futu quote is unusable', () => {
  assert.equal(display().value, '101');
  for (const unavailable of [
    display({snapshotId: 'different'}), display({}, 'request failed'), display({}, '', now + 20001),
    display({collectorConnected: false}), display({providers: {...view.providers, futu: {connected: false, message: ''}}}),
    display({positions: [{...quote, currency: 'HKD'}]}),
  ]) assert.equal(unavailable.value, null);
});

test('holding price labels distinguish midpoint, frozen and delayed data from live trades', () => {
  const midpoint = display({positions: [{...quote, method: 'midpoint'}]});
  assert.equal(midpoint.label, '富途 · 实时 · 中间价');
  assert.match(midpoint.asOf!, /14:00/);
  assert.match(midpoint.title, /买卖中间价.*14:00:00.*北京时间/);
  for (const [status, mode, label] of [['frozen', 'frozen', '冻结'], ['delayed', 'delayed', '延迟']] as const) {
    const result = display({positions: [{...quote, status, mode}]});
    assert.equal(result.label, '富途 · ' + label);
    assert.equal(result.live, false);
  }
});

test('invalid prices and stale quotes stay blank even while the provider remains online', () => {
  for (const patch of [
    {price: null}, {price: '0'}, {price: '-1'}, {price: 'NaN'}, {price: 'invalid'}, {method: null},
    {priceAt: 'invalid'}, {priceAt: new Date(now - 300001).toISOString()}, {priceAt: new Date(now + 30001).toISOString()},
  ] satisfies Partial<LivePosition>[]) assert.equal(display({positions: [{...quote, ...patch}]}).value, null);
  const closed = {...quote, status: 'closed' as const, market: 'closed' as const, priceAt: new Date(now - 86400000).toISOString()};
  assert.equal(display({positions: [closed]}).label, '富途 · 休市');
  assert.equal(display({positions: [{...closed, priceAt: new Date(now - 7 * 86400000 - 1).toISOString()}]}).value, null);
});

test('unavailable prices display the mark and date from the same report, independently of the feed', () => {
  const last = {...position, markPrice: '0.125'};
  for (const market of [null, {...view, snapshotId: 'older', positionDate: '19990101'}, {...view, collectorConnected: false},
    {...view, positions: [{...quote, provider: 'report' as const}]}]) {
    const result = holdingQuote(last, 'example', '20261204', {view: market, error: '', now});
    assert.deepEqual([result.value, result.label, result.asOf, result.live], ['0.125', '日终估价', '2026.12.04', false]);
  }
  const offline = {view: null, error: 'offline', now};
  assert.equal(holdingQuote({...position, markPrice: '0'}, 'example', '20261204', offline).value, '0');
  assert.equal(holdingQuote(last, 'example', '', offline).value, null);
  for (const markPrice of ['', 'NaN', '-2', 'invalid']) assert.equal(holdingQuote({...position, markPrice}, 'example', '20261204', offline).value, null);
});

const day: Pick<Day, 'cash' | 'rates'> = {
  cash: [
    {currency: 'EUR', balance: '0.00', settled: '12', unsettled: '-12'},
    {currency: 'HKD', balance: '-50', settled: '-50', unsettled: '0'},
    {currency: 'USD', balance: '100', settled: '100', unsettled: '0'},
  ], rates: {HKD: '0.125', EUR: '1.1'},
};

test('cash summary hides zero balances, preserves negative cash and does not mutate settlement data', () => {
  const original = structuredClone(day);
  assert.deepEqual(cashBalances(day).map(c => [c.currency, c.baseValue]), [['USD', '100'], ['HKD', '-6.25']]);
  assert.equal(cashBalances(day, true).find(c => c.currency === 'EUR')?.unsettled, '-12');
  assert.deepEqual(day, original);
});

test('cash display keeps absent or nonpositive exchange rates unknown instead of reporting zero', () => {
  for (const rates of [{}, {HKD: '0'}, {HKD: '-1'}] as Record<string, string>[]) {
    assert.equal(cashBalances({...day, rates}).find(c => c.currency === 'HKD')?.baseValue, null);
    assert.equal(cashBalances({...day, rates}).find(c => c.currency === 'USD')?.baseValue, '100');
  }
});
