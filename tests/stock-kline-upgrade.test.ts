import test from 'node:test';
import assert from 'node:assert/strict';
import {createKlineFixture, syntheticBar, syntheticIdentity} from './fixtures/stock-kline';
import {fillGaps, validateBar, validateIdentity} from '../backend/src/stock-kline/domain';
import {movingAverage,averageSeries,buildTimeline} from '../frontend/src/modules/stock-kline/model';
import type {BarsResponse, Gap} from '../backend/src/stock-kline/types';

test('native HK one-minute end labels and explicit incomplete slots have stable keys', () => {
  const identity = validateIdentity({...syntheticIdentity, timeRule: 'futu-rth-end-v2'}, 'HK:00700');
  const bar = syntheticBar('2026-12-11T01:30:00.000Z', {periodEnd: '2026-12-11T01:31:00.000Z', sourceTimeKey: '2026-12-11 09:31:00'});
  assert.equal(validateBar(bar, '1m', identity).barKey, bar.barKey);
  assert.throws(() => validateBar({...bar, sourceTimeKey: '2026-12-11 09:30:00'}, '1m', identity), {code: 'TIME_RULE_REJECTED'});
  assert.throws(() => validateBar(bar, '1m', syntheticIdentity), {code: 'TIME_RULE_REQUIRED'});
  const gap: Gap = {from: '2026-12-11T01:50:00.000Z', to: '2026-12-11T02:00:00.000Z', kind: 'unknown', reason: 'Synthetic incomplete fields', slot: true};
  const filled = syntheticBar('2026-12-11T01:50:00.000Z');
  assert.deepEqual(fillGaps([gap], [filled]), [{...gap, from: '2026-12-11T01:55:00.000Z'}]);
  const bars = [30,35,40,45,55,60,65,70,75].map((minute, i) => syntheticBar(`2026-12-11T${minute < 60 ? '01' : '02'}:${String(minute % 60).padStart(2,'0')}:00.000Z`, {close: String(10 + i)}));
  const averages = movingAverage(bars, 5, [{...gap, to: '2026-12-11T01:55:00.000Z'}]);
  assert.equal(averages[4].value, null); assert.equal(averages[7].value, null); assert.equal(averages[8].value, '16');
});

test('MA on an older page cannot cross unproven continuity, while a verified lunch keeps its native window',()=>{
  const make=(minute:number,i:number)=>syntheticBar(new Date(Date.parse('2026-12-11T01:00:00Z')+minute*60000).toISOString(),{close:String(10+i),high:String(20+i),low:'1',open:'10'});
  const bars=[30,35,40,45,55,60,65,70,75].map(make);
  const slots=buildTimeline({bars,missingSlots:[],calendarSlots:[],gaps:[],interval:'5m',zone:'Asia/Hong_Kong',now:Date.now(),interrupted:false});
  const series=averageSeries(bars,slots,[],{interval:'5m',calendarSlots:[]}).get(5)!;
  assert.equal(series.get(bars[4].barKey),null);assert.equal(series.get(bars[7].barKey),null);assert.equal(series.get(bars[8].barKey),'16');
  const lunch=[155,160,165,170,175,240].map(make),calendarSlots=lunch.map(bar=>bar.barKey),timeline=buildTimeline({bars:lunch,missingSlots:[],calendarSlots,gaps:[],interval:'5m',zone:'Asia/Hong_Kong',now:Date.now(),interrupted:false});
  assert.equal(averageSeries(lunch,timeline,[],{interval:'5m',calendarSlots}).get(5)!.get(lunch[5].barKey),'13');
  assert.equal(averageSeries(lunch,timeline,[],{interval:'5m',calendarSlots:[]}).get(5)!.get(lunch[5].barKey),null);
});

