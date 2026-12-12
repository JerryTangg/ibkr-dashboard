import test from 'node:test';
import assert from 'node:assert/strict';
import {createLedgerFixture} from './fixtures/ledger-worker';
import {cashXml} from './fixtures/ledger';
import {build} from 'esbuild';

test('rollback prepares and verifies all page objects before committing, and rejects a stale starting pointer', async () => {
  const f = await createLedgerFixture();
  try {
    const a = await f.importXml(cashXml()), b = await f.importXml(cashXml('20261103'));
    assert.equal(a.status, 'published'); assert.equal(b.status, 'published');
    const head = (await f.db.prepare('SELECT * FROM snapshots WHERE id=?').bind(a.snapshot_id).first())!;
    const manifest = await (await f.bucket.get(head.view_key as string))!.json() as any;
    await f.bucket.delete(manifest.positions.key);
    const rollback = await f.call('rollback', 'POST', {snapshotId: a.snapshot_id, expectedActiveSnapshotId: b.snapshot_id});
    assert.equal(rollback.status, 200);
    const page = await f.call(`data?view=positions&snapshot=${a.snapshot_id}`);
    assert.equal(page.status, 200);
    const stale = await f.call('rollback', 'POST', {snapshotId: b.snapshot_id, expectedActiveSnapshotId: b.snapshot_id});
    assert.equal(stale.status, 409); assert.equal(await f.active(), a.snapshot_id);
    assert.equal((await f.db.prepare("SELECT count(*) n FROM audit WHERE action='snapshot_rollback'").first())!.n, 1);
  } finally {await f.mf.dispose();}
});

test('prepared rollback cannot overwrite B after B-C-B, and concurrent commits have exactly one winner', async () => {
  const script=await build({stdin:{contents:`import app from './backend/src/index';import {prepareRollback,commitRollback} from './backend/src/rollback';const candidates=new Map();export default {async fetch(r,e){const path=new URL(r.url).pathname;if(path==='/prepare'){const input=await r.json();candidates.set(input.id,await prepareRollback(input));return Response.json({prepared:true});}if(path==='/commit'){try{return Response.json(await commitRollback(candidates.get((await r.json()).id),'synthetic'));}catch(error){return Response.json({error:error.code},{status:error.status||500});}}return app.fetch(r,e);}}`,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node',external:['cloudflare:workers','node:*']});
  const f=await createLedgerFixture({script:script.outputFiles[0].text});
  try {
    const a=await f.importXml(cashXml()),b=await f.importXml(cashXml('20261103'));
    const operation=(path:string,body:unknown)=>f.mf.dispatchFetch(f.origin+'/'+path,{method:'POST',body:JSON.stringify(body)});
    assert.equal((await operation('prepare',{id:'aba',snapshotId:a.snapshot_id,expectedActiveSnapshotId:b.snapshot_id})).status,200);
    const c=await f.importXml(cashXml('20261104'));
    assert.equal((await f.call('rollback','POST',{snapshotId:b.snapshot_id,expectedActiveSnapshotId:c.snapshot_id})).status,200);
    assert.equal((await operation('commit',{id:'aba'})).status,409);assert.equal(await f.active(),b.snapshot_id);
    for(const id of ['one','two'])assert.equal((await operation('prepare',{id,snapshotId:a.snapshot_id,expectedActiveSnapshotId:b.snapshot_id})).status,200);
    const results=await Promise.all(['one','two'].map(id=>operation('commit',{id})));assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    assert.equal((await f.db.prepare("SELECT count(*) n FROM audit WHERE action='snapshot_rollback'").first())!.n,2);
    assert.equal(await f.db.prepare("SELECT value FROM app_state WHERE key='active_snapshot_revision'").first('value'),'5');
    assert.equal((await f.call(`data?view=positions&snapshot=${a.snapshot_id}`)).status,200);
  } finally {await f.mf.dispose();}
});

test('rollback reads the stored candidate manifest before switching the active pointer', async () => {
  // Faults affect only the newly written root. All dependent page objects remain readable.
  const script = await build({
    stdin: {resolveDir: process.cwd(), contents: `
      import app from './backend/src/index';
      export default {async fetch(request, env) {
        if (new URL(request.url).pathname === '/fault') {
          globalThis.fault = await request.text();
          return new Response(null, {status: 204});
        }
        return app.fetch(request, env);
      }};`},
    bundle: true, write: false, format: 'esm', platform: 'node', external: ['cloudflare:workers','node:*'],
    plugins: [{name: 'faulty-manifest', setup(builder) {
      builder.onLoad({filter:/storage\/bindings\.ts$/}, () => ({loader:'ts', contents:`
        import {env} from 'cloudflare:workers';
        export function bindings() {
          return {db:env.DB,bucket:new Proxy(env.BUCKET,{get(bucket, method) {
            if(method==='put')return async (key,...args)=>{
              const result=await bucket.put(key,...args);
              if(globalThis.fault && key.startsWith('ledger/views/v3/manifests/')) globalThis.candidate=key;
              return result;
            };
            if(method==='get')return async key=>{
              if(key===globalThis.candidate && globalThis.fault){
                if(globalThis.fault==='missing')return null;
                if(globalThis.fault==='corrupt')return new Response('{}');
                throw Error('synthetic storage timeout');
              }
              return bucket.get(key);
            };
            return typeof bucket[method]==='function'?bucket[method].bind(bucket):bucket[method];
          }})};
        }`}));
    }}],
  });
  const f=await createLedgerFixture({script:script.outputFiles[0].text});
  try {
    const a=await f.importXml(cashXml()), b=await f.importXml(cashXml('20261103'));
    assert.equal(b.status,'published');
    const revision=()=>f.db.prepare("SELECT value FROM app_state WHERE key='active_snapshot_revision'").first('value');
    const before=await revision();
    for(const [fault,status] of [['missing',422],['corrupt',422],['timeout',503]] as const) {
      await f.mf.dispatchFetch(f.origin+'/fault',{method:'POST',body:fault});
      const result=await f.call('rollback','POST',{snapshotId:a.snapshot_id,expectedActiveSnapshotId:b.snapshot_id});
      assert.equal(result.status,status,fault);
      assert.equal(await f.active(),b.snapshot_id);
      assert.equal(await revision(),before);
      assert.equal(await f.db.prepare("SELECT count(*) n FROM audit WHERE action='snapshot_rollback'").first('n'),0);
      assert.equal((await f.call('data?view=positions&snapshot='+b.snapshot_id)).status,200);
    }
  } finally {await f.mf.dispose();}
});
