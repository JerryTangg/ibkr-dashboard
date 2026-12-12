import test from 'node:test';
import assert from 'node:assert/strict';
import {createLedgerFixture} from './fixtures/ledger-worker';

test('report creation is atomic across failure and recovers only unambiguous legacy orphans', async () => {
  const f = await createLedgerFixture();
  try {
    const connection = {enabled: true, epoch: 'synthetic', queryId: '12345', encrypted: {iv: [], ciphertext: []}};
    await f.db.prepare("INSERT INTO app_state VALUES('flex_connection',?)").bind(JSON.stringify(connection)).run();
    const range = {from: '20261102', to: '20261102'}, requestKey = 'synthetic-create';
    const call = (body = range, key = requestKey) => f.call('reports', 'POST', body, {...f.headers, 'Idempotency-Key': key});
    await f.db.prepare("CREATE TRIGGER interrupt_report BEFORE INSERT ON app_state WHEN NEW.key GLOB 'reports:job:*' BEGIN SELECT RAISE(ABORT,'synthetic crash'); END").run();
    assert.equal((await call()).status, 503);
    assert.equal((await f.db.prepare("SELECT count(*) n FROM app_state WHERE key GLOB 'reports:*'").first())!.n, 0);
    await f.db.prepare('DROP TRIGGER interrupt_report').run();
    const created = await (await call()).json() as any;
    const repeated = await (await call()).json() as any; assert.equal(repeated.id, created.id);
    assert.equal((await call({...range, refresh: true} as any)).status, 422);
    const orphan = {...created, id: crypto.randomUUID(), epoch: 'synthetic', queryId: '12345', status: 'waiting', reference: '12345', nextAt: Date.now() + 600000, lease: 0, from: '20261103', to: '20261103'};
    const pointer = 'reports:range:' + f.sha('synthetic:20261103:20261103');
    await f.db.prepare('INSERT INTO app_state VALUES(?,?)').bind('reports:job:' + orphan.id, JSON.stringify(orphan)).run();
    await f.call('reports/' + orphan.id);
    assert.equal(await f.db.prepare('SELECT value FROM app_state WHERE key=?').bind(pointer).first('value'), orphan.id);
    await f.db.prepare('UPDATE app_state SET value=? WHERE key=?').bind('other-winner', pointer).run();
    await f.call('reports/' + orphan.id);
    const ended = JSON.parse((await f.db.prepare('SELECT value FROM app_state WHERE key=?').bind('reports:job:' + orphan.id).first<string>('value'))!);
    assert.equal(ended.status, 'failed'); assert.match(ended.error, /归属|取代/);
    assert.equal(await f.active(), null);
  } finally {await f.mf.dispose();}
});

test('an ambiguous legacy range cannot be claimed by reading either job first',async()=>{
  const f=await createLedgerFixture();
  try {
    await f.db.prepare("INSERT INTO app_state VALUES('flex_connection',?)").bind(JSON.stringify({enabled:true,epoch:'synthetic',queryId:'12345',encrypted:{iv:[],ciphertext:[]}})).run();
    for (const [index,order] of [[0,1],[1,0]].entries()) {
      const date=index?'20261103':'20261102', ids=[crypto.randomUUID(),crypto.randomUUID()];
      const pointer='reports:range:'+f.sha('synthetic:'+date+':'+date);
      for(const [i,id] of ids.entries()) {
        const at='2026-11-04T01:00:0'+i+'Z';
        const job={id,from:date,to:date,createdAt:at,updatedAt:at,epoch:'synthetic',queryId:'12345',reference:'1234'+i,
          status:'waiting',stage:'synthetic',nextAt:Date.now()+600000,attempts:0,lease:0,error:null,contentHash:null};
        await f.db.prepare('INSERT INTO app_state VALUES(?,?)').bind('reports:job:'+id,JSON.stringify(job)).run();
      }
      if (index===1) {
        // A transaction in flight must neither be taken over nor make the
        // other pending task the implicit winner. Retry once its lease ends.
        const ownerKey='reports:job:'+ids[0];
        const lease=(millis:number)=>f.db.prepare("UPDATE app_state SET value=json_set(value,'$.lease',?) WHERE key=?").bind(millis,ownerKey).run();
        await lease(Date.now()+60000);
        const response=await f.json<{job:{status:string}}>('reports/'+ids[1]);
        assert.equal(response.job.status,'waiting');
        assert.equal(await f.db.prepare('SELECT value FROM app_state WHERE key=?').bind(pointer).first('value'),null);
        assert.equal(await f.db.prepare("SELECT json_extract(value,'$.status') AS status FROM app_state WHERE key=?").bind(ownerKey).first('status'),'waiting');
        await lease(0);
      }
      for(const i of order) {
        const {job}=await f.json<{job:{status:string;error:string}}>('reports/'+ids[i]);
        assert.equal(job.status,'failed');
        assert.match(job.error,/归属|取代/);
        assert.equal(await f.db.prepare('SELECT value FROM app_state WHERE key=?').bind(pointer).first('value'),null);
      }
    }
    assert.equal(await f.db.prepare("SELECT count(*) n FROM audit WHERE action='report_requested'").first('n'),0);
  } finally {await f.mf.dispose();}
});
