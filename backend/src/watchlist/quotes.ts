import Decimal from 'decimal.js';
import {AccessError} from '../access';
import {bindings} from '../store';
import type {WatchQuote} from './types';
import type {collectionPlan} from './store';

const empty: WatchQuote = {last:null, previous:null, change:null, percent:null, volume:null, turnover:null, at:null, status:'pending'};
const key = (id:string) => 'watchquote:' + id;
type Plan = Awaited<ReturnType<typeof collectionPlan>>;
const invalid = () => new AccessError('INVALID_QUOTE',422,'自选行情数据无效');

function numeric(value:unknown, positive=false, integer=false): string | null {
  if (value == null) return null;
  if (typeof value !== 'string' || !/^\d{1,22}(?:\.\d{1,12})?$/.test(value)) throw invalid();
  const n = new Decimal(value);
  if ((positive && n.isZero()) || (integer && !n.isInteger())) throw invalid();
  return n.toFixed();
}
function timestamp(value:unknown):string {
  if (typeof value !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value)) ||
      Date.parse(value)>Date.now()+60000) throw invalid();
  return new Date(value).toISOString();
}
export async function ingestWatchQuotes(plan:Plan, body: {revision:number; quotes: Record<string,unknown>[]; collectedAt:string}) {
  if (!body || !Array.isArray(body.quotes) || body.quotes.length>100) throw invalid();
  if (body.revision !== plan.revision) throw new AccessError('LIST_CHANGED',409,'自选已更新');
  const observed = timestamp(body.collectedAt);
  const allowed = new Map(plan.items.map(i => [i.id,i]));
  const seen = new Set<string>();
  const db = bindings().db;
  const writes = body.quotes.map(row => {
    if (!row || typeof row.id!=='string' || seen.has(row.id) || !allowed.has(row.id) ||
        allowed.get(row.id)!.currency!==row.currency) throw invalid();
    seen.add(row.id);
    const status = row.status;
    if (status!=='snapshot' && status!=='delayed' && status!=='unavailable' && status!=='denied') throw invalid();
    const q = {...empty, status} as WatchQuote;
    if (status==='snapshot' || status==='delayed') {
      q.at=timestamp(row.at);
      if (Date.parse(q.at)>Date.parse(observed)+60000) throw invalid();
      q.last=numeric(row.last,true); q.previous=numeric(row.previous,true);
      if (q.last===null) throw invalid();
      q.volume=numeric(row.volume,false,true); q.turnover=numeric(row.turnover);
      if (q.previous!==null) {
        const change=new Decimal(q.last).minus(q.previous);
        q.change=change.toFixed(); q.percent=change.div(q.previous).mul(100).toDecimalPlaces(8).toFixed();
      }
    }
    // Order actual prices by exchange time. Failed attempts can update an empty
    // record but never displace the last valid price or refresh its timestamp.
    return db.prepare(`INSERT INTO app_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value
      WHERE (json_extract(excluded.value,'$.at') IS NOT NULL AND
        (coalesce(json_extract(app_state.value,'$.at'),'') < json_extract(excluded.value,'$.at') OR
        (json_extract(app_state.value,'$.at')=json_extract(excluded.value,'$.at') AND json_extract(app_state.value,'$.observed')<=?)))
      OR (json_extract(app_state.value,'$.at') IS NULL AND json_extract(app_state.value,'$.observed')<=?)`)
      .bind(key(row.id),JSON.stringify({...q,observed}),observed,observed);
  });
  if (writes.length) await db.batch(writes);
  return {accepted:writes.length};
}
export async function readQuotes(items:{id:string}[]) {
  const quotes = new Map(items.map(i=>[i.id,empty]));
  if (!items.length) return quotes;
  const result=await bindings().db.prepare("SELECT key,value FROM app_state WHERE key IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(items.map(i=>key(i.id)))).all<{key:string;value:string}>();
  for (const row of result.results) {
    const {observed:_,...q} = JSON.parse(row.value) as WatchQuote & {observed:string};
    if (q.at && Date.now()-Date.parse(q.at)>20*60*1000) q.status='stale';
    quotes.set(row.key.slice('watchquote:'.length),q);
  }
  return quotes;
}
