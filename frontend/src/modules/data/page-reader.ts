import type {LedgerPage, ViewHeader} from '@backend/ledger-view-types';
import {apiFetch} from '../access/transport';
export type PageName = 'overview'|'positions'|'options'|'data'|null;
type Status = {activeSnapshotId:string|null; asOf:string|null; pending:boolean;optionsConfiguration?:string};
export type PageResult = {page:PageName; data:LedgerPage|ViewHeader|null};
const MAX_CACHED_PAGES = 32;

// One instance belongs to one unlocked Dashboard. stop() drops all private state.
export function createPageReader(onData:(result:PageResult)=>void,onResult:(error:string)=>void,request=apiFetch) {
  const lifetime=new AbortController(), cache=new Map<string,unknown>();
  let active:string|null|undefined, page:PageName=null, generation=0, failures=0, optionKey='';
  let running:Promise<void>|undefined, again=false, timer:ReturnType<typeof setTimeout>|undefined;
  let controller=new AbortController();
  async function load<T>(query:URLSearchParams, id:string, signal:AbortSignal):Promise<T> {
    if(lifetime.signal.aborted || signal.aborted || active!==id) throw new DOMException('Cancelled','AbortError');
    query.set('snapshot',id);
    if(query.get('view')==='options'&&optionKey) query.set('configuration',optionKey);
    const path='/api/v1/data?'+query.toString();
    if(cache.has(path)) {
      const value=cache.get(path) as T;
      cache.delete(path);
      cache.set(path,value);
      return value;
    }
    const response=await request(path,{signal:AbortSignal.any([signal,lifetime.signal,AbortSignal.timeout(15000)])});
    if(response.status===409) throw Error('SNAPSHOT_CHANGED');
    if(!response.ok) throw Error('页面数据暂时无法读取，请重试');
    const value=await response.json() as T & {snapshotId:string};
    if(lifetime.signal.aborted||signal.aborted||active!==id||value.snapshotId!==id) throw new DOMException('Cancelled','AbortError');
    cache.set(path,value);
    if(cache.size>MAX_CACHED_PAGES) cache.delete(cache.keys().next().value!);
    return value;
  }
  async function check() {
    const current=generation, selected=page;
    try {
      for(let attempt=0;attempt<3;attempt++) {
        const signal=controller.signal;
        const response=await request('/api/v1/status?view=import',{signal:AbortSignal.any([signal,lifetime.signal,AbortSignal.timeout(15000)])});
        if(!response.ok) throw Error('账户状态暂时无法读取，请重试');
        const status=await response.json() as Status;
        if(lifetime.signal.aborted||signal.aborted||current!==generation) return;
        if(optionKey!==(status.optionsConfiguration||'')) {
          optionKey=status.optionsConfiguration||'';
          for(const key of cache.keys()) if(key.includes('view=options')) cache.delete(key);
        }
        if(active!==status.activeSnapshotId) {cache.clear();active=status.activeSnapshotId;onData({page:selected,data:null});}
        try {
          let data:LedgerPage|ViewHeader|null=null;
          if(active && selected) data=selected==='data'?{snapshotId:active,asOf:status.asOf!}:await load<LedgerPage>(new URLSearchParams({view:selected}),active,signal);
          if(current!==generation||signal.aborted) return;
          onData({page:selected,data});onResult('');failures=0;
          if(status.pending) timer=setTimeout(refresh,3000);
          return;
        } catch(error) {if((error as Error).message==='SNAPSHOT_CHANGED') {cache.clear();active=undefined;continue;}throw error;}
      }
      throw Error('账户正在更新，请稍后重试');
    } catch(error) {
      if(lifetime.signal.aborted||current!==generation) return;
      if((error as Error).name!=='AbortError') onResult((error as Error).message);
      if(++failures<=3) timer=setTimeout(refresh,3000);
    }
  }
  function refresh():Promise<void> {
    if(lifetime.signal.aborted) return Promise.resolve();
    clearTimeout(timer);
    if(running) {again=true;return running;}
    running=(async()=>{do {again=false;await check();} while(again&&!lifetime.signal.aborted);})().finally(()=>{running=undefined;});
    return running;
  }
  return {refresh,
    setPage(next:PageName) {page=next;generation++;controller.abort();controller=new AbortController();return refresh();},
    read<T>(query:URLSearchParams,id:string,signal:AbortSignal) {return load<T>(query,id,signal);},
    stop() {lifetime.abort();controller.abort();clearTimeout(timer);cache.clear();},
  };
}
export type PageReader = ReturnType<typeof createPageReader>;
