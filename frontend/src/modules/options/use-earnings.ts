import {useCallback, useEffect, useState} from 'react';
import type {ContractEarnings, OptionEarningsResponse} from '@backend/option-earnings/types';
import {accessTransport, apiFetch} from '../access/transport';
import {createEarningsChannel} from './earnings-order';

const channel = createEarningsChannel();
accessTransport.subscribe(channel.clear);

export function useOptionEarnings(snapshotId: string, conids: string[]) {
  const ids = [...new Set(conids)].sort().join(','), key = snapshotId + ':' + ids;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{key: string; items: Record<string, ContractEarnings>; errors: Record<string, string>; loading: boolean}>({key: '', items: {}, errors: {}, loading: false});
  useEffect(() => {
    if (!ids) return;
    let controller: AbortController | undefined, busy = false;
    const selected = new Set(ids.split(','));
    const unsubscribe = channel.subscribe(snapshotId, updates => {
      const relevant = updates.filter(item => selected.has(item.conid));
      if (!relevant.length) return;
      setState(old => {
        const items = old.key === key ? {...old.items} : {}, errors = old.key === key ? {...old.errors} : {};
        for (const item of relevant) {items[item.conid] = item; delete errors[item.conid];}
        return {key, loading: old.key === key && old.loading, items, errors};
      });
    });
    async function load(refresh = false) {
      if (document.hidden || busy) return;
      busy = true; controller = new AbortController(); const signal = controller.signal;
      setState(old => ({key, items: old.key === key ? old.items : {}, errors: old.key === key ? old.errors : {}, loading: true}));
      const batches: string[][] = [], list = ids.split(',');
      for (let i = 0; i < list.length; i += 6) batches.push(list.slice(i, i + 6));
      for (let i = 0; i < batches.length && !signal.aborted; i += 2) {
        await Promise.all(batches.slice(i, i + 2).map(async batch => {
          const before = new Map(batch.map(id => [id, channel.current(id)]));
          try {
            const params = new URLSearchParams({snapshot: snapshotId, conids: batch.join(','), ...(refresh ? {refresh: '1'} : {})});
            const response = await apiFetch('/api/v1/options/earnings?' + params, {signal});
            const value = await response.json() as OptionEarningsResponse & {message?: string};
            if (!response.ok || value.snapshotId !== snapshotId) throw Error(value.message || '财报日程暂不可读取，请重试。');
            if (signal.aborted) return;
            channel.publish(value);
          } catch (error) {
            if (!signal.aborted) setState(old => ({...old, errors: {...old.errors, ...Object.fromEntries(batch.filter(id=>old.key===key&&old.items[id]===before.get(id)).map(id => [id, error instanceof Error ? error.message : '财报日程暂不可读取，请重试。']))}}));
          }
        }));
      }
      if (!signal.aborted) setState(old => ({...old, loading: false}));
      if (controller?.signal === signal) busy = false;
    }
    void load(attempt > 0);
    const timer = window.setInterval(() => {void load();}, 5 * 60000);
    const visible = () => {
      if (document.hidden) {controller?.abort(); busy = false;}
      else void load();
    };
    const focus = () => {void load();};
    document.addEventListener('visibilitychange', visible); window.addEventListener('focus', focus);
    return () => {unsubscribe(); controller?.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', visible); window.removeEventListener('focus', focus);};
  }, [snapshotId, ids, key, attempt]);
  const reload = useCallback(() => setAttempt(value => value + 1), []);
  const current: Pick<typeof state, 'items' | 'errors' | 'loading'> = state.key === key ? state : {items: {}, errors: {}, loading: !!ids};
  return {...current, reload};
}
