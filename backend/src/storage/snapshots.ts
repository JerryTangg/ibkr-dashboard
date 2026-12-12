import {bindings} from './bindings';
import type {Snapshot} from '../accounting';
import {sha256} from './hash';
import {AccountingError} from '../accounting-error';

export type SnapshotHeader = {id:string; object_key:string; as_of:string; period_start:string|null; source_hashes:string;archive_key:string|null;archive_hash:string|null;view_key:string|null;view_hash:string|null; object_hash?:string|null};
export async function activeState() {
  return (await bindings().db.prepare("SELECT (SELECT value FROM app_state WHERE key='active_snapshot') AS id,COALESCE((SELECT CAST(value AS INTEGER) FROM app_state WHERE key='active_snapshot_revision'),0) AS revision").first<{id:string|null;revision:number}>())!;
}
export async function activeRevision() {
  return Number(await bindings().db.prepare("SELECT value FROM app_state WHERE key='active_snapshot_revision'").first<string>('value') || 0);
}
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
  const bytes=new Uint8Array(await object.arrayBuffer());
  if(meta.object_hash&&await sha256(bytes)!==meta.object_hash)throw new AccountingError('SNAPSHOT_HASH','快照内容摘要不一致');
  return {id:meta.id,data:JSON.parse(new TextDecoder().decode(bytes)) as Snapshot};
}
