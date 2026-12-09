import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {cashXml} from './fixtures/ledger';
import {parseSource,replay} from '../backend/src/accounting';

test('legacy source archives cross 30 files, resume, append without old XML and rebuild identically', async () => {
  const built=await build({stdin:{contents:`import {runJob,bindings} from './backend/src/store'; import {buildSourceArchive} from './backend/src/source-archive'; export default {async fetch(r){const id=new URL(r.url).pathname.slice(1); if(id==='rebuild'){const base=await bindings().db.prepare("SELECT * FROM snapshots WHERE id=(SELECT value FROM app_state WHERE key='active_snapshot')").first();const a=await buildSourceArchive(base,[],async()=>{},true); return Response.json(a.ref);}await runJob(id);return new Response('ok');}}`,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node',external:['cloudflare:workers']});
  const mf=new Miniflare({modules:true,script:built.outputFiles[0].text,compatibilityDate:'2026-05-15',d1Databases:['DB'],r2Buckets:['BUCKET']});
  try {
    const db=await mf.getD1Database('DB'), bucket=await mf.getR2Bucket('BUCKET');
    for(const file of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort()) {
      const sql=await readFile('drizzle/'+file,'utf8'); await db.batch(sql.split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));
    }
    const originals=new Map<string,string>(),sources=[];
    for(let day=1;day<=33;day++) {
      const date=new Date(Date.UTC(2026,9,day)).toISOString().slice(0,10).replaceAll('-',''), xml=cashXml(date);
      const source=await parseSource(new TextEncoder().encode(xml),'day-'+day+'.xml');
      originals.set(source.hash,xml); sources.push(source);
      await bucket.put('sources/'+source.hash+'.xml',xml);
      await db.prepare('INSERT INTO sources VALUES(?,?,?,?,?)').bind(source.hash,source.name,source.size,'sources/'+source.hash+'.xml','now').run();
    }
    const legacy=replay(sources.slice(0,30));
    await bucket.put('legacy.json',JSON.stringify(legacy));
    await db.prepare("INSERT INTO snapshots(id,object_key,as_of,version,created_at,source_hashes) VALUES('legacy','legacy.json',?,'old','now',?)").bind(legacy.period[1],JSON.stringify(legacy.sources.map(s=>s.hash))).run();
    await db.prepare("INSERT INTO app_state VALUES('active_snapshot','legacy')").run();
    async function run(id:string,hash:string) {
      await db.prepare("INSERT INTO jobs(id,idempotency_key,status,stage,source_hashes,created_at,updated_at) VALUES(?,?,'queued','',?,'now','now')").bind(id,id,JSON.stringify([hash])).run();
      for(let i=0;i<20;i++) {
        await mf.dispatchFetch('https://test/'+id);
        const job=await db.prepare('SELECT status FROM jobs WHERE id=?').bind(id).first('status');
        if(job==='published') return;
        if(job==='failed'||job==='quarantined') assert.fail(String(job));
      }
      assert.fail('archive did not finish');
    }
    await run('first',sources[30].hash);
    const head=()=>db.prepare("SELECT * FROM snapshots WHERE id=(SELECT value FROM app_state WHERE key='active_snapshot')").first<any>();
    const first=(await head())!;
    assert.ok(first.archive_key); assert.equal(JSON.parse(first.source_hashes).length,31);
    const a=await (await bucket.get(first.object_key))!.json() as any;
    const expected=replay(sources.slice(0,31));
    delete a.generatedAt; delete (expected as any).generatedAt;
    assert.deepEqual(a,expected);
    for(const hash of originals.keys()) if(hash!==sources[31].hash && hash!==sources[32].hash) await bucket.delete('sources/'+hash+'.xml');
    await run('second',sources[31].hash);
    const second=(await head())!;
    assert.equal(JSON.parse(second.source_hashes).length,32);
    // Full rebuild is independent of derived objects and reproduces the manifest identity.
    for(const [hash,xml] of originals) await bucket.put('sources/'+hash+'.xml',xml);
    const rebuilt=await (await mf.dispatchFetch('https://test/rebuild')).json() as any;
    assert.equal(rebuilt.hash,second.archive_hash);
    const manifest=await (await bucket.get(second.archive_key))!.json() as any;
    await bucket.put(manifest.months[0].ref.key,'broken');
    await run('third',sources[32].hash);
    assert.equal(JSON.parse((await head())!.source_hashes).length,33);
    const old=await db.prepare("SELECT object_key FROM snapshots WHERE id='legacy'").first<any>();
    assert.ok(await bucket.get(old!.object_key));
    // Flow inconsistency is quarantined through the normal import publication entry.
    const bad=cashXml('20261103','25'),hash=createHash('sha256').update(bad).digest('hex');
    await bucket.put('sources/'+hash+'.xml',bad);
    await db.prepare('INSERT INTO sources VALUES(?,?,?,?,?)').bind(hash,'bad.xml',bad.length,'sources/'+hash+'.xml','now').run();
    const before=(await head())!.id;
    await db.prepare("INSERT INTO jobs(id,idempotency_key,status,stage,source_hashes,created_at,updated_at) VALUES('bad','bad','queued','',?,'now','now')").bind(JSON.stringify([hash])).run();
    await mf.dispatchFetch('https://test/bad');
    assert.equal(await db.prepare("SELECT status FROM jobs WHERE id='bad'").first('status'),'quarantined');
    assert.equal((await head())!.id,before);
  } finally {await mf.dispose();}
});
