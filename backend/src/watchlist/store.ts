import {bindings} from '../storage/bindings';
import {AccessError} from '../access';
import {findInstrument} from './catalog';
import {readQuotes} from './quotes';
import type {Instrument, WatchList} from './types';
import {activeQuoteDemands} from '../stock-quote/demands';
import {cnUsageConfirmed} from './quotes';

type Saved = {revision: number; items: (Instrument & {addedAt?:string})[]};
const keyFor = (owner: string) => 'watchlist:owner:' + owner;
const conflict = () => new AccessError('LIST_CHANGED',409,'自选已在另一处更新，请重新载入后整理');

export async function savedList(owner: string): Promise<Saved> {
  const row = await bindings().db.prepare('SELECT value FROM app_state WHERE key=?')
    .bind(keyFor(owner)).first<{value: string}>();
  return row ? JSON.parse(row.value) as Saved : {revision: 0, items: []};
}
async function write(owner: string, old: Saved, items: (Instrument & {addedAt?:string})[]) {
  const next = {revision: old.revision + 1, items};
  const result = await bindings().db.prepare(`INSERT INTO app_state(key,value) VALUES(?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE json_extract(app_state.value,'$.revision')=?`)
    .bind(keyFor(owner), JSON.stringify(next), old.revision).run();
  return result.meta.changes === 1;
}
export async function watchView(owner: string): Promise<WatchList> {
  const {revision,items} = await savedList(owner);
  const quotes = await readQuotes(items);
  return {revision,items: items.map(item => ({...item,...findInstrument(item.id),quote:quotes.get(item.id)!}))};
}
export async function addStock(owner: string, id: string) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const old = await savedList(owner);
    if (old.items.some(i => i.id === id)) return watchView(owner);
    const stock = findInstrument(id);
    if (!stock) throw new AccessError('UNKNOWN_LISTING',404,'证券目录中没有这一上市证券');
    if (await write(owner,old,[...old.items,{...stock,addedAt:new Date().toISOString()}])) return watchView(owner);
  }
  throw conflict();
}
export async function editStocks(owner: string, body: {revision?: number; ids?: unknown} | null) {
  if (!body || !Number.isSafeInteger(body.revision) || !Array.isArray(body.ids) ||
    !body.ids.every(id => typeof id === 'string') || new Set(body.ids).size !== body.ids.length)
    throw new AccessError('INVALID_EDIT',400,'自选顺序无效');
  const old = await savedList(owner);
  if (old.revision !== body.revision) throw conflict();
  const byId = new Map(old.items.map(i => [i.id,i]));
  const items = body.ids.map(id => {
    const item = byId.get(id);
    if (!item) throw new AccessError('UNKNOWN_ITEM',400,'只能整理已添加的股票');
    return item;
  });
  if (!await write(owner,old,items)) throw conflict();
  return watchView(owner);
}
// The site has one provisioned owner. Machine authorization is checked by routes.ts.
export async function collectionPlan():Promise<{revision:number;usageConfirmed:boolean;items:{id:string;venue:string;code:string;currency:string;market:Instrument['market'];demandId?:string;demandExpiresAt?:number}[]}> {
  const config = await bindings().db.prepare('SELECT owner_id FROM access_config WHERE id=1').first<{owner_id:string}>();
  const list = config ? await savedList(config.owner_id) : {items:[], revision:0};
  const demands=await activeQuoteDemands(),byId=new Map<string,Instrument & {demandId?:string;demandExpiresAt?:number}>(demands.map(d=>[d.id,d]));
  for(const item of list.items)if(!byId.has(item.id))byId.set(item.id,{...item,demandId:undefined,demandExpiresAt:undefined});
  const quotes=await readQuotes([...byId.values()]);
  const items=[...byId.values()].filter(i=>{const retry=quotes.get(i.id)?.latestAttempt?.retryAfter;return !retry||Date.parse(retry)<=Date.now();});
  return {revision:list.revision,usageConfirmed:cnUsageConfirmed(),items:items.map(({id,venue,code,currency,market,demandId,demandExpiresAt})=>({id,venue,code,currency,market,demandId,demandExpiresAt}))};
}
