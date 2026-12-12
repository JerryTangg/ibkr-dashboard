import {apiFetch} from '../access/transport';

export type AccountUpdate = {phase: 'checking' | 'pending' | 'waiting' | 'done' | 'attention' | 'idle'; asOf?: string | null; message?: string};
type Result = {status: string; asOf?: string | null; retryAfterSeconds?: number; error?: string; errorCode?: string};
type UpdateOptions = {
  signal: AbortSignal;
  notify: (state: AccountUpdate) => void;
  refresh: () => Promise<void>;
  request?: typeof apiFetch;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
};
const RECHECK_MS = 5 * 60 * 1000;

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const stop = () => {clearTimeout(timer); signal.removeEventListener('abort', stop); reject(signal.reason);};
    const timer = setTimeout(() => {signal.removeEventListener('abort', stop); resolve();}, ms);
    signal.addEventListener('abort', stop, {once: true});
    if (signal.aborted) stop();
  });
}

// Run only inside the unlocked dashboard. Reopening resumes the same durable
// server job; navigation between modules does not start another run.
export async function updateAccountOnOpen({signal, notify, refresh, request = apiFetch, wait = delay, now = Date.now}: UpdateOptions): Promise<number | undefined> {
  const deadline = now() + 15 * 60 * 1000;
  if (signal.aborted) return;
  notify({phase: 'checking'});
  try {
    while (!signal.aborted) {
      if (now() >= deadline) {
        notify({phase: 'waiting', message: '账户日报仍在处理中，稍后自动检查'});
        return RECHECK_MS;
      }
      const response = await request('/api/v1/sync/daily', {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}',
        signal: AbortSignal.any([signal, AbortSignal.timeout(65000)]),
      });
      const result = await response.json() as Result;
      if (signal.aborted) return;
      if (!response.ok) {
        if (['CONNECTION_REQUIRED', 'HISTORY_REQUIRED'].includes(result.error || '')) {notify({phase: 'idle'}); return RECHECK_MS;}
        notify({phase: 'attention', message: '暂时无法更新账户日报，继续显示上次数据'});
        return response.status === 429 || response.status >= 500 ? RECHECK_MS : undefined;
      }
      if (result.status === 'up_to_date') {
        await refresh();
        if (!signal.aborted) notify({phase: 'done', asOf: result.asOf});
        return RECHECK_MS;
      }
      if (result.status !== 'pending') {
        notify({phase: 'attention', message: result.status === 'quarantined' ? '账户日报需核验，继续显示上次数据' : '账户日报暂未更新，继续显示上次数据'});
        return;
      }
      const retry = Number.isFinite(result.retryAfterSeconds) ? Math.max(15, result.retryAfterSeconds!) * 1000 : 15000;
      if (result.errorCode === 'REPORT_NOT_YET_AVAILABLE') {
        await refresh();
        if (!signal.aborted) notify({phase: 'waiting', asOf: result.asOf, message: '券商暂未提供完整日报，稍后自动检查'});
        return Math.max(RECHECK_MS, retry);
      }
      notify({phase: 'pending', asOf: result.asOf});
      if (now() + retry >= deadline) {
        notify({phase: 'waiting', asOf: result.asOf, message: '账户日报仍在处理中，稍后自动检查'});
        return Math.max(RECHECK_MS, retry);
      }
      await wait(retry, signal);
    }
  } catch (error) {
    if (!signal.aborted && (error as Error).name !== 'LockedError') {
      notify({phase: 'attention', message: '暂时无法更新账户日报，稍后自动重试，继续显示上次数据'});
      return RECHECK_MS;
    }
  }
}

export async function watchAccountUpdates(options: UpdateOptions) {
  const wait = options.wait || delay;
  try {
    while (!options.signal.aborted) {
      const retry = await updateAccountOnOpen(options);
      if (retry === undefined || options.signal.aborted) return;
      await wait(retry, options.signal);
    }
  } catch (error) {
    if (!options.signal.aborted) throw error;
  }
}
