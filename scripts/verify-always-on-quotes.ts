/** Local synthetic acceptance only. No production endpoint or broker session. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {extname,resolve} from 'node:path';
import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {createInterface} from 'node:readline';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {syntheticBar,syntheticIdentity,syntheticStatus} from '../tests/fixtures/stock-kline';
import type {Work,ViewLease,BarsResponse} from '../backend/src/stock-kline/types';
import type {WatchList} from '../backend/src/watchlist/types';

const port=Number(process.env.QUOTE_QA_PORT||5236),origin='http://127.0.0.1:'+port;
const dir=resolve('private/always-on-quotes'),serve=process.argv.includes('--serve');
await mkdir(dir+'/screenshots',{recursive:true});
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
const owner='synthetic-quotes-owner',session='e'.repeat(64),machine='a'.repeat(64),hosts={mac:'c'.repeat(64),linux:'d'.repeat(64)};
const code=(await build({entryPoints:['backend/src/index.ts'],bundle:true,write:false,format:'esm',platform:'node',external:['cloudflare:workers','node:*']})).outputFiles[0].text;
const mf=new Miniflare({modules:true,script:code,compatibilityDate:'2026-05-15',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'always-on-synthetic'},r2Buckets:['BUCKET'],
  bindings:{MARKET_SERVICE_TOKEN_HASH:sha(machine),SEED_SERVICE_TOKEN_HASH:sha('b'.repeat(64)),COLLECTOR_HOST_CREDENTIALS:JSON.stringify(Object.fromEntries(Object.entries(hosts).map(([id,token])=>[id,sha(token)]))),FOMO_STOCK_QUOTE_MCP:'1',FOMO_FUTU_CN_USAGE:'1'}});
const db=await mf.getD1Database('DB');
const journal=JSON.parse(await readFile('drizzle/meta/_journal.json','utf8')) as {entries:{tag:string}[]};
for(const {tag} of journal.entries){const sql=(await readFile('drizzle/'+tag+'.sql','utf8')).replaceAll('--> statement-breakpoint','');await db.batch(sql.split(';').map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));}
await db.prepare('INSERT INTO access_config VALUES(1,?,?,?,?,?)').bind(owner,'unused','unused','Synthetic?','v').run();
await db.prepare('INSERT INTO access_sessions VALUES(?,?,?,?,?)').bind(sha(session),owner,'v',Date.now(),Date.now()).run();
const headers={'oai-authenticated-user-id':owner,cookie:'__Host-fomo_access='+session,origin,'X-Fomo-Request':'1','X-Fomo-CSRF':sha('csrf:'+session),'Content-Type':'application/json'};
const events:{path:string;method:string;status:number;at:number}[]=[];
const call=(path:string,method='GET',body?:unknown,h:Record<string,string>=headers)=>mf.dispatchFetch(origin+'/api/v1/'+path,{method,headers:h,body:body===undefined?undefined:JSON.stringify(body)});
async function json<T=any>(path:string,method='GET',body?:unknown,h:Record<string,string>=headers):Promise<T>{const r=await call(path,method,body,h),v=await r.json();if(!r.ok)throw Error(path+' '+r.status+' '+JSON.stringify(v));return v as T;}
async function rpc(name:string,args:unknown={},extra:Record<string,string>={}){const r=await mf.dispatchFetch(origin+'/mcp',{method:'POST',headers:{'content-type':'application/json','oai-authenticated-user-id':owner,...extra},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});const body=await r.json() as any;return {status:r.status,body,value:body.result?.content?.[0]?.text?JSON.parse(body.result.content[0].text):undefined};}
type Reply={ok:boolean;result?:any;status?:number;code?:string;collectorId?:string;ready?:boolean};
function startCollector(host:keyof typeof hosts){
  const child=spawn('private/futu-verification/venv/bin/python',['scripts/quote-fixture-collector.py'],{stdio:['pipe','pipe','pipe']}) as ChildProcessWithoutNullStreams;
  const lines=createInterface({input:child.stdout}),pending:((r:Reply)=>void)[]=[];
  let error='';child.stderr.on('data',b=>{error+=b;});
  lines.on('line',line=>{const resolve=pending.shift();if(resolve)resolve(JSON.parse(line));});
  const next=()=>new Promise<Reply>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Synthetic collector reply timed out: '+error.slice(-500))),20000);pending.push(r=>{clearTimeout(timer);resolve(r);});});
  const ready=next();child.stdin.write(JSON.stringify({site_url:origin,local_preview:true,market_token:machine,collector_host:host,collector_token:hosts[host]})+'\n');
  return {child,ready,async request(path:string,body?:unknown){const result=next();child.stdin.write(JSON.stringify({path,body})+'\n');return result;}};
}
let qaMode='normal',delayWatchlist=false;
let changeMode:((mode:string)=>Promise<void>)|undefined;
let changeKline:((mode:string)=>Promise<void>)|undefined;
const server=createServer(async(req,res)=>{
  try{
    const url=new URL(req.url!,origin);
    if(url.pathname==='/__qa/login'){res.writeHead(302,{'set-cookie':['fomo_qa_platform=1; Path=/; HttpOnly; SameSite=Lax','__Host-fomo_access='+session+'; Path=/; HttpOnly; SameSite=Lax; Secure'],location:'/watchlist'});res.end();return;}
    if(url.pathname==='/__qa/lock'){await db.prepare('DELETE FROM access_sessions').run();res.writeHead(302,{location:'/watchlist'});res.end();return;}
    if(url.pathname==='/__qa/session'){await db.prepare('INSERT OR REPLACE INTO access_sessions VALUES(?,?,?,?,?)').bind(sha(session),owner,'v',Date.now(),Date.now()).run();res.writeHead(302,{location:'/__qa/login'});res.end();return;}
    if(url.pathname==='/__qa/stop'){res.end('stopped');setTimeout(()=>void cleanup().then(()=>process.exit(0)),10);return;}
    if(url.pathname==='/__qa/mode'&&changeMode){await changeMode(url.searchParams.get('value')||'normal');res.writeHead(302,{location:'/watchlist'});res.end();return;}
    if(url.pathname==='/__qa/kline'&&changeKline){await changeKline(url.searchParams.get('value')||'disconnect');res.end('ok');return;}
    if(url.pathname==='/__qa/slow'){delayWatchlist=url.searchParams.get('value')==='1';res.writeHead(200);res.end('ok');return;}
    if(url.pathname==='/__qa/report'){res.setHeader('content-type','application/json');res.end(await readFile(dir+'/e2e.json'));return;}
    if(url.pathname.startsWith('/__qa/')){res.writeHead(404);res.end();return;}
    if(url.pathname.startsWith('/api/v1/')||url.pathname==='/mcp'){
      const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));
      const h=new Headers(req.headers as Record<string,string>);for(const key of [...h.keys()])if(key.startsWith('oai-authenticated-user-'))h.delete(key);
      if(/(?:^|;\s*)fomo_qa_platform=1(?:;|$)/.test(h.get('cookie')||''))h.set('oai-authenticated-user-id',owner);
      const result=await mf.dispatchFetch(origin+url.pathname+url.search,{method:req.method,headers:h,...(!['GET','HEAD'].includes(req.method!)?{body:Buffer.concat(chunks)}:{})});
      const bytes=Buffer.from(await result.arrayBuffer());
      if(delayWatchlist&&url.pathname==='/api/v1/watchlist')await new Promise(r=>setTimeout(r,5000));
      res.writeHead(result.status,Object.fromEntries(result.headers));res.end(bytes);events.push({path:url.pathname,method:req.method!,status:result.status,at:Date.now()});return;
    }
    const assets=resolve('frontend/dist'),path=resolve(assets,'.'+url.pathname),file=path.startsWith(assets+'/')&&extname(path)?path:assets+'/index.html';
    const content=await readFile(file);res.setHeader('content-type',({'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png'} as Record<string,string>)[extname(file)]||'application/octet-stream');res.setHeader('cache-control','no-store');res.end(content);
  }catch(e){await writeFile(dir+'/preview-failure.json',JSON.stringify({path:req.url,error:String(e)},null,2));res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:'QA_FAILURE',type:(e as Error).name}));}
});
await new Promise<void>(r=>server.listen(port,'127.0.0.1',r));
const mac=startCollector('mac'),linux=startCollector('linux');
let closed=false;
let renewTimer:ReturnType<typeof setInterval>|undefined;
async function cleanup(){if(closed)return;closed=true;clearInterval(renewTimer);mac.child.kill('SIGTERM');linux.child.kill('SIGTERM');server.close();await mf.dispose();}
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>void cleanup().then(()=>process.exit()));
const receipts:any[]=[];
try{
  const a=await mac.ready,b=await linux.ready;assert.ok(a.ready&&b.ready);assert.notEqual(a.collectorId,b.collectorId);
  receipts.push({check:'two_processes',pids:[mac.child.pid,linux.child.pid],differentInstances:true});
  await json('watchlist/items/SH%3A600519','PUT');await json('watchlist/items/HK%3A00700','PUT');
  const protectedBefore=JSON.stringify((await db.prepare("SELECT key,value FROM app_state WHERE key LIKE 'watchlist:%' OR key='active_snapshot' ORDER BY key").all()).results);
  await json('collector/takeover','POST',{hostId:'mac',expectedGeneration:0});
  const unauthorized=await linux.request('stock-kline/work',{collectorId:'$instance'});assert.equal(unauthorized.ok,false);assert.equal(unauthorized.status,409);
  const macLease=await mac.request('$lease');assert.equal(macLease.ok,true);
  const originalViews:ViewLease[]=[];
  const seenWork=new Map<string,Work>();
  for(const id of ['HK:00700','NASDAQ:AAPL']){
    for(const interval of ['1m','5m','15m','60m','day','week','month']){
      const v=await json<ViewLease>('stock-kline/views','POST',{listingId:id,interval,clientViewId:'qa-'+id.replace(':','-')+'-'+interval});
      const claimed=await mac.request('stock-kline/work',{collectorId:'$instance'});assert.equal(claimed.ok,true);
      for(const w of claimed.result.work as Work[])seenWork.set(w.seriesId,w);
      if(v.interval==='5m')originalViews.push(v);else await json('stock-kline/views/'+v.viewId,'DELETE');
    }
  }
  const view=originalViews.find(v=>v.instrument.id==='HK:00700'&&v.interval==='5m')!;
  renewTimer=setInterval(()=>{for(const v of originalViews)void call('stock-kline/views/'+v.viewId+'/renew','POST',{});},5000);renewTimer.unref();
  const work=await mac.request('stock-kline/work',{collectorId:'$instance'});assert.equal(work.ok,true);assert.equal(seenWork.size,14);
  const first=(work.result.work as Work[]).find(w=>w.seriesId===view.seriesId)!;
  const sourceAt='2026-12-11T07:00:00.000Z';
  function candleBatch(w:Work,collectorId:string,extra:Record<string,unknown>={}){return {collectorId,seriesId:w.seriesId,epoch:w.epoch,batch:w.nextBatch,receivedAt:new Date().toISOString(),identity:syntheticIdentity,status:syntheticStatus,
    quote:{last:'402',previousSessionClose:'398',currency:'HKD',quoteAt:sourceAt,receivedAt:new Date().toISOString(),timeBasis:'source'},bars:[],gaps:[],...extra};}
  const initial=candleBatch(first,a.collectorId!,{history:{taskId:first.tasks[0].id,page:0,done:true,exhausted:false,from:'2026-12-01T00:00:00.000Z',through:'2026-12-13T00:00:00.000Z',bars:[syntheticBar()]},authority:macLease.result.authority});
  assert.equal((await mac.request('stock-kline/ingest',initial)).ok,true);first.nextBatch++;
  assert.equal((await mac.request('stock-kline/ingest',initial)).result.duplicate,true);
  receipts.push({check:'seven_intervals_both_markets',work:[...seenWork.values()].map((w:Work)=>({listingId:w.instrument.id,interval:w.interval})),historyBars:1,idempotent:true});
  const query=await rpc('fomo_get_stock_quote',{listingId:'SZ:000001'});assert.equal(query.status,200);assert.equal(query.value.status,'pending');
  let plan=(await mac.request('watchlist')).result;assert.ok(plan.items.some((i:any)=>i.id==='SZ:000001'&&i.demandId));
  function stockRow(stock:any,patch:Record<string,unknown>={}){return {id:stock.id,currency:stock.currency,source:'futu-opend',basis:'regular-unadjusted',providerCode:(stock.market==='US'?'US':stock.venue)+'.'+stock.code,
    status:'snapshot',last:stock.id==='SH:600519'?'108.32':stock.id==='SZ:000001'?'11.6':'402',previous:stock.id==='SH:600519'?'104.4':stock.id==='SZ:000001'?'11.8':'398',volume:'124000',volumeUnit:'shares',turnover:'13431680',at:sourceAt,sourceAt,timeBasis:'exchange',timezone:stock.market==='HK'?'Asia/Hong_Kong':'Asia/Shanghai',quality:'unverified',delaySeconds:null,marketPhase:'closed',priceKind:'last',...(stock.demandId?{demandId:stock.demandId}:{}),...patch};}
  async function sendRows(client:typeof mac,items:any[],patch?:Record<string,unknown>){return client.request('watchlist',{revision:plan.revision,collectedAt:new Date().toISOString(),quotes:items.map(i=>stockRow(i,patch))});}
  const sent=await sendRows(mac,plan.items);assert.equal(sent.ok,true,JSON.stringify(sent));
  const web=await json<WatchList>('watchlist'),sh=web.items.find(i=>i.id==='SH:600519')!.quote;
  const mcp=await rpc('fomo_get_stock_quote',{listingId:'SH:600519'}),szWeb=await json('stock-quote?listingId=SZ%3A000001'),szMcp=await rpc('fomo_get_stock_quote',{query:'000001',venue:'SZ'});
  assert.equal(mcp.status,200);assert.deepEqual(mcp.value.quote,sh);assert.deepEqual(szWeb.quote,szMcp.value.quote);
  assert.equal(protectedBefore,JSON.stringify((await db.prepare("SELECT key,value FROM app_state WHERE key LIKE 'watchlist:%' OR key='active_snapshot' ORDER BY key").all()).results));
  assert.equal(await db.prepare('SELECT id FROM jobs LIMIT 1').first(),null);
  const ambiguous=await rpc('fomo_get_stock_quote',{query:'比亚迪'});assert.equal(ambiguous.value.status,'ambiguous');assert.ok(ambiguous.value.candidates.length>1);
  assert.equal((await rpc('fomo_get_stock_quote',{listingId:'SH:999999'})).value.status,'not_found');
  assert.equal((await rpc('fomo_get_stock_quote',{listingId:'BJ:920002'})).value.status,'unsupported');
  assert.equal((await rpc('fomo_get_stock_quote',{listingId:'SH:600519',url:'https://example.test'})).body.error.code,-32602);
  assert.equal((await rpc('fomo_get_stock_quote',{listingId:'SH:600519'},{origin})).status,403);
  assert.equal((await rpc('fomo_get_stock_quote',{listingId:'SH:600519'},{'oai-authenticated-user-id':'other'})).status,403);
  assert.equal((await rpc('fomo_get_stock_quote',{listingId:'SH:600519'},{'X-Fomo-Service-Token':machine})).status,403);
  assert.equal((await rpc('fomo_daily_sync_status')).status,403);
  assert.equal((await call('watchlist','GET',undefined,{'X-Fomo-Service-Token':machine})).status,403);
  assert.equal((await call('seed','POST',{}, {'X-Fomo-Service-Token':machine})).status,403);
  const toolsResponse=await mf.dispatchFetch(origin+'/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list'})});
  const tools=await toolsResponse.json() as any;assert.deepEqual(tools.result.tools.map((t:any)=>t.name).sort(),['fomo_daily_sync_status','fomo_get_stock_quote','fomo_sync_account_daily']);
  receipts.push({check:'web_mcp_same_version',sh:{...sh},sz:{...szWeb.quote,queriedOutsideWatchlist:true},accountAndWatchlistUnchanged:true,authorization:true,ambiguity:true});
  const shStock=plan.items.find((i:any)=>i.id==='SH:600519');
  assert.equal((await sendRows(mac,[shStock],{status:'denied',last:null,at:null,sourceAt:null,errorCode:'NO_PERMISSION'})).ok,true);
  let failed=(await json<WatchList>('watchlist')).items.find(i=>i.id===shStock.id)!.quote;assert.equal(failed.last,sh.last);assert.equal(failed.version,sh.version);assert.equal(failed.latestAttempt?.status,'denied');
  assert.equal((await sendRows(mac,[shStock],{last:'99',sourceAt:'2026-12-10T07:00:00.000Z',at:'2026-12-10T07:00:00.000Z'})).ok,true);
  let late=(await json<WatchList>('watchlist')).items.find(i=>i.id===shStock.id)!.quote;assert.equal(late.last,sh.last);assert.equal(late.version,sh.version);
  assert.equal((await sendRows(mac,[shStock],{last:'109.99'})).ok,true);
  let conflict=(await json<WatchList>('watchlist')).items.find(i=>i.id===shStock.id)!.quote;assert.equal(conflict.last,sh.last);assert.equal(conflict.version,sh.version);
  receipts.push({check:'last_valid_survives_denial_late_conflict',last:conflict.last,version:conflict.version,latestAttempt:conflict.latestAttempt});
  await json('collector/takeover','POST',{hostId:'linux',expectedGeneration:1});
  const oldNew=candleBatch(first,a.collectorId!,{authority:macLease.result.authority,bars:[syntheticBar(undefined,{close:'399'})]});
  const oldImmediately=await mac.request('stock-kline/ingest',oldNew);assert.equal(oldImmediately.ok,false);assert.equal(oldImmediately.status,409);
  const linuxEarly=await linux.request('stock-kline/work',{collectorId:'$instance'});assert.equal(linuxEarly.ok,false);assert.equal(linuxEarly.status,409);
  async function waitForLease(client:typeof mac){for(let i=0;i<45;i++){const r=await client.request('$lease');if(r.ok)return r.result;await new Promise(r=>setTimeout(r,350));}throw Error('Takeover did not become active');}
  const linuxLease=await waitForLease(linux);assert.equal(linuxLease.authority.generation,2);
  async function waitForWork(client:typeof mac){for(let i=0;i<45;i++){const r=await client.request('stock-kline/work',{collectorId:'$instance'});assert.equal(r.ok,true);const w=(r.result.work as Work[]).find(w=>w.seriesId===view.seriesId);if(w)return w;await new Promise(r=>setTimeout(r,350));}throw Error('Series lease did not become available');}
  const takeover=await waitForWork(linux);assert.notEqual(takeover.epoch,first.epoch);
  assert.ok(takeover.tasks.some(t=>t.kind==='recover'));
  const recovery=takeover.tasks.find(t=>t.kind==='recover')!,repaired=[syntheticBar(undefined,{volumeShares:'125000'}),syntheticBar('2026-12-11T06:15:00.000Z'),syntheticBar('2026-12-11T06:20:00.000Z')];
  const recoverBody=candleBatch(takeover,b.collectorId!,{authority:linuxLease.authority,history:{taskId:recovery.id,page:0,done:true,exhausted:false,from:recovery.from||'2026-12-01T00:00:00.000Z',through:recovery.through||'2026-12-13T00:00:00.000Z',bars:repaired}});
  assert.equal((await linux.request('stock-kline/ingest',recoverBody)).ok,true);takeover.nextBatch++;
  assert.equal((await mac.request('stock-kline/ingest',oldNew)).ok,false);
  const recovered=await json<BarsResponse>('stock-kline/views/'+view.viewId+'/bars');assert.equal(recovered.bars.length,3);assert.equal(recovered.bars[0].volumeShares,'125000');assert.equal(new Set(recovered.bars.map(b=>b.barKey)).size,3);
  const oldSnapshot=await sendRows(mac,[shStock],{last:'999'});assert.equal(oldSnapshot.ok,false);
  await json('collector/takeover','POST',{hostId:'mac',expectedGeneration:2});
  const linuxRevoked=await linux.request('stock-kline/ingest',candleBatch(takeover,b.collectorId!,{authority:linuxLease.authority}));assert.equal(linuxRevoked.ok,false);
  const rollback=await waitForLease(mac);assert.equal(rollback.authority.generation,3);
  const rollbackWork=await waitForWork(mac);assert.notEqual(rollbackWork.epoch,takeover.epoch);
  receipts.push({check:'fenced_takeover_and_rollback',generations:[1,2,3],oldMacRejected:oldImmediately.status,newLinuxWaited:true,oldSnapshotRejected:oldSnapshot.status,linuxRevoked:linuxRevoked.status,recoveredBars:recovered.bars.length,volumeReplacement:recovered.bars[0].volumeShares});
  // The single-query assertion above is complete. Add SZ only for UI inspection.
  await json('watchlist/items/SZ%3A000001','PUT');plan=(await mac.request('watchlist')).result;
  let revisionNumber=1;
  changeMode=async(mode:string)=>{qaMode=mode;plan=(await mac.request('watchlist')).result;const patch:Record<string,unknown>={at:new Date(Date.parse(sourceAt)+revisionNumber*1000).toISOString(),sourceAt:new Date(Date.parse(sourceAt)+revisionNumber++*1000).toISOString()};
    if(mode==='denied')Object.assign(patch,{status:'denied',last:null,sourceAt:null,at:null,errorCode:'NO_PERMISSION'});
    else if(mode==='disconnect')Object.assign(patch,{status:'unavailable',last:null,sourceAt:null,at:null,errorCode:'DISCONNECTED'});
    else if(mode==='delayed')Object.assign(patch,{quality:'delayed',delaySeconds:900,marketPhase:'trading'});
    else if(mode==='received')Object.assign(patch,{timeBasis:'received',sourceAt:null,at:null,marketPhase:'unknown'});
    const r=await sendRows(mac,plan.items,patch);assert.equal(r.ok,true,JSON.stringify(r));};
  await changeMode('normal');
  changeKline=async(mode:string)=>{
    const w=await waitForWork(mac),lease=(await mac.request('$lease')).result;
    const slots=['2026-12-11T06:10:00.000Z','2026-12-11T06:15:00.000Z','2026-12-11T06:20:00.000Z','2026-12-11T06:25:00.000Z','2026-12-11T06:30:00.000Z'];
    let payload=candleBatch(w,a.collectorId!,{authority:lease.authority,status:{...syntheticStatus,connection:'disconnected',liveAvailable:false,reason:'合成采集断线演练'},expectedSlots:slots});
    if(mode==='recover'){
      const task=w.tasks.find(t=>t.kind==='recover')!;assert.ok(task);
      payload=candleBatch(w,a.collectorId!,{authority:lease.authority,status:{...syntheticStatus,marketPhase:'closed',reason:'合成同源回补已核对'},expectedSlots:slots,
        history:{taskId:task.id,page:0,done:true,exhausted:false,from:task.from||'2026-12-01T00:00:00.000Z',through:task.through||'2026-12-13T00:00:00.000Z',bars:slots.filter(at=>(!task.from||at>=task.from)&&(!task.through||at<task.through)).map(at=>syntheticBar(at,{volumeShares:at===slots[0]?'125000':'124000'}))}});
    }
    const result=await mac.request('stock-kline/ingest',payload);assert.equal(result.ok,true,JSON.stringify(result));
    const state=await json<BarsResponse>('stock-kline/views/'+view.viewId+'/bars');
    receipts.push({check:'browser-kline-'+mode,bars:state.bars.length,connection:state.status.connection,missingSlots:state.missingSlots});
    await writeFile(dir+'/e2e.json',JSON.stringify({kind:'local-synthetic',pid:process.pid,origin,receipts,events},null,2));
  };
  const heartbeat=setInterval(()=>{void mac.request('$lease');},4000);heartbeat.unref();
  receipts.push({check:'preview_ready',url:origin+'/__qa/login',controls:['normal','denied','disconnect','delayed','received'].map(mode=>origin+'/__qa/mode?value='+mode)});
  await writeFile(dir+'/e2e.json',JSON.stringify({kind:'local-synthetic',pid:process.pid,origin,receipts,events},null,2));
  console.log(JSON.stringify({status:'passed',origin,checks:receipts.length,mode:qaMode,preview:serve?origin+'/__qa/login':null,report:dir+'/e2e.json'}));
  if(!serve)await cleanup();
}catch(e){await writeFile(dir+'/e2e-failure.json',JSON.stringify({kind:'local-synthetic',receipts,events,error:String(e)},null,2));await cleanup();throw e;}
