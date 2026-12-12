import {AccountingError, replayStatements, type Snapshot} from './accounting';
import {sha256} from './storage/hash';
import {bindings} from './storage/bindings';
import {activeState, type SnapshotHeader} from './storage/snapshots';
import {buildSourceArchive, ArchivePending} from './source-archive';
import {canonical} from './storage/objects';
import {createViews, verifyViews, ViewError} from './ledger-views';

export async function prepareRollback(input: {snapshotId: string; expectedActiveSnapshotId?: string}) {
  const {db, bucket} = bindings();
  if (!input || typeof input.snapshotId !== 'string') throw new ViewError('INVALID_SNAPSHOT', 400, '缺少快照标识');
  const start = await activeState(), revision = start.revision;
  if (input.expectedActiveSnapshotId !== undefined && input.expectedActiveSnapshotId !== start.id) throw new ViewError('SNAPSHOT_CHANGED', 409, '活动快照已变更，请重新选择');
  const head = await db.prepare('SELECT * FROM snapshots WHERE id=?').bind(input.snapshotId).first<SnapshotHeader & {version:string}>();
  if (!head) throw new ViewError('SNAPSHOT_NOT_FOUND', 404, '未找到目标快照');
  const object = await bucket.get(head.object_key);
  if (!object) throw new ViewError('SNAPSHOT_INTEGRITY', 422, '目标完整快照不可读，未切换');
  const text = await object.text(), hash = await sha256(new TextEncoder().encode(text));
  if (head.object_hash && hash !== head.object_hash) throw new ViewError('SNAPSHOT_INTEGRITY', 422, '目标快照摘要不一致，未切换');
  let snapshot: Snapshot;
  try {snapshot = JSON.parse(text);} catch {throw new ViewError('SNAPSHOT_INTEGRITY', 422, '目标快照损坏，未切换');}
  if(!snapshot||!Array.isArray(snapshot.sources)||!Array.isArray(snapshot.period)||snapshot.period.length!==2||!Array.isArray(snapshot.days)||!snapshot.days.length||!['trades','cashEvents','options','assignments','events'].every(key=>Array.isArray(snapshot[key as keyof Snapshot])))throw new ViewError('SNAPSHOT_INTEGRITY',422,'目标快照结构不完整，未切换');
  if (snapshot.status !== 'passed' || snapshot.version !== head.version || snapshot.period[1] !== head.as_of || JSON.stringify(snapshot.sources.map(s => s.hash)) !== head.source_hashes) throw new ViewError('SNAPSHOT_INTEGRITY', 422, '目标快照身份不一致，未切换');
  let archive;
  try {archive = await buildSourceArchive(head, []);} catch (e) {
    if (e instanceof ArchivePending) throw new ViewError('ROLLBACK_BUDGET', 503, '来源正在分批准备，请重试；活动快照未切换');
    throw e;
  }
  // A legacy snapshot without a registered digest must reproduce its payload
  // from checked source evidence under compatible accounting semantics.
  if (!head.object_hash) {
    if (!['fifo-1.0.2', 'fifo-1.1.0'].includes(snapshot.version)) throw new ViewError('SNAPSHOT_VERSION', 422, '旧核算版本需要单独核查，未切换');
    const rebuilt = replayStatements(archive.statements, archive.manifest.sources);
    const comparable = ({generatedAt: _, version: __, ...rest}: Snapshot) => canonical(rest);
    if (comparable(rebuilt) !== comparable(snapshot)) throw new ViewError('SNAPSHOT_INTEGRITY', 422, '旧快照与来源重放不一致，未切换');
  }
  const created = await createViews(head.id, snapshot, archive.statements);
  await verifyViews(head, created.ref);
  return {head, startId:start?.id??null, revision, hash, created, archiveRef:archive.ref};
}
export async function commitRollback(prepared:Awaited<ReturnType<typeof prepareRollback>>,actor:string) {
  const {db}=bindings();
  const {head,startId,revision,hash,created,archiveRef}=prepared;
  // Candidate preparation never registers views. The transaction admits one
  // immutable candidate only while both the starting pointer and revision hold.
  const operation = crypto.randomUUID(), marker = 'rollback:commit:' + operation;
  const [accepted] = await db.batch([
    db.prepare(`INSERT INTO app_state(key,value) SELECT ?,? WHERE
      (SELECT value FROM app_state WHERE key='active_snapshot') IS ? AND
      COALESCE((SELECT CAST(value AS INTEGER) FROM app_state WHERE key='active_snapshot_revision'),0)=? AND
      EXISTS(SELECT 1 FROM snapshots WHERE id=? AND object_key=? AND object_hash IS ? AND view_key IS ? AND view_hash IS ? AND source_hashes=? AND version=? AND as_of=? AND archive_key IS ? AND archive_hash IS ? AND period_start IS ?)`)
      .bind(marker, head.id, startId, revision, head.id, head.object_key, head.object_hash ?? null, head.view_key, head.view_hash, head.source_hashes,head.version,head.as_of,head.archive_key,head.archive_hash,head.period_start),
    db.prepare('UPDATE snapshots SET view_key=?,view_hash=?,archive_key=?,archive_hash=?,object_hash=? WHERE id=? AND EXISTS(SELECT 1 FROM app_state WHERE key=?)')
      .bind(created.ref.key, created.ref.hash, archiveRef.key, archiveRef.hash, hash, head.id, marker),
    db.prepare("INSERT INTO app_state(key,value) SELECT 'active_snapshot',? WHERE EXISTS(SELECT 1 FROM app_state WHERE key=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(head.id, marker),
    db.prepare("INSERT INTO app_state(key,value) SELECT 'active_snapshot_revision',? WHERE EXISTS(SELECT 1 FROM app_state WHERE key=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(String(revision + 1), marker),
    db.prepare("INSERT INTO audit(id,action,actor,object_id,at) SELECT ?,'snapshot_rollback',?,?,? WHERE EXISTS(SELECT 1 FROM app_state WHERE key=?)")
      .bind(operation, actor, head.id, new Date().toISOString(), marker),
    db.prepare('DELETE FROM app_state WHERE key=?').bind(marker),
  ]);
  if (!accepted.meta.changes) throw new ViewError('SNAPSHOT_CHANGED', 409, '准备期间活动版本或目标已变化，未切换');
  return {snapshotId: head.id};
}

export async function rollbackSnapshot(input:Parameters<typeof prepareRollback>[0],actor:string) {
  return commitRollback(await prepareRollback(input),actor);
}
