import Decimal from 'decimal.js';
import {AccountingError} from './accounting-error';
import type {Row} from './accounting';
import {calendarDay} from './performance-dates';

type Node = Record<string, unknown>;
const list = (node: Node, section: string, tag: string): Row[] => {
  const value = (node[section] as Node)?.[tag];
  return !value ? [] : (Array.isArray(value) ? value : [value]) as Row[];
};
function numeric(value: string | undefined) {
  if(value!==undefined&&typeof value!=='string')throw new AccountingError('INVALID_NUMBER','日报包含无效数值类型');
  if (value === undefined || value.trim() === '') return null;
  try {const n = new Decimal(value); if (n.isFinite()) return n;} catch { /* below */ }
  throw new AccountingError('INVALID_NUMBER', '日报包含无效数值');
}
export function dailyDate(value: string) {
  try {return calendarDay(value);} catch {throw new AccountingError('INVALID_DAILY_DATE', '日报包含无效日期');}
}
export const effectiveFxDate = (rate: Row, statementDate: string) => rate.reportDate || statementDate;

// The daily-2 storage format preserves the original presence of reportDate.
// Only compare effective dates here, including for already archived rows.
export function overlapNode(node: Node, date: string): Node {
  const rates = list(node, 'ConversionRates', 'ConversionRate');
  if (!rates.length) return node;
  return {...node, ConversionRates: {ConversionRate: rates.map(row => ({
    reportDate: effectiveFxDate(row, date), ...withoutReportDate(row),
  }))}};
}
function withoutReportDate({reportDate: _, ...fields}: Row) {return fields;}
export function sourceDate(value:string) {
  const match=/^(\d{8})(?:;([01]\d|2[0-3])[0-5]\d[0-5]\d)?$/.exec(value);
  if(!match)throw new AccountingError('INVALID_DAILY_DATE','报表日期或记录时间格式无效');
  dailyDate(match[1]);return match[1];
}
export function dailyTwr(value: string | undefined) {
  if(value!==undefined&&typeof value!=='string')throw new AccountingError('INVALID_DAILY_TWR','日报日收益率类型无效');
  if (value === undefined || value.trim() === '') throw new AccountingError('MISSING_DAILY_TWR', '日报缺少日收益率 twr');
  let rate: Decimal;
  try {rate = new Decimal(value); if (!rate.isFinite()) throw Error();}
  catch {throw new AccountingError('INVALID_DAILY_TWR', '日报日收益率无效');}
  if (rate.lt(-100)) throw new AccountingError('UNSUPPORTED_DAILY_TWR', '日收益率低于 −100%，当前产品尚未覆盖');
  return rate;
}
export function executionRealized(trade: Row) {
  const value = trade.fifoPnlRealized;
  if(value!==undefined&&typeof value!=='string')throw new AccountingError('INVALID_EXECUTION_PNL','证券成交 fifoPnlRealized 类型无效');
  if (value === undefined || value.trim() === '') throw new AccountingError('MISSING_EXECUTION_PNL', '证券成交缺少原始 fifoPnlRealized');
  try {const pnl = new Decimal(value); if (pnl.isFinite()) return pnl;} catch { /* below */ }
  throw new AccountingError('INVALID_EXECUTION_PNL', '证券成交 fifoPnlRealized 无效');
}
export function validateDaily(node: Node, date: string) {
  dailyDate(date);
  validateDailyRows(node, date);
  dailyTwr((node.ChangeInNAV as Row)?.twr);
  for (const [section, tag, keys] of [
    ['EquitySummaryInBase', 'EquitySummaryByReportDateInBase', ['reportDate']],
    ['Trades', 'Trade', ['tradeDate', 'reportDate', 'settleDateTarget']],
    ['CashTransactions', 'CashTransaction', ['reportDate', 'settleDate']],
    ['ConversionRates', 'ConversionRate', ['reportDate']],
    ['OptionEAE', 'OptionEAE', ['date']],
  ] as const) for (const row of list(node, section, tag)) {
    for (const key of keys) if (row[key] !== undefined && row[key] !== '') dailyDate(row[key]);
    if (row.dateTime) sourceDate(row.dateTime);
  }
  for (const [index, trade] of list(node, 'Trades', 'Trade').entries()) {
    if (['STK', 'OPT'].includes(trade.assetCategory)) {
      if (trade.levelOfDetail !== 'EXECUTION') throw new AccountingError('TRADE_GRAIN', 'Trades 必须使用 EXECUTION 明细');
      try {executionRealized(trade);} catch (e) {
        if (e instanceof AccountingError) throw new AccountingError(e.code, `${date} Trades 行 ${index + 1} ${e.message}`);
        throw e;
      }
    }
  }
}
// Duplicated summaries have no documented additive grain. Even equal rows stay
// isolated until that grain is established; never silently pick first or last.
export function validateDailyRows(node: Node, date: string) {
  const groups: {section: string; tag: string; rows: Row[]; key: (r: Row) => string; fields: string[]}[] = [
    {section: 'CashReport', tag: 'CashReportCurrency', rows: list(node, 'CashReport', 'CashReportCurrency'),
      key: r => `${r.levelOfDetail}:${r.currency}`, fields: ['startingCash', 'endingCash', 'endingSettledCash']},
    {section: 'EquitySummaryInBase', tag: 'EquitySummaryByReportDateInBase', rows: list(node, 'EquitySummaryInBase', 'EquitySummaryByReportDateInBase'),
      key: r => r.reportDate, fields: ['total', 'dividendAccruals', 'interestAccruals', 'slbCashCollateral', 'slbDirectSecuritiesLent']},
    {section: 'OpenPositions', tag: 'OpenPosition', rows: list(node, 'OpenPositions', 'OpenPosition').filter(r => r.levelOfDetail === 'SUMMARY'),
      key: r => r.conid, fields: ['position', 'multiplier', 'markPrice', 'costBasisMoney', 'positionValue', 'fifoPnlUnrealized', 'fxRateToBase']},
    {section: 'ConversionRates', tag: 'ConversionRate', rows: list(node, 'ConversionRates', 'ConversionRate'),
      key: r => `${effectiveFxDate(r, date)}:${r.fromCurrency}:${r.toCurrency}`, fields: ['rate']},
  ];
  for (const group of groups) {
    const seen = new Map<string, {row: Row; index: number}>();
    for (const [index, row] of group.rows.entries()) {
      const previous = seen.get(group.key(row));
      const values = group.fields.map(field => numeric(row[field]));
      if (previous) {
        const conflict = group.fields.filter((field, i) => {
          const prior = numeric(previous.row[field]), next = values[i];
          return prior === null ? next !== null : next === null || !prior.eq(next);
        });
        if (group.section === 'OpenPositions' && row.currency !== previous.row.currency) conflict.push('currency');
        throw new AccountingError(conflict.length ? 'DAILY_ROW_CONFLICT' : 'DAILY_ROW_DUPLICATE',
          `${date} ${group.section}/${group.tag} 行 ${previous.index + 1}、${index + 1} ${conflict.length ? '冲突字段 ' + conflict.join(',') : '重复汇总粒度待核查'}`);
      }
      seen.set(group.key(row), {row, index});
    }
  }
}
