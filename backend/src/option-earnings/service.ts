import type {PositionsData} from '../ledger-view-types';
import {activeViewHead, pageView} from '../ledger-views';
import {AccessError} from '../access';
import {bindings} from '../storage/bindings';
import {evaluateContract, identifyIssuer, issuers, type SupportedTicker} from './domain';
import {fetchSchedule} from './sources';
import type {EarningsSchedule, OptionEarningsResponse} from './types';
import {nextEarningsRevision, commitEarningsSchedule} from './cache';

const inflight = new Map<string, Promise<EarningsSchedule>>();
let active = 0;
const queue: (() => void)[] = [];
async function bounded<T>(run: () => Promise<T>) {
  if (active >= 2) {
    if (queue.length >= 16) throw Error('EARNINGS_QUEUE_FULL');
    await new Promise<void>(resolve => queue.push(resolve));
  } else active++;
  try {return await run();}
  finally {const next = queue.shift(); if (next) next(); else active--;}
}

async function scheduleFor(ticker: SupportedTicker, refresh: boolean): Promise<EarningsSchedule> {
  // The issuer cache is independent of contract expiry and snapshot date.
  const key = 'option-earnings:v1:' + ticker;
  if (inflight.has(key)) return inflight.get(key)!;
  const run = (async () => {
    const db = bindings().db;
    const row = await db.prepare('SELECT value FROM app_state WHERE key=?').bind(key).first<{value: string}>();
    let old: EarningsSchedule | undefined;
    try {old = row ? JSON.parse(row.value) : undefined;} catch { /* Re-query malformed cache. */ }
    const ttl = old?.status === 'unavailable' ? 120000 : 15 * 60000;
    if (old && Date.now() - Date.parse(old.attemptedAt) < (refresh ? 10000 : ttl)) return old;
    let next: EarningsSchedule;
    const sourceRevision=await nextEarningsRevision(ticker,old?.sourceRevision??0);
    try {next = await bounded(() => fetchSchedule(ticker));}
    catch (error) {
      const config = issuers[ticker];
      next = {issuer: config.id, company: config.company, directory: config.directory, status: 'unavailable', event: null, checkedAt: null,
        attemptedAt: new Date().toISOString(), reason: '官方财报日程暂时无法核对，请稍后重试。',
        failureCode: error instanceof Error && /^SOURCE_[A-Z_0-9]+$/.test(error.message) ? error.message : 'SOURCE_UNAVAILABLE'};
    }
    return commitEarningsSchedule(ticker,{...next,sourceRevision});
  })().finally(() => inflight.delete(key));
  inflight.set(key, run);
  return run;
}

export async function readOptionEarnings(params: URLSearchParams): Promise<OptionEarningsResponse> {
  const snapshotId = params.get('snapshot'), ids = (params.get('conids') || '').split(',');
  if (!snapshotId || ids.length > 6 || new Set(ids).size !== ids.length || ids.some(id => !/^[1-9]\d{0,19}$/.test(id)) ||
    [...params.keys()].some(k => !['snapshot', 'conids', 'refresh'].includes(k)) ||
    (params.has('refresh') && params.get('refresh') !== '1')) throw new AccessError('INVALID_EARNINGS_REQUEST', 400, '仅可查询当前快照中 1 至 6 个持有中合约');
  const head = await activeViewHead(snapshotId);
  if (!head) throw new AccessError('SNAPSHOT_CHANGED', 409, '账户数据已更新，请刷新页面');
  const data = await pageView(head, new URLSearchParams({view: 'positions'})) as PositionsData;
  const holdings = data.latest.positions.filter(p => p.assetCategory === 'OPT' && Number(p.quantity) !== 0);
  if (ids.some(id => !holdings.some(p => p.conid === id))) throw new AccessError('UNKNOWN_OPEN_OPTION', 400, '只能查询当前持有中的期权合约');
  const rows = ids.map(id => holdings.find(p => p.conid === id)!);
  const identities = rows.map(row => {
    const identity = identifyIssuer(row);
    if (identity && holdings.some(other => other.underlyingConid === row.underlyingConid && other.underlyingSymbol !== row.underlyingSymbol)) return null;
    return identity;
  });
  const schedules = new Map<SupportedTicker, EarningsSchedule>();
  const tickers = [...new Set(identities.flatMap(identity => identity ? [identity.ticker] : []))];
  await Promise.all(tickers.map(async ticker => schedules.set(ticker, await scheduleFor(ticker, params.get('refresh') === '1'))));
  const evaluatedAt = new Date().toISOString();
  const items = rows.map((row, index) => {
    const identity = identities[index];
    const schedule: EarningsSchedule = identity ? schedules.get(identity.ticker)! : {
      issuer: '', company: row.underlyingSymbol || '标的公司', status: 'unsupported', event: null, checkedAt: null, attemptedAt: evaluatedAt,
      reason: '暂未接入该标的的官方发布日程，或合约标的身份未能核实。',
    };
    return evaluateContract(row, schedule, Date.parse(evaluatedAt));
  });
  await activeViewHead(snapshotId); // Do not return an in-flight response for a replaced snapshot.
  return {snapshotId, evaluatedAt, items};
}
