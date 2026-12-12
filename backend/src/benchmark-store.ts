import {AccountingError} from './accounting';
import {sha256} from './storage/hash';
import {BENCHMARKS, buildBenchmarkSeries, validateBenchmarkBatch, type BenchmarkSeries, type BenchmarkSymbol, type BenchmarkView} from './benchmarks';
import {calendarDay, dateAt} from './performance-dates';
import {bindings} from './storage/bindings';
import {currentSnapshot, currentHeader} from './storage/snapshots';

type Entry = {key: string | null; version: string | null; collectedAt: string; start: string; through: string; issue: string | null};
type Manifest = Partial<Record<BenchmarkSymbol, Entry>>;
async function manifestValue() {
  const {db} = bindings();
  const row = await db.prepare("SELECT value FROM app_state WHERE key='benchmark_history'").first<{value: string}>();
  return row?.value ?? null;
}
export async function benchmarkPlan() {
  const head=await currentHeader();
  if(!head) return null;
  const first=head.period_start || (await currentSnapshot())?.data.days[0]?.date;
  if(!first) return null;
  const end=head.as_of;
  const start = dateAt(calendarDay(first) - 40);
  const manifest: Manifest = JSON.parse(await manifestValue() || '{}');
  return {version: 1, symbols: BENCHMARKS, start, end, needsUpdate: BENCHMARKS.some(symbol => {
    const e = manifest[symbol];
    return !e?.key || e.start > start || e.through < end || Date.now() - Date.parse(e.collectedAt) > 21600000;
  })};
}
export async function readBenchmarks(): Promise<BenchmarkView> {
  const manifest: Manifest = JSON.parse(await manifestValue() || '{}'), result: BenchmarkView = {series: {}, issues: {}};
  const {bucket} = bindings();
  await Promise.all(BENCHMARKS.map(async symbol => {
    const entry = manifest[symbol];
    if (entry?.issue) result.issues[symbol] = entry.key ? '使用上次完整基准数据，本次更新未通过核验' : entry.issue;
    if (!entry?.key) return;
    try {
      const object = await bucket.get(entry.key);
      if (!object) throw Error();
      const series = await object.json<BenchmarkSeries>();
      if (series.symbol !== symbol || series.version !== entry.version) throw Error();
      result.series[symbol] = series;
    } catch {result.issues[symbol] = '基准缓存暂不可读取';}
  }));
  return result;
}
export async function ingestBenchmarks(input: unknown) {
  const {db, bucket} = bindings();
  const bytes = new TextEncoder().encode(JSON.stringify(input)), version = await sha256(bytes);
  // Immutable raw response remains available even when a company action or a
  // missing trading session prevents a new version from being published.
  await bucket.put(`benchmarks/raw/${version}.json`, bytes, {httpMetadata: {contentType: 'application/json'}});
  try {validateBenchmarkBatch(input);} catch (error) {throw new AccountingError('INVALID_BENCHMARK', error instanceof Error ? error.message : '基准格式无效');}
  const updates: Partial<Record<BenchmarkSymbol, {entry: Entry; series?: BenchmarkSeries}>> = {};
  for (const symbol of BENCHMARKS) {
    try {
      const series = buildBenchmarkSeries(input, symbol, version);
      const key = `benchmarks/validated/${version}-${symbol}.json`;
      await bucket.put(key, JSON.stringify(series), {httpMetadata: {contentType: 'application/json'}});
      updates[symbol] = {series, entry: {key, version, collectedAt: input.collectedAt, start: input.calendar.start, through: series.through, issue: null}};
    } catch (error) {
      updates[symbol] = {entry: {key: null, version: null, collectedAt: input.collectedAt, start: input.calendar.start, through: '',
        issue: error instanceof Error ? error.message : '基准核验未通过'}};
    }
  }
  for (let retry = 0; retry < 3; retry++) {
    const previous = await manifestValue(), manifest: Manifest = JSON.parse(previous || '{}');
    for (const symbol of BENCHMARKS) {
      const update = updates[symbol]!, old = manifest[symbol];
      if (old && Date.parse(old.collectedAt) >= Date.parse(update.entry.collectedAt)) continue;
      if (old?.key && (!update.series || update.entry.start > old.start || update.entry.through < old.through)) {
        manifest[symbol] = {...old, collectedAt: update.entry.collectedAt, issue: update.entry.issue || '新版本覆盖不足，保留完整缓存'};
      } else manifest[symbol] = update.entry;
    }
    const value = JSON.stringify(manifest);
    const committed = previous === null
      ? await db.prepare("INSERT OR IGNORE INTO app_state(key,value) VALUES('benchmark_history',?) RETURNING value").bind(value).first()
      : await db.prepare("UPDATE app_state SET value=? WHERE key='benchmark_history' AND value=? RETURNING value").bind(value, previous).first();
    if (committed) return {accepted: true, series: Object.fromEntries(BENCHMARKS.map(symbol => [symbol, {available: !!manifest[symbol]?.key, issue: manifest[symbol]?.issue ?? null}]))};
  }
  throw new AccountingError('BENCHMARK_UPDATE_CONFLICT', '基准正在更新，请重试');
}
