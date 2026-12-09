import { env, waitUntil } from 'cloudflare:workers';
import {createViews} from './ledger-views';
import {buildSourceArchive, ArchivePending, type ArchiveBase} from './source-archive';
import { replayStatements, AccountingError, VERSION, type Snapshot } from './accounting';

export function bindings() {
  const db=env.DB, bucket=env.BUCKET;
  if(!db||!bucket) throw new Error('STORAGE_UNAVAILABLE');
  return {db,bucket};
}
export type SnapshotHeader = {id:string; object_key:string; as_of:string; period_start:string|null; source_hashes:string;archive_key:string|null;archive_hash:string|null;view_key:string|null;view_hash:string|null};
export async function currentHeader():Promise<SnapshotHeader|null> {
  const row=await bindings().db.prepare("SELECT s.*,a.value AS active_id FROM app_state a LEFT JOIN snapshots s ON s.id=a.value WHERE a.key='active_snapshot'").first<SnapshotHeader & {active_id:string}>();
  if(row && !row.id) throw Error('SNAPSHOT_MANIFEST_MISSING');
  return row;
}
export async function currentSnapshot(id?:string): Promise<{id:string;data:Snapshot}|null> {
  const {db,bucket}=bindings();
  const meta=id ? await db.prepare('SELECT * FROM snapshots WHERE id=?').bind(id).first<SnapshotHeader>() : await currentHeader();
  if(!meta) return null;
  const object=await bucket.get(meta.object_key);if(!object) throw new Error('SNAPSHOT_OBJECT_MISSING');
  return {id:meta.id,data:await object.json<Snapshot>()};
}
export async function writeAudit(action:string, actor:string, objectId:string) {
  const {db}=bindings();
  await db.prepare('INSERT INTO audit(id,action,actor,object_id,at) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(),action,actor,objectId,new Date().toISOString()).run();
}
export function prepareImportJob(id:string, hashes:string[], key:string, epoch:string|null, condition='1', values: (string|number|null)[] = []) {
  const now=new Date().toISOString();
  return bindings().db.prepare(`INSERT OR IGNORE INTO jobs(id,idempotency_key,status,stage,source_hashes,created_at,updated_at,connection_epoch)
    SELECT ?,?,'queued','等待处理',?,?,?,? WHERE ${condition}`)
    .bind(id,key,JSON.stringify(hashes),now,now,epoch,...values);
}
export async function createJob(hashes:string[],key:string,actor:string,connectionEpoch:string|null=null) {
  const {db}=bindings(), id=crypto.randomUUID(), now=new Date().toISOString();
  await prepareImportJob(id,hashes,key,connectionEpoch).run();
  const job=await db.prepare('SELECT * FROM jobs WHERE idempotency_key=?').bind(key).first<{id:string;status:string;source_hashes:string}>();
  if(!job) throw new Error('JOB_CREATE_FAILED');
  if(job.source_hashes!==JSON.stringify(hashes)) throw new AccountingError('IDEMPOTENCY_CONFLICT','同一个请求标识对应了不同文件');
  await writeAudit('import_requested',actor,job.id);
  if(job.status==='queued') waitUntil(runJob(job.id));
  return job;
}
export async function kickImports() {
  const job=await bindings().db.prepare(`SELECT id FROM jobs
    WHERE status IN ('queued','running')
    AND NOT EXISTS(SELECT 1 FROM app_state WHERE key='import_lease'
      AND json_extract(value,'$.until')>?)
    ORDER BY created_at,id LIMIT 1`).bind(Date.now()).first<{id:string}>();
  if(job) waitUntil(runJob(job.id));
}
export async function runJob(id:string) {
  const {db,bucket}=bindings(), now=new Date().toISOString();
  const claim = crypto.randomUUID();
  let until = Date.now() + 120000;
  let resumeArchive = false;
  const owned = "EXISTS (SELECT 1 FROM app_state WHERE key='import_lease' AND json_extract(value,'$.claim')=?)";
  const validLease = "EXISTS (SELECT 1 FROM app_state WHERE key='import_lease' AND json_extract(value,'$.claim')=? AND json_extract(value,'$.until') > unixepoch('subsec')*1000)";
  const validConnection = `(? IS NULL OR EXISTS (SELECT 1 FROM app_state WHERE key='flex_connection'
    AND json_extract(value,'$.enabled')=1 AND json_extract(value,'$.epoch')=?))`;
  const lease=await db.prepare("INSERT INTO app_state(key,value) VALUES('import_lease',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(json_extract(app_state.value,'$.until') AS INTEGER) <= ? RETURNING value").bind(JSON.stringify({id,claim,until}),Date.now()).first();
  if(!lease) return;
  async function renewLease() {
    if (until - Date.now() > 60000) return;
    until = Date.now() + 120000;
    const renewed = await db.prepare(`UPDATE app_state SET value=json_set(value,'$.until',?) WHERE key='import_lease' AND ${validLease}`).bind(until,claim).run();
    if (!renewed.meta.changes) throw Error('IMPORT_LEASE_EXPIRED');
  }
  try {
    const job=await db.prepare('SELECT source_hashes,status,connection_epoch FROM jobs WHERE id=?').bind(id).first<{source_hashes:string;status:string;connection_epoch:string|null}>();
    if(!job || job.status==='published' || job.status==='quarantined') return;
    await db.prepare(`UPDATE jobs SET status='running',stage='读取并校验原始报表',updated_at=? WHERE id=? AND ${validLease}`).bind(now,id,claim).run();
    const active=await db.prepare("SELECT s.id,s.source_hashes,s.archive_key,s.archive_hash FROM snapshots s JOIN app_state a ON a.value=s.id WHERE a.key='active_snapshot'").first<ArchiveBase>();
    const baseKey='import:base:'+id;
    await db.prepare('INSERT OR IGNORE INTO app_state(key,value) VALUES(?,?)').bind(baseKey,JSON.stringify(active?.id??null)).run();
    const base=await db.prepare('SELECT value FROM app_state WHERE key=?').bind(baseKey).first<{value:string}>();
    if(JSON.parse(base!.value)!==(active?.id??null)) throw new AccountingError('SNAPSHOT_CHANGED','分批核算期间活动快照已变更，请确认当前账本后重新导入');
    const archive=await buildSourceArchive(active,JSON.parse(job.source_hashes),renewLease);
    const hashes=archive.manifest.sources.map(source=>source.hash);
    await renewLease();
    await db.prepare(`UPDATE jobs SET stage='重放 FIFO 账本并独立对账',updated_at=? WHERE id=? AND ${validLease}`).bind(new Date().toISOString(),id,claim).run();
    const snapshot=replayStatements(archive.statements,archive.manifest.sources), snapshotId=crypto.randomUUID();
    const objectKey=`snapshots/${snapshotId}.json`;
    await bucket.put(objectKey,JSON.stringify(snapshot),{httpMetadata:{contentType:'application/json'}});
    if(snapshot.status!=='passed') {
      await db.prepare(`UPDATE jobs SET status='quarantined',stage='对账未通过，保留原快照',error_code='RECONCILIATION_FAILED',error_message=?,snapshot_id=?,updated_at=? WHERE id=? AND ${owned}`).bind(`${snapshot.differences.length} 项差异；首项 ${snapshot.differences[0]?.kind||''}`,snapshotId,new Date().toISOString(),id,claim).run();
      return;
    }
    const views=await createViews(snapshotId,snapshot,archive.statements,renewLease);
    await renewLease();
    const at=new Date().toISOString();
    // In one D1 transaction, admit the unique candidate and publish only that manifest.
    const [manifest] = await db.batch([
      db.prepare(`INSERT INTO snapshots(id,object_key,as_of,version,created_at,source_hashes,archive_key,archive_hash,view_key,view_hash,period_start)
        SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ${validLease}
        AND (SELECT value FROM app_state WHERE key='active_snapshot') IS ?
        AND ${validConnection}`)
        .bind(snapshotId,objectKey,snapshot.period[1],VERSION,at,JSON.stringify(hashes),archive.ref.key,archive.ref.hash,views.ref.key,views.ref.hash,snapshot.period[0],claim,active?.id ?? null,job.connection_epoch,job.connection_epoch),
      db.prepare(`INSERT INTO app_state(key,value) SELECT 'active_snapshot',id FROM snapshots WHERE id=?
        ON CONFLICT(key) DO UPDATE SET value=excluded.value`).bind(snapshotId),
      db.prepare(`UPDATE jobs SET status='published',stage='已发布核验快照',snapshot_id=?,updated_at=?,error_code=NULL,error_message=NULL
        WHERE id=? AND EXISTS (SELECT 1 FROM snapshots WHERE id=?)`).bind(snapshotId,at,id,snapshotId),
      db.prepare(`INSERT INTO audit(id,action,actor,object_id,at)
        SELECT ?,'snapshot_published','import_worker',id,? FROM snapshots WHERE id=?`).bind(crypto.randomUUID(),at,snapshotId),
    ]);
    if (!manifest.meta.changes) {
      await bucket.delete(objectKey);
      const state = await db.prepare(`SELECT ${validLease} AS held, ${validConnection} AS connected`)
        .bind(claim,job.connection_epoch,job.connection_epoch).first<{held:number;connected:number}>();
      if (!state?.held) throw Error('IMPORT_LEASE_EXPIRED');
      if (!state.connected) throw new AccountingError('CONNECTION_REVOKED','连接已停用或更新，本批次未发布');
      throw new AccountingError('SNAPSHOT_CHANGED','核算期间活动快照已变更，请确认当前账本后重新导入');
    }
  } catch(error) {
    if(error instanceof ArchivePending) {
      resumeArchive = true;
      await db.prepare(`UPDATE jobs SET status='queued',stage='分批归档历史来源',updated_at=? WHERE id=? AND ${owned}`).bind(new Date().toISOString(),id,claim).run();
      return;
    }
    const e=error instanceof AccountingError?error:new AccountingError('PROCESSING_FAILED','处理失败，可重试或检查配置；上次有效数据继续可用');
    await db.prepare(`UPDATE jobs SET status=?,stage=?,error_code=?,error_message=?,updated_at=? WHERE id=? AND status NOT IN ('published','quarantined') AND ${owned}`).bind(error instanceof AccountingError?'quarantined':'failed','导入未发布',e.code,e.message,new Date().toISOString(),id,claim).run();
  } finally {
    await db.prepare("DELETE FROM app_state WHERE key='import_lease' AND json_extract(value,'$.claim')=?").bind(claim).run();
    const next=await db.prepare("SELECT id FROM jobs WHERE status='queued' AND id<>? ORDER BY created_at ASC LIMIT 1").bind(id).first<{id:string}>();
    if(resumeArchive) waitUntil(runJob(id));
    else if(next)waitUntil(runJob(next.id));
  }
}
