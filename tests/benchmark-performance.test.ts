import test from 'node:test';
import assert from 'node:assert/strict';
import Decimal from 'decimal.js';
import type {Day, Snapshot} from '../backend/src/accounting';
import {benchmarkAt, buildBenchmarkSeries, validateBenchmarkBatch, type BenchmarkBatch, type BenchmarkView} from '../backend/src/benchmarks';
import {comparePerformance} from '../backend/src/performance-comparison';
import {monthsAgo} from '../backend/src/performance-dates';
import {summarizeAllocation} from '../backend/src/overview-allocation';

export function batch(): BenchmarkBatch {
  const prices = [{date: '20260101', close: '100'}, {date: '20260102', close: '110'}, {date: '20260105', close: '121'}, {date: '20260205', close: '133.1'}];
  return {version: 1, source: 'futu-opend', currency: 'USD', priceType: 'unadjusted-close', collectedAt: new Date().toISOString(),
    calendar: {start: '20260101', end: '20260205', sessions: prices.map(p => p.date)}, series: ['SPY', 'QQQ'].map(symbol => ({symbol: symbol as 'SPY' | 'QQQ', prices: structuredClone(prices), actions: []}))};
}
function view(input = batch()): BenchmarkView {validateBenchmarkBatch(input); return {series: {SPY: buildBenchmarkSeries(input, 'SPY', 'v1'), QQQ: buildBenchmarkSeries(input, 'QQQ', 'v1')}, issues: {}};}
function snapshot(): {id: string; data: Pick<Snapshot, 'status' | 'days'>} {
  return {id: 'synthetic', data: {status: 'passed', days: [
    {date: '20260102', nav: '110', netFlow: '0', dailyTwr: '10'},
    {date: '20260105', nav: '132', netFlow: '0', dailyTwr: '20'},
    {date: '20260205', nav: '165', netFlow: '0', dailyTwr: '25'},
  ] as Day[]}};
}
const near = (actual: string | null, expected: Decimal.Value) => {assert.notEqual(actual, null); assert.ok(new Decimal(actual!).minus(expected).abs().lt('0.00000001'));};

