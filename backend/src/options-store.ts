import {env} from 'cloudflare:workers';
import type {Row, Snapshot} from './accounting';
import {bindings} from './storage/bindings';
import {summarizeOptions, type OptionsSummary} from './options-summary';
import {readOptionSource} from './options-source';
import type {PositionAverageCosts} from './position-average-cost';

let cached: {key: string; result: OptionsSummary} | undefined;

// Read missing contract metadata and FX executions without republishing or
// changing the active snapshot. Successful results are cached by snapshot.
export async function optionsSummary(current: {id: string; data: Snapshot}, averageCosts: PositionAverageCosts) {
  const preference = env.OPTION_CASH_EQUIVALENTS || '';
  const key = current.id + ':' + preference;
  if (cached?.key === key) return cached.result;
  const {data} = current, last = data.days.at(-1);
  const pendingIds = new Set(data.cashEvents.filter(e => e.type === 'FX trade' && last && e.settleDate > last.date).map(e => e.transactionID));
  const executions = new Map<string, Row>();
  const instruments: Row[] = [];
  try {
    if (last && (pendingIds.size || last.positions.some(p => p.assetCategory === 'OPT' && Number(p.quantity) < 0 && p.putCall !== 'C'))) {
      const {db, bucket} = bindings();
      for (const source of data.sources) {
        const meta = await db.prepare('SELECT name,object_key FROM sources WHERE hash=?').bind(source.hash).first<{name: string; object_key: string}>();
        const object = meta && await bucket.get(meta.object_key);
        if (!object) throw Error('期权现金核验所需的原始报表暂不可读取');
        const details = await readOptionSource(new Uint8Array(await object.arrayBuffer()), meta!.name, source.hash, last.date);
        instruments.push(...details.instruments);
        for (const trade of details.trades) {
          if (!pendingIds.has(trade.tradeID)) continue;
          const previous = executions.get(trade.tradeID);
          if (previous && JSON.stringify(previous) !== JSON.stringify(trade)) throw Error('换汇原始成交冲突');
          executions.set(trade.tradeID, trade);
        }
      }
    }
    const result = summarizeOptions(data, preference.split(','), [...executions.values()], instruments, averageCosts);
    if (!result.cash.issue && !result.realized.issue && !result.unrealized.issue) cached = {key, result};
    return result;
  } catch (error) {
    const result = summarizeOptions(data, preference.split(','), [], [], averageCosts);
    result.cash.issue = error instanceof Error ? error.message : '现金明细暂不可读取';
    result.cash.remaining = null;
    result.cash.currencyComparison = null;
    // A source read failure cannot establish that individual instruments lack metadata.
    if (result.cash.reserveRows?.length) {
      result.cash.reserveRows = null;
      result.cash.putReserve = null;
    }
    return result;
  }
}
