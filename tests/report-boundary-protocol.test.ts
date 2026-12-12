import test from 'node:test';
import assert from 'node:assert/strict';
import Decimal from 'decimal.js';
import {createLedgerFixture} from './fixtures/ledger-worker';
import {weekendStatements} from './fixtures/performance';
import {cashXml} from './fixtures/ledger';
import {readReportXml,reportMetadata,REPORT_VIEW_VERSION} from '../backend/src/reports';

test('chart snapshot is verified by the real read-only match route and does not contaminate the independent report',async()=>{
  const f=await createLedgerFixture();
  try {
    const statements=weekendStatements(),wrap=(items:string[])=>'<FlexQueryResponse><FlexStatements>'+items.join('')+'</FlexStatements></FlexQueryResponse>';
    const initial=await f.importXml(wrap(statements));assert.equal(initial.status,'published');
    const chart=await f.json<any>(`performance?period=1m&method=mwr&snapshot=${initial.snapshot_id}`),range=chart.reportRanges.return;
    const source=wrap(statements.slice(1)),hash=f.sha(source),id=crypto.randomUUID(),view=await readReportXml(source,range);
    await f.bucket.put('sources/'+hash+'.xml',source);
    await f.bucket.put(`reports/v${REPORT_VIEW_VERSION}/${id}.overview.json`,JSON.stringify(reportMetadata(view)));
    await f.db.prepare("INSERT INTO app_state VALUES('flex_connection',?)").bind(JSON.stringify({enabled:true,epoch:'synthetic',queryId:'12345',encrypted:{iv:[],ciphertext:[]}})).run();
    await f.db.prepare('INSERT INTO app_state VALUES(?,?)').bind('reports:job:'+id,JSON.stringify({...range,id,status:'ready',stage:'Synthetic complete',epoch:'synthetic',queryId:'12345',accountHash:f.sha('SYNTH'),contentHash:hash,createdAt:'2026-12-11T00:00:00Z',updatedAt:'2026-12-11T00:00:00Z',reference:null,attempts:0,nextAt:0,lease:0,error:null})).run();
    const state=async()=>JSON.stringify((await f.db.prepare('SELECT * FROM app_state ORDER BY key').all()).results),before=await state();
    const matched=await f.json<any>('reports/match?'+new URLSearchParams({...range,job:id,snapshot:initial.snapshot_id}));
    assert.equal(new Decimal(matched.match.report.overview.mwr).toFixed(6),'9.954751');assert.equal(matched.match.report.overview.mwr,chart.points.at(-1).account);
    assert.equal(matched.match.report.overview.openingDate,'20260102');assert.equal(await state(),before);
    const independent=await f.json<any>('reports/'+id);assert.equal(new Decimal(independent.report.overview.mwr).toFixed(6),'9.672387');assert.equal(independent.report.overview.openingBasis,'previous-calendar-day');
    const updated=await f.importXml(cashXml('20260205').replaceAll('="100"','="230"'));assert.equal(updated.status,'published');
    assert.equal((await f.call('reports/match?'+new URLSearchParams({...range,snapshot:initial.snapshot_id}))).status,409);
  } finally {await f.mf.dispose();}
});

type Fixture = Awaited<ReturnType<typeof createLedgerFixture>>;
const firstRange = {from:'20261102', to:'20261102'};
async function installReading(f:Fixture, source:string, createdAt:string, version:number=REPORT_VIEW_VERSION) {
  const hash=f.sha(source), id=crypto.randomUUID();
  const report=reportMetadata(await readReportXml(source, firstRange));
  await f.bucket.put('sources/'+hash+'.xml',source);
  await f.bucket.put(`reports/v${version}/${id}.overview.json`,JSON.stringify({...report,version}));
  await f.db.prepare('INSERT OR IGNORE INTO app_state VALUES(?,?)').bind('flex_connection',
    JSON.stringify({enabled:true,epoch:'synthetic',queryId:'12345',encrypted:{iv:[],ciphertext:[]}})).run();
  await f.db.prepare('INSERT INTO app_state VALUES(?,?)').bind('reports:job:'+id,JSON.stringify({...firstRange,id,
    status:'ready',stage:'Synthetic complete',epoch:'synthetic',queryId:'12345',contentHash:hash,createdAt,updatedAt:createdAt,
    reference:null,attempts:0,nextAt:0,lease:0,error:null})).run();
  return id;
}

