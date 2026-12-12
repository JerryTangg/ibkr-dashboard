import Decimal from 'decimal.js';
import type {Position, Row} from '@backend/accounting';
import type {PositionAverageCosts} from '@backend/position-average-cost';

// Only the portfolio weight is a display ratio. Cost and P&L come from the API.
export function positionRatios(position: Position, nav: string) {
  const netAssets = new Decimal(nav);
  return {
    weight: netAssets.lte(0) ? null : new Decimal(position.baseValue).div(netAssets).times(100),
  };
}

export function displaySymbol(position: Row) {
  return position.assetCategory === 'STK' && position.currency === 'HKD' && /^\d+$/.test(position.symbol)
    ? position.symbol.padStart(5, '0') : position.symbol;
}

export function filterPositions(positions: Position[], category: string | null, currency: string | null, query: string) {
  const search = query.trim().toLowerCase();
  const active = Boolean(category || currency || search);
  const matches = active ? positions.filter(p =>
    (!category || p.assetCategory === category) && (!currency || p.currency === currency)
    && [p.symbol, displaySymbol(p), p.description, p.underlyingSymbol].join(' ').toLowerCase().includes(search)
  ) : positions;
  return {active, matches};
}

export type PositionSort = 'symbol' | 'quantity' | 'baseValue' | 'unrealized' | 'weight';
export function sortPositions(positions: Position[], key: PositionSort, direction: 'asc' | 'desc', averages?: PositionAverageCosts['byConid']) {
  return [...positions].sort((a, b) => {
    // Monetary totals compare a common currency, never raw USD against HKD.
    const value = (p: Position) => key === 'unrealized' ? averages?.[p.conid]?.baseUnrealized ?? null
      : p[key === 'weight' ? 'baseValue' : key];
    const left = value(a), right = value(b);
    if (key !== 'symbol' && (left === null || right === null)) return left === null ? right === null ? a.conid.localeCompare(b.conid) : 1 : -1;
    const comparison = key === 'symbol' ? displaySymbol(a).localeCompare(displaySymbol(b), 'en', {numeric: true}) : new Decimal(left!).cmp(right!);
    return (direction === 'asc' ? comparison : -comparison) || a.conid.localeCompare(b.conid);
  });
}
