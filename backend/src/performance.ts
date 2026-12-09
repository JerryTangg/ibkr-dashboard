import DecimalJs from 'decimal.js';
import type {Snapshot, Day} from './accounting';
import {calendarDay} from './performance-dates';

const Decimal = DecimalJs.clone({precision: 40, rounding: DecimalJs.ROUND_HALF_EVEN});

export type ReturnMethod = 'twr' | 'mwr';
export type PerformancePoint = {date: string; mwr: string | null; issue: string | null};
export type PerformanceSummary = {
  currency: 'USD'; method: 'modified-dietz'; cashFlowTiming: 'end-of-day';
  inception: string; periodProfit: string | null; points: PerformancePoint[]; issue: string | null;
};

function amount(value: string | null | undefined) {
  if (value === undefined || value === null || value === '') throw Error('缺少收益计算数据');
  const n = new Decimal(value);
  if (!n.isFinite()) throw Error('收益计算数据无效');
  return n;
}

// Account-level MWR, using IBKR's Modified Dietz/end-of-day convention:
// https://www.ibkrguides.com/portfolioanalyst/money-weighted-return-white-paper-ca.pdf
// Each point is a cumulative, non-annualized period return from the first
// statement's opening boundary. A selected interval supplies its actual prior
// valuation date (which can precede a weekend), not an invented previous day.
export function summarizePerformance(snapshot: {status: Snapshot['status']; days: Pick<Day,'date'|'nav'|'netFlow'>[]}, openingNav: string | null, openingDate?: string): PerformanceSummary {
  const result: PerformanceSummary = {currency: 'USD', method: 'modified-dietz', cashFlowTiming: 'end-of-day',
    inception: snapshot.days[0]?.date || '', periodProfit: null, points: [], issue: null};
  try {
    if (snapshot.status !== 'passed' || !snapshot.days.length) throw Error('缺少已核验的收益数据');
    const opening = amount(openingNav);
    if (opening.lt(0)) throw Error('期初净资产为负，暂不计算资金加权收益率');
    const start = openingDate ? calendarDay(openingDate) : calendarDay(snapshot.days[0].date) - 1;
    if (start >= calendarDay(snapshot.days[0].date)) throw Error('期初日期必须早于首个收益日');
    let previous = start, flows = new Decimal(0), datedFlows = new Decimal(0);
    for (const day of snapshot.days) {
      const end = calendarDay(day.date);
      if (end <= previous) throw Error('收益日期重复或未按时间排序');
      const flow = amount(day.netFlow), nav = amount(day.nav), elapsed = end - start;
      flows = flows.plus(flow);
      datedFlows = datedFlows.plus(flow.times(end - start));
      // Calendar-day weights include weekends; a flow on the valuation date
      // has zero weight. Trades, FX, dividends and internal fees are not flows.
      const capital = opening.plus(flows.minus(datedFlows.div(elapsed)));
      const valid = capital.gt(0);
      const profit = nav.minus(opening).minus(flows);
      result.periodProfit = profit.toFixed();
      result.points.push({date: day.date, mwr: valid ? profit.div(capital).times(100).toFixed() : null,
        issue: valid ? null : '加权投入资金不足，暂无法计算'});
      previous = end;
    }
  } catch (error) {
    result.issue = error instanceof Error ? error.message : '资金加权收益率暂不可用';
    // Invalid inputs invalidate the series; do not retain partial values.
    result.periodProfit = null;
    result.points = snapshot.days.map(day => ({date: day.date, mwr: null, issue: result.issue}));
  }
  return result;
}
