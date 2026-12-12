import {bindings} from './storage/bindings';
import {runJob} from './store';
import {startSync, driveSync, recoverSyncImports, REPORT_RECHECK_MS, REPORT_WAIT_ERRORS} from './sync';
import {reportThroughDate} from './report-date';
import {AccountingError} from './accounting';

type Run = {target: string; claim: string; claimedAt: number; jobId?: string};
type Job = {id: string; status: string; to_date: string; next_attempt_at: number; lease_until: number; updated_at: string; error_code: string | null; import_job_id: string | null; import_status: string | null; import_updated_at: string | null; import_error: string | null; import_as_of: string | null};
const stateKey = 'daily_account_sync';
async function activeDate() {
  const row = await bindings().db.prepare("SELECT s.as_of FROM snapshots s JOIN app_state a ON a.value=s.id WHERE a.key='active_snapshot'").first<{as_of: string}>();
  return row?.as_of || null;
}
async function storedRun() {
  const row = await bindings().db.prepare('SELECT value FROM app_state WHERE key=?').bind(stateKey).first<{value: string}>();
  return {raw: row?.value || '', run: row ? JSON.parse(row.value) as Run : null};
}
function queryJob(where: string) {
  return bindings().db.prepare('SELECT s.id,s.status,s.to_date,s.next_attempt_at,s.lease_until,s.updated_at,s.error_code,s.import_job_id,j.status AS import_status,j.updated_at AS import_updated_at,j.error_code AS import_error,p.as_of AS import_as_of FROM sync_jobs s LEFT JOIN jobs j ON j.id=s.import_job_id LEFT JOIN snapshots p ON p.id=j.snapshot_id WHERE ' + where);
}
function reportRetryAt(job: Job, asOf: string | null, targetDate: string) {
  if (!asOf || asOf >= targetDate) return null;
  if (job.status === 'downloaded' && job.import_status === 'published' && job.import_as_of && job.import_as_of < targetDate) {
    return (Date.parse(job.import_updated_at || job.updated_at) || 0) + REPORT_RECHECK_MS;
  }
  if (job.status === 'needs_attention' && !job.import_job_id && REPORT_WAIT_ERRORS.has(job.error_code || '')) {
    return (Date.parse(job.updated_at) || 0) + REPORT_RECHECK_MS;
  }
  return null;
}
async function jobState(job: Job | null, targetDate: string) {
  const asOf = await activeDate();
  if (!job) return {status: asOf && asOf >= targetDate ? 'up_to_date' : 'ready', asOf, targetDate};
  const retryAt = reportRetryAt(job, asOf, targetDate);
  if (retryAt !== null) return {status: 'pending', asOf, targetDate, jobId: job.id, errorCode: 'REPORT_NOT_YET_AVAILABLE', retryAfterSeconds: Math.max(15, Math.ceil((retryAt - Date.now()) / 1000))};
  if (job.import_status === 'quarantined') return {status: 'quarantined', asOf, targetDate, jobId: job.id, errorCode: job.import_error || 'RECONCILIATION_FAILED'};
  if (job.import_status === 'failed' || ['needs_attention', 'cancelled'].includes(job.status)) return {status: 'needs_attention', asOf, targetDate, jobId: job.id, errorCode: job.import_error || job.error_code || 'SYNC_STOPPED'};
  if (job.import_status === 'published') return asOf && asOf >= targetDate ? {status: 'up_to_date', asOf, targetDate, jobId: job.id} : {status: 'needs_attention', asOf, targetDate, jobId: job.id, errorCode: 'ACTIVE_SNAPSHOT_BEHIND'};
  return {status: 'pending', asOf, targetDate, jobId: job.id, errorCode: REPORT_WAIT_ERRORS.has(job.error_code || '') ? 'REPORT_NOT_YET_AVAILABLE' : undefined, retryAfterSeconds: Math.max(15, Math.ceil((Math.max(job.next_attempt_at, job.lease_until) - Date.now()) / 1000))};
}
export async function dailySyncStatus() {
  const target = reportThroughDate(), {run} = await storedRun();
  const active = await queryJob("s.active_slot='active'").first<Job>();
  const job = active || (run?.target === target && run.jobId ? await queryJob('s.id=?').bind(run.jobId).first<Job>() : null);
  const check = await bindings().db.prepare("SELECT value FROM app_state WHERE key='daily_account_sync_check'").first<{value: string}>();
  return {...await jobState(job, target), checkedAt: check ? (JSON.parse(check.value) as {checkedAt: string}).checkedAt : null};
}
export async function advanceDailySync(actor: string, verifyConnection = false) {
  await recoverSyncImports();
  const target = reportThroughDate(), db = bindings().db;
  let job = await queryJob("s.active_slot='active'").first<Job>();
  if (job) {
    await driveSync(job.id);
    job = await queryJob('s.id=?').bind(job.id).first<Job>();
  } else {
    const previous = await storedRun();
    if (previous.run?.target === target && previous.run.jobId) {
      job = await queryJob('s.id=?').bind(previous.run.jobId).first<Job>();
      if (job?.import_job_id && ['queued', 'running'].includes(job.import_status || '') && Date.parse(job.import_updated_at || '') < Date.now() - 120000) {
        await runJob(job.import_job_id);
        job = await queryJob('s.id=?').bind(job.id).first<Job>();
      }
    }
    const asOf = await activeDate();
    const retryAt = job ? reportRetryAt(job, asOf, target) : null;
    const needsNewJob = !job || (retryAt !== null && retryAt <= Date.now());
    if (needsNewJob && ((asOf || '') < target || verifyConnection)) {
      if (previous.run?.target === target && !previous.run.jobId && previous.run.claimedAt >= Date.now() - 120000) {
        return {status: 'pending', asOf, targetDate: target, retryAfterSeconds: 15};
      }
      const claim: Run = {target, claim: crypto.randomUUID(), claimedAt: Date.now()};
      const claimed = await db.prepare('INSERT INTO app_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE app_state.value=? RETURNING value')
        .bind(stateKey, JSON.stringify(claim), previous.raw).first();
      if (!claimed) return {status: 'pending', asOf: await activeDate(), targetDate: target, retryAfterSeconds: 15};
      try {
        const created = await startSync('daily_sync:' + actor, false);
        claim.jobId = created.id;
        await db.prepare('UPDATE app_state SET value=? WHERE key=? AND json_extract(value,\'$.claim\')=?').bind(JSON.stringify(claim), stateKey, claim.claim).run();
        await driveSync(created.id);
        job = await queryJob('s.id=?').bind(created.id).first<Job>();
      } catch (error) {
        // Release only our unstarted claim; another invocation can retry after
        // configuration is repaired. Never discard an existing broker job.
        if (!claim.jobId) await db.prepare('DELETE FROM app_state WHERE key=? AND json_extract(value,\'$.claim\')=?').bind(stateKey, claim.claim).run();
        throw error;
      }
    }
    if (!job && ((await activeDate() || '') < target || verifyConnection)) throw new AccountingError('DAILY_JOB_MISSING', '每日同步任务状态不可用');
  }
  const result = await jobState(job, target), checkedAt = new Date().toISOString();
  await db.prepare("INSERT INTO app_state(key,value) VALUES('daily_account_sync_check',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify({...result, checkedAt})).run();
  return {...result, checkedAt};
}
