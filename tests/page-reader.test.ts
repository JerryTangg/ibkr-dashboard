import test from 'node:test';
import assert from 'node:assert/strict';
import {createPageReader, type PageResult} from '../frontend/src/modules/data/page-reader';

test('page reads reuse same-snapshot pages, load unseen pages and discard late or locked responses', async () => {
  let active='a';
  const calls:string[]=[],shown:PageResult[]=[];
  const blocked=Promise.withResolvers<Response>();
  const client=createPageReader(value=>shown.push(value),error=>assert.equal(error,''),async path=>{
    const url=String(path);calls.push(url);
    if(url.includes('/status')) return Response.json({activeSnapshotId:active,asOf:'20261102',pending:false});
    if(url.includes('view=detail')) return blocked.promise;
    return Response.json({snapshotId:active,asOf:'20261102'});
  });
  await client.setPage('overview');await client.setPage('positions');await client.setPage('overview');
  assert.equal(calls.filter(p=>p.includes('view=overview')).length,1);
  assert.equal(calls.filter(p=>p.includes('view=positions')).length,1);
  assert.ok(calls.every(p=>p!=='/api/v1/data'));
  active='b';await client.refresh();assert.equal(shown.at(-1)?.data?.snapshotId,'b');
  const controller=new AbortController();
  const late=client.read(new URLSearchParams({view:'detail',conid:'1'}),'b',controller.signal);
  const before=shown.length;client.stop();blocked.resolve(Response.json({snapshotId:'b'}));
  await assert.rejects(late);assert.equal(shown.length,before);
});
test('snapshot conflicts retry against a fresh pointer and failed reads remain retryable', async () => {
  let active='a',first=true;const seen:string[]=[],errors:string[]=[];
  const client=createPageReader(v=>{if(v.data)seen.push(v.data.snapshotId);},e=>{if(e)errors.push(e);},async path=>{
    if(String(path).includes('/status'))return Response.json({activeSnapshotId:active,asOf:'20261102',pending:false});
    if(first){first=false;active='b';return Response.json({error:'SNAPSHOT_CHANGED'},{status:409});}
    return Response.json({snapshotId:active,asOf:'20261102'});
  });
  try {await client.setPage('overview');assert.deepEqual(seen,['b']);assert.deepEqual(errors,[]);}
  finally {client.stop();}
});
test('cash-equivalent configuration changes invalidate cached options within one snapshot', async () => {
  let configuration='one',downloads=0;
  const client=createPageReader(()=>{},error=>assert.equal(error,''),async path=>{
    if(String(path).includes('/status'))return Response.json({activeSnapshotId:'a',asOf:'20261102',pending:false,optionsConfiguration:configuration});
    downloads++;return Response.json({snapshotId:'a',asOf:'20261102'});
  });
  try {await client.setPage('options');await client.refresh();assert.equal(downloads,1);configuration='two';await client.refresh();assert.equal(downloads,2);}
  finally {client.stop();}
});

test('an unlocked session bounds retained pages and rejects already cancelled reads', async () => {
  const calls:string[]=[];
  const client=createPageReader(()=>{},error=>assert.equal(error,''),async path=>{
    calls.push(String(path));
    if(String(path).includes('/status'))return Response.json({activeSnapshotId:'a',asOf:'20261102',pending:false});
    return Response.json({snapshotId:'a',asOf:'20261102'});
  });
  const controller=new AbortController();
  try {
    await client.setPage('positions');
    for(let i=0;i<80;i++) await client.read(new URLSearchParams({view:'detail',conid:String(i)}),'a',controller.signal);
    const recent=calls.length;
    await client.read(new URLSearchParams({view:'detail',conid:'79'}),'a',controller.signal);
    assert.equal(calls.length,recent);
    await client.read(new URLSearchParams({view:'detail',conid:'0'}),'a',controller.signal);
    assert.equal(calls.length,recent+1,'old detail bodies are evicted during long sessions');
    controller.abort();
    await assert.rejects(client.read(new URLSearchParams({view:'detail',conid:'79'}),'a',controller.signal),{name:'AbortError'});
    assert.equal(calls.length,recent+1);
  } finally {client.stop();}
});

