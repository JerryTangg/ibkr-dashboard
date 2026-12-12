import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {parseSource, replay} from '../backend/src/accounting';
import {encryptCredential} from '../backend/src/flex-client';
import {reportThroughDate} from '../backend/src/report-date';

const statement = (date: string, end = '100') => `<FlexStatement accountId="TEST001" fromDate="${date}" toDate="${date}"><AccountInformation currency="USD" taxLotMatchingMethod="FIFO"/><CashReport><CashReportCurrency currency="USD" levelOfDetail="Currency" startingCash="100" endingCash="100" endingSettledCash="100"/></CashReport><OpenPositions/><Trades/><CashTransactions/><EquitySummaryInBase><EquitySummaryByReportDateInBase reportDate="${date}" total="100" dividendAccruals="0" interestAccruals="0"/></EquitySummaryInBase><ChangeInNAV startingValue="100" endingValue="${end}" twr="0" depositsWithdrawals="0"/><FIFOPerformanceSummaryInBase/><ConversionRates/><OptionEAE/><Transfers/><CorporateActions/></FlexStatement>`;
const report = (statements: string[]) => `<FlexQueryResponse><FlexStatements count="${statements.length}">${statements.join('')}</FlexStatements></FlexQueryResponse>`;

test('cloud daily updater is owner-scoped, durable, idempotent, browser-independent and fails closed', {timeout: 60000}, async t => {
  const output = await build({entryPoints: ['backend/src/index.ts'], bundle: true, write: false, format: 'esm', platform: 'node', external: ['cloudflare:workers', 'node:*'], plugins: [{name:'mock-flex-transport',setup(builder){builder.onLoad({filter:/backend\/src\/flex-client\.ts$/},async args=>{const source=await readFile(args.path,'utf8');assert.ok(source.includes('fetcher:typeof fetch=fetch'));return {contents:"import {env as dailyTestEnv} from 'cloudflare:workers';\n"+source.replace('fetcher:typeof fetch=fetch','fetcher:typeof fetch=(input,init)=>dailyTestEnv.TEST_FLEX.fetch(input,init)'),loader:'ts'};});}}]});
  const target = reportThroughDate(), before = reportThroughDate(new Date(`${target.slice(0,4)}-${target.slice(4,6)}-${target.slice(6)}T12:00:00Z`));
  const owner = 'synthetic-cloud-owner', key = 'a'.repeat(64), token = '12345678901234567890';
  const serviceToken='c'.repeat(64), serviceHash=createHash('sha256').update(serviceToken).digest('hex');
  const database = {DB: 'daily-protocol'};
  const appOptions = {name: 'app', modules: true as const, script: output.outputFiles[0].text, compatibilityDate: '2026-05-15', compatibilityFlags: ['nodejs_compat'], d1Databases: database, r2Buckets: ['BUCKET'], bindings: {DAILY_ACCOUNT_SYNC: '1', FLEX_ENCRYPTION_KEY: key, DAILY_SYNC_SERVICE_TOKEN_HASH: serviceHash, DAILY_SYNC_ORIGIN: 'https://private.test'}, serviceBindings: {TEST_FLEX:'ibkr-mock'}};
  const mockOptions = {name: 'ibkr-mock', modules: true as const, compatibilityDate: '2026-05-15', d1Databases: database,
    bindings: {TOKEN: token, EARLY: report([statement(before)]), REPORT: report([statement(before),statement(target)]), BROKEN: report([statement(before),statement(target,'101')])},
    script: `export default {async fetch(request,env){
      const url=new URL(request.url);
      if(url.origin!=='https://ndcdyn.interactivebrokers.com'||url.searchParams.get('t')!==env.TOKEN)return new Response('Unexpected upstream request',{status:400});
      await env.DB.prepare("INSERT INTO app_state(key,value) VALUES('test_request_count','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1").run();
      const row=await env.DB.prepare("SELECT value FROM app_state WHERE key='test_mode'").first();
      if(row?.value==='token_error')return new Response('<FlexStatementResponse><Status>Fail</Status><ErrorCode>1012</ErrorCode><ErrorMessage>private upstream details</ErrorMessage></FlexStatementResponse>');
      if(row?.value==='waiting')return new Response('<FlexStatementResponse><Status>Fail</Status><ErrorCode>1019</ErrorCode></FlexStatementResponse>');
      if(row?.value==='unavailable')return new Response('<FlexStatementResponse><Status>Fail</Status><ErrorCode>1003</ErrorCode></FlexStatementResponse>');
      if(row?.value==='early')return new Response(env.EARLY);
      return new Response(row?.value==='broken'?env.BROKEN:env.REPORT);
    }}`};
  const options={workers:[appOptions,mockOptions]};
  const worker = new Miniflare(options);
  t.after(async () => {await worker.dispose();});
  {
    let db = await worker.getD1Database('DB'), bucket = await worker.getR2Bucket('BUCKET');
    for (const file of ['0000_confused_lady_deathstrike', '0001_bright_nicolaos', '0002_access','0003_sync_lease','0004_source_archive','0005_ledger_views','0008_snapshot_integrity']) {
      const sql = (await readFile(`drizzle/${file}.sql`, 'utf8')).replace(/--> statement-breakpoint/g, '');
      await db.batch(sql.split(';').map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)));
    }
    await db.prepare('INSERT INTO access_config VALUES(1,?,?,?,?,?)').bind(owner, 'not-used-password-hash', 'not-used-answer-hash', 'Synthetic?', 'version').run();
    const browserToken='d'.repeat(64), digest=(value: string)=>createHash('sha256').update(value).digest('hex');
    await db.prepare('INSERT INTO access_sessions VALUES(?,?,?,?,?)').bind(digest(browserToken),owner,'version',Date.now(),Date.now()).run();
    const sourceText = report([statement(before)]), source = await parseSource(new TextEncoder().encode(sourceText), 'synthetic.xml'), snapshot = replay([source]);
    assert.equal(snapshot.status, 'passed');
    await bucket.put('source-original', sourceText); await bucket.put('snapshot-original', JSON.stringify(snapshot));
    await db.prepare('INSERT INTO sources VALUES(?,?,?,?,?)').bind(source.hash,'synthetic.xml',sourceText.length,'source-original',new Date().toISOString()).run();
    await db.prepare('INSERT INTO snapshots(id,object_key,as_of,version,created_at,source_hashes) VALUES(?,?,?,?,?,?)').bind('original','snapshot-original',before,'test',new Date().toISOString(),JSON.stringify([source.hash])).run();
    await db.prepare("INSERT INTO app_state VALUES('active_snapshot','original')").run();
    const connection = {enabled: true, epoch: 'test-epoch', queryId: '12345', encrypted: await encryptCredential(token, key)};
    await db.prepare("INSERT INTO app_state VALUES('flex_connection',?)").bind(JSON.stringify(connection)).run();
    const requests = async () => Number((await db.prepare("SELECT value FROM app_state WHERE key='test_request_count'").first())?.value || 0);
    const setMode = (mode: string) => db.prepare("INSERT INTO app_state(key,value) VALUES('test_mode',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(mode).run();
    const rpc = async (name = 'fomo_sync_account_daily', args: unknown = {}, actor = owner, extra = {}) => (await worker.getWorker('app')).fetch('https://private.test/mcp', {method: 'POST', headers: {'Content-Type':'application/json', ...(actor ? {'oai-authenticated-user-id':actor} : {}), ...extra}, body: JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    const state = async (name = 'fomo_sync_account_daily', args: unknown = {}) => {const r = await rpc(name,args); assert.equal(r.status,200); const body = await r.json() as any; assert.ok(!JSON.stringify(body).includes(token)); assert.ok(!JSON.stringify(body).includes('private upstream details')); return JSON.parse(body.result.content[0].text);};
    const browser = (headers: Record<string,string>={},body='{}',query='') => worker.dispatchFetch('https://private.test/api/v1/sync/daily'+query,{method:'POST',headers:{'oai-authenticated-user-id':owner,cookie:'__Host-fomo_access='+browserToken,Origin:'https://private.test','X-Fomo-Request':'1','X-Fomo-CSRF':digest('csrf:'+browserToken),'Content-Type':'application/json',...headers},body});
    const browserState = async () => {const response=await browser();assert.equal(response.status,200);assert.match(response.headers.get('cache-control')!,/no-store/);return await response.json() as any;};
    const importStatus = () => worker.dispatchFetch('https://private.test/api/v1/status?view=import',
      {headers:{'oai-authenticated-user-id':owner,cookie:'__Host-fomo_access='+browserToken}});
    const settle = async () => {let s = await state(); for (let i=0;i<15 && s.status==='pending';i++) s = await state(); return s;};
    {
      assert.equal((await rpc(undefined,{},'')).status,401);
      assert.equal((await rpc(undefined,{},'other')).status,403);
      assert.equal((await rpc(undefined,{},owner,{Origin:'https://private.test'})).status,403);
      assert.equal((await rpc(undefined,{},owner,{'X-Fomo-Service-Token':'b'.repeat(64)})).status,403);
      assert.equal(await requests(),0);
      assert.deepEqual(await (await importStatus()).json(), {activeSnapshotId:'original',asOf:before,optionsConfiguration:digest(''),pending:false});
      await db.prepare("INSERT INTO app_state VALUES('import_lease',?)").bind(JSON.stringify({until:Date.now()+120000,claim:'protocol-probe'})).run();
      await db.prepare("INSERT INTO jobs(id,idempotency_key,status,stage,source_hashes,created_at,updated_at) VALUES('probe','probe','queued','','[]','','')").run();
      assert.deepEqual(await (await importStatus()).json(), {activeSnapshotId:'original',asOf:before,optionsConfiguration:digest(''),pending:true});
      await db.prepare("DELETE FROM jobs WHERE id='probe'").run();
      await db.prepare("DELETE FROM app_state WHERE key='import_lease'").run();
      const invalid = await (await rpc(undefined,{from:'20200101'})).json() as any; assert.equal(invalid.error.code,-32602);
      assert.equal((await (await worker.getWorker('app')).fetch('https://private.test/api/v1/data',{headers:{'oai-authenticated-user-id':owner}})).status,423);
      assert.equal((await browser({cookie:''})).status,423);
      assert.equal((await browser({'oai-authenticated-user-id':'other'})).status,423);
      assert.equal((await browser({'X-Fomo-CSRF':''})).status,403);
      assert.equal((await browser({Origin:'https://evil.test'})).status,403);
      assert.equal((await browser({'X-Fomo-Service-Token':serviceToken})).status,403);
      assert.equal((await browser({},'{"verifyConnection":true}')).status,400);
      assert.equal((await browser({},'{}','?verify=1')).status,400);
      assert.equal(await requests(),0);
      await worker.setOptions({workers:[{...appOptions,bindings:{...appOptions.bindings,DAILY_ACCOUNT_SYNC:'0'}},mockOptions]});
      assert.equal((await rpc()).status,403);
      await worker.setOptions(options); db=await worker.getD1Database('DB'); bucket=await worker.getR2Bucket('BUCKET');
    }
    {
      const calls = await Promise.all([browserState(),state()]); assert.ok(calls.every(s=>['pending','up_to_date'].includes(s.status)));
      const result = await settle(); assert.equal(result.status,'up_to_date'); assert.equal(result.asOf,target);
      const snapshotId=await db.prepare("SELECT value FROM app_state WHERE key='active_snapshot'").first<string>('value');
      const readView=(query:string)=>worker.dispatchFetch('https://private.test/api/v1/data?'+query,{headers:{'oai-authenticated-user-id':owner,cookie:'__Host-fomo_access='+browserToken}});
      for(const view of ['overview','positions','options','cash']) {
        const r=await readView('view='+view+'&snapshot='+snapshotId);assert.equal(r.status,200);
        const body=await r.json() as any;assert.equal(body.snapshotId,snapshotId);assert.equal(body.asOf,target);
      }
      assert.equal((await readView('view=overview&snapshot=old')).status,409);
      assert.equal((await readView('view=unknown&snapshot='+snapshotId)).status,400);
      assert.equal((await readView('view=cash&page=0&snapshot='+snapshotId)).status,400);
      assert.equal((await readView('view=detail&conid=1&snapshot='+snapshotId)).status,404);

      assert.equal((await db.prepare('SELECT COUNT(*) n FROM sync_jobs').first())!.n,1);
      assert.equal((await db.prepare('SELECT COUNT(*) n FROM jobs').first())!.n,1);
      assert.equal(await requests(),1);
      assert.equal((await bucket.get('source-original'))!.size,sourceText.length);
      const check = await db.prepare("SELECT value FROM app_state WHERE key='daily_account_sync_check'").first(); assert.ok(check);
      await worker.setOptions(options); db=await worker.getD1Database('DB'); bucket=await worker.getR2Bucket('BUCKET');
      assert.equal((await state()).status,'up_to_date'); assert.equal(await requests(),1);
      assert.equal((await browserState()).status,'up_to_date'); assert.equal(await requests(),1);
      assert.equal((await browserState()).status,'up_to_date'); assert.equal(await requests(),1);
      await db.prepare('UPDATE access_sessions SET last_active_at=?').bind(Date.now()-900001).run();
      assert.equal((await browser()).status,423);assert.equal(await requests(),1);
      await db.prepare('UPDATE access_sessions SET last_active_at=?').bind(Date.now()).run();
      const safe = await state('fomo_daily_sync_status'); assert.ok(!('nav' in safe)); assert.ok(!('positions' in safe));
      const service = (path: string, credential=serviceToken, headers={}, method='GET') => worker.dispatchFetch('https://private.test/api/v1/'+path,{method,headers:{'X-Fomo-Service-Token':credential,...headers}});
      assert.equal((await service('daily/service/status','')).status,403);
      assert.equal((await service('daily/service/status','b'.repeat(64))).status,403);
      assert.equal((await service('daily/service/status',serviceToken,{Origin:'https://private.test'})).status,403);
      const safeService=await service('daily/service/status');assert.equal(safeService.status,200);const safeBody=await safeService.json() as any;assert.equal(safeBody.status,'up_to_date');assert.ok(!('nav' in safeBody));
      assert.equal((await service('data')).status,403);
      assert.equal((await service('daily/service/run?from=20200101',serviceToken,{},'POST')).status,400);
      const runService=await service('daily/service/run',serviceToken,{},'POST');assert.equal(runService.status,200);assert.equal((await runService.json() as any).status,'up_to_date');assert.equal(await requests(),1);

    }
    async function reset() {
      await db.prepare("UPDATE app_state SET value='original' WHERE key='active_snapshot'").run();
      await db.prepare("DELETE FROM app_state WHERE key IN ('daily_account_sync','daily_account_sync_check','flex_request_after')").run();
    }
    async function expireReportWait(jobId: string) {
      const expired = new Date(Date.now() - 6 * 60 * 1000).toISOString();
      await db.batch([
        db.prepare('UPDATE sync_jobs SET updated_at=?,next_attempt_at=0,lease_until=0 WHERE id=?').bind(expired, jobId),
        db.prepare('UPDATE jobs SET updated_at=? WHERE id=(SELECT import_job_id FROM sync_jobs WHERE id=?)').bind(expired, jobId),
        db.prepare("DELETE FROM app_state WHERE key='flex_request_after'"),
      ]);
    }
    {
      await reset(); await setMode('token_error'); const count=await requests();
      const result=await browserState(); assert.equal(result.status,'needs_attention'); assert.equal(result.errorCode,'IBKR_1012'); assert.equal(result.asOf,before);
      await expireReportWait(result.jobId);
      assert.equal((await state()).status,'needs_attention'); assert.equal(await requests(),count+1);
      assert.equal((await db.prepare("SELECT value FROM app_state WHERE key='active_snapshot'").first())!.value,'original');
    }
    {
      await reset(); await setMode('waiting'); const result=await state(); assert.equal(result.status,'pending');
      const jobId=result.jobId, count=await requests();
      await worker.setOptions(options); db=await worker.getD1Database('DB'); bucket=await worker.getR2Bucket('BUCKET');
      assert.equal((await state()).jobId,jobId); assert.equal(await requests(),count);
      await setMode('report'); await db.prepare("DELETE FROM app_state WHERE key='flex_request_after'").run(); await db.prepare('UPDATE sync_jobs SET next_attempt_at=0,lease_until=0 WHERE id=?').bind(jobId).run();
      assert.equal((await settle()).status,'up_to_date'); assert.equal(await requests(),count+1);
    }
    {
      await reset(); await setMode('broken'); const count=await requests();
      const result=await settle(); assert.equal(result.status,'quarantined'); assert.equal(result.asOf,before);
      await expireReportWait(result.jobId);
      assert.equal((await state()).status,'quarantined'); assert.equal(await requests(),count+1);
      assert.equal((await db.prepare("SELECT value FROM app_state WHERE key='active_snapshot'").first())!.value,'original');
    }
    {
      await reset(); await setMode('report');
      const latest=await db.prepare('SELECT id FROM snapshots WHERE as_of=? ORDER BY created_at DESC LIMIT 1').bind(target).first();
      await db.prepare("UPDATE app_state SET value=? WHERE key='active_snapshot'").bind(latest!.id).run();
      const count=await requests();
      assert.equal((await state()).status,'up_to_date'); assert.equal(await requests(),count);
      let result=await state('fomo_sync_account_daily',{verifyConnection:true});
      for(let i=0;i<15&&result.status==='pending';i++)result=await state();
      assert.equal(result.status,'up_to_date'); assert.equal(await requests(),count+1);
      assert.equal((await state('fomo_sync_account_daily',{verifyConnection:true})).status,'up_to_date');
      assert.equal(await requests(),count+1);
    }

    // A manually imported job can be resumed by the same status endpoint used
    // by page polling after its creating request or worker has disappeared.
    await db.prepare("INSERT INTO jobs(id,idempotency_key,status,stage,source_hashes,created_at,updated_at) VALUES('manual-recovery','manual-recovery','queued','',?,'now','now')").bind(JSON.stringify([source.hash])).run();
    for(let i=0;i<30;i++) {
      assert.equal((await importStatus()).status,200);
      if(await db.prepare("SELECT status FROM jobs WHERE id='manual-recovery'").first('status')==='published') break;
    }
    assert.equal(await db.prepare("SELECT status FROM jobs WHERE id='manual-recovery'").first('status'),'published');

    await t.test('a later login imports a newly available report once after a short report and cooldown', async () => {
      await reset(); await setMode('early');
      const count = await requests();
      const early = await settle();
      assert.equal(early.status, 'pending'); assert.equal(early.errorCode, 'REPORT_NOT_YET_AVAILABLE');
      assert.equal(early.asOf, before); assert.ok(early.retryAfterSeconds > 0 && early.retryAfterSeconds <= 300);
      assert.equal(await requests(), count + 1);
      const jobsBefore = await db.prepare('SELECT COUNT(*) n FROM sync_jobs').first<number>('n');
      await worker.setOptions(options); db = await worker.getD1Database('DB'); bucket = await worker.getR2Bucket('BUCKET');
      await setMode('report');
      assert.equal((await browserState()).jobId, early.jobId);
      assert.equal((await state('fomo_daily_sync_status')).errorCode, 'REPORT_NOT_YET_AVAILABLE');
      assert.equal(await requests(), count + 1);

      await expireReportWait(early.jobId);
      const calls = await Promise.all([browserState(), browserState(), state()]);
      assert.ok(calls.every(result => ['pending', 'up_to_date'].includes(result.status)));
      const latest = await settle();
      assert.equal(latest.status, 'up_to_date'); assert.equal(latest.asOf, target);
      assert.notEqual(latest.jobId, early.jobId);
      assert.equal(await requests(), count + 2);
      assert.equal(await db.prepare('SELECT COUNT(*) n FROM sync_jobs').first<number>('n'), jobsBefore! + 1);
      assert.equal((await browserState()).status, 'up_to_date'); assert.equal(await requests(), count + 2);
      assert.ok(await bucket.get('source-original'));

      // An explicit rollback must not be mistaken for an incomplete broker report.
      await db.prepare("UPDATE app_state SET value='original' WHERE key='active_snapshot'").run();
      await expireReportWait(latest.jobId);
      const rolledBack = await browserState();
      assert.equal(rolledBack.status, 'needs_attention'); assert.equal(rolledBack.errorCode, 'ACTIVE_SNAPSHOT_BEHIND');
      assert.equal(await requests(), count + 2);
    });

    for (const mode of ['unavailable', 'waiting']) {
      await t.test(`${mode} reports resume after bounded upstream retries without reviving the stopped job`, async () => {
        await reset(); await setMode(mode);
        const count = await requests(), first = await browserState();
        assert.equal(first.status, 'pending'); assert.equal(first.errorCode, 'REPORT_NOT_YET_AVAILABLE');
        assert.ok(first.retryAfterSeconds >= 299);
        assert.equal((await browserState()).jobId, first.jobId); assert.equal(await requests(), count + 1);
        await db.prepare('UPDATE sync_jobs SET attempts=9,next_attempt_at=0 WHERE id=?').bind(first.jobId).run();
        await db.prepare("DELETE FROM app_state WHERE key='flex_request_after'").run();
        const stopped = await browserState();
        assert.equal(await db.prepare('SELECT status FROM sync_jobs WHERE id=?').bind(first.jobId).first('status'), 'needs_attention');
        assert.equal(stopped.status, 'pending'); assert.equal(stopped.errorCode, 'REPORT_NOT_YET_AVAILABLE');
        assert.equal(await requests(), count + 2);
        assert.equal((await browserState()).jobId, first.jobId); assert.equal(await requests(), count + 2);
        assert.equal(await db.prepare("SELECT value FROM app_state WHERE key='active_snapshot'").first('value'), 'original');

        await setMode('report'); await expireReportWait(first.jobId);
        await Promise.all([browserState(), state()]);
        const latest = await settle();
        assert.equal(latest.status, 'up_to_date'); assert.equal(latest.asOf, target);
        assert.notEqual(latest.jobId, first.jobId); assert.equal(await requests(), count + 3);
        assert.equal(await db.prepare('SELECT status FROM sync_jobs WHERE id=?').bind(first.jobId).first('status'), 'needs_attention');
      });
    }

    await t.test('disconnecting cancels a waiting daily report and no automatic check restarts it', async () => {
      await reset(); await setMode('waiting');
      const first = await browserState(), count = await requests();
      const disconnected = await worker.dispatchFetch('https://private.test/api/v1/connection/disconnect', {
        method: 'POST', headers: {'oai-authenticated-user-id': owner, cookie: '__Host-fomo_access=' + browserToken,
          Origin: 'https://private.test', 'X-Fomo-Request': '1', 'X-Fomo-CSRF': digest('csrf:' + browserToken)},
      });
      assert.equal(disconnected.status, 200);
      await expireReportWait(first.jobId);
      assert.equal((await browserState()).status, 'needs_attention');
      assert.equal(await requests(), count);
      assert.equal(await db.prepare('SELECT status FROM sync_jobs WHERE id=?').bind(first.jobId).first('status'), 'cancelled');
      await db.prepare("INSERT INTO app_state VALUES('flex_connection',?)").bind(JSON.stringify(connection)).run();
      assert.equal((await browserState()).status, 'needs_attention'); assert.equal(await requests(), count);
    });

  }
});
