import type {PerformancePeriod} from '@backend/performance-comparison';
import type {ReturnMethod} from '@backend/performance';
import type {ReportRange} from '@backend/reports';

export type ChartOptions = {period: PerformancePeriod; method: ReturnMethod; metric: 'return' | 'nav'; visible: {SPY: boolean; QQQ: boolean}};
export type ChartReportEntry = ChartOptions & ReportRange & {snapshot: string; returnId: string};
const periods = ['1m', '3m', '6m', '1y', 'all'];
export const isChartEntry = (search: string) => new URLSearchParams(search).get('via') === 'chart';
function validDate(value: string) {
  if (!/^\d{8}$/.test(value)) return false;
  const iso = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}`;
  const time = Date.parse(iso + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === iso;
}
export function parseChartEntry(search: string): ChartReportEntry | null {
  const q = new URLSearchParams(search), from = q.get('from') || '', to = q.get('to') || '';
  if (!isChartEntry(search) || !validDate(from) || !validDate(to) || from > to || !periods.includes(q.get('period') || '') ||
    !['twr', 'mwr'].includes(q.get('method') || '') || !['return', 'nav'].includes(q.get('metric') || '') ||
    !['0', '1'].includes(q.get('spy') || '') || !['0', '1'].includes(q.get('qqq') || '') ||
    !/^[a-zA-Z0-9-]{1,160}$/.test(q.get('snapshot') || '') || !/^[a-f0-9-]{36}$/.test(q.get('returnId') || '')) return null;
  return {from, to, snapshot: q.get('snapshot')!, returnId: q.get('returnId')!, period: q.get('period') as PerformancePeriod,
    method: q.get('method') as ReturnMethod, metric: q.get('metric') as ChartOptions['metric'], visible: {SPY: q.get('spy') === '1', QQQ: q.get('qqq') === '1'}};
}
function query(entry: ChartReportEntry) {
  return new URLSearchParams({via: 'chart', from: entry.from, to: entry.to, snapshot: entry.snapshot, returnId: entry.returnId,
    period: entry.period, method: entry.method, metric: entry.metric, spy: entry.visible.SPY ? '1' : '0', qqq: entry.visible.QQQ ? '1' : '0'}).toString();
}
export const chartReportHref = (entry: ChartReportEntry) => '/reports?' + query(entry);
export const chartReturnHref = (entry: ChartReportEntry) => '/?' + query(entry);
export function rememberChart(entry: ChartReportEntry) {
  try {sessionStorage.setItem('fomo:chart-return:' + entry.returnId, String(window.scrollY));} catch { /* URL retains all selections. */ }
  window.history.replaceState(window.history.state, '', chartReturnHref(entry));
}
export function restoreChartPosition(entry: ChartReportEntry, target: HTMLElement | null) {
  let top: number | null = null;
  try {const saved = sessionStorage.getItem('fomo:chart-return:' + entry.returnId); if (saved !== null && Number.isFinite(Number(saved))) top = Math.max(0, Number(saved));} catch { /* Position is optional. */ }
  target?.focus({preventScroll: true});
  if (top !== null) window.scrollTo({top, behavior: 'instant'});
  else target?.closest('section')?.scrollIntoView({block: 'start'});
}
export const reportSettingsHref = (entry: ChartReportEntry) => '/data?returnTo=' + encodeURIComponent(chartReportHref(entry)) + '#report-connection';
export function reportSettingsReturn(search: string): string | null {
  const value = new URLSearchParams(search).get('returnTo');
  if (!value?.startsWith('/reports?')) return null;
  const entry = parseChartEntry(value.slice('/reports'.length));
  return entry ? chartReportHref(entry) : null;
}
