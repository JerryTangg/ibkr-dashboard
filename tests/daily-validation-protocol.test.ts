import test from 'node:test';
import assert from 'node:assert/strict';
import {createLedgerFixture} from './fixtures/ledger-worker';
import {cashXml} from './fixtures/ledger';

test('invalid daily evidence cannot publish or change the active snapshot through the real import route', async () => {
  const f = await createLedgerFixture();
  try {
    const first = await f.importXml(cashXml()); assert.equal(first.status, 'published');
    const original = cashXml().match(/<CashReportCurrency [^>]+\/>/)![0], conflict = original.replaceAll('="100"', '="980"');
    for (const pair of [original + conflict, conflict + original]) {
      const job = await f.importXml(cashXml().replace(original, pair));
      assert.equal(job.status, 'quarantined'); assert.equal(job.error_code, 'DAILY_ROW_CONFLICT');
      assert.equal(await f.active(), first.snapshot_id);
    }
    for (const [xml, code] of [[cashXml('20261301'), 'INVALID_DAILY_DATE'], [cashXml().replace('twr="0"', 'twr="-101"'), 'UNSUPPORTED_DAILY_TWR']]) {
      const job = await f.importXml(xml); assert.equal(job.error_code, code); assert.equal(await f.active(), first.snapshot_id);
    }
    assert.equal((await f.db.prepare('SELECT count(*) n FROM snapshots').first())!.n, 1);
  } finally {await f.mf.dispose();}
});

test('a verified legacy parser archive and v2 view can be followed by a strict new import without reusing old parsing evidence', async () => {
  const f=await createLedgerFixture();
  try {
    const a=await f.importXml(cashXml());assert.equal(a.status,'published');
    const head=(await f.db.prepare('SELECT * FROM snapshots WHERE id=?').bind(a.snapshot_id).first())!;
    const source=await(await f.bucket.get(head.archive_key as string))!.json() as any;
    const views=await(await f.bucket.get(head.view_key as string))!.json() as any;
    source.parser='daily-1';views.version=2;
    const sourceText=JSON.stringify(source),viewText=JSON.stringify(views);
    await f.bucket.put('legacy-source',sourceText);await f.bucket.put('legacy-views',viewText);
    await f.db.prepare('UPDATE snapshots SET archive_key=?,archive_hash=?,view_key=?,view_hash=? WHERE id=?').bind('legacy-source',f.sha(sourceText),'legacy-views',f.sha(viewText),a.snapshot_id).run();
    const b=await f.importXml(cashXml('20261103'));assert.equal(b.status,'published');assert.equal(await f.active(),b.snapshot_id);
  } finally {await f.mf.dispose();}
});

const fxXml=(date:string,rate='0.125')=>cashXml().replace('<ConversionRates/>',
  `<ConversionRates><ConversionRate fromCurrency="HKD" toCurrency="USD" rate="${rate}" ${date?'reportDate="'+date+'"':''}/></ConversionRates>`);

test('cached daily-2 FX rows with either date spelling accept an equivalent overlap and reject true differences', async()=>{
  for (const first of ['', '20261102']) {
    const f=await createLedgerFixture();
    try {
      const a=await f.importXml(fxXml(first));
      assert.equal(a.status,'published');
      await f.bucket.delete('sources/'+f.sha(fxXml(first))+'.xml');
      const b=await f.importXml(fxXml(first?'':'20261102'));
      assert.equal(b.status,'published');
      assert.equal(await f.active(),b.snapshot_id);
      for(const text of [fxXml('20261030'),fxXml('20261102','0.126')]){
        const bad=await f.importXml(text);
        assert.equal(bad.error_code,'OVERLAP_CONFLICT');
        assert.equal(await f.active(),b.snapshot_id);
      }
    } finally {await f.mf.dispose();}
  }
});

