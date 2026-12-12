import assert from 'node:assert/strict';
import test from 'node:test';
import type {Bar, Gap} from '../backend/src/stock-kline/types';
import {measureCloses, measurementReadout, type Measurement} from '../frontend/src/modules/stock-kline/measurement';
import {buildTimeline, localTime, tradingDate} from '../frontend/src/modules/stock-kline/model';
import {dateTickWidth, layoutTimeAxis, loadedTradingDays} from '../frontend/src/modules/stock-kline/trading-days';
import {syntheticBar} from './fixtures/stock-kline';
import {prototypeFive} from './fixtures/stock-kline-iteration';

const hk = 'Asia/Hong_Kong';
const ny = 'America/New_York';
const timeline = (bars: Bar[], gaps: Gap[] = [], missingSlots: string[] = [], zone = hk) => buildTimeline({
  bars, gaps, missingSlots, calendarSlots: [], zone, interval: '5m', now: Date.parse('2026-12-12T00:00:00Z'), interrupted: false,
});

test('loaded trading dates expose the first real bar and loaded range in exchange-date order', () => {
  const opening = syntheticBar('2026-12-10T01:30:00.000Z');
  const afternoon = syntheticBar('2026-12-10T05:00:00.000Z');
  const partial = syntheticBar('2026-12-11T05:00:00.000Z', {volumeShares: '0'});
  const rows = loadedTradingDays([afternoon, partial, opening]);
  assert.deepEqual(rows.map(row => row.date), ['2026-12-11', '2026-12-10']);
  assert.equal(rows[0].first, partial);
  assert.equal(localTime(rows[0].first.periodStart, hk), '13:00:00');
  assert.equal(rows[1].first, opening);
  assert.equal(rows[1].last, afternoon);
});

test('both axis dates fit a crowded narrow viewport, with a single divider across HK lunch and rollover', () => {
  const slots = timeline([
    syntheticBar('2026-12-10T03:55:00.000Z'), syntheticBar('2026-12-10T05:00:00.000Z'),
    syntheticBar('2026-12-11T05:00:00.000Z'), syntheticBar('2026-12-11T05:05:00.000Z'),
  ]);
  const points = slots.map((slot, i) => ({slot, x: 20 + 20 * i}));
  const axis = layoutTimeAxis(points, '5m', 225, 20);
  assert.deepEqual(axis.dates.map(p => p.date), ['2026-12-10', '2026-12-11']);
  assert.deepEqual(axis.dividers, [{date: '2026-12-11', x: 50}]);
  assert.ok(axis.dates[1].x - axis.dates[0].x > dateTickWidth);
  assert.ok(axis.ticks.every(tick => axis.dates.every(day => Math.abs(tick.x - day.x) >= dateTickWidth / 2 + 22)));
  for (const interval of ['day', 'week', 'month'] as const) {
    const native = layoutTimeAxis(points, interval, 225, 20);
    assert.deepEqual(native.dates, []);
    assert.deepEqual(native.dividers, []);
    assert.ok(native.ticks.length > 0);
  }
});

test('New York session dates survive the spring offset change and crowded minute compression', () => {
  const starts = ['2026-03-06T14:30:00.000Z', '2026-03-09T13:30:00.000Z', '2026-03-10T13:30:00.000Z'];
  const bars = starts.map(start => syntheticBar(start, {tradingDate: tradingDate(start, ny)}));
  assert.deepEqual(starts.map(start => localTime(start, ny)), ['09:30:00', '09:30:00', '09:30:00']);
  const points = timeline(bars, [], [], ny).map((slot, i) => ({slot, x: 6 + i * 12}));
  const axis = layoutTimeAxis(points, '1m', 126, 12);
  assert.deepEqual(axis.dates.map(p => p.date), ['2026-03-06', '2026-03-10']);
  assert.deepEqual(axis.dividers.map(p => p.date), ['2026-03-09', '2026-03-10']);
});

test('close-to-close change uses Decimal source values and rounds only the display', () => {
  assert.deepEqual(measureCloses('401.00', '401.80', 2), {change: '+0.80', percent: '+0.20%', direction: 'up'});
  assert.deepEqual(measureCloses('400', '398', 2), {change: '−2.00', percent: '−0.50%', direction: 'down'});
  assert.deepEqual(measureCloses('2.000', '2.000', 2), {change: '0.00', percent: '0.00%', direction: 'flat'});
  assert.deepEqual(measureCloses('0', '1', 2), {change: '+1.00', percent: null, direction: 'up'});
  assert.equal(measureCloses('2', '2.0001', 4).percent, '+0.01%');
  assert.equal(measureCloses('100000000000000000.0000000000001', '100000000000000000.0000000000003', 13).change, '+0.0000000000002');
});

const five = prototypeFive();
const [a, b, forming] = [five[13], five[18], five[19]];
const start: Measurement = {version: 'fixture:1', phase: 'start', candidate: a.barKey};
const chooseB = (candidate: string): Measurement => ({version: start.version, phase: 'end', a: a.barKey, candidate});
const completed: Measurement = {version: start.version, phase: 'complete', a: a.barKey, b: b.barKey};

test('only confirmed native bars can be chosen, and B must be later than A', () => {
  const rows = [...five.slice(0, 12), {...five[12], state: 'ended' as const}, ...five.slice(13)];
  const missing = '2026-12-11T06:40:00.000Z';
  const missingGap: Gap = {from: missing, to: '2026-12-11T06:45:00.000Z', kind: 'disconnect', reason: '等待同源补齐'};
  const slots = timeline(rows, [missingGap], [missing]);
  const read = (m: Measurement, frozen = false) => measurementReadout(m, slots, [missingGap], 2, frozen, false);
  assert.equal(read(start).issue, '');
  assert.equal(read(chooseB(a.barKey)).issue, '请选择起点之后的收盘柱');
  assert.equal(read(chooseB(rows[11].barKey)).issue, '请选择起点之后的收盘柱');
  assert.match(read(chooseB(rows[12].barKey)).issue, /待历史核对/);
  assert.match(read(chooseB(forming.barKey)).issue, /形成中/);
  assert.match(read(chooseB(forming.barKey), true).issue, /已冻结/);
  assert.match(read(chooseB(missing)).issue, /中断待补.*等待同源补齐/);
  assert.equal(read(chooseB(b.barKey)).result, null);
});

test('a measurement with an interior gap stays valid and rechecks both original keys after revision', () => {
  const missing = five[16];
  const gap: Gap = {from: missing.periodStart, to: missing.periodEnd, kind: 'unknown', reason: '模拟中间缺口'};
  const rows = five.filter(row => row !== missing);
  const read = (bars: Bar[], evidence = gap) => measurementReadout(completed, timeline(bars, [evidence], [missing.barKey]), [evidence], 2, false, false);
  assert.equal(read(rows).result?.change, '+0.80');
  assert.equal(read(rows).hasGap, true);
  assert.equal(read(rows, {...gap, kind: 'closed'}).hasGap, false);
  assert.equal(read(rows.map(row => row === b ? {...row, close: '401.4'} : row)).result?.change, '+0.40');
  assert.match(read(rows.map(row => row === a ? {...row, state: 'ended'} : row)).issue, /起点 A.*待历史核对/);
  assert.equal(read(rows.map(row => row === a ? {...row, state: 'ended'} : row)).result, null);
  const removed = read(rows.filter(row => row !== b));
  assert.match(removed.issue, /终点 B.*暂无数据/);
  assert.equal(removed.result, null);
});