test('period TWR rebases by geometric linking, retains first-day gain, and does not mutate source', () => {
  const source = snapshot(), before = JSON.stringify(source);
  const all = comparePerformance(source, '100', 'all', 'twr', view());
  assert.equal(all.openingDate, '20260101'); assert.equal(all.points[0].kind, 'opening');
  assert.deepEqual(all.reportRanges.return, {from:'20260102',to:'20260205'});
  assert.deepEqual(all.reportRanges.nav, {from:'20260102',to:'20260205'});
  near(all.points[1].account, 10); near(all.points.at(-1)!.account, 65);
  const month = comparePerformance(source, '100', '1m', 'twr', view());
  assert.equal(month.openingDate, '20260102'); near(month.points[1].account, 20); near(month.points.at(-1)!.account, 50);
  near(month.points.at(-1)!.SPY, 21); near(month.points.at(-1)!.excessSPY, 29);
  assert.equal(JSON.stringify(source), before);
});
test('Modified Dietz recalculates interval flows with the actual prior valuation boundary', () => {
  const s = snapshot(); s.data.days[1].nav = '210'; s.data.days[1].netFlow = '100'; s.data.days[2].nav = '230'; s.data.days[2].date = '20260204';
  const r = comparePerformance(s, '100', '1m', 'mwr', view());
  assert.equal(r.openingDate, '20260102'); // Friday, not the day before Monday.
  assert.deepEqual(r.reportRanges.return, {from:'20260105',to:'20260204'});
  const weighted = new Decimal(110).plus(new Decimal(100).times(30).div(33));
  near(r.points.at(-1)!.account, new Decimal(20).div(weighted).times(100));
  assert.ok(r.points.every(p => p.SPY === null && p.QQQ === null && p.excessSPY === null));
  assert.ok(Object.values(r.benchmarks).every(m => !m.available));
});
test('cash-only funding is not TWR profit; missing opening cannot fabricate MWR', () => {
  const s = snapshot(); s.data.days.forEach((d, i) => {d.dailyTwr = '0'; d.nav = String(100 + i * 100); d.netFlow = i ? '100' : '0';});
  near(comparePerformance(s, '100', 'all', 'twr', view()).points.at(-1)!.account, 0);
  const invalid = comparePerformance(s, null, 'all', 'mwr', view());
  assert.ok(invalid.points.every(p => p.account === null));
  assert.ok(invalid.points[1].issue);
  assert.deepEqual(invalid.reportRanges.return, {from:'20260102',to:'20260205'});
});
test('calendar month ends, leap years and short history retain their declared dates', () => {
  assert.equal(monthsAgo('20240331', 1), '20240229'); assert.equal(monthsAgo('20250331', 1), '20250228');
  const r = comparePerformance(snapshot(), '100', '1y', 'twr', view());
  assert.equal(r.start, '20260102'); assert.ok(r.notes.some(n => n.includes('仅有')));
  assert.equal(r.reportRanges.return?.from, '20260102');
});
test('cash dividends reinvest once; a two-for-one split changes units, not wealth', () => {
  const b = batch(); b.calendar = {start: '20260102', end: '20260106', sessions: ['20260102', '20260105', '20260106']};
  b.series.forEach(s => {s.prices = [{date: '20260102', close: '100'}, {date: '20260105', close: '99'}, {date: '20260106', close: '49.5'}];
    s.actions = [{ex_div_date: '2026-01-05', per_cash_div: '2'}, {ex_div_date: '2026-01-06', split_ratio: '0.5', split_base: '1', split_ert: '2'}];});
  const series = buildBenchmarkSeries(b, 'SPY', 'dividend-split');
  near(series.points[1].totalReturn, '1.01'); near(series.points[2].totalReturn, '1.01');
  assert.equal(benchmarkAt(series, '20260104')?.date, '20260102');
});
test('missing trading sessions, invalid prices and unsupported actions are isolated', () => {
  for (const mutate of [
    (b: BenchmarkBatch) => b.series[0].prices.splice(1, 1),
    (b: BenchmarkBatch) => {b.series[0].prices[1].close = '0';},
    (b: BenchmarkBatch) => {b.series[0].actions = [{ex_div_date: '2026-01-02', spin_off_ratio: '0.5'}];},
    (b: BenchmarkBatch) => {b.series[0].actions = [{ex_div_date: '2026-01-02', per_cash_div: '1', split_ratio: '.5'}];},
    (b: BenchmarkBatch) => {b.series[0].actions = [{ex_div_date: '2026-01-02', per_cash_div: '1'}, {ex_div_date: '2026-01-02', per_cash_div: '1'}];},
  ]) {const b = batch(); mutate(b); assert.throws(() => buildBenchmarkSeries(b, 'SPY', 'invalid')); assert.doesNotThrow(() => buildBenchmarkSeries(b, 'QQQ', 'valid'));}
  assert.throws(() => validateBenchmarkBatch({...batch(), priceType: 'adjusted-close'}));
});
test('lagging source uses a common account cutoff; no-data source does not hide other valid series', () => {
  const b = batch(); b.series[1].prices.pop();
  const r = comparePerformance(snapshot(), '100', 'all', 'twr', view(b));
  assert.equal(r.end, '20260105'); assert.ok(r.notes.some(n => n.includes('对比截至')));
  assert.ok(r.points.at(-1)!.SPY !== null && r.points.at(-1)!.QQQ !== null);
  assert.equal(r.navPoints.at(-1)!.date, '20260205'); // NAV still uses latest account values.
  assert.deepEqual(r.reportRanges.return, {from:'20260102',to:'20260105'});
  assert.deepEqual(r.reportRanges.nav, {from:'20260102',to:'20260205'});
  const only = view(); delete only.series.QQQ; only.issues.QQQ = '来源暂不可用';
  const one = comparePerformance(snapshot(), '100', 'all', 'twr', only);
  assert.equal(one.end, '20260205'); assert.equal(one.points.at(-1)!.QQQ, null); assert.equal(one.points.at(-1)!.excessQQQ, null);
});
test('benchmark without a prior anchor cannot silently move the account start', () => {
  const b = batch(); b.calendar.start = '20260102'; b.calendar.sessions.shift(); b.series.forEach(s => s.prices.shift());
  const r = comparePerformance(snapshot(), '100', 'all', 'twr', view(b));
  assert.equal(r.openingDate, '20260101'); assert.equal(r.benchmarks.SPY.available, false);
  near(r.points.at(-1)!.account, 65); assert.equal(r.points.at(-1)!.SPY, null);
});

const allocationFixture = () => ({status: 'passed' as const, days: [{date: '20261204', nav: '1000', cashBase: '600', dividendAccrual: '10', interestAccrual: '-2', rates: {USD: '1'},
  cash: [{currency: 'USD', balance: '600'}], positions: [{conid: '1', symbol: 'EXAMPLE', currency: 'USD', quantity: '1', baseValue: '392'}]} as unknown as Day]});
test('allocation includes accruals, cash and retains the signs of negative balances', () => {
  const s = allocationFixture(), r = summarizeAllocation(s);
  assert.equal(r.securityCount, 1); assert.equal(r.mode, 'signed');
  assert.deepEqual(r.items.map(p => p.value), ['392', '600', '10', '-2']);
  near(r.items.at(-1)!.weight, '-.2');
  assert.equal(Decimal.sum(...r.items.map(p => p.weight!)).toFixed(), '100');
  s.days[0].interestAccrual = '0'; s.days[0].nav = '1002';
  assert.equal(summarizeAllocation(s).mode, 'donut');
});
test('negative currency cash is not netted into a positive cash pie; missing FX or imbalance is unavailable', () => {
  const s = allocationFixture(); s.days[0].rates.EUR = '1';
  s.days[0].cash = [{currency: 'USD', balance: '700'}, {currency: 'EUR', balance: '-100'}];
  const r = summarizeAllocation(s); assert.equal(r.mode, 'signed'); assert.ok(r.items.some(p => p.id === 'cash-EUR' && p.value === '-100'));
  delete s.days[0].rates.EUR; assert.equal(summarizeAllocation(s).mode, 'unavailable');
  const mismatch = allocationFixture(); mismatch.days[0].nav = '1001';
  assert.equal(summarizeAllocation(mismatch).mode, 'unavailable');
});
