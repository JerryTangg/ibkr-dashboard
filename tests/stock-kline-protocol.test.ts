import test from 'node:test';
import {locateResponse} from '../frontend/src/modules/stock-kline/model';
import assert from 'node:assert/strict';
import {createKlineFixture,syntheticBar,syntheticIdentity,syntheticStatus} from './fixtures/stock-kline';
import type {BarsResponse,UpdatesResponse,Work} from '../backend/src/stock-kline/types';

test('private stock chart works without financials, shares source demand and fences views, CSRF, machine routes and session deadlines',{timeout:40000},async()=>{
  const f=await createKlineFixture();
  try{
    const input={listingId:'HK:00700',interval:'5m',clientViewId:'same-chart-open'};
    assert.equal((await f.call('stock-kline/views','POST',input,{...f.headers,cookie:''})).status,423);
    assert.equal((await f.call('stock-kline/views','POST',input,{...f.headers,'X-Fomo-CSRF':''})).status,403);
    assert.equal((await f.call('stock-kline/views','POST',input,f.service)).status,403);
    assert.equal((await f.call('market/service/stock-kline/work','POST',{collectorId:'synthetic-collector'},{...f.service,origin:f.origin})).status,403);
    assert.equal((await f.call('market/service/stock-kline/other','POST',{},f.service)).status,404);
    const a=await f.open('HK:00700','5m','same-chart-open'),again=await f.open('HK:00700','5m','same-chart-open'),b=await f.open();
    assert.equal(a.viewId,again.viewId);assert.equal(a.seriesId,b.seriesId);assert.notEqual(a.viewId,b.viewId);
    assert.equal((await f.call('stock-kline/views','POST',{...input,interval:'1m'})).status,409);
    assert.equal((await f.claim()).work.length,1);
    const other='d'.repeat(64);await f.db.prepare('INSERT INTO access_sessions VALUES(?,?,?,?,?)').bind(f.sha(other),f.owner,'v',Date.now(),Date.now()).run();
    assert.equal((await f.call('stock-kline/views/'+a.viewId+'/bars','GET',undefined,{...f.headers,cookie:'__Host-fomo_access='+other})).status,410);
    const now=Date.now();await f.db.prepare('UPDATE access_sessions SET last_active_at=? WHERE token_hash=?').bind(now-899000,f.sha(f.token)).run();
    const renewed=await f.json<{expiresAt:number}>('stock-kline/views/'+a.viewId+'/renew','POST',{});assert.ok(renewed.expiresAt<=now+1000);
    assert.equal((await f.db.prepare('SELECT last_active_at AS n FROM access_sessions WHERE token_hash=?').bind(f.sha(f.token)).first<{n:number}>())!.n,now-899000);
    await f.db.prepare('UPDATE access_sessions SET last_active_at=0 WHERE token_hash=?').bind(f.sha(f.token)).run();assert.equal((await f.claim()).work.length,0);
    assert.equal(await f.db.prepare("SELECT value FROM app_state WHERE key='active_snapshot'").first(),null);
  }finally{await f.mf.dispose();}
});

