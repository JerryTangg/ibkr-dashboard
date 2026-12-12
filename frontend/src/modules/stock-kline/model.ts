import Decimal from 'decimal.js';
import type {Bar,BarsResponse,Gap,Interval} from '@backend/stock-kline/types';

export const intervalNames:Record<Interval,string>={'1m':'1分','5m':'5分','15m':'15分','60m':'60分',day:'日K',week:'周K',month:'月K'};
export const intervals:readonly Interval[]=['1m','5m','15m','60m','day','week','month'];
export type Observation={listingId:string;kind:'instant';at:string;tradingDate:string}|{listingId:string;kind:'date';tradingDate:string};
export type ViewRange={from:number;to:number};
export type ChartViewport={range:ViewRange|null;follow:boolean};
export type ChartMemory=ChartViewport&{interval:Interval;anchor:Observation|null;ranges:Partial<Record<Interval,ViewRange>>;cache:Partial<Record<Interval,BarsResponse>>;indicators:number[]};
export const newMemory=():ChartMemory=>({interval:'5m',anchor:null,range:null,ranges:{},cache:{},indicators:[5],follow:true});
export const price=(n:string|null|undefined)=>n==null?'—':new Decimal(n).toFixed(Math.max(2,new Decimal(n).decimalPlaces()));
export const signed=(n:string|null|undefined,pct=false)=>n==null?'—':(new Decimal(n).gt(0)?'+':'')+(pct?new Decimal(n).toFixed(2):price(n))+(pct?'%':'');
export const tone=(n:string|null|undefined)=>n==null?'':new Decimal(n).gt(0)?'kline-up':new Decimal(n).lt(0)?'kline-down':'';
export const candleTone=(bar:Bar)=>tone(new Decimal(bar.close).minus(bar.open).toFixed());
export const shares=(n:string|null|undefined)=>n==null?'—':new Decimal(n).toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g,',');
export function localTime(value:string|null|undefined,zone:string,full=false) {return value?new Intl.DateTimeFormat('zh-CN',{timeZone:zone,...(full?{year:'numeric',month:'2-digit',day:'2-digit'}:{}),hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(new Date(value)):'—';}
export function rangeLabel(bar:Bar,iv:Interval,zone:string) {
  if(!iv.endsWith('m')){
    if(iv==='day')return bar.tradingDate;
    const provisional=localTime(bar.periodEnd,zone)==='00:00:00';
    if(iv==='month')return bar.tradingDate.slice(0,7)+(provisional?' · 末端暂定':'');
    if(provisional)return bar.tradingDate+' 周 · 末端暂定';
    const end=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(bar.periodEnd));
    return bar.tradingDate+'–'+end.slice(5);
  }
  const format=(s:string)=>new Intl.DateTimeFormat('zh-CN',{timeZone:zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(s));
  return format(bar.periodStart)+'–'+format(bar.periodEnd);
}
export function merge(...groups:Bar[][]) {const map=new Map<string,Bar>();for(const group of groups)for(const b of group)map.set(b.barKey,b);return [...map.values()].sort((a,b)=>a.barKey.localeCompare(b.barKey));}
export function movingAverage(bars:Bar[],period:number,gaps:Gap[]) {
  let window:Decimal[]=[],sum=new Decimal(0);
  return bars.map((bar,i)=>{
    if(i&&gaps.some(g=>(g.kind==='disconnect'||g.kind==='unknown')&&g.from<bar.periodStart&&g.to>bars[i-1].periodStart)){window=[];sum=new Decimal(0);}
    const n=new Decimal(bar.close);window.push(n);sum=sum.plus(n);if(window.length>period)sum=sum.minus(window.shift()!);
    return {barKey:bar.barKey,value:window.length===period?sum.div(period).toFixed():null};
  });
}

export type TimelineSlot={key:string;start:string;end:string|null;tradingDate:string;bar:Bar|null;kind:'bar'|Gap['kind'];reason:string};
export function tradingDate(at:string,zone:string) {
  return new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(at));
}
/** Calendar starts are evidence of slots, not evidence of a short/CAS endpoint. */
export function buildTimeline({bars,missingSlots,calendarSlots,gaps,interval,zone,now,interrupted}:{
  bars:Bar[];missingSlots:string[];calendarSlots:string[];gaps:Gap[];interval:Interval;zone:string;now:number;interrupted:boolean;
}):TimelineSlot[] {
  const last=bars.at(-1),starts=new Set(missingSlots.filter(t=>Date.parse(t)<now));
  if(interrupted&&last)for(const t of calendarSlots)if(t>last.periodStart&&Date.parse(t)<now)starts.add(t);
  const boundaries=[...new Set([...calendarSlots,...starts,...bars.map(b=>b.periodStart)])].sort();
  const nextBoundary=new Map(boundaries.map((start,i)=>[start,boundaries[i+1]]));
  const slots=new Map<string,TimelineSlot>();
  for(const start of starts){
    const gap=gaps.find(g=>g.from<=start&&start<g.to),next=nextBoundary.get(start);
    const contiguous=interval.endsWith('m')&&next&&Date.parse(next)-Date.parse(start)===Number(interval.slice(0,-1))*60000&&tradingDate(start,zone)===tradingDate(next,zone);
    slots.set(start,{key:start,start,end:contiguous?next:null,tradingDate:tradingDate(start,zone),bar:null,
      kind:gap?.kind||'unknown',reason:gap?.reason||(interrupted?'连接中断，等待同源补齐':'当前时段无行情记录，数据待核实')});
  }
  // A genuine frozen or zero-volume bar always wins over a calendar placeholder.
  for(const bar of bars)slots.set(bar.barKey,{key:bar.barKey,start:bar.periodStart,end:bar.periodEnd,tradingDate:bar.tradingDate,bar,kind:'bar',reason:''});
  return [...slots.values()].sort((a,b)=>a.start.localeCompare(b.start));
}
export function timelineGaps(slots:TimelineSlot[],gaps:Gap[]):Gap[] {
  return [...gaps,...slots.filter(s=>!s.bar&&(s.kind==='disconnect'||s.kind==='unknown')).map(s=>({from:s.start,to:s.end||new Date(Date.parse(s.start)+1).toISOString(),kind:s.kind as Gap['kind'],reason:s.reason}))];
}
export function slotLabel(slot:TimelineSlot,interval:Interval,zone:string) {
  if(slot.bar)return rangeLabel(slot.bar,interval,zone);
  const short=(s:string)=>localTime(s,zone).slice(0,5);
  return short(slot.start)+(slot.end?'–'+short(slot.end):' · 结束待核实');
}
export function readSlot(slots:TimelineSlot[],key:string|null) {
  return key?slots.find(s=>s.key===key)||null:[...slots].reverse().find(s=>s.bar)||null;
}
export function adjacentSlot(slots:TimelineSlot[],key:string|null,direction:-1|1,validOnly=false) {
  let index=slots.findIndex(s=>s.key===(key||readSlot(slots,null)?.key));
  if(index<0)return null;
  for(index+=direction;index>=0&&index<slots.length;index+=direction)if(!validOnly||slots[index].bar)return slots[index];
  return null;
}
/** Display precision reflects supplied decimals, not a claim about exchange ticks. */
export function pricePrecision(bars:Bar[]) {
  let precision=2;for(const b of bars)for(const n of [b.open,b.high,b.low,b.close])precision=Math.max(precision,new Decimal(n).decimalPlaces());return precision;
}
export function displayPrice(n:string|null|undefined,precision:number){return n==null?'—':new Decimal(n).toFixed(precision);}
export function readingState(slot:TimelineSlot|null,last:Bar|undefined,interrupted:boolean) {
  if(!slot)return '数据待定位';
  if(!slot.bar)return slot.kind==='closed'?'正常休市':slot.kind==='no-trades'?'来源确认无成交':slot.kind==='disconnect'?'中断待补':'数据待核实';
  if(interrupted&&slot.bar.state!=='confirmed'&&slot.bar.barKey===last?.barKey)return '已冻结 · 待核对';
  return slot.bar.state==='confirmed'?'已收线':slot.bar.state==='ended'?'待历史核对':'形成中';
}
export function averageSeries(bars:Bar[],slots:TimelineSlot[],gaps:Gap[],context?:{interval:Interval;calendarSlots:string[]}) {
  const effective=timelineGaps(slots,gaps);
  if(context?.interval.endsWith('m')) {
    const calendar=new Set(context.calendarSlots),starts=new Set(bars.map(bar=>bar.periodStart));
    const missingStarts=[...calendar].filter(start=>!starts.has(start)).sort();let missingIndex=0;
    for(let i=1;i<bars.length;i++) {
      const previous=bars[i-1],current=bars[i];
      if(previous.periodEnd===current.periodStart)continue;
      const covered=calendar.has(previous.periodStart)&&calendar.has(current.periodStart);
      while(missingIndex<missingStarts.length&&missingStarts[missingIndex]<=previous.periodStart)missingIndex++;
      const missing=missingIndex<missingStarts.length&&missingStarts[missingIndex]<current.periodStart;
      if(!covered||missing||previous.periodEnd>current.periodStart)effective.push({from:previous.periodStart,to:current.periodStart,kind:'unknown',reason:'相邻历史柱的连续性尚未核实'});
    }
  }
  return new Map([5,10,20].map(n=>[n,new Map(movingAverage(bars,n,effective).map(p=>[p.barKey,p.value]))]));
}
export function averageSegments(slots:TimelineSlot[],values:Map<string,string|null>) {
  const segments:{key:string;value:string}[][]=[];let segment:{key:string;value:string}[]=[];
  for(const slot of slots){const value=slot.bar?values.get(slot.key):null;if(value==null){if(segment.length)segments.push(segment);segment=[];}else segment.push({key:slot.key,value});}
  if(segment.length)segments.push(segment);return segments;
}

export function observe(listingId:string,slot:TimelineSlot,interval:Interval):Observation {
  return interval.endsWith('m')?{listingId,kind:'instant',at:slot.start,tradingDate:slot.tradingDate}:{listingId,kind:'date',tradingDate:slot.tradingDate};
}
export const observationKey=(anchor:Observation|null)=>anchor?anchor.listingId+':'+(anchor.kind==='instant'?anchor.at:anchor.tradingDate):'';
export type Location={slot:TimelineSlot|null;reason:string;earlier:boolean;byDate:boolean};
/** Date labels and native half-open intervals are intentionally separate. */
export function locateObservation(anchor:Observation,slots:TimelineSlot[],interval:Interval,zone:string,calendarSlots:string[]):Location {
  const date=anchor.tradingDate,byDate=anchor.kind==='date'&&interval.endsWith('m');
  const calendarOpen=byDate?calendarSlots.filter(t=>tradingDate(t,zone)===date).sort()[0]:undefined;
  const opening=calendarOpen||(byDate?slots.filter(s=>s.bar&&s.tradingDate===date&&localTime(s.start,zone).slice(0,5)==='09:30').map(s=>s.start).sort()[0]:undefined);
  let slot:TimelineSlot|undefined;
  if(interval.endsWith('m')){
    if(anchor.kind==='instant')slot=slots.find(s=>s.start===anchor.at||(s.start<=anchor.at&&!!s.end&&anchor.at<s.end));
    else {
      // The dated provider calendar can prove an AFTERNOON-only 13:00 open.
      // Outside its recent coverage, an isolated 13:00 history row cannot.
      if(opening)slot=slots.find(s=>s.start===opening);
    }
  }else if(interval==='day')slot=slots.find(s=>s.tradingDate===date);
  else slot=slots.find(s=>{
    if(!s.bar||s.tradingDate>date)return false;
    const endDate=tradingDate(s.bar.periodEnd,zone),midnight=localTime(s.bar.periodEnd,zone)==='00:00:00';
    return date<endDate||(!midnight&&date===endDate);
  });
  if(slot)return {slot,reason:byDate?'按交易日定位至已核实开盘槽':'',earlier:false,byDate};
  const first=slots[0],last=slots.at(-1);
  const earlier=!!first&&(interval.endsWith('m')&&anchor.kind==='instant'?anchor.at<first.start:date<first.tradingDate||(byDate&&date===first.tradingDate&&!!opening&&opening<first.start));
  let reason='该时段历史尚未取得';
  if(byDate&&slots.some(s=>s.tradingDate===date))reason='按交易日定位：该日开盘槽尚未核实，近期日历不代表全历史覆盖';
  else if(last&&(date>last.tradingDate||(interval.endsWith('m')&&anchor.kind==='instant'&&anchor.at>=(last.end||last.start))))reason='目标晚于可用数据末端，保留原观察时刻';
  else if(!earlier&&slots.length)reason='该时段无已核实的原生柱或交易槽';
  return {slot:null,reason,earlier,byDate};
}
export function locateResponse(anchor:Observation,data:BarsResponse):Location {
  if(anchor.listingId!==data.instrument.id)return {slot:null,reason:'证券不匹配',earlier:false,byDate:false};
  const zone=data.instrument.market==='US'?'America/New_York':'Asia/Hong_Kong';
  const slots=buildTimeline({...data,zone,now:data.serverTime,interrupted:data.status.connection==='disconnected'});
  return locateObservation(anchor,slots,data.interval,zone,data.calendarSlots);
}
