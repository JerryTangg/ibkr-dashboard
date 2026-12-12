import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {createHash} from 'node:crypto';
import {cashXml} from './fixtures/ledger';

test('page views survive cold reads, bind snapshot versions, page cash and preserve legacy export', async () => {
  const built=await build({stdin:{contents:`import {createViews,pageView,performanceView} from './backend/src/ledger-views';import {bindings,currentHeader} from './backend/src/store';export default {async fetch(r){const u=new URL(r.url);const h=await currentHeader();if(u.pathname==='/build'){const {snapshot,statements}=await r.json();const v=await createViews(h.id,snapshot,statements);await bindings().db.prepare('UPDATE snapshots SET view_key=?,view_hash=?,period_start=? WHERE id=?').bind(v.ref.key,v.ref.hash,snapshot.period[0],h.id).run();return Response.json(v.manifest);}if(u.pathname==='/performance')return Response.json(await performanceView(h));return Response.json(await pageView(h,u.searchParams));}}`,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node',external:['cloudflare:workers']});
  const options={modules:true as const,script:built.outputFiles[0].text,compatibilityDate:'2026-05-15',d1Databases:['DB'],r2Buckets:['BUCKET']};
  const mf=new Miniflare(options);
  try {
    const db=await mf.getD1Database('DB');let bucket=await mf.getR2Bucket('BUCKET');
    for(const file of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort()) {
      const sql=await readFile('drizzle/'+file,'utf8'); await db.batch(sql.split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));
    }
    const {parseSource,replay}=await import('../backend/src/accounting');
    const source=await parseSource(new TextEncoder().encode(cashXml()),'synthetic.xml');
    const snapshot=replay([source]);
    snapshot.cashEvents=Array.from({length:47},(_,i)=>({date:'20261102',settleDate:'20261103',transactionID:String(i),currency:i%2?'USD':'HKD',type:i%2?'Dividends':'Other Fees',amount:String(i)}));
    snapshot.trades=[{conid:'1',tradeID:'t',assetCategory:'STK',currency:'USD',quantity:'1',proceeds:'-1',ibCommission:'0'}];
    for(const id of ['a','b']) await db.prepare('INSERT INTO snapshots(id,object_key,as_of,version,created_at,source_hashes) VALUES(?,?,?,?,?,?)').bind(id,id+'.json','20261102','old','now','[]').run();
    await db.prepare("INSERT INTO app_state VALUES('active_snapshot','a')").run();
    await bucket.put('a.json',JSON.stringify(snapshot));
    const independent=await mf.dispatchFetch('https://test/?view=positions');
    assert.equal(independent.status,200,'positions remain readable while historical raw files are unavailable');
    const coreRef=await db.prepare("SELECT view_key FROM snapshots WHERE id='a'").first<string>('view_key');
    assert.equal((await (await bucket.get(coreRef!))!.json() as any).contextReady,false);
    const unavailable=await mf.dispatchFetch('https://test/?view=overview');
    assert.equal(unavailable.status,500,'source I/O failures remain retryable');
    assert.equal(await db.prepare("SELECT view_key FROM snapshots WHERE id='a'").first('view_key'),coreRef);

    await bucket.put('source.xml',cashXml());
    await db.prepare('INSERT INTO sources VALUES(?,?,?,?,?)').bind(source.hash,source.name,source.size,'source.xml','now').run();
    const legacyView=await mf.dispatchFetch('https://test/?view=overview');
    assert.equal(legacyView.status,200);
    const completeRef=await db.prepare("SELECT view_key FROM snapshots WHERE id='a'").first<string>('view_key');
    assert.equal((await (await bucket.get(completeRef!))!.json() as any).contextReady,true);
    assert.equal((await legacyView.json() as any).performance.periodProfit,'0');

    const oldManifest=await (await bucket.get(completeRef!))!.json() as any;
    oldManifest.version=1;delete oldManifest.contextReady;
    const oldText=JSON.stringify(oldManifest), oldHash=createHash('sha256').update(oldText).digest('hex');
    await bucket.put('view-v1.json',oldText);
    await db.prepare("UPDATE snapshots SET view_key='view-v1.json',view_hash=? WHERE id='a'").bind(oldHash).run();
    assert.equal((await mf.dispatchFetch('https://test/?view=overview')).status,200);
    const upgraded=await db.prepare("SELECT view_key FROM snapshots WHERE id='a'").first<string>('view_key');
    assert.equal((await (await bucket.get(upgraded!))!.json() as any).version,3);
    await bucket.put('b.json',JSON.stringify(snapshot));
    await db.prepare("UPDATE app_state SET value='b' WHERE key='active_snapshot'").run();
    const concurrent=await Promise.all(['positions','overview'].map(view=>mf.dispatchFetch('https://test/?view='+view)));
    assert.ok(concurrent.every(response=>response.status===200));
    const winner=await db.prepare("SELECT view_key FROM snapshots WHERE id='b'").first<string>('view_key');
    assert.equal((await (await bucket.get(winner!))!.json() as any).contextReady,true,'a concurrent core writer cannot replace complete context');
    await db.prepare("UPDATE app_state SET value='a' WHERE key='active_snapshot'").run();

    assert.ok(await db.prepare("SELECT view_key FROM snapshots WHERE id='a'").first('view_key'));
    const manifest=await (await mf.dispatchFetch('https://test/build',{method:'POST',body:JSON.stringify({snapshot,statements:source.statements})})).json() as any;
    // Existing derived views function even when complete snapshots and XML are absent.
    await bucket.delete('a.json');
    const page=async(query:string)=>{const r=await mf.dispatchFetch('https://test/?'+query);assert.equal(r.status,200);return r.json() as Promise<any>;};
    const overview=await page('view=overview');assert.equal(overview.latest.nav,snapshot.days[0].nav);
    assert.equal('days' in overview,false);assert.equal('trades' in overview,false);
    const cash=await page('view=cash&page=2&currency=HKD');assert.equal(cash.total,24);assert.equal(cash.rows.length,4);assert.equal(cash.rows[0].transactionID,'6');
    const all=await page('view=cash&page=3');assert.equal(all.rows.length,7);assert.equal(all.rows.at(-1).transactionID,'0');
    const detail=await page('view=detail&conid=1');assert.equal(detail.trades.length,1);assert.equal(detail.option,null);
    const perf=await (await mf.dispatchFetch('https://test/performance')).json() as any;assert.equal(perf.opening,'100');
    await mf.setOptions(options);bucket=await mf.getR2Bucket('BUCKET');
    assert.deepEqual(await page('view=overview'),overview);
    const beforeOptions=await page('view=options');
    await mf.setOptions({...options,bindings:{OPTION_CASH_EQUIVALENTS:'SYNTH'}});bucket=await mf.getR2Bucket('BUCKET');
    const afterOptions=await page('view=options');
    assert.notEqual(afterOptions.configurationKey,beforeOptions.configurationKey);
    assert.equal(afterOptions.optionsSummary.cash.equivalents.length,1);
    const ref=manifest.positions;
    await bucket.put(ref.key,'damaged');
    const failed=await mf.dispatchFetch('https://test/?view=positions');assert.equal(failed.status,500);
  } finally {await mf.dispose();}
});