test('candle batches are idempotent, replace cumulative shares, reject stale writers and recover discontinuous batches',{timeout:40000},async()=>{
  const f=await createKlineFixture();try{
    const v=await f.open(),w=(await f.claim()).work[0];const first=await f.initial(w);
    assert.equal((await f.ingest(first)).status,200);assert.equal((await f.ingest({...first,receivedAt:new Date(Date.now()+1).toISOString()})).status,409);
    const body=f.batch(w,{bars:[syntheticBar(undefined,{close:'401.7',volumeShares:'125000',state:'forming'})]});
    assert.equal((await f.ingest(body)).status,200);w.nextBatch++;
    const bars=await f.json<BarsResponse>('stock-kline/views/'+v.viewId+'/bars');assert.equal(bars.bars.length,1);assert.equal(bars.bars[0].volumeShares,'125000');assert.equal(bars.quote!.change,'4');
    const delta=await f.json<UpdatesResponse>('stock-kline/views/'+v.viewId+'/updates?after=1&generation=1');assert.equal(delta.changedBars[0].close,'401.7');assert.equal(delta.reset,false);
    assert.equal((await f.ingest(f.batch(w,{epoch:'old-epoch'}))).status,409);
    assert.equal((await f.ingest(f.batch(w,{batch:w.nextBatch+2}))).status,200);
    const broken=await f.json<BarsResponse>('stock-kline/views/'+v.viewId+'/bars');assert.equal(broken.status.connection,'backfilling');assert.ok(broken.gaps.some(g=>g.kind==='disconnect'));
    const state=await f.db.prepare('SELECT head FROM stock_kline_series WHERE id=?').bind(w.seriesId).first<{head:string}>(),h=JSON.parse(state!.head);h.heartbeatAt=Date.now()-20000;
    await f.db.prepare('UPDATE stock_kline_series SET head=? WHERE id=?').bind(JSON.stringify(h),w.seriesId).run();
    const countBefore=await f.db.prepare('SELECT COUNT(*) AS n FROM stock_kline_changes').first<{n:number}>();
    assert.equal((await f.json<BarsResponse>('stock-kline/views/'+v.viewId+'/bars')).status.connection,'disconnected');
    assert.deepEqual(await f.db.prepare('SELECT COUNT(*) AS n FROM stock_kline_changes').first(),countBefore);
    await f.db.prepare('UPDATE stock_kline_series SET lease_until=0 WHERE id=?').bind(w.seriesId).run();const replacement=(await f.claim()).work[0];assert.notEqual(w.epoch,replacement.epoch);assert.equal(replacement.nextBatch,1);
    assert.equal((await f.ingest(f.batch(w))).status,409);
  }finally{await f.mf.dispose();}
});

test('history pages publish atomically, retain old adjustment basis until full rebuild and invalidate bound cursors',{timeout:40000},async()=>{
  const f=await createKlineFixture();try{
    const v=await f.open(),w=(await f.claim()).work[0],bar=syntheticBar();
    const firstHistory={taskId:w.tasks[0].id,page:0,done:false,exhausted:false,from:'2026-12-01T00:00:00.000Z',through:'2026-12-12T00:00:00.000Z',bars:[bar]};
    const partial=f.batch(w,{history:firstHistory});
    assert.equal((await f.ingest(partial)).status,200);w.nextBatch++;
    assert.equal((await f.json<BarsResponse>('stock-kline/views/'+v.viewId+'/bars')).bars.length,0);
    const history={...firstHistory,page:1,done:true,bars:[syntheticBar('2026-12-11T06:15:00.000Z')]};
    assert.equal((await f.ingest(f.batch(w,{history:{...history,from:'2026-12-02T00:00:00.000Z'}}))).status,409);
    assert.equal((await f.ingest(f.batch(w,{history}))).status,200);w.nextBatch++;
    assert.equal((await f.json<BarsResponse>('stock-kline/views/'+v.viewId+'/bars')).bars.length,2);
    const changed={...syntheticIdentity,factorFingerprint:'b'.repeat(64)};
    assert.equal((await f.ingest(f.batch(w,{identity:changed}))).status,409);
    const revision=(await f.claim()).work[0].tasks.find(t=>t.kind==='revision')!;assert.ok(revision);
    const revise={taskId:revision.id,page:0,done:true,exhausted:false,from:'2026-12-01T00:00:00.000Z',through:'2026-12-12T00:00:00.000Z',bars:[{...bar,close:'401.5'}]};
    assert.equal((await f.ingest(f.batch(w,{identity:changed,history:{...revise,from:'2026-12-05T00:00:00.000Z'}}))).status,409);
    assert.equal((await f.ingest(f.batch(w,{identity:changed,history:revise}))).status,200);
    const next=await f.json<BarsResponse>('stock-kline/views/'+v.viewId+'/bars');assert.equal(next.generation,2);assert.equal(next.bars.length,1);assert.equal(next.bars[0].close,'401.5');
    const before=btoa(JSON.stringify({s:v.seriesId,g:1,b:bar.barKey}));assert.equal((await f.call('stock-kline/views/'+v.viewId+'/bars?before='+encodeURIComponent(before))).status,409);
    assert.equal((await f.json<UpdatesResponse>('stock-kline/views/'+v.viewId+'/updates?after=1&generation=1')).reset,true);
  }finally{await f.mf.dispose();}
});