test('same-lease history restart is idempotent and rejects old pages before a complete replacement publishes', async () => {
  const f = await createKlineFixture();
  try {
    const view = await f.open(), w = (await f.claim()).work[0], oldId = w.tasks[0].id;
    const history = {taskId: oldId, page: 0, done: false, exhausted: false, from: '2026-12-01T00:00:00.000Z', through: '2026-12-12T00:00:00.000Z', bars: [syntheticBar()]};
    assert.equal((await f.ingest(f.batch(w, {history}))).status, 200); w.nextBatch++;
    const restart = {collectorId: 'synthetic-collector', seriesId: w.seriesId, epoch: w.epoch, batch: w.nextBatch, receivedAt: new Date().toISOString(), restartHistory: {taskId: oldId, expectedPage: 1, generation: w.generation}};
    const response = await f.ingest(restart); assert.equal(response.status, 200);
    const receipt = await response.json() as any; assert.ok(receipt.restartedTaskId); w.nextBatch++;
    assert.equal((await (await f.ingest(restart)).json() as any).restartedTaskId, receipt.restartedTaskId);
    assert.equal((await f.ingest(f.batch(w, {history: {...history, page: 1, done: true}}))).status, 409);
    assert.equal((await f.json<BarsResponse>(`stock-kline/views/${view.viewId}/bars`)).bars.length, 0);
    const resumed = (await f.claim()).work[0]; assert.equal(resumed.epoch, w.epoch); assert.equal(resumed.tasks[0].page, 0);
    assert.equal((await f.ingest(f.batch(w, {history: {...history, taskId: receipt.restartedTaskId, done: true}}))).status, 200);
    assert.equal((await f.json<BarsResponse>(`stock-kline/views/${view.viewId}/bars`)).bars.length, 1);
    assert.equal((await f.db.prepare('SELECT count(*) n FROM stock_kline_blocks').first())!.n, 1);
  } finally {await f.mf.dispose();}
});

test('legacy HK 1m claims only revision, then publishes new times and allows incremental recovery',async()=>{
  const f=await createKlineFixture();
  try {
    const v=await f.open('HK:00700','1m'),w=(await f.claim()).work[0];
    const bar=syntheticBar('2026-12-11T01:30:00.000Z',{periodEnd:'2026-12-11T01:31:00.000Z',sourceTimeKey:'2026-12-11 09:31:00'});
    const identity={...syntheticIdentity,timeRule:'futu-rth-end-v2'};
    await f.initial(w,[bar],{identity});
    const read=()=>f.json<BarsResponse>('stock-kline/views/'+v.viewId+'/bars');
    await f.db.prepare("UPDATE stock_kline_series SET head=json_remove(head,'$.identity.timeRule'),lease_until=0 WHERE id=?").bind(w.seriesId).run();
    await f.json('stock-kline/views/'+v.viewId+'/history','POST',{reason:'recover',before:null});
    assert.deepEqual((await read()).bars,[]);
    const next=(await f.claim()).work[0];
    assert.deepEqual(next.tasks.map(t=>t.kind),['revision']);
    const revision={taskId:next.tasks[0].id,page:0,done:true,exhausted:false,from:next.historyStart,through:next.historyEnd,bars:[bar]};
    assert.equal((await f.ingest(f.batch(next,{identity,history:{...revision,bars:[]}}))).status,409);
    assert.deepEqual((await read()).bars,[]);
    assert.equal((await f.ingest(f.batch(next,{identity,history:revision}))).status,200);
    const refreshed=await read();
    assert.equal(refreshed.generation,w.generation+1);
    assert.deepEqual(refreshed.bars.map(b=>b.barKey),[bar.barKey]);
    const after=(await f.claim()).work[0];
    assert.deepEqual(after.tasks.map(t=>t.kind),['recover']);
    assert.equal((await f.ingest(f.batch(after,{identity,history:{...revision,taskId:after.tasks[0].id}}))).status,200);
    assert.equal((await read()).generation,refreshed.generation);
  } finally {await f.mf.dispose();}
});

test('legacy 5m accepts a compatible time rule but a factor change schedules exclusive revision on first page',async()=>{
  const f=await createKlineFixture();
  try {
    const v=await f.open(),w=(await f.claim()).work[0];await f.initial(w);
    const identity={...syntheticIdentity,timeRule:'futu-rth-end-v2'};
    const read=()=>f.json<BarsResponse>('stock-kline/views/'+v.viewId+'/bars');
    await f.db.prepare('UPDATE stock_kline_series SET lease_until=0 WHERE id=?').bind(w.seriesId).run();
    const recovery=(await f.claim()).work[0];
    assert.equal(recovery.tasks[0].kind,'recover');
    const history={taskId:recovery.tasks[0].id,page:0,done:true,exhausted:false,from:recovery.historyStart,through:recovery.historyEnd,bars:[syntheticBar()]};
    assert.equal((await f.ingest(f.batch(recovery,{identity,history}))).status,200);
    assert.equal((await read()).generation,w.generation);
    assert.equal((await read()).bars.length,1);
    await f.json('stock-kline/views/'+v.viewId+'/history','POST',{reason:'recover',before:null});
    const changed=(await f.claim()).work[0];
    const revised={...identity,factorFingerprint:'b'.repeat(64)};
    const refused=await f.ingest(f.batch(changed,{identity:revised,history:{...history,taskId:changed.tasks[0].id,done:false}}));
    assert.equal(refused.status,409);
    assert.equal((await refused.json() as {error:string}).error,'REBUILD_REQUIRED');
    const revision=(await f.claim()).work[0];
    assert.deepEqual(revision.tasks.map(t=>t.kind),['revision']);
    assert.equal((await f.ingest(f.batch(revision,{identity:revised,history:{...history,taskId:revision.tasks[0].id}}))).status,200);
    assert.equal((await read()).generation,w.generation+1);
  } finally {await f.mf.dispose();}
});

