import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {createHash, randomUUID} from 'node:crypto';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {readReportXml, reportMetadata, REPORT_VIEW_VERSION, type ReportRange} from '../backend/src/reports';
import {cashXml} from './fixtures/ledger';

test('exact report lookup spans all history, verifies account and source, reads legacy versions and has no task or archive writes', {timeout:60000}, async () => {
  const built=await build({entryPoints:['backend/src/index.ts'],bundle:true,write:false,format:'esm',platform:'node',external:['cloudflare:workers','node:*'],plugins:[{name:'no-network',setup(builder){builder.onLoad({filter:/backend\/src\/flex-client\.ts$/},async args=>({contents:(await readFile(args.path,'utf8')).replace('fetcher:typeof fetch=fetch',"fetcher:typeof fetch=async()=>{throw Error('Lookup must not contact Flex')}"),loader:'ts'}));}}]});
  const mf=new Miniflare({modules:true,script:built.outputFiles[0].text,compatibilityDate:'2026-05-15',compatibilityFlags:['nodejs_compat'],d1Databases:['DB'],r2Buckets:['BUCKET']});
  try {
    const db=await mf.getD1Database('DB'),bucket=await mf.getR2Bucket('BUCKET'),sha=(s:string)=>createHash('sha256').update(s).digest('hex'),token='b'.repeat(64),owner='synthetic-period-owner';
    for(const file of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort()) {const sql=(await readFile('drizzle/'+file,'utf8')).replace(/--> statement-breakpoint/g,'');await db.batch(sql.split(';').map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));}
    await db.prepare('INSERT INTO access_config VALUES(1,?,?,?,?,?)').bind(owner,'unused','unused','Synthetic?','v').run();
    await db.prepare('INSERT INTO access_sessions VALUES(?,?,?,?,?)').bind(sha(token),owner,'v',Date.now(),Date.now()).run();
    const active=cashXml(),activeHash=sha(active),range={from:'20261102',to:'20261102'};
    await bucket.put('sources/'+activeHash+'.xml',active);
    await db.prepare('INSERT INTO snapshots(id,object_key,as_of,version,created_at,source_hashes) VALUES(?,?,?,?,?,?)').bind('synthetic','unused.json',range.to,'synthetic','now',JSON.stringify([activeHash])).run();
    await db.prepare("INSERT INTO app_state VALUES('active_snapshot','synthetic')").run();
    const connection={enabled:true,queryId:'12345',epoch:'current',encrypted:{iv:[],ciphertext:[]}};
    await db.prepare("INSERT INTO app_state VALUES('flex_connection',?)").bind(JSON.stringify(connection)).run();
    const headers={'oai-authenticated-user-id':owner,cookie:'__Host-fomo_access='+token,origin:'https://private.test','X-Fomo-Request':'1','X-Fomo-CSRF':sha('csrf:'+token),'Content-Type':'application/json','Idempotency-Key':'synthetic-request'};
    const call=(path:string,method='GET',body?:unknown,extra={})=>mf.dispatchFetch('https://private.test/api/v1/'+path,{method,headers:{...headers,...extra},body:body?JSON.stringify(body):undefined});
    const match=async(r=range)=>{const response=await call('reports/match?'+new URLSearchParams(r));assert.equal(response.status,200);return response.json() as Promise<any>;};
    type Seed = {range?:ReportRange;account?:string;queryId?:string;epoch?:string;status?:string;createdAt?:string;legacy?:boolean;withIdentity?:boolean;broken?:boolean};
    async function seed(options:Seed={}) {
      const requested=options.range||range,id=randomUUID(),text=cashXml(requested.to).replace('accountId="SYNTH"','accountId="'+(options.account||'SYNTH')+'"'),hash=sha(text);
      const job={id,...requested,status:options.status||'ready',stage:'合成状态',createdAt:options.createdAt||'2026-12-01T00:00:00Z',updatedAt:'2026-12-01T00:00:00Z',error:null,contentHash:hash,epoch:options.epoch||'old-epoch',queryId:options.queryId||'12345',reference:null,attempts:0,nextAt:0,lease:0,...(options.withIdentity?{accountHash:sha(options.account||'SYNTH')}: {})};
      await db.prepare('INSERT INTO app_state VALUES(?,?)').bind('reports:job:'+id,JSON.stringify(job)).run();
      if(job.status==='ready') {
        if(!options.broken)await bucket.put('sources/'+hash+'.xml',text);
        const view=await readReportXml(text,requested);
        if(options.legacy)await bucket.put('reports/'+id+'.json',JSON.stringify({...view,version:1}));
        else await bucket.put(`reports/v${REPORT_VIEW_VERSION}/${id}.overview.json`,options.broken?'not-json':JSON.stringify(reportMetadata(view)));
      }
      return job;
    }
    const state=async()=>JSON.stringify((await db.prepare('SELECT key,value FROM app_state ORDER BY key').all()).results);
    const objects=async()=>JSON.stringify((await bucket.list()).objects.map(o=>({key:o.key,etag:o.etag})));
    assert.equal((await call('reports/match?from=20261102&to=20261102','GET',undefined,{cookie:''})).status,423);
    for(const r of [{from:'20260230',to:'20260301'},{from:'20261103',to:'20261102'}])assert.equal((await call('reports/match?'+new URLSearchParams(r))).status,422);
    const oldest=await seed({createdAt:'2026-10-01T00:00:00Z',legacy:true});
    // More than two ordinary history pages, and more than one exact-date scan page.
    for(let i=0;i<42;i++)await seed({range:{from:'20261101',to:'20261101'},createdAt:'2026-12-05T00:00:00Z'});
    for(let i=0;i<25;i++)await seed({account:'OTHER-SYNTH',createdAt:'2026-12-04T00:00:00Z'}); // Same masked suffix, different full account.
    await seed({status:'failed',createdAt:'2026-12-06T00:00:00Z'});
    await seed({queryId:'99999',epoch:'current',createdAt:'2026-12-07T00:00:00Z'});
    const before=await state(),beforeObjects=await objects(),found=await match();
    assert.equal(found.match.job.id,oldest.id);assert.equal(found.status,'matched');assert.equal(found.match.report.version,REPORT_VIEW_VERSION);
    assert.equal(await state(),before);assert.equal(await objects(),beforeObjects); // No legacy upgrade writes or task drive.
    assert.ok(!JSON.stringify(found).includes('accountHash'));assert.ok(!JSON.stringify(found).includes('queryId'));assert.ok(!JSON.stringify(found).includes('epoch'));
    const newer=await seed({createdAt:'2026-12-08T00:00:00Z',withIdentity:true});assert.equal((await match()).match.job.id,newer.id);
    // Completion checks are bound to one exact job, including idempotent reuse.
    const targeted=async(id:string)=>{const r=await call('reports/match?'+new URLSearchParams({...range,job:id}));assert.equal(r.status,200);return r.json() as Promise<any>;};
    assert.equal((await targeted(newer.id)).match.job.id,newer.id);
    const wrongAccount=await seed({account:'OTHER-SYNTH',epoch:'current',createdAt:'2026-12-08T12:00:00Z',withIdentity:true});
    assert.equal((await targeted(wrongAccount.id)).status,'source-mismatch');
    const wrongQuery=await seed({queryId:'88888',epoch:'current'});assert.equal((await targeted(wrongQuery.id)).status,'source-mismatch');
    const rangePointer='reports:range:'+sha('current:'+range.from+':'+range.to);
    for(const [candidate,expected] of [[newer,'matched'],[wrongAccount,'source-mismatch']] as const) {
      await db.prepare('UPDATE app_state SET value=json_set(value,\'$.epoch\',\'current\') WHERE key=?').bind('reports:job:'+candidate.id).run();
      await db.prepare('INSERT OR REPLACE INTO app_state VALUES(?,?)').bind(rangePointer,candidate.id).run();
      const countBefore=(await db.prepare("SELECT COUNT(*) n FROM app_state WHERE key GLOB 'reports:job:*'").first())!.n;
      const reused=await (await call('reports','POST',range,{'Idempotency-Key':'reuse-'+candidate.id})).json() as any;
      assert.equal(reused.id,candidate.id);assert.equal((await targeted(reused.id)).status,expected);
      assert.equal((await db.prepare("SELECT COUNT(*) n FROM app_state WHERE key GLOB 'reports:job:*'").first())!.n,countBefore);
    }
    const broken=await seed({createdAt:'2026-12-09T00:00:00Z',withIdentity:true,broken:true});assert.equal((await match()).match.job.id,newer.id);
    const waitingRange={from:'20261103',to:'20261103'},waiting=await seed({range:waitingRange,status:'waiting',epoch:'current'});
    await seed({range:waitingRange,status:'queued',epoch:'revoked',createdAt:'2026-12-09T00:00:00Z'});
    const beforeWait=await state(),waitResult=await match(waitingRange);assert.equal(waitResult.status,'pending');assert.equal(waitResult.task.id,waiting.id);assert.equal(await state(),beforeWait);
    assert.equal((await match({from:'20261012',to:'20261012'})).status,'missing');
    const longRange={from:'20250101',to:'20270101'},long=await seed({range:longRange,withIdentity:true});
    const historical=await match(longRange);assert.equal(historical.match.job.id,long.id);assert.ok(historical.match.report.coverage);
    assert.equal((await call('reports','POST',longRange)).status,422);
    // Modern snapshots can identify their account from the checked source manifest without XML.
    const manifest=JSON.stringify({version:1,parser:'daily-2',accountHash:sha('SYNTH'),sources:[{hash:activeHash}],period:[range.from,range.to],months:[]});
    await bucket.put('manifest.json',manifest);await db.prepare('UPDATE snapshots SET archive_key=?,archive_hash=? WHERE id=?').bind('manifest.json',sha(manifest),'synthetic').run();
    assert.equal((await match()).match.job.id,newer.id);
    assert.equal((await call('connection/disconnect','POST',{})).status,200);
    const disconnected=await match();assert.equal(disconnected.configured,false);assert.equal(disconnected.match.job.id,newer.id);
    await db.prepare("DELETE FROM app_state WHERE key='reports:source-scope'").run();
    assert.equal((await match()).status,'scope-unconfirmed');assert.equal((await call('reports/'+oldest.id)).status,200); // Explicit legacy history remains readable.
    // Unreadable differs from absent when there is no prior readable version.
    await db.prepare("INSERT INTO app_state VALUES('reports:source-scope',?)").bind(JSON.stringify({queryId:'12345'})).run();
    const badRange={from:'20261104',to:'20261104'};await seed({range:badRange,broken:true,withIdentity:true});
    assert.equal((await match(badRange)).status,'unreadable');
    assert.equal((await db.prepare('SELECT COUNT(*) n FROM jobs').first())!.n,0);
    assert.equal((await db.prepare("SELECT value FROM app_state WHERE key='active_snapshot'").first())!.value,'synthetic');
  } finally {await mf.dispose();}
});
