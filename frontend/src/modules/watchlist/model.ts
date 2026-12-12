import Decimal from 'decimal.js';
import type {Instrument, StockMarket, WatchItem} from '@backend/watchlist/types';
import {apiFetch} from '../access/transport';
import {rememberQuoteRequest} from './quote-clock';

export const markets = {all:'全部', HK:'港股', US:'美股', CN:'A股'} as const;
export type Filter = keyof typeof markets;
export const labels = {change:'涨跌额', percent:'涨跌幅', volume:'成交量', turnover:'成交额', previous:'昨收'} as const;
export type Metric = keyof typeof labels;
export const metrics = Object.keys(labels) as Metric[];
export const defaults: Metric[] = ['change','percent','volume','turnover'];
export const venueName = (i:Instrument) => ({SH:'沪A',SZ:'深A',BJ:'北A'}[i.venue] || markets[i.market]);
export const visible = (market:Filter, stock:{market:StockMarket}) => market === 'all' || stock.market === market;

export async function request<T>(path:string, init:RequestInit={}) {
  const started=performance.now();
  const response=await apiFetch('/api/v1/'+path,{...init,signal:init.signal || AbortSignal.timeout(15000)});
  if (!response.ok) {
    const error = await response.json().catch(()=>({})) as {message?:string};
    throw Object.assign(new Error(error.message || '暂时无法读取，请重试'),{status:response.status});
  }
  const value=await response.json() as T;rememberQuoteRequest(value,started);return value;
}
export function sorted(items:WatchItem[], direction:number) {
  if (!direction) return items;
  return [...items].sort((a,b) => {
    const x=a.quote.percent, y=b.quote.percent;
    if (x===null || y===null) return Number(x===null)-Number(y===null);
    return new Decimal(x).cmp(y)*direction;
  });
}
// Reassign only the retained market slots. Every other market keeps its order.
export function mergeOrder(original:WatchItem[], market:Filter, ids:string[]) {
  const kept = new Set(ids);
  let cursor = 0;
  return original.filter(item=>!visible(market,item) || kept.has(item.id))
    .map(item=>visible(market,item) ? ids[cursor++] : item.id);
}
