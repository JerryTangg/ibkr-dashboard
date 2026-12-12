import {useEffect, useState} from 'react';
import type {StrikeDistance, StrikeDistanceResponse} from '@backend/option-strike-distance/types';
import {apiFetch} from '../access/transport';

// Use elapsed monotonic time and the server's own expiry interval. Include the
// full request duration conservatively; browser clock skew must not keep a
// disconnected or expired quote looking ready.
export function distanceAt(item: StrikeDistance, evaluatedAt: string, startedAt: number, now: number): StrikeDistance {
  if (item.status !== 'ready' || !item.quote?.expiresAt) return item;
  const remaining = Date.parse(item.quote.expiresAt) - Date.parse(evaluatedAt) - (now - startedAt);
  if (Number.isFinite(remaining) && remaining > 0) return item;
  return {...item, status: 'quote_unavailable', reason: '正股报价已过期，正在重新核对。', quote: null,
    moneyness: null, amount: null, direction: null, percent: null, display: null};
}
export function distanceResponseMatches(value: StrikeDistanceResponse, snapshotId: string, ids: string[]) {
  return value.snapshotId === snapshotId && Number.isFinite(Date.parse(value.evaluatedAt)) &&
    Array.isArray(value.items) && value.items.length === ids.length && new Set(value.items.map(i => i.conid)).size === ids.length &&
    value.items.every(i => ids.includes(i.conid));
}
export function useStrikeDistance(snapshotId: string, conids: string[]) {
  const ids = [...new Set(conids)].sort().join(','), key = snapshotId + ':' + ids;
  const [attempt, setAttempt] = useState(0), [clock, setClock] = useState(performance.now());
  const [state, setState] = useState<{key: string; value: StrikeDistanceResponse | null; startedAt: number; error: string; loading: boolean}>
    ({key: '', value: null, startedAt: 0, error: '', loading: false});
  useEffect(() => {
    if (!ids) return;
    let disposed = false, controller: AbortController | undefined, sequence = 0, busy = false;
    async function load() {
      if (disposed || document.hidden || busy) return;
      busy = true;
      const generation = ++sequence, startedAt = performance.now();
      controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
      setState(old => ({key, value: old.key === key ? old.value : null, startedAt: old.startedAt, error: '', loading: true}));
      try {
        const params = new URLSearchParams({snapshot: snapshotId, conids: ids});
        const response = await apiFetch('/api/v1/options/strike-distance?' + params, {signal, cache: 'no-store'});
        const value = await response.json() as StrikeDistanceResponse & {message?: string};
        if (!response.ok || !distanceResponseMatches(value, snapshotId, ids.split(','))) throw Error(value.message || '标的报价暂不可读取，请重新核对。');
        if (!disposed && !signal.aborted && generation === sequence) {
          setState({key, value, startedAt, error: '', loading: false}); setClock(performance.now());
        }
      } catch (error) {
        if (!disposed && generation === sequence && !controller.signal.aborted) setState({key, value: null, startedAt,
          error: error instanceof Error && error.name !== 'TimeoutError' ? error.message : '标的报价读取超时，请重新核对。', loading: false});
      } finally {if (generation === sequence) busy = false;}
    }
    void load();
    const poll = window.setInterval(() => {void load();}, 5000);
    const tick = window.setInterval(() => setClock(performance.now()), 1000);
    const visible = () => {
      setClock(performance.now());
      if (document.hidden) {sequence++; controller?.abort(); busy = false;}
      else void load();
    };
    document.addEventListener('visibilitychange', visible);
    return () => {disposed = true; sequence++; controller?.abort(); window.clearInterval(poll); window.clearInterval(tick); document.removeEventListener('visibilitychange', visible);};
  }, [key, ids, snapshotId, attempt]);
  const current = state.key === key ? state : null;
  return {items: Object.fromEntries((current?.value?.items || []).map(item => [item.conid, distanceAt(item, current!.value!.evaluatedAt, current!.startedAt, clock)])),
    error: current?.error || '', loading: current?.loading ?? !!ids, reload: () => setAttempt(value => value + 1)};
}
