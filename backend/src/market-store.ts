import {bindings} from './storage/bindings';
import {currentHeader} from './storage/snapshots';
import {positionsView} from './ledger-views';
import {manifest,validateBatch,valueMarket,type QuoteBatch,type MarketSnapshot} from './market';
import {AccountingError, type Snapshot} from './accounting';
import {positionAverageCosts} from './position-average-cost';
let cached:{id:string;data:MarketSnapshot}|null=null;
async function currentPositions(){
  const {db,bucket}=bindings();
  const active=await db.prepare("SELECT value FROM app_state WHERE key='active_snapshot'").first<{value:string}>();
  if(!active)return null;
  if(cached?.id===active.value)return cached;
  const head=await currentHeader();
  if(head?.view_key) {
    const view=await positionsView(head);
    cached={id:head.id,data:{period:[head.period_start!,head.as_of],days:[{date:view.latest.date,positions:view.latest.positions}],averageCosts:view.averageCosts}};
    return cached;
  }
  const meta=await db.prepare('SELECT object_key FROM snapshots WHERE id=?').bind(active.value).first<{object_key:string}>();
  const object=meta?await bucket.get(meta.object_key):null;if(!object)throw Error('SNAPSHOT_OBJECT_MISSING');
  const snapshot=await object.json<Snapshot>(),last=snapshot.days.at(-1)!;
  // Quotes refresh frequently. Retain only the immutable latest position slice,
  // and recheck the active pointer on every request (including rollback).
  cached={id:active.value,data:{period:snapshot.period,days:[{date:last.date,positions:last.positions}],averageCosts:positionAverageCosts(snapshot)}};
  return cached;
}
export async function marketManifest(){const current=await currentPositions();return current?manifest(current.id,current.data):null;}
export async function ingestMarket(input:unknown){
  const current=await currentPositions();if(!current)throw new AccountingError('NO_DATA','请先导入持仓报表');
  let batch:QuoteBatch;
  try{batch=validateBatch(input,current.id,current.data.days.at(-1)!.positions);}catch(e){throw new AccountingError(e instanceof Error&&e.message==='SNAPSHOT_CHANGED'?'SNAPSHOT_CHANGED':'INVALID_QUOTES','行情批次无效、过期或与当前持仓不匹配');}
  const {db}=bindings();
  const result=await db.prepare("INSERT INTO app_state(key,value) SELECT 'market_quotes',? WHERE (SELECT value FROM app_state WHERE key='active_snapshot')=? ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE json_extract(app_state.value,'$.collectedAt') < json_extract(excluded.value,'$.collectedAt') OR json_extract(app_state.value,'$.snapshotId') <> json_extract(excluded.value,'$.snapshotId') RETURNING key").bind(JSON.stringify(batch),batch.snapshotId).first();
  return {accepted:!!result,collectedAt:batch.collectedAt,quotes:batch.quotes.length};
}
export async function marketView(){
  const current=await currentPositions();if(!current)return null;
  const {db}=bindings(),row=await db.prepare("SELECT value FROM app_state WHERE key='market_quotes'").first<{value:string}>();
  return valueMarket(current.id,current.data,row?JSON.parse(row.value) as QuoteBatch:null);
}
