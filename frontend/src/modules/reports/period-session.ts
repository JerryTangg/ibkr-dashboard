import type {ReportMatch} from '@backend/reports-match';
import type {PublicReportJob} from '@backend/reports-store';
import type {ReportRange} from '@backend/reports';
import {pendingJob, reportApi, type ReportView} from './api';
import {rangeError} from './dates';
import {reportPollDelay, waitForReportPoll} from './polling';

export type PeriodState = {loading: boolean; requesting: boolean; verifying: boolean; lookup: ReportMatch | null; current: ReportView | null; task: PublicReportJob | null; error: string; stopped: boolean};
export const initialPeriodState = (): PeriodState => ({loading: true, requesting: false, verifying: false, lookup: null, current: null, task: null, error: '', stopped: false});
type Dependencies = {api: typeof reportApi; wait: typeof waitForReportPoll; now: () => number; requestKey: () => string};
// One session owns one fixed chart interval. Every asynchronous continuation must
// retain both its selection generation and its abort signal, even after POST.
export function createPeriodSession(input: ReportRange & {snapshot?: string}, publish: (state: PeriodState) => void, overrides: Partial<Dependencies> = {}) {
  const range = {from: input.from, to: input.to};
  const context: Record<string, string> = input.snapshot ? {snapshot: input.snapshot} : {};
  const deps: Dependencies = {api: reportApi, wait: waitForReportPoll, now: () => performance.now(), requestKey: () => crypto.randomUUID(), ...overrides};
  let state = initialPeriodState(), generation = 0, controller = new AbortController(), stopped = false, key: string | null = null;
  const update = (next: Partial<PeriodState>) => {if (!stopped) {state = {...state, ...next}; publish(state);}};
  const begin = () => {controller.abort(); controller = new AbortController(); return {selection: ++generation, signal: controller.signal};};
  const alive = (selection: number, signal: AbortSignal) => !stopped && !signal.aborted && generation === selection;
  const exact = (value: ReportRange) => value.from === range.from && value.to === range.to;
  const matches = (value: ReportMatch) => exact(value.requested) && (!value.match || exact(value.match.job) && exact(value.match.report.requested)) && (!value.task || exact(value.task));
  async function watch(job: PublicReportJob, selection: number, signal: AbortSignal, immediate = false) {
    let remaining = 5 * 60 * 1000;
    try {
      while (alive(selection, signal)) {
        const delay = immediate ? 0 : reportPollDelay(job); immediate = false;
        if (delay) await deps.wait(delay, signal);
        if (!alive(selection, signal)) return;
        const start = deps.now(), next = await deps.api<ReportView>('/' + job.id, {signal});
        if (!alive(selection, signal)) return;
        if (!exact(next.job) || next.report && !exact(next.report.requested)) throw Error('报表期间不一致，请重新查找');
        update({task: next.job, verifying: !!next.report});
        if (next.report) {
          // Completion is not authorization to display. An old range pointer or
          // current Flex connection can still return another account's report.
          const verified = await deps.api<ReportMatch>('/match?' + new URLSearchParams({...range, ...context, job: next.job.id}), {signal});
          if (!alive(selection, signal)) return;
          if (!matches(verified)) throw Error('报表期间不一致，请重新查找');
          if (!verified.match || verified.match.job.id !== next.job.id) {
            update({lookup: verified, verifying: false, stopped: true, error: verified.status === 'unreadable' ? '本次归档暂不可读取，请重试查找或从历史选择。' : '本次报表的账户或来源未能确认，请检查连接或从历史选择。'}); return;
          }
          update({lookup: verified, current: verified.match, verifying: false, stopped: false, error: ''}); return;
        }
        if (!pendingJob(next.job)) {update({error: next.job.error || '获取未完成，请重试'}); return;}
        remaining -= delay + deps.now() - start;
        if (remaining <= 0) {update({stopped: true}); return;}
        job = next.job;
      }
    } catch (error) {if (alive(selection, signal)) update({verifying: false, error: (error as Error).message, stopped: true});}
  }
  async function lookup() {
    const {selection, signal} = begin(); update({...initialPeriodState()});
    try {
      const value = await deps.api<ReportMatch>('/match?' + new URLSearchParams({...range, ...context}), {signal});
      if (!alive(selection, signal)) return;
      if (!matches(value)) throw Error('报表期间不一致，请重试');
      update({lookup: value, loading: false, current: value.match, task: value.task});
      if (!value.match && value.task && pendingJob(value.task)) void watch(value.task, selection, signal);
    } catch (error) {if (alive(selection, signal)) update({loading: false, error: (error as Error).message});}
  }
  async function request(refresh = false) {
    if (!state.lookup || state.loading || state.requesting || state.verifying || !state.lookup.configured) return;
    const invalid = rangeError(range.from, range.to, state.lookup.latestDate);
    if (invalid) {update({error: invalid}); return;}
    const {selection, signal} = begin(); key ||= deps.requestKey();
    update({requesting: true, error: '', stopped: false});
    try {
      const job = await deps.api<PublicReportJob>('', {method: 'POST', signal, headers: {'Content-Type': 'application/json', 'Idempotency-Key': key}, body: JSON.stringify({...range, refresh})});
      if (!alive(selection, signal)) return;
      if (!exact(job)) throw Error('报表期间不一致，请重新查找');
      key = null; update({task: job});
      if (pendingJob(job) || job.status === 'ready') void watch(job, selection, signal, job.status === 'ready');
      else update({error: job.error || '获取未完成，请重试'});
    } catch (error) {if (alive(selection, signal)) update({error: (error as Error).message});}
    finally {if (alive(selection, signal)) update({requesting: false});}
  }
  return {lookup, request,
    continue() {if (!state.task || !pendingJob(state.task)) return; const {selection, signal} = begin(); update({stopped: false, error: ''}); void watch(state.task, selection, signal);},
    stop() {stopped = true; generation++; controller.abort();},
  };
}
