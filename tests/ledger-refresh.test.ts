import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as turn} from 'node:timers/promises';
import {createLedgerReader} from '../frontend/src/modules/data/ledger-refresh';

const statusPath = '/api/v1/status?view=import', dataPath = '/api/v1/data';

test('slow imports poll status sequentially and load the ledger only when its active ID changes', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let activeSnapshotId = 'a', pending = true, hold = false;
  let release!: () => void;
  const paths:string[] = [], shown:(string|null)[] = [];
  const reader = createLedgerReader(undefined, data => shown.push(data?.snapshotId ?? null), error=>assert.equal(error,''),
    async path => {
      paths.push(path);
      if (hold) {hold = false; await new Promise<void>(resolve=>{release=resolve;});}
      if (path === statusPath) return Response.json({activeSnapshotId,pending});
      assert.equal(path,dataPath);
      return Response.json({snapshotId:activeSnapshotId});
    });
  try {
    await reader.refresh();
    assert.deepEqual(paths,[statusPath,dataPath]);
    hold = true;
    t.mock.timers.tick(3000); await turn();
    t.mock.timers.tick(12000); await turn();
    assert.deepEqual(paths,[statusPath,dataPath,statusPath]);
    release(); await turn();
    assert.deepEqual(shown,['a']);
    activeSnapshotId='b'; pending=false;
    t.mock.timers.tick(3000); await turn();
    assert.deepEqual(shown,['a','b']);
    t.mock.timers.tick(30000); await turn();
    assert.deepEqual(paths,[statusPath,dataPath,statusPath,statusPath,dataPath]);
    await reader.refresh();
    assert.deepEqual(shown,['a','b']);
    activeSnapshotId='a'; await reader.refresh();
    assert.deepEqual(shown,['a','b','a']);
  } finally {reader.stop();}
});

test('empty accounts skip the full read and a stopped reader discards late responses', async () => {
  let activeSnapshotId:string|null=null, release!: () => void;
  const started=Promise.withResolvers<void>(), paths:string[]=[], shown:(string|null)[]=[];
  const reader=createLedgerReader(undefined, data=>shown.push(data?.snapshotId ?? null), error=>assert.equal(error,''), async path=>{
    paths.push(path);
    if (path===statusPath) return Response.json({activeSnapshotId,pending:false});
    started.resolve(); await new Promise<void>(resolve=>{release=resolve;});
    return Response.json({snapshotId:activeSnapshotId});
  });
  await reader.refresh(); assert.deepEqual(paths,[statusPath]);
  activeSnapshotId='new';
  const reading=reader.refresh();
  await started.promise;
  const again=reader.refresh();
  reader.stop(); release(); await Promise.all([reading,again]);
  assert.deepEqual(paths,[statusPath,statusPath,dataPath]); assert.deepEqual(shown,[null]);
});

test('an update requested during a slow read checks the pointer again and retries a failed final download', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const started=Promise.withResolvers<void>(), release=Promise.withResolvers<void>();
  const shown:(string|null)[]=[], errors:string[]=[];
  let checks=0, downloads=0;
  const reader=createLedgerReader('a',data=>shown.push(data?.snapshotId ?? null),error=>errors.push(error),async path=>{
    if (path===statusPath) {
      if (++checks===1) {
        started.resolve(); await release.promise;
        return Response.json({activeSnapshotId:'a',pending:true});
      }
      return Response.json({activeSnapshotId:'b',pending:false});
    }
    assert.equal(path,dataPath);
    return ++downloads===1 ? new Response(null,{status:503}) : Response.json({snapshotId:'b'});
  });
  try {
    const first=reader.refresh(); await started.promise;
    const afterUpdate=reader.refresh(); release.resolve();
    await Promise.all([first,afterUpdate]);
    assert.equal(checks,2); assert.equal(downloads,1); assert.ok(errors.at(-1));
    t.mock.timers.tick(3000); await turn();
    assert.deepEqual(shown,['b']); assert.equal(errors.at(-1),'');
    t.mock.timers.tick(3000); await turn();
    assert.equal(checks,3); assert.equal(downloads,2);
  } finally {reader.stop();}
});