const status = (id='a',pending=false) => Response.json({activeSnapshotId:id,asOf:'20261102',pending});
const body = (id='a') => Response.json({snapshotId:id,asOf:'20261102'});
const turn = () => new Promise<void>(resolve=>setImmediate(resolve));

test('failed verification clears the displayed page and freshens the same snapshot before recovery',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let fail=false,downloads=0;
  const events:string[]=[];
  const reader=createPageReader(next=>events.push(next.loading?'loading':next.data?.snapshotId??'empty'),
    error=>events.push(error||'ok'),async path=>{
      if(path.includes('/status')) {
        if(fail) throw new TypeError('private network diagnostics');
        return status();
      }
      downloads++;return body();
    });
  try {
    await reader.setPage('overview');
    fail=true;await reader.refresh();
    assert.deepEqual(events.slice(-2),['empty','无法连接服务，请检查网络后重试']);
    fail=false;await reader.refresh();
    assert.deepEqual(events.slice(-3),['loading','a','ok']);
    assert.equal(downloads,2);
    const count=events.length;
    t.mock.timers.tick(30000);await turn();
    assert.equal(events.length,count,'a successful manual retry clears the earlier timer');
  } finally {reader.stop();}
});

test('timeouts and unreadable responses show a safe error, retain no failed cache entries and bound retries',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const errors:string[]=[];
  let downloads=0;
  const reader=createPageReader(()=>{},e=>errors.push(e),async path=>{
    if(path.includes('/status')) return status();
    switch(++downloads) {
      case 1: throw new DOMException('SENSITIVE','TimeoutError');
      case 2: return new Response('SENSITIVE',{status:504});
      case 3: return new Response('SENSITIVE');
      case 4: return new Response(null,{status:503});
      default: return body();
    }
  });
  try {
    await reader.setPage('positions');
    for(let i=0;i<5;i++) {t.mock.timers.tick(3000);await turn();}
    assert.equal(downloads,4);
    assert.match(errors[0],/超时/);assert.match(errors[1],/超时/);
    assert.ok(errors.every(e=>e&&!e.includes('SENSITIVE')));
    await reader.refresh();
    assert.equal(errors.at(-1),'');assert.equal(downloads,5);
  } finally {reader.stop();}
});

test('late page bodies, conflicts and status checks cannot overwrite a newer tab or retry',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const first=Promise.withResolvers<Response>(), second=Promise.withResolvers<Response>();
  const pages:string[]=[], errors:string[]=[], signals:AbortSignal[]=[];
  let checks=0;
  const reader=createPageReader(v=>{if(v.data) pages.push(String(v.page));},e=>{if(e)errors.push(e);},async(path,init)=>{
    if(path.includes('/status')) {
      if(++checks===2) {signals.push(init!.signal!);return second.promise;}
      return status();
    }
    if(path.includes('overview')) {signals.push(init!.signal!);return first.promise;}
    return body();
  });
  try {
    const initial=reader.setPage('overview');await turn();
    const next=reader.setPage('positions');await turn();
    await Promise.all([reader.refresh(),reader.refresh(),reader.refresh()]);
    assert.deepEqual(pages,['positions']);
    assert.equal(checks,3);
    assert.equal(signals.length,2);assert.ok(signals.every(s=>s.aborted));
    first.resolve(new Response(null,{status:409}));
    second.resolve(status('outdated',true));
    await Promise.all([initial,next]);
    t.mock.timers.tick(9000);await turn();
    assert.deepEqual(pages,['positions']);assert.equal(checks,3);
    assert.deepEqual(errors,[]);
  } finally {reader.stop();}
});

