import test from 'node:test';
import assert from 'node:assert/strict';
import {KlineSession,type Transport} from '../frontend/src/modules/stock-kline/session';
import {locateResponse,type Observation} from '../frontend/src/modules/stock-kline/model';
import {syntheticBar,syntheticStatus} from './fixtures/stock-kline';
import type {BarsResponse,UpdatesResponse,Interval} from '../backend/src/stock-kline/types';
const instrument={id:'HK:00700',market:'HK' as const,venue:'HK',code:'00700',name:'合成腾讯',currency:'HKD'};
const bar=(date:string,close='401.6')=>syntheticBar(date+'T06:10:00.000Z',{close});
const response=(patch:Partial<BarsResponse>={}):BarsResponse=>({instrument,interval:'5m',seriesId:'synthetic-series',generation:1,cursor:10,bars:[bar('2026-12-11')],quote:null,status:syntheticStatus,gaps:[],missingSlots:[],calendarSlots:[],serverTime:Date.parse('2026-12-11T06:50:00Z'),nextBefore:'page-1',historyRequest:null,exhausted:false,lastReceivedAt:null,coverage:{from:'2026-12-01T00:00:00.000Z',through:'2026-12-11T08:10:00.000Z'},retryAfterMs:750,...patch});
const update=(patch:Partial<UpdatesResponse>={}):UpdatesResponse=>({fromCursor:10,toCursor:11,generation:1,reset:false,quote:null,changedBars:[],gaps:[],missingSlots:[],calendarSlots:[],status:syntheticStatus,serverTime:Date.now(),lastReceivedAt:null,nextPollMs:750,...patch});
function deferred<T>(){let resolve!:(v:T)=>void,reject!:(e:Error)=>void;const promise=new Promise<T>((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
function harness(initial=response(),extra:(path:string,signal:AbortSignal,method:string)=>Promise<unknown>=async()=>{throw Error('Unexpected request');},cached?:BarsResponse){
  const calls:{path:string;method:string}[]=[],states:{data:(BarsResponse|null)[];generations:number[];paging:boolean[];history:string[];errors:string[]}={data:[],generations:[],paging:[],history:[],errors:[]};
  let full=0;
  const transport:Transport=async<T,>(path:string,signal:AbortSignal,method='GET')=>{
    calls.push({path,method});
    if(path==='views'&&method==='POST')return {viewId:'view-'+initial.interval,seriesId:initial.seriesId,instrument,interval:initial.interval,expiresAt:Date.now()+30000,serverTime:Date.now()} as T;
    if(method==='DELETE')return {} as T;
    if(path.endsWith('/bars')&&full++===0)return initial as T;
    return await extra(path,signal,method) as T;
  };
  const session=new KlineSession(instrument.id,initial.interval,transport,{data:(v,g)=>{states.data.push(v);states.generations.push(g);},error:e=>states.errors.push(e),paging:v=>states.paging.push(v),recovering:()=>{},history:v=>states.history.push(v)},cached);
  return {session,calls,states};
}
const anchor=(date='2026-12-08'):Observation=>({listingId:instrument.id,kind:'instant',at:date+'T06:10:00.000Z',tradingDate:date});

test('a poll arriving after a page merges into the latest left edge and retains the page cursor',async()=>{
  const p=deferred<BarsResponse>(),u=deferred<UpdatesResponse>(),h=harness(response(),async path=>path.includes('/updates')?u.promise:p.promise);
  try{await h.session.open();const poll=h.session.poll(),page=h.session.older();p.resolve(response({cursor:11,bars:[bar('2026-12-10')],nextBefore:'page-2'}));await page;
    u.resolve(update({changedBars:[bar('2026-12-11','401.7')]}));await poll;
    assert.equal(h.session.data?.bars.length,2);assert.equal(h.session.data?.nextBefore,'page-2');assert.equal(h.session.data?.bars.at(-1)?.close,'401.7');
  }finally{h.session.close();}
});
test('a newer page snapshot is not overwritten by an older in-flight delta',async()=>{
  const p=deferred<BarsResponse>(),u=deferred<UpdatesResponse>(),h=harness(response(),async path=>path.includes('/updates')?u.promise:p.promise);
  try{await h.session.open();const poll=h.session.poll(),page=h.session.older();p.resolve(response({cursor:12,bars:[bar('2026-12-11','401.8'),bar('2026-12-10')],nextBefore:'page-2'}));await page;u.resolve(update({changedBars:[bar('2026-12-11','401.7')]}));await poll;
    assert.equal(h.session.data?.bars.at(-1)?.close,'401.8');assert.equal(h.session.data?.cursor,11);
  }finally{h.session.close();}
});
test('late responses from an aborted interval cannot publish data or revive the old query',async()=>{
  const slow=deferred<BarsResponse>(),old=harness(response(),async()=>slow.promise);
  try{await old.session.open();const pending=old.session.older();old.session.close();const count=old.states.data.length;
    const next=harness(response({interval:'15m'}));await next.session.open();slow.resolve(response({bars:[bar('2026-12-09')]}));await pending;
    assert.equal(old.states.data.length,count);assert.equal(next.session.data?.interval,'15m');next.session.close();
  }finally{old.session.close();}
});
test('generation reset clears old values before reading; an old finally cannot unlock a new page',async()=>{
  const old=deferred<BarsResponse>(),fresh=deferred<BarsResponse>();let pages=0;
  const h=harness(response(),async path=>path.includes('/updates')?update({reset:true,generation:2}):path.endsWith('/bars')?response({generation:2,cursor:11,nextBefore:'new-page',bars:[bar('2026-12-11','402')]}):++pages===1?old.promise:fresh.promise);
  try{await h.session.open();const first=h.session.older();await h.session.poll();assert.ok(h.states.data.includes(null));assert.equal(h.session.data?.generation,2);
    const second=h.session.older();old.resolve(response({bars:[bar('2026-12-09')]}));await first;assert.equal(h.states.paging.at(-1),true);assert.equal(await h.session.older(),false);assert.equal(pages,2);
    fresh.resolve(response({generation:2,cursor:11,bars:[bar('2026-12-10','402')],nextBefore:null}));await second;assert.equal(h.session.data?.generation,2);assert.equal(h.session.data?.bars.length,2);
  }finally{h.session.close();}
});
test('the view reports a new adjustment generation before its full read and discards an older poll',async()=>{
  const old=deferred<UpdatesResponse>(),full=deferred<BarsResponse>(),reading=deferred<void>();let polls=0;
  const h=harness(response(),async path=>{
    if(path.includes('/updates'))return ++polls===1?old.promise:update({generation:2,reset:true});
    reading.resolve();return full.promise;
  });
  try{
    await h.session.open();const pending=h.session.poll(),rebuild=h.session.poll();
    await reading.promise;
    assert.equal(h.session.data,null);assert.deepEqual(h.states.generations,[1,2]);
    old.resolve(update({changedBars:[bar('2026-12-11','401.7')]}));await pending;
    assert.equal(h.session.data,null);assert.deepEqual(h.states.generations,[1,2]);
    full.resolve(response({generation:2,cursor:11,bars:[bar('2026-12-11','200.8')]}));await rebuild;
    assert.deepEqual(h.states.generations,[1,2,2]);assert.equal(h.states.data.at(-1)?.bars[0].close,'200.8');
  }finally{h.session.close();}
});
test('selecting an already loaded first bar uses no history and a manual page reports no progress',async()=>{
  const h=harness(response(),async()=>response({nextBefore:'page-1'}));
  try{
    await h.session.open();await h.session.locate(anchor('2026-12-11'));
    assert.equal(h.calls.length,2);
    const accepted=await h.session.older();
    assert.equal(accepted,true);assert.equal(h.calls.filter(c=>c.path.includes('?before')).length,1);
    assert.equal(h.states.history.at(-1),'no-progress');assert.equal(h.session.data?.bars[0].barKey,bar('2026-12-11').barKey);
  }finally{h.session.close();}
});
test('automatic location reads at most two cached pages and never starts source acquisition',async()=>{
  let page=0;const h=harness(response(),async()=>response({bars:[bar('2026-12-'+String(10-page++).padStart(2,'0'))],nextBefore:'page-'+(page+1)}));
  try{await h.session.open();await h.session.locate(anchor());assert.equal(page,2);assert.equal(h.states.history.at(-1),'bounded');await h.session.locate(anchor());assert.equal(page,2);
    assert.ok(!h.calls.some(c=>c.path.endsWith('/history')));await h.session.older();assert.equal(locateResponse(anchor(),h.session.data!).slot?.tradingDate,'2026-12-08');
  }finally{h.session.close();}
});
test('no progress, exhaustion, later targets and denied history stop automatic paging',async()=>{
  const same=harness(response(),async()=>response({nextBefore:'repeated'}));try{await same.session.open();await same.session.locate(anchor());assert.equal(same.states.history.at(-1),'no-progress');assert.equal(same.calls.filter(c=>c.path.includes('?before')).length,1);}finally{same.session.close();}
  for(const initial of [response({nextBefore:null,exhausted:true}),response({status:{...syntheticStatus,connection:'denied'}})]){
    const h=harness(initial);try{await h.session.open();await h.session.locate(anchor());assert.equal(h.calls.length,2);}finally{h.session.close();}
  }
  const later=harness();try{await later.session.open();await later.session.locate(anchor('2026-12-14'));assert.equal(later.calls.length,2);}finally{later.session.close();}
});
test('rate limiting stops location and a user retry can succeed',async()=>{
  let tries=0;const h=harness(response(),async()=>{if(++tries===1)throw Object.assign(Error('合成限流'),{status:429});return response({bars:[bar('2026-12-08')],nextBefore:null,exhausted:true});});
  try{await h.session.open();await h.session.locate(anchor());assert.equal(h.states.history.at(-1),'rate-limited');assert.equal(tries,1);assert.equal(await h.session.older(),true);assert.equal(h.states.errors.at(-1),'');assert.ok(locateResponse(anchor(),h.session.data!).slot);}finally{h.session.close();}
});
test('manual cancellation ignores an uncooperative late page and preserves a newer manual paging lock',async()=>{
  const old=deferred<BarsResponse>(),fresh=deferred<BarsResponse>();let pages=0;const h=harness(response(),async()=>++pages===1?old.promise:fresh.promise);
  try{await h.session.open();const locating=h.session.locate(anchor());h.session.cancelLocate();const manual=h.session.older();old.resolve(response({bars:[bar('2026-12-09')]}));await locating;
    assert.equal(h.states.paging.at(-1),true);assert.equal(h.session.data?.bars.length,1);fresh.resolve(response({bars:[bar('2026-12-08')],nextBefore:null}));await manual;assert.equal(h.session.data?.bars.length,2);
  }finally{h.session.close();}
});
test('returning at cursor 11 discards unverified cursor 10 history even in the same generation',async()=>{
  const old=response({bars:[bar('2026-12-08','399'),bar('2026-12-11')],nextBefore:'old-left'});
  const h=harness(response({cursor:11}),async()=>response({cursor:11,bars:[bar('2026-12-08','400')],nextBefore:null}),old);
  try{await h.session.open();assert.equal(h.session.data?.bars.length,1);assert.equal(h.session.data?.bars.some(b=>b.close==='399'),false);await h.session.locate(anchor());assert.equal(locateResponse(anchor(),h.session.data!).slot?.bar?.close,'400');}finally{h.session.close();}
});
test('only an identical cursor can reuse cached history, and a reset clears it',async()=>{
  const old=response({bars:[bar('2026-12-08','399'),bar('2026-12-11')],nextBefore:'old-left'});
  const h=harness(response(),async path=>path.includes('/updates')?update({reset:true}):response({cursor:11}),old);
  try{await h.session.open();assert.equal(h.session.data?.bars.length,2);assert.equal(h.session.data?.nextBefore,'old-left');await h.session.poll();assert.equal(h.session.data?.bars.length,1);assert.ok(h.states.data.includes(null));}finally{h.session.close();}
});
test('view identity mismatch never commits a foreign listing or interval',async()=>{
  const h=harness(response({instrument:{...instrument,id:'HK:00005'}}));try{await assert.rejects(h.session.open(),/行情响应与当前证券、周期或视图不匹配/);assert.equal(h.states.data.length,0);}finally{h.session.close();}
});
test('location joins an in-flight manual page then continues from its new left edge with a bounded terminal state',async()=>{
  const manual=deferred<BarsResponse>();let pages=0;
  const h=harness(response(),async()=>++pages===1?manual.promise:response({bars:[bar(pages===2?'2026-12-09':'2026-12-08')],nextBefore:'page-'+(pages+1)}));
  try{await h.session.open();const pending=h.session.older(),locating=h.session.locate(anchor());
    manual.resolve(response({bars:[bar('2026-12-10')],nextBefore:'page-2'}));await pending;await locating;
    assert.equal(pages,3);assert.equal(h.states.history.at(-1),'idle');assert.equal(locateResponse(anchor(),h.session.data!).slot?.tradingDate,'2026-12-08');
  }finally{h.session.close();}
});
test('location also joins explicit source history acquisition before continuing through cached pages',async()=>{
  let pages=0,sourceRequests=0;
  const h=harness(response({nextBefore:null,historyRequest:{before:'2026-12-11T00:00:00.000Z'}}),async(path,_signal,method)=>{
    if(path.endsWith('/history')&&method==='POST'){sourceRequests++;return {};}
    return response({bars:[bar('2026-12-'+String(10-pages++).padStart(2,'0'))],nextBefore:'page-'+(pages+1)});
  });
  try{await h.session.open();const manual=h.session.older(),locating=h.session.locate(anchor());await manual;await locating;
    assert.equal(sourceRequests,1);assert.equal(pages,3);assert.equal(h.states.history.at(-1),'idle');assert.ok(locateResponse(anchor(),h.session.data!).slot);
  }finally{h.session.close();}
});
