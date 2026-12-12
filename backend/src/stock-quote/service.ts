import {AccessError} from '../access';
import {findInstrument,searchInstruments} from '../watchlist/catalog';
import {readQuotes,formallySupported,cnUsageConfirmed} from '../watchlist/quotes';
import type {Instrument,WatchQuote} from '../watchlist/types';
import {demandQuote} from './demands';

export type QuoteInput={listingId?:string;query?:string;venue?:string};
export type QuoteResult={status:'ok'|'pending'|'ambiguous'|'not_found'|'unsupported'|'rate_limited'|'unavailable';instrument?:Instrument;quote?:WatchQuote;candidates?:Instrument[];retryAfterSeconds?:number;errorCode?:string};
export function parseQuoteInput(value:unknown):QuoteInput{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new AccessError('INVALID_QUOTE_QUERY',400,'请提供单只证券代码或名称');
  const input=value as Record<string,unknown>;
  if(Object.keys(input).some(k=>!['listingId','query','venue'].includes(k))||Object.values(input).some(v=>typeof v!=='string'||!v.trim()||v.length>80||/[\u0000-\u001f]/.test(v)||/https?:|\/\//i.test(v))||Boolean(input.listingId)===Boolean(input.query)||('venue' in input&&!['HK','US','SH','SZ','BJ','CN','NASDAQ','NYSE','AMEX'].includes(input.venue as string)))throw new AccessError('INVALID_QUOTE_QUERY',400,'请提供单只证券代码或名称');
  if(input.listingId&&input.venue)throw new AccessError('INVALID_QUOTE_QUERY',400,'上市证券 ID 已包含市场');
  return input as QuoteInput;
}
function resolve(input:QuoteInput):{instrument?:Instrument;candidates:Instrument[]}{
  if(input.listingId)return {instrument:findInstrument(input.listingId),candidates:[]};
  const query=input.query!.normalize('NFKC').trim();
  let hits=searchInstruments((input.venue?input.venue+':':'')+query);
  const exact=hits.filter(s=>s.code.toUpperCase()===query.toUpperCase()||s.id.toUpperCase()===query.toUpperCase()||(s.venue==='HK'&&/^\d{1,5}$/.test(query)&&s.code===query.padStart(5,'0')));
  if(exact.length)hits=exact;
  return hits.length===1?{instrument:hits[0],candidates:[]}:{candidates:hits.slice(0,8)};
}
// Reads no owner list, positions, ledger, jobs or provider credentials. The only
// write is a bounded, identity-only demand consumed by the shared collector.
export async function getStockQuote(value:unknown,experimental=false):Promise<QuoteResult>{
  const input=parseQuoteInput(value),resolved=resolve(input),stock=resolved.instrument;
  if(!stock)return {status:resolved.candidates.length?'ambiguous':'not_found',...(resolved.candidates.length?{candidates:resolved.candidates}:{})};
  const quote=(await readQuotes([stock],experimental)).get(stock.id)!;
  if(!formallySupported(stock))return {status:'unsupported',instrument:stock,quote};
  if(experimental)return {status:quote.last===null?'pending':'ok',instrument:stock,quote};
  if(stock.market==='CN'&&!cnUsageConfirmed())return {status:'unavailable',errorCode:'LICENSE_UNCONFIRMED',instrument:stock,quote};
  const fresh=quote.latestAttempt?.status==='ok'&&Date.now()-Date.parse(quote.latestAttempt.at)<60000;
  if(fresh)return {status:'ok',instrument:stock,quote};
  const retryAt=quote.latestAttempt?.retryAfter?Date.parse(quote.latestAttempt.retryAfter):0;
  const request=await demandQuote(stock.id,retryAt);
  return {status:quote.last!==null?'ok':request.demand?'pending':'rate_limited',instrument:stock,quote,retryAfterSeconds:request.retryAfterSeconds};
}
