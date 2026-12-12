import type {ReportRange} from '@backend/reports';
import type {PublicReportJob} from '@backend/reports-store';

export type ReportRequest = {range: ReportRange; refresh: boolean; key: string};
export type ReportFailure = {message: string} & (
  {kind: 'request'; request: ReportRequest} | {kind: 'task'; job: PublicReportJob} |
  {kind: 'read'; id: string} | {kind: 'list'} | {kind: 'download'; hash: string} | {kind: 'input'});
export function freezeReportRequest(range: ReportRange, refresh: boolean, key = crypto.randomUUID()): ReportRequest {
  return {range: {from: range.from, to: range.to}, refresh, key};
}
// A transport failure says nothing about whether the server accepted the POST.
// All entry points share the same frozen request until a job is acknowledged.
export function createReportSubmissions() {
  const pending = new Map<string, ReportRequest>();
  const signature = (range: ReportRange, refresh: boolean) => [range.from, range.to, refresh].join(':');
  return {
    start(range: ReportRange, refresh: boolean, retry?: ReportRequest) {
      const id = signature(range, refresh);
      const request = pending.get(id) ?? retry ?? freezeReportRequest(range, refresh);
      pending.set(id, request);
      return request;
    },
    acknowledge(request: ReportRequest) {
      const id = signature(request.range, request.refresh);
      if (pending.get(id) === request) pending.delete(id);
    },
  };
}
export function retryReportRequest(failure: ReportFailure): ReportRequest | null {
  if (failure.kind === 'request') return failure.request;
  if (failure.kind === 'task' && failure.job.status === 'failed') return freezeReportRequest(failure.job, true);
  return null;
}
export function reportRetryLabel(failure: ReportFailure) {
  if (failure.kind === 'task') return failure.job.status === 'failed'
    ? `重新获取 ${failure.job.from} — ${failure.job.to} 报表` : `继续检查 ${failure.job.from} — ${failure.job.to}`;
  if (failure.kind === 'request') return `重发 ${failure.request.range.from} — ${failure.request.range.to} 请求`;
  return {read: '重试读取', list: '重试列表', download: '重试下载', input: '检查日期'}[failure.kind];
}
