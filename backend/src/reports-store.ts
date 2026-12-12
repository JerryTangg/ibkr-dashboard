import {env, waitUntil} from 'cloudflare:workers';
import {bindings} from './storage/bindings';
import {writeAudit} from './storage/audit';
import {AccountingError} from './accounting';
import {sha256} from './storage/hash';
import {decryptCredential, fetchFlex, FlexError} from './flex-client';
import {FLEX_INTERVAL_MS, FlexPacingError, reserveFlexRequest} from './flex-pacing';
import {reportThroughDate} from './report-date';
import {readReportXml, reportAccountHash, type ReportRange} from './reports';
import {archiveReportSource, archiveReportView, hasMatchingArchivedView, readArchivedOverview, readArchivedReport, readReportSource} from './report-archive';

export type ReportJob = {id: string; from: string; to: string; status: 'queued' | 'waiting' | 'running' | 'ready' | 'failed'; stage: string;
  createdAt: string; updatedAt: string; error: string | null; contentHash: string | null; duplicateOf?: string;
  epoch: string; queryId: string; accountHash?: string; reference: string | null; attempts: number; nextAt: number; lease: number; claim?: string; viewId?: string; generationChecks?: number; submissionTracked?:boolean; requestUncertain?:boolean};
export type PublicReportJob = Pick<ReportJob, 'id' | 'from' | 'to' | 'status' | 'stage' | 'createdAt' | 'updatedAt' | 'error' | 'contentHash' | 'duplicateOf'> & {pollAfterMs?: number};
const key = (id: string) => 'reports:job:' + id;
const pending = (j: ReportJob) => j.status === 'queued' || j.status === 'waiting' || j.status === 'running';
const due = (j: ReportJob) => pending(j) && j.nextAt <= Date.now() && j.lease <= Date.now();
export function publicReportJob(j: ReportJob): PublicReportJob {
  const pollAfterMs = j.status === 'waiting' ? Math.max(250, j.nextAt - Date.now()) : j.status === 'running' ? 1200 : 350;
  return {id: j.id, from: j.from, to: j.to, status: j.status, stage: j.stage, createdAt: j.createdAt, updatedAt: j.updatedAt,
    error: j.error, contentHash: j.contentHash, ...(j.duplicateOf ? {duplicateOf: j.duplicateOf} : {}), ...(pending(j) ? {pollAfterMs} : {})};
}
async function getJob(id: string): Promise<ReportJob | null> {
  const row = await bindings().db.prepare('SELECT value FROM app_state WHERE key=?').bind(key(id)).first<{value: string}>();
  return row ? JSON.parse(row.value) : null;
}
async function connection() {
  const row = await bindings().db.prepare("SELECT value FROM app_state WHERE key='flex_connection'").first<{value: string}>();
  return row ? JSON.parse(row.value) as {enabled: boolean; epoch: string; queryId: string; encrypted: {iv: number[]; ciphertext: number[]}} : null;
}
const rangeStateKey = async (job: ReportRange & {epoch: string}) => 'reports:range:' + await sha256(new TextEncoder().encode(job.epoch + ':' + job.from + ':' + job.to));
const connectedSql = "EXISTS(SELECT 1 FROM app_state c WHERE c.key='flex_connection' AND json_extract(c.value,'$.enabled')=1 AND json_extract(c.value,'$.epoch')=?)";
const pendingRangeSql = `key GLOB 'reports:job:*' AND json_extract(value,'$.epoch')=?
  AND json_extract(value,'$.from')=? AND json_extract(value,'$.to')=?
  AND json_extract(value,'$.status') IN ('queued','waiting','running')`;

async function restoreMissingPointer(job:ReportJob, pointerKey:string) {
  const {db}=bindings(), range=[job.epoch,job.from,job.to], now=Date.now();
  // Decide the fate of the entire cohort in one transaction. Ending just the
  // first orphan makes the last one appear unambiguous on its next read.
  await db.batch([
    db.prepare(`WITH candidates AS MATERIALIZED (
        SELECT key, COALESCE(json_extract(value,'$.lease'),0) AS lease FROM app_state WHERE ${pendingRangeSql}
      )
      UPDATE app_state SET value=json_set(value,'$.status','failed','$.lease',0,
        '$.stage','报表任务归属未确认','$.error','同一期间有多个未确认任务，无法确定归属，请重新获取','$.updatedAt',?)
      WHERE key IN (SELECT key FROM candidates)
        AND NOT EXISTS (SELECT 1 FROM app_state WHERE key=?)
        AND (SELECT count(*)>1 AND max(lease)<=? FROM candidates)`)
      .bind(...range,new Date(now).toISOString(),pointerKey,now),
    db.prepare(`INSERT INTO app_state(key,value) SELECT ?,? WHERE ${connectedSql}
      AND json((SELECT value FROM app_state WHERE key=?))=json(?)
      AND NOT EXISTS (SELECT 1 FROM app_state WHERE ${pendingRangeSql} AND key<>?)
      ON CONFLICT(key) DO NOTHING`)
      .bind(pointerKey,job.id,job.epoch,key(job.id),JSON.stringify(job),...range,key(job.id)),
  ]);
}

