import DecimalJs from 'decimal.js';
import {calendarDay, dateAt} from './performance-dates';

const D = DecimalJs.clone({precision: 40, rounding: DecimalJs.ROUND_HALF_EVEN});
export const BENCHMARKS = ['SPY', 'QQQ'] as const;
export type BenchmarkSymbol = typeof BENCHMARKS[number];
export type BenchmarkPrice = {date: string; close: string};
export type RehabAction = {ex_div_date: string; [field: string]: string | null};
export type BenchmarkInput = {symbol: BenchmarkSymbol; prices: BenchmarkPrice[]; actions: RehabAction[]; issue?: string};
export type BenchmarkBatch = {version: 1; source: 'futu-opend'; currency: 'USD'; priceType: 'unadjusted-close'; collectedAt: string;
  calendar: {start: string; end: string; sessions: string[]}; series: BenchmarkInput[]};
export type BenchmarkSeries = {symbol: BenchmarkSymbol; version: string; collectedAt: string; calendar: BenchmarkBatch['calendar'];
  through: string; points: (BenchmarkPrice & {totalReturn: string})[]};
export type BenchmarkView = {series: Partial<Record<BenchmarkSymbol, BenchmarkSeries>>; issues: Partial<Record<BenchmarkSymbol, string>>};

function decimal(value: unknown) {
  if (typeof value !== 'string' || !/^-?\d+(\.\d+)?$/.test(value) || value.length > 60) throw Error('基准数值无效');
  const n = new D(value); if (!n.isFinite()) throw Error('基准数值无效'); return n;
}
function dates(values: string[], start: string, end: string) {
  let previous = '';
  for (const date of values) {
    calendarDay(date);
    if (date <= previous || date < start || date > end) throw Error('基准日期重复、无序或越界');
    previous = date;
  }
}
export function validateBenchmarkBatch(input: unknown): asserts input is BenchmarkBatch {
  const b = input as BenchmarkBatch;
  if (!b || b.version !== 1 || b.source !== 'futu-opend' || b.currency !== 'USD' || b.priceType !== 'unadjusted-close') throw Error('基准来源或价格口径无效');
  if (!b.collectedAt || !Number.isFinite(Date.parse(b.collectedAt)) || Date.parse(b.collectedAt) > Date.now() + 300000) throw Error('基准获取时间无效');
  if (!b.calendar || !Array.isArray(b.calendar.sessions) || b.calendar.sessions.length > 4000) throw Error('缺少基准交易日历');
  if (calendarDay(b.calendar.end) < calendarDay(b.calendar.start)) throw Error('基准日期范围无效');
  dates(b.calendar.sessions, b.calendar.start, b.calendar.end);
  if (!b.calendar.sessions.length || !Array.isArray(b.series) || b.series.length !== 2 || BENCHMARKS.some(symbol => b.series.filter(s => s.symbol === symbol).length !== 1)) throw Error('基准标的或交易日历不完整');
}

const passiveFields = new Set(['split_base', 'split_ert', 'join_base', 'join_ert', 'forward_adj_factorA', 'forward_adj_factorB', 'backward_adj_factorA', 'backward_adj_factorB']);
// Futu split_ratio = old shares / new shares (1-to-2 is 0.5). Cash is
// reinvested at the ex-date regular close. QFQ/HFQ prices are never used as TR.
export function buildBenchmarkSeries(batch: BenchmarkBatch, symbol: BenchmarkSymbol, version: string): BenchmarkSeries {
  const input = batch.series.find(s => s.symbol === symbol)!;
  if (input.issue) throw Error('富途基准日线或公司行动读取失败');
  if (!Array.isArray(input.prices) || !input.prices.length || input.prices.length > 4000 || !Array.isArray(input.actions) || input.actions.length > 2000) throw Error('缺少完整基准数据');
  const {start, end, sessions} = batch.calendar;
  dates(input.prices.map(p => p.date), start, end);
  const last = input.prices.at(-1)!.date;
  const expected = sessions.filter(date => date <= last);
  if (expected.length !== input.prices.length || input.prices.some((p, i) => p.date !== expected[i])) throw Error('基准交易日行情缺失');
  const events = new Map<string, {cash: DecimalJs; split: DecimalJs}>();
  for (const action of input.actions) {
    const date = action.ex_div_date?.replaceAll('-', ''); calendarDay(date);
    if (date < start || date > last) continue;
    if (events.has(date)) throw Error('同日公司行动重复，待核验');
    if (!expected.includes(date)) throw Error('公司行动日期没有完整行情');
    let cash = new D(0), split = new D(1);
    if (action.per_cash_div != null) {cash = decimal(action.per_cash_div); if (cash.lt(0)) throw Error('现金分红无效');}
    if (action.split_ratio != null) {split = decimal(action.split_ratio); if (!split.gt(0)) throw Error('拆并股比例无效');}
    for (const [key, value] of Object.entries(action)) {
      if (key === 'ex_div_date' || value == null) continue;
      const number = decimal(value);
      if (!['per_cash_div', 'split_ratio'].includes(key) && !passiveFields.has(key) && !number.isZero()) throw Error('存在未覆盖的公司行动，待核验');
    }
    if (!split.eq(1) && !cash.isZero()) throw Error('同日分红及拆并股需单独核验');
    for (const [base, ert] of [['split_base', 'split_ert'], ['join_base', 'join_ert']]) {
      if (action[base] != null || action[ert] != null) {
        const a = decimal(action[base]), b = decimal(action[ert]);
        if (!a.gt(0) || !b.gt(0) || a.div(b).minus(split).abs().gt('0.00000001')) throw Error('拆并股数量与比例冲突');
      }
    }
    events.set(date, {cash, split});
  }
  let index = new D(1), previous: DecimalJs | undefined;
  const points = input.prices.map(price => {
    const close = decimal(price.close); if (!close.gt(0)) throw Error('基准收盘价非正');
    const action = events.get(price.date);
    if (previous) index = index.times(close.div(action?.split || 1).plus(action?.cash || 0).div(previous));
    previous = close;
    return {...price, totalReturn: index.toFixed()};
  });
  const nextMissing = sessions.find(date => date > last);
  return {symbol, version, collectedAt: batch.collectedAt, calendar: batch.calendar,
    through: nextMissing ? dateAt(calendarDay(nextMissing) - 1) : end, points};
}

// Carry a price only across calendar-confirmed non-trading days, never across a
// missing session. The actual valuation date remains available to the UI.
export function benchmarkAt(series: BenchmarkSeries, date: string) {
  if (date < series.calendar.start || date > series.through) return null;
  const point = series.points.findLast(p => p.date <= date);
  if (!point || series.calendar.sessions.some(session => session > point.date && session <= date)) return null;
  return point;
}
