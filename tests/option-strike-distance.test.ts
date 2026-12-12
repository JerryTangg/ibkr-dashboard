import test from 'node:test';
import assert from 'node:assert/strict';
import type {Position, Row} from '../backend/src/accounting';
import {valueMarket, type QuoteBatch} from '../backend/src/market';
import {findInstrument} from '../backend/src/watchlist/catalog';
import type {WatchItem} from '../backend/src/watchlist/types';
import {calculateDistance, evaluateStrikeDistance} from '../backend/src/option-strike-distance/domain';
import type {UnderlyingQuote} from '../backend/src/option-strike-distance/types';
import {distanceAt, distanceResponseMatches} from '../frontend/src/modules/options/use-strike-distance';

const now = Date.parse('2026-12-11T00:00:00Z'), at = new Date(now).toISOString();
const option = (extra: Row = {}): Position => ({conid: '101', assetCategory: 'OPT', subCategory: 'P', symbol: 'MSFT 261218P00100000',
  currency: 'USD', multiplier: '100', underlyingConid: '1', underlyingSymbol: 'MSFT', putCall: 'P', strike: '100', expiry: '20261218',
  quantity: '-1', cost: '-199', value: '-150', unrealized: '49', baseValue: '-150', markPrice: '1.50', ...extra});
const stock = (extra: Row = {}): Position => ({conid: '1', assetCategory: 'STK', subCategory: 'COMMON', symbol: 'MSFT', currency: 'USD',
  multiplier: '1', quantity: '1', cost: '100', value: '104', baseValue: '104', unrealized: '4', markPrice: '104', ...extra});
const info = (p = option(), extra: Row = {}): Row => ({...p, underlyingCategory: 'STK', settlementPolicyMethod: 'Delivery', underlyingListingExchange: 'NASDAQ', ...extra});
const quote = (price: string): UnderlyingQuote => ({source: 'holding', provider: '富途', instrumentId: '1', sourceCode: 'US.MSFT', currency: 'USD', price,
  status: 'realtime', market: 'open', mode: 'realtime', note: null, method: 'last', at, timeBasis: 'exchange', reportDate: null, expiresAt: new Date(now + 45000).toISOString()});
const watch = (extra: Partial<WatchItem['quote']> = {}): WatchItem => ({...findInstrument('NASDAQ:MSFT')!,
  quote: {last: '104', previous: null, change: null, percent: null, volume: null, turnover: null, status: 'snapshot', at, ...extra}});
const batch = (extra: Partial<QuoteBatch['quotes'][number]> = {}): QuoteBatch => ({version: 1, snapshotId: 'current', collectedAt: at,
  providers: {futu: {connected: true, message: 'Synthetic'}, ibkr: {connected: false, message: 'disabled'}},
  quotes: [{conid: '1', provider: 'futu', sourceCode: 'US.MSFT', mode: 'realtime', market: 'open', last: {price: '104', at, timeBasis: 'exchange'}, bid: null, ask: null, error: null, ...extra}]});
function context(p = option(), stocks = [stock()]) {
  return {snapshotId: 'current', reportDate: '20261209', positions: [...stocks, p], instruments: [info(p)], market: null,
    watchlist: [] as WatchItem[], now};
}
function market(b = batch(), ps = [stock(), option()]) {
  return valueMarket('current', {period: ['20261208', '20261209'], days: [{date: '20261209', positions: ps}],
    averageCosts: {asOf: '20261209', byConid: {}, totalUnrealizedBase: null, issue: null}}, b, now);
}

