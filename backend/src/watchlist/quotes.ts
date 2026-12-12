import Decimal from 'decimal.js';
import {env} from 'cloudflare:workers';
import {AccessError} from '../access';
import {digest} from '../access-crypto';
import {bindings} from '../storage/bindings';
import {assertCollectorFence,legacyCollectorFence,type CollectorFence} from '../collector-control/store';
import {demandScopeSql} from '../stock-quote/demands';
import {findInstrument} from './catalog';
import type {Instrument,WatchQuote} from './types';
import type {collectionPlan} from './store';

export const emptyQuote:WatchQuote={last:null,previous:null,change:null,percent:null,volume:null,turnover:null,at:null,status:'pending'};
const source='futu-opend',basis='regular-unadjusted';
const cacheKey=(id:string,s=source)=>`stockquote:${id}:${s}:${basis}`;
type Plan=Awaited<ReturnType<typeof collectionPlan>>;
type Stored={quote:WatchQuote;payloadHash:string|null;orderAt:string|null;upstreamRevision:number;observed:string};
const invalid=()=>new AccessError('INVALID_QUOTE',422,'自选行情数据无效');
const zone=(stock:Instrument)=>stock.market==='US'?'America/New_York':stock.market==='HK'?'Asia/Hong_Kong':'Asia/Shanghai';
export function cnUsageConfirmed(){return env.FOMO_FUTU_CN_USAGE==='1';}
export function formallySupported(stock:Instrument){return stock.venue!=='BJ';}
function numeric(value:unknown,positive=false,integer=false):string|null{
  if(value==null)return null;
  if(typeof value!=='string'||!/^\d{1,22}(?:\.\d{1,12})?$/.test(value))throw invalid();
  const n=new Decimal(value);if((positive&&n.isZero())||(integer&&!n.isInteger()))throw invalid();return n.toFixed();
}
function timestamp(value:unknown):string{
  if(typeof value!=='string'||!/(Z|[+-]\d\d:\d\d)$/.test(value)||!Number.isFinite(Date.parse(value))||Date.parse(value)>Date.now()+60000)throw invalid();
  return new Date(value).toISOString();
}
const messages:Record<string,string>={NO_PERMISSION:'暂无行情权限',DISCONNECTED:'行情连接中断',RATE_LIMITED:'来源限流，等待重试',UNSUPPORTED:'此市场尚未覆盖',LICENSE_UNCONFIRMED:'沪深行情的服务端采集、展示、缓存及问价许可尚未确认',SOURCE_CONFLICT:'来源同一时点数值冲突，保留上次报价',LATE_RESPONSE:'迟到响应已隔离',UNAVAILABLE:'行情暂不可用'};
function normalized(stock:Instrument,row:Record<string,unknown>,observed:string,experimental:boolean){
  if(row.currency!==stock.currency)throw invalid();
  const legacy=row.source===undefined;
  if(!legacy&&(row.source!==(experimental?'tencent-experimental':source)||row.basis!==basis||row.providerCode!==(stock.market==='US'?'US':stock.venue)+'.'+stock.code))throw invalid();
  if(!['snapshot','delayed','unavailable','denied'].includes(row.status as string))throw invalid();
  const failure=row.status==='denied'?'NO_PERMISSION':(typeof row.errorCode==='string'&&Object.hasOwn(messages,row.errorCode)?row.errorCode:'UNAVAILABLE');
  const attempt:NonNullable<WatchQuote['latestAttempt']>={at:new Date().toISOString(),status:row.status==='denied'?'denied':failure==='RATE_LIMITED'?'rate_limited':'unavailable',code:failure,message:messages[failure]};
  if(row.retryAfterSeconds!==undefined){if(typeof row.retryAfterSeconds!=='number'||!Number.isInteger(row.retryAfterSeconds)||row.retryAfterSeconds<1||row.retryAfterSeconds>3600)throw invalid();attempt.retryAfter=new Date(Date.now()+row.retryAfterSeconds*1000).toISOString();}
  if(row.retryAfterBasis!==undefined){if(row.retryAfterBasis!=='provider'&&row.retryAfterBasis!=='conservative')throw invalid();attempt.retryAfterBasis=row.retryAfterBasis;if(row.retryAfterBasis==='conservative')attempt.message='来源限流，按保守等待时间重试';}
  if(row.retryAfterScope!==undefined&&row.retryAfterScope!=='source'&&row.retryAfterScope!=='listing')throw invalid();
  const blank:WatchQuote={...emptyQuote,provider:experimental?'tencent-experimental':legacy?'legacy':source,sourceLabel:experimental?'腾讯网页实验参考':legacy?'历史快照（来源时效待核实）':'富途 OpenD',timezone:zone(stock),marketPhase:'unknown',quality:'unverified',latestAttempt:attempt,experimental};
  if(!formallySupported(stock))return {quote:{...blank,status:'unavailable' as const,latestAttempt:{...attempt,code:'UNSUPPORTED',message:messages.UNSUPPORTED}},legacy,payload:null,upstreamRevision:0};
  if(row.status==='unavailable'||row.status==='denied')return {quote:{...blank,status:row.status as 'unavailable'|'denied'},legacy,payload:null,upstreamRevision:0};
  if(!experimental&&stock.market==='CN'&&!cnUsageConfirmed())return {quote:{...blank,status:'unavailable' as const,latestAttempt:{...attempt,code:'LICENSE_UNCONFIRMED',message:messages.LICENSE_UNCONFIRMED}},legacy,payload:null,upstreamRevision:0};
  const last=numeric(row.last,true),previous=numeric(row.previous,true);if(last===null)throw invalid();
  const timeBasis=legacy?'historical':row.timeBasis;
  if(!['exchange','received','historical'].includes(timeBasis as string)||(!legacy&&row.timezone!==zone(stock)))throw invalid();
  const sourceAt=timeBasis==='received'?null:timestamp(row.sourceAt??row.at);
  if(sourceAt&&Date.parse(sourceAt)>Date.parse(observed)+60000)throw invalid();
  const quality=legacy?'unverified':row.quality;
  if(!['realtime','delayed','unverified'].includes(quality as string)||(experimental&&quality==='realtime'))throw invalid();
  const phase=legacy?'unknown':row.marketPhase;
  if(!['trading','lunch','closed','halted','unknown'].includes(phase as string))throw invalid();
  const delaySeconds=row.delaySeconds??null;
  if(delaySeconds!==null&&(typeof delaySeconds!=='number'||!Number.isInteger(delaySeconds)||delaySeconds<0||delaySeconds>86400))throw invalid();
  if(!legacy&&row.volume!=null&&row.volumeUnit!=='shares')throw invalid();
  if(row.priceKind!==undefined&&!['last','close'].includes(row.priceKind as string))throw invalid();
  if(row.priceKind==='close'&&phase!=='closed')throw invalid();
  const upstreamRevision=row.upstreamRevision??0;if(typeof upstreamRevision!=='number'||!Number.isSafeInteger(upstreamRevision)||upstreamRevision<0)throw invalid();
  const q:WatchQuote={...blank,last,previous,change:previous===null?null:new Decimal(last).minus(previous).toFixed(),percent:previous===null?null:new Decimal(last).minus(previous).div(previous).mul(100).toDecimalPlaces(8).toFixed(),
    volume:numeric(row.volume,false,true),turnover:numeric(row.turnover),at:sourceAt,sourceAt,receivedAt:new Date().toISOString(),timeBasis:timeBasis as WatchQuote['timeBasis'],quality:quality as WatchQuote['quality'],marketPhase:phase as WatchQuote['marketPhase'],delaySeconds:delaySeconds as number|null,
    tradingDate:sourceAt?new Intl.DateTimeFormat('en-CA',{timeZone:zone(stock),year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(sourceAt)):null,
    status:quality==='delayed'?'delayed':'snapshot',priceKind:(row.priceKind??'last') as 'last'|'close',latestAttempt:{at:new Date().toISOString(),status:'ok',code:null,message:experimental?'实验参考，时效及使用范围待核实':'最近采集成功'}};
  const payload={last:q.last,previous:q.previous,volume:q.volume,turnover:q.turnover,sourceAt:q.sourceAt,timeBasis:q.timeBasis,provider:q.provider,timezone:q.timezone};
  return {quote:q,legacy,payload,upstreamRevision};
}

const listScopeSql=`EXISTS(SELECT 1 FROM app_state wl,access_config ac,json_each(wl.value,'$.items') wi WHERE ac.id=1 AND wl.key='watchlist:owner:'||ac.owner_id AND json_extract(wl.value,'$.revision')=? AND json_extract(wi.value,'$.id')=?)`;
export async function ingestWatchQuotes(plan:Plan,body:{revision:number;quotes:Record<string,unknown>[];collectedAt:string},fence:CollectorFence=legacyCollectorFence(),experimental=false){
  if(experimental&&env.FOMO_TENCENT_EXPERIMENT!=='1')throw new AccessError('EXPERIMENT_DISABLED',403,'实验行情默认关闭');
  if(!body||!Array.isArray(body.quotes)||body.quotes.length>100)throw invalid();
  const receiptKey='stockquote:receipt:'+await digest(JSON.stringify({body,authority:fence.authority,experimental}));
  const receipt=await bindings().db.prepare('SELECT value FROM app_state WHERE key=?').bind(receiptKey).first<{value:string}>();
  if(receipt){const committed=JSON.parse(receipt.value) as {accepted:number;ignored:number};return {accepted:committed.accepted,ignored:committed.ignored,duplicate:true};}
  if(body.revision!==plan.revision)throw new AccessError('LIST_CHANGED',409,'自选已更新');
  const observed=timestamp(body.collectedAt),allowed=new Map(plan.items.map(i=>[i.id,i])),seen=new Set<string>();
  const parsed=body.quotes.map(row=>{
    if(!row||typeof row.id!=='string'||seen.has(row.id)||!allowed.has(row.id))throw invalid();seen.add(row.id);
    const stock=findInstrument(row.id);if(!stock)throw invalid();
    if(row.demandId!==undefined&&(typeof row.demandId!=='string'||row.demandId!==allowed.get(row.id)!.demandId))throw invalid();
    return {row,stock,...normalized(stock,row,observed,experimental)};
  });
  await assertCollectorFence(fence);
  let accepted=0,ignored=0;
  for(const p of parsed){
    const db=bindings().db,k=cacheKey(p.stock.id,experimental?'tencent-experimental':source);
    let done=false;
    for(let attempt=0;attempt<6&&!done;attempt++){
      const old=await db.prepare('SELECT value FROM app_state WHERE key=?').bind(k).first<{value:string}>(),stored=old?JSON.parse(old.value) as Stored:null;
      let q=p.quote,payloadHash=p.payload?await digest(JSON.stringify(p.payload)):null,orderAt=q.sourceAt??(q.timeBasis==='received'?observed:null),revision=p.upstreamRevision;
      if(stored&&stored.quote.last!==null){
        if(!p.payload)q={...stored.quote,latestAttempt:q.latestAttempt};
        else if(stored.quote.sourceAt&&q.sourceAt&&q.sourceAt<stored.quote.sourceAt){q={...stored.quote,latestAttempt:{at:p.quote.latestAttempt!.at,status:'late',code:'LATE_RESPONSE',message:messages.LATE_RESPONSE}};ignored++;}
        else if(stored.payloadHash!==payloadHash&&revision<=stored.upstreamRevision&&((stored.quote.sourceAt&&q.sourceAt&&stored.quote.sourceAt===q.sourceAt)||!q.sourceAt)){q={...stored.quote,latestAttempt:{at:p.quote.latestAttempt!.at,status:'conflict',code:'SOURCE_CONFLICT',message:messages.SOURCE_CONFLICT}};ignored++;}
        if(q.last===stored.quote.last&&q.sourceAt===stored.quote.sourceAt&&q.latestAttempt?.status!=='ok'){payloadHash=stored.payloadHash;orderAt=stored.orderAt;revision=stored.upstreamRevision;}
      }
      if(p.payload&&q.latestAttempt?.status==='ok')q.version=payloadHash;
      if(stored?.quote.latestAttempt&&q.latestAttempt&&stored.quote.latestAttempt.at>q.latestAttempt.at)q={...q,latestAttempt:stored.quote.latestAttempt};
      const value=JSON.stringify({quote:q,payloadHash,orderAt,upstreamRevision:revision,observed} satisfies Stored),now=Date.now();
      const scope=`(${listScopeSql} OR ${demandScopeSql})`,args=[plan.revision,p.stock.id,p.row.demandId??'',p.stock.id,now,now];
      const result=old?await db.prepare(`UPDATE app_state SET value=? WHERE key=? AND value=? AND (${fence.sql}) AND ${scope}`).bind(value,k,old.value,...fence.args,...args).run():
        await db.prepare(`INSERT INTO app_state(key,value) SELECT ?,? WHERE (${fence.sql}) AND ${scope} ON CONFLICT(key) DO NOTHING`).bind(k,value,...fence.args,...args).run();
      if(result.meta.changes===1){accepted++;done=true;}else{await assertCollectorFence(fence);const scoped=await db.prepare(`SELECT 1 AS ok WHERE ${scope}`).bind(...args).first();if(!scoped)throw new AccessError('LIST_CHANGED',409,'名单或单只报价需求已失效');}
    }
    if(!done)throw new AccessError('QUOTE_CONFLICT',409,'报价正在更新，请重试');
    if(!experimental&&p.row.retryAfterScope==='source'&&p.quote.latestAttempt?.status==='rate_limited'&&p.quote.latestAttempt.retryAfter){
      await bindings().db.prepare(`INSERT INTO app_state(key,value) SELECT 'stockquote:cooldown:futu-opend',? WHERE ${fence.sql}
        ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE json_extract(app_state.value,'$.retryAfter')<json_extract(excluded.value,'$.retryAfter') AND (${fence.sql})`)
        .bind(JSON.stringify(p.quote.latestAttempt),...fence.args,...fence.args).run();
    }
  }
  // A committed retry returns its original receipt rather than turning an old
  // response into a new connection heartbeat. Receipts are bounded separately
  // from quote history and remain usable after host fencing.
  await bindings().db.prepare(`INSERT OR IGNORE INTO app_state(key,value) SELECT ?,? WHERE ${fence.sql}`).bind(receiptKey,JSON.stringify({accepted,ignored,at:Date.now()}),...fence.args).run();
  await bindings().db.prepare("DELETE FROM app_state WHERE key IN (SELECT key FROM app_state WHERE key LIKE 'stockquote:receipt:%' ORDER BY json_extract(value,'$.at') DESC,key DESC LIMIT -1 OFFSET 256)").run();
  return {accepted,ignored,duplicate:false};
}

function present(q:WatchQuote,now:number):WatchQuote{
  const attempted=Date.parse(q.latestAttempt?.at||'');
  const result={...q,evaluatedAt:new Date(now).toISOString(),expiresAt:q.latestAttempt?.status==='ok'&&Number.isFinite(attempted)?new Date(attempted+150000).toISOString():null};
  // Existing private snapshots predate attempt metadata. Preserve their former
  // twenty-minute compatibility window, while explicitly removing any claim
  // of a verified live source. This also keeps dependent reference readers safe.
  if(result.timeBasis==='historical'&&!result.latestAttempt){if(result.at&&now-Date.parse(result.at)>1200000)result.status='stale';result.message='历史快照；时效待核实';return result;}
  if(result.last!==null){
    const healthy=result.latestAttempt?.status==='ok'&&now-Date.parse(result.latestAttempt.at)<150000;
    if(!healthy){result.status='stale';result.message=result.latestAttempt?.status!=='ok'?result.latestAttempt?.message:'上次报价；采集连接待恢复';if(result.quality==='realtime')result.quality='unverified';}
    else if(result.quality==='delayed')result.status='delayed';
    else if(result.marketPhase==='closed'||result.marketPhase==='lunch'||result.marketPhase==='halted')result.status='snapshot';
    else if(result.timeBasis==='historical'&&result.at&&Date.now()-Date.parse(result.at)>1200000)result.status='stale';
    result.message??=result.marketPhase==='lunch'?'午间休市':result.marketPhase==='closed'?(result.priceKind==='close'?'最近收盘价':'已收盘；最后成交价'):result.marketPhase==='halted'?'停牌':result.quality==='unverified'?'时效待核实':undefined;
  }else result.message=result.latestAttempt?.message;
  return result;
}
export async function readQuotes(items:{id:string}[],experimental=false){
  const now=Date.now();
  if(experimental&&env.FOMO_TENCENT_EXPERIMENT!=='1')throw new AccessError('EXPERIMENT_DISABLED',403,'实验行情默认关闭');
  // An empty answer can revoke a previously displayed quote. Give it the
  // same ordering evidence as a priced answer, without refreshing its TTL.
  const blank:WatchQuote={...emptyQuote,evaluatedAt:new Date(now).toISOString(),expiresAt:null};
  const quotes=new Map(items.map(i=>[i.id,{...blank}]));if(!items.length)return quotes;
  const keys=items.flatMap(i=>[cacheKey(i.id,experimental?'tencent-experimental':source),...(!experimental?['watchquote:'+i.id]:[])]);
  const rows=await bindings().db.prepare('SELECT key,value FROM app_state WHERE key IN (SELECT value FROM json_each(?))').bind(JSON.stringify([...keys,...(!experimental?['stockquote:cooldown:futu-opend']:[])])).all<{key:string;value:string}>();
  const cooldownRow=rows.results.find(r=>r.key==='stockquote:cooldown:futu-opend'),cooldown=cooldownRow?JSON.parse(cooldownRow.value) as NonNullable<WatchQuote['latestAttempt']>:null;
  for(const item of items){
    const stock=findInstrument(item.id),row=rows.results.find(r=>r.key===cacheKey(item.id,experimental?'tencent-experimental':source));
    if(!experimental&&stock?.market==='CN'&&formallySupported(stock)&&!cnUsageConfirmed()){
      quotes.set(item.id,{...blank,status:'unavailable',availabilityCode:'LICENSE_UNCONFIRMED',message:messages.LICENSE_UNCONFIRMED,provider:source,sourceLabel:'富途 OpenD',quality:'unverified',timezone:zone(stock)});continue;
    }
    if(row){quotes.set(item.id,present((JSON.parse(row.value) as Stored).quote,now));continue;}
    const legacy=rows.results.find(r=>r.key==='watchquote:'+item.id);
    if(legacy){const old=JSON.parse(legacy.value) as WatchQuote;quotes.set(item.id,present({...old,provider:'legacy',sourceLabel:'历史快照（来源时效待核实）',sourceAt:old.at,receivedAt:null,timeBasis:'historical',quality:'unverified',marketPhase:'unknown',timezone:stock?zone(stock):undefined},now));}
    else if(stock&&!formallySupported(stock))quotes.set(item.id,{...blank,status:'unavailable',message:messages.UNSUPPORTED,provider:source,sourceLabel:'富途 OpenD',quality:'unverified',timezone:zone(stock)});
  }
  if(cooldown?.retryAfter&&Date.parse(cooldown.retryAfter)>Date.now())for(const [id,q] of quotes){if(q.availabilityCode==='LICENSE_UNCONFIRMED'||findInstrument(id)?.venue==='BJ')continue;quotes.set(id,{...q,status:q.last===null?'unavailable':'stale',quality:q.quality==='realtime'?'unverified':q.quality,latestAttempt:cooldown,message:cooldown.message});}
  return quotes;
}
