import {apiFetch} from '../access/transport';
import type {ReportMetadata, ReportRowsPage} from '@backend/reports';
import type {PublicReportJob} from '@backend/reports-store';
export type ReportList = {jobs: PublicReportJob[]; total: number; configured: boolean; latestDate: string};
export type ReportView = {job: PublicReportJob; report: ReportMetadata | null};
export async function reportApi<T>(path = '', init: RequestInit = {}): Promise<T> {
  const response = await apiFetch('/api/v1/reports' + path, {...init, signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000)});
  const body = await response.json() as T & {message?: string};
  if (!response.ok) throw Error(body.message || '报表暂时无法读取，请重试');
  return body as T;
}
export const getRows = (id: string, query: URLSearchParams, signal: AbortSignal) => reportApi<ReportRowsPage>(`/${id}/rows?${query}`, {signal});
export function reportTitle(job: Pick<PublicReportJob, 'from' | 'to'>) {
  const y = job.from.slice(0, 4), m = job.from.slice(4, 6);
  const last = new Date(Date.UTC(Number(y), Number(m), 0)).getUTCDate();
  return job.from.endsWith('01') && job.to === `${y}${m}${last}` ? `${y} 年 ${Number(m)} 月报表` : '自定义期间报表';
}
export const pendingJob = (job: PublicReportJob) => ['queued', 'waiting', 'running'].includes(job.status);
