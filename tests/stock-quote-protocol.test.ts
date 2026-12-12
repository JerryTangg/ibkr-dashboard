import test from 'node:test';
import assert from 'node:assert/strict';
import {createKlineFixture} from './fixtures/stock-kline';
import type {QuoteResult} from '../backend/src/stock-quote/service';
import type {WatchList} from '../backend/src/watchlist/types';

async function fixture(bindings:Record<string,string>={}){
  const f=await createKlineFixture({bindings:{FOMO_STOCK_QUOTE_MCP:'1',FOMO_FUTU_CN_USAGE:'1',...bindings}});
  const rpc=(name='fomo_get_stock_quote',args:unknown={listingId:'SH:600519'},headers:Record<string,string>={'oai-authenticated-user-id':f.owner})=>f.mf.dispatchFetch(f.origin+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
  const mcp=async(args:unknown={listingId:'SH:600519'})=>{const r=await rpc(undefined,args);assert.equal(r.status,200);const b=await r.json() as any;assert.ok(b.result,JSON.stringify(b));return b.result.structuredContent as QuoteResult;};
  const plan=()=>f.json<{revision:number;usageConfirmed:boolean;items:({id:string;demandId?:string})[]}>('market/service/watchlist','GET',undefined,f.service);
  const quote=(id='SH:600519',patch:Record<string,unknown>={})=>({id,currency:'CNY',source:'futu-opend',basis:'regular-unadjusted',providerCode:id.replace(':','.'),status:'snapshot',last:'1500.25',previous:'1490',volume:'100',volumeUnit:'shares',turnover:'150025',at:new Date(Date.now()-10000).toISOString(),timeBasis:'exchange',timezone:'Asia/Shanghai',quality:'unverified',marketPhase:'trading',priceKind:'last',...patch});
  const ingest=async(quotes:Record<string,unknown>[],extra:Record<string,unknown>={})=>{const p=await plan();return f.call('market/service/watchlist','POST',{revision:p.revision,collectedAt:new Date().toISOString(),quotes,...extra},f.service);};
  return {...f,rpc,mcp,plan,quote,ingest};
}

// Per-read evaluation can advance, while source/receipt clocks, expiry and
// every financial field must stay byte-equivalent across the two readers.
function sameQuote(a: QuoteResult['quote'], b: QuoteResult['quote']) {
  assert.ok(a&&b);const {evaluatedAt:atA,...left}=a!,{evaluatedAt:atB,...right}=b!;
  assert.ok(Number.isFinite(Date.parse(atA!))&&Number.isFinite(Date.parse(atB!)));
  assert.deepEqual(left,right);
}

test('web and owner MCP share the exact quote version, with bounded unlisted demands and no account or list mutation',{timeout:40000},async()=>{
  const f=await fixture();try{
    await f.json('watchlist/items/SH%3A600519','PUT');
    const initial=await f.json<WatchList>('watchlist'),before=(await f.db.prepare('SELECT id,status FROM jobs ORDER BY id').all()).results;
    const pending=await f.mcp({listingId:'SZ:000001'});assert.equal(pending.status,'pending');
    const p=await f.plan(),d=p.items.find(i=>i.id==='SZ:000001')!;assert.ok(d.demandId);
    const repeated=await Promise.all(Array.from({length:5},()=>f.mcp({listingId:'SZ:000001'})));assert.ok(repeated.every(x=>x.status==='pending'));
    assert.equal((await f.plan()).items.filter(i=>i.id==='SZ:000001').length,1);
    assert.equal((await f.ingest([f.quote(),f.quote('SZ:000001',{last:'10.25',previous:'10',demandId:d.demandId})])).status,200);
    const web=await f.json<WatchList>('watchlist'),tool=await f.mcp();assert.equal(tool.status,'ok');
    sameQuote(tool.quote,web.items[0].quote);assert.equal(tool.quote!.sourceLabel,'富途 OpenD');assert.match(tool.quote!.version!,/^[a-f0-9]{64}$/);
    const single=await f.json<QuoteResult>('stock-quote?listingId=SZ%3A000001');sameQuote(single.quote,(await f.mcp({listingId:'SZ:000001'})).quote);assert.equal(single.quote!.change,'0.25');assert.equal(single.quote!.percent,'2.5');
    assert.deepEqual(web.items.map(i=>i.id),initial.items.map(i=>i.id));assert.equal(web.revision,initial.revision);
    assert.deepEqual((await f.db.prepare('SELECT id,status FROM jobs ORDER BY id').all()).results,before);assert.equal(await f.db.prepare("SELECT value FROM app_state WHERE key='active_snapshot'").first(),null);
    assert.equal((await f.mcp({query:'中国'})).status,'ambiguous');assert.equal((await f.mcp({query:'比亚迪'})).status,'ambiguous');assert.equal((await f.mcp({query:'比亚迪',venue:'SZ'})).instrument!.id,'SZ:002594');assert.equal((await f.mcp({listingId:'SH:999999'})).status,'not_found');assert.equal((await f.mcp({listingId:'BJ:920002'})).status,'unsupported');
    assert.equal((await f.ingest([f.quote('NASDAQ:AAPL',{currency:'USD'})])).status,422);
  }finally{await f.mf.dispose();}
});

test('quote MCP is independently granted, owner-only, strictly read scoped and preserves daily/seed boundaries',{timeout:40000},async()=>{
  const f=await fixture();try{
    assert.equal((await f.rpc(undefined,undefined,{})).status,401);
    assert.equal((await f.rpc(undefined,undefined,{'oai-authenticated-user-id':'other'})).status,403);
    const deniedHeaders:Record<string,string>[]=[{origin:f.origin},{'sec-fetch-site':'cross-site'},{'x-fomo-service-token':f.machine},{'x-fomo-collector-token':'1'.repeat(64)}];
    for(const extra of deniedHeaders)assert.equal((await f.rpc(undefined,undefined,{'oai-authenticated-user-id':f.owner,...extra})).status,403);
    for(const args of [{query:'https://evil.test'},{listingId:'SH:600519',query:'贵州茅台'},{listingId:'SH:600519',positions:true},{listingId:'SH:600519',venue:'SH'},{query:['600519']}]){const r=await (await f.rpc(undefined,args)).json() as any;assert.equal(r.error.code,-32602);}
    assert.equal((await f.rpc('fomo_daily_sync_status',{})).status,403);
    assert.equal((await f.mcp()).status,'pending');
    assert.equal((await f.call('stock-quote?listingId=SH%3A600519','GET',undefined,f.service)).status,403);
    assert.equal((await f.call('stock-quote?listingId=SH%3A600519','GET',undefined,{...f.headers,cookie:''})).status,423);
    assert.equal((await f.call('stock-quote?listingId=SH%3A600519&listingId=SZ%3A000001')).status,400);
    assert.equal((await f.call('stock-quote/experimental?listingId=SH%3A600519')).status,403);
    assert.equal((await f.call('seed','POST',{},f.service)).status,403);
  }finally{await f.mf.dispose();}
  const disabled=await fixture({FOMO_STOCK_QUOTE_MCP:'0',DAILY_ACCOUNT_SYNC:'1'});try{
    assert.equal((await disabled.rpc()).status,403);assert.equal((await disabled.rpc('fomo_daily_sync_status',{})).status,200);
  }finally{await disabled.mf.dispose();}
});

test('late/conflicting quotes, no permission and disconnection preserve the last valid price and both clocks',{timeout:40000},async()=>{
  const f=await fixture();try{
    await f.json('watchlist/items/SH%3A600519','PUT');const q=f.quote();assert.equal((await f.ingest([q])).status,200);
    const first=(await f.mcp()).quote!;
    await f.ingest([{id:q.id,currency:'CNY',source:q.source,basis:q.basis,providerCode:q.providerCode,status:'denied',errorCode:'NO_PERMISSION'}]);
    const denied=(await f.mcp()).quote!;assert.equal(denied.last,first.last);assert.equal(denied.version,first.version);assert.equal(denied.sourceAt,first.sourceAt);assert.equal(denied.receivedAt,first.receivedAt);assert.equal(denied.latestAttempt!.status,'denied');assert.equal(denied.status,'stale');
    await f.ingest([{...q,last:'1',at:new Date(Date.parse(q.at)-1000).toISOString()}]);const late=(await f.mcp()).quote!;assert.equal(late.last,first.last);assert.equal(late.latestAttempt!.status,'late');
    await f.ingest([{...q,last:'2'}]);const conflict=(await f.mcp()).quote!;assert.equal(conflict.last,first.last);assert.equal(conflict.latestAttempt!.code,'SOURCE_CONFLICT');
    await f.ingest([{...q,last:'1501',upstreamRevision:1}]);const revised=(await f.mcp()).quote!;assert.equal(revised.last,'1501');assert.notEqual(revised.version,first.version);
    await f.ingest([{...q,last:'1501',upstreamRevision:1}]);assert.equal((await f.mcp()).quote!.version,revised.version);
    assert.equal((await f.ingest([{...q,at:'2026-12-11 15:00:00'}])).status,422);
    assert.equal((await f.ingest([{...q,volumeUnit:'lots'}])).status,422);
    const close={...q,at:new Date(Date.now()-86400000).toISOString(),marketPhase:'closed',priceKind:'close',quality:'delayed',delaySeconds:900};
    await f.ingest([{...close,at:new Date(Date.now()-1000).toISOString()}]);const closed=(await f.mcp()).quote!;assert.equal(closed.marketPhase,'closed');assert.equal(closed.status,'delayed');assert.equal(closed.delaySeconds,900);
    await f.ingest([{id:q.id,currency:'CNY',source:q.source,basis:q.basis,providerCode:q.providerCode,status:'unavailable',errorCode:'RATE_LIMITED',retryAfterSeconds:60}]);
    const rate=(await f.mcp()).quote!;assert.equal(rate.last,closed.last);assert.equal(rate.latestAttempt!.status,'rate_limited');assert.ok(Date.parse(rate.latestAttempt!.retryAfter!)>Date.now());
  }finally{await f.mf.dispose();}
});

test('single queries expire, queue capacity is shared, and missing license is explicit rather than substituted',{timeout:40000},async()=>{
  const f=await fixture();try{
    await f.mcp();const p=await f.plan(),d=p.items.find(i=>i.id==='SH:600519')!;
    await f.db.prepare("UPDATE app_state SET value=json_set(value,'$.items[0].expiresAt',0) WHERE key='stockquote:demands'").run();
    assert.equal((await f.ingest([f.quote(undefined,{demandId:d.demandId})])).status,422);
    const twenty=Array.from({length:20},(_,i)=>({id:'d'+i,listingId:'unused-'+i,createdAt:Date.now(),expiresAt:Date.now()+90000,after:0}));await f.db.prepare("UPDATE app_state SET value=? WHERE key='stockquote:demands'").bind(JSON.stringify({items:twenty})).run();
    assert.equal((await f.mcp({listingId:'SZ:000001'})).status,'rate_limited');
  }finally{await f.mf.dispose();}
});

test('revoking current CN usage hides both valid formal and v24 caches without deleting them or creating demands',{timeout:40000},async()=>{
  const f=await fixture();try{
    await f.json('watchlist/items/SH%3A600519','PUT');await f.json('watchlist/items/SZ%3A000001','PUT');
    await f.ingest([f.quote()]);
    await f.db.prepare("INSERT INTO app_state(key,value) VALUES('watchquote:SZ:000001',?)").bind(JSON.stringify({last:'10',previous:'9',change:'1',percent:'11.11',volume:null,turnover:null,at:new Date().toISOString(),status:'snapshot'})).run();
    const before=(await f.db.prepare("SELECT key,value FROM app_state WHERE key LIKE 'stockquote:%' OR key LIKE 'watchquote:%' ORDER BY key").all()).results;
    assert.equal((await f.mcp()).quote!.last,'1500.25');
    await f.changeBindings({FOMO_FUTU_CN_USAGE:'0'});
    const db=await f.mf.getD1Database('DB');
    for(const id of ['SH:600519','SZ:000001']){const result=await f.mcp({listingId:id});assert.equal(result.status,'unavailable');assert.equal(result.errorCode,'LICENSE_UNCONFIRMED');assert.equal(result.quote!.last,null);assert.equal(result.quote!.availabilityCode,'LICENSE_UNCONFIRMED');}
    const web=await f.json<WatchList>('watchlist');assert.ok(web.items.every(i=>i.quote.last===null&&i.quote.availabilityCode==='LICENSE_UNCONFIRMED'));
    assert.ok(web.items.every(i => Number.isFinite(Date.parse(i.quote.evaluatedAt!)) && i.quote.expiresAt === null));
    assert.deepEqual((await db.prepare("SELECT key,value FROM app_state WHERE key LIKE 'stockquote:%' OR key LIKE 'watchquote:%' ORDER BY key").all()).results,before);
    assert.equal(await db.prepare("SELECT value FROM app_state WHERE key='stockquote:demands'").first(),null);
  }finally{await f.mf.dispose();}
});

test('source ordering survives collector clock skew, received-only quotes need revisions, and cooling is enforced by the shared plan',{timeout:40000},async()=>{
  const f=await fixture();try{
    await f.json('watchlist/items/SH%3A600519','PUT');
    const q=f.quote(undefined,{at:new Date(Date.now()-30000).toISOString()});
    await f.ingest([q],{collectedAt:new Date(Date.now()+20000).toISOString()});
    await f.ingest([{...q,last:'1501',at:new Date(Date.now()-20000).toISOString()}],{collectedAt:new Date().toISOString()});assert.equal((await f.mcp()).quote!.last,'1501');
    await f.mcp({listingId:'SZ:000001'});const p=await f.plan(),d=p.items.find(i=>i.id==='SZ:000001')!;
    const received=f.quote('SZ:000001',{demandId:d.demandId,timeBasis:'received',at:null,sourceAt:null,last:'10',upstreamRevision:0});
    await f.ingest([received]);assert.equal((await f.mcp({listingId:'SZ:000001'})).quote!.sourceAt,null);
    await f.ingest([{...received,last:'11'}]);assert.equal((await f.mcp({listingId:'SZ:000001'})).quote!.last,'10');
    await f.ingest([{...received,last:'11',upstreamRevision:1}]);assert.equal((await f.mcp({listingId:'SZ:000001'})).quote!.last,'11');
    await f.ingest([f.quote('SZ:000001',{demandId:d.demandId,last:'12',at:new Date(Date.now()-60000).toISOString()})]);assert.equal((await f.mcp({listingId:'SZ:000001'})).quote!.last,'12');
    const fail=(id:string,demandId?:string)=>({id,currency:'CNY',source:'futu-opend',basis:'regular-unadjusted',providerCode:id.replace(':','.'),status:'unavailable',errorCode:'RATE_LIMITED',retryAfterSeconds:600,demandId});
    await f.ingest([fail('SH:600519'),fail('SZ:000001',d.demandId)]);
    const waiting=await f.mcp({listingId:'SZ:000001'});assert.ok(waiting.retryAfterSeconds!>=599);assert.deepEqual((await f.plan()).items,[]);
    const queue=JSON.parse((await f.db.prepare("SELECT value FROM app_state WHERE key='stockquote:demands'").first<{value:string}>())!.value);assert.ok(queue.items.find((x:any)=>x.listingId==='SZ:000001').after>Date.now()+590000);
  }finally{await f.mf.dispose();}
});

test('committed snapshot retries preserve both clocks and source-wide cooldown also blocks newly queried securities',{timeout:40000},async()=>{
  const f=await fixture();try{
    await f.json('watchlist/items/SH%3A600519','PUT');const p=await f.plan();
    const body={revision:p.revision,collectedAt:new Date().toISOString(),quotes:[f.quote()]};
    assert.equal((await f.call('market/service/watchlist','POST',body,f.service)).status,200);const first=(await f.mcp()).quote!;
    const retry=await f.json<{duplicate:boolean}>('market/service/watchlist','POST',body,f.service);assert.equal(retry.duplicate,true);sameQuote((await f.mcp()).quote,first);
    const limit={id:'SH:600519',currency:'CNY',source:'futu-opend',basis:'regular-unadjusted',providerCode:'SH.600519',status:'unavailable',errorCode:'RATE_LIMITED',retryAfterSeconds:90,retryAfterBasis:'conservative',retryAfterScope:'source'};
    assert.equal((await f.ingest([limit])).status,200);
    const other=await f.mcp({listingId:'SZ:000001'});assert.equal(other.quote!.latestAttempt!.status,'rate_limited');assert.equal(other.quote!.latestAttempt!.retryAfterBasis,'conservative');assert.ok(other.retryAfterSeconds!>=89);assert.deepEqual((await f.plan()).items,[]);
    assert.equal((await f.mcp()).quote!.last,first.last);assert.equal((await f.mcp()).quote!.receivedAt,first.receivedAt);
  }finally{await f.mf.dispose();}
});

test('enabled Tencent samples remain an independent experimental cache and never substitute the formal MCP quote',{timeout:40000},async()=>{
  const f=await fixture({FOMO_TENCENT_EXPERIMENT:'1'});try{
    await f.json('watchlist/items/SH%3A600519','PUT');const p=await f.plan();
    const sample=f.quote(undefined,{source:'tencent-experimental',quality:'unverified'}),body={revision:p.revision,collectedAt:new Date().toISOString(),quotes:[sample]};
    assert.equal((await f.call('market/service/experimental-quotes','POST',body,f.service)).status,200);
    const experimental=await f.json<QuoteResult>('stock-quote/experimental?listingId=SH%3A600519');assert.equal(experimental.quote!.last,'1500.25');assert.equal(experimental.quote!.experimental,true);assert.match(experimental.quote!.sourceLabel!,/实验参考/);
    const formal=await f.mcp();assert.equal(formal.quote!.last,null);assert.equal(formal.status,'pending');
    assert.equal((await f.call('market/service/experimental-quotes','POST',{...body,collectedAt:new Date().toISOString(),quotes:[{...sample,quality:'realtime'}]},f.service)).status,422);
  }finally{await f.mf.dispose();}
});
