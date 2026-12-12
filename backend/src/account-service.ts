import {waitUntil} from 'cloudflare:workers';
import {bindings} from './storage/bindings';
import {sha256} from './storage/hash';
import {writeAudit} from './storage/audit';
import {kickImports,runJob} from './store';
import {optionsConfigurationKey} from './ledger-views';

export async function persistSource(name:string,bytes:Uint8Array,actor:string) {
  const {db,bucket}=bindings(),hash=await sha256(bytes);
  const existing=await db.prepare('SELECT hash FROM sources WHERE hash=?').bind(hash).first();
  if(!existing) {
    const key=`sources/${hash}.xml`;
    await bucket.put(key,bytes,{httpMetadata:{contentType:'application/xml'}});
    await db.prepare('INSERT OR IGNORE INTO sources(hash,name,size,object_key,uploaded_at) VALUES(?,?,?,?,?)').bind(hash,name,bytes.length,key,new Date().toISOString()).run();
    await writeAudit('source_uploaded',actor,hash);
  }
  return {hash,name,duplicate:!!existing};
}
export async function accountStatus(importView:boolean) {
  const {db}=bindings();
  if(importView) {
    await kickImports();
    const state=await db.prepare(`SELECT (SELECT value FROM app_state WHERE key='active_snapshot') AS activeSnapshotId,(SELECT as_of FROM snapshots WHERE id=(SELECT value FROM app_state WHERE key='active_snapshot')) AS asOf,EXISTS(SELECT 1 FROM jobs WHERE status IN ('queued','running')) AS pending`).first<{activeSnapshotId:string|null;asOf:string|null;pending:number}>();
    return {activeSnapshotId:state!.activeSnapshotId,asOf:state!.asOf,optionsConfiguration:await optionsConfigurationKey(),pending:!!state!.pending};
  }
  const [jobs,sources,snapshots]=await Promise.all([
    db.prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT 20').all(),
    db.prepare('SELECT hash,name,size,uploaded_at FROM sources ORDER BY uploaded_at DESC LIMIT 50').all(),
    db.prepare('SELECT id,as_of,version,created_at FROM snapshots ORDER BY created_at DESC LIMIT 20').all(),
  ]);
  return {jobs:jobs.results,sources:sources.results,snapshots:snapshots.results};
}
export async function sourcesExist(hashes:string[]) {
  for(const hash of hashes)if(!await bindings().db.prepare('SELECT hash FROM sources WHERE hash=?').bind(hash).first())return false;
  return true;
}
export async function resumeImport(id:string) {
  const job=await bindings().db.prepare('SELECT status,updated_at FROM jobs WHERE id=?').bind(id).first<{status:string;updated_at:string}>();
  if(!job)return {body:{error:'JOB_NOT_FOUND'},status:404};
  if(['published','quarantined'].includes(job.status))return {body:{error:'JOB_TERMINAL'},status:409};
  if(job.status==='running'&&Date.now()-Date.parse(job.updated_at)<120000)return {body:{error:'JOB_STILL_RUNNING'},status:409};
  waitUntil(runJob(id));return {body:{id,status:'queued'},status:202};
}
export async function sourceDownload(hash:string,actor:string) {
  const {db,bucket}=bindings(),row=await db.prepare('SELECT object_key FROM sources WHERE hash=?').bind(hash).first<{object_key:string}>();
  const object=row?await bucket.get(row.object_key):null;
  if(object)await writeAudit('source_downloaded',actor,hash);
  return object;
}
export async function seedJobStatus(id:string|null) {
  return bindings().db.prepare('SELECT id,status,stage,error_code FROM jobs WHERE id=?').bind(id).first();
}
