import {env,waitUntil} from 'cloudflare:workers';
import {bindings,currentSnapshot,createJob,writeAudit} from './store';
import {encryptCredential,decryptCredential,fetchFlex,FlexError} from './flex-client';
import {AccountingError,sha256} from './accounting';
import {reportThroughDate} from './report-date';
type Connection={enabled:boolean;epoch:string;queryId:string;tokenMask:string;encrypted:{iv:number[];ciphertext:number[]};updatedAt:string;expiresAt:string|null};
type SyncJob={id:string;status:string;reference:string|null;epoch:string;attempts:number;next_attempt_at:number;lease_until:number;from_date:string;to_date:string};
async function connection():Promise<Connection|null>{const r=await bindings().db.prepare("SELECT value FROM app_state WHERE key='flex_connection'").first<{value:string}>();return r?JSON.parse(r.value):null;}
export async function connectionStatus(){const c=await connection();const jobs=await bindings().db.prepare('SELECT s.id,s.status,s.stage,s.attempts,s.next_attempt_at,s.created_at,s.updated_at,s.error_code,s.error_message,s.import_job_id,j.status AS import_status,j.error_message AS import_error FROM sync_jobs s LEFT JOIN jobs j ON j.id=s.import_job_id ORDER BY s.created_at DESC LIMIT 10').all();return {configured:!!c?.enabled,encryptionReady:!!env.FLEX_ENCRYPTION_KEY,queryId:c?.queryId||null,tokenMask:c?.tokenMask||null,updatedAt:c?.updatedAt||null,expiresAt:c?.expiresAt||null,jobs:jobs.results};}
export async function saveConnection(input:{token:string;queryId:string;expiresAt?:string},actor:string){
  if(!/^\d{10,100}$/.test(input.token)||!/^\d{1,20}$/.test(input.queryId))throw new AccountingError('INVALID_CREDENTIAL','请输入有效的数字 Token 与 Query ID');
  const encrypted=await encryptCredential(input.token,env.FLEX_ENCRYPTION_KEY||'');
  const c:Connection={enabled:true,epoch:crypto.randomUUID(),queryId:input.queryId,tokenMask:`••••${input.token.slice(-4)}`,encrypted,updatedAt:new Date().toISOString(),expiresAt:input.expiresAt||null};
  await bindings().db.batch([
    bindings().db.prepare("INSERT INTO app_state(key,value) VALUES('flex_connection',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(c)),
    bindings().db.prepare("UPDATE sync_jobs SET status='cancelled',stage='凭证已更新',active_slot=NULL WHERE active_slot='active'"),
  ]);await writeAudit('connection_updated',actor,c.epoch);return {configured:true,tokenMask:c.tokenMask};
}
export async function disconnect(actor:string){const {db}=bindings();await db.batch([db.prepare("DELETE FROM app_state WHERE key='flex_connection'"),db.prepare("UPDATE sync_jobs SET status='cancelled',stage='连接已停用',active_slot=NULL WHERE active_slot='active'")]);await writeAudit('connection_revoked',actor,'flex');}
export async function startSync(actor:string){
  const c=await connection();if(!c?.enabled)throw new AccountingError('CONNECTION_REQUIRED','请先配置 Flex Token 与 Query ID');
  const active=await currentSnapshot();if(!active)throw new AccountingError('HISTORY_REQUIRED','请先导入从空仓期初开始的完整历史 XML，再接入增量同步');
  const id=crypto.randomUUID(),at=new Date().toISOString();
  const from=active.data.period[1],to=[from,reportThroughDate()].sort().at(-1)!;
  await bindings().db.prepare("INSERT OR IGNORE INTO sync_jobs(id,active_slot,status,stage,attempts,next_attempt_at,lease_until,epoch,from_date,to_date,created_at,updated_at) VALUES(?,'active','queued','等待向 IBKR 请求报表',0,0,0,?,?,?,?,?)").bind(id,c.epoch,from,to,at,at).run();
  const job=await bindings().db.prepare("SELECT id,status FROM sync_jobs WHERE active_slot='active'").first<{id:string;status:string}>();
  if(!job)throw Error('SYNC_JOB_FAILED');await writeAudit('sync_requested',actor,job.id);waitUntil(driveSync(job.id));return job;
}
export async function kickSync(){
  const job=await bindings().db.prepare("SELECT id FROM sync_jobs WHERE active_slot='active' AND next_attempt_at<=? AND lease_until<=?").bind(Date.now(),Date.now()).first<{id:string}>();
  if(job)waitUntil(driveSync(job.id));
}
export async function driveSync(id:string){
  const {db,bucket}=bindings();
  const job=await db.prepare("UPDATE sync_jobs SET lease_until=?,status='running',updated_at=? WHERE id=? AND active_slot='active' AND lease_until<=? AND next_attempt_at<=? RETURNING *").bind(Date.now()+60000,new Date().toISOString(),id,Date.now(),Date.now()).first<SyncJob>();
  if(!job)return;
  try{
    const c=await connection();if(!c?.enabled||c.epoch!==job.epoch)throw new AccountingError('CONNECTION_REVOKED','连接已变更，已停止同步');
    const token=await decryptCredential(c.encrypted,env.FLEX_ENCRYPTION_KEY||'');
    const {text,result}=await fetchFlex(token,job.reference||c.queryId,job.reference?'GetStatement':'SendRequest',job.reference?undefined:{from:job.from_date,to:job.to_date});
    const still=await connection();if(!still?.enabled||still.epoch!==job.epoch)throw new AccountingError('CONNECTION_REVOKED','连接已变更，当前报表未发布');
    if(result.kind==='reference'){
      await db.prepare("UPDATE sync_jobs SET reference=?,status='waiting',stage='IBKR 正在生成报表',attempts=0,error_code=NULL,error_message=NULL,next_attempt_at=?,lease_until=0,updated_at=? WHERE id=?").bind(result.reference,Date.now()+10000,new Date().toISOString(),id).run();
      // Finish the normal short generation path while the request is detached.
      await new Promise(resolve=>setTimeout(resolve,10100));await driveSync(id);return;
    }
    const bytes=new TextEncoder().encode(text),hash=await sha256(bytes),key=`sources/${hash}.xml`,name=`IBKR_API_${job.from_date}_${job.to_date}.xml`;
    await bucket.put(key,bytes,{httpMetadata:{contentType:'application/xml'}});
    await db.prepare('INSERT OR IGNORE INTO sources(hash,name,size,object_key,uploaded_at) VALUES(?,?,?,?,?)').bind(hash,name,bytes.length,key,new Date().toISOString()).run();
    const imported=await createJob([hash],`sync-${id}`,'ibkr_sync',job.epoch);
    await db.prepare("UPDATE sync_jobs SET status='downloaded',stage='报表已归档，进入独立对账',import_job_id=?,error_code=NULL,error_message=NULL,active_slot=NULL,lease_until=0,updated_at=? WHERE id=?").bind(imported.id,new Date().toISOString(),id).run();
  }catch(e){
    const err=e instanceof AccountingError?e:new FlexError('SYNC_FAILED','同步暂时失败，可稍后重试',true),retry=e instanceof FlexError&&e.retryable&&job.attempts<9;
    const next=Date.now()+Math.min(60000,(job.attempts+1)*10000)+Math.floor(Math.random()*1500);
    await db.prepare('UPDATE sync_jobs SET status=?,stage=?,error_code=?,error_message=?,attempts=attempts+1,next_attempt_at=?,lease_until=0,active_slot=?,updated_at=? WHERE id=?').bind(retry?'waiting':'needs_attention',retry?'等待 IBKR 报表 / 网络重试':'同步需要处理',err.code,err.message,next,retry?'active':null,new Date().toISOString(),id).run();
  }
}
