import test from 'node:test';
import assert from 'node:assert/strict';
import {buildTimeline,locateObservation,observe,rangeLabel,movingAverage} from '../frontend/src/modules/stock-kline/model';
import {prototypeBars,prototypeFive,aggregate} from './fixtures/stock-kline-iteration';
import {syntheticBar} from './fixtures/stock-kline';
import type {Bar,Interval} from '../backend/src/stock-kline/types';
const zone='Asia/Hong_Kong',id='HK:00700';
const slots=(bars:Bar[],interval:Interval,calendarSlots:string[]=[])=>buildTimeline({bars,interval,calendarSlots,zone,missingSlots:[],gaps:[],now:Date.parse('2026-12-12T00:00:00Z'),interrupted:false});
test('5 → 15 → day → week → month → 5 retains the original 14:10 instant and native interval values',()=>{
  const source=slots(prototypeFive(),'5m')[14],anchor=observe(id,source,'5m');
  const keys=['2026-12-11T06:10:00.000Z','2026-12-11T06:00:00.000Z','2026-12-10T16:00:00.000Z','2026-12-06T16:00:00.000Z','2026-11-30T16:00:00.000Z','2026-12-11T06:10:00.000Z'];
  (['5m','15m','day','week','month','5m'] as Interval[]).forEach((iv,i)=>assert.equal(locateObservation(anchor,slots(prototypeBars(iv),iv),iv,zone,[]).slot?.key,keys[i]));
  const fifteen=locateObservation(anchor,slots(prototypeBars('15m'),'15m'),'15m',zone,[]).slot!.bar!;
  assert.deepEqual([fifteen.open,fifteen.high,fifteen.low,fifteen.close,fifteen.volumeShares],['400.8','401.8','400.6','401.6','343500']);
  assert.equal(movingAverage(prototypeFive(),5,[])[14].value,'401.04');assert.equal(movingAverage(prototypeBars('15m'),5,[])[4].value,'400.24');
  assert.equal(aggregate(prototypeFive().slice(12,15),fifteen.periodStart,fifteen.periodEnd).volumeShares,fifteen.volumeShares);
});
test('14:15 is in the next native 15m half-open interval; noon is never rounded into a lunch-spanning candle',()=>{
  const anchor=observe(id,slots(prototypeFive(),'5m')[15],'5m');
  assert.equal(locateObservation(anchor,slots(prototypeBars('15m'),'15m'),'15m',zone,[]).slot?.start,'2026-12-11T06:15:00.000Z');
  const short=syntheticBar('2026-12-11T03:30:00.000Z',{periodEnd:'2026-12-11T04:00:00.000Z'}),afternoon=syntheticBar('2026-12-11T05:00:00.000Z',{periodEnd:'2026-12-11T06:00:00.000Z'});
  assert.equal(locateObservation({listingId:id,kind:'instant',at:'2026-12-11T04:10:00.000Z',tradingDate:'2026-12-11'},slots([short,afternoon],'60m'),'60m',zone,[]).slot,null);
});
test('half-day CAS and US early close / DST use native ends, never a fixed bucket or a UTC midnight',()=>{
  const hk=syntheticBar('2026-12-11T03:55:00.000Z',{periodEnd:'2026-12-11T04:10:00.000Z'});
  const input=slots([hk],'5m');assert.ok(locateObservation({listingId:id,kind:'instant',at:'2026-12-11T04:09:00.000Z',tradingDate:'2026-12-11'},input,'5m',zone,[]).slot);
  assert.equal(locateObservation({listingId:id,kind:'instant',at:hk.periodEnd,tradingDate:'2026-12-11'},input,'5m',zone,[]).slot,null);
  for(const [date,start,end] of [['2026-03-06','2026-03-06T14:30:00.000Z','2026-03-06T15:30:00.000Z'],['2026-03-09','2026-03-09T13:30:00.000Z','2026-03-09T14:30:00.000Z'],['2026-11-27','2026-11-27T17:30:00.000Z','2026-11-27T18:00:00.000Z']]){
    const b=syntheticBar(start,{periodEnd:end,tradingDate:date});const s=slots([b],'60m');
    const a={listingId:'NASDAQ:AAPL',kind:'instant' as const,at:new Date(Date.parse(end)-1).toISOString(),tradingDate:date};assert.equal(locateObservation(a,s,'60m','America/New_York',[]).slot?.start,start);
    assert.equal(locateObservation({...a,at:end},s,'60m','America/New_York',[]).slot,null);
  }
});
test('date-only anchors use a verified open, include AFTERNOON sessions, and reject a truncated history 13:00',()=>{
  const day=observe(id,slots(prototypeBars('day'),'day')[0],'day');assert.equal(day.kind,'date');
  const rows=slots(prototypeFive(),'5m'),open=prototypeFive()[0].periodStart;
  const afternoon=locateObservation(day,rows,'5m',zone,[open]);assert.equal(afternoon.slot?.start,open);assert.equal(afternoon.byDate,true);
  assert.equal(locateObservation(day,rows,'5m',zone,[]).slot,null);assert.equal(locateObservation(day,rows,'5m',zone,[]).earlier,false);
  const gap=buildTimeline({bars:prototypeFive().slice(1),interval:'5m',calendarSlots:[open,prototypeFive()[1].periodStart],zone,missingSlots:[open],gaps:[],now:Date.parse('2026-12-12T00:00:00Z'),interrupted:false});
  assert.equal(locateObservation(day,gap,'5m',zone,[open]).slot?.bar,null);assert.equal(locateObservation(day,gap,'5m',zone,[open]).slot?.start,open);
  const morning=syntheticBar('2026-12-11T01:30:00.000Z');assert.equal(locateObservation(day,slots([morning],'5m'),'5m',zone,[]).slot?.key,morning.barKey);
});
test('provisional week/month midnight endpoints stay exclusive and are labelled provisional',()=>{
  const b={...prototypeBars('week')[0],periodEnd:'2026-12-13T16:00:00.000Z'};
  assert.match(rangeLabel(b,'week',zone),/暂定/);assert.ok(!rangeLabel(b,'week',zone).includes('12-14'));
  assert.equal(locateObservation({listingId:id,kind:'date',tradingDate:'2026-12-14'},slots([b],'week'),'week',zone,[]).slot,null);
  const month={...prototypeBars('month')[0],periodEnd:'2026-12-31T16:00:00.000Z'};assert.match(rangeLabel(month,'month',zone),/暂定/);
});
test('outside coverage does not substitute the last bar; only earlier targets ask for pages',()=>{
  const input=slots(prototypeFive(),'5m');
  for(const [date,at,earlier] of [['2026-12-10','2026-12-10T06:10:00.000Z',true],['2026-12-14','2026-12-14T06:10:00.000Z',false]] as const){
    const r=locateObservation({listingId:id,kind:'instant',at,tradingDate:date},input,'5m',zone,[]);assert.equal(r.slot,null);assert.equal(r.earlier,earlier);
  }
});
