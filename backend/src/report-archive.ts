import {waitUntil} from 'cloudflare:workers';
import {AccountingError} from './accounting';
import {sha256} from './storage/hash';
import {bindings} from './storage/bindings';
import {REPORT_VIEW_VERSION, readReportXml, reportMetadata, type ReadableReport, type ReportMetadata, type ReportRange} from './reports';

export async function archiveReportSource(text: string, range: ReportRange) {
  const {db, bucket} = bindings(), bytes = new TextEncoder().encode(text), hash = await sha256(bytes);
  const key = `sources/${hash}.xml`;
  const existing = await bucket.head(key);
  const stored = existing ?? await bucket.put(key, bytes, {
    onlyIf: {etagDoesNotMatch: '*'}, sha256: hash, httpMetadata: {contentType: 'application/xml'},
  });
  await db.prepare('INSERT OR IGNORE INTO sources(hash,name,size,object_key,uploaded_at) VALUES(?,?,?,?,?)')
    .bind(hash, `IBKR_REPORT_${range.from}_${range.to}.xml`, bytes.length, key, new Date().toISOString()).run();
  // New objects carry an R2-verified SHA-256. Older uploads or a concurrent
  // conditional write are verified from the stored body before analysis.
  return {hash, verifiedText: stored?.checksums.toJSON().sha256 === hash ? text : undefined};
}

export async function readReportSource(hash: string) {
  const source = await bindings().bucket.get(`sources/${hash}.xml`);
  if (!source) throw new AccountingError('REPORT_SOURCE_MISSING', '原始报表暂不可读取');
  const text = await source.text();
  if (await sha256(new TextEncoder().encode(text)) !== hash) throw new AccountingError('REPORT_SOURCE_HASH', '原始报表校验失败');
  return text;
}

const fullKey = (id: string) => `reports/v${REPORT_VIEW_VERSION}/${id}.json`;
const overviewKey = (id: string) => `reports/v${REPORT_VIEW_VERSION}/${id}.overview.json`;
const jsonOptions = {httpMetadata: {contentType: 'application/json'}};
let cached: {id: string; report: ReadableReport} | undefined;
function currentView(report:ReportMetadata,hash:string|null,range:ReportRange) {
  return report?.version===REPORT_VIEW_VERSION&&report.hash===hash&&report.requested?.from===range.from&&report.requested.to===range.to&&
    typeof report.overview?.openingDate==='string'&&report.overview.openingBasis==='previous-calendar-day';
}

export async function archiveReportView(id: string, report: ReadableReport) {
  const {bucket} = bindings();
  await Promise.all([
    bucket.put(fullKey(id), JSON.stringify(report), jsonOptions),
    bucket.put(overviewKey(id), JSON.stringify(reportMetadata(report)), jsonOptions),
  ]);
}

export async function readArchivedReport(id: string, hash: string | null, range: ReportRange, readOnly = false) {
  if (cached?.id === id&&currentView(cached.report,hash,range)) return cached.report;
  const {bucket} = bindings();
  const object = await bucket.get(fullKey(id));
  let report: ReadableReport;
  const existing=object?await object.json<ReadableReport>():null;
  if(existing&&currentView(existing,hash,range))report=existing;
  else {
    // Rebuild older reading versions from their immutable source on first access.
    if (!hash) throw new AccountingError('REPORT_SOURCE_MISSING', '缺少原始报表摘要');
    report = await readReportXml(await readReportSource(hash), {from: range.from, to: range.to});
    if (!readOnly) await bucket.put(fullKey(id), JSON.stringify(report), jsonOptions);
  }
  // In-memory reconstruction during a chart lookup must not suppress the
  // normal archive upgrade on the next explicit independent read.
  if (!readOnly) cached = {id, report};
  return report;
}

export async function readArchivedOverview(id: string, hash: string | null, range: ReportRange, readOnly = false) {
  if (cached?.id === id&&currentView(cached.report,hash,range)) return reportMetadata(cached.report);
  const {bucket} = bindings(), compact = await bucket.get(overviewKey(id));
  if (compact) {const metadata=await compact.json<ReportMetadata>();if(currentView(metadata,hash,range))return metadata;}
  // Legacy reports have just the immutable full JSON. Populate the small
  // overview on first use so subsequent cold opens also skip the rows.
  const metadata = reportMetadata(await readArchivedReport(id, hash, range, readOnly));
  if (!readOnly) waitUntil(bucket.put(overviewKey(id), JSON.stringify(metadata), jsonOptions));
  return metadata;
}

export async function hasMatchingArchivedView(id: string, hash: string, range: ReportRange) {
  if (!await bindings().bucket.head(fullKey(id))) return false;
  try {
    const metadata = await readArchivedOverview(id, hash, range);
    return metadata?.version === REPORT_VIEW_VERSION && metadata.hash === hash &&
      metadata.requested?.from === range.from && metadata.requested.to === range.to;
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof AccountingError && error.code === 'REPORT_VIEW_MISSING') return false;
    throw error;
  }
}
