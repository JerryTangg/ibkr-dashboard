import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import type {Instrument,WatchList} from '../backend/src/watchlist/types';

test('private watchlist works without a ledger, survives restarts, preserves concurrent edits and scopes quote ingestion', {timeout:40000},async()=>{
  const built=await build({entryPoints:['backend/src/index.ts'],bundle:true,write:false,format:'esm',platform:'node',external:['cloudflare:workers','node:*']});
  const sha=(s:string)=>createHash('sha256').update(s).digest('hex'),owner='synthetic-owner',token='e'.repeat(64),machine='a'.repeat(64);
  const options={modules:true as const,script:built.outputFiles[0].text,compatibilityDate:'2026-05-15',compatibilityFlags:['nodejs_compat'],
    d1Databases:{DB:'watchlist-test'},r2Buckets:['BUCKET'],bindings:{MARKET_SERVICE_TOKEN_HASH:sha(machine),FOMO_FUTU_CN_USAGE:'1'}};
  const mf=new Miniflare(options), origin='https://synthetic.test';
  const headers={'oai-authenticated-user-id':owner,cookie:'__Host-fomo_access='+token,origin,'X-Fomo-Request':'1','X-Fomo-CSRF':sha('csrf:'+token),'Content-Type':'application/json'};
  const call=(path:string,method='GET',body?:unknown,h:Record<string,string>=headers)=>mf.dispatchFetch(origin+'/api/v1/'+path,{method,headers:h,body:body===undefined?undefined:JSON.stringify(body)});
  const view=async()=>(await (await call('watchlist')).json()) as WatchList;
  try {
    const db=await mf.getD1Database('DB');
    for(const file of ['0000_confused_lady_deathstrike','0001_bright_nicolaos','0002_access','0003_sync_lease','0004_source_archive','0005_ledger_views','0008_snapshot_integrity']) {
      const sql=(await readFile('drizzle/'+file+'.sql','utf8')).replaceAll('--> statement-breakpoint','');
      await db.batch(sql.split(';').map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));
    }
    await db.prepare('INSERT INTO access_config VALUES(1,?,?,?,?,?)').bind(owner,'unused','unused','Synthetic?','v').run();
    await db.prepare('INSERT INTO access_sessions VALUES(?,?,?,?,?)').bind(sha(token),owner,'v',Date.now(),Date.now()).run();
    assert.equal((await call('watchlist','GET',undefined,{...headers,cookie:''})).status,423);
    assert.equal((await call('watchlist','GET',undefined,{...headers,'oai-authenticated-user-id':'someone-else'})).status,423);
    assert.equal((await call('watchlist/items/HK:00700','PUT',undefined,{...headers,'X-Fomo-CSRF':''})).status,403);
    assert.deepEqual(await view(),{revision:0,items:[]});
    const ids=['HK:00700','NASDAQ:AAPL','SH:600519','SZ:002594','BJ:920002'];
    for (const id of ids){
      const [venue,code]=id.split(':');
      const hits=await (await call('instruments/search?q='+venue+'.'+code)).json() as Instrument[];
      assert.equal(hits[0].id,id);
    }
    const add=(id:string)=>call('watchlist/items/'+encodeURIComponent(id),'PUT');
    for(const res of await Promise.all(ids.map(add))) assert.equal(res.status,200);
    assert.equal((await add(ids[0])).status,200);assert.equal((await add('HK:999999')).status,404);
    await mf.setOptions(options);
    const first=await view();assert.equal(first.revision,5);assert.deepEqual(first.items.map(i=>i.id).sort(),[...ids].sort());
    assert.ok(first.items.every(i=>i.quote.status===(i.venue==='BJ'?'unavailable':'pending') && i.quote.last===null));
    assert.equal((await call('watchlist','PATCH',{revision:0,ids:[]})).status,409);
    assert.equal((await call('watchlist','PATCH',{revision:5,ids:[ids[0],ids[0]]})).status,400);
    const edit=await call('watchlist','PATCH',{revision:5,ids:ids.slice().reverse()});assert.equal(edit.status,200);
    const edited=await view();assert.deepEqual(edited.items.map(i=>i.id),ids.slice().reverse());
    const path='market/service/watchlist',service={'X-Fomo-Service-Token':machine};
    assert.equal((await call(path)).status,403);assert.equal((await call('watchlist','GET',undefined,service)).status,403);
    const plan=await (await call(path,'GET',undefined,service)).json() as WatchList;assert.equal(plan.revision,6);
    const now=new Date().toISOString(),old=new Date(Date.now()-86400000).toISOString();
    const data={id:ids[0],currency:'HKD',at:now,status:'snapshot',last:'10.25',previous:'10',volume:'0',turnover:null};
    const batch=(quotes:object[],revision=6)=>call(path,'POST',{collectedAt:now,revision,quotes},service);
    assert.equal((await batch([data],5)).status,409);
    assert.equal((await batch([{...data,id:'NASDAQ:NVDA'}])).status,422);
    assert.equal((await batch([{...data,currency:'USD'}])).status,422);
    assert.equal((await batch([{...data,last:'NaN'}])).status,422);
    assert.equal((await batch([data,{id:ids[3],currency:'CNY',status:'denied'}])).status,200);
    await batch([{...data,last:'1',at:old}]);await batch([{id:ids[0],currency:'HKD',status:'unavailable'}]);
    const read=(await view()).items;const q=read.find(i=>i.id===ids[0])!.quote;
    assert.deepEqual([q.last,q.change,q.percent,q.volume,q.turnover],['10.25','0.25','2.5','0',null]);
    assert.equal(read.find(i=>i.id===ids[3])!.quote.status,'denied');
    await batch([{...data,id:ids[1],currency:'USD',at:old,previous:null}]);
    const prior=(await view()).items.find(i=>i.id===ids[1])!.quote;
    assert.equal(prior.status,'stale');assert.equal(prior.percent,null);
    const competing=await Promise.all([ids.slice(0,2),ids.slice(2)].map(kept=>call('watchlist','PATCH',{revision:6,ids:kept})));
    assert.deepEqual(competing.map(r=>r.status).sort(),[200,409]);
    assert.equal(await (await mf.getD1Database('DB')).prepare("SELECT value FROM app_state WHERE key='active_snapshot'").first(),null);
  } finally {await mf.dispose();}
});
