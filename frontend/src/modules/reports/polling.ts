import type {PublicReportJob} from '@backend/reports-store';

export function reportPollDelay({pollAfterMs, status}: Pick<PublicReportJob, 'status' | 'pollAfterMs'>) {
  if (typeof pollAfterMs !== 'number' || !Number.isFinite(pollAfterMs)) return status === 'queued' ? 1500 : 5000;
  return Math.max(250, Math.min(60000, pollAfterMs));
}

// A hidden tab does no polling. On return, a check that was already due
// runs immediately, without starting a fresh wait for the same deadline.
export function waitForReportPoll(delay: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const due = performance.now() + delay;
    let timer: ReturnType<typeof setTimeout>;
    function cleanup() {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
      signal.removeEventListener('abort', cancel);
    }
    function cancel() {cleanup(); reject(signal.reason);}
    function schedule() {
      clearTimeout(timer);
      if (!document.hidden) timer = setTimeout(() => {cleanup(); resolve();}, Math.max(0, due - performance.now()));
    }
    if (signal.aborted) {cancel(); return;}
    signal.addEventListener('abort', cancel, {once: true});
    document.addEventListener('visibilitychange', schedule);
    schedule();
  });
}
