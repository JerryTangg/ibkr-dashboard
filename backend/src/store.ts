import { env, waitUntil } from 'cloudflare:workers';
import { parseSource, replay, AccountingError, VERSION, type Snapshot, type Source } from './accounting';

export function bindings() {
  const db=env.DB, bucket=env.BUCKET;
  if(!db||!bucket) throw new Error('STORAGE_UNAVAILABLE');
  return {db,bucket};
}
export async function currentSnapshot(): Promise<{id:string;data:Snapshot}|null> {
  const {db,bucket}=bindings();
  const active=await db.prepare("SELECT value FROM app_state WHERE key='active_snapshot'").first<{value:string}>();
  if(!active) return null;
  const meta=await db.prepare('SELECT object_key FROM snapshots WHERE id=?').bind(active.value).first<{object_key:string}>();
  if(!meta) throw new Error('SNAPSHOT_MANIFEST_MISSING');
  const object=await bucket.get(meta.object_key);if(!object) throw new Error('SNAPSHOT_OBJECT_MISSING');
  return {id:active.value,data:await object.json<Snapshot>()};
}
export async function writeAudit(action:string, actor:string, objectId:string) {
  const {db}=bindings();
  await db.prepare('INSERT INTO audit(id,action,actor,object_id,at) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(),action,actor,objectId,new Date().toISOString()).run();
}
export async function createJob(hashes:string[],key:string,actor:string,connectionEpoch:string|null=null) {
  const {db}=bindings(), id=crypto.randomUUID(), now=new Date().toISOString();
  await db.prepare('INSERT OR IGNORE INTO jobs(id,idempotency_key,status,stage,source_hashes,created_at,updated_at,connection_epoch) VALUES(?,?,?,?,?,?,?,?)').bind(id,key,'queued','等待处理',JSON.stringify(hashes),now,now,connectionEpoch).run();
  const job=await db.prepare('SELECT * FROM jobs WHERE idempotency_key=?').bind(key).first<{id:string;status:string;source_hashes:string}>();
  if(!job) throw new Error('JOB_CREATE_FAILED');
  if(job.source_hashes!==JSON.stringify(hashes)) throw new AccountingError('IDEMPOTENCY_CONFLICT','同一个请求标识对应了不同文件');
  await writeAudit('import_requested',actor,job.id);
  if(job.status==='queued') waitUntil(runJob(job.id));
  return job;
}
export async function runJob(id:string) {
  const {db,bucket}=bindings(), now=new Date().toISOString();
  // Persistent lease: crashed jobs can be resumed after two minutes.
  const lease=await db.prepare("INSERT INTO app_state(key,value) VALUES('import_lease',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(json_extract(app_state.value,'$.until') AS INTEGER) < ? RETURNING value").bind(JSON.stringify({id,until:Date.now()+120000}),Date.now()).first();
  if(!lease) return;
  try {
    const job=await db.prepare('SELECT source_hashes,status,connection_epoch FROM jobs WHERE id=?').bind(id).first<{source_hashes:string;status:string;connection_epoch:string|null}>();
    if(!job || job.status==='published' || job.status==='quarantined') return;
    await db.prepare("UPDATE jobs SET status='running',stage='读取并校验原始报表',updated_at=? WHERE id=?").bind(now,id).run();
    const active=await currentSnapshot();
    const hashes=[...new Set([...(active?.data.sources.map(s=>s.hash)||[]),...JSON.parse(job.source_hashes) as string[]])];
    if(hashes.length>30) throw new AccountingError('TOO_MANY_SOURCES','当前最多归档 30 份来源，需压缩历史批次后继续');
    const sources:Source[]=[];
    for(const hash of hashes) {
      const meta=await db.prepare('SELECT * FROM sources WHERE hash=?').bind(hash).first<{name:string;object_key:string}>();
      if(!meta) throw new AccountingError('MISSING_SOURCE','未找到原始文件');
      const object=await bucket.get(meta.object_key);if(!object) throw new AccountingError('MISSING_SOURCE','原始文件不可读取');
      const source=await parseSource(new Uint8Array(await object.arrayBuffer()),meta.name);
      if(source.hash!==hash) throw new AccountingError('SOURCE_HASH_MISMATCH','原始文件哈希校验失败');
      sources.push(source);
    }
    await db.prepare("UPDATE jobs SET stage='重放 FIFO 账本并独立对账',updated_at=? WHERE id=?").bind(new Date().toISOString(),id).run();
    const snapshot=replay(sources), snapshotId=crypto.randomUUID();
    const objectKey=`snapshots/${snapshotId}.json`;
    await bucket.put(objectKey,JSON.stringify(snapshot),{httpMetadata:{contentType:'application/json'}});
    if(snapshot.status!=='passed') {
      await db.prepare("UPDATE jobs SET status='quarantined',stage='对账未通过，保留原快照',error_code='RECONCILIATION_FAILED',error_message=?,snapshot_id=?,updated_at=? WHERE id=?").bind(`${snapshot.differences.length} 项差异；首项 ${snapshot.differences[0]?.kind||''}`,snapshotId,new Date().toISOString(),id).run();
      return;
    }
    const at=new Date().toISOString();
    if(job.connection_epoch){
      const config=await db.prepare("SELECT value FROM app_state WHERE key='flex_connection'").first<{value:string}>();
      const connection=config?JSON.parse(config.value):null;
      if(!connection?.enabled||connection.epoch!==job.connection_epoch)throw new AccountingError('CONNECTION_REVOKED','连接已停用或更新，本批次未发布');
    }
    // D1 batch commits the complete manifest and active pointer atomically.
    await db.batch([
      db.prepare('INSERT INTO snapshots(id,object_key,as_of,version,created_at,source_hashes) VALUES(?,?,?,?,?,?)').bind(snapshotId,objectKey,snapshot.period[1],VERSION,at,JSON.stringify(hashes)),
      db.prepare("INSERT INTO app_state(key,value) VALUES('active_snapshot',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(snapshotId),
      db.prepare("UPDATE jobs SET status='published',stage='已发布核验快照',snapshot_id=?,updated_at=?,error_code=NULL,error_message=NULL WHERE id=?").bind(snapshotId,at,id),
      db.prepare('INSERT INTO audit(id,action,actor,object_id,at) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(),'snapshot_published','import_worker',snapshotId,at),
    ]);
  } catch(error) {
    const e=error instanceof AccountingError?error:new AccountingError('PROCESSING_FAILED','处理失败，可重试或检查配置；上次有效数据继续可用');
    await db.prepare('UPDATE jobs SET status=?,stage=?,error_code=?,error_message=?,updated_at=? WHERE id=?').bind(error instanceof AccountingError?'quarantined':'failed','导入未发布',e.code,e.message,new Date().toISOString(),id).run();
  } finally {
    await db.prepare("DELETE FROM app_state WHERE key='import_lease' AND json_extract(value,'$.id')=?").bind(id).run();
    const next=await db.prepare("SELECT id FROM jobs WHERE status='queued' AND id<>? ORDER BY created_at ASC LIMIT 1").bind(id).first<{id:string}>();
    if(next)waitUntil(runJob(next.id));
  }
}
