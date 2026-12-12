import Decimal from 'decimal.js';
import type {Day, Position} from '@backend/accounting';
import type {PositionsData, ViewHeader} from '@backend/ledger-view-types';
import type {PageReader} from '../data/page-reader';
import {usd} from './balances';

// The overview contains at most four stocks. The denominator and all constituent
// values must come from the same closing snapshot, including non-USD securities.
type Summary = ViewHeader & {latest: Pick<Day, 'date' | 'stockBase'>};
type Portfolio = Summary & {latest: Pick<Day, 'positions'>};
const D = Decimal.clone({precision: 40, rounding: Decimal.ROUND_HALF_EVEN});
const colors = ['#365fe4', '#00a596', '#8961c6', '#e69a25', '#bb4770', '#327897', '#718096'];
const limit = colors.length;

function amount(raw: string) {
  if (typeof raw !== 'string' || !/^[+-]?\d+(\.\d+)?$/.test(raw)) throw Error('股票估值不完整');
  return new D(raw);
}

export const stockMoney = (value: Decimal) => usd(value.toFixed());

function portion(amount: Decimal, total: Decimal) {
  const ratio = amount.div(total);
  const label = ratio.times(100).toFixed(1, Decimal.ROUND_HALF_UP);
  const percent = label === '0.0' && amount.gt(0) ? '<0.1%'
    : label === '100.0' && amount.lt(total) ? '>99.9%' : label + '%';
  return {ratio: ratio.toNumber(), percent};
}

export function stockWeights(overview: Summary, portfolio: Portfolio) {
  const {snapshotId, asOf, latest} = portfolio;
  if (!snapshotId || snapshotId !== overview.snapshotId || !asOf || asOf !== overview.asOf ||
      latest.date !== asOf || overview.latest.date !== asOf) throw Error('SNAPSHOT_CHANGED');

  const total = amount(latest.stockBase);
  const seen = new Set<string>();
  const holdings = latest.positions.filter(p => p.assetCategory === 'STK').map(position => {
    const value = amount(position.baseValue);
    const quantity = amount(position.quantity);
    if (!position.conid || !position.symbol || seen.has(position.conid) || (quantity.isZero() && !value.isZero()))
      throw Error('股票持仓明细不完整');
    seen.add(position.conid);
    return {position, value, quantity};
  }).filter(row => !row.quantity.isZero());
  const sum = holdings.reduce((acc, row) => acc.plus(row.value), new D(0));
  if (!sum.eq(total) || !total.eq(amount(overview.latest.stockBase))) throw Error('股票市值与持仓合计不符');

  const note = !holdings.length ? '暂无股票或 ETF 持仓'
    : holdings.some(row => row.quantity.lt(0) || row.value.lt(0)) ? '含空头或负市值，仅列示股票市值（USD）'
    : total.isZero() ? '股票市值合计为零，暂无占比' : null;
  const rows = holdings.sort((a, b) => b.value.cmp(a.value) || a.position.conid.localeCompare(b.position.conid))
    .map(({position, value, quantity}) => ({
      position, value, short: quantity.lt(0),
      ...(!note ? portion(value, total) : {ratio: null, percent: null}),
    }));
  const split = rows.length > limit ? limit - 1 : rows.length;
  const primary = rows.slice(0, split).map((row, i) => ({...row, fill: colors[i]}));
  const extra = rows.slice(split);
  const remainder = extra.reduce((acc, row) => acc.plus(row.value), new D(0));
  const other = extra.length && !note ? {...portion(remainder, total), value: remainder, fill: colors[split]} : null;
  const slices: {ratio: number; fill: string; position: Position | null}[] = [];
  if (!note) {
    for (const {position, ratio, fill} of primary) if (ratio != null && ratio > 0) slices.push({position, ratio, fill});
    if (other && other.ratio > 0) slices.push({position: null, ratio: other.ratio, fill: other.fill});
  }
  return {total, note, primary, extra, other, slices};
}

export type StockWeights = ReturnType<typeof stockWeights>;

export async function readStockWeights(reader: Pick<PageReader, 'read'>, overview: Summary, signal: AbortSignal) {
  const portfolio = await reader.read<PositionsData>(new URLSearchParams({view: 'positions'}), overview.snapshotId, signal);
  return stockWeights(overview, portfolio);
}
