import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import type {Research,RevenueSegments} from '../backend/src/research/types';
import {findInstrument} from '../backend/src/watchlist/catalog';
import {syntheticTencentPages,syntheticStatementPdf} from './fixtures/statements';

test('private issuer statements and segments enforce owner/period, preserve source revisions and last success, and reject legacy data',{timeout:40000},async()=>{
  const built=await build({entryPoints:['backend/src/index.ts'],bundle:true,write:false,format:'esm',platform:'node',external:['cloudflare:workers','node:*']});
  let failure=false,upstream=0;
  let pdf=syntheticStatementPdf(syntheticTencentPages());
  const mf=new Miniflare({modules:true,script:built.outputFiles[0].text,compatibilityDate:'2026-05-15',compatibilityFlags:['nodejs_compat'],
    d1Databases:['DB'],r2Buckets:['BUCKET'],outboundService:async request=>{
      upstream++;
      if(request.url.includes('investors/results'))return new Response('<h2>騰訊公佈二零三一年第三季業績</h2><a href="https://www.tencent.com/synthetic-q3.pdf">港交所公告</a>');
      if(request.url.endsWith('/synthetic-q3.pdf'))return failure?new Response('Unavailable',{status:503}):new Response(new Blob([pdf.slice().buffer]),{headers:{'content-type':'application/pdf'}});
      return new Response('Unconfigured synthetic source',{status:503});
    }});
  const owner='synthetic-statements-owner',token='f'.repeat(64),hash=(s:string)=>createHash('sha256').update(s).digest('hex');
  const headers={'oai-authenticated-user-id':owner,cookie:'__Host-fomo_access='+token};
  const get=(path:string,extra={})=>mf.dispatchFetch('https://synthetic.test/api/v1/'+path,{headers:{...headers,...extra}});
  try {
    const db=await mf.getD1Database('DB');
    for(const name of ['0000_confused_lady_deathstrike','0001_bright_nicolaos','0002_access','0003_sync_lease','0004_source_archive','0005_ledger_views','0008_snapshot_integrity']) {
      const sql=(await readFile('drizzle/'+name+'.sql','utf8')).replaceAll('--> statement-breakpoint','');
      await db.batch(sql.split(';').map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));
    }
    await db.prepare('INSERT INTO access_config VALUES(1,?,?,?,?,?)').bind(owner,'unused','unused','Synthetic?','v').run();
    await db.prepare('INSERT INTO access_sessions VALUES(?,?,?,?,?)').bind(hash(token),owner,'v',Date.now(),Date.now()).run();
    const stock=findInstrument('HK:00700')!,now=new Date().toISOString();
    const p={id:'2031-09-30:quarterly',label:'FY2031 Q3',start:'2031-07-01',end:'2031-09-30',mode:'quarterly' as const,currency:'CNY',standard:'国际财务报告准则',values:{}};
    const research:Research={instrument:stock,periods:[p],metrics:[{id:'revenue',label:'营业收入',statement:'income'},{id:'eps',label:'稀释每股收益',statement:'income'}],directories:[],source:{title:'Synthetic',url:'https://example.test',source:'Synthetic'},checkedAt:now,stale:false,issues:[]};
    const save=(key:string,value:unknown)=>db.prepare('INSERT INTO app_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key,JSON.stringify(value)).run();
    const expire=async(prefix:string)=>{const rows=await db.prepare('SELECT key,value FROM app_state WHERE key LIKE ?').bind(prefix+'%').all<{key:string;value:string}>();
      for(const row of rows.results){if(row.key.includes(':revision:'))continue;const value=JSON.parse(row.value);value.attemptedAt=new Date(Date.now()-864000000).toISOString();await save(row.key,value);}};
    await save('research:v6:'+stock.id,research);
    const path='research/HK%3A00700/segments?period='+encodeURIComponent(p.id);
    assert.equal((await get(path,{cookie:''})).status,423);assert.equal((await get(path,{'oai-authenticated-user-id':'foreign'})).status,423);
    assert.equal((await get('research/HK%3A00700/segments?period=2030-09-30:quarterly')).status,404);
    failure=true;
    const failed=await (await get(path)).json() as RevenueSegments;assert.equal(failed.status,'error');assert.equal(failed.rows.length,0);
    failure=false;await expire('research-issuer:');await expire('research-segments:');
    const result=await (await get(path+'&refresh=1')).json() as RevenueSegments;
    assert.equal(result.status,'ready');assert.equal(result.rows.length,4);assert.equal(result.rows[0].value,'30000000');
    assert.match(result.sources[0].documentHash!,/^[a-f0-9]{64}$/);
    const archive=result.sources[0].archiveUrl!.split('#')[0].replace('/api/v1/','');
    assert.equal((await get(archive,{cookie:''})).status,423);
    const source=await get(archive);assert.equal(source.status,200);assert.equal(source.headers.get('content-type'),'application/pdf');
    assert.equal(createHash('sha256').update(new Uint8Array(await source.arrayBuffer())).digest('hex'),result.sources[0].documentHash);
    assert.equal((await get(archive.replace('HK%3A00700','NASDAQ%3AMSFT'))).status,404);
    const patch=await (await get('research/HK%3A00700/statements?period='+encodeURIComponent(p.id))).json() as Research;
    assert.equal(patch.periods.find(q=>q.id===p.id)!.values.eps.value,'1.25');assert.equal(patch.statementHistory![p.id].length,4);
    await save('research:v6:NASDAQ:AAPL',{...research,instrument:findInstrument('NASDAQ:AAPL')!});
    const unsupported=await (await get('research/NASDAQ%3AAAPL/segments?period='+encodeURIComponent(p.id))).json() as RevenueSegments;
    assert.equal(unsupported.status,'unavailable');assert.equal(unsupported.rows.length,0);assert.match(unsupported.note,/尚未收录/);
    const incomplete=syntheticTencentPages();incomplete[0].items=incomplete[0].items.filter(i=>i.text!=='－攤薄');
    pdf=syntheticStatementPdf(incomplete);await expire('research-issuer:');
    const partial=await (await get('research/HK%3A00700/statements?period='+encodeURIComponent(p.id)+'&refresh=1')).json() as Research;
    assert.equal(partial.periods.find(q=>q.id===p.id)!.values.eps.value,'1.25');assert.equal(partial.stale,true);
    assert.equal(partial.periods.find(q=>q.id===p.id)!.values.eps.sources![0].documentHash,result.sources[0].documentHash);
    await expire('research-issuer:');await expire('research-segments:');failure=true;
    const stale=await (await get(path+'&refresh=1')).json() as RevenueSegments;
    assert.equal(stale.status,'ready');assert.equal(stale.rows[0].value,'30000000');assert.equal(stale.stale,true);assert.ok(stale.issues.length);
    assert.equal((await get(archive)).status,200);
    await save('research:v5:'+stock.id,{...research,issues:['LEGACY_POISON']});
    await db.prepare('DELETE FROM app_state WHERE key=?').bind('research:v6:'+stock.id).run();
    const legacy=await (await get('research/HK%3A00700')).json() as Research;
    assert.ok(!legacy.issues.includes('LEGACY_POISON'));assert.equal(legacy.periods.length,0);
    assert.ok(upstream>0);
  } finally {await mf.dispose();}
});
