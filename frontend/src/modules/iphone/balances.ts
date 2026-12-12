import Decimal from 'decimal.js';
import type {OverviewData} from '@backend/ledger-view-types';

export function isAmount(raw:unknown):raw is string {
  return typeof raw==='string' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)
    && Number.isFinite(Number(raw));
}

// Format the API's decimal strings without passing a balance through a JS float.
export function usd(raw:string | null | undefined, signed=false) {
  if (!isAmount(raw)) return '—';
  const value = new Decimal(raw);
  const [whole, cents] = value.abs().toFixed(2).split('.');
  const sign = value.lt(0) ? '−' : signed ? '+' : '';
  return sign + '$' + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + cents;
}

// The signed NAV allocation includes small accruals and liabilities. Do not
// turn a non-zero weight into a label that appears to be exactly zero.
export function navShare(raw:string | null) {
  if (!isAmount(raw)) return '—';
  const value = new Decimal(raw);
  if (!value.isZero() && value.abs().toFixed(1)==='0.0') return value.lt(0) ? '>−0.1%' : '<0.1%';
  return value.toFixed(1).replace('-', '−')+'%';
}

// The overview is a shortlist. Only the separate positions view can supply a
// portfolio denominator. The headings here refer to base currency throughout.
export function leadingStocks({latest, averageCosts}:OverviewData) {
  return latest.positions.filter(p=>p.assetCategory==='STK' && isAmount(p.baseValue))
    .sort((a,b)=>new Decimal(b.baseValue).cmp(a.baseValue) || a.conid.localeCompare(b.conid))
    .slice(0,2).map(position=>{
      const average = averageCosts?.asOf===latest.date ? averageCosts.byConid[position.conid] : null;
      return {position, profit: !average?.issue && isAmount(average?.baseUnrealized) ? average.baseUnrealized : null};
    });
}
