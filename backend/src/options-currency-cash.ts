import Decimal from 'decimal.js';
import type {Position, Row} from './accounting';
import type {PutReserveRow} from './options-summary';

export type OptionCurrencyCashRow = {
  currency: string;
  settled: string | null;
  putReserve: string | null;
  difference: string | null;
  issue: string | null;
};
export type OptionCurrencyComparison = {rows: OptionCurrencyCashRow[]; issue: string | null};

function amount(value: string | null | undefined, field: string): Decimal {
  if (value == null || value === '') throw Error(`缺少${field}`);
  try {
    const result = new Decimal(value);
    if (result.isFinite()) return result;
  } catch { /* report the unavailable amount below */ }
  throw Error(`${field}无效`);
}

// This compares two independently verified native-currency amounts. It does
// not allocate account-level accruals or turn unsettled receipts into cash.
export function compareOptionCurrencyCash(cash: Row[] | undefined, positions: Position[], reserves: PutReserveRow[]): OptionCurrencyComparison {
  const currencies = new Map(positions.map(position => [position.conid, position.currency]));
  const grouped = new Map<string, PutReserveRow[]>();
  let issue: string | null = null;
  for (const reserve of reserves) {
    const currency = currencies.get(reserve.conid) || '';
    if (!/^[A-Z]{3}$/.test(currency)) {
      issue = '接货义务的币种待核对';
      continue;
    }
    const group = grouped.get(currency) || [];
    group.push(reserve);
    grouped.set(currency, group);
  }
  if (reserves.length && cash?.some(row => !/^[A-Z]{3}$/.test(row.currency || ''))) issue = '现金明细的币种待核对';
  const rows = [...grouped].sort(([a], [b]) => a.localeCompare(b)).map(([currency, group]): OptionCurrencyCashRow => {
    const row: OptionCurrencyCashRow = {currency, settled: null, putReserve: null, difference: null, issue};
    try {
      const balances = cash?.filter(balance => balance.currency === currency);
      if (!balances?.length) throw Error(`缺少 ${currency} 已结算现金明细`);
      if (balances.length !== 1) throw Error(`${currency} 已结算现金明细重复`);
      row.settled = amount(balances[0].settled, `${currency} 已结算现金`).toFixed();
    } catch (error) {row.issue ||= (error as Error).message;}
    try {
      if (issue) throw Error(issue);
      let total = new Decimal(0);
      for (const reserve of group) {
        if (reserve.nativeAmount === null) throw Error(reserve.issue || `${currency} 接货预留待核对`);
        const native = amount(reserve.nativeAmount, `${currency} 接货预留`);
        if (native.lt(0)) throw Error(`${currency} 接货预留无效`);
        total = total.plus(native);
      }
      row.putReserve = total.toFixed();
    } catch (error) {row.issue ||= (error as Error).message;}
    if (!row.issue) row.difference = new Decimal(row.settled!).minus(row.putReserve!).toFixed();
    return row;
  });
  return {rows, issue};
}
