// Only this module may send authenticated business requests. An epoch fences
// buffered/late responses across expiration, navigation and cross-tab resets.
export type UnlockState = {unlocked: true; csrf: string; expiresAt: number; absoluteExpiresAt: number; serverTime: number};
export type LockReason = 'local' | 'server' | 'expired' | 'signin' | 'offline' | 'timeout' | 'unavailable';

// An access-service outage does not revoke a different tab's valid session.
export function verificationFailure(error: unknown, online: boolean): LockReason {
  const issue = error as {code?: string; name?: string} | undefined;
  if (issue?.code === 'UNAUTHENTICATED') return 'signin';
  if (issue?.code === 'ACCESS_LOCKED') return 'server';
  if (!online) return 'offline';
  return issue?.name === 'TimeoutError' ? 'timeout' : 'unavailable';
}
export class LockedError extends Error {constructor() {super('请重新输入访问密码'); this.name = 'LockedError';}}
export function createAccessTransport(send: typeof fetch = fetch) {
  let epoch = 0, current: UnlockState | null = null, deadline = 0;
  const pending = new Set<AbortController>(), listeners = new Set<(reason: LockReason) => void>();
  function lock(reason: LockReason = 'local') {
    epoch++; current = null; deadline = 0;
    for (const controller of pending) controller.abort(); pending.clear();
    for (const listener of listeners) listener(reason);
  }
  function accept(state: UnlockState, requestedAt = Date.now()) {
    const end = requestedAt + (Math.min(state.expiresAt, state.absoluteExpiresAt) - state.serverTime);
    if (state.unlocked !== true || typeof state.csrf !== 'string' || !state.csrf.trim() ||
        ![state.serverTime, state.expiresAt, state.absoluteExpiresAt, end].every(Number.isFinite)) {
      lock('unavailable'); return false;
    }
    if (end <= Date.now()) {lock('expired'); return false;}
    if (current && current.csrf !== state.csrf) lock();
    current = state;
    deadline = end;
    return true;
  }
  function remaining() {return Math.max(0, deadline - Date.now());}
  function valid() {return !!current && remaining() > 0;}
  async function apiFetch(path: string, init: RequestInit = {}) {
    if (!path.startsWith('/api/v1/') || path.startsWith('/api/v1/access/') || path.startsWith('/api/v1/market/service/') || path.startsWith('/api/v1/daily/service/') || path.startsWith('/api/v1/seed')) throw Error('INVALID_BUSINESS_PATH');
    if (!valid()) {if (current) lock('expired'); throw new LockedError();}
    const started = epoch, controller = new AbortController(), headers = new Headers(init.headers);
    if (!['GET', 'HEAD'].includes((init.method || 'GET').toUpperCase())) {headers.set('X-Fomo-Request', '1'); headers.set('X-Fomo-CSRF', current!.csrf);}
    pending.add(controller);
    try {
      const response = await send(path, {...init, headers, cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal});
      // A late rejection from a previous login must not close the new one.
      if (started !== epoch) throw new LockedError();
      if (response.status === 401 || response.status === 423) {
        lock(response.status === 401 ? 'signin' : 'server'); throw new LockedError();
      }
      // Read before release, so response.json() cannot finish after a lock.
      const bytes = await response.arrayBuffer();
      if (started !== epoch || !valid()) {if (started === epoch) lock('expired'); throw new LockedError();}
      return new Response([204, 205, 304].includes(response.status) ? null : bytes, {status: response.status, statusText: response.statusText, headers: response.headers});
    } finally {pending.delete(controller);}
  }
  return {accept, lock, valid, remaining, apiFetch, subscribe(listener: (reason: LockReason) => void) {listeners.add(listener); return () => {listeners.delete(listener);};}};
}
export const accessTransport = createAccessTransport();
export const apiFetch = accessTransport.apiFetch;

export async function accessRequest<T = UnlockState>(path: string, body?: unknown, csrf?: string, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(15000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: Response;
  try {response = await fetch('/api/v1/access/' + path, {
    method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    signal: combined,
    headers: {'Content-Type': 'application/json', 'X-Fomo-Request': '1', ...(csrf ? {'X-Fomo-CSRF': csrf} : {})},
    body: body === undefined ? undefined : JSON.stringify(body),
  });} catch (error) {
    if (combined.aborted) throw combined.reason;
    if ((error as Error).name === 'TimeoutError') throw error;
    throw new Error('暂时无法连接服务，请稍后重试');
  }
  combined.throwIfAborted();
  // A gateway can respond with an HTML error page before the JSON handler.
  // A login or recovery form, on the other hand, can have its own 401 error.
  if (response.status === 408 || response.status === 504) throw new DOMException('验证超时','TimeoutError');
  if (response.status === 401 && (path === 'status' || path === 'activity')) {
    throw Object.assign(new Error('请先登录 ChatGPT'), {code:'UNAUTHENTICATED'});
  }
  if (response.status === 423) throw Object.assign(new LockedError(), {code:'ACCESS_LOCKED'});
  let value: {message?: string; error?: string; retryAfter?: number};
  try {value = await response.json() as typeof value;} catch (error) {
    if (combined.aborted) throw combined.reason;
    if ((error as Error).name === 'TimeoutError') throw error;
    throw new Error('服务暂时不可用，请稍后重试');
  }
  combined.throwIfAborted();
  if (!value || typeof value !== 'object') throw new Error('服务暂时不可用，请稍后重试');
  if (!response.ok) throw Object.assign(new Error(value.message || '服务暂时不可用，请稍后重试'), {code: value.error, retryAfter: value.retryAfter || 0});
  return value as T;
}
