import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';

test('import publication checks the starting snapshot, connection and unique lease in D1', async () => {
  const script = await build({stdin:{contents:`import {runJob} from './backend/src/store';
    export default {async fetch(req) {await runJob(new URL(req.url).pathname.slice(1)); return new Response('done');}};`,
    resolveDir:process.cwd()}, bundle:true, write:false, format:'esm', platform:'node', external:['cloudflare:workers']});
  const mf = new Miniflare({modules:true, script:script.outputFiles[0].text, compatibilityDate:'2026-05-15',
    d1Databases:['DB'],r2Buckets:['BUCKET']});
  try {
    const db = await mf.getD1Database('DB'), bucket = await mf.getR2Bucket('BUCKET');
    for (const file of ['0000_confused_lady_deathstrike','0001_bright_nicolaos','0002_access','0003_sync_lease','0004_source_archive','0005_ledger_views','0008_snapshot_integrity']) {
      const sql = await readFile('drizzle/'+file+'.sql','utf8');
      await db.batch(sql.split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));
    }
    const xml = `<FlexQueryResponse><FlexStatements><FlexStatement accountId="SYNTH" fromDate="20261102" toDate="20261102">
      <AccountInformation currency="USD" taxLotMatchingMethod="FIFO"/><CashReport><CashReportCurrency currency="USD" levelOfDetail="Currency" startingCash="100" endingCash="100" endingSettledCash="100"/></CashReport>
      <OpenPositions/><Trades/><CashTransactions/><EquitySummaryInBase><EquitySummaryByReportDateInBase reportDate="20261102" total="100" dividendAccruals="0" interestAccruals="0"/></EquitySummaryInBase>
      <ChangeInNAV startingValue="100" endingValue="100" twr="0" depositsWithdrawals="0"/><ConversionRates/><OptionEAE/><Transfers/><CorporateActions/><FIFOPerformanceSummaryInBase/>
      </FlexStatement></FlexStatements></FlexQueryResponse>`;
    const hash = createHash('sha256').update(xml).digest('hex');
    await bucket.put(hash,xml);
    await db.prepare('INSERT INTO sources VALUES(?,?,?,?,?)').bind(hash,'fixture.xml',xml.length,hash,'now').run();
    const active = () => db.prepare("SELECT value FROM app_state WHERE key='active_snapshot'").first<string>('value');
    async function run(id:string, interrupt?:string, epoch:string|null=null) {
      await db.prepare(`INSERT INTO jobs(id,idempotency_key,status,stage,source_hashes,created_at,updated_at,connection_epoch)
        VALUES(?,?,'queued','queued',?,'now','now',?)`).bind(id,id,JSON.stringify([hash]),epoch).run();
      // Deterministically interleave a competing write after the base snapshot was read.
      if (interrupt) await db.prepare(`CREATE TRIGGER interrupt_import AFTER UPDATE OF stage ON jobs
        WHEN NEW.stage='重放 FIFO 账本并独立对账' BEGIN ${interrupt}; END`).run();
      try {assert.equal((await mf.dispatchFetch('https://test.local/'+id)).status,200);}
      finally {if (interrupt) await db.prepare('DROP TRIGGER interrupt_import').run();}
      return (await db.prepare('SELECT status,error_code,snapshot_id FROM jobs WHERE id=?').bind(id)
        .first<{status:string;error_code:string|null;snapshot_id:string|null}>())!;
    }
    const first = await run('initial');
    const later = await run('later');
    assert.equal(first.status,'published'); assert.equal(later.status,'published');
    assert.equal(await active(),later.snapshot_id);
    const rollback = await run('rollback', "UPDATE app_state SET value=(SELECT snapshot_id FROM jobs WHERE id='initial') WHERE key='active_snapshot'");
    assert.equal(rollback.status,'quarantined'); assert.equal(rollback.error_code,'SNAPSHOT_CHANGED');
    assert.equal(await active(),first.snapshot_id);

    await db.prepare("INSERT INTO app_state VALUES('flex_connection',?)").bind(JSON.stringify({epoch:'old',enabled:true})).run();
    const revoked = await run('revoked', "UPDATE app_state SET value=json_set(value,'$.epoch','new') WHERE key='flex_connection'", 'old');
    assert.equal(revoked.error_code,'CONNECTION_REVOKED');
    const expired = await run('expired', "UPDATE app_state SET value=json_set(value,'$.until',0) WHERE key='import_lease'");
    assert.equal(expired.status,'failed');
    const replaced = await run('same-job', "UPDATE app_state SET value=json_set(value,'$.claim','successor') WHERE key='import_lease'");
    assert.equal(replaced.status,'running'); assert.equal(replaced.snapshot_id,null);
    assert.equal(await db.prepare("SELECT json_extract(value,'$.claim') AS claim FROM app_state WHERE key='import_lease'").first('claim'),'successor');
    assert.equal(await active(),first.snapshot_id);
    assert.equal(await db.prepare('SELECT count(*) AS n FROM snapshots').first('n'),2);
    assert.equal(await db.prepare("SELECT count(*) AS n FROM audit WHERE action='snapshot_published'").first('n'),2);
    assert.equal((await bucket.list({prefix:'snapshots/'})).objects.length,2);
  } finally {await mf.dispose();}
});
