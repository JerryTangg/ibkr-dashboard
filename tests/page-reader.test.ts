import test from 'node:test';
import assert from 'node:assert/strict';
import {createPageReader} from '../frontend/src/modules/data/page-reader';

test('page reads reuse same-snapshot pages, load unseen pages and discard late or locked responses', async () => {
  let active='a',calls:string[]=[],shown:any[]=[];
  let blocked:ReturnType<typeof Promise.withResolvers<Response>>|undefined;
  const client=createPageReader(value=>shown.push(value),error=>assert.equal(error,''),async(path:any)=>{
    const url=String(path);calls.push(url);
    if(url.includes('/status')) return Response.json({activeSnapshotId:active,asOf:'20261102',pending:false});
    if(blocked) return blocked.promise;
    return Response.json({snapshotId:active,asOf:'20261102'});
  });
  await client.setPage('overview');await client.setPage('positions');await client.setPage('overview');
  assert.equal(calls.filter(p=>p.includes('view=overview')).length,1);
  assert.equal(calls.filter(p=>p.includes('view=positions')).length,1);
  assert.ok(calls.every(p=>p!=='/api/v1/data'));
  active='b';await client.refresh();assert.equal(shown.at(-1).data.snapshotId,'b');
  const controller=new AbortController();
  blocked=Promise.withResolvers<Response>();
  const late=client.read(new URLSearchParams({view:'detail',conid:'1'}),'b',controller.signal);
  const before=shown.length;client.stop();blocked.resolve(Response.json({snapshotId:'b'}));
  await assert.rejects(late);assert.equal(shown.length,before);
});
test('snapshot conflicts retry against a fresh pointer and failed reads remain retryable', async () => {
  let active='a',first=true;const seen:string[]=[],errors:string[]=[];
  const client=createPageReader(v=>{if(v.data)seen.push(v.data.snapshotId);},e=>{if(e)errors.push(e);},async(path:any)=>{
    if(String(path).includes('/status'))return Response.json({activeSnapshotId:active,asOf:'20261102',pending:false});
    if(first){first=false;active='b';return Response.json({error:'SNAPSHOT_CHANGED'},{status:409});}
    return Response.json({snapshotId:active,asOf:'20261102'});
  });
  try {await client.setPage('overview');assert.deepEqual(seen,['b']);assert.deepEqual(errors,[]);}
  finally {client.stop();}
});
test('cash-equivalent configuration changes invalidate cached options within one snapshot', async () => {
  let configuration='one',downloads=0;
  const client=createPageReader(()=>{},error=>assert.equal(error,''),async(path:any)=>{
    if(String(path).includes('/status'))return Response.json({activeSnapshotId:'a',asOf:'20261102',pending:false,optionsConfiguration:configuration});
    downloads++;return Response.json({snapshotId:'a',asOf:'20261102'});
  });
  try {await client.setPage('options');await client.refresh();assert.equal(downloads,1);configuration='two';await client.refresh();assert.equal(downloads,2);}
  finally {client.stop();}
});

test('an unlocked session bounds retained pages and rejects already cancelled reads', async () => {
  const calls:string[]=[];
  const client=createPageReader(()=>{},error=>assert.equal(error,''),async(path:any)=>{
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
