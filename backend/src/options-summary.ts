import Decimal from 'decimal.js';
import type {Day, Position, Row, Snapshot} from './accounting';
import type {PositionAverageCosts} from './position-average-cost';
import {calendarDay} from './performance-dates';
import {compareOptionCurrencyCash, type OptionCurrencyComparison} from './options-currency-cash';
export type {OptionCurrencyComparison, OptionCurrencyCashRow} from './options-currency-cash';

export type CurrencyAmount = {currency: string; amount: string};
export type OptionEarnings = {amount: string | null; currencies: CurrencyAmount[]; issue: string | null};
export type PutReserveRow = {
  conid: string; expiry: string; nativeAmount: string | null; usdAmount: string | null; issue: string | null;
};
export type OptionsSummary = {
  asOf: string; currency: 'USD';
  cash: {amount: string | null; settled: string | null; pendingDebits: string | null; accruedDebits: string | null;
    equivalents: {symbol: string; amount: string}[]; putReserve: string | null; reserveRows: PutReserveRow[] | null;
    currencyComparison: OptionCurrencyComparison | null;
    remaining: string | null; issue: string | null};
  unrealized: OptionEarnings; realized: OptionEarnings;
};

const zero = () => new Decimal(0);
function number(value: string | undefined, field: string): Decimal {
  if (value === undefined || value === '') throw Error(`缺少${field}`);
  try {const n = new Decimal(value); if (n.isFinite()) return n;} catch { /* reject, never fill */ }
  throw Error(`${field}无效`);
}
function rate(day: Pick<Day, 'rates'>, currency: string) {
  const n = number(day.rates[currency], `${currency} 汇率`);
  if (n.lte(0)) throw Error(`${currency} 汇率无效`);
  return n;
}
const issue = (error: unknown) => error instanceof Error ? error.message : '汇总暂不可用';
const add = (map: Map<string, Decimal>, currency: string, amount: Decimal) => map.set(currency, (map.get(currency) ?? zero()).plus(amount));
const currencyRows = (map: Map<string, Decimal>) => [...map].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => ({currency, amount: amount.toFixed()}));

function nativePutReserve(p: Position, q: Decimal, instruments: Row[]) {
  if (p.putCall !== 'P') throw Error('期权方向待核对');
  if (!q.isInteger()) throw Error('卖出张数不是整数');
  if (!p.underlyingConid || !p.underlyingSymbol) throw Error('缺少标的证券资料');
  const multiplier = number(p.multiplier, '合约乘数'), strike = number(p.strike, '行权价');
  if (!multiplier.isInteger() || multiplier.lte(0)) throw Error('合约乘数无效');
  if (strike.lte(0)) throw Error('行权价无效');
  if (!['USD', 'HKD'].includes(p.currency)) throw Error('合约币种尚未核验');
  const nonstandard = (r: Row) => (r.subCategory && r.subCategory !== 'P') || /adjust|non.?standard/i.test(r.description || '');
  if (nonstandard(p) || (p.currency === 'USD' && !(p.symbol?.startsWith(p.underlyingSymbol) && /^\s+\d{6}P\d{8}$/.test(p.symbol.slice(p.underlyingSymbol.length))))) {
    throw Error('非标准合约或合约代码待核对');
  }
  if (!instruments.length) throw Error('缺少合约交割资料');
  for (const row of instruments) {
    if (row.underlyingCategory !== 'STK' || row.settlementPolicyMethod !== 'Delivery') throw Error('股票实物交割方式未确认');
    if (nonstandard(row)) throw Error('交割资料标记为非标准合约');
    if (['assetCategory', 'symbol', 'currency', 'underlyingConid', 'underlyingSymbol', 'expiry', 'putCall'].some(key => row[key] !== p[key])
      || !number(row.multiplier, '资料中的乘数').eq(multiplier) || !number(row.strike, '资料中的行权价').eq(strike)) {
      throw Error('合约交割资料与持仓不一致');
    }
  }
  return q.abs().times(multiplier).times(strike);
}