test('strike distance uses underlying price for put/call and direction, independent of side, size and multiplier', () => {
  for (const [s, type, amount, direction, percent] of [
    ['104', 'P', 'otm', 'down', '3.85'], ['104', 'C', 'itm', 'down', '3.85'],
    ['96', 'P', 'itm', 'up', '4.17'], ['96', 'C', 'otm', 'up', '4.17'],
    ['100', 'P', 'atm', 'at', '0.00'], ['100', 'C', 'atm', 'at', '0.00'],
  ]) for (const quantity of ['-2', '1']) for (const multiplier of ['10', '200']) {
    const p = option({putCall: type, quantity, multiplier, symbol: `MSFT 261218${type}00100000`});
    const result = evaluateStrikeDistance(p, {...context(p, [stock({markPrice: s})]), instruments: [info(p)]});
    assert.deepEqual([result.status, result.moneyness, result.direction, result.display?.percent], ['ready', amount, direction, percent]);
    assert.equal(result.amount, s === '100' ? '0' : '4');
    assert.equal(result.quote?.price, s);
  }
});
test('raw Decimal comparison retains micro distances and never labels rounded values at-the-money', () => {
  for (const s of ['100.00000000001', '99.99999999999']) {
    const result = calculateDistance(option(), quote(s));
    assert.notEqual(result.moneyness, 'atm'); assert.equal(result.display?.amount, '小于 0.01'); assert.equal(result.display?.percent, '小于 0.01');
  }
  for (const n of ['0', '-1', 'NaN', 'Infinity', '1e999999', '', ' 104', '1'.repeat(61)]) {
    assert.throws(() => calculateDistance(option(), quote(n)));
    assert.equal(evaluateStrikeDistance(option({strike: n}), context()).status, 'contract_unverified');
  }
});
test('holdings conid binding, live states, heartbeat expiry, source code and methods are checked before report fallback', () => {
  for (const [extra, status] of [[{}, 'realtime'], [{market: 'closed'}, 'closed'], [{mode: 'frozen'}, 'frozen'], [{mode: 'delayed'}, 'delayed']] as const) {
    const result = evaluateStrikeDistance(option(), {...context(), market: market(batch(extra))});
    assert.equal(result.quote?.status, status); assert.equal(result.quote?.source, 'holding');
  }
  const book = market(batch({bid: {price: '103', at, timeBasis: 'received'}, ask: {price: '105', at, timeBasis: 'received'}}));
  const mid = evaluateStrikeDistance(option(), {...context(), market: book});
  assert.equal(mid.quote?.method, 'midpoint'); assert.equal(mid.quote?.timeBasis, 'received'); assert.equal(mid.quote?.price, '104');
  for (const view of [market(batch({sourceCode: 'US.OTHER'})), {...market(), snapshotId: 'old'},
    {...market(), collectedAt: new Date(now - 45000).toISOString()}, market(batch({mode: 'unknown'})),
    market(batch({last: {price: '104', at: new Date(now - 300001).toISOString(), timeBasis: 'exchange'}})),
    market({...batch(), providers: {...batch().providers, futu: {connected: false, message: 'offline'}}})]) {
    const result = evaluateStrikeDistance(option(), {...context(), market: view});
    assert.equal(result.quote?.source, 'report'); assert.equal(result.quote?.at, null); assert.equal(result.quote?.reportDate, '2026-12-09');
  }
});
test('watchlist fallback requires explicit listing, exact market, class and currency; option-only portfolios do not expand subscriptions', () => {
  const ctx = {...context(option(), []), watchlist: [watch()]};
  assert.equal(evaluateStrikeDistance(option(), ctx).quote?.status, 'snapshot');
  assert.equal(evaluateStrikeDistance(option(), {...ctx, watchlist: [watch({status: 'delayed'})]}).quote?.status, 'delayed');
  for (const item of [{...watch(), id: 'NYSE:MSFT'}, {...watch(), market: 'HK' as const}, {...watch(), venue: 'NYSE'},
    {...watch(), currency: 'HKD'}, {...watch(), code: 'MSFT.A'}, watch({status: 'denied'}), watch({status: 'stale'}),
    watch({at: new Date(now - 1200000).toISOString()}), watch({at: new Date(now + 30001).toISOString()}), watch({last: '0'})])
    assert.equal(evaluateStrikeDistance(option(), {...ctx, watchlist: [item]}).status, 'quote_unavailable');
  assert.equal(evaluateStrikeDistance(option(), {...ctx, instruments: [info(option(), {underlyingListingExchange: ''})]}).status, 'quote_unavailable');
  assert.equal(evaluateStrikeDistance(option(), context(option(), [])).status, 'quote_unavailable');
});
test('USD holdings cannot imply a US provider listing when the underlying market is missing or foreign', () => {
  const ctx = {...context(), market: market()};
  assert.equal(evaluateStrikeDistance(option(), {...ctx, instruments: [info(option(), {underlyingListingExchange: ''})]}).quote?.source, 'report');
  for (const exchange of ['TSX', 'SEHK', 'NYSEARCA']) {
    const result = evaluateStrikeDistance(option(), {...ctx, instruments: [info(option(), {underlyingListingExchange: exchange})]});
    assert.equal(result.status, 'contract_unverified'); assert.equal(result.quote, null);
  }
});
test('adjusted, non-stock, same-name cross-market and conflicting contract/stock identities are quarantined per contract', () => {
  for (const p of [option({symbol: 'MSFT1 261218P00100000'}), option({subCategory: 'FOP'}), option({currency: 'HKD'}), option({expiry: '20260230'}),
    option({underlyingConid: ''}), option({description: 'Adjusted option'})]) assert.equal(evaluateStrikeDistance(p, context(p)).status, 'contract_unverified');
  for (const r of [info(option(), {settlementPolicyMethod: 'Cash'}), info(option(), {underlyingCategory: 'IND'}), info(option(), {multiplier: '50'}),
    info(option(), {strike: '101'}), info(option(), {subCategory: ''})])
    assert.equal(evaluateStrikeDistance(option(), {...context(), instruments: [r]}).status, 'contract_unverified');
  for (const s of [stock({assetCategory: 'OPT'}), stock({currency: 'HKD'}), stock({symbol: 'MSFT.A'}), stock({subCategory: 'ETF'})])
    assert.equal(evaluateStrikeDistance(option(), context(option(), [s])).status, 'contract_unverified');
  assert.equal(evaluateStrikeDistance(option(), {...context(), positions: [...context().positions, option({conid: '102', underlyingSymbol: 'OTHER'})]}).status, 'contract_unverified');
  assert.equal(evaluateStrikeDistance(option(), {...context(), instruments: [info(), info(option(), {underlyingListingExchange: 'NYSE'})]}).status, 'contract_unverified');
  assert.equal(evaluateStrikeDistance(option(), {...context(), metadataIssue: 'Source unavailable'}).status, 'contract_unverified');
});
test('client expiry uses elapsed time and responses are fenced by both snapshot and exact requested contracts', () => {
  const item = calculateDistance(option(), quote('104')), value = {snapshotId: 'current', evaluatedAt: at, items: [item]};
  assert.equal(distanceAt(item, at, 1000, 45999).status, 'ready');
  assert.equal(distanceAt(item, at, 1000, 46000).status, 'quote_unavailable');
  const eod = evaluateStrikeDistance(option(), context());
  assert.equal(distanceAt(eod, at, 0, 1e10).status, 'ready');
  assert.equal(distanceResponseMatches(value, 'current', ['101']), true);
  for (const [snapshot, ids] of [['old', ['101']], ['current', ['102']], ['current', ['101', '102']]] as const)
    assert.equal(distanceResponseMatches(value, snapshot, [...ids]), false);
});
