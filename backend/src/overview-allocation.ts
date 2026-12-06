import DecimalJs from 'decimal.js';
import type {Snapshot} from './accounting';

const D = DecimalJs.clone({precision: 40, rounding: DecimalJs.ROUND_HALF_EVEN});
export type AllocationItem = {id: string; label: string; kind: 'security' | 'other' | 'cash' | 'accrual'; value: string; weight: string | null};
export type AllocationSummary = {date: string; currency: 'USD'; securityCount: number; mode: 'donut' | 'signed' | 'unavailable'; items: AllocationItem[]; issue: string | null};
const amount = (s: string) => {if (typeof s !== 'string' || !s || !new D(s).isFinite()) throw Error('持仓估值不完整'); return new D(s);};

// A read-only view of the validated closing balance. Never infer cash as the
// residual, omit accruals, or discard the signs of liabilities.
export function summarizeAllocation(snapshot: Pick<Snapshot, 'status' | 'days'>): AllocationSummary {
  const day = snapshot.days.at(-1);
  const result: AllocationSummary = {date: day?.date || '', currency: 'USD', securityCount: 0, mode: 'unavailable', items: [], issue: null};
  try {
    if (snapshot.status !== 'passed' || !day) throw Error('缺少已核验的持仓快照');
    const nav = amount(day.nav), securities = new Map<string, AllocationItem>();
    let negative = false;
    for (const p of day.positions) {
      if (amount(p.quantity).isZero()) continue;
      if (!p.conid || !p.symbol) throw Error('持仓标识不完整');
      const value = amount(p.baseValue);
      negative ||= value.lt(0) || amount(p.quantity).lt(0);
      const previous = securities.get(p.conid);
      securities.set(p.conid, {id: p.conid, label: p.currency === 'HKD' && /^\d+$/.test(p.symbol) ? p.symbol.padStart(5, '0') : p.symbol,
        kind: 'security', value: value.plus(previous?.value || 0).toFixed(), weight: null});
    }
    result.securityCount = securities.size;
    let items = [...securities.values()].sort((a, b) => amount(b.value).abs().cmp(amount(a.value).abs()) || a.id.localeCompare(b.id));
    const cashRows = day.cash.filter(row => row.currency !== 'BASE_SUMMARY').map(row => {
      const raw = amount(row.balance), rate = row.currency === 'USD' ? new D(1) : amount(day.rates[row.currency]);
      if (!rate.gt(0)) throw Error('现金折算汇率无效');
      negative ||= raw.lt(0);
      return {id: 'cash-' + row.currency, label: '现金 · ' + row.currency, kind: 'cash' as const, value: raw.times(rate).toFixed(), weight: null};
    });
    const cash = amount(day.cashBase);
    if (D.sum(0, ...cashRows.map(row => row.value)).minus(cash).abs().gt('.01')) throw Error('现金分项与快照合计不一致');
    if (cashRows.some(row => amount(row.value).lt(0))) items.push(...cashRows.filter(row => !amount(row.value).isZero()));
    else if (!cash.isZero()) items.push({id: 'cash', label: '现金', kind: 'cash', value: cash.toFixed(), weight: null});
    for (const [id, label, value] of [['dividend-accrual', '应计股息', day.dividendAccrual], ['interest-accrual', '应计利息', day.interestAccrual]]) {
      const n = amount(value); negative ||= n.lt(0);
      if (!n.isZero()) items.push({id, label, kind: 'accrual', value: n.toFixed(), weight: null});
    }
    if (D.sum(0, ...items.map(item => item.value)).minus(nav).abs().gt('.01')) throw Error('分布与账户净资产未核对一致');
    if (!nav.gt(0)) throw Error('净资产非正，暂不展示资产占比');
    // Keep signed positions individually visible. Only long-only portfolios can
    // group the small tail, with exact values retained in the server total.
    if (!negative && securities.size > 6) {
      const ordered = items.filter(item => item.kind === 'security');
      items = [...ordered.slice(0, 6), {id: 'other', label: `其他 ${ordered.length - 6} 只`, kind: 'other',
        value: D.sum(...ordered.slice(6).map(item => item.value)).toFixed(), weight: null}, ...items.filter(item => item.kind !== 'security')];
    }
    result.items = items.map(item => ({...item, weight: amount(item.value).div(nav).times(100).toFixed()}));
    result.mode = negative ? 'signed' : 'donut';
    result.issue = negative ? '含空头、负现金或应计负债，按净资产展示带符号占比。' : null;
  } catch (error) {result.items = []; result.issue = error instanceof Error ? error.message : '持仓分布暂不可用';}
  return result;
}