test('unsupported listings remain explicit, unpublished staging is invisible, and concurrent batches have one winner',{timeout:40000},async()=>{
  const f=await createKlineFixture();try{
    const cn=await f.open('SH:600519');assert.equal((await f.json<BarsResponse>('stock-kline/views/'+cn.viewId+'/bars')).status.connection,'unsupported');assert.equal((await f.claim()).work.length,0);
    const v=await f.open(),w=(await f.claim()).work[0];await f.initial(w);
    const results=await Promise.all([f.ingest(f.batch(w,{bars:[syntheticBar(undefined,{close:'401.7'})]})),f.ingest(f.batch(w,{bars:[syntheticBar(undefined,{close:'401.6'})]}))]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    w.nextBatch++;
    assert.equal((await f.ingest(f.batch(w,{identity:{...syntheticIdentity,evidence:{...syntheticIdentity.evidence,split:false}},bars:[syntheticBar()]}))).status,422);
    assert.equal((await f.call('stock-kline/views/'+v.viewId,'DELETE')).status,200);assert.equal((await f.claim()).work.length,0);
  }finally{await f.mf.dispose();}
});

test('left paging excludes boundary duplicates, reads immutable blocks and isolates corruption from the hot window',{timeout:40000},async()=>{
  const f=await createKlineFixture();try{
    const v=await f.open(),w=(await f.claim()).work[0],all=[];
    for(const date of ['2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-07'])for(const [start,count] of [[570,30],[780,36]])for(let i=0;i<count;i++){
      const minute=start+i*5,t=Date.parse(date+'T00:00:00Z')+(minute-480)*60000;
      all.push(syntheticBar(new Date(t).toISOString()));
    }
    await f.initial(w,all);
    const first=await f.json<BarsResponse>('stock-kline/views/'+v.viewId+'/bars');assert.equal(first.bars.length,259);assert.ok(first.nextBefore);
    const second=await f.json<BarsResponse>('stock-kline/views/'+v.viewId+'/bars?before='+encodeURIComponent(first.nextBefore!));assert.equal(second.bars.length,71);
    assert.equal(second.bars.at(-1)!.barKey<first.bars[0].barKey,true);assert.equal(new Set([...second.bars,...first.bars].map(b=>b.barKey)).size,330);
    assert.deepEqual(second.historyRequest,{before:'2026-12-01T00:00:00.000Z'});
    const bad=await f.db.prepare('SELECT object_key FROM stock_kline_blocks WHERE series_id=? ORDER BY start LIMIT 1').bind(w.seriesId).first<{object_key:string}>();
    await (await f.mf.getR2Bucket('BUCKET')).put(bad!.object_key,'Synthetic corrupted bytes');
    assert.equal((await f.call('stock-kline/views/'+v.viewId+'/bars?before='+encodeURIComponent(first.nextBefore!))).status,503);
    assert.equal((await f.call('stock-kline/views/'+v.viewId+'/bars')).status,200);
  }finally{await f.mf.dispose();}
});

test('unchanged heartbeats do not grow the delta ring and only verified calendar slots form visible holes',{timeout:40000},async()=>{
  const f=await createKlineFixture();try{
    const v=await f.open(),w=(await f.claim()).work[0];await f.initial(w);
    const before=await f.json<BarsResponse>('stock-kline/views/'+v.viewId+'/bars');
    const heartbeat=f.batch(w,{quote:before.quote});assert.equal((await f.ingest(heartbeat)).status,200);w.nextBatch++;
    const same=await f.json<BarsResponse>('stock-kline/views/'+v.viewId+'/bars');assert.equal(same.cursor,before.cursor);
    const slots=['2026-12-11T06:15:00.000Z','2026-12-11T06:20:00.000Z','2026-12-11T06:25:00.000Z'];
    assert.equal((await f.ingest(f.batch(w,{quote:same.quote,status:{...syntheticStatus,connection:'disconnected'},expectedSlots:slots}))).status,200);
    const offline=await f.json<BarsResponse>('stock-kline/views/'+v.viewId+'/bars');assert.deepEqual(offline.missingSlots,slots);assert.deepEqual(offline.calendarSlots,slots);
    await f.db.prepare('DELETE FROM stock_kline_changes WHERE cursor=1').run();assert.equal((await f.json<UpdatesResponse>('stock-kline/views/'+v.viewId+'/updates?after=0&generation=1')).reset,true);
    await f.json('stock-kline/views/'+v.viewId+'/history','POST',{reason:'recover',before:null});
    const recovery=(await f.claim()).work[0],task=recovery.tasks.find(t=>t.kind==='recover')!;assert.ok(task);
    const repaired=[syntheticBar(undefined,{close:'401.7',volumeShares:'125000'}),...slots.map((start,i)=>syntheticBar(start,{close:String(401.6+i/10),volumeShares:String(20000+i)}))];
    assert.equal((await f.ingest(f.batch(recovery,{history:{taskId:task.id,page:0,done:true,exhausted:false,from:'2026-12-11T06:10:00.000Z',through:'2026-12-11T06:30:00.000Z',bars:repaired}}))).status,200);
    const restored=await f.json<BarsResponse>('stock-kline/views/'+v.viewId+'/bars');
    assert.equal(restored.generation,offline.generation);assert.equal(restored.status.connection,'connected');assert.deepEqual(restored.missingSlots,[]);
    assert.equal(restored.bars.length,4);assert.equal(restored.bars[0].volumeShares,'125000');assert.equal(new Set(restored.bars.map(b=>b.barKey)).size,4);assert.ok(restored.bars.every(b=>b.state==='confirmed'));
    recovery.nextBatch++;
    assert.equal((await f.ingest(f.batch(recovery,{status:{...syntheticStatus,marketPhase:'closed'}}))).status,200);
    assert.ok((await f.claim()).work[0].tasks.some(t=>t.kind==='recover'),'closing transition must confirm the final bar even without a new bar');
  }finally{await f.mf.dispose();}
});
test('a provider AFTERNOON opening unknown gap is left-inclusive and stays selectable through the private Worker API',{timeout:40000},async()=>{
  const f=await createKlineFixture();try{
    const v=await f.open(),w=(await f.claim()).work[0],start='2026-12-11T05:00:00.000Z',next='2026-12-11T05:05:00.000Z';
    await f.initial(w,[syntheticBar(next)],{expectedSlots:[start,next],gaps:[{from:start,to:next,kind:'unknown',reason:'Synthetic single missing AFTERNOON open'}]});
    const data=await f.json<BarsResponse>('stock-kline/views/'+v.viewId+'/bars');assert.deepEqual(data.missingSlots,[start]);
    const location=locateResponse({listingId:'HK:00700',kind:'date',tradingDate:'2026-12-11'},data);
    assert.equal(location.slot?.start,start);assert.equal(location.slot?.end,next);assert.equal(location.slot?.bar,null);assert.equal(location.slot?.kind,'unknown');
    const actual=syntheticBar(start,{volumeShares:'0'});assert.equal((await f.ingest(f.batch(w,{bars:[actual],expectedSlots:[start,next],gaps:data.gaps}))).status,200);
    const repaired=await f.json<BarsResponse>('stock-kline/views/'+v.viewId+'/bars');assert.deepEqual(repaired.missingSlots,[]);assert.equal(locateResponse({listingId:'HK:00700',kind:'date',tradingDate:'2026-12-11'},repaired).slot?.bar?.volumeShares,'0');
  }finally{await f.mf.dispose();}
});
