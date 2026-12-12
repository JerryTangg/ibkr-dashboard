import Decimal from 'decimal.js';
import type {Row} from '@backend/accounting';

// Contract fields can be the very reason a reserve row needs review.
export function contractNumber(value?: string, absolute = false): string {
  if (!value) return '—';
  try {
    const n = new Decimal(value);
    if (n.isFinite()) return (absolute ? n.abs() : n).toFixed();
  } catch { /* retain the unavailable state */ }
  return '—';
}

export function optionName(row: Row) {
  if (!row.underlyingSymbol || !['P', 'C'].includes(row.putCall)) return row.symbol || '合约 ' + row.conid;
  return [row.underlyingSymbol, contractNumber(row.strike), row.putCall === 'P' ? 'PUT' : 'CALL'].join(' ');
}