test('restart forgets unpublished holes and slots, keeps both bounds and publishes the complete replacement atomically',async()=>{
  const f=await createKlineFixture();
  try {
    const v=await f.open(),w=(await f.claim()).work[0],oldId=w.tasks[0].id;
    const read=()=>f.json<BarsResponse>('stock-kline/views/'+v.viewId+'/bars');
    const before=await read();
    const history={taskId:oldId,page:0,done:false,exhausted:false,from:'2026-12-01T00:00:00.000Z',through:'2026-12-12T00:00:00.000Z',bars:[syntheticBar()]};
    const gap={from:'2026-12-11T06:05:00.000Z',to:'2026-12-11T06:10:00.000Z',kind:'unknown',slot:true,reason:'Synthetic gap'};
    const assertPrivate=async()=>{
      const data=await read();
      assert.equal(data.cursor,before.cursor);
      assert.deepEqual([data.bars,data.gaps,data.calendarSlots,data.missingSlots],[[],[],[],[]]);
      assert.equal(data.quote,null);
    };
    assert.equal((await f.ingest(f.batch(w,{history,gaps:[gap],expectedSlots:[gap.from]}))).status,200);w.nextBatch++;
    await assertPrivate();
    const r=await f.ingest({collectorId:'synthetic-collector',seriesId:w.seriesId,epoch:w.epoch,batch:w.nextBatch,receivedAt:new Date().toISOString(),restartHistory:{taskId:oldId,expectedPage:1,generation:w.generation}});
    const {restartedTaskId:taskId}=await r.json() as {restartedTaskId:string};w.nextBatch++;
    assert.ok(taskId);
    for(const bounds of [{from:'2026-12-11T00:00:00.000Z'},{through:'2026-12-13T00:00:00.000Z'}]){
      assert.equal((await f.ingest(f.batch(w,{history:{...history,...bounds,taskId,done:true}}))).status,409);
    }
    await assertPrivate();
    const replacementGap={...gap,from:'2026-12-11T06:00:00.000Z',to:gap.from};
    assert.equal((await f.ingest(f.batch(w,{history:{...history,taskId},gaps:[replacementGap],expectedSlots:[replacementGap.from]}))).status,200);w.nextBatch++;
    await assertPrivate();
    assert.equal((await f.ingest(f.batch(w,{history:{...history,taskId,page:1,done:true,bars:[]},expectedSlots:[gap.to]}))).status,200);
    const last=await read();
    assert.deepEqual(last.missingSlots,[replacementGap.from]);
    assert.deepEqual(last.calendarSlots,[replacementGap.from,gap.to]);
    assert.deepEqual(last.gaps,[replacementGap]);
    assert.equal(last.bars.length,1);assert.equal(last.cursor,before.cursor+1);
    assert.equal(await f.db.prepare('SELECT staged_context FROM stock_kline_tasks WHERE id=?').bind(taskId).first('staged_context'),null);
  } finally {await f.mf.dispose();}
});

test('unknown, delayed or disconnected source cannot assert live status or overwrite candles',async()=>{
  const f=await createKlineFixture();
  try {
    const v=await f.open(),w=(await f.claim()).work[0],first=await f.initial(w);
    const read=()=>f.json<BarsResponse>('stock-kline/views/'+v.viewId+'/bars');
    for(const change of [{permission:'unknown'},{permission:'delayed'},{connection:'disconnected'},{connection:'denied'}]){
      const status={...first.status,...change};
      assert.equal((await f.ingest(f.batch(w,{status}))).status,200);w.nextBatch++;
      assert.equal((await read()).status.liveAvailable,false);
      assert.equal((await f.ingest(f.batch(w,{status,bars:[syntheticBar(undefined,{close:'401.7'})]}))).status,422);
      assert.equal((await read()).bars[0].close,'401.6');
    }
  } finally {await f.mf.dispose();}
});
