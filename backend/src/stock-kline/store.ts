import {assertCollectorFence,legacyCollectorFence,type CollectorFence} from '../collector-control/store';
import {bindings} from '../storage/bindings';
import {sha256} from '../storage/hash';
import {sessionState, type AccessSession} from '../access';
import {derivedStatus, disconnectGaps, exact, fail, fillGaps, instrument, interval, mergeBars, missingSlots, object, supported, timestamp, validateBar, validateGaps, validateIdentity, validateQuote, validateStatus} from './domain';
import {waitingStatus, type Bar, type BarsResponse, type Gap, type Head, type HistoryTask, type Identity, type Interval, type UpdatesResponse, type ViewLease, type Work} from './types';
import {saveKlineObject as saveObject,objectCommitGuard} from './objects';

type Series={id:string;listing_id:string;interval:Interval;generation:number;cursor:number;head:string;lease_owner:string|null;epoch:string|null;lease_until:number;last_batch:number};
type View={id:string;session_hash:string;client_id:string;series_id:string;expires_at:number};
type Task={id:string;series_id:string;kind:HistoryTask['kind'];before:string|null;from_at:string|null;through_at:string|null;page:number;complete:number;basis:string|null;restarts:number;staged_context:string|null};
type StagedContext={gaps:Gap[];expectedSlots?:string[]};
type Block={id:string;series_id:string;generation:number;block_id:string;object_key:string;hash:string;start:string;end:string;count:number};
const emptyHead=():Head=>({identity:null,quote:null,status:{...waitingStatus},bars:[],gaps:[],heartbeatAt:0,lastReceivedAt:null,historyStart:null,historyEnd:null,exhausted:false});
const needsTimeRebuild=(s:Series,h:Head)=>s.interval==='1m'&&h.identity?.exchange==='HK'&&!h.identity.timeRule;
const readableStatus=(s:Series,h:Head)=>needsTimeRebuild(s,h)?{...derivedStatus(h),connection:'backfilling' as const,liveAvailable:false,comparable:false,reason:'旧一分钟时间规则待完整核对，原历史保留'}:derivedStatus(h);
const active=`EXISTS(SELECT 1 FROM stock_kline_views v JOIN access_sessions a ON a.token_hash=v.session_hash JOIN access_config c ON c.id=1 AND c.version=a.version AND c.owner_id=a.actor WHERE v.series_id=stock_kline_series.id AND v.expires_at>? AND a.created_at>? AND a.last_active_at>?)`;
const activeArgs=(now:number)=>[now,now-8*3600000,now-15*60000];
async function series(id:string) {const row=await bindings().db.prepare('SELECT * FROM stock_kline_series WHERE id=?').bind(id).first<Series>();if(!row)fail('图表不存在','VIEW_NOT_FOUND',404);return row;}
async function view(id:string,session:AccessSession) {
  const row=await bindings().db.prepare('SELECT * FROM stock_kline_views WHERE id=? AND session_hash=?').bind(id,session.token_hash).first<View>();
  if(!row||row.expires_at<=Date.now())fail('图表已过期，请重新打开','VIEW_EXPIRED',410);
  return row;
}
async function queue(s:Series,kind:Task['kind'],before:string|null=null,fence?:CollectorFence) {
  if(await bindings().db.prepare('SELECT id FROM stock_kline_tasks WHERE series_id=? AND kind=? AND before IS ? AND complete=0 LIMIT 1').bind(s.id,kind,before).first())return;
  const head=JSON.parse(s.head) as Head,key=s.id+':'+kind+':'+(before||s.generation+':'+s.cursor);
  const from=kind==='revision'?head.historyStart:kind==='recover'?head.bars.at(-2)?.periodStart||head.historyStart:null;
  const through=kind==='revision'?head.historyEnd:null;
  await bindings().db.prepare(`INSERT OR IGNORE INTO stock_kline_tasks(id,series_id,request_key,kind,before,from_at,through_at) SELECT ?,?,?,?,?,?,? WHERE ${fence?.sql||'1'}`).bind(crypto.randomUUID(),s.id,key,kind,before,from,through,...(fence?.args||[])).run();
}
export async function openView(input:unknown,session:AccessSession):Promise<ViewLease> {
  const v=object(input);exact(v,['listingId','interval','clientViewId']);
  const stock=instrument(v.listingId),iv=interval(v.interval);
  if(typeof v.clientViewId!=='string'||!(/^[a-zA-Z0-9_-]{8,80}$/).test(v.clientViewId))fail('图表打开标识无效','INVALID_INPUT',400);
  const {db}=bindings(),id=await sha256(new TextEncoder().encode(JSON.stringify([stock.id,iv,'futu','RTH','qfq']))),now=Date.now(),expires=Math.min(now+45000,sessionState(session).expiresAt);
  await db.prepare('DELETE FROM stock_kline_views WHERE expires_at<=?').bind(now).run();
  const existing=await db.prepare('SELECT * FROM stock_kline_views WHERE session_hash=? AND client_id=?').bind(session.token_hash,v.clientViewId).first<View>();
  if(existing&&existing.series_id!==id)fail('同一打开标识不能切换证券或周期','VIEW_CONFLICT',409);
  if(!existing) {
    const count=await db.prepare('SELECT COUNT(*) AS n FROM stock_kline_views WHERE session_hash=?').bind(session.token_hash).first<{n:number}>();
    if(count!.n>=6)fail('同时打开的图表已达上限','VIEW_LIMIT',429);
    const total=await db.prepare('SELECT COUNT(DISTINCT series_id) AS n FROM stock_kline_views').first<{n:number}>();
    if(total!.n>=16&&!await db.prepare('SELECT id FROM stock_kline_views WHERE series_id=? LIMIT 1').bind(id).first())fail('行情需求已达上限，请关闭其他图表','SERIES_LIMIT',429);
  }
  const head=emptyHead();if(stock.market==='CN')head.status={...waitingStatus,connection:'unsupported',reason:'首版行情支持港美正股；该证券仍可查看财务资料'};
  await db.prepare('INSERT OR IGNORE INTO stock_kline_series(id,listing_id,interval,head) VALUES(?,?,?,?)').bind(id,stock.id,iv,JSON.stringify(head)).run();
  const viewId=existing?.id||crypto.randomUUID();
  const opened=await db.prepare('INSERT INTO stock_kline_views(id,session_hash,client_id,series_id,expires_at) SELECT ?,?,?,?,? WHERE (EXISTS(SELECT 1 FROM stock_kline_views WHERE session_hash=? AND client_id=?) OR (SELECT COUNT(*) FROM stock_kline_views WHERE session_hash=?)<6) AND (EXISTS(SELECT 1 FROM stock_kline_views WHERE series_id=?) OR (SELECT COUNT(DISTINCT series_id) FROM stock_kline_views)<16) ON CONFLICT(session_hash,client_id) DO UPDATE SET expires_at=excluded.expires_at WHERE series_id=excluded.series_id RETURNING id').bind(viewId,session.token_hash,v.clientViewId,id,expires,session.token_hash,v.clientViewId,session.token_hash,id).first<{id:string}>();
  if(!opened)fail('图表数量已达上限或打开标识冲突','VIEW_LIMIT',429);
  const s=await series(id),h=JSON.parse(s.head) as Head;
  if(stock.market!=='CN'&&!h.historyStart)await queue(s,'initial');
  return {viewId:opened.id,seriesId:id,expiresAt:expires,instrument:stock,interval:iv,serverTime:now};
}
export async function renewView(id:string,session:AccessSession) {
  await view(id,session);const expiresAt=Math.min(Date.now()+45000,sessionState(session).expiresAt);
  await bindings().db.prepare('UPDATE stock_kline_views SET expires_at=? WHERE id=? AND session_hash=?').bind(expiresAt,id,session.token_hash).run();
  return {expiresAt,serverTime:Date.now()};
}
export async function releaseView(id:string,session:AccessSession) {
  await bindings().db.prepare('DELETE FROM stock_kline_views WHERE id=? AND session_hash=?').bind(id,session.token_hash).run();return {released:true};
}
function encodeBefore(s:Series,b:string) {return btoa(JSON.stringify({s:s.id,g:s.generation,b}));}
function decodeBefore(s:Series,value:string|null):string|null {
  if(!value)return null;
  try{const v=JSON.parse(atob(value));if(v.s!==s.id||v.g!==s.generation)fail('历史版本已更新，请重新读取当前视窗','GENERATION_CHANGED',409);return timestamp(v.b);}catch(e){if(e instanceof Error&&'code' in e)throw e;return fail('历史游标无效','INVALID_CURSOR',400);}
}
async function readObject(key:string,hash:string):Promise<Bar[]> {
  const obj=await bindings().bucket.get(key);if(!obj)fail('历史缓存暂时无法读取','HISTORY_UNAVAILABLE',503);
  const bytes=new Uint8Array(await obj.arrayBuffer());if(bytes.length>1024*1024||await sha256(bytes)!==hash)fail('历史摘要核验失败','HISTORY_INTEGRITY',503);
  return JSON.parse(new TextDecoder().decode(bytes)) as Bar[];
}
export async function readBars(id:string,session:AccessSession,beforeValue:string|null):Promise<BarsResponse> {
  const v=await view(id,session);
  for(let attempt=0;attempt<3;attempt++){
    const s=await series(v.series_id),h=JSON.parse(s.head) as Head,before=decodeBefore(s,beforeValue);
    let bars=h.bars.filter(b=>!before||b.barKey<before);
    if(bars.length<260){
      const blocks=(await bindings().db.prepare('SELECT * FROM stock_kline_blocks WHERE series_id=? AND generation=? AND start<? ORDER BY start DESC LIMIT 16').bind(s.id,s.generation,before||'9999').all<Block>()).results;
      for(const block of blocks){bars=mergeBars(await readObject(block.object_key,block.hash),bars).filter(b=>!before||b.barKey<before);if(bars.length>=260)break;}
    }
    const check=await series(s.id);if(check.cursor!==s.cursor||check.generation!==s.generation)continue;
    const selected=needsTimeRebuild(s,h)?[]:bars.slice(-259),first=selected[0]?.barKey||null;
    const oldest=await bindings().db.prepare('SELECT MIN(start) AS start FROM stock_kline_blocks WHERE series_id=? AND generation=?').bind(s.id,s.generation).first<{start:string|null}>();
    const older=bars.length>selected.length||!!(first&&oldest?.start&&oldest.start<first);
    return {instrument:instrument(s.listing_id),interval:s.interval,seriesId:s.id,generation:s.generation,cursor:s.cursor,bars:selected,quote:h.quote,
      status:readableStatus(s,h),gaps:disconnectGaps(h),missingSlots:missingSlots({...h,bars:mergeBars(h.bars,selected)},s.interval),calendarSlots:h.expectedSlots||[],serverTime:Date.now(),nextBefore:older&&first?encodeBefore(s,first):null,
      historyRequest:!h.exhausted&&!older&&instrument(s.listing_id).market!=='CN'?{before:h.historyStart}:null,exhausted:h.exhausted&&!older,lastReceivedAt:h.lastReceivedAt,
      coverage:{from:h.historyStart,through:h.historyEnd},retryAfterMs:selected.length?0:1500};
  }
  fail('行情正在更新，请重试当前视窗','READ_CONFLICT',409);
}
export async function requestHistory(id:string,input:unknown,session:AccessSession) {
  const v=await view(id,session),s=await series(v.series_id),body=object(input);exact(body,['before','reason']);supported(s.listing_id);
  const before=body.before==null?null:timestamp(body.before),h=JSON.parse(s.head) as Head;
  if(before&&h.historyStart&&before>h.historyStart)fail('请使用服务端返回的历史缺页起点','INVALID_HISTORY_RANGE',400);
  if(body.reason!==undefined&&body.reason!=='recover')fail('历史回补原因无效','INVALID_INPUT',400);
  const pending=await bindings().db.prepare('SELECT id FROM stock_kline_tasks WHERE series_id=? AND complete=0 AND kind=? LIMIT 1').bind(s.id,body.reason==='recover'?'recover':before?'older':'initial').first();
  if(!pending)await queue(s,body.reason==='recover'?'recover':before?'older':'initial',before);
  return {queued:true,retryAfterMs:1500};
}
export async function readUpdates(id:string,session:AccessSession,afterValue:string|null,generationValue:string|null):Promise<UpdatesResponse> {
  const v=await view(id,session),s=await series(v.series_id),h=JSON.parse(s.head) as Head;
  const after=Number(afterValue),generation=Number(generationValue);
  if(!/^\d+$/.test(afterValue||'')||!Number.isSafeInteger(after)||after<0||after>s.cursor)fail('差量游标无效','INVALID_CURSOR',400);
  const changes=(await bindings().db.prepare('SELECT cursor,payload FROM stock_kline_changes WHERE series_id=? AND cursor>? ORDER BY cursor LIMIT 256').bind(s.id,after).all<{cursor:number;payload:string}>()).results;
  const reset=needsTimeRebuild(s,h)||generation!==s.generation||(after<s.cursor&&changes[0]?.cursor!==after+1)||changes.length>0&&changes.at(-1)!.cursor!==s.cursor||changes.some(c=>JSON.parse(c.payload).reset);
  const changed=reset?[]:mergeBars(...changes.map(c=>(JSON.parse(c.payload) as {bars:Bar[]}).bars));
  const status=readableStatus(s,h);
  return {fromCursor:after,toCursor:s.cursor,generation:s.generation,reset,quote:h.quote,changedBars:changed,gaps:disconnectGaps(h),missingSlots:missingSlots(h,s.interval),calendarSlots:h.expectedSlots||[],status,serverTime:Date.now(),lastReceivedAt:h.lastReceivedAt,
    nextPollMs:status.connection==='connected'&&status.marketPhase==='open'&&status.liveAvailable?750:status.connection==='waiting'||status.connection==='backfilling'?1500:status.connection==='denied'||status.connection==='unsupported'?30000:5000};
}
export async function claimWork(input:unknown,fence:CollectorFence=legacyCollectorFence()) {
  await assertCollectorFence(fence);
  const b=object(input);exact(b,['collectorId','authority']);if(typeof b.collectorId!=='string'||!(/^[a-zA-Z0-9_-]{8,80}$/).test(b.collectorId))fail('采集器标识无效','INVALID_INPUT',400);
  if(fence.authority&&fence.authority.collectorId!==b.collectorId)fail('采集实例与主机租约不匹配','COLLECTOR_FORBIDDEN',403);
  const {db}=bindings(),now=Date.now();
  await db.prepare('DELETE FROM stock_kline_views WHERE expires_at<=? OR NOT EXISTS(SELECT 1 FROM access_sessions a JOIN access_config c ON c.id=1 AND c.version=a.version AND c.owner_id=a.actor WHERE a.token_hash=stock_kline_views.session_hash AND a.created_at>? AND a.last_active_at>?)').bind(...activeArgs(now)).run();
  const desired=(await db.prepare(`SELECT * FROM stock_kline_series WHERE ${active} ORDER BY lease_until LIMIT 16`).bind(...activeArgs(now)).all<Series>()).results,work:Work[]=[];
  for(const old of desired){
    if(instrument(old.listing_id).market==='CN')continue;
    if(old.lease_owner!==b.collectorId&&old.lease_until>now)continue;
    const takeover=old.lease_until<=now||old.lease_owner!==b.collectorId,epoch=takeover?crypto.randomUUID():old.epoch!;
    const s=await db.prepare(`UPDATE stock_kline_series SET lease_owner=?,epoch=?,lease_until=?,last_batch=? WHERE id=? AND cursor=? AND epoch IS ? AND lease_owner IS ? AND lease_until=? AND (lease_until<=? OR lease_owner=?) AND ${active} AND ${fence.sql} RETURNING *`).bind(b.collectorId,epoch,now+12000,takeover?0:old.last_batch,old.id,old.cursor,old.epoch,old.lease_owner,old.lease_until,now,b.collectorId,...activeArgs(now),...fence.args).first<Series>();
    if(!s)continue;
    if(takeover)await db.batch([
      db.prepare(`DELETE FROM stock_kline_pages WHERE task_id IN (SELECT id FROM stock_kline_tasks WHERE series_id=? AND complete=0) AND ${fence.sql}`).bind(s.id,...fence.args),
      db.prepare(`UPDATE stock_kline_tasks SET page=0,basis=NULL,staged_context=NULL WHERE series_id=? AND complete=0 AND ${fence.sql}`).bind(s.id,...fence.args),
    ]);
    const h=JSON.parse(s.head) as Head;
    if(needsTimeRebuild(s,h))await queue(s,'revision',null,fence);
    else if(h.bars.length&&(takeover||derivedStatus(h,now).connection==='disconnected'||h.status.connection==='error'||h.historyEnd&&Date.parse(h.historyEnd)<now))await queue(s,'recover',null,fence);
    // The first request after takeover must be able to change the published
    // basis. In particular, a recover page cannot precede the revision.
    const pending=(await db.prepare(`SELECT * FROM stock_kline_tasks WHERE series_id=? AND complete=0 ORDER BY CASE kind WHEN 'revision' THEN 0 WHEN 'recover' THEN 1 WHEN 'initial' THEN 2 ELSE 3 END LIMIT 2`).bind(s.id).all<Task>()).results;
    const tasks=pending[0]?.kind==='revision'?pending.slice(0,1):pending;
    work.push({capabilities:{restartHistory:true},seriesId:s.id,instrument:instrument(s.listing_id),interval:s.interval,epoch,leaseUntil:s.lease_until,nextBatch:s.last_batch+1,generation:s.generation,identity:h.identity,lastBar:h.bars.at(-1)||null,historyStart:h.historyStart,historyEnd:h.historyEnd,
      tasks:tasks.map(t=>({id:t.id,kind:t.kind,before:t.before,from:t.from_at,through:t.through_at,page:t.page}))});
  }
  return {version:1,serverTime:now,nextPollMs:work.length?2000:15000,work};
}
function sameIdentity(a:Identity,b:Identity,iv:Interval) {
  // Only HK one-minute candles changed their interpretation. Other intervals
  // retain their old native semantics when a collector first supplies timeRule.
  const basis=(v:Identity)=>({...v,evidence:undefined,timeRule:iv==='1m'&&v.exchange==='HK'?v.timeRule:undefined});
  return JSON.stringify(basis(a))===JSON.stringify(basis(b));
}
function calendarSlots(value:unknown):string[]|undefined {
  if(value===undefined)return;
  if(!Array.isArray(value)||value.length>2000)fail('交易日历时槽超过上限');
  return [...new Set(value.map(timestamp))].sort();
}
function stageContext(task:Task,gaps:Gap[],slots:string[]|undefined):StagedContext {
  const previous=task.staged_context?JSON.parse(task.staged_context) as StagedContext:null;
  return {
    gaps:fillGaps([...(previous?.gaps??[]),...gaps],[]),
    expectedSlots:previous?.expectedSlots&&slots?calendarSlots([...new Set([...previous.expectedSlots,...slots])]):slots??previous?.expectedSlots,
  };
}

