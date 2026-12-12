import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {findInstrument} from '../backend/src/watchlist/catalog';
import type {DisclosedIndicators, LatestDisclosure, Research} from '../backend/src/research/types';
import {syntheticRoePdf} from './fixtures/research';

test('private research verifies official PDF ROE, keeps revisions and last success, and batches unopened watchlist disclosures independently',{timeout:40000},async()=>{
  const built=await build({entryPoints:['backend/src/index.ts'],bundle:true,write:false,format:'esm',platform:'node',external:['cloudflare:workers','node:*']});
  let upstreamCount=0,badPdf=false,partialPdf=false,disclosureFailure=false,peak=0,active=0;
  const mf=new Miniflare({modules:true,script:built.outputFiles[0].text,compatibilityDate:'2026-05-15',compatibilityFlags:['nodejs_compat'],
    d1Databases:{DB:'iteration-test'},r2Buckets:['BUCKET'],outboundService:async request=>{
      upstreamCount++;active++;peak=Math.max(peak,active);
      try {
        const url=new URL(request.url);
        if(url.pathname.endsWith('szse_stock.json'))return Response.json({stockList:[{code:'600519',orgId:'synthetic-org'},{code:'002594',orgId:'synthetic-2'}]});
        if(url.pathname.endsWith('hisAnnouncement/query')) {
          const q=new URLSearchParams(await request.text());
          if(q.get('stock')?.startsWith('002594')||disclosureFailure)return new Response('Unavailable',{status:503});
          const year=q.get('seDate')?.startsWith('2024-09-30')?2024:q.get('seDate')?.startsWith('2025-09-30')?2025:2026;
          return Response.json({announcements:[{secCode:'600519',orgId:'synthetic-org',announcementTitle:year+'年第三季度报告',
            announcementTime:Date.parse(year+'-10-30T00:00:00+08:00'),adjunctUrl:'finalpage/'+year+'-10-30/synthetic.PDF'}]});
        }
        if(url.hostname==='static.cninfo.com.cn') {
          const year=Number(url.pathname.slice(11,15));
          return new Response(new Blob([syntheticRoePdf(badPdf?'999999':'600519',year,year===2025?(partialPdf?'':'6.50'):'8.80',year===2025?(partialPdf?'18.10':'17.30'):'19.10').slice().buffer as ArrayBuffer]),{headers:{'content-type':'application/pdf'}});
        }
        if(url.pathname.endsWith('activestock_sehk_e.json'))return Response.json([{i:11,c:'00700'}]);
        if(url.pathname.endsWith('titleSearchServlet.do'))return Response.json({result:JSON.stringify([
          {STOCK_CODE:'00700',TITLE:'第三季度業績公佈',LONG_TEXT:'季度業績',DATE_TIME:'18/11/2026 16:30',FILE_LINK:'/listedco/q3.pdf'},
        ])});
        if(url.hostname==='data.sec.gov')return Response.json({cik:'789019',tickers:['MSFT'],filings:{recent:{form:['10-Q'],reportDate:['2026-09-30'],
          accessionNumber:['0000789019-26-000001'],primaryDocument:['quarter.htm'],filingDate:['2026-10-29']}}});
        return new Response('Unavailable',{status:503});
      } finally {active--;}
    }});
  const token='a'.repeat(64),owner='synthetic-iteration-owner',sha=(value:string)=>createHash('sha256').update(value).digest('hex');
  const headers={'oai-authenticated-user-id':owner,cookie:'__Host-fomo_access='+token};
  const get=(path:string,extra={})=>mf.dispatchFetch('https://synthetic.test/api/v1/'+path,{headers:{...headers,...extra}});
  try {
    const db=await mf.getD1Database('DB');
    for(const file of ['0000_confused_lady_deathstrike','0001_bright_nicolaos','0002_access','0003_sync_lease','0004_source_archive','0005_ledger_views','0008_snapshot_integrity']) {
      const sql=(await readFile('drizzle/'+file+'.sql','utf8')).replaceAll('--> statement-breakpoint','');
      await db.batch(sql.split(';').map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));
    }
    await db.prepare('INSERT INTO access_config VALUES(1,?,?,?,?,?)').bind(owner,'unused','unused','Synthetic?','v').run();
    await db.prepare('INSERT INTO access_sessions VALUES(?,?,?,?,?)').bind(sha(token),owner,'v',Date.now(),Date.now()).run();
    const instrument=findInstrument('SH:600519')!,now=new Date().toISOString();
    const research:Research={instrument,metrics:[],indicators:[{id:'weightedRoe',label:'合成加权 ROE',group:'profitability',unit:'percent',formula:'合成公司明确披露值'}],
      periods:[2024,2025].flatMap(year=>(['quarterly','cumulative'] as const).map(mode=>({id:year+'-09-30:'+mode,label:year+' '+mode,
        start:year+(mode==='quarterly'?'-07-01':'-01-01'),end:year+'-09-30',mode,currency:'CNY',standard:'中国会计准则',values:{},
        indicatorValues:{weightedRoe:{value:null,change:null,reason:'合成缺值'}}}))),
      directories:[],source:{title:'Synthetic',url:'https://example.test',source:'Synthetic'},checkedAt:now,stale:false,issues:[]};
    const save=(key:string,value:unknown)=>db.prepare('INSERT INTO app_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key,JSON.stringify(value)).run();
    await save('research:v6:'+instrument.id,research);
    const path='research/SH%3A600519/disclosed-indicators?period=2025-09-30%3Aquarterly';
    assert.equal((await get(path,{cookie:''})).status,423);
    const response=await get(path);assert.equal(response.status,200);
    const data=await response.json() as DisclosedIndicators;
    const q=data.periods.find(p=>p.id==='2025-09-30:quarterly')!.indicatorValues.weightedRoe;
    const ytd=data.periods.find(p=>p.id==='2025-09-30:cumulative')!.indicatorValues.weightedRoe;
    assert.equal(q.value,'6.50');assert.equal(q.change,'-2.30');assert.equal(q.comparison?.value,'8.80');
    assert.equal(ytd.value,'17.30');assert.equal(ytd.change,'-1.80');assert.equal(ytd.comparison?.value,'19.10');
    assert.equal(q.source?.page,2);assert.match(q.source!.documentHash,/^[a-f0-9]{64}$/);
    assert.equal(q.source?.listingId,instrument.id);assert.equal(q.comparison?.source?.end,'2024-09-30');
    const evidence=q.source!.archiveUrl!.split('#')[0].replace('/api/v1/','');
    assert.equal((await get(evidence,{cookie:''})).status,423);
    const archived=await get(evidence);assert.equal(archived.status,200);
    assert.equal(archived.headers.get('content-type'),'application/pdf');
    assert.equal(createHash('sha256').update(new Uint8Array(await archived.arrayBuffer())).digest('hex'),q.source?.documentHash);
    assert.equal((await get(evidence.replace('SH%3A600519','SZ%3A002594'))).status,404);
    assert.deepEqual(data.issues,[]);
    const sourceKey='research-roe:official-roe-3:'+instrument.id+':2025-09-30';
    const old=JSON.parse((await db.prepare('SELECT value FROM app_state WHERE key=?').bind(sourceKey).first<{value:string}>())!.value);
    await save(sourceKey,{...old,attemptedAt:new Date(Date.now()-20000).toISOString()});badPdf=true;
    const retained=await (await get(path+'&refresh=1')).json() as DisclosedIndicators;
    assert.equal(retained.periods.find(p=>p.id==='2025-09-30:quarterly')!.indicatorValues.weightedRoe.value,'6.50');
    assert.equal(retained.stale,true);assert.ok(retained.issues.length);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM app_state WHERE key LIKE '%:revision:%'").first<{n:number}>())!.n,2);
    const last=JSON.parse((await db.prepare('SELECT value FROM app_state WHERE key=?').bind(sourceKey).first<{value:string}>())!.value);
    await save(sourceKey,{...last,attemptedAt:new Date(Date.now()-20000).toISOString()});badPdf=false;partialPdf=true;
    const partial=await (await get(path+'&refresh=1')).json() as DisclosedIndicators;
    const preserved=partial.periods.find(p=>p.id==='2025-09-30:quarterly')!.indicatorValues.weightedRoe;
    const revised=partial.periods.find(p=>p.id==='2025-09-30:cumulative')!.indicatorValues.weightedRoe;
    assert.equal(preserved.value,'6.50');assert.equal(preserved.source?.documentHash,q.source?.documentHash);
    assert.equal(revised.value,'18.10');assert.notEqual(revised.source?.documentHash,q.source?.documentHash);
    assert.equal(partial.stale,true);assert.ok(partial.issues.some(issue=>issue.includes('沿用上次')));
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM app_state WHERE key LIKE '%:revision:%'").first<{n:number}>())!.n,3);
    assert.equal((await get('research/SH%3A600519/disclosed-indicators?period=unknown')).status,404);

    const ids=['HK:00700','SH:600519','NASDAQ:MSFT','SZ:002594'];
    await save('watchlist:owner:'+owner,{revision:1,items:ids.map(id=>findInstrument(id)!)});
    const disclosures='watchlist/disclosures?ids='+encodeURIComponent(ids.join(','));
    assert.equal((await get(disclosures,{cookie:''})).status,423);
    assert.equal((await get('watchlist/disclosures?ids=NASDAQ%3AAAPL')).status,400);
    assert.equal((await get('watchlist/disclosures?ids=HK%3A00700,HK%3A00700')).status,400);
    assert.equal((await get('watchlist/disclosures?ids='+encodeURIComponent(Array(7).fill('HK:00700').join(',')))).status,400);
    const first=await get(disclosures);assert.equal(first.status,200);
    const values=(await first.json() as {items:LatestDisclosure[]}).items;
    assert.deepEqual(values.map(i=>i.id),ids);
    assert.equal(values[0].material?.published,'2026-11-18');assert.equal(values[1].material?.published,'2026-10-30');
    assert.equal(values[2].material?.published,'2026-10-29');assert.equal(values[3].status,'error');
    assert.ok(values.slice(0,3).every(i=>i.material?.url.startsWith('https://')));
    const count=upstreamCount;await get(disclosures);assert.equal(upstreamCount,count);
    const latestKey='research-latest:v1:SH:600519';
    await save(latestKey,{...values[1],attemptedAt:new Date(Date.now()-20000).toISOString()});disclosureFailure=true;
    const stale=(await (await get('watchlist/disclosures?ids=SH%3A600519&refresh=1')).json() as {items:LatestDisclosure[]}).items[0];
    assert.equal(stale.stale,true);assert.equal(stale.material?.url,values[1].material?.url);
    assert.ok(peak<=4,'two issuer lookups, each with at most two official sources');
    const older={...old,values:structuredClone(old.values)};
    for(const value of Object.values(older.values) as {source?:{version:string}}[])if(value.source)value.source.version='official-roe-2';
    await save('research-roe:official-roe-2:'+instrument.id+':2025-09-30:revision:'+q.source!.documentHash,older);
    await db.prepare('DELETE FROM app_state WHERE key=?').bind(sourceKey+':revision:'+q.source!.documentHash).run();
    assert.equal((await get(evidence)).status,200,'older extraction versions retain the same verified PDF');
    const adjusted=structuredClone(old);
    const note='本期原文含调整前／调整后的比较列，尚未核验调整后可比原值，暂不计算同比。';
    adjusted.values.quarterly.source.comparisonNote=note;
    delete adjusted.values.cumulative;
    await save(sourceKey,adjusted);
    const fallback=research.periods.find(p=>p.id==='2025-09-30:cumulative')!;
    fallback.indicatorValues!.weightedRoe={value:'17.30',change:null};
    await save('research:v6:'+instrument.id,research);
    const adjustedResponse=await (await get(path)).json() as DisclosedIndicators;
    const adjustedCumulative=adjustedResponse.periods.find(p=>p.id===fallback.id)!.indicatorValues.weightedRoe;
    assert.equal(adjustedCumulative.value,'17.30');assert.equal(adjustedCumulative.change,null);
    assert.equal(adjustedCumulative.comparison?.comparable,false);assert.equal(adjustedCumulative.comparison?.reason,note);
    assert.equal(await db.prepare("SELECT value FROM app_state WHERE key='active_snapshot'").first(),null);
  } finally {await mf.dispose();}
});
