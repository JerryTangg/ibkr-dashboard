import type {Bar, Interval} from '@backend/stock-kline/types';
import type {TimelineSlot} from './model';

export type LoadedTradingDay = {date: string; first: Bar; last: Bar};

export function loadedTradingDays(bars: readonly Bar[]): LoadedTradingDay[] {
  const days = new Map<string, LoadedTradingDay>();
  for (const bar of bars) {
    const day = days.get(bar.tradingDate);
    if (!day) days.set(bar.tradingDate, {date: bar.tradingDate, first: bar, last: bar});
    else {
      if (bar.periodStart < day.first.periodStart) day.first = bar;
      if (bar.periodStart > day.last.periodStart) day.last = bar;
    }
  }
  return [...days.values()].sort((a, b) => b.date.localeCompare(a.date));
}

export function shortTradingDate(date: string) {
  return `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
}

type AxisPoint = {slot: TimelineSlot; x: number};
export const dateTickWidth = 60;

/** Positions on the shared price/volume time scale, in CSS pixels. */
export function layoutTimeAxis(points: AxisPoint[], interval: Interval, width: number, spacing: number) {
  const dates: {date: string; x: number}[] = [];
  const dividers: {date: string; x: number}[] = [];
  const ticks: AxisPoint[] = [];
  const dayStarts: {date: string; left: number}[] = [];
  if (interval.endsWith('m')) {
    for (const [index, {slot, x}] of points.entries()) {
      if (x + spacing / 2 <= 0 || x - spacing / 2 >= width) continue;
      const date = slot.tradingDate;
      if (date === dayStarts.at(-1)?.date) continue;
      const left = x - spacing / 2;
      dayStarts.push({date, left});
      const previous = points[index - 1]?.slot;
      if (previous && previous.tradingDate !== date && left > 0) dividers.push({date, x: left});
    }
  }

  const stride = dateTickWidth + 6;
  const capacity = Math.max(0, Math.floor((width + 6) / stride));
  // Preserve the first visible date and as many subsequent dates as the axis
  // can fit. Even at extreme zoom-out each day's divider remains visible.
  const count = Math.min(dayStarts.length, capacity);
  let nextLeft = 0;
  for (let index = 0; index < count; index++) {
    const day = dayStarts[count > 1 ? Math.round(index * (dayStarts.length - 1) / (count - 1)) : 0];
    const limit = width - dateTickWidth - (count - index - 1) * stride;
    const left = Math.min(limit, Math.max(nextLeft, day.left + 2));
    dates.push({date: day.date, x: left + dateTickWidth / 2});
    nextLeft = left + stride;
  }

  let lastX = -Infinity;
  for (const point of points) {
    const {x} = point;
    if (x < 26 || x > width - 26 || x - lastX < 68) continue;
    if (dates.some(day => Math.abs(day.x - x) < dateTickWidth / 2 + 22)) continue;
    ticks.push(point);
    lastX = x;
  }
  return {dates, dividers, ticks};
}