export async function ingest(input:unknown,fence:CollectorFence=legacyCollectorFence()) {
  const body=object(input);exact(body,['collectorId','seriesId','epoch','batch','receivedAt','identity','status','quote','bars','gaps','history','expectedSlots','authority','restartHistory']);
  const {db}=bindings();
  if(typeof body.seriesId!=='string'||typeof body.epoch!=='string'||typeof body.collectorId!=='string'||!Number.isSafeInteger(body.batch)||Number(body.batch)<1)fail('写入批次无效');
  const s=await series(body.seriesId),now=Date.now(),writeTag=crypto.randomUUID(),hash=await sha256(new TextEncoder().encode(JSON.stringify(input))),receiptId=s.id+':'+body.epoch+':'+body.batch;
  const receipt=await db.prepare('SELECT hash,cursor,result FROM stock_kline_receipts WHERE id=?').bind(receiptId).first<{hash:string;cursor:number;result:string|null}>();
  if(receipt){if(receipt.hash!==hash)fail('同一批次内容冲突','BATCH_CONFLICT',409);return receipt.result?{...JSON.parse(receipt.result),duplicate:true}:{accepted:true,duplicate:true,cursor:receipt.cursor,generation:s.generation};}
  await assertCollectorFence(fence);
  if(fence.authority&&fence.authority.collectorId!==body.collectorId)fail('采集实例与主机租约不匹配','COLLECTOR_FORBIDDEN',403);
  if(s.lease_owner!==body.collectorId||s.epoch!==body.epoch||s.lease_until<=now)fail('采集写入租约已过期','WRITE_LEASE_EXPIRED',409);
  if(Number(body.batch)<=s.last_batch)fail('旧批次不能覆盖新数据','BATCH_STALE',409);
  if(body.restartHistory!==undefined) {
    exact(body,['collectorId','seriesId','epoch','batch','receivedAt','restartHistory','authority']);
    const request=object(body.restartHistory);exact(request,['taskId','expectedPage','generation']);
    if(typeof request.taskId!=='string'||!Number.isInteger(request.expectedPage)||Number(request.expectedPage)<1||request.generation!==s.generation||Math.abs(Date.parse(timestamp(body.receivedAt))-now)>300000)fail('重开条件已过期','HISTORY_RESTART_CONFLICT',409);
    const task=await db.prepare('SELECT * FROM stock_kline_tasks WHERE id=? AND series_id=? AND complete=0 AND page=?').bind(request.taskId,s.id,request.expectedPage).first<Task>();
    if(!task||task.restarts>=3||!task.from_at||!task.through_at)fail('历史任务不可安全重开或超过重试上限','HISTORY_RESTART_CONFLICT',409);
    const nextId=crypto.randomUUID(),result={accepted:true,duplicate:false,cursor:s.cursor,generation:s.generation,restartedTaskId:nextId};
    const owned='EXISTS(SELECT 1 FROM stock_kline_series WHERE id=? AND write_tag=?)';
    const [won]=await db.batch([
      db.prepare(`UPDATE stock_kline_series SET last_batch=?,write_tag=? WHERE id=? AND cursor=? AND last_batch=? AND generation=? AND epoch=? AND lease_owner=? AND lease_until>unixepoch('subsec')*1000 AND ${active} AND ${fence.sql} AND EXISTS(SELECT 1 FROM stock_kline_tasks WHERE id=? AND page=? AND complete=0 AND restarts=?) RETURNING id`)
        .bind(body.batch,writeTag,s.id,s.cursor,s.last_batch,s.generation,body.epoch,body.collectorId,...activeArgs(now),...fence.args,task.id,task.page,task.restarts),
      db.prepare(`UPDATE stock_kline_tasks SET id=?,page=0,basis=NULL,staged_context=NULL,restarts=restarts+1 WHERE id=? AND ${owned}`).bind(nextId,task.id,s.id,writeTag),
      db.prepare(`DELETE FROM stock_kline_pages WHERE task_id=? AND ${owned}`).bind(task.id,s.id,writeTag),
      db.prepare(`INSERT INTO stock_kline_receipts(id,series_id,epoch,batch,hash,cursor,result) SELECT ?,?,?,?,?,?,? WHERE ${owned}`).bind(receiptId,s.id,body.epoch,body.batch,hash,s.cursor,JSON.stringify(result),s.id,writeTag),
    ]);
    if(!won.results.length)fail('重开期间任务或租约变化','HISTORY_RESTART_CONFLICT',409);
    return result;
  }
  const old=JSON.parse(s.head) as Head,receivedAt=timestamp(body.receivedAt),identity=body.identity?validateIdentity(body.identity,s.listing_id):null;
  let h=structuredClone(old);
  if(Date.parse(receivedAt)>now+300000||now-Date.parse(receivedAt)>300000)fail('采集时钟偏差或积压过大','CLOCK_SKEW',422);
  if(!Array.isArray(body.bars)||body.bars.length>500)fail('盘中批次超过 500 根');
  if(body.history&&body.bars.length)fail('历史页不可混入盘中柱');
  let changed:Bar[]=body.bars.map(row=>{if(!identity)fail('柱缺少来源身份');return validateBar(row,s.interval,identity);});
  if(new Set(changed.map(b=>b.barKey)).size!==changed.length)fail('批次有重复柱');
  changed=changed.filter(b=>{const oldBar=old.bars.find(p=>p.barKey===b.barKey);return !oldBar||b.receivedAt>=oldBar.receivedAt;});
  let nextGeneration=s.generation,historyStatements:D1PreparedStatement[]=[],reset=false,historyPublished=false;
  const writtenObjects:string[]=[];
  const changingBasis=identity&&old.identity&&!sameIdentity(old.identity,identity,s.interval);
  if(changingBasis&&!body.history){await queue(s,'revision',null,fence);fail('来源、时标或复权已改变，等待完整历史换代','REBUILD_REQUIRED',409);}
  if(identity)h.identity=identity;
  h.status=validateStatus(body.status,h.identity);h.heartbeatAt=now;
  if(changed.length&&!h.status.liveAvailable)fail('盘中权限或来源证据尚未核对，保留历史快照','LIVE_BASIS_UNVERIFIED',422);
  if(old.bars.length&&['lunch','closed'].includes(h.status.marketPhase)&&h.status.marketPhase!==old.status.marketPhase)await queue(s,'recover',null,fence);
  if(h.status.connection==='backfilling'&&old.historyStart&&old.bars.length){
    await queue(s,'recover',null,fence);
    h.gaps=disconnectGaps({...old,status:{...old.status,connection:'disconnected'}},now);
  }
  const suppliedGaps=body.gaps===undefined?[]:validateGaps(body.gaps);
  const suppliedSlots=calendarSlots(body.expectedSlots);
  if(!body.history){
    h.gaps=fillGaps([...h.gaps,...suppliedGaps],[]);
    if(suppliedSlots)h.expectedSlots=suppliedSlots;
  }
  const quote=identity?validateQuote(body.quote,identity):null;
  if(quote&&(!h.quote||quote.receivedAt>=h.quote.receivedAt))h.quote=quote;
  if(quote)h.lastReceivedAt=quote.receivedAt;
  if(changed.length){h.lastReceivedAt=changed.at(-1)!.receivedAt;
    if(old.bars.at(-1)&&changed.some(b=>b.periodStart>old.bars.at(-1)!.periodStart)){
      h.bars=h.bars.map(b=>b.state==='forming'&&b.periodEnd<=changed.at(-1)!.periodStart?{...b,state:'ended'}:b);
      await queue(s,'recover',null,fence);
    }
  }
  if(Number(body.batch)>s.last_batch+1&&old.bars.length){h.gaps=disconnectGaps({...old,status:{...old.status,connection:'disconnected'}},now);await queue(s,'recover',null,fence);h.status={...h.status,connection:'backfilling',liveAvailable:false,reason:'采集批次不连续，等待同源回补'};}
  if(body.history){
    if(!identity)fail('历史缺少证券与复权身份');
    const page=object(body.history);exact(page,['taskId','page','done','exhausted','from','through','bars']);
    if(typeof page.taskId!=='string'||!Number.isInteger(page.page)||typeof page.done!=='boolean'||typeof page.exhausted!=='boolean'||!Array.isArray(page.bars)||page.bars.length>1000)fail('历史分页格式无效');
    const task=await db.prepare('SELECT * FROM stock_kline_tasks WHERE id=? AND series_id=? AND complete=0').bind(page.taskId,s.id).first<Task>();
    if(!task||task.page!==page.page||task.page>=128)fail('历史任务或页号已过期','HISTORY_PAGE_CONFLICT',409);
    if(changingBasis&&task.kind!=='revision'){
      await queue(s,'revision',null,fence);
      fail('来源、时标或复权已改变，等待完整历史换代','REBUILD_REQUIRED',409);
    }
    const from=timestamp(page.from),through=timestamp(page.through);if(from>=through)fail('历史覆盖区间无效');
    const basis=JSON.stringify({...identity,evidence:undefined});
    // A restart replaces the task id, never its previously accepted bounds.
    const fixedRange=task.page>0||task.restarts>0||(task.kind!=='revision'&&task.from_at&&task.through_at);
    if((fixedRange&&(task.from_at!==from||task.through_at!==through))||(task.page>0&&task.basis!==basis))fail('分页的覆盖范围或来源版本改变','HISTORY_BASIS_CONFLICT',409);
    const context=stageContext(task,suppliedGaps,suppliedSlots);
    const rows=page.bars.map(row=>validateBar(row,s.interval,identity));
    if(rows.some(b=>b.periodStart<from||b.periodStart>=through)||new Set(rows.map(b=>b.barKey)).size!==rows.length)fail('历史柱越界或重复');
    const staged=await saveObject(rows),pageId=task.id+':'+task.page;
    writtenObjects.push(staged.key);
    // Pages are immutable and unpublished until the final page has passed all checks.
    historyStatements.push(db.prepare('INSERT INTO stock_kline_pages(id,task_id,page,object_key,hash) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM stock_kline_series WHERE id=? AND write_tag=?)').bind(pageId,task.id,task.page,staged.key,staged.hash,s.id,writeTag));
    historyStatements.push(db.prepare('UPDATE stock_kline_tasks SET page=page+1,complete=?,completed_at=?,from_at=?,through_at=?,basis=?,staged_context=? WHERE id=? AND page=? AND EXISTS(SELECT 1 FROM stock_kline_series WHERE id=? AND write_tag=?)').bind(page.done?1:0,page.done?now:null,from,through,basis,page.done?null:JSON.stringify(context),task.id,task.page,s.id,writeTag));
    if(page.done){
      const pages=(await db.prepare('SELECT page,object_key,hash FROM stock_kline_pages WHERE task_id=? ORDER BY page').bind(task.id).all<{page:number;object_key:string;hash:string}>()).results;
      if(pages.length!==task.page||pages.some((p,i)=>p.page!==i))fail('历史暂存页不连续','HISTORY_INTEGRITY',503);
      const groupsOfBars=[...await Promise.all(pages.map(p=>readObject(p.object_key,p.hash))),rows];
      const seen=new Map<string,Bar>();
      for(const group of groupsOfBars)for(const b of group){const prior=seen.get(b.barKey);if(prior&&['periodStart','periodEnd','open','high','low','close','volumeShares'].some(k=>prior[k as keyof Bar]!==b[k as keyof Bar]))fail('历史分页同键柱冲突','HISTORY_PAGE_CONFLICT',409);seen.set(b.barKey,b);}
      let all=mergeBars(...groupsOfBars);
      if(all.length>1000)reset=true;
      if(all.length>100000)fail('历史缓存范围超过首版容量上限','HISTORY_LIMIT',422);
      if(changingBasis){
        if((old.historyStart&&from>old.historyStart)||(old.historyEnd&&through<old.historyEnd)||(old.bars.length&&!all.length))fail('换代必须覆盖全部已缓存历史','REBUILD_INCOMPLETE',409);
        nextGeneration++;reset=true;h.bars=[];h.quote=quote;h.gaps=[];delete h.expectedSlots;h.historyStart=null;h.historyEnd=null;
      }
      const groups=new Map<string,Bar[]>();
      for(const bar of all){const key=s.interval.endsWith('m')?bar.tradingDate:bar.tradingDate.slice(0,4);groups.set(key,[...(groups.get(key)||[]),bar]);}
      for(const [key,rows] of groups){
        const oldBlock=nextGeneration!==s.generation?null:await db.prepare('SELECT * FROM stock_kline_blocks WHERE series_id=? AND generation=? AND block_id=?').bind(s.id,s.generation,key).first<Block>();
        const bars=mergeBars(oldBlock?await readObject(oldBlock.object_key,oldBlock.hash):[],rows),saved=await saveObject(bars);
        writtenObjects.push(saved.key);
        historyStatements.push(db.prepare('INSERT INTO stock_kline_blocks(id,series_id,generation,block_id,object_key,hash,start,end,count) SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM stock_kline_series WHERE id=? AND write_tag=?) ON CONFLICT(id) DO UPDATE SET object_key=excluded.object_key,hash=excluded.hash,start=excluded.start,end=excluded.end,count=excluded.count').bind(s.id+':'+nextGeneration+':'+key,s.id,nextGeneration,key,saved.key,saved.hash,bars[0].periodStart,bars.at(-1)!.periodEnd,bars.length,s.id,writeTag));
      }
      // A history response confirms ended intervals. A newer in-flight forming
      // bar is retained until the same-source history can confirm its close.
      const live=new Map(h.bars.map(b=>[b.barKey,b]));
      all=all.map(b=>{const newer=live.get(b.barKey);return b.state!=='confirmed'&&newer&&newer.receivedAt>b.receivedAt?newer:b;});
      h.bars=mergeBars(h.bars,all).slice(-300);changed=mergeBars(changed,all).slice(-1000);
      if(all.length)h.lastReceivedAt=all.at(-1)!.receivedAt;
      h.historyStart=h.historyStart&&h.historyStart<from?h.historyStart:from;h.historyEnd=h.historyEnd&&h.historyEnd>through?h.historyEnd:through;
      h.exhausted=page.exhausted;
      h.gaps=fillGaps([...h.gaps,...context.gaps],all);
      if(context.expectedSlots)h.expectedSlots=context.expectedSlots;
      historyPublished=true;
    }else{
      // Context, quotes and bars travel together. The task may still restart.
      h=old;
    }
  }
  if(changed.length)h.bars=mergeBars(h.bars,changed).slice(-300);
  const content=(head:Head)=>JSON.stringify({...head,heartbeatAt:0,lastReceivedAt:null});
  const hasChange=content(h)!==content(old)||historyPublished;
  const nextCursor=s.cursor+(hasChange?1:0),payload=JSON.stringify({bars:changed,reset});
  const committed=await db.batch([
    db.prepare(`UPDATE stock_kline_series SET head=?,generation=?,cursor=?,last_batch=?,write_tag=? WHERE id=? AND cursor=? AND last_batch=? AND epoch=? AND lease_owner=? AND lease_until>unixepoch('subsec')*1000 AND ${active} AND ${fence.sql} AND ${objectCommitGuard} RETURNING cursor`).bind(JSON.stringify(h),nextGeneration,nextCursor,body.batch,writeTag,s.id,s.cursor,s.last_batch,body.epoch,body.collectorId,...activeArgs(now),...fence.args,JSON.stringify([...new Set(writtenObjects)])),
    ...historyStatements,
    ...(hasChange?[db.prepare('INSERT INTO stock_kline_changes(id,series_id,cursor,payload) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM stock_kline_series WHERE id=? AND write_tag=?)').bind(s.id+':'+nextCursor,s.id,nextCursor,payload,s.id,writeTag)]:[]),
    db.prepare('INSERT INTO stock_kline_receipts(id,series_id,epoch,batch,hash,cursor) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM stock_kline_series WHERE id=? AND write_tag=?)').bind(receiptId,s.id,body.epoch,body.batch,hash,nextCursor,s.id,writeTag),
    db.prepare('DELETE FROM stock_kline_changes WHERE series_id=? AND cursor<? AND EXISTS(SELECT 1 FROM stock_kline_series WHERE id=? AND write_tag=?)').bind(s.id,nextCursor-255,s.id,writeTag),
    db.prepare('DELETE FROM stock_kline_receipts WHERE series_id=? AND rowid NOT IN (SELECT rowid FROM stock_kline_receipts WHERE series_id=? ORDER BY rowid DESC LIMIT 256) AND EXISTS(SELECT 1 FROM stock_kline_series WHERE id=? AND write_tag=?)').bind(s.id,s.id,s.id,writeTag),
  ]);
  if(!committed[0].results.length)fail('行情更新冲突或需求已结束，请重新领取','WRITE_CONFLICT',409);
  return {accepted:true,duplicate:false,cursor:nextCursor,generation:nextGeneration,acceptedAt:Date.now()};
}
