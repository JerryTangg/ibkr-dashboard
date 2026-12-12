import type {WatchList, WatchQuote} from '@backend/watchlist/types';

const receipts = new WeakMap<object, number>();
export function rememberQuoteRequest(value: unknown, started: number) {if (value && typeof value === 'object') receipts.set(value, started);}
export const quoteRequestStart = (value: object) => receipts.get(value);
export function staleQuote(quote: WatchQuote): WatchQuote {
  return quote.last === null || ['denied','unavailable','pending'].includes(quote.status) ? quote : {...quote, status:'stale', quality:quote.quality==='realtime'?'unverified':quote.quality, message:quote.latestAttempt?.status==='ok'?'上次报价；采集连接待恢复':quote.message};
}
export function createQuoteClock(now = () => performance.now()) {
  const records = new Map<string, {quote: WatchQuote; evaluated: number; revokedAt?: number; deadline: number; renderedExpired:boolean}>();
  let list: WatchList | null = null;
  const at = (value?: string | null) => Date.parse(value || '');
  const render = (): WatchList | null => list && ({...list, items:list.items.map(item => {
    const record = records.get(item.id)!;
    record.renderedExpired=now() >= record.deadline;
    return {...item, quote:record.renderedExpired ? staleQuote(record.quote) : record.quote};
  })});
  function accept(value: WatchList, started = quoteRequestStart(value), denialsOnly = false) {
    const oldList = list && (denialsOnly || value.revision < list.revision);
    for (const item of value.items) {
      const prior = records.get(item.id), evaluated = at(item.quote.evaluatedAt), expires = at(item.quote.expiresAt);
      if (item.quote.availabilityCode === 'LICENSE_UNCONFIRMED') {
        if ((oldList && !prior) || (prior && evaluated < prior.evaluated)) continue;
        // Legacy denials had no timestamp. Clear immediately, keep the last
        // known server watermark, and fence any requests already in flight.
        const stamped = Number.isFinite(evaluated);
        records.set(item.id, {
          quote:{...item.quote, last:null, previous:null, change:null, percent:null, volume:null, turnover:null, at:null, expiresAt:null},
          evaluated:stamped ? evaluated : prior?.evaluated ?? -Infinity,
          revokedAt:stamped ? undefined : now(), deadline:-Infinity, renderedExpired:true,
        });
        continue;
      }
      if (oldList) continue;
      if (prior && Number.isFinite(prior.evaluated) && (!Number.isFinite(evaluated) || evaluated < prior.evaluated)) continue;
      if (prior?.quote.availabilityCode === 'LICENSE_UNCONFIRMED' &&
          (!(evaluated > prior.evaluated) || prior.revokedAt !== undefined && (started === undefined || started < prior.revokedAt))) continue;
      const elapsed = started === undefined ? Infinity : Math.max(0, now() - started);
      const remaining = Number.isFinite(evaluated) && Number.isFinite(expires) ? Math.max(0, expires - evaluated - elapsed) : 0;
      const deadline=prior&&evaluated===at(prior.quote.evaluatedAt)?Math.min(prior.deadline,now()+remaining):now()+remaining;
      records.set(item.id, {quote:item.quote, evaluated:Number.isFinite(evaluated) ? evaluated : -Infinity, deadline,renderedExpired:false});
    }
    // Do not retain the raw response if some prices have been superseded.
    const selected = oldList ? list! : value;
    list = {...selected,items:selected.items.map(item=>({...item,quote:records.get(item.id)!.quote}))};
    for (const id of records.keys()) if (!list.items.some(item => item.id === id)) records.delete(id);
    return render();
  }
  // The detail endpoint can report a withdrawn SH/SZ license even if the
  // following list refresh fails. Both venues share that permission.
  function revoke(denial: WatchQuote) {
    if (!list || denial.availabilityCode !== 'LICENSE_UNCONFIRMED') return render();
    const affected = list.items.filter(item=>/^(SH|SZ):/.test(item.id) && !item.quote.experimental);
    return accept({...list,items:affected.map(item=>({...item,quote:denial}))},undefined,true);
  }
  return {accept, revoke, render, expire:() => {for (const record of records.values()) record.deadline = -Infinity; return render();},
    // An early browser timeout may render a fraction before its deadline;
    // React can run the next effect after it. Keep that unrendered expiration
    // due immediately instead of losing it when filtering future deadlines.
    nextDelay:() => Math.min(Infinity, ...[...records.values()].filter(record => !record.renderedExpired).map(record => Math.max(0,record.deadline - now())))};
}
