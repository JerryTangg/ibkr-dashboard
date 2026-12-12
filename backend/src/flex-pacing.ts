import {bindings} from './storage/bindings';
import {FlexError} from './flex-client';
// One shared, atomic spacing gate for manual reports and account updates.
// Seven seconds between upstream calls also keeps requests below 10/minute.
export const FLEX_INTERVAL_MS = 7000;
export class FlexPacingError extends FlexError {
  constructor(readonly retryAt: number) {super('FLEX_PACING', '等待其他报表请求完成后继续', true);}
}
export async function reserveFlexRequest() {
  const {db} = bindings(), now = Date.now(), retryAt = now + FLEX_INTERVAL_MS;
  const claimed = await db.prepare("INSERT INTO app_state(key,value) VALUES('flex_request_after',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(app_state.value AS INTEGER)<=? RETURNING value")
    .bind(String(retryAt), now).first();
  if (claimed) return retryAt;
  const gate = await db.prepare("SELECT value FROM app_state WHERE key='flex_request_after'").first<{value: string}>();
  throw new FlexPacingError(Number(gate?.value) || retryAt);
}
