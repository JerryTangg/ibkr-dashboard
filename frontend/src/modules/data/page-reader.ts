import type {LedgerPage, ViewHeader} from '@backend/ledger-view-types';
import {apiFetch, LockedError} from '../access/transport';
export type PageName = 'overview'|'positions'|'options'|'data'|null;
type Status = {activeSnapshotId:string|null; asOf:string|null; pending:boolean; optionsConfiguration?:string};
export type PageResult = {page:PageName; data:LedgerPage|ViewHeader|null; loading?:boolean};
const MAX_CACHED_PAGES = 32;
const STATUS = '/api/v1/status?view=import';
const RETRY_MS = 3000;
const MAX_RETRIES = 3;

class ReadError extends Error {
  constructor(message:string, readonly retry=true) {super(message);}
}
class SnapshotChanged extends Error {
  constructor() {super('SNAPSHOT_CHANGED');}
}

function statusHead(status:Status):ViewHeader|null {
  if(typeof status?.pending!=='boolean' ||
    (status.optionsConfiguration!==undefined && typeof status.optionsConfiguration!=='string'))
    throw new ReadError('账户状态不完整，请重试');
  const {activeSnapshotId:snapshotId, asOf}=status;
  if(snapshotId===null && asOf===null) return null;
  if(typeof snapshotId!=='string' || !snapshotId.trim() || typeof asOf!=='string' || !/^\d{8}$/.test(asOf))
    throw new ReadError('账户状态不完整，请重试');
  return {snapshotId,asOf};
}

