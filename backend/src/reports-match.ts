import {AccountingError} from './accounting';
import {calendarDay} from './performance-dates';
import {bindings} from './storage/bindings';
import {currentHeader, currentSnapshot, activeState, type SnapshotHeader} from './storage/snapshots';
import {withSnapshotBoundary} from './report-boundary';
import {checkedObject, type ObjectRef} from './storage/objects';
import {verifiedOpeningNav} from './performance-store';
import type {PerformanceLedger} from './ledger-view-types';
import type {SourceManifest} from './source-archive';
import {readArchivedOverview, readReportSource} from './report-archive';
import {REPORT_VIEW_VERSION, reportAccountHash, type ReportMetadata, type ReportRange} from './reports';
import {publicReportJob, type PublicReportJob, type ReportJob} from './reports-store';
import {reportThroughDate} from './report-date';

export type ReportMatch = {requested: ReportRange; configured: boolean; latestDate: string;
  status: 'matched' | 'pending' | 'missing' | 'scope-unconfirmed' | 'source-mismatch' | 'unreadable';
  match: {job: PublicReportJob; report: ReportMetadata} | null; task: PublicReportJob | null};

export function validateMatchRange(input: ReportRange): ReportRange {
  try {if (calendarDay(input.to) < calendarDay(input.from)) throw Error();}
  catch {throw new AccountingError('INVALID_REPORT_RANGE', '请选择有效的起止日期');}
  return {from: input.from, to: input.to};
}

async function activeAccountHash(head: SnapshotHeader | null) {
  if (!head) return null;
  if (head.archive_key && head.archive_hash) {
    const manifest = await checkedObject<SourceManifest>({key: head.archive_key, hash: head.archive_hash});
    if (manifest.version!==1||!['daily-1','daily-2'].includes(manifest.parser)||JSON.stringify(manifest.sources.map(s => s.hash)) !== head.source_hashes || !/^[a-f0-9]{64}$/.test(manifest.accountHash)) {
      throw new AccountingError('REPORT_ACCOUNT_SCOPE', '账户来源暂时无法确认，请重试');
    }
    return manifest.accountHash;
  }
  const hashes = JSON.parse(head.source_hashes) as string[];
  if (!hashes.length) return null;
  return reportAccountHash(await readReportSource(hashes[0]));
}

// performanceView() can build and register missing views. A match is read-only,
// so read the existing checked projection or fall back to verified originals.
async function readBoundaryLedger(head: SnapshotHeader, from: string): Promise<PerformanceLedger> {
  if (head.view_key && head.view_hash) {
    try {
      const manifest = await checkedObject<{version:number; snapshotId:string; asOf:string; contextReady:boolean; performance:ObjectRef}>(
        {key: head.view_key, hash: head.view_hash});
      if ([2, 3].includes(manifest.version) && manifest.contextReady &&
        manifest.snapshotId === head.id && manifest.asOf === head.as_of) {
        const ledger = await checkedObject<PerformanceLedger>(manifest.performance);
        if (ledger.status === 'passed' && ledger.days.at(-1)?.date === head.as_of &&
          (!head.period_start || ledger.days[0]?.date === head.period_start) && (ledger.opening || ledger.days[0]?.date < from)) return ledger;
      }
    } catch (error) {
      if (!(error instanceof AccountingError && ['ARCHIVE_MISSING', 'ARCHIVE_HASH'].includes(error.code))) throw error;
    }
  }
  const current = await currentSnapshot(head.id);
  if (!current || current.data.days.at(-1)?.date !== head.as_of ||
    JSON.stringify(current.data.sources.map(s => s.hash)) !== head.source_hashes) {
    throw new AccountingError('REPORT_ACCOUNT_SCOPE', '无法确认快照来源');
  }
  const opening = current.data.days[0].date < from ? null : await verifiedOpeningNav(current);
  return {days: current.data.days, status: current.data.status, opening};
}

