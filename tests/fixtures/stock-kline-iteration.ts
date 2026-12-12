import Decimal from 'decimal.js';
import type {Bar,Interval} from '../../backend/src/stock-kline/types';
import {syntheticBar} from './stock-kline';
// Artificial source data shared by the three approved frames; no account data.
const values=[
  ['398.8','399.2','398.6','399','68000'],['399','399.2','398.6','398.8','60500'],['398.8','399.4','398.8','399.2','79000'],
  ['399.2','399.8','399','399.6','110000'],['399.6','399.8','399.2','399.4','81000'],['399.4','400','399.2','399.8','103000'],
  ['399.8','400.2','399.6','400','96500'],['400','400.2','399.4','399.6','112000'],['399.6','400','399.2','399.8','87000'],
  ['399.8','400.4','399.6','400.2','92500'],['400.2','400.8','400','400.6','126000'],['400.6','401','400.4','400.8','107500'],
  ['400.8','401.4','400.6','401.2','131000'],['401.2','401.4','400.8','401','88500'],['401','401.8','400.8','401.6','124000'],
  ['401.6','402','401.4','401.8','109000'],['401.8','402','401','401.2','121000'],['401.2','401.8','401','401.6','91500'],
  ['401.6','402.2','401.4','401.8','104000'],['401.8','402.2','401.6','402','62500']];
export function prototypeFive():Bar[]{return values.map(([open,high,low,close,volumeShares],i)=>syntheticBar(new Date(Date.parse('2026-12-11T05:00:00.000Z')+i*300000).toISOString(),{open,high,low,close,volumeShares,state:i===19?'forming':'confirmed'}));}
export function aggregate(rows:Bar[],start:string,end:string):Bar {
  return {...rows[0],barKey:start,periodStart:start,periodEnd:end,open:rows[0].open,high:Decimal.max(...rows.map(b=>b.high)).toFixed(),low:Decimal.min(...rows.map(b=>b.low)).toFixed(),close:rows.at(-1)!.close,volumeShares:Decimal.sum(...rows.map(b=>b.volumeShares)).toFixed(),state:rows.some(b=>b.state==='forming')?'forming':'confirmed'};
}
export function prototypeBars(iv:Interval):Bar[]{
  const five=prototypeFive();
  if(iv==='5m')return five;
  if(iv==='15m'||iv==='60m'){const size=iv==='15m'?3:12;return Array.from({length:Math.ceil(five.length/size)},(_,i)=>{const group=five.slice(i*size,(i+1)*size),start=group[0].periodStart;return aggregate(group,start,new Date(Date.parse(start)+size*300000).toISOString());});}
  if(iv==='1m')return five.flatMap(b=>{const count=b.state==='forming'?3:5;return Array.from({length:count},(_,i)=>{const start=new Date(Date.parse(b.periodStart)+i*60000).toISOString();return {...b,barKey:start,periodStart:start,periodEnd:new Date(Date.parse(start)+60000).toISOString(),open:b.open,high:i===Math.min(2,count-1)?b.high:i===count-1?Decimal.max(b.open,b.close).toFixed():b.open,low:i===0?b.low:i===count-1?Decimal.min(b.open,b.close).toFixed():b.open,close:i===count-1?b.close:b.open,volumeShares:new Decimal(b.volumeShares).div(count).floor().plus(i<Number(BigInt(b.volumeShares)%BigInt(count))?1:0).toFixed(),state:b.state==='forming'&&i===count-1?'forming':'confirmed'};});});
  const start=iv==='day'?'2026-12-10T16:00:00.000Z':iv==='week'?'2026-12-06T16:00:00.000Z':'2026-11-30T16:00:00.000Z';
  return [{...aggregate(five,start,iv==='day'?'2026-12-11T08:10:00.000Z':iv==='week'?'2026-12-13T16:00:00.000Z':'2026-12-31T16:00:00.000Z'),tradingDate:iv==='day'?'2026-12-11':iv==='week'?'2026-12-07':'2026-12-01',sourceTimeKey:(iv==='day'?'2026-12-11':iv==='week'?'2026-12-07':'2026-12-01')+' 00:00:00'}];
}
