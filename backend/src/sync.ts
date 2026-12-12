import {env, waitUntil} from 'cloudflare:workers';
import {bindings} from './storage/bindings';
import {currentHeader} from './storage/snapshots';
import {prepareImportJob, runJob, kickImports} from './store';
import {writeAudit} from './storage/audit';
import {encryptCredential, decryptCredential, fetchFlex, FlexError} from './flex-client';
import {AccountingError} from './accounting';
import {sha256} from './storage/hash';
import {reportThroughDate} from './report-date';
import {reserveFlexRequest} from './flex-pacing';

type Connection = {enabled:boolean; epoch:string; queryId:string; tokenMask:string; encrypted:{iv:number[];ciphertext:number[]}; updatedAt:string; expiresAt:string|null};
type SyncJob = {id:string; status:string; reference:string|null; epoch:string; attempts:number; next_attempt_at:number; lease_until:number; lease_token:string; from_date:string; to_date:string};
export const REPORT_RECHECK_MS = 5 * 60 * 1000;
export const REPORT_WAIT_ERRORS = new Set(['IBKR_1003', 'IBKR_1019']);
const connectionEnabled = "EXISTS (SELECT 1 FROM app_state c WHERE c.key='flex_connection' AND json_extract(c.value,'$.enabled')=1 AND json_extract(c.value,'$.epoch')=sync_jobs.epoch)";
async function connection():Promise<Connection|null> {
  const row=await bindings().db.prepare("SELECT value FROM app_state WHERE key='flex_connection'").first<{value:string}>();
  return row ? JSON.parse(row.value) : null;
}
export async function connectionStatus() {
  const c=await connection();
  const jobs=await bindings().db.prepare('SELECT s.id,s.status,s.stage,s.attempts,s.next_attempt_at,s.created_at,s.updated_at,s.error_code,s.error_message,s.import_job_id,j.status AS import_status,j.error_message AS import_error FROM sync_jobs s LEFT JOIN jobs j ON j.id=s.import_job_id ORDER BY s.created_at DESC LIMIT 10').all();
  return {configured:!!c?.enabled,encryptionReady:!!env.FLEX_ENCRYPTION_KEY,queryId:c?.queryId||null,tokenMask:c?.tokenMask||null,updatedAt:c?.updatedAt||null,expiresAt:c?.expiresAt||null,jobs:jobs.results};
}
const cancelActive = "UPDATE sync_jobs SET status='cancelled',stage=?,active_slot=NULL,lease_until=0,lease_token=NULL WHERE active_slot='active'";
export async function saveConnection(input:{token:string;queryId:string;expiresAt?:string},actor:string) {
  if(!/^\d{10,100}$/.test(input.token)||!/^\d{1,20}$/.test(input.queryId)) throw new AccountingError('INVALID_CREDENTIAL','请输入有效的数字 Token 与 Query ID');
  const encrypted=await encryptCredential(input.token,env.FLEX_ENCRYPTION_KEY||'');
  const c:Connection={enabled:true,epoch:crypto.randomUUID(),queryId:input.queryId,tokenMask:`••••${input.token.slice(-4)}`,encrypted,updatedAt:new Date().toISOString(),expiresAt:input.expiresAt||null};
  const {db}=bindings();
  await db.batch([
    db.prepare("INSERT INTO app_state(key,value) VALUES('reports:source-scope',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify({queryId:c.queryId})),
    db.prepare("INSERT INTO app_state(key,value) VALUES('flex_connection',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(c)),
    db.prepare(cancelActive).bind('凭证已更新'),
  ]);
  await writeAudit('connection_updated',actor,c.epoch);
  return {configured:true,tokenMask:c.tokenMask};
}
export async function disconnect(actor:string) {
  const {db}=bindings();
  await db.batch([
    db.prepare("INSERT INTO app_state(key,value) SELECT 'reports:source-scope',json_object('queryId',json_extract(value,'$.queryId')) FROM app_state WHERE key='flex_connection' ON CONFLICT(key) DO UPDATE SET value=excluded.value"),
    db.prepare("DELETE FROM app_state WHERE key='flex_connection'"), db.prepare(cancelActive).bind('连接已停用'),
  ]);
  await writeAudit('connection_revoked',actor,'flex');
}
async function cancelRevoked() {
  await bindings().db.prepare(`${cancelActive} AND NOT (${connectionEnabled})`).bind('连接已变更').run();
}
export async function recoverSyncImports() {
  await kickImports();
}
export async function startSync(actor:string,background=true) {
  await cancelRevoked();
  const c=await connection();
  if(!c?.enabled) throw new AccountingError('CONNECTION_REQUIRED','请先配置 Flex Token 与 Query ID');
  const active=await currentHeader();
  if(!active) throw new AccountingError('HISTORY_REQUIRED','请先导入从空仓期初开始的完整历史 XML，再接入增量同步');
  const id=crypto.randomUUID(), at=new Date().toISOString();
  const from=active.as_of,to=[from,reportThroughDate()].sort().at(-1)!;
  const {db}=bindings();
  await db.prepare(`INSERT OR IGNORE INTO sync_jobs(id,active_slot,status,stage,attempts,next_attempt_at,lease_until,epoch,from_date,to_date,created_at,updated_at)
    SELECT ?,'active','queued','等待向 IBKR 请求报表',0,0,0,?,?,?,?,?
    WHERE EXISTS(SELECT 1 FROM app_state WHERE key='flex_connection' AND json_extract(value,'$.enabled')=1 AND json_extract(value,'$.epoch')=?)`)
    .bind(id,c.epoch,from,to,at,at,c.epoch).run();
  const job=await db.prepare(`SELECT id,status FROM sync_jobs WHERE active_slot='active' AND ${connectionEnabled}`).first<{id:string;status:string}>();
  if(!job) throw new AccountingError('CONNECTION_REVOKED','连接已变更，请重新同步');
  await writeAudit('sync_requested',actor,job.id);
  if(background) waitUntil(driveSync(job.id));
  return job;
}
export async function kickSync() {
  await cancelRevoked();
  await recoverSyncImports();
  const job=await bindings().db.prepare("SELECT id FROM sync_jobs WHERE active_slot='active' AND next_attempt_at<=? AND lease_until<=?").bind(Date.now(),Date.now()).first<{id:string}>();
  if(job) waitUntil(driveSync(job.id));
}
export async function driveSync(id:string) {
  await cancelRevoked();
  const {db,bucket}=bindings(), claim=crypto.randomUUID();
  const job=await db.prepare(`UPDATE sync_jobs SET lease_until=?,lease_token=?,status='running',updated_at=?
    WHERE id=? AND active_slot='active' AND status IN ('queued','waiting','running') AND lease_until<=? AND next_attempt_at<=? AND ${connectionEnabled} RETURNING *`)
    .bind(Date.now()+60000,claim,new Date().toISOString(),id,Date.now(),Date.now()).first<SyncJob>();
  if(!job) return;
  const held=`id=? AND active_slot='active' AND status='running' AND lease_token=? AND lease_until>unixepoch('subsec')*1000 AND ${connectionEnabled}`;
  try {
    const c=await connection();
    if(!c?.enabled||c.epoch!==job.epoch) return;
    const token=await decryptCredential(c.encrypted,env.FLEX_ENCRYPTION_KEY||'');
    await reserveFlexRequest();
    const {text,result}=await fetchFlex(token,job.reference||c.queryId,job.reference?'GetStatement':'SendRequest',job.reference?undefined:{from:job.from_date,to:job.to_date});
    if(result.kind==='reference') {
      const saved=await db.prepare(`UPDATE sync_jobs SET reference=?,status='waiting',stage='IBKR 正在生成报表',attempts=0,error_code=NULL,error_message=NULL,next_attempt_at=?,lease_until=0,lease_token=NULL,updated_at=? WHERE ${held}`)
        .bind(result.reference,Date.now()+10000,new Date().toISOString(),id,claim).run();
      if(saved.meta.changes) {await new Promise(resolve=>setTimeout(resolve,10100)); await driveSync(id);}
      return;
    }
    const bytes=new TextEncoder().encode(text),hash=await sha256(bytes),key=`sources/${hash}.xml`,name=`IBKR_API_${job.from_date}_${job.to_date}.xml`;
    if(!await db.prepare(`SELECT id FROM sync_jobs WHERE ${held}`).bind(id,claim).first()) return;
    await bucket.put(key,bytes,{httpMetadata:{contentType:'application/xml'}});
    const importId=crypto.randomUUID(), hashes=JSON.stringify([hash]), requestKey=`sync-${id}`, at=new Date().toISOString();
    // Admit once at the start of the transaction. The retained claim identifies
    // that admission for every later statement, even at the lease boundary.
    const admitted="EXISTS(SELECT 1 FROM sync_jobs WHERE id=? AND status='downloaded' AND lease_token=?)";
    const [linked]=await db.batch([
      db.prepare(`UPDATE sync_jobs SET status='downloaded',stage='报表已归档，进入独立对账',import_job_id=(SELECT id FROM jobs WHERE idempotency_key=?),error_code=NULL,error_message=NULL,active_slot=NULL,lease_until=0,updated_at=?
        WHERE ${held} AND NOT EXISTS(SELECT 1 FROM jobs WHERE idempotency_key=? AND (source_hashes<>? OR connection_epoch IS NOT ?))`)
        .bind(requestKey,at,id,claim,requestKey,hashes,job.epoch),
      db.prepare(`INSERT OR IGNORE INTO sources(hash,name,size,object_key,uploaded_at) SELECT ?,?,?,?,? WHERE ${admitted}`).bind(hash,name,bytes.length,key,at,id,claim),
      prepareImportJob(importId,[hash],requestKey,job.epoch,admitted,[id,claim]),
      db.prepare(`INSERT INTO audit(id,action,actor,object_id,at) SELECT ?,'import_requested','ibkr_sync',id,? FROM jobs WHERE id=? AND ${admitted}`).bind(crypto.randomUUID(),at,importId,id,claim),
      db.prepare(`UPDATE sync_jobs SET import_job_id=(SELECT id FROM jobs WHERE idempotency_key=?),lease_token=NULL WHERE id=? AND status='downloaded' AND lease_token=?`)
        .bind(requestKey,id,claim),
    ]);
    if(!linked.meta.changes) {
      // A stale worker ends silently. A live conflicting idempotency record is actionable.
      if(await db.prepare(`SELECT id FROM sync_jobs WHERE ${held}`).bind(id,claim).first()) throw new AccountingError('IDEMPOTENCY_CONFLICT','同步任务的来源不一致');
      return;
    }
    const imported=await db.prepare('SELECT id FROM jobs WHERE idempotency_key=?').bind(requestKey).first<{id:string}>();
    waitUntil(runJob(imported!.id));
  } catch(error) {
    const err=error instanceof AccountingError?error:new FlexError('SYNC_FAILED','同步暂时失败，可稍后重试',true);
    const retry=err instanceof FlexError && err.retryable && (err.code==='FLEX_PACING'||job.attempts<9);
    const interval=REPORT_WAIT_ERRORS.has(err.code)?REPORT_RECHECK_MS:Math.min(60000,(job.attempts+1)*10000);
    const next=Date.now()+interval+Math.floor(Math.random()*1500);
    await db.prepare(`UPDATE sync_jobs SET status=?,stage=?,error_code=?,error_message=?,attempts=attempts+?,next_attempt_at=?,lease_until=0,lease_token=NULL,active_slot=?,updated_at=? WHERE ${held}`)
      .bind(retry?'waiting':'needs_attention',retry?'等待 IBKR 报表 / 网络重试':'同步需要处理',err.code,err.message,err.code==='FLEX_PACING'?0:1,next,retry?'active':null,new Date().toISOString(),id,claim).run();
  }
}
