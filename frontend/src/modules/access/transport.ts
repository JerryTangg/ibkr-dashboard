// Only this module may send authenticated business requests. An epoch fences
// buffered/late responses across expiration, navigation and cross-tab resets.
export type UnlockState = {unlocked: true; csrf: string; expiresAt: number; absoluteExpiresAt: number; serverTime: number};
export class LockedError extends Error {constructor() {super('请重新输入访问密码'); this.name = 'LockedError';}}
export function createAccessTransport(send: typeof fetch = fetch) {
  let epoch = 0, current: UnlockState | null = null, deadline = 0;
  const pending = new Set<AbortController>(), listeners = new Set<(reason: string) => void>();
  function lock(reason = 'local') {
    epoch++; current = null; deadline = 0;
    for (const controller of pending) controller.abort(); pending.clear();
    for (const listener of listeners) listener(reason);
  }
  function accept(state: UnlockState) {
    current = state; deadline = Date.now() + Math.max(0, Math.min(state.expiresAt, state.absoluteExpiresAt) - state.serverTime);
  }
  function valid() {return !!current && Date.now() < deadline;}
  async function apiFetch(path: string, init: RequestInit = {}) {
    if (!path.startsWith('/api/v1/') || path.startsWith('/api/v1/access/') || path.startsWith('/api/v1/market/service/') || path.startsWith('/api/v1/daily/service/') || path.startsWith('/api/v1/seed')) throw Error('INVALID_BUSINESS_PATH');
    if (!valid()) {lock('expired'); throw new LockedError();}
    const started = epoch, controller = new AbortController(), headers = new Headers(init.headers);
    if (!['GET', 'HEAD'].includes((init.method || 'GET').toUpperCase())) {headers.set('X-Fomo-Request', '1'); headers.set('X-Fomo-CSRF', current!.csrf);}
    pending.add(controller);
    try {
      const response = await send(path, {...init, headers, cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal});
      if ([401, 423].includes(response.status)) {lock('server'); throw new LockedError();}
      // Read before release, so response.json() cannot finish after a lock.
      const bytes = await response.arrayBuffer();
      if (started !== epoch || !valid()) {if (started === epoch) lock('expired'); throw new LockedError();}
      return new Response([204, 205, 304].includes(response.status) ? null : bytes, {status: response.status, statusText: response.statusText, headers: response.headers});
    } finally {pending.delete(controller);}
  }
  return {accept, lock, valid, apiFetch, subscribe(listener: (reason: string) => void) {listeners.add(listener); return () => {listeners.delete(listener);};}};
}
export const accessTransport = createAccessTransport();
export const apiFetch = accessTransport.apiFetch;

export async function accessRequest<T = UnlockState>(path: string, body?: unknown, csrf?: string, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {response = await fetch('/api/v1/access/' + path, {
    method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
    headers: {'Content-Type': 'application/json', 'X-Fomo-Request': '1', ...(csrf ? {'X-Fomo-CSRF': csrf} : {})},
    body: body === undefined ? undefined : JSON.stringify(body),
  });} catch (error) {
    throw new Error((error as Error).name === 'TimeoutError' ? '验证超时，请稍后重试' : '暂时无法连接服务，请稍后重试');
  }
  let value: {message?: string; error?: string; retryAfter?: number};
  try {value = await response.json() as typeof value;} catch {throw new Error('服务暂时不可用，请稍后重试');}
  if (!response.ok) throw Object.assign(new Error(value.message || '服务暂时不可用，请稍后重试'), {code: value.error, retryAfter: value.retryAfter || 0});
  return value as T;
}
