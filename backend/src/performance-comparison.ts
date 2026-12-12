import DecimalJs from 'decimal.js';
import {dailyTwr} from './daily-validation';
import type {Snapshot, Day} from './accounting';
import {BENCHMARKS, benchmarkAt, type BenchmarkSymbol, type BenchmarkView} from './benchmarks';
import {calendarDay, dateAt, monthsAgo} from './performance-dates';
import {summarizePerformance, type ReturnMethod} from './performance';

const D = DecimalJs.clone({precision: 40, rounding: DecimalJs.ROUND_HALF_EVEN});
export const PERIODS = ['1m', '3m', '6m', '1y', 'all'] as const;
export type PerformancePeriod = typeof PERIODS[number];
export type ComparisonPoint = {date: string; kind: 'opening' | 'valuation'; nav: string | null; account: string | null; issue: string | null;
  SPY: string | null; QQQ: string | null; excessSPY: string | null; excessQQQ: string | null; SPYDate: string | null; QQQDate: string | null};
export type ComparisonSummary = {
  snapshotId: string; period: PerformancePeriod; method: ReturnMethod; currency: 'USD';
  requestedStart: string; requestedEnd: string; openingDate: string; start: string; end: string;
  reportRanges: {return: {from: string; to: string} | null; nav: {from: string; to: string} | null};
  points: ComparisonPoint[]; navPoints: {date: string; nav: string}[]; notes: string[]; issue: string | null;
  benchmarks: Record<BenchmarkSymbol, {available: boolean; issue: string | null; version: string | null; collectedAt: string | null; openingValuation: string | null; closingValuation: string | null}>;
};
const emptyBenchmark = () => ({available: false, issue: null, version: null, collectedAt: null, openingValuation: null, closingValuation: null});
const amount = (v: string) => {if (!v || !new D(v).isFinite()) throw Error('收益数据无效'); return new D(v);};

export function comparePerformance(current: {id: string; data: {status:Snapshot['status'];days:Pick<Day,'date'|'nav'|'netFlow'|'dailyTwr'>[]}}, openingNav: string | null,
  period: PerformancePeriod, method: ReturnMethod, benchmarks: BenchmarkView): ComparisonSummary {
  const result: ComparisonSummary = {snapshotId: current.id, period, method, currency: 'USD', requestedStart: '', requestedEnd: '',
    openingDate: '', start: '', end: '', reportRanges: {return: null, nav: null}, points: [], navPoints: [], notes: [], issue: null, benchmarks: {SPY: emptyBenchmark(), QQQ: emptyBenchmark()}};
  try {
    const {days, status} = current.data;
    if (status !== 'passed' || !days.length) throw Error('缺少已核验的账户收益数据');
    let prev = -Infinity;
    for (const day of days) {
      const at = calendarDay(day.date); if (at <= prev) throw Error('账户收益日期重复或无序');
      prev = at; amount(day.nav); amount(day.netFlow);
    }
    const months = {all: 0, '1m': 1, '3m': 3, '6m': 6, '1y': 12}[period];
    result.requestedEnd = days.at(-1)!.date;
    result.requestedStart = period === 'all' ? days[0].date : monthsAgo(result.requestedEnd, months);
    const firstIndex = days.findIndex(day => day.date >= result.requestedStart);
    const selected = days.slice(firstIndex);
    result.start = selected[0].date;
    result.openingDate = firstIndex > 0 ? days[firstIndex - 1].date : dateAt(calendarDay(result.start) - 1);
    const opening = firstIndex > 0 ? days[firstIndex - 1].nav : openingNav;
    result.navPoints = selected.map(day => ({date: day.date, nav: day.nav}));
    result.reportRanges.nav = {from: selected[0].date, to: selected.at(-1)!.date};
    if (period !== 'all' && result.requestedStart < days[0].date) result.notes.push(`仅有自 ${days[0].date} 起的账户数据`);
    let cutoff = result.requestedEnd;
    if (method === 'twr') {
      for (const symbol of BENCHMARKS) {
        const series = benchmarks.series[symbol];
        const openingPrice = series && benchmarkAt(series, result.openingDate);
        const meta = result.benchmarks[symbol];
        meta.issue = benchmarks.issues[symbol] || null;
        if (!series || !openingPrice || series.through < result.start) {
          meta.issue ||= series ? '缺少所选期间的基准期初或日线' : '等待完整的基准日线';
          continue;
        }
        meta.available = true; meta.version = series.version; meta.collectedAt = series.collectedAt;
        meta.openingValuation = openingPrice.date;
        cutoff = cutoff < series.through ? cutoff : series.through;
      }
    }
    const interval = selected.filter(day => day.date <= cutoff);
    if (!interval.length) throw Error('所选期间缺少共同估值日期');
    result.end = interval.at(-1)!.date;
    if (result.end !== result.requestedEnd) result.notes.push(`对比截至 ${result.end}`);
    const dietz = method === 'mwr' ? summarizePerformance({status, days: interval}, opening, result.openingDate) : null;
    const mwr = new Map(dietz?.points.map(point => [point.date, point]));
    let twr = new D(1);
    const accountPoints: ComparisonPoint[] = interval.map(day => {
      const rate = dailyTwr(day.dailyTwr);
      twr = twr.times(rate.div(100).plus(1));
      return {date: day.date, kind: 'valuation', nav: day.nav,
        account: method === 'twr' ? twr.minus(1).times(100).toFixed() : mwr.get(day.date)?.mwr ?? null,
        issue: method === 'mwr' ? mwr.get(day.date)?.issue ?? dietz?.issue ?? null : null,
        SPY: null, QQQ: null, excessSPY: null, excessQQQ: null, SPYDate: null, QQQDate: null};
    });
    result.points = [{date: result.openingDate, kind: 'opening', nav: opening,
      account: method === 'twr' || (opening !== null && amount(opening).gt(0)) ? '0' : null,
      issue: method === 'mwr' && (opening === null || !amount(opening).gt(0)) ? '期初投入资金不足' : null,
      SPY: null, QQQ: null, excessSPY: null, excessQQQ: null, SPYDate: null, QQQDate: null}, ...accountPoints];
    if (method === 'twr') for (const symbol of BENCHMARKS) {
      const series = benchmarks.series[symbol], meta = result.benchmarks[symbol];
      if (!series || !meta.available) continue;
      const base = benchmarkAt(series, result.openingDate)!;
      const valuations = result.points.map(point => benchmarkAt(series, point.date));
      if (valuations.some(point => point === null)) {meta.available = false; meta.issue = '基准估值日存在缺口'; continue;}
      result.points.forEach((point, i) => {
        const price = valuations[i]!;
        const value = amount(price.totalReturn).div(base.totalReturn).minus(1).times(100);
        point[symbol] = value.toFixed(); point[`${symbol}Date`] = price.date;
        point[`excess${symbol}`] = point.account === null ? null : amount(point.account).minus(value).toFixed();
      });
      meta.closingValuation = valuations.at(-1)!.date;
    }
    result.reportRanges.return = {from: result.start, to: result.end};
  } catch (error) {
    result.issue = error instanceof Error ? error.message : '收益对比暂不可用';
    result.points = [];
    for (const symbol of BENCHMARKS) result.benchmarks[symbol].available = false;
  }
  return result;
}