test('first report day cannot match another opening, even if the closing NAV, flows and daily TWR all match',async()=>{
  const f=await createLedgerFixture();
  try {
    const a=await f.importXml(cashXml());
    const id=await installReading(f,cashXml().replace('startingValue="100"','startingValue="200"'),'2026-11-03T00:00:00Z');
    const path='reports/match?'+new URLSearchParams({...firstRange,snapshot:String(a.snapshot_id)});
    const chart=await f.json<any>('performance?period=all&method=mwr&snapshot='+a.snapshot_id);
    assert.equal(chart.points.at(-1).account,'0');
    for(const query of [path,path+'&job='+id]){
      const res=await f.call(query);
      assert.equal(res.status,422);
      assert.equal((await res.json() as any).error,'REPORT_SOURCE_MISMATCH');
    }
    assert.equal((await f.json<any>('reports/'+id)).report.overview.mwr,'-50');
  } finally {await f.mf.dispose();}
});

test('lookup can fall back past a partial report without changing the identity of an explicit job',async()=>{
  const f=await createLedgerFixture();
  try {
    const a=await f.importXml(cashXml());
    const older=await installReading(f,cashXml(),'2026-11-03T00:00:00Z',5);
    const partial=await installReading(f,cashXml().replace(' interestAccruals="0"',''),'2026-11-04T00:00:00Z');
    const path='reports/match?'+new URLSearchParams({...firstRange,snapshot:String(a.snapshot_id)});
    const before=async()=>JSON.stringify([(await f.bucket.list()).objects.map(o=>[o.key,o.etag]),(await f.db.prepare('SELECT * FROM app_state ORDER BY key').all()).results]);
    const state=await before();
    const lookup=await f.json<any>(path);
    assert.equal(lookup.match.job.id,older);
    assert.equal(lookup.match.report.overview.mwr,'0');
    assert.equal(lookup.match.report.version,REPORT_VIEW_VERSION);
    const target=await f.json<any>(path+'&job='+partial);
    assert.equal(target.match.job.id,partial);
    assert.equal(target.match.report.overview.issueCode,'REPORT_EVIDENCE_UNAVAILABLE');
    assert.equal(target.match.report.overview.mwr,null);
    assert.equal(await before(),state);
    assert.equal((await f.json<any>('reports/'+partial+'/rows?section=summary')).available,true);
    assert.equal((await f.json<any>('reports/'+older)).report.version,REPORT_VIEW_VERSION);
    assert.ok(await f.bucket.head(`reports/v${REPORT_VIEW_VERSION}/${older}.json`));
    assert.ok(await f.bucket.head(`reports/v5/${older}.overview.json`));
  } finally {await f.mf.dispose();}
});

test('read-only matching uses an existing projection or verified XML, never an inferred opening',async()=>{
  const f=await createLedgerFixture();
  try {
    const a=await f.importXml(cashXml());
    const id=await installReading(f,cashXml().replace('twr="0"','twr="0.00"'),'2026-11-03T00:00:00Z');
    const path='reports/match?'+new URLSearchParams({...firstRange,snapshot:String(a.snapshot_id),job:id});
    await f.bucket.delete('sources/'+f.sha(cashXml())+'.xml');
    assert.equal((await f.json<any>(path)).match.report.overview.mwr,'0');
    await f.db.prepare('UPDATE snapshots SET view_key=NULL, view_hash=NULL WHERE id=?').bind(a.snapshot_id).run();
    const unavailable=await f.call(path);
    assert.equal(unavailable.status,422);
    assert.equal((await unavailable.json() as any).error,'SNAPSHOT_OPENING_UNAVAILABLE');
    await f.bucket.put('sources/'+f.sha(cashXml())+'.xml',cashXml());
    assert.equal((await f.json<any>(path)).match.report.overview.mwr,'0');
    assert.equal(await f.db.prepare('SELECT view_key FROM snapshots WHERE id=?').bind(a.snapshot_id).first('view_key'),null);
  } finally {await f.mf.dispose();}
});
