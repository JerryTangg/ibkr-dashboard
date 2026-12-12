import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {encryptCredential} from '../backend/src/flex-client';
import {REPORT_VIEW_VERSION} from '../backend/src/reports';

const xml = '<FlexQueryResponse><FlexStatements><FlexStatement accountId="SYNTHETIC01" fromDate="20261102" toDate="20261102"><AccountInformation currency="USD"/><ChangeInNAV startingValue="100" endingValue="102" depositsWithdrawals="0" twr="2"/><EquitySummaryInBase><EquitySummaryByReportDateInBase reportDate="20261102" total="102" dividendAccruals="0" interestAccruals="0"/></EquitySummaryInBase><CashReport/><OpenPositions/><Trades/><CashTransactions><CashTransaction type="Dividends" amount="80" fxRateToBase="0.125"/></CashTransactions></FlexStatement></FlexStatements></FlexQueryResponse>';
test('reports are authenticated, resumable and reuse only verified matching versions without publishing the ledger', {timeout:60000}, async () => {
  const built=await build({entryPoints:['backend/src/index.ts'],bundle:true,write:false,format:'esm',platform:'node',external:['cloudflare:workers','node:*'],plugins:[{name:'synthetic-flex',setup(builder){builder.onLoad({filter:/backend\/src\/flex-client\.ts$/},async args=>({contents:"import {env as testEnv} from 'cloudflare:workers';\n"+(await readFile(args.path,'utf8')).replace('fetcher:typeof fetch=fetch','fetcher:typeof fetch=(input,init)=>testEnv.TEST_FLEX.fetch(input,init)'),loader:'ts'}));}}]});
  const sha=(s:string)=>createHash('sha256').update(s).digest('hex'), token='d'.repeat(64), owner='report-owner', encryption='a'.repeat(64);
  const app={name:'app',modules:true as const,script:built.outputFiles[0].text,compatibilityDate:'2026-05-15',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'reports'},r2Buckets:['BUCKET'],bindings:{FLEX_ENCRYPTION_KEY:encryption},serviceBindings:{TEST_FLEX:'flex'}};
  const upstream={name:'flex',modules:true as const,compatibilityDate:'2026-05-15',d1Databases:{DB:'reports'},bindings:{XML:xml},script:`export default {async fetch(request,env){
    const url=new URL(request.url);
    await env.DB.prepare("INSERT INTO app_state(key,value) VALUES('test_calls','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1").run();
    const mode=await env.DB.prepare("SELECT value FROM app_state WHERE key='test_mode'").first();
    if(mode?.value==='uncertain')return new Response('Synthetic lost SendRequest outcome',{status:503});
    if(mode?.value==='error')return new Response('<FlexStatementResponse><Status>Fail</Status><ErrorCode>1012</ErrorCode></FlexStatementResponse>');
    if(mode?.value==='reference' && url.pathname.endsWith('SendRequest')) {
      if(url.searchParams.get('fd')!=='20261102'||url.searchParams.get('td')!=='20261102')return new Response('wrong range',{status:400});
      return new Response('<FlexStatementResponse><Status>Success</Status><ReferenceCode>12345</ReferenceCode></FlexStatementResponse>');
    }
    if(mode?.value==='unsafe')return new Response('<!DOCTYPE x><FlexQueryResponse/>');
    if(mode?.value==='building' && url.pathname.endsWith('GetStatement'))return new Response('<FlexStatementResponse><Status>Warn</Status><ErrorCode>1019</ErrorCode></FlexStatementResponse>');
    if(mode?.value==='changed')return new Response(env.XML.replaceAll('="102"','="103"').replace('twr="2"','twr="3"'));
    return new Response(env.XML);
  }}`};
  const options={workers:[app,upstream]}, mf=new Miniflare(options);
  try {
    let db=await mf.getD1Database('DB'), bucket=await mf.getR2Bucket('BUCKET');
    for(const file of ['0000_confused_lady_deathstrike','0001_bright_nicolaos','0002_access','0003_sync_lease','0004_source_archive','0005_ledger_views','0008_snapshot_integrity']) {const sql=(await readFile(`drizzle/${file}.sql`,'utf8')).replace(/--> statement-breakpoint/g,'');await db.batch(sql.split(';').map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));}
    await db.prepare('INSERT INTO access_config VALUES(1,?,?,?,?,?)').bind(owner,'unused','unused','Synthetic?','v').run();
    await db.prepare('INSERT INTO access_sessions VALUES(?,?,?,?,?)').bind(sha(token),owner,'v',Date.now(),Date.now()).run();
    await db.prepare("INSERT INTO app_state VALUES('active_snapshot','existing')").run();
    const connection={enabled:true,epoch:'test-epoch',queryId:'98765',encrypted:await encryptCredential('12345678901234567890',encryption)};
    await db.prepare("INSERT INTO app_state VALUES('flex_connection',?)").bind(JSON.stringify(connection)).run();
    const headers={'oai-authenticated-user-id':owner,cookie:'__Host-fomo_access='+token,origin:'https://private.test','X-Fomo-Request':'1','X-Fomo-CSRF':sha('csrf:'+token),'Content-Type':'application/json','Idempotency-Key':'request-test-1'};
    const call=(path='',body?:any,extra={})=>mf.dispatchFetch('https://private.test/api/v1/reports'+path,{method:body===undefined?'GET':'POST',headers:{...headers,...extra},body:body===undefined?undefined:JSON.stringify(body)});
    const setMode=(mode:string)=>db.prepare("INSERT INTO app_state(key,value) VALUES('test_mode',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(mode).run();
    const internal=async(id:string)=>JSON.parse((await db.prepare('SELECT value FROM app_state WHERE key=?').bind('reports:job:'+id).first<{value:string}>())!.value);
    const calls=async()=>Number((await db.prepare("SELECT value FROM app_state WHERE key='test_calls'").first<{value:string}>())?.value ?? 0);
    const ticks=async(id:string)=>{await db.prepare("UPDATE app_state SET value=json_set(value,'$.nextAt',0,'$.lease',0) WHERE key=?").bind('reports:job:'+id).run();await db.prepare("DELETE FROM app_state WHERE key='flex_request_after'").run();};
    const settle=async(id:string)=>{let value:any;for(let i=0;i<20;i++){const response=await call('/'+id);assert.equal(response.status,200);value=await response.json();if(['ready','failed'].includes(value.job.status))return value;await new Promise(resolve=>setTimeout(resolve,20));}throw Error('job did not settle');};
    assert.equal((await call('',undefined,{cookie:''})).status,423);
    assert.equal((await call('',{from:'20261102',to:'20261102'},{'X-Fomo-CSRF':''})).status,403);
    assert.equal((await call('',{from:'20261102',to:'20261102'},{origin:'https://evil.test'})).status,403);
    assert.equal((await call('',undefined,{'X-Fomo-Service-Token':'c'.repeat(64)})).status,403);
    assert.equal((await call('',{from:'20260230',to:'20260301'})).status,422);
    await setMode('reference');
    const a=await call('',{from:'20261102',to:'20261102'}),j=await a.json() as any;assert.equal(a.status,202);
    const repeat=await (await call('',{from:'20261102',to:'20261102'})).json() as any;assert.equal(repeat.id,j.id);
    assert.equal((await call('',{from:'20261103',to:'20261103'})).status,422);
    let waiting:any;
    for(let i=0;i<20;i++){waiting=await (await call('/'+j.id)).json();if(waiting.job.status==='waiting')break;await new Promise(resolve=>setTimeout(resolve,20));}
    assert.equal(waiting.job.status,'waiting');assert.equal(waiting.report,null);
    assert.ok(waiting.job.pollAfterMs>0 && waiting.job.pollAfterMs<=7000);
    await Promise.all([call('/'+j.id),call('/'+j.id),call()]);
    assert.equal(await calls(),1);
    // Restart with an already-issued broker reference; never repeat SendRequest.
    await mf.setOptions(options);db=await mf.getD1Database('DB');bucket=await mf.getR2Bucket('BUCKET');await ticks(j.id);
    await setMode('building');
    const building=await (await call('/'+j.id)).json() as any;
    assert.equal(building.job.status,'waiting');assert.match(building.job.stage,/正在生成/);
    assert.equal((await internal(j.id)).attempts,0);
    assert.equal((await internal(j.id)).generationChecks,1);
    assert.equal(await calls(),2);
    await ticks(j.id);await setMode('report');
    const ready=await (await call('/'+j.id)).json() as any;
    assert.equal(ready.job.status,'ready');assert.equal(ready.report.overview.profit,'2');
    assert.equal(await calls(),3);
    const archive = 'reports/v'+REPORT_VIEW_VERSION+'/';
    const fullViewId=(await internal(j.id)).viewId;
    const storedKeys=async()=>(await bucket.list({prefix:'reports/'})).objects.map(o=>o.key);
    const originalKeys=await storedKeys();
    assert.deepEqual(originalKeys.sort(),[archive+fullViewId+'.json',archive+fullViewId+'.overview.json'].sort());
    assert.deepEqual(await (await bucket.get(archive+fullViewId+'.overview.json'))!.json(),ready.report);
    assert.ok(!('rows' in ready.report));assert.ok(!('pollAfterMs' in ready.job));
    assert.ok(!JSON.stringify(ready).includes('12345678901234567890'));assert.ok(!('epoch' in ready.job));
    assert.match((await call('/'+j.id)).headers.get('cache-control')!,/no-store/);
    const empty=await (await call('/'+j.id+'/rows?section=trades')).json() as any;assert.equal(empty.available,true);assert.equal(empty.total,0);
    const same=await (await call('',{from:'20261102',to:'20261102'},{'Idempotency-Key':'request-test-2'})).json() as any;assert.equal(same.id,j.id);
    // A real refresh uses a new id; a byte-identical result remains one history entry.
    await ticks(j.id);await setMode('report');
    const beforeRefresh=await calls();
    const refreshed=await (await call('',{from:'20261102',to:'20261102',refresh:true},{'Idempotency-Key':'refresh-test-3'})).json() as any;
    assert.notEqual(refreshed.id,j.id);const identical=await settle(refreshed.id);assert.equal(identical.job.duplicateOf,j.id);
    assert.equal((await (await call()).json() as any).total,1);
    assert.equal(await calls(),beforeRefresh+1);
    assert.equal((await internal(refreshed.id)).viewId,fullViewId);
    assert.deepEqual(await storedKeys(),originalKeys);
    assert.deepEqual(await (await call('/'+refreshed.id+'/rows/r0')).json(),await (await call('/'+j.id+'/rows/r0')).json());
    // A failed refresh preserves the old immutable readable version and all sources.
    await ticks(refreshed.id);await setMode('error');
    const failure=await (await call('',{from:'20261102',to:'20261102',refresh:true},{'Idempotency-Key':'refresh-test-4'})).json() as any;
    const failed=await settle(failure.id);assert.equal(failed.job.status,'failed');assert.match(failed.job.error,/过期/);
    assert.equal((await (await call('/'+j.id)).json() as any).report.overview.profit,'2');
    assert.equal((await db.prepare("SELECT value FROM app_state WHERE key='active_snapshot'").first())!.value,'existing');
    assert.equal((await db.prepare('SELECT COUNT(*) n FROM jobs').first())!.n,0);
    assert.ok((await bucket.list({prefix:'sources/'})).objects.length>=1);
    // Simulate a cold v1 archive containing the old, incorrect base-currency fallback.
    {
      const current = await (await bucket.get(archive+fullViewId+'.json'))!.json() as any;
      const old = {...current, version:1};
      old.rows.find((r:any)=>r.type==='Dividends').currency='USD';
      old.overview.income.find((r:any)=>r.key==='dividend').amount='80';
      const {rows, ...metadata}=old;
      await bucket.put('reports/'+j.id+'.json',JSON.stringify(old));
      await bucket.put('reports/'+j.id+'.overview.json',JSON.stringify(metadata));
      await db.prepare("UPDATE app_state SET value=json_remove(value,'$.viewId') WHERE key=?").bind('reports:job:'+j.id).run();
      assert.equal(await bucket.head(archive+j.id+'.overview.json'),null);
      const callsBeforeReopen=await calls();
      const reopened=(await (await call('/'+j.id)).json() as any).report;
      assert.deepEqual(reopened,ready.report);
      assert.equal(reopened.overview.income.find((r:any)=>r.key==='dividend').amount,null);
      const details=await (await call('/'+j.id+'/rows?section=income')).json() as any;
      assert.equal(details.rows[0].currency,'');
      assert.equal(await calls(),callsBeforeReopen);
      assert.deepEqual(await (await bucket.get('reports/'+j.id+'.overview.json'))!.json(),metadata);
      await ticks(failure.id);await setMode('report');
      const legacy=await (await call('',{from:j.from,to:j.to,refresh:true},{'Idempotency-Key':'legacy-refresh'})).json() as any;
      assert.equal((await settle(legacy.id)).job.duplicateOf,j.id);
      assert.equal((await internal(legacy.id)).viewId,j.id);
      assert.ok(await bucket.head(archive+j.id+'.overview.json'));
    }
    // A changed download or connection gets a distinct view.
    {
      await ticks(j.id);await setMode('changed');
      const changed=await (await call('',{from:j.from,to:j.to,refresh:true},{'Idempotency-Key':'changed-refresh'})).json() as any;
      const updated=await settle(changed.id);
      assert.equal(updated.report.overview.profit,'3');assert.notEqual(updated.job.contentHash,ready.job.contentHash);
      assert.equal(updated.job.duplicateOf,undefined);
      assert.equal((await (await call('/'+j.id)).json() as any).report.overview.profit,'2');
      await db.prepare("UPDATE app_state SET value=json_set(value,'$.epoch','other') WHERE key='flex_connection'").run();
      await ticks(changed.id);
      const other=await (await call('',{from:j.from,to:j.to},{'Idempotency-Key':'other-connection'})).json() as any;
      const scoped=await settle(other.id);assert.equal(scoped.job.contentHash,updated.job.contentHash);
      assert.equal(scoped.job.duplicateOf,undefined);assert.notEqual((await internal(other.id)).viewId,(await internal(changed.id)).viewId);
    }
    // An older source without a verified checksum is checked from its body.
    {
      await ticks(j.id);await setMode('report');
      await bucket.put('sources/'+ready.job.contentHash+'.xml','<different/>');
      const corrupt=await (await call('',{from:j.from,to:j.to,refresh:true},{'Idempotency-Key':'corrupt-source'})).json() as any;
      const rejected=await settle(corrupt.id);
      assert.equal(rejected.job.status,'failed');assert.match(rejected.job.error,/校验失败/);
      assert.equal(rejected.report,null);assert.equal(rejected.job.duplicateOf,undefined);
    }
    // A SendRequest outcome that cannot be confirmed is never blindly resent.
    {
      await ticks(j.id);await setMode('uncertain');
      const uncertain=await (await call('',{from:j.from,to:j.to,refresh:true},{'Idempotency-Key':'uncertain-request'})).json() as any;
      const result=await settle(uncertain.id);assert.equal(result.job.status,'failed');assert.match(result.job.error,/结果未确认/);
      const count=await calls();
      await db.prepare("UPDATE app_state SET value=json_set(value,'$.status','running','$.requestUncertain',json('true'),'$.nextAt',0,'$.lease',0) WHERE key=?").bind('reports:job:'+uncertain.id).run();
      assert.equal((await settle(uncertain.id)).job.status,'failed');assert.equal(await calls(),count);
    }
    // Pacing gate is shared with account sync, persistent across task resumes.
    await db.prepare("INSERT OR REPLACE INTO app_state VALUES('flex_request_after',?)").bind(String(Date.now()+60000)).run();await setMode('report');
    const concurrent=await Promise.all(['paced-test-5','paced-test-6'].map(async k=>(await call('',{from:'20261103',to:'20261103'},{'Idempotency-Key':k})).json() as any));
    assert.equal(concurrent[0].id,concurrent[1].id);const paced=concurrent[0];
    for(let i=0;i<10;i++){const v=await (await call('/'+paced.id)).json() as any;if(v.job.status==='waiting')break;await new Promise(r=>setTimeout(r,20));}
    const blocked=(await (await call('/'+paced.id)).json() as any).job;
    assert.equal(blocked.status,'waiting');assert.ok(blocked.pollAfterMs>50000 && blocked.pollAfterMs<=60000);
    assert.equal((await internal(paced.id)).attempts,0);
  } finally {await mf.dispose();}
});
