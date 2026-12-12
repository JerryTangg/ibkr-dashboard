import DecimalJs from 'decimal.js';
import {AccountingError} from './accounting-error';
import type {PerformanceLedger} from './ledger-view-types';
import type {ReportMetadata, ReportPoint} from './reports';
import {summarizePerformance} from './performance';
import {calendarDay, dateAt} from './performance-dates';

type BoundaryLedger = Pick<PerformanceLedger, 'status' | 'days'> & {opening?: string | null};
const Decimal = DecimalJs.clone({precision: 40, rounding: DecimalJs.ROUND_HALF_EVEN});
function mismatch(): never {
  throw new AccountingError('REPORT_SOURCE_MISMATCH', '报表与图表的净资产或资金流来源不一致，请重新核查');
}
function equalAmount(a: string | null, b: string) {
  try {return a !== null && new Decimal(a).minus(b).abs().lte('0.01');} catch {return false;}
}

// Keep the original available for independent reading. A contextual view may
// use a different opening date, but always needs verified opening evidence.
export function withSnapshotBoundary(report: ReportMetadata, ledger: BoundaryLedger): ReportMetadata {
  if (ledger.status !== 'passed' || report.currency !== 'USD' || report.issueCodes?.includes('DAILY_ROW_CONFLICT')) mismatch();
  const {from, to} = report.requested, selected = ledger.days.filter(day => day.date >= from && day.date <= to);
  const {valuations, issue} = report.overview;
  if (!valuations?.length) {
    throw new AccountingError('REPORT_EVIDENCE_UNAVAILABLE', issue || '归档缺少逐日核对依据');
  }
  if (!selected.length || selected.length !== valuations.length) mismatch();
  const previous = ledger.days.filter(day => day.date < from).at(-1);
  const opening = previous ? previous.nav : ledger.opening;
  if (!opening) throw new AccountingError('SNAPSHOT_OPENING_UNAVAILABLE', '快照期初净资产暂不可核实，请重试或从历史查看独立报表');
  if (!equalAmount(report.overview.opening, opening) || !equalAmount(valuations[0].opening, opening)) mismatch();
  for (const [i, day] of selected.entries()) {
    const source = valuations[i];
    if (source.date !== day.date || !equalAmount(source.nav, day.nav) || !equalAmount(source.netFlow, day.netFlow) ||
      !new Decimal(source.dailyTwr).eq(day.dailyTwr)) mismatch();
  }
  // An incomplete report may still contain contradictory evidence. Reject
  // such evidence first, before considering fallback to an older reading.
  if (issue) throw new AccountingError('REPORT_EVIDENCE_UNAVAILABLE', issue);

  // All intervals, including the account's very first day, must use the chart's
  // unrounded balances and flows. A cent of tolerance can matter for small NAVs.
  const openingDate = previous?.date ?? dateAt(calendarDay(selected[0].date) - 1);
  const dietz = summarizePerformance({status: 'passed', days: selected}, opening, openingDate);
  const points: ReportPoint[] = [{date: openingDate, nav: opening, twr: '0', mwr: new Decimal(opening).gt(0) ? '0' : null}];
  let twr = new Decimal(1), netFlow = new Decimal(0);
  for (const [i, day] of selected.entries()) {
    twr = twr.times(new Decimal(day.dailyTwr).div(100).plus(1));
    netFlow = netFlow.plus(day.netFlow);
    points.push({date: day.date, nav: day.nav, twr: twr.minus(1).times(100).toFixed(), mwr: dietz.points[i].mwr});
  }
  const last = points.at(-1)!;
  return {...report, overview: {...report.overview, opening, openingDate,
    openingBasis: previous ? 'previous-valuation' : 'previous-calendar-day', points,
    ending: last.nav, netFlow: netFlow.toFixed(), profit: dietz.periodProfit, twr: last.twr, mwr: last.mwr,
    issue: dietz.issue}};
}
