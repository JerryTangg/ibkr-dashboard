import DecimalJs from 'decimal.js';
import type {Row} from './accounting';

const D = DecimalJs.clone({precision: 40, rounding: DecimalJs.ROUND_HALF_EVEN});
const internalTypes = new Set(['Dividends', 'Payment In Lieu Of Dividends', 'Withholding Tax',
  'Broker Interest Paid', 'Broker Interest Received', 'Other Fees']);
export function isKnownCashType(type: string) {
  return type === 'Deposits/Withdrawals' || internalTypes.has(type);
}
export class FlowError extends Error {
  constructor(public code: string, message: string) {super(message);}
}
function amount(value: string | undefined) {
  try {
    if (!value?.trim()) throw Error();
    const n = new D(value);
    if (!n.isFinite()) throw Error();
    return n;
  } catch {throw new FlowError('INVALID_EXTERNAL_FLOW', '入出金缺少有效金额或汇率');}
}
export function externalNetFlow(date: string, currency: string, transactions: Row[] | undefined): string {
  if (!transactions) throw new FlowError('MISSING_CASH_SECTION', '缺少现金流水区段');
  const seen = new Set<string>();
  let total = new D(0);
  for (const row of transactions) {
    if (row.transactionID && seen.has(row.transactionID)) throw new FlowError('DUPLICATE_CASH', '发现重复现金流水 ID');
    if (row.transactionID) seen.add(row.transactionID);
    if (row.reportDate && row.reportDate !== date) throw new FlowError('CASH_REPORT_DATE', '现金流水与所属日报日期不一致');
    if (!isKnownCashType(row.type)) throw new FlowError('UNKNOWN_CASH_TYPE', '现金流水类型尚未核验');
    if (internalTypes.has(row.type)) continue;
    if (!row.currency) throw new FlowError('EXTERNAL_FLOW_CURRENCY', '入出金缺少币种');
    const fx = row.currency === currency ? new D(1) : amount(row.fxRateToBase);
    if (fx.lte(0)) throw new FlowError('INVALID_EXTERNAL_FLOW', '入出金汇率必须大于零');
    total = total.plus(amount(row.amount).times(fx));
  }
  return total.toFixed();
}
export function flowMatches(calculated: string, reported: string | undefined) {
  return amount(calculated).minus(amount(reported)).abs().lte('0.01');
}
