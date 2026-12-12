import type {Instrument, WatchQuote} from '@backend/watchlist/types';
import Decimal from 'decimal.js';

// Presentation only: authoritative values and changes arrive from /api/v1.
export function formatQuoteNumber(raw:string,min=0,max=2) {
  const value=new Decimal(raw).toDecimalPlaces(max);
  const [whole,fraction]=value.toFixed(Math.max(min,Math.min(max,value.decimalPlaces()))).split('.');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g,',')+(fraction?'.'+fraction:'');
}
export function formatQuoteAmount(raw:string,compact:boolean) {
  const value=new Decimal(raw);
  if(compact&&value.gte(1e8))return formatQuoteNumber(value.div(1e8).toFixed())+'亿';
  if(compact&&value.gte(1e4))return formatQuoteNumber(value.div(1e4).toFixed())+'万';
  return formatQuoteNumber(raw,compact?0:2,Math.max(2,Math.min(12,value.decimalPlaces())));
}
export const formatQuotePercent=(raw:string)=>formatQuoteNumber(raw,2,2);

export const quoteStatusLabels:Record<WatchQuote['status'],string> = {
  snapshot:'', stale:'上次报价', delayed:'延迟', pending:'待报价', unavailable:'行情暂不可用', denied:'暂无行情权限',
};
export function quoteState(quote:WatchQuote) {
  if(quote.availabilityCode==='LICENSE_UNCONFIRMED')return '行情使用许可待确认';
  if (quote.status==='denied' || quote.status==='unavailable' || quote.status==='pending') return quoteStatusLabels[quote.status];
  const failure=quote.latestAttempt && !['ok','success'].includes(quote.latestAttempt.status);
  if (failure || quote.status==='stale') return '上次报价';
  if(quote.evaluatedAt&&quote.expiresAt&&Date.parse(quote.expiresAt)<=Date.parse(quote.evaluatedAt))return '上次报价';
  const phase=quote.marketPhase==='lunch'?'午间休市':quote.marketPhase==='closed'?'已收盘':quote.marketPhase==='halted'?'停牌':'';
  if(phase && quote.quality==='realtime')return phase;
  const quality=quote.quality==='delayed'||quote.status==='delayed'?'延迟'+(quote.delaySeconds ? ` ${quote.delaySeconds/60} 分钟`:''):
    quote.quality==='realtime'&&quote.marketPhase==='trading'&&quote.evaluatedAt&&quote.expiresAt&&Number.isFinite(Date.parse(quote.expiresAt))?'实时':'时效待核实';
  return phase ? `${phase} · ${quality}` : quality;
}
export function quoteTimezone(item:Instrument,quote:WatchQuote) {
  return quote.timezone || (item.market==='US'?'America/New_York':item.market==='HK'?'Asia/Hong_Kong':'Asia/Shanghai');
}
export function quoteTime(at:string|null|undefined,timezone:string) {
  if (!at || !Number.isFinite(Date.parse(at))) return '未提供';
  try {
    return new Intl.DateTimeFormat('zh-CN',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',
      hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(new Date(at));
  } catch {return '时间待核实';}
}
export function quoteSourceTime(quote:WatchQuote) {
  return quote.sourceAt || (quote.timeBasis==='received'?null:quote.at);
}