test('malformed pointers and mismatched page headers cannot turn into a successful empty account',async()=>{
  let head=0;
  const seen:string[]=[],errors:string[]=[];
  const reader=createPageReader(v=>{if(v.data)seen.push(v.data.snapshotId);},e=>errors.push(e),async path=>{
    if(path.includes('/status')) return ++head===1?Response.json({pending:false}):status();
    return head===2?Response.json({snapshotId:'a',asOf:'20261101'}):body();
  });
  try {
    await reader.setPage('positions');
    assert.match(errors[0],/账户状态/);assert.deepEqual(seen,[]);
    await reader.refresh();
    assert.equal(head,3);assert.deepEqual(seen,['a']);
    assert.equal(errors.at(-1),'');
  } finally {reader.stop();}
});

test('expired or denied access and rate limits never start a background retry',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const code of [401,403,423,429]){
    let calls=0;
    const errors:string[]=[];
    const reader=createPageReader(()=>{},e=>errors.push(e),async()=>{
      calls++;return new Response(null,{status:code});
    });
    try {
      await reader.setPage('overview');
      t.mock.timers.tick(30000);await turn();
      assert.equal(calls,1);assert.ok(errors[0]);
    } finally {reader.stop();}
  }
});

test('stopping before queued work starts or after a pending import cancels all scheduled reads',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const beforeStart of [true,false]){
    let calls=0;
    const reader=createPageReader(()=>{},e=>assert.equal(e,''),async()=>{calls++;return status('a',true);});
    const queued=reader.setPage('data');
    if(!beforeStart) await queued;
    reader.stop();
    await queued;await reader.setPage('positions');
    t.mock.timers.tick(30000);await turn();
    assert.equal(calls,beforeStart?0:1);
  }
});

test('detail request timeouts leave the confirmed main page intact and reject late responses after navigation',async()=>{
  const signals:AbortSignal[]=[],late=Promise.withResolvers<Response>();
  let downloads=0,details=0;
  const reader=createPageReader(()=>{},e=>assert.equal(e,''),async(path,init)=>{
    if(path.includes('/status')) return status();
    if(path.includes('detail')) {
      if(++details===1) throw new DOMException('Timeout','TimeoutError');
      if(details===2) {signals.push(init!.signal!);return late.promise;}
      return body();
    }
    downloads++;return body();
  });
  const detail=()=>reader.read(new URLSearchParams({view:'detail',conid:'1'}),'a',new AbortController().signal);
  try {
    await reader.setPage('positions');
    await assert.rejects(detail(),/超时/);
    await reader.refresh();assert.equal(downloads,1);
    const stale=detail();await reader.setPage('overview');
    assert.ok(signals[0].aborted);
    late.resolve(body());await assert.rejects(stale,{name:'AbortError'});
    await detail();assert.equal(details,3);
  } finally {reader.stop();}
});

test('only a verified empty snapshot clears the ledger without reporting a failure',async()=>{
  const pointers=[
    {activeSnapshotId:'a',asOf:null,pending:false},
    {activeSnapshotId:null,asOf:null,pending:false},
  ];
  const shown:PageResult[]=[], errors:string[]=[];
  const client=createPageReader(value=>shown.push(value),error=>errors.push(error),async()=>Response.json(pointers.shift()));
  try {
    await client.setPage('data');
    assert.match(errors[0],/账户状态不完整/);
    await client.refresh();
    assert.equal(errors[1],'');
    assert.deepEqual(shown.at(-1),{page:'data',data:null});
  } finally {client.stop();}
});

test('a late detail read from before a verification failure cannot repopulate the reopened snapshot',async()=>{
  const late=Promise.withResolvers<Response>();
  let checks=0, details=0;
  const reader=createPageReader(()=>{},()=>{},async path=>{
    if(path.includes('/status')) return ++checks===2?new Response(null,{status:503}):status();
    if(path.includes('detail') && ++details===1)return late.promise;
    return body();
  });
  const detail=()=>reader.read(new URLSearchParams({view:'detail',conid:'1'}),'a',new AbortController().signal);
  try {
    await reader.setPage('positions');
    const stale=detail();
    await reader.refresh();await reader.refresh();
    late.resolve(body());
    await assert.rejects(stale,{name:'AbortError'});
    await detail();assert.equal(details,2);
  } finally {reader.stop();}
});
