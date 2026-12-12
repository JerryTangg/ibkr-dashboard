import Decimal from 'decimal.js';
import {findInstrument} from '../watchlist/catalog';
import {intervals, type Bar, type Gap, type Head, type Identity, type Interval, type Quote, type SourceStatus} from './types';

export class KlineError extends Error {constructor(public code:string,public status:number,message:string){super(message);}}
export function fail(message='行情数据未通过核验',code='INVALID_KLINE',status=422):never {throw new KlineError(code,status,message);}
export function object(value:unknown):Record<string,unknown> {
  if(!value||typeof value!=='object'||Array.isArray(value))fail('请求格式无效','INVALID_INPUT',400);
  return value as Record<string,unknown>;
}
export function exact(value:Record<string,unknown>,keys:string[]) {if(Object.keys(value).some(k=>!keys.includes(k)))fail('存在未支持的字段','INVALID_INPUT',400);}
export function interval(value:unknown):Interval {if(!intervals.includes(value as Interval))fail('不支持该 K 线周期','INVALID_INTERVAL',400);return value as Interval;}
export function instrument(id:unknown) {
  if(typeof id!=='string')fail('证券代码无效','INVALID_LISTING',400);
  const stock=findInstrument(id);if(!stock)fail('未找到上市证券','LISTING_NOT_FOUND',404);
  return stock;
}
export function supported(id:unknown) {const stock=instrument(id);if(!['HK','US'].includes(stock.market))fail('首版行情支持港美正股；该证券仍可查看财务资料','UNSUPPORTED_MARKET',422);return stock;}
export function timestamp(value:unknown):string {
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value)||!Number.isFinite(Date.parse(value)))fail('缺少有效的带时区时间');
  return new Date(value).toISOString();
}
export function decimal(value:unknown,integer=false,zero=false,signed=false):string {
  if(typeof value!=='string'||value.length>40||!(signed?/^-?\d+(?:\.\d+)?$/:/^\d+(?:\.\d+)?$/).test(value))fail('价格或成交量缺失');
  const n=new Decimal(value);if(!n.isFinite()||(!signed&&n.lt(0))||(!zero&&n.isZero())||n.abs().gte('1e18')||(integer&&!n.isInteger()))fail('价格或成交量无效');
  return n.toFixed();
}
export function validateIdentity(value:unknown,listingId:string):Identity {
  const v=object(value),stock=supported(listingId);
  const expected=(stock.market==='US'?'US.':'HK.')+stock.code;
  if(v.provider!=='futu'||v.providerCode!==expected||typeof v.providerSecurityId!=='string'||!/^\d{1,24}$/.test(v.providerSecurityId)||
    v.securityType!=='STOCK'||v.currency!==stock.currency||v.session!=='RTH'||v.adjustment!=='qfq'||v.timeSemantics!=='start'||
    v.timeZone!==(stock.market==='HK'?'Asia/Hong_Kong':'America/New_York')||
    v.exchange!==(stock.market==='HK'?'HK':stock.venue)||typeof v.factorFingerprint!=='string'||!(/^[a-f0-9]{64}$/).test(v.factorFingerprint))fail('上市证券、股类、时段或复权身份未核实','IDENTITY_REJECTED');
  const e=object(v.evidence);
  if(v.timeRule!==undefined&&v.timeRule!=='futu-rth-end-v2')fail('原生时间规则未核实','TIME_RULE_REJECTED');
  if(['history','current','push','cashDividend','split'].some(k=>typeof e[k]!=='boolean')||typeof e.source!=='string'||e.source.length>300)fail('来源能力证据无效');
  return {provider:'futu',providerCode:expected,providerSecurityId:v.providerSecurityId,exchange:v.exchange as string,securityType:'STOCK',currency:stock.currency,
    session:'RTH',adjustment:'qfq',timeSemantics:'start',...(v.timeRule?{timeRule:v.timeRule as Identity['timeRule']}:{}),timeZone:v.timeZone as Identity['timeZone'],factorFingerprint:v.factorFingerprint,
    evidence:{history:e.history as boolean,current:e.current as boolean,push:e.push as boolean,cashDividend:e.cashDividend as boolean,split:e.split as boolean,source:e.source}};
}
export function liveComparable(i:Identity|null) {return !!i&&Object.values({...i.evidence,source:undefined}).filter(v=>v!==undefined).every(v=>v===true);}
export function validateBar(input:unknown,iv:Interval,identity:Identity):Bar {
  const v=object(input),start=timestamp(v.periodStart),end=timestamp(v.periodEnd),receivedAt=timestamp(v.receivedAt);
  if(Date.parse(end)<=Date.parse(start)||Date.parse(receivedAt)>Date.now()+300000||typeof v.sourceTimeKey!=='string'||!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(v.sourceTimeKey)||typeof v.tradingDate!=='string'||!/^\d{4}-\d\d-\d\d$/.test(v.tradingDate))fail('柱时间区间无效');
  const date=new Intl.DateTimeFormat('en-CA',{timeZone:identity.timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(start));
  if(date!==v.tradingDate||v.sourceTimeKey.slice(0,10)!==date||v.barKey!==start)fail('柱键与交易所日期不符');
  if(iv.endsWith('m')) {
    const duration=Date.parse(end)-Date.parse(start);
    const endLocal=new Intl.DateTimeFormat('en-GB',{timeZone:identity.timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(end));
    const auction=identity.timeZone==='Asia/Hong_Kong'&&['16:10','12:10'].includes(endLocal);
    const max=Number(iv.slice(0,-1))*60000+(auction?600000:0);
    const parts=new Intl.DateTimeFormat('en-GB',{timeZone:identity.timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(start)),min=Number(parts.slice(0,2))*60+Number(parts.slice(3));
    if(iv==='1m'&&identity.timeZone==='Asia/Hong_Kong') {
      if(identity.timeRule!=='futu-rth-end-v2')fail('港股一分钟旧时标需完整换代核对','TIME_RULE_REQUIRED',409);
      const nativeMinute=Number(v.sourceTimeKey.slice(11,13))*60+Number(v.sourceTimeKey.slice(14,16));
      if(nativeMinute!==min+1||v.sourceTimeKey.slice(17)!=='00'||nativeMinute===570)fail('原生结束时标与常规柱起点不一致','TIME_RULE_REJECTED');
    }
    if(duration>max||duration<=0||(identity.timeZone==='Asia/Hong_Kong'?(min<570||min>=970||(min>=720&&min<780)):(min<570||min>=960)))fail('扩展时段或未经核实的分钟边界','SESSION_REJECTED');
  }
  const o=decimal(v.open,false,true,true),h=decimal(v.high,false,true,true),l=decimal(v.low,false,true,true),c=decimal(v.close,false,true,true),vol=decimal(v.volumeShares,true,true);
  if(new Decimal(h).lt(Decimal.max(o,c))||new Decimal(l).gt(Decimal.min(o,c))||new Decimal(h).lt(l))fail('开高低收关系无效');
  if(!['forming','ended','confirmed'].includes(v.state as string))fail('柱状态无效');
  if(v.state==='confirmed'&&Date.parse(end)>Date.parse(receivedAt))fail('尚未结束的区间不能标为历史确认');
  return {barKey:start,periodStart:start,periodEnd:end,tradingDate:date,sourceTimeKey:v.sourceTimeKey,open:o,high:h,low:l,close:c,volumeShares:vol,state:v.state as Bar['state'],receivedAt};
}
export function validateQuote(value:unknown,identity:Identity):Quote|null {
  if(value===null||value===undefined)return null;
  const v=object(value);if(v.currency!==identity.currency||!['source','received'].includes(v.timeBasis as string))fail('报价币种或时间性质未核实');
  const last=decimal(v.last),prev=v.previousSessionClose==null?null:decimal(v.previousSessionClose,false,true),at=v.quoteAt===null?null:timestamp(v.quoteAt),received=timestamp(v.receivedAt);
  if((v.timeBasis==='source'&&!at)||Date.parse(received)>Date.now()+300000||(at&&Date.parse(at)>Date.parse(received)+300000))fail('报价时间无效');
  const change=prev!==null?new Decimal(last).minus(prev).toFixed():null;
  return {last,previousSessionClose:prev,change,changePct:prev!==null&&!new Decimal(prev).isZero()?new Decimal(change!).div(prev).mul(100).toFixed():null,
    currency:identity.currency,quoteAt:at,receivedAt:received,timeBasis:v.timeBasis as Quote['timeBasis']};
}
export function validateStatus(value:unknown,identity:Identity|null):SourceStatus {
  const v=object(value);
  if(!['waiting','connected','disconnected','backfilling','denied','unsupported','error'].includes(v.connection as string)||
    !['realtime','delayed','unknown'].includes(v.permission as string)||!['open','lunch','closed','auction','unknown'].includes(v.marketPhase as string)||
    typeof v.reason!=='string'||v.reason.length>300||typeof v.historyAvailable!=='boolean'||typeof v.liveAvailable!=='boolean'||
    (v.delaySeconds!==null&&(!Number.isInteger(v.delaySeconds)||Number(v.delaySeconds)<0||Number(v.delaySeconds)>86400)))fail('行情状态无效');
  const comparable=liveComparable(identity);
  return {...v,comparable,liveAvailable:v.liveAvailable&&comparable&&v.permission==='realtime'&&v.connection==='connected'} as SourceStatus;
}
export function validateGaps(value:unknown):Gap[] {
  if(!Array.isArray(value)||value.length>128)fail('缺口清单过长');
  return value.map(raw=>{const v=object(raw),from=timestamp(v.from),to=timestamp(v.to);if(from>=to||!['disconnect','unknown','no-trades','closed'].includes(v.kind as string)||typeof v.reason!=='string'||v.reason.length>160||v.slot!==undefined&&v.slot!==true)fail('缺口无效');return {from,to,kind:v.kind as Gap['kind'],reason:v.reason,...(v.slot?{slot:true as const}:{})};});
}
export function mergeBars(...groups:Bar[][]):Bar[] {const rows=new Map<string,Bar>();for(const list of groups)for(const row of list)rows.set(row.barKey,row);return [...rows.values()].sort((a,b)=>a.barKey.localeCompare(b.barKey));}
export function fillGaps(gaps: Gap[], bars: Bar[]): Gap[] {
  let remaining = gaps;
  for (const bar of bars.filter(b => b.state === 'confirmed')) remaining = remaining.flatMap(gap => {
    if (bar.periodEnd <= gap.from || bar.periodStart >= gap.to) return [gap];
    return [...(gap.from < bar.periodStart ? [{...gap, to: bar.periodStart}] : []), ...(bar.periodEnd < gap.to ? [{...gap, from: bar.periodEnd}] : [])];
  });
  const unique = [...new Map(remaining.map(g => [JSON.stringify(g), g])).values()];
  if (unique.length > 128) fail('缺口覆盖超过容量，保留已发布历史','GAP_CAPACITY');
  return unique;
}
export function derivedStatus(head:Head,now=Date.now()):SourceStatus {
  if(head.heartbeatAt&&now-head.heartbeatAt>15000&&!['denied','unsupported'].includes(head.status.connection))return {...head.status,connection:'disconnected',liveAvailable:false,reason:'行情采集连接已中断，保留最后有效数据'};
  if(head.status.liveAvailable&&(head.status.connection!=='connected'||head.status.permission!=='realtime'||!liveComparable(head.identity)))return {...head.status,liveAvailable:false};
  return head.status;
}
export function disconnectGaps(head:Head,now=Date.now()):Gap[] {
  const last=head.bars.at(-1);if(derivedStatus(head,now).connection!=='disconnected'||!last||Date.parse(last.periodStart)>=now)return head.gaps;
  return [...head.gaps.filter(g=>g.kind!=='disconnect'),{from:last.periodStart,to:new Date(now).toISOString(),kind:'disconnect' as const,reason:'连接中断，等待同源历史核对'}];
}
export function missingSlots(head:Head,iv:Interval,now=Date.now()):string[] {
  if(!iv.endsWith('m')||!head.identity)return [];
  const gaps=disconnectGaps(head,now).filter(g=>g.kind==='disconnect'||g.kind==='unknown');
  // Only slots from the provider's dated exchange calendar may create blank
  // space. A weekday guess would draw trading slots on holidays/half days.
  return [...new Set([...(head.expectedSlots||[]), ...gaps.filter(g => g.slot).map(g => g.from)])].filter(slot=>Date.parse(slot)<now&&gaps.some(g=>slot>=g.from&&slot<g.to)&&!head.bars.some(b=>b.barKey===slot)).sort();
}
