import {AccessError} from '../access';
import {activeViewHead, optionInstrumentsView, positionsView} from '../ledger-views';
import {bindings} from '../storage/bindings';
import {currentSnapshot, type SnapshotHeader} from '../storage/snapshots';
import {readOptionSource} from '../options-source';
import {batchSchema, valueMarket} from '../market';
import {savedList} from '../watchlist/store';
import {readQuotes} from '../watchlist/quotes';
import type {Row} from '../accounting';
import {evaluateStrikeDistance} from './domain';
import type {StrikeDistanceResponse} from './types';

let metadataCache: {id: string; rows: Row[]} | undefined;
async function instruments(head: SnapshotHeader) {
  if (metadataCache?.id === head.id) return metadataCache.rows;
  let rows = await optionInstrumentsView(head);
  // Older v2 contexts intentionally kept fewer SecurityInfo fields. Recover
  // listing identity from their own hash-verified source, without rewriting the
  // manifest or substituting a current directory for missing report identity.
  if (rows.some(r => r.assetCategory === 'OPT' && !Object.hasOwn(r, 'underlyingListingExchange'))) {
    const snapshot = await currentSnapshot(head.id);
    if (!snapshot) throw Error('CONTRACT_SOURCE_MISSING');
    const recovered: Row[] = [];
    for (const source of snapshot.data.sources) {
      const meta = await bindings().db.prepare('SELECT name,object_key FROM sources WHERE hash=?').bind(source.hash).first<{name: string; object_key: string}>();
      const object = meta && await bindings().bucket.get(meta.object_key);
      if (!object) throw Error('CONTRACT_SOURCE_MISSING');
      recovered.push(...(await readOptionSource(new Uint8Array(await object.arrayBuffer()), meta!.name, source.hash, head.as_of)).instruments);
    }
    rows = recovered;
  }
  metadataCache = {id: head.id, rows};
  return rows;
}

export async function readStrikeDistances(owner: string, params: URLSearchParams): Promise<StrikeDistanceResponse> {
  const snapshotId = params.get('snapshot'), ids = (params.get('conids') || '').split(',');
  if (!snapshotId || snapshotId.length > 100 || ids.length > 20 || new Set(ids).size !== ids.length ||
    ids.some(id => !/^[1-9]\d{0,19}$/.test(id)) || [...params.keys()].some(k => !['snapshot', 'conids'].includes(k) || params.getAll(k).length !== 1))
    throw new AccessError('INVALID_STRIKE_DISTANCE_REQUEST', 400, '仅可查询当前快照中 1 至 20 个持有中合约');
  const head = await activeViewHead(snapshotId);
  if (!head) throw new AccessError('SNAPSHOT_CHANGED', 409, '账户数据已更新，请刷新页面');
  const data = await positionsView(head), positions = data.latest.positions;
  const holdings = positions.filter(p => p.assetCategory === 'OPT' && Number(p.quantity) !== 0);
  if (ids.some(id => !holdings.some(p => p.conid === id))) throw new AccessError('UNKNOWN_OPEN_OPTION', 400, '只能查询当前持有中的期权合约');
  // Source failures are independent. A failed collector or watchlist read must
  // not conceal a verified report mark for an individually bound stock.
  const results = await Promise.allSettled([
    instruments(head),
    bindings().db.prepare("SELECT value FROM app_state WHERE key='market_quotes'").first<{value: string}>(),
    (async () => {const list = await savedList(owner), quotes = await readQuotes(list.items);
      return {...list, items: list.items.map(i => ({...i, quote: quotes.get(i.id)!}))};})(),
  ]);
  const [metadata, marketResult, watchResult] = results, sourceIssues: string[] = [];
  const now = Date.now();
  let market = null;
  try {
    if (marketResult.status !== 'fulfilled') throw Error();
    const batch = marketResult.value ? batchSchema.parse(JSON.parse(marketResult.value.value)) : null;
    market = valueMarket(snapshotId, {period: [head.period_start || head.as_of, head.as_of], days: [data.latest], averageCosts: data.averageCosts}, batch, now);
  } catch {sourceIssues.push('持仓行情暂时无法读取。');}
  if (watchResult.status !== 'fulfilled') sourceIssues.push('自选行情暂时无法读取。');
  const items = ids.map(id => evaluateStrikeDistance(holdings.find(p => p.conid === id)!, {
    snapshotId, reportDate: data.latest.date, positions, now, market, sourceIssues,
    instruments: metadata.status === 'fulfilled' ? metadata.value : [],
    ...(metadata.status === 'rejected' ? {metadataIssue: '合约原始交割资料暂时无法核对，请稍后重试。'} : {}),
    watchlist: watchResult.status === 'fulfilled' ? watchResult.value.items : [],
  }));
  await activeViewHead(snapshotId);
  if (watchResult.status === 'fulfilled' && (await savedList(owner)).revision !== watchResult.value.revision)
    throw new AccessError('LIST_CHANGED', 409, '自选已更新，正在重新核对标的报价');
  return {snapshotId, evaluatedAt: new Date(now).toISOString(), items};
}
