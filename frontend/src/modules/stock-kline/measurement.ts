import Decimal from 'decimal.js';
import type {Gap} from '@backend/stock-kline/types';
import {readingState, timelineGaps, type TimelineSlot} from './model';

export type Measurement = {version: string} & (
  | {phase: 'start'; candidate: string | null}
  | {phase: 'end'; a: string; candidate: string}
  | {phase: 'complete'; a: string; b: string}
);

export type MeasurementPoint = {
  slot: TimelineSlot | null;
  state: string;
  confirmed: boolean;
};

// The wire accepts decimal strings up to 40 characters. Keep room for the
// full difference and division before rounding either displayed result.
const Price = Decimal.clone({precision: 120, rounding: Decimal.ROUND_HALF_UP});

export function measureCloses(start: string, end: string, precision: number) {
  const a = new Price(start);
  const change = new Price(end).minus(a);
  const percent = a.isZero() ? null : change.times(100).div(a);
  const signed = (value: Decimal, digits: number) =>
    (value.isZero() ? '' : value.isNegative() ? '−' : '+') + value.abs().toFixed(digits);
  return {
    change: signed(change, precision),
    percent: percent === null ? null : signed(percent, 2) + '%',
    direction: change.isZero() ? 'flat' : change.isNegative() ? 'down' : 'up',
  } as const;
}

export function measurementReadout(measurement: Measurement, slots: TimelineSlot[], gaps: Gap[], precision: number, frozen: boolean, loading: boolean) {
  const lastBar = slots.findLast(slot => slot.bar)?.bar || undefined;
  function point(key: string | null): MeasurementPoint {
    const slot = key ? slots.find(row => row.key === key) || null : null;
    const state = slot ? readingState(slot, lastBar, frozen) : loading ? '正在复核所选柱' : key ? '所选柱暂无数据' : '请选择一根柱';
    return {slot, state, confirmed: slot?.bar?.state === 'confirmed'};
  }

  const start = point(measurement.phase === 'start' ? measurement.candidate : measurement.a);
  const end = measurement.phase === 'start' ? null : point(measurement.phase === 'end' ? measurement.candidate : measurement.b);
  const explain = (label: string, point: MeasurementPoint) => [label, point.state, point.slot?.reason].filter(Boolean).join(' · ');
  let issue = '';
  if (!start.confirmed) issue = explain(measurement.phase === 'start' ? '候选起点' : '起点 A', start);
  else if (end && !end.confirmed) issue = explain(measurement.phase === 'end' ? '候选终点' : '终点 B', end);
  else if (end?.slot && start.slot && end.slot.start <= start.slot.start) issue = '请选择起点之后的收盘柱';

  const a = start.slot?.bar;
  const b = end?.slot?.bar;
  const result = measurement.phase === 'complete' && !issue && a && b ? measureCloses(a.close, b.close, precision) : null;
  const hasGap = !issue && a && b && a.periodEnd < b.periodStart
    ? timelineGaps(slots, gaps).some(gap => (gap.kind === 'disconnect' || gap.kind === 'unknown') && gap.from < b.periodStart && gap.to > a.periodEnd)
    : false;
  return {start, end, issue, result, hasGap};
}

export type MeasurementReadout = ReturnType<typeof measurementReadout>;
