import type {Data} from '../shared/ui';
import {apiFetch} from '../access/transport';

type ImportStatus = {activeSnapshotId: string | null; pending: boolean};

export function createLedgerReader(loadedId: string | null | undefined, onData: (data: Data | null) => void,
  onResult: (error: string) => void, request = apiFetch) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ongoing: Promise<void> | undefined;
  let requestedAgain = false, pending = false;

  async function get<T>(path: string): Promise<T> {
    const response = await request(path, {signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])});
    if (!response.ok) throw Error('数据暂时无法读取，请重试');
    return response.json() as Promise<T>;
  }
  async function check() {
    try {
      const status = await get<ImportStatus>('/api/v1/status?view=import');
      if (controller.signal.aborted) return;
      // Keep polling through a transient failure while loading the final snapshot.
      pending ||= status.pending;
      if (status.activeSnapshotId !== loadedId) {
        const data = status.activeSnapshotId === null ? null : await get<Data | null>('/api/v1/data');
        if (controller.signal.aborted) return;
        loadedId = data?.snapshotId ?? null;
        onData(data);
      }
      pending = status.pending;
      onResult('');
    } catch (error) {
      if (controller.signal.aborted) return;
      onResult((error as Error).name === 'TimeoutError' ? '读取超时，请检查本地服务后重试' : (error as Error).message);
    }
  }
  async function read() {
    try {
      do {
        requestedAgain = false;
        await check();
      } while (requestedAgain && !controller.signal.aborted);
    } finally {
      ongoing = undefined;
      if (pending && !controller.signal.aborted) timer = setTimeout(refresh, 3000);
    }
  }
  function refresh(): Promise<void> {
    if (controller.signal.aborted) return Promise.resolve();
    clearTimeout(timer);
    if (ongoing) {requestedAgain = true; return ongoing;}
    ongoing = read();
    return ongoing;
  }
  return {refresh, stop() {clearTimeout(timer); controller.abort();}};
}