async function recoverReport(job: ReportJob): Promise<ReportJob> {
  if (!pending(job) || job.lease > Date.now()) return job;
  const {db} = bindings(), pointerKey = await rangeStateKey(job), raw = JSON.stringify(job);
  const readPointer = () => db.prepare('SELECT value FROM app_state WHERE key=?').bind(pointerKey).first<string>('value');
  let pointer = await readPointer();
  const c = await connection();
  const connected = c?.enabled && c.epoch===job.epoch && c.queryId===job.queryId;
  if (pointer===null && connected) {
    await restoreMissingPointer(job,pointerKey);
    pointer=await readPointer();
    // A live lease in the group defers recovery. driveReport also requires
    // an exact pointer at claim time, so no upstream call can escape here.
    if (pointer===null) return (await getJob(job.id))!;
  }
  if (pointer !== job.id || !connected) {
    const ended = {...job, status: 'failed' as const, lease: 0, stage: '报表任务归属未确认', error: '任务已被取代或连接归属无法确认，请重新获取', updatedAt: new Date().toISOString()};
    await db.prepare('UPDATE app_state SET value=? WHERE key=? AND json(value)=json(?)').bind(JSON.stringify(ended), key(job.id), raw).run();
    return (await getJob(job.id))!;
  }
  return job;
}
export async function startReport(range: ReportRange, actor: string, refresh = false, requestKey?: string) {
  const {db} = bindings(), c = await connection();
  if (!c?.enabled) throw new AccountingError('CONNECTION_REQUIRED', '请先在数据页配置报表连接');
  if (!requestKey || !/^[a-zA-Z0-9-]{8,100}$/.test(requestKey)) throw new AccountingError('REPORT_REQUEST_KEY', '缺少有效的请求标识');
  const requestStateKey = 'reports:request:' + await sha256(new TextEncoder().encode(c.epoch + ':' + requestKey));
  const rangeKey = await rangeStateKey({...range, epoch: c.epoch});
  for (let attempt = 0; attempt < 5; attempt++) {
    const requestText = await db.prepare('SELECT value FROM app_state WHERE key=?').bind(requestStateKey).first<string>('value');
    const reserved = requestText ? JSON.parse(requestText) as ReportRange & {id: string; refresh?: boolean} : null;
    if (reserved && (reserved.from !== range.from || reserved.to !== range.to || reserved.refresh !== undefined && reserved.refresh !== refresh)) throw new AccountingError('REPORT_REQUEST_CONFLICT', '该请求标识已用于其他期间或操作');
    const original = reserved && await getJob(reserved.id);
    if (original) {
      const job = await recoverReport(original);
      if (due(job)) waitUntil(driveReport(job.id));
      return publicReportJob(job);
    }
    const pointer = await db.prepare('SELECT value FROM app_state WHERE key=?').bind(rangeKey).first<string>('value');
    const existingText = pointer ? await db.prepare('SELECT value FROM app_state WHERE key=?').bind(key(pointer)).first<string>('value') : null;
    const existing = existingText ? JSON.parse(existingText) as ReportJob : null;
    // An old reservation has no recorded refresh intent. Keep its original
    // mapping/date contract; a retransmission cannot turn it into a refresh.
    const operation = reserved ? reserved.refresh ?? false : refresh;
    const reuse = existing && (pending(existing) || !operation && existing.status === 'ready');
    const id = reuse ? existing.id : reserved?.id ?? crypto.randomUUID(), at = new Date().toISOString();
    const request = JSON.stringify({...range, id, ...(reserved && reserved.refresh === undefined ? {} : {refresh: operation})});
    const guard = `${connectedSql} AND (SELECT value FROM app_state WHERE key=?) IS ? AND (SELECT value FROM app_state WHERE key=?) IS ? AND (SELECT value FROM app_state WHERE key=?) IS ?`;
    const values = [c.epoch, requestStateKey, requestText, rangeKey, pointer, key(pointer || ''), existingText];
    if (reuse) {
      const saved = await db.prepare(`INSERT INTO app_state(key,value) SELECT ?,? WHERE ${guard} ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
        .bind(requestStateKey, request, ...values).run();
      if (!saved.meta.changes) continue;
      if (due(existing)) waitUntil(driveReport(id));
      return publicReportJob(existing);
    }
    const job: ReportJob = {id, ...range, epoch: c.epoch, queryId: c.queryId, status: 'queued', stage: '等待请求报表', createdAt: at, updatedAt: at,
      error: null, contentHash: null, reference: null, attempts: 0, nextAt: 0, lease: 0, submissionTracked:true};
    const owns = 'EXISTS(SELECT 1 FROM app_state WHERE key=? AND value=?)';
    const [won] = await db.batch([
      db.prepare(`INSERT INTO app_state(key,value) SELECT ?,? WHERE ${guard} ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE app_state.value IS ?`)
        .bind(rangeKey, id, ...values, pointer),
      db.prepare(`INSERT INTO app_state(key,value) SELECT ?,? WHERE ${owns}`).bind(key(id), JSON.stringify(job), rangeKey, id),
      db.prepare(`INSERT INTO app_state(key,value) SELECT ?,? WHERE ${owns} ON CONFLICT(key) DO UPDATE SET value=excluded.value`).bind(requestStateKey, request, rangeKey, id),
      db.prepare(`INSERT INTO audit(id,action,actor,object_id,at) SELECT ?,'report_requested',?,?,? WHERE ${owns}`).bind(crypto.randomUUID(), actor, id, at, rangeKey, id),
    ]);
    if (!won.meta.changes) continue;
    waitUntil(driveReport(id));
    return publicReportJob(job);
  }
  throw new AccountingError('REPORT_REQUEST_RACE', '报表请求正在竞争，请用同一标识重试');
}
export async function driveReport(id: string) {
  const {db} = bindings(), now = Date.now(), claim = crypto.randomUUID();
  const original = await getJob(id);
  if (!original) return;
  const recovered = await recoverReport(original);
  if (!due(recovered)) return;
  const pointerKey = await rangeStateKey(recovered);
  const lease = await db.prepare(`UPDATE app_state SET value=json_set(value,'$.lease',?,'$.claim',?,'$.status','running','$.stage','正在获取报表') WHERE key=? AND json_extract(value,'$.status') IN ('queued','waiting','running') AND json_extract(value,'$.lease')<=? AND json_extract(value,'$.nextAt')<=? AND ${connectedSql} AND (SELECT value FROM app_state WHERE key=?)=? RETURNING value`)
    .bind(now + 120000, claim, key(id), now, now, recovered.epoch, pointerKey, id).first<{value: string}>();
  if (!lease) return;
  const job = JSON.parse(lease.value) as ReportJob;
  try {
    const rangeHash = await sha256(new TextEncoder().encode(job.epoch + ':' + job.from + ':' + job.to));
    const pointer = await db.prepare('SELECT value FROM app_state WHERE key=?').bind('reports:range:' + rangeHash).first<{value: string}>();
    if (pointer?.value !== id) return;
    const c = await connection();
    if (!c?.enabled || c.epoch !== job.epoch) throw new AccountingError('CONNECTION_REVOKED', '连接已变更，请重新获取报表');
    if(!job.reference&&!job.contentHash&&(job.requestUncertain||!job.submissionTracked&&recovered.status!=='queued'))throw new AccountingError('REPORT_REQUEST_UNCERTAIN','报表请求结果未确认，请检查历史后重新获取；上游可能已接收原请求');
    let verifiedText: string | undefined;
    if (!job.contentHash) {
      const nextSlot = await reserveFlexRequest();
      const token = await decryptCredential(c.encrypted, env.FLEX_ENCRYPTION_KEY || '');
      if(!job.reference) {
        job.submissionTracked=true;job.requestUncertain=true;
        if(!(await checkpointReport(job,claim,pointerKey)).meta.changes)return;
      }
      const response = await fetchFlex(token, job.reference || job.queryId, job.reference ? 'GetStatement' : 'SendRequest', job.reference ? undefined : {from: job.from, to: job.to});
      const still = await connection();
      if (!still?.enabled || still.epoch !== job.epoch) throw new AccountingError('CONNECTION_REVOKED', '连接已变更，本次报表未打开');
      if (response.result.kind === 'reference') {
        job.reference = response.result.reference; job.requestUncertain=false; job.status = 'waiting'; job.stage = 'IBKR 正在生成报表'; job.nextAt = nextSlot;
        await saveClaim(job, claim); return;
      }
      const archived = await archiveReportSource(response.text, job);
      job.contentHash = archived.hash; job.requestUncertain=false; verifiedText = archived.verifiedText; job.stage = '报表已下载，正在整理';
      // Save download checkpoint before parsing. A stopped Worker can resume
      // without asking IBKR for the report a second time.
      const checkpoint=await checkpointReport(job,claim,pointerKey);
      if (!checkpoint.meta.changes) return;
    }
    const [text, previous] = await Promise.all([
      verifiedText ?? readReportSource(job.contentHash),
      db.prepare("SELECT value FROM app_state WHERE key GLOB 'reports:job:*' AND json_extract(value,'$.status')='ready' AND json_extract(value,'$.duplicateOf') IS NULL AND json_extract(value,'$.epoch')=? AND json_extract(value,'$.contentHash')=? AND json_extract(value,'$.from')=? AND json_extract(value,'$.to')=? ORDER BY json_extract(value,'$.createdAt') DESC LIMIT 1")
        .bind(job.epoch, job.contentHash, job.from, job.to).first<{value: string}>(),
    ]);
    const prior: ReportJob | null = previous ? JSON.parse(previous.value) : null;
    job.accountHash = await reportAccountHash(text);
    const range = {from: job.from, to: job.to};
    if (prior && await hasMatchingArchivedView(prior.viewId ?? prior.id, job.contentHash, range)) {
      job.viewId = prior.viewId ?? prior.id; job.duplicateOf = prior.id; job.stage = prior.stage;
    } else {
      const view = await readReportXml(text, range);
      // A reclaimed worker can finish late. Distinct source versions must
      // never overwrite one another before the final claim is committed.
      job.viewId = id + '.' + job.contentHash;
      await archiveReportView(job.viewId, view);
      job.stage = view.overview.issue || view.issues.length ? '可阅读，部分指标不可用' : '报表已整理';
    }
    job.status = 'ready'; job.error = null;
    const saved = await saveClaim(job, claim);
    if (!saved.meta.changes) throw new AccountingError('CONNECTION_REVOKED', '连接已变更，请重新获取报表');
    await writeAudit('report_ready', 'report_worker', id);
  } catch (e) {
    const uncertain=!job.reference&&!job.contentHash&&job.requestUncertain&&!(e instanceof FlexError&&e.code.startsWith('IBKR_'))&&!(e instanceof AccountingError&&e.code==='CONNECTION_REVOKED');
    const error = uncertain?new AccountingError('REPORT_REQUEST_UNCERTAIN','报表请求结果未确认，请检查历史后重新获取；上游可能已接收原请求'):e instanceof AccountingError ? e : new AccountingError('REPORT_PROCESSING', '报表处理暂时失败，可重试');
    if(e instanceof FlexError&&e.code.startsWith('IBKR_'))job.requestUncertain=false;
    const generating = error.code === 'IBKR_1019' && !!job.reference;
    let retry = !uncertain&&e instanceof FlexError && e.retryable && job.attempts < 9;
    if (e instanceof FlexPacingError) {
      retry = true; job.nextAt = e.retryAt;
    } else if (generating) {
      // A healthy pending report has its own bounded checks. Keep network
      // retries available if a later download fails.
      job.generationChecks = (job.generationChecks ?? 0) + 1;
      retry = job.generationChecks <= 20;
      job.nextAt = Date.now() + Math.min(30000, FLEX_INTERVAL_MS * job.generationChecks);
    } else {
      job.attempts++;
      job.nextAt = Date.now() + Math.min(60000, job.attempts * 10000);
    }
    job.status = retry ? 'waiting' : 'failed'; job.stage = retry ? error.message : '报表获取未完成'; job.error = retry ? null : error.message;
    if (!retry) {delete job.viewId; delete job.duplicateOf;}
    await saveClaim(job, claim);
  }
}
async function checkpointReport(job:ReportJob,claim:string,pointerKey:string) {
  return bindings().db.prepare(`UPDATE app_state SET value=? WHERE key=? AND json_extract(value,'$.claim')=? AND json_extract(value,'$.lease')>? AND ${connectedSql} AND (SELECT value FROM app_state WHERE key=?)=?`)
    .bind(JSON.stringify(job),key(job.id),claim,Date.now(),job.epoch,pointerKey,job.id).run();
}
async function saveClaim(job: ReportJob, claim: string) {
  const pointerKey = await rangeStateKey(job);
  delete job.claim; job.lease = 0; job.updatedAt = new Date().toISOString();
  // A ready version must still belong to the enabled connection in the same
  // atomic write that publishes it, including the identical-content path.
  const sql = `UPDATE app_state SET value=? WHERE key=? AND json_extract(value,'$.claim')=? AND json_extract(value,'$.lease')>? AND ${connectedSql} AND (SELECT value FROM app_state WHERE key=?)=?`;
  const result = await bindings().db.prepare(sql).bind(JSON.stringify(job), key(job.id), claim, Date.now(), job.epoch, pointerKey, job.id).run();
  if (!result.meta.changes) {
    // End only this still-owned attempt after revocation or displacement. An
    // expired claim is left for recovery; it cannot overwrite a successor.
    await bindings().db.prepare(`UPDATE app_state SET value=json_set(value,'$.status','failed','$.stage','任务归属已变更','$.error','连接或期间归属已变更，请重新获取','$.lease',0) WHERE key=? AND json_extract(value,'$.claim')=? AND json_extract(value,'$.lease')>? AND (NOT (${connectedSql}) OR (SELECT value FROM app_state WHERE key=?) IS NOT ?)`)
      .bind(key(job.id), claim, Date.now(), job.epoch, pointerKey, job.id).run();
  }
  return result;
}
export async function reportsList(page: number) {
  if (!Number.isInteger(page) || page < 1 || page > 10000) throw new AccountingError('REPORT_PAGE', '页码无效');
  const {db} = bindings();
  const condition = "key GLOB 'reports:job:*' AND json_extract(value,'$.duplicateOf') IS NULL";
  const now = Date.now();
  const [rows, count, c, recoverable] = await Promise.all([
    db.prepare(`SELECT value FROM app_state WHERE ${condition} ORDER BY json_extract(value,'$.createdAt') DESC,key DESC LIMIT 20 OFFSET ?`).bind((page - 1) * 20).all<{value: string}>(),
    db.prepare(`SELECT COUNT(*) AS n FROM app_state WHERE ${condition}`).first<{n: number}>(), connection(),
    db.prepare("SELECT value FROM app_state WHERE key GLOB 'reports:job:*' AND json_extract(value,'$.status') IN ('queued','waiting','running') AND json_extract(value,'$.nextAt')<=? AND json_extract(value,'$.lease')<=? ORDER BY json_extract(value,'$.createdAt') LIMIT 1")
      .bind(now, now).first<{value: string}>(),
  ]);
  const jobs: ReportJob[] = [];
  for (const row of rows.results) jobs.push(await recoverReport(JSON.parse(row.value) as ReportJob));
  // Reading is also a durable recovery point for unfinished report tasks.
  if (recoverable) waitUntil(driveReport((JSON.parse(recoverable.value) as ReportJob).id));
  return {jobs: jobs.map(publicReportJob), total: count?.n || 0, configured: !!c?.enabled, latestDate: reportThroughDate()};
}
async function requireJob(id: string) {
  const job = await getJob(id);
  if (!job) throw new AccountingError('REPORT_NOT_FOUND', '未找到报表');
  return recoverReport(job);
}
export async function getReport(id: string) {
  const job = await requireJob(id);
  if (due(job)) waitUntil(driveReport(id));
  return {job: publicReportJob(job), report: job.status === 'ready' ? await readArchivedReport(job.viewId ?? id, job.contentHash, job) : null};
}
export async function reportView(id: string) {
  let job = await requireJob(id);
  if (due(job)) {
    // Deliver a fast completion in this response. Slow downloads continue
    // with the durable lease while the browser can still see their progress.
    const work = driveReport(id);
    waitUntil(work);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {await Promise.race([work, new Promise<void>(resolve => {timer = setTimeout(resolve, 1500);})]);}
    finally {clearTimeout(timer);}
    job = await requireJob(id);
  }
  return {job: publicReportJob(job), report: job.status === 'ready' ? await readArchivedOverview(job.viewId ?? id, job.contentHash, job) : null};
}