function putReserveRows(positions: Position[], rates: Day['rates'], instruments: Row[]) {
  const byConid = new Map<string, Row[]>();
  for (const row of instruments) {
    const group = byConid.get(row.conid);
    if (group) group.push(row);
    else byConid.set(row.conid, [row]);
  }
  const rows: PutReserveRow[] = [];
  for (const p of positions) {
    if (p.putCall === 'C') continue;
    const row: PutReserveRow = {conid: p.conid, expiry: p.expiry || '', nativeAmount: null, usdAmount: null, issue: null};
    try {
      const q = number(p.quantity, '期权数量');
      if (q.gte(0)) continue;
      try {calendarDay(row.expiry);} catch {row.expiry = ''; throw Error('到期日缺失或无效');}
      const native = nativePutReserve(p, q, byConid.get(p.conid) ?? []);
      row.nativeAmount = native.toFixed();
      row.usdAmount = native.times(rate({rates}, p.currency)).toFixed();
    } catch (error) {row.issue = issue(error);}
    rows.push(row);
  }
  return rows.sort((a, b) => (a.expiry || '\uffff').localeCompare(b.expiry || '\uffff') || a.conid.localeCompare(b.conid));
}

// Derived planning view only: never changes the source snapshot, NAV or FIFO.
// Asset preferences are private runtime configuration, not portfolio data in source.
export type OptionsLedger = {status: Snapshot['status']; days: (Pick<Day,'date'|'rates'> & Partial<Pick<Day,'positions'|'cash'|'interestAccrual'>>)[]; trades:Row[]; cashEvents:Row[]};
export function summarizeOptions(snapshot: OptionsLedger, cashEquivalentSymbols: string[] = [], pendingFxTrades: Row[] = [], optionInstruments: Row[] = [], averageCosts?: PositionAverageCosts): OptionsSummary {
  const last = snapshot.days.at(-1);
  const result: OptionsSummary = {
    asOf: last?.date ?? '', currency: 'USD',
    cash: {amount: null, settled: null, pendingDebits: null, accruedDebits: null, equivalents: [], putReserve: null, reserveRows: null, currencyComparison: null, remaining: null, issue: null},
    unrealized: {amount: null, currencies: [], issue: null}, realized: {amount: null, currencies: [], issue: null},
  };
  if (!last?.positions || snapshot.status !== 'passed') {
    result.cash.issue = result.unrealized.issue = result.realized.issue = '缺少已核验的账户快照';
    return result;
  }
  const positions = last.positions;
  const liveOptions = positions.filter(p => p.assetCategory === 'OPT');
  try {
    const native = new Map<string, Decimal>(); let base = zero();
    for (const p of liveOptions) {
      const metric = averageCosts?.byConid[p.conid];
      const amount = number(metric?.unrealized ?? undefined, '平均成本持仓盈亏');
      add(native, p.currency, amount);
      base = base.plus(number(metric?.baseUnrealized ?? undefined, '平均成本折合盈亏'));
    }
    result.unrealized = {amount: base.toFixed(), currencies: currencyRows(native), issue: null};
  } catch (error) {result.unrealized.issue = issue(error);}
  try {
    const days = new Map(snapshot.days.map(day => [day.date, day]));
    const native = new Map<string, Decimal>(); let base = zero();
    for (const t of snapshot.trades.filter(t => t.assetCategory === 'OPT')) {
      const amount = number(t.calculatedRealized, '已实现盈亏');
      add(native, t.currency, amount);
      if (amount.isZero()) continue;
      const day = days.get(t.reportDate);
      if (!day) throw Error('缺少收益确认日汇率');
      base = base.plus(amount.times(rate(day, t.currency)));
    }
    // Transferred assignment premiums are already excluded by the FIFO ledger.
    result.realized = {amount: base.toFixed(), currencies: currencyRows(native), issue: null};
  } catch (error) {result.realized.issue = issue(error);}
  const reserves = putReserveRows(liveOptions, last.rates, optionInstruments);
  result.cash.reserveRows = reserves;
  result.cash.currencyComparison = compareOptionCurrencyCash(last.cash, liveOptions, reserves);
  const unresolved = reserves.filter(row => row.issue !== null).length;
  if (unresolved) result.cash.issue = unresolved + ' 个合约待核对，暂不计算剩余现金';
  else result.cash.putReserve = reserves.reduce((sum, row) => sum.plus(row.usdAmount!), zero()).toFixed();
  try {
    if (!last.cash) throw Error('缺少已结算现金明细');
    let settled = zero(), pendingDebits = zero();
    for (const row of last.cash) settled = settled.plus(number(row.settled, '已结算现金').times(rate(last, row.currency)));
    const trades = new Map([...snapshot.trades, ...pendingFxTrades].map(t => [t.tradeID, t]));
    // The replay cash-event amount includes immediately settled commissions.
    // Remove that commission from a pending leg so it is not deducted twice.
    for (const event of snapshot.cashEvents) {
      if (!event.settleDate) throw Error('缺少现金结算日期');
      if (event.settleDate <= last.date) continue;
      let pending = number(event.amount, '待结算现金');
      if (['Security trade', 'FX trade'].includes(event.type)) {
        const trade = trades.get(event.transactionID);
        if (!trade) throw Error('待结算换汇需核验后计入现金');
        if (event.type === 'FX trade') {
          const [base, quote] = trade.symbol.split('.');
          if (trade.assetCategory !== 'CASH' || quote !== trade.currency || trade.settleDateTarget !== event.settleDate
            || !number(trade.quantity, '换汇数量').times(number(trade.tradePrice, '换汇价格')).negated().eq(number(trade.proceeds, '换汇资金腿'))) throw Error('换汇资金腿与原始报表不一致');
          const legs = new Map<string, Decimal>();
          add(legs, base, number(trade.quantity, '换汇数量'));
          add(legs, quote, number(trade.proceeds, '换汇资金腿').plus(number(trade.taxes || '0', '换汇税费')));
          add(legs, trade.ibCommissionCurrency || quote, number(trade.ibCommission, '换汇佣金'));
          if (!legs.get(event.currency)?.eq(pending)) throw Error('换汇流水与原始报表不一致');
        }
        if ((trade.ibCommissionCurrency || trade.currency) === event.currency) pending = pending.minus(number(trade.ibCommission, '成交费用'));
      }
      if (pending.lt(0)) pendingDebits = pendingDebits.minus(pending.times(rate(last, event.currency)));
    }
    const accruedDebits = Decimal.min(number(last.interestAccrual, '应计利息'), 0).negated();
    const cash = settled.minus(pendingDebits).minus(accruedDebits);
    const equivalents = [...new Set(cashEquivalentSymbols.map(s => s.trim().toUpperCase()).filter(Boolean))].map(symbol => {
      let value = zero();
      for (const p of positions.filter(p => p.assetCategory === 'STK' && p.symbol.toUpperCase() === symbol)) {
        if (number(p.quantity, '现金管理资产数量').gt(0)) value = value.plus(number(p.value, '现金管理资产市值').times(rate(last, p.currency)));
      }
      return {symbol, amount: value.toFixed()};
    });
    result.cash = {...result.cash, amount: cash.toFixed(), settled: settled.toFixed(), pendingDebits: pendingDebits.toFixed(),
      accruedDebits: accruedDebits.toFixed(), equivalents,
      remaining: result.cash.putReserve === null ? null : equivalents.reduce((sum, p) => sum.plus(p.amount), cash).minus(result.cash.putReserve).toFixed()};
  } catch (error) {result.cash.issue = issue(error);}
  return result;
}
