import {waitUntil} from 'cloudflare:workers';
import {bindings} from '../storage/bindings';
import {AccessError} from '../access';
import {findInstrument} from '../watchlist/catalog';
import {financials} from './financials';
import {directories, materials} from './materials';
import type {PeriodMaterials, Research} from './types';
import {disclosedIndicators} from './disclosed-service';
import {revenueSegments, supplementStatements} from './statement-service';

const inflight = new Map<string, Promise<unknown>>();
const hours = 6 * 60 * 60 * 1000;
type Cached = {checkedAt:string;stale:boolean;issues:string[]};

async function cached<T extends Cached>(key: string, produce:()=>Promise<T>,force=false): Promise<T> {
  const db=bindings().db;
  const saved=await db.prepare('SELECT value FROM app_state WHERE key=?').bind(key).first<{value:string}>();
  const metadata=saved?JSON.parse(saved.value) as T|{cacheObject:string}:null;
  const object=metadata&&'cacheObject' in metadata?await bindings().bucket.get(metadata.cacheObject):null;
  const old=metadata&&'cacheObject' in metadata?(object?await object.json<T>():null):metadata as T|null;
  if (old && Date.now()-Date.parse(old.checkedAt)<(force?10000:hours)) return old;
  if (!inflight.has(key)) {
    const pending=produce().then(async value=>{
      if (!value.issues.length) {
        const json=JSON.stringify(value),cacheObject='research/cache/'+encodeURIComponent(key)+'.json',large=new TextEncoder().encode(json).length>512*1024;
        // Provenance-rich histories can exceed D1's row limit. Keep the small
        // pointer in D1 and the complete response in private R2.
        if(large)await bindings().bucket.put(cacheObject,json,{httpMetadata:{contentType:'application/json'}});
        await db.prepare('INSERT INTO app_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
          .bind(key,large?JSON.stringify({cacheObject}):json).run();
      }
      return value;
    }).finally(()=>inflight.delete(key));
    inflight.set(key,pending);
  }
  const refresh=inflight.get(key) as Promise<T>;
  if (old && !force) {
    waitUntil(refresh.catch(()=>undefined));
    return {...old,stale:true,issues:[...old.issues,'正在重新核对资料，当前显示上次取得的内容。']};
  }
  try{return await refresh;}catch(error){if(old)return {...old,stale:true,issues:[...old.issues,'本次刷新失败，保留上次资料与来源版本。']};throw error;}
}
export async function readResearch(id: string,refresh=false): Promise<Research> {
  const stock=findInstrument(id);
  if (!stock) throw new AccessError('UNKNOWN_LISTING',404,'证券目录中没有这一上市证券');
  try {
    return await cached('research:v6:'+id,async()=>{
      const value:Research={instrument:stock,...await financials(stock),directories:directories(stock),checkedAt:new Date().toISOString(),stale:false};
      const selected=value.periods.filter(p=>p.mode==='quarterly').at(-1)||value.periods.at(-1);
      return selected?supplementStatements(value,selected,refresh):value;
    },refresh);
  } catch {
    return {instrument:stock,metrics:[],periods:[],directories:directories(stock),
      source:{title:'财务数据',source:'东方财富公开财务数据',url:'https://data.eastmoney.com/'},
      checkedAt:new Date().toISOString(),stale:false,issues:['暂时未取得这只股票的结构化财报，可先查看原始披露资料。']};
  }
}
export async function readStatements(id:string,periodId:string,refresh=false) {
  const research=await readResearch(id),period=research.periods.find(p=>p.id===periodId);
  if(!period)throw new AccessError('UNKNOWN_PERIOD',404,'这一报告期暂不可用，请重新选择');
  return supplementStatements(research,period,refresh);
}
export async function readSegments(id:string,periodId:string,refresh=false) {
  const research=await readResearch(id),period=research.periods.find(p=>p.id===periodId);
  if(!period)throw new AccessError('UNKNOWN_PERIOD',404,'这一报告期暂不可用，请重新选择');
  return revenueSegments(research,period,refresh);
}
export async function readMaterials(id: string, periodId: string): Promise<PeriodMaterials> {
  const research=await readResearch(id);
  const period=research.periods.find(p=>p.id===periodId);
  if (!period) throw new AccessError('UNKNOWN_PERIOD',404,'这一报告期暂不可用，请重新选择');
  try {
    return await cached('research-materials:v3:'+id+':'+periodId,()=>materials(research.instrument,period));
  } catch {
    return {end:period.end,reports:[],meetings:[],checkedAt:new Date().toISOString(),stale:false,
      issues:['本期资料暂时未取到，可从公司投资者关系或披露网站查阅。']};
  }
}
export async function readDisclosedIndicators(id:string,periodId:string,refresh=false) {
  const research=await readResearch(id),period=research.periods.find(p=>p.id===periodId);
  if(!period)throw new AccessError('UNKNOWN_PERIOD',404,'这一报告期暂不可用，请重新选择');
  return disclosedIndicators(research,period,refresh);
}
