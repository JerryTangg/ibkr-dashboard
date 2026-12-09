import DecimalJs from 'decimal.js';
import {z} from 'zod';
import type {Position} from './accounting';
import type {PositionAverageCosts} from './position-average-cost';

const Decimal = DecimalJs.clone({precision: 40, rounding: DecimalJs.ROUND_HALF_EVEN});

export type Provider = 'futu'|'report';
export type MarketSnapshot={period:string[];days:{date:string;positions:Position[]}[];averageCosts:PositionAverageCosts};
const decimal = z.string().max(60).regex(/^-?\d+(\.\d+)?$/).refine(v=>new Decimal(v).isFinite()&&new Decimal(v).abs().lt('1e15'));
const timestamp = z.string().datetime({offset:true});
const point = z.object({price:decimal,at:timestamp,timeBasis:z.enum(['exchange','received'])}).strict();
const quote = z.object({
  conid:z.string().regex(/^\d+$/),provider:z.enum(['futu','ibkr']),sourceCode:z.string().max(100),
  mode:z.enum(['realtime','frozen','delayed','delayed_frozen','unknown']),
  market:z.enum(['open','closed','unknown']),
  last:point.nullable(),bid:point.nullable(),ask:point.nullable(),
  error:z.string().max(300).nullable(),
}).strict();
export const batchSchema=z.object({
  version:z.literal(1),snapshotId:z.string().uuid(),collectedAt:timestamp,
  providers:z.object({futu:z.object({connected:z.boolean(),message:z.string().max(300)}).strict(),ibkr:z.object({connected:z.boolean(),message:z.string().max(300)}).strict()}).strict(),
  quotes:z.array(quote).max(300),
}).strict();
export type Quote=z.infer<typeof quote>;
export type QuoteBatch=z.infer<typeof batchSchema>;
export type QuotePoint=z.infer<typeof point>;
export type LivePosition={
  conid:string;symbol:string;description:string;currency:string;assetCategory:string;underlyingSymbol:string;expiry:string;strike:string;putCall:string;
  provider:Provider;sourceCode:string|null;quantity:string;multiplier:string;
  price:string|null;priceAt:string|null;timeBasis:QuotePoint['timeBasis']|null;method:'midpoint'|'last'|null;
  mode:Quote['mode'];market:Quote['market'];status:'live'|'closed'|'frozen'|'delayed'|'stale'|'missing'|'disconnected'|'unknown';
  bid:string|null;ask:string|null;value:string|null;unrealized:string|null;changeFromReport:string|null;reportUnrealized:string|null;message:string|null;
};
export type MarketView={
  snapshotId:string;positionDate:string;serverAt:string;collectedAt:string|null;collectorConnected:boolean;
  providers:QuoteBatch['providers'];positions:LivePosition[];
  summary:{currency:string;covered:number;total:number;partialUnrealized:string|null;unrealized:string|null;value:string|null}[];
};
export function providerFor(p:Position):Provider {
  if(p.assetCategory==='STK'&&['HKD','USD'].includes(p.currency))return 'futu';
  if(p.assetCategory==='OPT'&&p.currency==='HKD')return 'futu';
  return 'report';
}
export function manifest(snapshotId:string,snapshot:MarketSnapshot) {
  const instruments=snapshot.days.at(-1)!.positions.filter(p=>providerFor(p)==='futu');
  return {snapshotId,positionDate:snapshot.period[1],instruments:instruments.map(p=>({
    conid:p.conid,provider:'futu' as const,symbol:p.symbol,assetCategory:p.assetCategory,currency:p.currency,
    underlyingSymbol:p.underlyingSymbol,multiplier:p.multiplier,expiry:p.expiry||'',strike:p.strike||'',putCall:p.putCall||'',
  }))};
}
export function validateBatch(input:unknown,snapshotId:string,positions:Position[],now=Date.now()):QuoteBatch {
  const batch=batchSchema.parse(input),time=Date.parse(batch.collectedAt);
  if(batch.snapshotId!==snapshotId)throw Error('SNAPSHOT_CHANGED');
  if(time>now+30000||time<now-120000)throw Error('BATCH_EXPIRED');
  batch.collectedAt=new Date(time).toISOString();
  const expected=new Set(positions.filter(p=>providerFor(p)==='futu').map(p=>p.conid)),seen=new Set<string>();
  for(const q of batch.quotes){
    if(q.provider!=='futu'||!expected.has(q.conid)||seen.has(q.conid))throw Error('INSTRUMENT_MISMATCH');
    seen.add(q.conid);
    for(const v of [q.last,q.bid,q.ask])if(v&&Date.parse(v.at)>now+30000)throw Error('FUTURE_QUOTE');
  }
  // Require a quote or an explicit error for every instrument in the current manifest.
  if(seen.size!==expected.size)throw Error('INCOMPLETE_BATCH');
  batch.providers.ibkr={connected:false,message:'IB Gateway 已停用'};
  return batch;
}
function positive(p:QuotePoint|null|undefined):p is QuotePoint {return !!p&&new Decimal(p.price).gt(0);}
function choose(q:Quote,now:number):{point:QuotePoint;method:'midpoint'|'last'}|null {
  const ageLimit=q.market==='closed'||q.mode==='frozen'||q.mode==='delayed_frozen'?7*86400000:300000;
  const recent=(p:QuotePoint|null):p is QuotePoint=>positive(p)&&now-Date.parse(p.at)<=ageLimit;
  // A received timestamp on a closed market's cached book cannot establish its
  // market time. Prefer the exchange-stamped last trade in that case.
  const bookTimed=q.market!=='closed'||q.bid?.timeBasis==='exchange'&&q.ask?.timeBasis==='exchange';
  if(bookTimed&&recent(q.bid)&&recent(q.ask)&&new Decimal(q.bid.price).lte(q.ask.price)&&q.bid.timeBasis===q.ask.timeBasis&&Math.abs(Date.parse(q.bid.at)-Date.parse(q.ask.at))<=30000){
    return {method:'midpoint',point:{price:new Decimal(q.bid.price).plus(q.ask.price).div(2).toFixed(),at:Date.parse(q.bid.at)<Date.parse(q.ask.at)?q.bid.at:q.ask.at,timeBasis:q.bid.timeBasis}};
  }
  if(recent(q.last))return {point:q.last,method:'last'};
  return null;
}
export function valueMarket(snapshotId:string,snapshot:MarketSnapshot,batch:QuoteBatch|null,now=Date.now()):MarketView {
  const latest=snapshot.days.at(-1)!,matching=batch?.snapshotId===snapshotId?batch:null;
  const connected=!!matching&&now-Date.parse(matching.collectedAt)<45000&&Date.parse(matching.collectedAt)<=now+30000;
  // Stored v1 batches can still contain Gateway prices for the active snapshot.
  const quotes=new Map((matching?.quotes||[]).filter(q=>q.provider==='futu').map(q=>[q.conid,q]));
  const providers={futu:matching?.providers.futu||{connected:false,message:'等待本机富途连接'},ibkr:{connected:false,message:'IB Gateway 已停用'}};
  const positions:LivePosition[]=latest.positions.map(p=>{
    const provider=providerFor(p),q=provider==='futu'?quotes.get(p.conid):undefined,selected=q&&!q.error?choose(q,now):null;
    let status:LivePosition['status']='missing';
    if(provider==='report')status='missing';
    else if(!connected||!providers.futu.connected)status='disconnected';
    else if(q?.error||!q)status='missing';
    else if(!selected)status=[q.last,q.bid,q.ask].some(positive)?'stale':'missing';
    else if(q.mode==='delayed'||q.mode==='delayed_frozen')status='delayed';
    else if(q.mode==='frozen')status='frozen';
    else if(q.market==='closed'&&q.mode==='realtime')status='closed';
    else if(q.market==='open'&&q.mode==='realtime')status='live';
    else status='unknown';
    const usable=selected&&['live','closed','frozen','delayed'].includes(status);
    const value=usable?new Decimal(selected.point.price).times(p.quantity).times(p.multiplier):null;
    const average=snapshot.averageCosts.byConid[p.conid];
    const wide=selected?.method==='midpoint'&&q?.bid&&q.ask&&new Decimal(q.ask.price).minus(q.bid.price).div(selected.point.price).gt('0.2');
    return {conid:p.conid,symbol:p.symbol,description:p.description,currency:p.currency,assetCategory:p.assetCategory,underlyingSymbol:p.underlyingSymbol,expiry:p.expiry||'',strike:p.strike||'',putCall:p.putCall||'',provider,sourceCode:q?.sourceCode||null,quantity:p.quantity,multiplier:p.multiplier,
      price:selected?.point.price||null,priceAt:selected?.point.at||null,timeBasis:selected?.point.timeBasis||null,method:selected?.method||null,mode:q?.mode||'unknown',market:q?.market||'unknown',status,
      bid:positive(q?.bid)?q.bid.price:null,ask:positive(q?.ask)?q.ask.price:null,
      value:value?.toFixed()??null,unrealized:value!==null&&average?.costBasis!==null&&average?.costBasis!==undefined?value.minus(average.costBasis).toFixed():null,changeFromReport:value?.minus(p.value).toFixed()??null,reportUnrealized:average?.unrealized??null,
      message:provider==='report'?'使用 IBKR Flex 日终估价':q?.error||(!connected?'本机采集器未连接或已过期':!providers.futu.connected?providers.futu.message:!selected?'缺少有效且足够新的报价':status==='unknown'?'行情状态尚未确认':wide?'买卖价差超过 20%，中间价估值不代表可成交价格':null)};
  });
  const summary=[...new Set(positions.map(p=>p.currency))].map(currency=>{
    const ps=positions.filter(p=>p.currency===currency),covered=ps.filter(p=>p.unrealized!==null),sum=(key:'unrealized'|'value')=>covered.reduce((s,p)=>s.plus(p[key]!),new Decimal(0)).toFixed();
    return {currency,covered:covered.length,total:ps.length,partialUnrealized:covered.length?sum('unrealized'):null,unrealized:covered.length===ps.length?sum('unrealized'):null,value:covered.length===ps.length?sum('value'):null};
  });
  return {snapshotId,positionDate:latest.date,serverAt:new Date(now).toISOString(),collectedAt:matching?.collectedAt||null,collectorConnected:connected,providers,positions,summary};
}
