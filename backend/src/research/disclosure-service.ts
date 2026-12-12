import {bindings} from '../storage/bindings';
import {AccessError} from '../access';
import {savedList} from '../watchlist/store';
import {findInstrument} from '../watchlist/catalog';
import type {Instrument} from '../watchlist/types';
import type {LatestDisclosure} from './types';
import {fetchLatestDisclosure, latestCandidate} from './disclosures';

const inflight=new Map<string,Promise<LatestDisclosure>>();
let active=0;
const queue:(()=>void)[]=[];
async function bounded<T>(run:()=>Promise<T>) {
  if(active>=2) {
    if(queue.length>=24)throw Error('DISCLOSURE_QUEUE_FULL');
    await new Promise<void>(resolve=>queue.push(resolve));
  } else active++;
  try {return await run();}
  finally {const next=queue.shift();if(next)next();else active--;}
}
async function readOne(stock:Instrument,refresh:boolean):Promise<LatestDisclosure> {
  const db=bindings().db,key='research-latest:v1:'+stock.id;
  const row=await db.prepare('SELECT value FROM app_state WHERE key=?').bind(key).first<{value:string}>();
  const old=row?JSON.parse(row.value) as LatestDisclosure&{attemptedAt?:string}:null;
  const age=old?Date.now()-Date.parse(old.attemptedAt||old.checkedAt):Infinity;
  const ttl=old?.stale || old?.status==='error'?120_000:old?.status==='empty'?2*3600_000:6*3600_000;
  if(old && age<(refresh?10_000:ttl))return old;
  if(!inflight.has(key))inflight.set(key,bounded(async()=>{
    let value:LatestDisclosure;
    try {value=await fetchLatestDisclosure(stock);}
    catch {value={id:stock.id,material:null,kind:null,checkedAt:new Date().toISOString(),stale:false,status:'error',reason:'暂时无法核对官方披露，请重试。'};}
    const attemptedAt=new Date().toISOString();
    if(old?.material && old.kind) {
      const chosen=latestCandidate([{material:old.material,kind:old.kind,order:1},...(value.material&&value.kind?[{material:value.material,kind:value.kind,order:0}]:[])]);
      if(chosen?.material===old.material)value={...old,stale:value.stale||value.status==='error',reason:value.reason};
      else if(value.status==='error')value={...old,stale:true,reason:value.reason};
    }
    await db.prepare('INSERT INTO app_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .bind(key,JSON.stringify({...value,attemptedAt})).run();
    return value;
  }).catch(()=>({id:stock.id,material:old?.material||null,kind:old?.kind||null,checkedAt:old?.checkedAt||new Date().toISOString(),
    status:old?.material?'ready' as const:'error' as const,stale:!!old?.material,reason:'官方披露查询暂忙，请重试。'})).finally(()=>inflight.delete(key)));
  return inflight.get(key)!;
}
export async function readDisclosures(owner:string,ids:string,refresh=false) {
  const requested=ids.split(',');
  if(!ids || requested.length>6 || new Set(requested).size!==requested.length || requested.some(id=>id.length>100))
    throw new AccessError('INVALID_DISCLOSURE_BATCH',400,'每批仅可查询 1 至 6 只不同的自选证券');
  const list=await savedList(owner),allowed=new Set(list.items.map(i=>i.id));
  if(requested.some(id=>!allowed.has(id) || !findInstrument(id)))throw new AccessError('UNKNOWN_WATCH_ITEM',400,'只能查询当前自选证券的披露');
  const items:LatestDisclosure[]=[];
  for(let index=0;index<requested.length;index+=2)items.push(...await Promise.all(requested.slice(index,index+2).map(id=>readOne(findInstrument(id)!,refresh))));
  return {items};
}