// The lookup scans exact dates across all history. It must not recover tasks,
// create requests, contact Flex, or persist regenerated legacy reading views.
export async function matchReport(input: ReportRange, target?: string, expectedSnapshot?: string): Promise<ReportMatch> {
  const head = expectedSnapshot ? await activeState() : null;
  if (expectedSnapshot && head?.id !== expectedSnapshot) throw new AccountingError('SNAPSHOT_CHANGED', '账户数据已更新，请重新查找');
  const ensureSnapshot=async()=>{if(expectedSnapshot){const now=await activeState();if(now.id!==expectedSnapshot||now.revision!==head!.revision)throw new AccountingError('SNAPSHOT_CHANGED','账户数据已更新，请重新查找');}};
  if (target !== undefined && !/^[a-f0-9-]{36}$/.test(target)) throw new AccountingError('INVALID_REPORT_TARGET', '报表标识无效');
  const range = validateMatchRange(input), {db} = bindings();
  const snapshot = await currentHeader();
  if (expectedSnapshot && snapshot?.id !== expectedSnapshot) throw new AccountingError('SNAPSHOT_CHANGED', '账户数据已更新，请重新查找');
  const [connection, remembered, accountHash] = await Promise.all([
    db.prepare("SELECT value FROM app_state WHERE key='flex_connection'").first<{value: string}>(),
    db.prepare("SELECT value FROM app_state WHERE key='reports:source-scope'").first<{value: string}>(), activeAccountHash(snapshot),
  ]);
  const c = connection ? JSON.parse(connection.value) as {enabled: boolean; queryId: string; epoch: string} : null;
  const queryId = c?.queryId || (remembered ? JSON.parse(remembered.value).queryId as string : null);
  const result: ReportMatch = {requested: range, configured: !!c?.enabled, latestDate: reportThroughDate(), status: target ? 'source-mismatch' : 'missing', match: null, task: null};
  if (!accountHash || !queryId) {await ensureSnapshot();return {...result, status: 'scope-unconfirmed'};}
  let cursor: {created: string; key: string} | null = null, unreadable = false;
  let ledger: PerformanceLedger | undefined, partial: ReportMatch['match'] = null;
  while (true) {
    const after: string = cursor ? " AND (json_extract(value,'$.createdAt')<? OR (json_extract(value,'$.createdAt')=? AND key<?))" : '';
    const sql: string = "SELECT key,value FROM app_state WHERE key GLOB 'reports:job:*' AND json_extract(value,'$.from')=? AND json_extract(value,'$.to')=? AND json_extract(value,'$.queryId')=? AND json_extract(value,'$.status') IN ('ready','queued','waiting','running')" + (target ? ' AND key=?' : '') + after + " ORDER BY json_extract(value,'$.createdAt') DESC,key DESC LIMIT 20";
    const values: string[] = [range.from, range.to, queryId, ...(target ? [keyForTarget(target)] : []), ...(cursor ? [cursor.created, cursor.created, cursor.key] : [])];
    const rows = await db.prepare(sql).bind(...values).all<{key: string; value: string}>();
    for (const row of rows.results) {
      const job = JSON.parse(row.value) as ReportJob;
      if (job.status !== 'ready') {
        if (!result.task && c?.enabled && job.epoch === c.epoch) result.task = publicReportJob(job);
        continue;
      }
      try {
        if (!job.contentHash) {unreadable = true; continue;}
        const identity = job.accountHash || await reportAccountHash(await readReportSource(job.contentHash));
        if (identity !== accountHash) continue;
        const report = await readArchivedOverview(job.viewId ?? job.id, job.contentHash, range, true);
        if (report.version !== REPORT_VIEW_VERSION || report.hash !== job.contentHash || report.requested.from !== range.from || report.requested.to !== range.to) {
          unreadable = true; continue;
        }
        let contextual = report;
        if (expectedSnapshot) {
          ledger ??= await readBoundaryLedger(snapshot!, range.from);
          try {
            contextual = withSnapshotBoundary(report, ledger);
          } catch (error) {
            if (!(error instanceof AccountingError && error.code === 'REPORT_EVIDENCE_UNAVAILABLE')) throw error;
            // Same verified account and range, but incomplete figures. Keep the
            // actual job for detail reading while looking for a complete match.
            partial ??= {job: publicReportJob(job), report: {...report, overview: {...report.overview,
              opening: null, ending: null, profit: null, netFlow: null, mwr: null, twr: null, points: [],
              issueCode: error.code, issue: error.message}}};
            continue;
          }
        }
        await ensureSnapshot();
        return {...result, status: 'matched', match: {job: publicReportJob(job), report: contextual}, task: null};
      } catch (error) {
        if (error instanceof AccountingError && error.code === 'SNAPSHOT_CHANGED') throw error;
        if (error instanceof AccountingError && ['REPORT_SOURCE_MISMATCH', 'SNAPSHOT_OPENING_UNAVAILABLE'].includes(error.code)) {
          await ensureSnapshot();
          throw error;
        }
        if (error instanceof SyntaxError || error instanceof AccountingError) unreadable = true;
        else throw error; // Storage outages are retryable lookup failures, never "missing".
      }
    }
    if (rows.results.length < 20) break;
    const last = rows.results.at(-1)!;
    cursor = {created: (JSON.parse(last.value) as ReportJob).createdAt, key: last.key};
  }
  await ensureSnapshot();
  if (partial) return {...result, status: 'matched', match: partial, task: null};
  return {...result, status: result.task ? 'pending' : unreadable ? 'unreadable' : result.status};
}
const keyForTarget = (id: string) => 'reports:job:' + id;
