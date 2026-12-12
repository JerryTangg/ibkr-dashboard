import {useCallback,useEffect,useRef,useState} from 'react';
import type {BarsResponse,Interval} from '@backend/stock-kline/types';
import {apiFetch} from '../access/transport';
import {KlineSession,type HistoryState,type Transport} from './session';
import {observationKey,type Observation} from './model';

const request:Transport=async<T,>(path:string,signal:AbortSignal,method='GET',body?:unknown):Promise<T>=>{
  const response=await apiFetch('/api/v1/stock-kline/'+path,{method,signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),
    headers:body===undefined?undefined:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const value=await response.json() as T&{message?:string;error?:string};if(!response.ok)throw Object.assign(new Error(value.message||'行情暂时无法读取'),{status:response.status,code:value.error});
  return value as T;
};
type KlineSnapshot={id:string;interval:Interval;version:string;data:BarsResponse|null};

export function useKline(id:string,interval:Interval,anchor:Observation|null,cache:Partial<Record<Interval,BarsResponse>>){
  const [snapshot,setSnapshot]=useState<KlineSnapshot|null>(null),[error,setError]=useState(''),[retry,setRetry]=useState(0),[visible,setVisible]=useState(!document.hidden),[paging,setPaging]=useState(false),[recovering,setRecovering]=useState(false),[history,setHistory]=useState<HistoryState>('idle');
  const matching=snapshot?.id===id&&snapshot.interval===interval?snapshot:null;
  const data=matching?.data??null;
  const current=useRef<KlineSession|null>(null);
  useEffect(()=>{const change=()=>setVisible(!document.hidden);document.addEventListener('visibilitychange',change);return()=>document.removeEventListener('visibilitychange',change);},[]);
  useEffect(()=>{
    setSnapshot(old=>old?.data?{...old,data:null}:old);setError('');setPaging(false);setRecovering(false);setHistory('idle');
    if(!visible)return;
    const live=()=>current.current===session&&!session.controller.signal.aborted;
    const session=new KlineSession(id,interval,request,{
      data:(value,generation)=>{
        if(!live()||!session.lease)return;
        if(value)cache[interval]=value;
        setSnapshot({id,interval,version:session.lease.seriesId+':'+generation,data:value});
      },error:message=>{if(live())setError(message);},
      paging:value=>{if(live())setPaging(value);},recovering:value=>{if(live())setRecovering(value);},history:value=>{if(live())setHistory(value);}
    },cache[interval]);
    current.current=session;
    void session.run().catch(e=>{if(!live())return;if((e as {status?:number}).status===410)setRetry(n=>n+1);else setError((e as Error).message);});
    return()=>{session.close();if(current.current===session)current.current=null;};
  },[id,interval,retry,visible,cache]);
  const target=observationKey(anchor),ready=!!data?.bars.length;
  useEffect(()=>{
    const session=current.current;if(!session)return;
    if(anchor&&ready)void session.locate(anchor);else if(!anchor)session.cancelLocate(false);
    return()=>session.cancelLocate(false);
  },[target,ready,data?.generation,data?.seriesId,id,interval]);
  const older=useCallback(()=>current.current?.older()||Promise.resolve(false),[]);
  const reconnect=useCallback(()=>{if(current.current)return current.current.reconnect();setRetry(n=>n+1);return Promise.resolve();},[]);
  return {data,version:matching?.version??null,error,paging,recovering,history,older,reconnect,cancelLocate:()=>current.current?.cancelLocate(),retry:()=>setRetry(n=>n+1)};
}