// One instance belongs to one unlocked Dashboard. stop() drops all private state.
export function createPageReader(onData:(result:PageResult)=>void,onResult:(error:string)=>void,request=apiFetch) {
  const cache=new Map<string,unknown>();
  let active:ViewHeader|null=null, page:PageName=null, optionKey='';
  let route=new AbortController(), attempt=new AbortController();
  let timer:ReturnType<typeof setTimeout>|undefined, queued:Promise<void>|undefined;

  async function get<T>(path:string, signal:AbortSignal):Promise<T> {
    const subject=path===STATUS?'账户状态':'页面数据';
    const deadline=AbortSignal.timeout(15000);
    const timeout=()=>new ReadError(subject+'读取超时，请稍后重试');
    try {
      const response=await request(path,{signal:AbortSignal.any([signal,deadline])});
      signal.throwIfAborted();
      if(response.status===401 || response.status===423) throw new LockedError();
      if(response.status===403) throw new ReadError('无法读取账户，请检查访问权限',false);
      if(response.status===429) throw new ReadError('读取过于频繁，请稍后重试',false);
      if(response.status===408 || response.status===504) throw timeout();
      if(path!==STATUS && response.status===409) throw new SnapshotChanged();
      if(!response.ok) throw new ReadError(subject+'暂时无法读取，请重试',response.status>=500);
      const value=await response.json();
      signal.throwIfAborted();
      if(deadline.aborted) throw timeout();
      return value as T;
    } catch(error) {
      signal.throwIfAborted();
      if(error instanceof LockedError || error instanceof ReadError || error instanceof SnapshotChanged) throw error;
      if(deadline.aborted || (error as Error)?.name==='TimeoutError') throw timeout();
      if(globalThis.navigator?.onLine===false) throw new ReadError('网络已断开，请联网后重试',false);
      if(error instanceof TypeError) throw new ReadError('无法连接服务，请检查网络后重试');
      throw new ReadError(subject+'暂时无法读取，请重试');
    }
  }

  async function load<T>(query:URLSearchParams, id:string, signal:AbortSignal):Promise<T> {
    signal.throwIfAborted();
    const source=active, options=query.get('view')==='options', configuration=optionKey;
    if(!source || source.snapshotId!==id) throw new DOMException('Cancelled','AbortError');
    const params=new URLSearchParams(query);
    params.set('snapshot',id);
    if(options && configuration) params.set('configuration',configuration);
    const path='/api/v1/data?'+params.toString();
    if(cache.has(path)) {
      const value=cache.get(path) as T;
      cache.delete(path);
      cache.set(path,value);
      return value;
    }
    const value=await get<T & ViewHeader & {configurationKey?:string}>(path,signal);
    signal.throwIfAborted();
    // A failed head check may invalidate the source and then reopen the same ID.
    if(active!==source || (options && configuration!==optionKey)) throw new DOMException('Cancelled','AbortError');
    if(value?.snapshotId!==id || value.asOf!==source.asOf ||
      (options && value.configurationKey!==undefined && value.configurationKey!==configuration)) throw new SnapshotChanged();
    cache.set(path,value);
    if(cache.size>MAX_CACHED_PAGES) cache.delete(cache.keys().next().value!);
    return value;
  }

  function invalidate() {
    active=null;
    optionKey='';
    cache.clear();
  }
  async function check(signal:AbortSignal, retries:number) {
    const selected=page;
    try {
      for(let conflicts=0;conflicts<3;conflicts++) {
        const status=await get<Status>(STATUS,signal);
        if(signal.aborted) return;
        const head=statusHead(status);
        const changed=head?.snapshotId!==active?.snapshotId || head?.asOf!==active?.asOf;
        const configuration=status.optionsConfiguration || '';
        const reconfigure=optionKey!==configuration;
        if(changed) {
          cache.clear();
          active=head;
        } else if(reconfigure) {
          for(const key of cache.keys()) if(key.includes('view=options')) cache.delete(key);
        }
        optionKey=configuration;
        if(active && selected && (changed || (selected==='options' && reconfigure))) {
          onData({page:selected,data:null,loading:true});
          if(signal.aborted) return;
        }
        let data:PageResult['data']=null;
        try {
          if(active && selected) data=selected==='data'?active:await load<LedgerPage>(new URLSearchParams({view:selected}),active.snapshotId,signal);
        } catch(error) {
          if(signal.aborted) return;
          if(!(error instanceof SnapshotChanged)) throw error;
          invalidate();
          continue;
        }
        if(signal.aborted) return;
        onData({page:selected,data});
        if(signal.aborted) return;
        onResult('');
        if(!signal.aborted && status.pending) timer=setTimeout(refresh,RETRY_MS);
        return;
      }
      throw new ReadError('账户正在更新，请稍后重试');
    } catch(error) {
      if(signal.aborted) return;
      invalidate();
      onData({page:selected,data:null});
      if(signal.aborted) return;
      onResult(error instanceof ReadError || error instanceof LockedError ? error.message : '账户数据暂时无法读取，请重试');
      if(!signal.aborted && error instanceof ReadError && error.retry && retries<MAX_RETRIES)
        timer=setTimeout(()=>start(retries+1),RETRY_MS);
    }
  }

  // Coalesce simultaneous signals. A later retry supersedes an in-flight read,
  // even if the old transport ignores cancellation. Child reads live per route.
  function start(retries:number):Promise<void> {
    if(route.signal.aborted) return Promise.resolve();
    clearTimeout(timer);
    if(queued) return queued;
    attempt.abort();
    attempt=new AbortController();
    queued=Promise.resolve().then(()=>{
      queued=undefined;
      if(!attempt.signal.aborted) return check(attempt.signal,retries);
    });
    return queued;
  }
  function refresh() {return start(0);}
  return {refresh,
    setPage(next:PageName) {
      if(route.signal.aborted) return Promise.resolve();
      page=next;
      route.abort();
      route=new AbortController();
      return refresh();
    },
    read<T>(query:URLSearchParams,id:string,signal:AbortSignal) {
      return load<T>(query,id,AbortSignal.any([signal,route.signal]));
    },
    stop() {route.abort();attempt.abort();clearTimeout(timer);invalidate();},
  };
}
export type PageReader = ReturnType<typeof createPageReader>;
