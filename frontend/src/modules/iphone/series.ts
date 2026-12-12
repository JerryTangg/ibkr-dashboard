import type {ComparisonSummary, PerformancePeriod} from '@backend/performance-comparison';
import {isAmount, usd} from './balances';

export const intervals = [
  ['1m','1月'], ['3m','3月'], ['6m','6月'], ['1y','1年'], ['all','全部'],
] as const;

type Curve = Pick<ComparisonSummary,'snapshotId'|'period'|'method'|'currency'|'navPoints'>;
export function chartRows(input:Curve, snapshot:string, period:PerformancePeriod) {
  if (input.snapshotId!==snapshot || input.period!==period || input.method!=='twr' || input.currency!=='USD')
    throw Error('账户版本已变更，请重新读取');
  if (!input.navPoints?.length) throw Error('暂无该期间的净资产记录');
  let previous = -Infinity;
  return input.navPoints.map(({date,nav})=>{
    if (typeof date!=='string' || !/^\d{8}$/.test(date) || !isAmount(nav))
      throw Error('净资产记录不完整');
    const at = Date.UTC(+date.slice(0,4),+date.slice(4,6)-1,+date.slice(6));
    if (!(at > previous) || new Date(at).toISOString().slice(0,10).replaceAll('-','')!==date)
      throw Error('净资产记录不完整');
    previous = at;
    return {at, date, nav, value:Number(nav)};
  });
}

type Rows = ReturnType<typeof chartRows>;
const day = 86400000;

// Travel by recorded closes. Weekends and missing observations are never
// filled in, and both the spoken and displayed balances use the API decimal.
export function closeByKey(index:number, last:number, key:string) {
  switch (key) {
    case 'ArrowLeft': case 'ArrowDown': return Math.max(0,index-1);
    case 'ArrowRight': case 'ArrowUp': return Math.min(last,index+1);
    case 'PageDown': return Math.max(0,index-10);
    case 'PageUp': return Math.min(last,index+10);
    case 'Home': return 0;
    case 'End': return last;
    default: return undefined;
  }
}

export function closeReadout(rows:Rows,index:number) {
  const {date,nav}=rows[index];
  const year=date.slice(0,4), month=date.slice(4,6), day=date.slice(6);
  const monthDay=Number(month)+'月'+Number(day)+'日';
  const full=year+'年'+monthDay;
  const amount=usd(nav);
  return {
    dateTime:[year,month,day].join('-'),
    label:rows[0].date.slice(0,4)===rows[rows.length-1].date.slice(0,4) ? monthDay : full,
    amount,
    spoken:full+'，净资产'+amount.replace('$','')+'美元',
  };
}

// Select a recorded valuation, never a synthetic point between two closes.
export function nearestClose(rows:Rows, at:number) {
  let lo=0, hi=rows.length-1;
  while (lo<hi) {
    const mid=Math.floor((lo+hi)/2);
    if (rows[mid].at<at) lo=mid+1;
    else hi=mid;
  }
  return lo>0 && at-rows[lo-1].at<=rows[lo].at-at ? lo-1 : lo;
}

export function calendarAxis(first:number, last:number) {
  const days=(last-first)/day;
  const start=new Date(first), end=new Date(last);
  const year=start.getUTCFullYear(), month=start.getUTCMonth();
  const sameYear=year===end.getUTCFullYear();
  const ticks:number[]=[];
  if (days<=60) {
    const count=Math.min(days,5);
    for (let i=0;i<=count;i++) ticks.push(first+Math.round(i*days/(count || 1))*day);
    return {ticks,format:(at:number)=>{
      const d=new Date(at);
      return (d.getUTCMonth()+1)+'/'+d.getUTCDate();
    }};
  }
  // Anchor labels to the calendar, independent of weekends and exchange holidays.
  const months=(end.getUTCFullYear()-year)*12+end.getUTCMonth()-month;
  const step=[1,2,3,6,12].find(n=>months<=6*n) ?? 12*Math.ceil(months/72);
  for (let m=month;m<=month+months;m++) {
    if (m%step!==0) continue;
    const at=Date.UTC(year,m,1);
    if (at>=first) ticks.push(at);
  }
  return {ticks,format:(at:number)=>{
    const d=new Date(at);
    if (step>=12) return String(d.getUTCFullYear());
    return sameYear ? (d.getUTCMonth()+1)+'月' : String(d.getUTCFullYear()).slice(-2)+'/'+(d.getUTCMonth()+1);
  }};
}

export function valueTicks(rows:Rows) {
  let low=rows[0].value, high=low;
  for (const {value} of rows) {
    low=Math.min(low,value);
    high=Math.max(high,value);
  }
  if (low===high) {
    const padding=Math.max(0.03,Math.abs(low)*0.01);
    low-=padding;
    high+=padding;
  }
  const interval=Math.max(0.01,(high-low)/6);
  const unit=10**Math.floor(Math.log10(interval));
  const step=unit*([1,2,4,5].find(n=>n*unit>=interval) ?? 10);
  const start=Math.floor(low/step), end=Math.ceil(high/step);
  return Array.from({length:end-start+1},(_,i)=>Number(((start+i)*step).toFixed(2)));
}
