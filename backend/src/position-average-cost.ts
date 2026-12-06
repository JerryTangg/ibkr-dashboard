import DecimalJs from 'decimal.js';
import type {Snapshot} from './accounting';

const Decimal = DecimalJs.clone({precision: 40, rounding: DecimalJs.ROUND_HALF_EVEN});

type CostState = {quantity: DecimalJs; cost: DecimalJs};
export type PositionAverageCost = {unitPrice: string | null; issue: string | null};
export type PositionAverageCosts = {asOf: string; byConid: Record<string, PositionAverageCost>};

function number(value: string | undefined, optional = false) {
  if (value === undefined || value === '') {
    if (optional) return new Decimal(0);
    throw Error('成交成本字段缺失');
  }
  const result = new Decimal(value);
  if (!result.isFinite()) throw Error('成交成本字段无效');
  return result;
}

// Execution-weighted holding price, matching the observed IBKR position
// callback in the checked sample. Assignment premium is excluded here; the
// verified FIFO cost and P&L in the account snapshot retain that adjustment.
export function positionAverageCosts(snapshot: Pick<Snapshot, 'status' | 'days' | 'trades'>): PositionAverageCosts {
  const latest = snapshot.days.at(-1);
  const result: PositionAverageCosts = {asOf: latest?.date || '', byConid: Object.create(null)};
  if (!latest || snapshot.status !== 'passed') return result;

  const states = new Map<string, CostState>(), invalid = new Set<string>();
  for (const trade of snapshot.trades) {
    if (!['STK', 'OPT'].includes(trade.assetCategory) || !trade.conid || invalid.has(trade.conid)) continue;
    try {
      const change = number(trade.quantity);
      if (change.isZero()) throw Error('成交数量为零');
      const tradeCost = number(trade.proceeds).plus(number(trade.ibCommission)).plus(number(trade.taxes, true)).negated();
      const state = states.get(trade.conid) || {quantity: new Decimal(0), cost: new Decimal(0)};
      if (state.quantity.isZero() || state.quantity.times(change).gt(0)) {
        states.set(trade.conid, {quantity: state.quantity.plus(change), cost: state.cost.plus(tradeCost)});
        continue;
      }

      const closing = Decimal.min(state.quantity.abs(), change.abs());
      const remainingQuantity = state.quantity.minus(state.quantity.div(state.quantity.abs()).times(closing));
      const remainingCost = state.cost.minus(state.cost.times(closing).div(state.quantity.abs()));
      const openingQuantity = change.plus(state.quantity.div(state.quantity.abs()).times(closing));
      states.set(trade.conid, openingQuantity.isZero()
        ? {quantity: remainingQuantity, cost: remainingCost}
        : {quantity: openingQuantity, cost: tradeCost.times(openingQuantity.abs()).div(change.abs())});
    } catch {
      invalid.add(trade.conid);
      states.delete(trade.conid);
    }
  }

  for (const position of latest.positions) {
    try {
      if (invalid.has(position.conid)) throw Error('成交成本字段无效');
      const state = states.get(position.conid), quantity = number(position.quantity), multiplier = number(position.multiplier);
      if (!state || quantity.isZero() || multiplier.lte(0) || !state.quantity.eq(quantity)) throw Error('成交数量与持仓不一致');
      result.byConid[position.conid] = {unitPrice: state.cost.div(quantity).div(multiplier).toFixed(), issue: null};
    } catch (error) {
      result.byConid[position.conid] = {unitPrice: null, issue: error instanceof Error ? error.message : '持仓均价暂不可用'};
    }
  }
  return result;
}
