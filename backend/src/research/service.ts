import {waitUntil} from 'cloudflare:workers';
import {bindings} from '../store';
import {AccessError} from '../access';
import {findInstrument} from '../watchlist/catalog';
import {financials} from './financials';
import {directories, materials} from './materials';
import type {PeriodMaterials, Research} from './types';

const inflight = new Map<string, Promise<unknown>>();
const hours = 6 * 60 * 60 * 1000;
type Cached = {checkedAt:string;stale:boolean;issues:string[]};

async function cached<T extends Cached>(key: string, produce:()=>Promise<T>): Promise<T> {
  const db=bindings().db;
  const saved=await db.prepare('SELECT value FROM app_state WHERE key=?').bind(key).first<{value:string}>();
  const old=saved ? JSON.parse(saved.value) as T : null;
  if (old && Date.now()-Date.parse(old.checkedAt)<hours) return old;
  if (!inflight.has(key)) {
    const pending=produce().then(async value=>{
      if (!value.issues.length) await db.prepare('INSERT INTO app_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
          .bind(key,JSON.stringify(value)).run();
      return value;
    }).finally(()=>inflight.delete(key));
    inflight.set(key,pending);
  }
  const refresh=inflight.get(key) as Promise<T>;
  if (old) {
    waitUntil(refresh.catch(()=>undefined));
    return {...old,stale:true,issues:[...old.issues,'正在重新核对资料，当前显示上次取得的内容。']};
  }
  return refresh;
}
export async function readResearch(id: string): Promise<Research> {
  const stock=findInstrument(id);
  if (!stock) throw new AccessError('UNKNOWN_LISTING',404,'证券目录中没有这一上市证券');
  try {
    return await cached('research:v4:'+id,async()=>({
      instrument:stock,...await financials(stock),directories:directories(stock),
      checkedAt:new Date().toISOString(),stale:false,
    }));
  } catch {
    return {instrument:stock,metrics:[],periods:[],directories:directories(stock),
      source:{title:'财务数据',source:'东方财富公开财务数据',url:'https://data.eastmoney.com/'},
      checkedAt:new Date().toISOString(),stale:false,issues:['暂时未取得这只股票的结构化财报，可先查看原始披露资料。']};
  }
}
export async function readMaterials(id: string, periodId: string): Promise<PeriodMaterials> {
  const research=await readResearch(id);
  const period=research.periods.find(p=>p.id===periodId);
  if (!period) throw new AccessError('UNKNOWN_PERIOD',404,'这一报告期暂不可用，请重新选择');
  try {
    return await cached('research-materials:v2:'+id+':'+periodId,()=>materials(research.instrument,period));
  } catch {
    return {end:period.end,reports:[],meetings:[],checkedAt:new Date().toISOString(),stale:false,
      issues:['本期资料暂时未取到，可从公司投资者关系或披露网站查阅。']};
  }
}
