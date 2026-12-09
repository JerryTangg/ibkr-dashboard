import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {encryptCredential} from '../backend/src/flex-client';
import {cashXml} from './fixtures/ledger';

test('cancelled and reclaimed sync requests cannot write late success, reference or retry', async () => {
  const built=await build({stdin:{contents:`import {driveSync,disconnect,kickSync} from './backend/src/sync'; export default {async fetch(r){const [action,id]=new URL(r.url).pathname.slice(1).split('/'); if(action==='cancel')await disconnect('test'); else if(action==='kick')await kickSync(); else await driveSync(id); return new Response('ok');}}`,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node',external:['cloudflare:workers'],plugins:[{name:'mock',setup(b){b.onLoad({filter:/flex-client\.ts$/},async a=>({contents:"import {env as testEnv} from 'cloudflare:workers';\n"+(await readFile(a.path,'utf8')).replace('fetcher:typeof fetch=fetch','fetcher:typeof fetch=(r,i)=>testEnv.FLEX.fetch(r,i)'),loader:'ts'}));}}]});
  let reached=Promise.withResolvers<void>();
  let reply=Promise.withResolvers<Response>();
  const mf=new Miniflare({modules:true,script:built.outputFiles[0].text,compatibilityDate:'2026-05-15',d1Databases:['DB'],r2Buckets:['BUCKET'],bindings:{FLEX_ENCRYPTION_KEY:'a'.repeat(64)},serviceBindings:{FLEX:async()=>{reached.resolve();return reply.promise;}}});
  try {
    const db=await mf.getD1Database('DB');
    for(const file of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort()) {
      const sql=await readFile('drizzle/'+file,'utf8');
      await db.batch(sql.split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));
    }
    const call=(path:string)=>mf.dispatchFetch('https://test/'+path);
    const c={enabled:true,epoch:'e',queryId:'123',encrypted:await encryptCredential('1'.repeat(20),'a'.repeat(64))};
    const reset=async()=>{
      reached=Promise.withResolvers(); reply=Promise.withResolvers();
      await db.prepare('DELETE FROM sync_jobs').run();
      await db.prepare("DELETE FROM app_state WHERE key IN ('flex_connection','flex_request_after')").run();
      await db.prepare("INSERT INTO app_state VALUES('flex_connection',?)").bind(JSON.stringify(c)).run();
      await db.prepare("INSERT INTO sync_jobs(id,status,active_slot,stage,attempts,next_attempt_at,lease_until,epoch,from_date,to_date,created_at,updated_at) VALUES('job','queued','active','',0,0,0,'e','20261102','20261102','','')").run();
    };
    for(const body of [new Response('',{status:503}),new Response('<FlexStatementResponse><Status>Success</Status><ReferenceCode>123</ReferenceCode></FlexStatementResponse>'),new Response(cashXml())]) {
      await reset(); const pending=call('drive/job'); await reached.promise;
      await call('cancel'); reply.resolve(body); await pending;
      const j=await db.prepare('SELECT status,active_slot,lease_token FROM sync_jobs').first();
      assert.deepEqual(j,{status:'cancelled',active_slot:null,lease_token:null});
      assert.equal(await db.prepare('SELECT count(*) n FROM jobs').first('n'),0);
    }
    // A different claimant owns the same job, including when the old response succeeds.
    for(const response of [new Response('',{status:503}),new Response(cashXml())]) {
      await reset(); const pending=call('drive/job'); await reached.promise;
      await db.prepare("UPDATE sync_jobs SET lease_until=?,lease_token='successor'").bind(Date.now()+60000).run();
      reply.resolve(response); await pending;
      assert.equal(await db.prepare('SELECT lease_token FROM sync_jobs').first('lease_token'),'successor');
      assert.equal(await db.prepare('SELECT count(*) n FROM jobs').first('n'),0);
    }

    await reset();
    await db.prepare("CREATE TRIGGER source_fault BEFORE INSERT ON sources BEGIN SELECT RAISE(ABORT,'transient storage fault'); END").run();
    const failing=call('drive/job');await reached.promise;
    reply.resolve(new Response(cashXml()));await failing;
    assert.equal(await db.prepare('SELECT status FROM sync_jobs').first('status'),'waiting');
    assert.equal(await db.prepare('SELECT count(*) n FROM jobs').first('n'),0,'the failed transaction leaves no unlinked import');
    await db.prepare('DROP TRIGGER source_fault').run();
    await reset();
    await db.prepare("CREATE TRIGGER lease_boundary AFTER INSERT ON jobs BEGIN UPDATE sync_jobs SET lease_until=0 WHERE id='job'; END").run();
    const pending=call('drive/job'); await reached.promise;
    reply.resolve(new Response(cashXml())); await pending;
    const linked=await db.prepare('SELECT status,import_job_id FROM sync_jobs').first();
    assert.equal(linked!.status,'downloaded'); assert.ok(linked!.import_job_id);
    assert.equal(await db.prepare('SELECT count(*) n FROM jobs').first('n'),1);
    // Repairs an active slot left by the old implementation after connection revocation.
    await db.prepare("UPDATE sync_jobs SET status='waiting',active_slot='active',epoch='old'").run();
    await call('kick'); assert.equal(await db.prepare('SELECT status FROM sync_jobs').first('status'),'cancelled');
  } finally {await mf.dispose();}
});
