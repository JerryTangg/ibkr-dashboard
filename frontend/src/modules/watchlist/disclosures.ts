import {useEffect, useRef, useState} from 'react';
import type {LatestDisclosure} from '@backend/research/types';
import type {WatchItem} from '@backend/watchlist/types';
import {request} from './model';

export function sortDisclosures(items:WatchItem[],data:Record<string,LatestDisclosure>,direction:number) {
  if(!direction)return items;
  return items.map((item,index)=>({item,index,date:data[item.id]?.material?.published||null}))
    .sort((a,b)=>a.date===null||b.date===null?Number(a.date===null)-Number(b.date===null)||a.index-b.index:
      a.date.localeCompare(b.date)*direction||a.index-b.index).map(row=>row.item);
}
export function useDisclosures(ids:string[],enabled:boolean) {
  const [data,setData]=useState<Record<string,LatestDisclosure>>({}),[retry,setRetry]=useState(0);
  const attempts=useRef(new Map<string,{at:number;ttl:number}>()),forced=useRef(new Set<string>());
  const key=ids.join(',');
  useEffect(()=>{
    if(!enabled || !key)return;
    const controller=new AbortController();
    async function read() {
      const needed=key.split(',').filter(id=>{
        const previous=attempts.current.get(id);return forced.current.has(id)||!previous||Date.now()-previous.at>previous.ttl;
      });
      // At most one browser request, four listings per batch; the server also
      // bounds issuer lookups and scopes every ID to the owner's current list.
      for(let index=0;index<needed.length;index+=4) {
        if(controller.signal.aborted)return;
        const batch=needed.slice(index,index+4),refresh=batch.some(id=>forced.current.has(id));
        try {
          const result=await request<{items:LatestDisclosure[]}>('watchlist/disclosures?'+new URLSearchParams({ids:batch.join(','),...(refresh?{refresh:'1'}:{})}),
            {signal:AbortSignal.any([controller.signal,AbortSignal.timeout(60000)])});
          if(controller.signal.aborted)return;
          setData(old=>({...old,...Object.fromEntries(result.items.filter(item=>batch.includes(item.id)).map(item=>[item.id,item]))}));
          for(const item of result.items){attempts.current.set(item.id,{at:Date.now(),ttl:item.stale||item.status==='error'?120000:6*3600000});forced.current.delete(item.id);}
        } catch {
          if(controller.signal.aborted)return;
          setData(old=>({...old,...Object.fromEntries(batch.map(id=>[id,old[id]?.material?{...old[id],stale:true,reason:'暂时无法更新，显示上次已核实材料。'}:
            {id,status:'error',material:null,kind:null,checkedAt:'',stale:false,reason:'暂时无法读取官方披露，请重试。'}]))}));
          for(const id of batch){attempts.current.set(id,{at:Date.now(),ttl:120000});forced.current.delete(id);}
        }
      }
    }
    void read();return ()=>controller.abort();
  },[enabled,key,retry]);
  return {data,retry:(id:string)=>{forced.current.add(id);setRetry(n=>n+1);}};
}
