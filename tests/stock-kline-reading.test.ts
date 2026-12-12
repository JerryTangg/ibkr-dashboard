import test from 'node:test';
import assert from 'node:assert/strict';
import {adjacentSlot,averageSegments,averageSeries,buildTimeline,readSlot,readingState,slotLabel,timelineGaps,movingAverage,pricePrecision,displayPrice} from '../frontend/src/modules/stock-kline/model';
import {syntheticBar} from './fixtures/stock-kline';
const at=(time:string)=>'2026-12-11T'+time+':00.000Z';
const base=()=>({bars:[syntheticBar(at('06:35'),{state:'forming',volumeShares:'62500'})],missingSlots:[at('06:40'),at('06:45')],calendarSlots:[at('06:35'),at('06:40'),at('06:45'),at('06:50')],gaps:[{from:at('06:35'),to:at('06:50'),kind:'disconnect' as const,reason:'连接中断'}],interval:'5m' as const,zone:'Asia/Hong_Kong',now:Date.parse(at('06:50')),interrupted:true});

test('empty slots have their own time and null values; a frozen bar and genuine zero shares remain readable',()=>{
  const input=base(),slots=buildTimeline(input),gap=readSlot(slots,at('06:40'))!;
  assert.equal(slots.length,3);assert.equal(slotLabel(gap,'5m',input.zone),'14:40–14:45');assert.equal(gap.bar,null);assert.equal(gap.kind,'disconnect');
  assert.equal(readSlot(slots,null)?.bar?.volumeShares,'62500');assert.equal(readSlot(slots,'uncovered'),null);
  input.bars.push(syntheticBar(at('06:40'),{volumeShares:'0'}));const replaced=buildTimeline(input);
  assert.equal(replaced.length,3);assert.equal(readSlot(replaced,gap.key)?.bar?.volumeShares,'0');
});
test('keyboard and button traversal pass every slot; previous valid alone skips gaps and refill keeps its key',()=>{
  const input=base(),slots=buildTimeline(input);
  assert.equal(adjacentSlot(slots,at('06:35'),1)?.key,at('06:40'));
  assert.equal(adjacentSlot(slots,at('06:40'),1)?.key,at('06:45'));
  assert.equal(adjacentSlot(slots,at('06:45'),-1)?.key,at('06:40'));
  assert.equal(adjacentSlot(slots,at('06:45'),-1,true)?.key,at('06:35'));
  input.bars.push(syntheticBar(at('06:40'),{volumeShares:'131000'}));
  assert.equal(readSlot(buildTimeline(input),at('06:40'))?.bar?.volumeShares,'131000');
});
test('only arrived verified calendar starts become slots; lunch, holidays and uncertain short/CAS ends are not invented',()=>{
  const input=base();input.missingSlots=[];const slots=buildTimeline(input);assert.equal(slots.length,3);assert.ok(!slots.some(s=>s.key===at('06:50')));
  input.calendarSlots=[];assert.equal(buildTimeline(input).length,1);
  const short=buildTimeline({...base(),interval:'60m',missingSlots:[at('03:30')],calendarSlots:[at('03:30'),at('05:00')],bars:[]});
  assert.equal(short[0].end,null);assert.equal(slotLabel(short[0],'60m','Asia/Hong_Kong'),'11:30 · 结束待核实');
  const closed=buildTimeline({...base(),gaps:[{from:at('06:35'),to:at('06:50'),kind:'no-trades',reason:'来源确认无成交'}]});assert.equal(closed[1].kind,'no-trades');
});
test('MA warmup and visual whitespace break at missing data even without an explicit Gap object',()=>{
  const input=base();input.gaps=[];input.bars=Array.from({length:5},(_,i)=>syntheticBar(new Date(Date.parse(at('06:10'))+i*300000).toISOString()));
  input.bars.push(syntheticBar(at('06:45')));const slots=buildTimeline(input),ma=movingAverage(input.bars,5,timelineGaps(slots,[]));
  assert.equal(ma[4].value,'401.6');assert.equal(ma[5].value,null);assert.equal(readSlot(slots,at('06:40'))?.bar,null);
});
test('axis and reading precision preserve distinct supplied decimal prices',()=>{
  const bars=[syntheticBar(undefined,{open:'0.123',high:'0.124',low:'0.122',close:'0.124'})];
  const precision=pricePrecision(bars);assert.equal(precision,3);assert.equal(displayPrice(bars[0].open,precision),'0.123');assert.equal(displayPrice(bars[0].close,precision),'0.124');
  assert.equal(pricePrecision([syntheticBar(undefined,{close:'0.1230000001'})]),10);
  assert.equal(displayPrice('0.1230000001',10),'0.1230000001');
});
test('disconnect only freezes an incomplete tail; confirmed closed-market or historical bars stay closed',()=>{
  const input=base(),partial=readSlot(buildTimeline(input),null)!;assert.equal(readingState(partial,input.bars[0],true),'已冻结 · 待核对');
  input.bars[0]={...input.bars[0],state:'confirmed'};const confirmed=readSlot(buildTimeline(input),null)!;
  assert.equal(readingState(confirmed,input.bars[0],true),'已收线');
});
test('precision scan remains bounded for long loaded history',()=>{
  assert.equal(pricePrecision(Array.from({length:40000},()=>syntheticBar())) ,2);
});
test('two warmed-up MA sides use distinct drawing segments, with no line across an internal empty slot',()=>{
  const all=Array.from({length:21},(_,i)=>syntheticBar(new Date(Date.parse(at('05:00'))+i*300000).toISOString()));
  const absent=all[10],bars=all.filter((_,i)=>i!==10),slots=buildTimeline({...base(),bars,missingSlots:[absent.barKey],calendarSlots:all.map(b=>b.barKey),interrupted:false});
  const segments=averageSegments(slots,averageSeries(bars,slots,[]).get(5)!);
  assert.equal(segments.length,2);assert.ok(segments[0].every(v=>v.key<absent.barKey));assert.ok(segments[1].every(v=>v.key>absent.barKey));assert.equal(segments[1][0].key,all[15].barKey);
});
