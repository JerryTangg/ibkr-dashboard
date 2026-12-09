import DecimalJs from 'decimal.js';
import type {Snapshot} from './accounting';

const Decimal = DecimalJs.clone({precision: 40, rounding: DecimalJs.ROUND_HALF_EVEN});

type CostState = {quantity: DecimalJs; cost: DecimalJs};
export type PositionAverageCost = {
  unitPrice: string | null;
  costBasis: string | null;
  unrealized: string | null;
  returnPercent: string | null;
  baseUnrealized: string | null;
  issue: string | null;
};
export type PositionAverageCosts = {
  asOf: string;
  byConid: Record<string, PositionAverageCost>;
  totalUnrealizedBase: string | null;
  issue: string | null;
};

function number(value: string | undefined, optional = false) {
  if (value === undefined || value === '') {
    if (optional) return new Decimal(0);
    throw Error('平均成本所需字段缺失');
  }
  const result = new Decimal(value);
  if (!result.isFinite()) throw Error('平均成本所需字段无效');
  return result;
}

const unavailable = (issue: string): PositionAverageCost =>
  ({unitPrice: null, costBasis: null, unrealized: null, returnPercent: null, baseUnrealized: null, issue});

// Execution-weighted cost of the current position. Assignment premium
// adjustments belong to the separately verified FIFO tax-lot ledger; do not
// mix them into this average or historical realized P&L.
export function positionAverageCosts(snapshot: Pick<Snapshot, 'status' | 'days' | 'trades'>): PositionAverageCosts {
  const latest = snapshot.days.at(-1);
  const result: PositionAverageCosts = {
    asOf: latest?.date || '', byConid: Object.create(null), totalUnrealizedBase: null, issue: null,
  };
  if (!latest || snapshot.status !== 'passed') {
    result.issue = '缺少已核验的账户快照';
    return result;
  }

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

  let total = new Decimal(0), complete = true;
  for (const position of latest.positions) {
    try {
      if (invalid.has(position.conid)) throw Error('成交成本字段无效');
      const state = states.get(position.conid), quantity = number(position.quantity), multiplier = number(position.multiplier);
      if (!state || quantity.isZero() || multiplier.lte(0) || !state.quantity.eq(quantity)) throw Error('成交数量与持仓不一致');
      const value = number(position.value), fx = number(position.fxRateToBase);
      if (fx.lte(0)) throw Error('持仓汇率无效');
      const unrealized = value.minus(state.cost), baseUnrealized = unrealized.times(fx);
      result.byConid[position.conid] = {
        unitPrice: state.cost.div(quantity).div(multiplier).toFixed(), costBasis: state.cost.toFixed(),
        unrealized: unrealized.toFixed(),
        returnPercent: state.cost.isZero() ? null : unrealized.div(state.cost.abs()).times(100).toFixed(),
        baseUnrealized: baseUnrealized.toFixed(), issue: null,
      };
      total = total.plus(baseUnrealized);
    } catch (error) {
      complete = false;
      result.byConid[position.conid] = unavailable(error instanceof Error ? error.message : '持仓均价暂不可用');
    }
  }
  result.totalUnrealizedBase = complete ? total.toFixed() : null;
  if (!complete) result.issue = '部分持仓平均成本缺少可核验的成交或汇率，合计暂不可用';
  return result;
}
