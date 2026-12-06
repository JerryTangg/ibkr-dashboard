import Decimal from 'decimal.js';
import type {Position, Row} from '@backend/accounting';

// Display ratios only. Cost and P&L remain the backend's FIFO results.
export function positionRatios(position: Position, nav: string) {
  const quantity = new Decimal(position.quantity), multiplier = new Decimal(position.multiplier);
  const cost = new Decimal(position.cost), netAssets = new Decimal(nav);
  return {
    fifoUnitCost: quantity.isZero() || multiplier.isZero() ? null : cost.div(quantity).div(multiplier),
    returnPercent: cost.isZero() ? null : new Decimal(position.unrealized).div(cost.abs()).times(100),
    weight: netAssets.lte(0) ? null : new Decimal(position.baseValue).div(netAssets).times(100),
  };
}

export function displaySymbol(position: Row) {
  return position.assetCategory === 'STK' && position.currency === 'HKD' && /^\d+$/.test(position.symbol)
    ? position.symbol.padStart(5, '0') : position.symbol;
}

export type PositionSort = 'symbol' | 'quantity' | 'baseValue' | 'unrealized' | 'weight';
export function sortPositions(positions: Position[], key: PositionSort, direction: 'asc' | 'desc') {
  return [...positions].sort((a, b) => {
    // Monetary totals compare a common currency, never raw USD against HKD.
    const value = (p: Position) => key === 'unrealized' ? new Decimal(p.unrealized).times(p.fxRateToBase)
      : new Decimal(p[key === 'weight' ? 'baseValue' : key]);
    const comparison = key === 'symbol' ? displaySymbol(a).localeCompare(displaySymbol(b), 'en', {numeric: true}) : value(a).cmp(value(b));
    return (direction === 'asc' ? comparison : -comparison) || a.conid.localeCompare(b.conid);
  });
}
