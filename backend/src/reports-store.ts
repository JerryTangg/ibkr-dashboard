import {env, waitUntil} from 'cloudflare:workers';
import {bindings, writeAudit} from './store';
import {AccountingError, sha256} from './accounting';
import {decryptCredential, fetchFlex, FlexError} from './flex-client';
import {FLEX_INTERVAL_MS, FlexPacingError, reserveFlexRequest} from './flex-pacing';
import {reportThroughDate} from './report-date';
import {readReportXml, type ReportRange} from './reports';
import {archiveReportSource, archiveReportView, hasMatchingArchivedView, readArchivedOverview, readArchivedReport, readReportSource} from './report-archive';

export type ReportJob = {id: string; from: string; to: string; status: 'queued' | 'waiting' | 'running' | 'ready' | 'failed'; stage: string;
  createdAt: string; updatedAt: string; error: string | null; contentHash: string | null; duplicateOf?: string;
  epoch: string; queryId: string; reference: string | null; attempts: number; nextAt: number; lease: number; claim?: string; viewId?: string; generationChecks?: number};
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
export async function startReport(range: ReportRange, actor: string, refresh = false, requestKey?: string) {
  const {db} = bindings(), c = await connection();
  if (!c?.enabled) throw new AccountingError('CONNECTION_REQUIRED', '请先在数据页配置报表连接');
  if (!requestKey || !/^[a-zA-Z0-9-]{8,100}$/.test(requestKey)) throw new AccountingError('REPORT_REQUEST_KEY', '缺少有效的请求标识');
  const requestHash = await sha256(new TextEncoder().encode(c.epoch + ':' + requestKey));
  const requestStateKey = 'reports:request:' + requestHash;
  const proposedId = crypto.randomUUID();
  await db.prepare('INSERT OR IGNORE INTO app_state(key,value) VALUES(?,?)').bind(requestStateKey, JSON.stringify({id: proposedId, ...range})).run();
  const requestState = await db.prepare('SELECT value FROM app_state WHERE key=?').bind(requestStateKey).first<{value: string}>();
  const reserved = JSON.parse(requestState!.value) as ReportRange & {id: string};
  if (reserved.from !== range.from || reserved.to !== range.to) throw new AccountingError('REPORT_REQUEST_CONFLICT', '该请求标识已用于其他期间');
  const original = await getJob(reserved.id);
  if (original) return publicReportJob(original);
  const rangeHash = await sha256(new TextEncoder().encode(c.epoch + ':' + range.from + ':' + range.to));
  const rangeKey = 'reports:range:' + rangeHash;
  const previous = await db.prepare('SELECT value FROM app_state WHERE key=?').bind(rangeKey).first<{value: string}>();
  const existing = previous ? await getJob(previous.value) : null;
  if (existing && (['queued', 'waiting', 'running'].includes(existing.status) || (!refresh && existing.status === 'ready'))) {
    if (due(existing)) waitUntil(driveReport(existing.id));
    await db.prepare('UPDATE app_state SET value=? WHERE key=?').bind(JSON.stringify({...range, id: existing.id}), requestStateKey).run();
    return publicReportJob(existing);
  }
  const id = reserved.id, at = new Date().toISOString();
  const job: ReportJob = {id, ...range, epoch: c.epoch, queryId: c.queryId, status: 'queued', stage: '等待请求报表', createdAt: at, updatedAt: at,
    error: null, contentHash: null, reference: null, attempts: 0, nextAt: 0, lease: 0};
  // The range pointer is claimed atomically. A competing request cannot create
  // another upstream task, and no active-snapshot pointer is touched.
  await db.prepare('INSERT OR IGNORE INTO app_state(key,value) VALUES(?,?)').bind(key(id), JSON.stringify(job)).run();
  const claim = await db.prepare('INSERT INTO app_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE app_state.value=? RETURNING value')
    .bind(rangeKey, id, previous?.value || '').first<{value: string}>();
  if (!claim) {
    const actualPointer = await db.prepare('SELECT value FROM app_state WHERE key=?').bind(rangeKey).first<{value: string}>();
    if (actualPointer?.value === id) {waitUntil(driveReport(id)); return publicReportJob((await getJob(id))!);}
    await db.prepare('DELETE FROM app_state WHERE key=?').bind(key(id)).run();
    const winner = await db.prepare('SELECT value FROM app_state WHERE key=?').bind(rangeKey).first<{value: string}>();
    await db.prepare('UPDATE app_state SET value=? WHERE key=?').bind(JSON.stringify({...range, id: winner!.value}), requestStateKey).run();
    return publicReportJob((await getJob(winner!.value))!);
  }
  await writeAudit('report_requested', actor, id);
  waitUntil(driveReport(id));
  return publicReportJob(job);
}
export async function driveReport(id: string) {
  const {db} = bindings(), now = Date.now(), claim = crypto.randomUUID();
  const lease = await db.prepare("UPDATE app_state SET value=json_set(value,'$.lease',?,'$.claim',?,'$.status','running','$.stage','正在获取报表') WHERE key=? AND json_extract(value,'$.status') IN ('queued','waiting','running') AND json_extract(value,'$.lease')<=? AND json_extract(value,'$.nextAt')<=? RETURNING value")
    .bind(now + 120000, claim, key(id), now, now).first<{value: string}>();
  if (!lease) return;
  const job = JSON.parse(lease.value) as ReportJob;
  try {
    const rangeHash = await sha256(new TextEncoder().encode(job.epoch + ':' + job.from + ':' + job.to));
    const pointer = await db.prepare('SELECT value FROM app_state WHERE key=?').bind('reports:range:' + rangeHash).first<{value: string}>();
    if (pointer?.value !== id) return;
    const c = await connection();
    if (!c?.enabled || c.epoch !== job.epoch) throw new AccountingError('CONNECTION_REVOKED', '连接已变更，请重新获取报表');
    let verifiedText: string | undefined;
    if (!job.contentHash) {
      const nextSlot = await reserveFlexRequest();
      const token = await decryptCredential(c.encrypted, env.FLEX_ENCRYPTION_KEY || '');
      const response = await fetchFlex(token, job.reference || job.queryId, job.reference ? 'GetStatement' : 'SendRequest', job.reference ? undefined : {from: job.from, to: job.to});
      const still = await connection();
      if (!still?.enabled || still.epoch !== job.epoch) throw new AccountingError('CONNECTION_REVOKED', '连接已变更，本次报表未打开');
      if (response.result.kind === 'reference') {
        job.reference = response.result.reference; job.status = 'waiting'; job.stage = 'IBKR 正在生成报表'; job.nextAt = nextSlot;
        await saveClaim(job, claim); return;
      }
      const archived = await archiveReportSource(response.text, job);
      job.contentHash = archived.hash; verifiedText = archived.verifiedText; job.stage = '报表已下载，正在整理';
      // Save download checkpoint before parsing. A stopped Worker can resume
      // without asking IBKR for the report a second time.
      const checkpoint = await db.prepare('UPDATE app_state SET value=? WHERE key=? AND json_extract(value,\'$.claim\')=?')
        .bind(JSON.stringify(job), key(id), claim).run();
      if (!checkpoint.meta.changes) return;
    }
    const [text, previous] = await Promise.all([
      verifiedText ?? readReportSource(job.contentHash),
      db.prepare("SELECT value FROM app_state WHERE key GLOB 'reports:job:*' AND json_extract(value,'$.status')='ready' AND json_extract(value,'$.duplicateOf') IS NULL AND json_extract(value,'$.epoch')=? AND json_extract(value,'$.contentHash')=? AND json_extract(value,'$.from')=? AND json_extract(value,'$.to')=? ORDER BY json_extract(value,'$.createdAt') DESC LIMIT 1")
        .bind(job.epoch, job.contentHash, job.from, job.to).first<{value: string}>(),
    ]);
    const prior: ReportJob | null = previous ? JSON.parse(previous.value) : null;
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
    const error = e instanceof AccountingError ? e : new AccountingError('REPORT_PROCESSING', '报表处理暂时失败，可重试');
    const generating = error.code === 'IBKR_1019' && !!job.reference;
    let retry = e instanceof FlexError && e.retryable && job.attempts < 9;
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
async function saveClaim(job: ReportJob, claim: string) {
  delete job.claim; job.lease = 0; job.updatedAt = new Date().toISOString();
  // A ready version must still belong to the enabled connection in the same
  // atomic write that publishes it, including the identical-content path.
  const sql = "UPDATE app_state SET value=? WHERE key=? AND json_extract(value,'$.claim')=? AND (? != 'ready' OR EXISTS (SELECT 1 FROM app_state c WHERE c.key='flex_connection' AND json_extract(c.value,'$.enabled')=1 AND json_extract(c.value,'$.epoch')=?))";
  return bindings().db.prepare(sql).bind(JSON.stringify(job), key(job.id), claim, job.status, job.epoch).run();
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
  const jobs = rows.results.map(r => JSON.parse(r.value) as ReportJob);
  // Reading is also a durable recovery point for unfinished report tasks.
  if (recoverable) waitUntil(driveReport((JSON.parse(recoverable.value) as ReportJob).id));
  return {jobs: jobs.map(publicReportJob), total: count?.n || 0, configured: !!c?.enabled, latestDate: reportThroughDate()};
}
async function requireJob(id: string) {
  const job = await getJob(id);
  if (!job) throw new AccountingError('REPORT_NOT_FOUND', '未找到报表');
  return job;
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