// Reproduce the daily-1 fixture independently. The old writer omitted the
// optional FX date; all other keys are already in canonical order on disk.
async function legacyFixture(f:Awaited<ReturnType<typeof createLedgerFixture>>) {
  const xml=fxXml('20261102'), first=await f.importXml(xml);
  assert.equal(first.status,'published');
  const head=(await f.db.prepare('SELECT * FROM snapshots WHERE id=?').bind(first.snapshot_id).first())!;
  const manifest=await (await f.bucket.get(String(head.archive_key)))!.json() as any;
  const month=await (await f.bucket.get(manifest.months[0].ref.key))!.json() as any[];
  delete month[0].statement.node.ConversionRates.ConversionRate[0].reportDate;
  month[0].digest=f.sha(JSON.stringify(month[0].statement.node));
  const monthText=JSON.stringify(month), monthHash=f.sha(monthText);
  const monthPath='ledger/months/v1/'+monthHash+'.json';
  await f.bucket.put(monthPath,monthText);
  manifest.months[0].ref={hash:monthHash,key:monthPath};
  manifest.parser='daily-1';
  const text=JSON.stringify(manifest), hash=f.sha(text), key='ledger/manifests/v1/'+hash+'.json';
  await f.bucket.put(key,text);
  await f.db.prepare('UPDATE snapshots SET archive_hash=?,archive_key=? WHERE id=?').bind(hash,key,first.snapshot_id).run();
  await f.db.prepare("DELETE FROM app_state WHERE key LIKE 'ledger:source:daily-2:%'").run();
  await f.bucket.delete(String(head.archive_key));
  return {key,monthPath,xml,first};
}

test('daily-1 migration proves the prior digest even without a readable root, and keeps XML and digest failures isolated', async()=>{
  for(const fault of ['missing root','damaged root','missing month','missing XML','wrong digest']) {
    const f=await createLedgerFixture();
    try {
      const {key,monthPath,xml,first}=await legacyFixture(f);
      if(fault==='missing month') await f.bucket.delete(monthPath);
      else if(fault==='damaged root') await f.bucket.put(key,'damaged');
      else await f.bucket.delete(key);
      if(fault==='missing XML') await f.bucket.delete('sources/'+f.sha(xml)+'.xml');
      if(fault==='wrong digest') await f.db.prepare('UPDATE snapshots SET archive_hash=? WHERE id=?').bind('f'.repeat(64),first.snapshot_id).run();
      const result=await f.importXml(cashXml('20261103'));
      if(fault==='missing XML'||fault==='wrong digest') {
        assert.equal(result.error_code,fault==='missing XML'?'MISSING_SOURCE':'ARCHIVE_REBUILD',fault);
        assert.equal(await f.active(),first.snapshot_id);
      } else {
        assert.equal(result.status,'published',fault+' '+result.error_code);
        const next=await f.db.prepare('SELECT archive_key FROM snapshots WHERE id=?').bind(result.snapshot_id).first<string>('archive_key');
        const manifest=await (await f.bucket.get(next!))!.json() as any;
        assert.equal(manifest.parser,'daily-2');
        assert.equal(manifest.sources.length,2);
        const entries=await (await f.bucket.get(manifest.months[0].ref.key))!.json() as any[];
        assert.equal(entries[0].statement.node.ConversionRates.ConversionRate[0].reportDate,'20261102');
      }
    } finally {await f.mf.dispose();}
  }
});

test('a daily-2 recovery never publishes against an incomplete or contradictory saved commitment', async()=>{
  const f=await createLedgerFixture();
  try {
    const first=await f.importXml(cashXml());
    const key=await f.db.prepare('SELECT archive_key FROM snapshots WHERE id=?').bind(first.snapshot_id).first<string>('archive_key');
    await f.bucket.delete(key!);
    for (const hash of [null,'0'.repeat(64)]) {
      await f.db.prepare('UPDATE snapshots SET archive_hash=? WHERE id=?').bind(hash,first.snapshot_id).run();
      const result=await f.importXml(cashXml('20261103'));
      assert.equal(result.error_code,'ARCHIVE_REBUILD');
      assert.equal(await f.active(),first.snapshot_id);
    }
  } finally {await f.mf.dispose();}
});
