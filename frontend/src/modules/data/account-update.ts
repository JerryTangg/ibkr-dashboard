import {apiFetch} from '../access/transport';

export type AccountUpdate = {phase: 'checking' | 'pending' | 'done' | 'attention' | 'idle'; asOf?: string | null; message?: string};
type Result = {status: string; asOf?: string | null; retryAfterSeconds?: number; error?: string};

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
export async function updateAccountOnOpen({signal, notify, refresh, request = apiFetch, wait = delay, now = Date.now}: {
  signal: AbortSignal;
  notify: (state: AccountUpdate) => void;
  refresh: () => Promise<void>;
  request?: typeof apiFetch;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
}) {
  const deadline = now() + 15 * 60 * 1000;
  if (signal.aborted) return;
  notify({phase: 'checking'});
  try {
    while (!signal.aborted) {
      if (now() >= deadline) {
        notify({phase: 'attention', message: '账户日报仍在处理中，可稍后重新打开查看'});
        return;
      }
      const response = await request('/api/v1/sync/daily', {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}',
        signal: AbortSignal.any([signal, AbortSignal.timeout(65000)]),
      });
      const result = await response.json() as Result;
      if (signal.aborted) return;
      if (!response.ok) {
        if (['CONNECTION_REQUIRED', 'HISTORY_REQUIRED'].includes(result.error || '')) {notify({phase: 'idle'}); return;}
        throw Error('UPDATE_UNAVAILABLE');
      }
      if (result.status === 'up_to_date') {
        await refresh();
        if (!signal.aborted) notify({phase: 'done', asOf: result.asOf});
        return;
      }
      if (result.status !== 'pending') {
        notify({phase: 'attention', message: result.status === 'quarantined' ? '账户日报需核验，继续显示上次数据' : '账户日报暂未更新，继续显示上次数据'});
        return;
      }
      notify({phase: 'pending', asOf: result.asOf});
      const retry = Number.isFinite(result.retryAfterSeconds) ? Math.max(15, result.retryAfterSeconds!) * 1000 : 15000;
      if (now() + retry >= deadline) {
        notify({phase: 'attention', message: '账户日报仍在处理中，可稍后重新打开查看'});
        return;
      }
      await wait(retry, signal);
    }
  } catch (error) {
    if (!signal.aborted && (error as Error).name !== 'LockedError') notify({phase: 'attention', message: '暂时无法更新账户日报，继续显示上次数据'});
  }
}
